/**
 * Full-screen giveaway presentation: a modal above all app chrome (header, side rail, menus) that runs the show from
 * the press-and-hold to the reveal, and keeps the reveal on screen until the manager closes it.
 *
 * Live mode asks the server for the draw as the intro starts (conduct_giveaway_draw: one-time, idempotent), so the
 * request is hidden behind 5 seconds of intro and countdown, and the drum always lands on the saved winner. Rehearsal
 * picks locally from demo names and saves nothing; replay and "result" use the saved draw and never ask for a new one.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BackHandler, Modal, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { StatusBar } from "expo-status-bar";
import { useKeepAwake } from "expo-keep-awake";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { translatorFor, useI18n } from "../../context/I18nContext";
import { useReduceMotion } from "../../hooks/useReduceMotion";
import { resolveAllContent, type GiveawayContent, type GiveawayLanguage } from "../../lib/giveaways/content";
import { buildReelSequence, FULL_TARGET_ROW, REDUCED_TARGET_ROW, tickTimes, type ReelEntry, type ReelSequence } from "../../lib/giveaways/reel";
import { initialPhase, showSteps, type ShowMode } from "../../lib/giveaways/show";
import { giveawayHaptics } from "../../lib/giveaways/haptics";
import { GiveawayStage, type StageLabels, type StageModel } from "./GiveawayStage";
import { useSuppressLongPressSelection } from "./stageKit";
import type { StagePhase } from "./StageFx.types";
import { AppIcon } from "../AppIcon";
import { GiveawayError } from "../../lib/giveaways/errors";

export type DrawOutcome = { entries: ReelEntry[]; winnerIndex: number; seed: number };

type Props = {
  visible: boolean;
  mode: ShowMode;
  language: GiveawayLanguage;
  title: string;
  prize: string;
  content: GiveawayContent;
  /** Entries shown before the result is known (participant count in the intro). */
  entries: readonly ReelEntry[];
  /** Live: the draw RPC. Rehearsal: a local pick. Replay/result: the saved draw. */
  resolveDraw: () => Promise<DrawOutcome>;
  onClose: () => void;
};

export function stageLabelsFor(language: GiveawayLanguage): StageLabels {
  const t = translatorFor(language);
  return {
    holdHint: t("giveaways.stage.holdHint"),
    holdA11y: t("giveaways.stage.holdA11y"),
    rehearsalBadge: t("giveaways.stage.rehearsal"),
  };
}

function KeepAwake() {
  useKeepAwake("giveaway-presentation");
  return null;
}

/** Portrait stage that fills a phone and is framed 9:16 on wider screens. */
export function useStageSize(): { width: number; height: number; framed: boolean } {
  const { width, height } = useWindowDimensions();
  const portraitWidth = Math.round(height * (9 / 16));
  if (width <= portraitWidth * 1.12) return { width, height, framed: false };
  return { width: portraitWidth, height, framed: true };
}

export function GiveawayPresentation(props: Props) {
  if (!props.visible) return null;
  return <PresentationBody {...props} />;
}

function PresentationBody({ mode, language, title, prize, content, entries, resolveDraw, onClose }: Props) {
  const { t } = useI18n();
  const reduced = useReduceMotion();
  const insets = useSafeAreaInsets();
  const { width, height, framed } = useStageSize();
  useSuppressLongPressSelection();

  const [phase, setPhase] = useState<StagePhase>(initialPhase(mode));
  const [beat, setBeat] = useState(3);
  const [outcome, setOutcome] = useState<DrawOutcome | null>(null);
  const [drawStartAt, setDrawStartAt] = useState<number | null>(null);
  const [revealAt, setRevealAt] = useState<number | null>(mode === "result" ? 0 : null);
  const [error, setError] = useState(false);
  /** A refusal from the server (cancelled, not enough entries...) rather than a lost connection: no retry. */
  const [refusal, setRefusal] = useState<string | null>(null);
  const [chromeVisible, setChromeVisible] = useState(true);
  const runId = useRef(0);
  const pending = useRef<Promise<DrawOutcome> | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const clearTimers = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };
  useEffect(() => () => {
    runId.current += 1;
    clearTimers();
  }, []);

  // "Show result": load the saved draw and open on the reveal.
  useEffect(() => {
    if (mode !== "result") return;
    let alive = true;
    void resolveDraw().then(
      (o) => {
        if (!alive) return;
        setOutcome(o);
        setRevealAt(typeof performance !== "undefined" ? performance.now() : Date.now());
      },
      () => alive && setError(true)
    );
    return () => {
      alive = false;
    };
  }, [mode, resolveDraw]);

  // Admin chrome (close, full screen) shows on any tap and hides itself so recordings stay clean.
  useEffect(() => {
    if (!chromeVisible) return;
    const id = setTimeout(() => setChromeVisible(false), 3000);
    return () => clearTimeout(id);
  }, [chromeVisible]);

  useEffect(() => {
    if (Platform.OS !== "android") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [onClose]);

  const wait = (ms: number, id: number) =>
    new Promise<void>((resolve, reject) => {
      timers.current.push(setTimeout(() => (id === runId.current ? resolve() : reject(new Error("cancelled"))), ms));
    });

  const runFromResult = useCallback(
    async (o: DrawOutcome, id: number) => {
      const target = reduced ? REDUCED_TARGET_ROW : FULL_TARGET_ROW;
      setOutcome(o);
      setPhase("draw");
      const start = performance.now();
      setDrawStartAt(start);
      if (!reduced) {
        for (const at of tickTimes(target)) timers.current.push(setTimeout(() => id === runId.current && giveawayHaptics.tick(), at));
      }
      const steps = showSteps(reduced);
      const drawStep = steps.find((s) => s.kind === "draw") as { ms: number };
      const pauseStep = steps.find((s) => s.kind === "pause") as { ms: number };
      await wait(drawStep.ms + pauseStep.ms, id);
      setRevealAt(performance.now());
      setPhase("reveal");
      giveawayHaptics.reveal();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [reduced]
  );

  const awaitAndRun = useCallback(
    async (id: number) => {
      try {
        const o = await (pending.current as Promise<DrawOutcome>);
        if (id !== runId.current) return;
        await runFromResult(o, id);
      } catch (e) {
        if (id !== runId.current || (e as Error)?.message === "cancelled") return;
        setRefusal(e instanceof GiveawayError && e.code !== "network" ? e.code : null);
        setError(true);
      }
    },
    [runFromResult]
  );

  const begin = useCallback(async () => {
    const id = ++runId.current;
    setError(false);
    setChromeVisible(false);
    setRefusal(null);
    pending.current = resolveDraw();
    // Avoid an unhandled rejection while the intro plays; awaitAndRun reports it.
    pending.current.catch(() => undefined);
    try {
      for (const step of showSteps(reduced)) {
        if (step.kind === "awaitResult") break;
        if (step.kind === "intro") setPhase("intro");
        if (step.kind === "beat") {
          setPhase("countdown");
          setBeat(step.value);
          giveawayHaptics.beat();
        }
        if ("ms" in step) await wait(step.ms, id);
      }
    } catch {
      return;
    }
    await awaitAndRun(id);
  }, [resolveDraw, reduced, awaitAndRun]);

  const retry = () => {
    const id = ++runId.current;
    setError(false);
    pending.current = resolveDraw();
    pending.current.catch(() => undefined);
    void awaitAndRun(id);
  };

  const fullscreenSupported =
    Platform.OS === "web" && typeof document !== "undefined" && !!document.documentElement.requestFullscreen && !/iPhone|iPad/.test(navigator.userAgent);
  const toggleFullscreen = () => {
    if (!fullscreenSupported) return;
    try {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void document.documentElement.requestFullscreen().catch(() => undefined);
    } catch {
      // Refused: stays windowed.
    }
  };

  const model: StageModel = useMemo(() => {
    const list = outcome?.entries ?? entries;
    return {
      language,
      title,
      prize,
      entries: list,
      text: resolveAllContent(content, language, { title, prize, count: list.length }),
    };
  }, [outcome, entries, language, title, prize, content]);

  const sequence: ReelSequence | null = useMemo(() => {
    if (!outcome) return null;
    return buildReelSequence(outcome.entries.length, outcome.winnerIndex, outcome.seed, reduced ? REDUCED_TARGET_ROW : FULL_TARGET_ROW);
  }, [outcome, reduced]);

  const winner = outcome ? outcome.entries[outcome.winnerIndex] : null;
  const labels = useMemo(() => stageLabelsFor(language), [language]);
  const showStage = mode !== "result" || outcome != null;

  return (
    <Modal visible animationType="fade" transparent={false} statusBarTranslucent presentationStyle="fullScreen" onRequestClose={onClose} supportedOrientations={["portrait"]}>
      <KeepAwake />
      <StatusBar hidden style="light" />
      <Pressable style={styles.root} onPress={() => setChromeVisible(true)} accessible={false}>
        <View style={[styles.frame, framed && styles.framed, { direction: language === "he" ? "rtl" : "ltr" }]}>
          {showStage ? (
            <GiveawayStage
              model={model}
              labels={labels}
              phase={phase}
              width={width}
              height={height}
              beat={beat}
              sequence={sequence}
              winner={winner}
              drawStartAt={drawStartAt}
              revealAt={revealAt}
              reduced={reduced}
              rehearsal={mode === "rehearsal"}
              onHoldComplete={() => void begin()}
              insetTop={insets.top}
              insetBottom={insets.bottom}
            />
          ) : null}
        </View>

        {chromeVisible || error ? (
          <View style={[styles.chrome, { top: insets.top + 12, start: 12 }]} pointerEvents="box-none">
            <Pressable onPress={onClose} style={styles.chromeBtn} accessibilityRole="button" accessibilityLabel={t("giveaways.present.close")} hitSlop={10}>
              <AppIcon name="close" size="md" color="#f4f4f5" />
            </Pressable>
            {fullscreenSupported ? (
              <Pressable onPress={toggleFullscreen} style={styles.chromeBtn} accessibilityRole="button" accessibilityLabel={t("giveaways.present.fullscreen")} hitSlop={10}>
                <AppIcon name="expand-outline" size="md" color="#f4f4f5" />
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {error ? (
          <View style={styles.errorWrap} pointerEvents="box-none">
            <View style={styles.errorCard}>
              <Text style={styles.errorTitle}>{t(refusal ? "giveaways.present.refusedTitle" : "giveaways.present.errorTitle")}</Text>
              <Text style={styles.errorBody}>
                {refusal ? t(`giveaways.error.${refusal}`) : t(mode === "live" ? "giveaways.present.errorBodyLive" : "giveaways.present.errorBody")}
              </Text>
              <View style={styles.errorActions}>
                <Pressable onPress={onClose} style={[styles.errorBtn, styles.errorBtnGhost]} accessibilityRole="button">
                  <Text style={styles.errorBtnGhostText}>{t("giveaways.present.close")}</Text>
                </Pressable>
                {mode !== "result" && !refusal ? (
                  <Pressable onPress={retry} style={styles.errorBtn} accessibilityRole="button">
                    <Text style={styles.errorBtnText}>{t("giveaways.present.retry")}</Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          </View>
        ) : null}
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#000", alignItems: "center", justifyContent: "center" },
  frame: { flex: 1, alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
  framed: { alignSelf: "center" },
  chrome: { position: "absolute", flexDirection: "row", gap: 10, zIndex: 50 },
  chromeBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(24,24,28,0.72)",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(255,255,255,0.18)",
  },
  errorWrap: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center", padding: 24, zIndex: 60 },
  errorCard: { maxWidth: 360, width: "100%", backgroundColor: "#18181c", borderRadius: 20, padding: 20, gap: 10, borderWidth: 1, borderColor: "#2e2e36" },
  errorTitle: { color: "#f4f4f5", fontSize: 18, fontWeight: "800" },
  errorBody: { color: "#a1a1aa", fontSize: 15, lineHeight: 21 },
  errorActions: { flexDirection: "row", gap: 10, marginTop: 6, justifyContent: "flex-end" },
  errorBtn: { minHeight: 44, paddingHorizontal: 18, borderRadius: 14, backgroundColor: "#f4f4f5", alignItems: "center", justifyContent: "center" },
  errorBtnText: { color: "#0a0a0b", fontWeight: "700", fontSize: 15 },
  errorBtnGhost: { backgroundColor: "#222228" },
  errorBtnGhostText: { color: "#f4f4f5", fontWeight: "700", fontSize: 15 },
});
