/**
 * The giveaway presentation stage ("Fast Lane"): one portrait canvas that renders whichever screen `phase` names.
 * GiveawayPresentation drives it live; the editor renders it `still` to preview each screen with the manager's copy.
 *
 * Only branding and the manager's marketing copy appear here. The one administrative element, the standby hint, fades
 * out after a few seconds so a screen recording starts clean.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Image, Platform, StyleSheet, View, type TextStyle } from "react-native";
import type { ResolvedContent } from "../../lib/giveaways/content";
import type { ReelEntry, ReelSequence } from "../../lib/giveaways/reel";
import { TIMING } from "../../lib/giveaways/reel";
import { countdownParts } from "../../lib/giveaways/schedule";
import { Asset } from "expo-asset";
import { BACKDROP_STYLE, Chevron, eyebrowTracking, FitColumn, fitFontSize, gradient, STAGE, STAGE_FONT, StageText } from "./stageKit";
import { NameDrum } from "./NameDrum";
import { StageFx } from "./StageFx";
import type { StagePhase } from "./StageFx.types";
import { HoldToStart } from "./HoldToStart";

const LOGO = require("../../../assets/logo.png");
const LOGO_RATIO = 886 / 180;
/** Logo URL for the CSS mask that clips the intro light sweep to the logo shape (web only). */
function logoUri(): string {
  try {
    return Asset.fromModule(LOGO).uri ?? "";
  } catch {
    return "";
  }
}

export type StageModel = {
  language: "he" | "en";
  title: string;
  prize: string;
  text: ResolvedContent;
  entries: readonly ReelEntry[];
};

export type StageLabels = {
  holdHint: string;
  holdA11y: string;
  rehearsalBadge: string;
};

export type GiveawayStageProps = {
  model: StageModel;
  labels: StageLabels;
  phase: StagePhase;
  width: number;
  height: number;
  /** 3, 2 or 1 while phase === "countdown". */
  beat?: number;
  sequence: ReelSequence | null;
  winner: ReelEntry | null;
  drawStartAt: number | null;
  revealAt: number | null;
  /** Scheduled draw time (epoch ms) and the server-clock offset, for the countdown screen. */
  scheduledAtMs?: number | null;
  serverOffsetMs?: number;
  reduced: boolean;
  still?: boolean;
  rehearsal?: boolean;
  onHoldComplete?: () => void;
  holdDisabled?: boolean;
  /** Extra space kept clear at the top and bottom (safe areas) in px. */
  insetTop?: number;
  insetBottom?: number;
};

/** Stable easing curves: an inline Easing.out(...) is a new function every render and would restart useEnter. */
const EASE_OUT_CUBIC = Easing.out(Easing.cubic);
const EASE_OUT_EXP = Easing.out(Easing.exp);

/** 0 -> 1 once on mount (or immediately when still), after `delay` ms. */
function useEnter(still: boolean | undefined, delay = 0, duration = 700, easing = EASE_OUT_CUBIC) {
  const v = useRef(new Animated.Value(still ? 1 : 0)).current;
  useEffect(() => {
    if (still) {
      v.setValue(1);
      return;
    }
    const a = Animated.timing(v, { toValue: 1, duration, delay, easing, useNativeDriver: true });
    a.start();
    return () => a.stop();
  }, [still, v, delay, duration, easing]);
  return v;
}

function Rise({ still, delay, children, distance, reduced }: { still?: boolean; delay?: number; children: ReactNode; distance: number; reduced: boolean }) {
  const v = useEnter(still, delay, reduced ? 400 : 800, EASE_OUT_EXP);
  return (
    <Animated.View
      style={{
        opacity: v,
        transform: reduced ? undefined : [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [distance, 0] }) }],
        alignSelf: "stretch",
        alignItems: "center",
      }}
    >
      {children}
    </Animated.View>
  );
}

export function GiveawayStage(props: GiveawayStageProps) {
  const { model, labels, phase, width, height, reduced, still, rehearsal, insetTop = 0 } = props;
  const u = width / 100;
  const rtl = model.language === "he";
  const textDir: TextStyle = { writingDirection: rtl ? "rtl" : "ltr", fontFamily: STAGE_FONT };

  const logoTop = phase === "standby" ? null : insetTop + 7.5 * u;
  const logoW = phase === "standby" ? 56 * u : 40 * u;

  return (
    <View style={[styles.stage, BACKDROP_STYLE, { width, height }]} accessibilityLanguage={model.language}>
      <StageFx
        width={width}
        height={height}
        phase={phase}
        drawStartAt={props.drawStartAt}
        revealAt={props.revealAt}
        drumTarget={props.sequence?.target ?? 150}
        reduced={reduced}
        still={still}
      />

      {phase === "standby" ? (
        <StandbyLayer {...props} u={u} logoW={logoW} />
      ) : (
        <Logo top={logoTop ?? 0} width={logoW} still={still} sweep={phase === "intro" && !reduced} />
      )}

      {phase === "countdownScreen" ? <CountdownScreenLayer {...props} u={u} textDir={textDir} /> : null}
      {phase === "intro" ? <IntroLayer {...props} u={u} textDir={textDir} /> : null}
      {phase === "countdown" ? <BeatLayer {...props} u={u} textDir={textDir} key={`beat-${props.beat}`} /> : null}
      {phase === "draw" ? <DrawLayer {...props} u={u} textDir={textDir} /> : null}
      {phase === "reveal" ? <RevealLayer {...props} u={u} textDir={textDir} key={`reveal-${props.revealAt ?? 0}`} /> : null}

      {rehearsal ? (
        <View style={[styles.badge, { top: insetTop + 4 * u, end: 4 * u, paddingHorizontal: 2.6 * u, paddingVertical: 1.3 * u }]}>
          <StageText rtl={model.language === "he"} style={[styles.badgeText, { fontSize: 2.7 * u }]}>{labels.rehearsalBadge}</StageText>
        </View>
      ) : null}
    </View>
  );
}

function Logo({ top, width, still, sweep }: { top: number; width: number; still?: boolean; sweep: boolean }) {
  const enter = useEnter(still, 0, 900);
  const height = width / LOGO_RATIO;
  const sheen = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!sweep || Platform.OS !== "web") return;
    sheen.setValue(0);
    const a = Animated.timing(sheen, { toValue: 1, duration: 1100, delay: 150, easing: Easing.inOut(Easing.cubic), useNativeDriver: true });
    a.start();
    return () => a.stop();
  }, [sweep, sheen]);
  return (
    <Animated.View pointerEvents="none" style={[styles.logo, { top, width, height, marginLeft: -width / 2, opacity: Animated.multiply(enter, 0.94) }]}>
      <Image source={LOGO} style={{ width, height }} resizeMode="contain" accessibilityLabel="Shira Fit" />
      {Platform.OS === "web" && sweep ? (
        <View
          style={[
            StyleSheet.absoluteFill,
            { overflow: "hidden" },
            { WebkitMaskImage: `url("${logoUri()}")`, WebkitMaskSize: "100% 100%", maskImage: `url("${logoUri()}")`, maskSize: "100% 100%" } as object,
          ]}
        >
          <Animated.View
            style={[
              { position: "absolute", top: 0, bottom: 0, width: width * 0.4 },
              gradient("linear-gradient(100deg, rgba(255,255,255,0), rgba(255,255,255,0.95), rgba(255,255,255,0))"),
              { transform: [{ translateX: sheen.interpolate({ inputRange: [0, 1], outputRange: [-width * 0.6, width * 1.2] }) }] },
            ]}
          />
        </View>
      ) : null}
    </Animated.View>
  );
}

type LayerProps = GiveawayStageProps & { u: number; textDir: TextStyle };

function CountdownScreenLayer({ model, u, textDir, still, reduced, scheduledAtMs, serverOffsetMs = 0, insetTop = 0, insetBottom = 0 }: LayerProps) {
  const [now, setNow] = useState(() => Date.now() + serverOffsetMs);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() + serverOffsetMs), 250);
    return () => clearInterval(id);
  }, [serverOffsetMs]);
  const parts = countdownParts((scheduledAtMs ?? now) - now);
  // One clean clock, hours:minutes:seconds (days fold into hours), no unit labels on the recording.
  const groups = [parts.days * 24 + parts.hours, parts.minutes, parts.seconds].map((v) => String(v).padStart(2, "0"));
  const title = model.text.countdown_title ?? model.title;
  const subtitle = model.text.countdown_subtitle;
  const digit = groups[0].length > 2 ? 13 * u : 15 * u;
  return (
    <View style={[StyleSheet.absoluteFill, { paddingTop: insetTop + 24 * u, paddingBottom: insetBottom + 12 * u, paddingHorizontal: 8 * u }]}>
      <FitColumn>
        <Rise still={still} reduced={reduced} distance={3 * u}>
          <StageText rtl={model.language === "he"} style={[styles.title, textDir, { fontSize: fitFontSize(title, 10 * u, 6.4 * u, 14), lineHeight: fitFontSize(title, 10 * u, 6.4 * u, 14) * 1.06 }]}>{title}</StageText>
        </Rise>
        {subtitle ? (
          <Rise still={still} reduced={reduced} distance={3 * u} delay={200}>
            <StageText rtl={model.language === "he"} style={[styles.sub, textDir, { fontSize: 4.4 * u, lineHeight: 6 * u, marginTop: 9 * u }]}>{subtitle}</StageText>
          </Rise>
        ) : null}
        <Rise still={still} reduced={reduced} distance={3 * u} delay={350}>
          <View style={[styles.clock, { marginTop: subtitle ? 6 * u : 10 * u, direction: "ltr" } as object]} accessibilityRole="timer">
            {groups.map((g, i) => (
              <View key={i} style={styles.clockGroup}>
                {i > 0 ? <StageText rtl={false} style={[styles.clockColon, { fontSize: digit * 0.8, lineHeight: digit * 1.08, marginHorizontal: 1.2 * u, fontFamily: STAGE_FONT }]}>:</StageText> : null}
                <StageText rtl={false} style={[styles.clockDigit, { fontSize: digit, lineHeight: digit * 1.08, fontFamily: STAGE_FONT }]}>{g}</StageText>
              </View>
            ))}
          </View>
        </Rise>
      </FitColumn>
    </View>
  );
}

function StandbyLayer({ labels, onHoldComplete, holdDisabled, still, u, logoW }: GiveawayStageProps & { u: number; logoW: number }) {
  const [hintOn, setHintOn] = useState(true);
  const hint = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (still) return;
    const id = setTimeout(() => setHintOn(false), 3500);
    return () => clearTimeout(id);
  }, [still]);
  useEffect(() => {
    Animated.timing(hint, { toValue: hintOn ? 1 : 0, duration: 800, useNativeDriver: true }).start();
  }, [hintOn, hint]);
  const ring = 80 * u;
  const logoH = logoW / LOGO_RATIO;
  return (
    <View style={[StyleSheet.absoluteFill, styles.center]}>
      <HoldToStart
        size={ring}
        still={still}
        disabled={holdDisabled || still}
        accessibilityLabel={labels.holdA11y}
        onComplete={() => onHoldComplete?.()}
      />
      <View pointerEvents="none" style={{ position: "absolute" }}>
        <Image source={LOGO} style={{ width: logoW, height: logoH }} resizeMode="contain" accessibilityLabel="Shira Fit" />
      </View>
      <Animated.Text
        onPress={() => setHintOn(true)}
        style={[styles.hint, { opacity: hint, bottom: 14 * u, fontSize: 3.4 * u, fontFamily: STAGE_FONT }]}
      >
        {labels.holdHint}
      </Animated.Text>
    </View>
  );
}

function IntroLayer({ model, u, textDir, still, reduced, insetTop = 0, insetBottom = 0 }: LayerProps) {
  const t = model.text;
  const title = t.intro_title ?? model.title;
  const he = model.language === "he";
  const titleSize = fitFontSize(title, 12 * u, 6.8 * u, 13);
  const prizeSize = fitFontSize(model.prize, 6.6 * u, 4.6 * u, 22);
  // Title, optional message and prize only, centred as one group a little above the middle (the logo sits on top).
  return (
    <View style={[StyleSheet.absoluteFill, { paddingTop: insetTop + 20 * u, paddingBottom: insetBottom + 16 * u, paddingHorizontal: 8 * u }]}>
      <FitColumn>
        <Rise still={still} reduced={reduced} distance={4 * u} delay={150}>
          <StageText rtl={he} style={[styles.title, textDir, { fontSize: titleSize, lineHeight: titleSize * 1.04 }]}>{title}</StageText>
        </Rise>
        {t.intro_subtitle ? (
          <Rise still={still} reduced={reduced} distance={3 * u} delay={350}>
            <StageText rtl={he} style={[styles.sub, textDir, { fontSize: 4.4 * u, lineHeight: 6.1 * u, marginTop: 4 * u }]}>{t.intro_subtitle}</StageText>
          </Rise>
        ) : null}
        <Rise still={still} reduced={reduced} distance={3 * u} delay={600}>
          <View style={[styles.prizeBlock, { marginTop: 10 * u, paddingVertical: 5 * u, paddingHorizontal: 5 * u, borderRadius: 5 * u }]}>
            <Chevron size={5 * u} color={STAGE.ink} />
            <StageText rtl={he} style={[styles.prize, textDir, { fontSize: prizeSize, lineHeight: prizeSize * 1.2, marginTop: 2 * u }]}>{model.prize}</StageText>
            {t.prize_description ? (
              <StageText rtl={he} style={[styles.sub, textDir, { fontSize: 3.7 * u, lineHeight: 5.2 * u, marginTop: 2 * u }]}>{t.prize_description}</StageText>
            ) : null}
          </View>
        </Rise>
      </FitColumn>
    </View>
  );
}

function rtl(model: StageModel) {
  return model.language === "he";
}

function BeatLayer({ model, beat = 3, u, still, reduced }: LayerProps) {
  const v = useRef(new Animated.Value(still ? 0.5 : 0)).current;
  useEffect(() => {
    if (still) return;
    v.setValue(0);
    const a = Animated.timing(v, { toValue: 1, duration: TIMING.beat, easing: Easing.linear, useNativeDriver: true });
    a.start();
    return () => a.stop();
  }, [v, still, beat]);
  const scale = reduced ? 1 : v.interpolate({ inputRange: [0, 0.22, 0.72, 1], outputRange: [1.7, 1, 0.96, 0.7] });
  const opacity = v.interpolate({ inputRange: [0, 0.22, 0.72, 1], outputRange: [0, 1, 1, 0] });
  const chevX = (dir: number) => v.interpolate({ inputRange: [0, 1], outputRange: [dir * 48 * u, dir * 34 * u] });
  const chevO = v.interpolate({ inputRange: [0, 0.3, 1], outputRange: [0, 0.9, 0] });
  const numSize = 52 * u;
  return (
    <View style={[StyleSheet.absoluteFill, styles.center]}>
      {!reduced
        ? [-1, 1].map((dir) => (
            <Animated.View key={dir} style={{ position: "absolute", opacity: chevO, transform: [{ translateX: chevX(dir) }] }}>
              <Chevron size={14 * u} color={STAGE.ink} flip={dir > 0} />
            </Animated.View>
          ))
        : null}
      <Animated.Text
        style={[styles.beat, { fontSize: numSize, lineHeight: numSize * 1.05, opacity, transform: [{ scale }], fontFamily: STAGE_FONT }]}
        accessibilityLiveRegion="assertive"
      >
        {new Intl.NumberFormat(model.language === "he" ? "he-IL" : "en-US").format(beat)}
      </Animated.Text>
    </View>
  );
}

function DrawLayer({ model, sequence, drawStartAt, reduced, width, still }: LayerProps) {
  const enter = useEnter(still, 0, 500);
  if (!sequence) return null;
  return (
    <Animated.View style={[StyleSheet.absoluteFill, { opacity: enter }]}>
      <NameDrum
        entries={model.entries}
        sequence={sequence}
        width={width}
        mode={still ? "final" : drawStartAt != null ? "run" : "idle"}
        startAt={drawStartAt}
        reduced={reduced}
        accent={STAGE.ink}
      />
    </Animated.View>
  );
}

function RevealLayer({ model, u, textDir, winner, still, reduced, insetTop = 0, insetBottom = 0 }: LayerProps) {
  const t = model.text;
  const name = winner?.name ?? "";
  const flash = useRef(new Animated.Value(0)).current;
  const land = useEnter(still, 160, reduced ? 500 : 1100, EASE_OUT_EXP);
  const closing = useEnter(still, 2600, 900);
  useEffect(() => {
    if (still || reduced) return;
    const a = Animated.sequence([
      Animated.timing(flash, { toValue: 0.9, duration: 140, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      Animated.timing(flash, { toValue: 0, duration: 620, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
    ]);
    a.start();
    return () => a.stop();
  }, [flash, still, reduced]);
  const nameSize = fitFontSize(name, 14 * u, 7 * u, 11);
  const prizeSize = fitFontSize(model.prize, 5.4 * u, 4 * u, 24);
  const msgSize = fitFontSize(t.congrats_message ?? "", 4.2 * u, 3.4 * u, 60);
  return (
    <View style={StyleSheet.absoluteFill}>
      <View style={[StyleSheet.absoluteFill, { paddingTop: insetTop + 22 * u, paddingBottom: insetBottom + (t.closing_message ? 20 * u : 8 * u), paddingHorizontal: 8 * u }]}>
        <FitColumn>
          {t.winner_headline ? (
            <Rise still={still} reduced={reduced} distance={3 * u} delay={60}>
              <StageText rtl={model.language === "he"} style={[styles.eyebrow, textDir, { fontSize: 3.5 * u, color: STAGE.champagne, marginBottom: 5 * u, letterSpacing: eyebrowTracking(t.winner_headline, u, rtl(model)) }]}>{t.winner_headline}</StageText>
            </Rise>
          ) : null}
          <Animated.View
            style={{
              alignSelf: "stretch",
              alignItems: "center",
              opacity: land,
              transform: reduced ? undefined : [{ scale: land.interpolate({ inputRange: [0, 1], outputRange: [1.35, 1] }) }],
            }}
          >
            <StageText
              rtl={model.language === "he"}
              style={[styles.winner, textDir, { fontSize: nameSize, lineHeight: nameSize * 1.04 }, Platform.OS === "web" ? ({ textShadow: `0 0 ${10 * u}px ${STAGE.champagneSoft}` } as object) : { textShadowColor: STAGE.champagneSoft, textShadowRadius: 10 * u }]}
              accessibilityRole="header"
            >
              {name}
            </StageText>
            {winner?.tag ? <StageText rtl={model.language === "he"} style={[styles.tag, textDir, { fontSize: 3.4 * u, marginTop: 2.4 * u }]}>{winner.tag}</StageText> : null}
          </Animated.View>
          <Rise still={still} reduced={reduced} distance={3 * u} delay={600}>
            <View style={{ width: 14 * u, height: 0.55 * u, borderRadius: u, backgroundColor: STAGE.champagne, marginTop: 7 * u, marginBottom: 5.5 * u }} />
          </Rise>
          <Rise still={still} reduced={reduced} distance={3 * u} delay={800}>
            <StageText rtl={model.language === "he"} style={[styles.prize, textDir, { fontSize: prizeSize, lineHeight: prizeSize * 1.25 }]}>{model.prize}</StageText>
          </Rise>
          {t.congrats_message ? (
            <Rise still={still} reduced={reduced} distance={3 * u} delay={1050}>
              <StageText rtl={model.language === "he"} style={[styles.sub, textDir, { fontSize: msgSize, lineHeight: msgSize * 1.42, marginTop: 3.5 * u }]}>{t.congrats_message}</StageText>
            </Rise>
          ) : null}
        </FitColumn>
      </View>
      {t.closing_message ? (
        <Animated.View style={[styles.closing, { bottom: insetBottom + 8 * u, paddingHorizontal: 10 * u, opacity: closing }]}>
          <StageText rtl={model.language === "he"} style={[styles.closingText, textDir, { fontSize: fitFontSize(t.closing_message, 3.6 * u, 3.1 * u, 50), lineHeight: 5 * u }]}>{t.closing_message}</StageText>
        </Animated.View>
      ) : null}
      {!still && !reduced ? (
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { opacity: flash }, gradient("radial-gradient(70% 45% at 50% 47%, #ffffff, rgba(255,255,255,0.55) 45%, rgba(255,255,255,0) 80%)")]}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stage: { overflow: "hidden", position: "relative" },
  center: { alignItems: "center", justifyContent: "center" },
  logo: { position: "absolute", left: "50%" },
  badge: { position: "absolute", backgroundColor: STAGE.rehearsal, borderRadius: 999, zIndex: 20 },
  badgeText: { color: "#0a0a0b", fontWeight: "800", letterSpacing: 1.2, textTransform: "uppercase" },
  hint: { position: "absolute", color: "rgba(244,244,245,0.55)", fontWeight: "600", letterSpacing: 0.4, textAlign: "center" },
  eyebrow: { color: STAGE.inkSoft, fontWeight: "800", textTransform: "uppercase", textAlign: "center" },
  title: { color: STAGE.ink, fontWeight: "900", textAlign: "center", letterSpacing: -0.3 },
  sub: { color: STAGE.inkSoft, fontWeight: "500", textAlign: "center" },
  prizeBlock: { alignItems: "center", alignSelf: "stretch", backgroundColor: "rgba(255,255,255,0.045)", borderWidth: StyleSheet.hairlineWidth, borderColor: "rgba(255,255,255,0.12)" },
  prize: { color: STAGE.ink, fontWeight: "700", textAlign: "center" },
  beat: { color: STAGE.ink, fontWeight: "900", textAlign: "center", fontVariant: ["tabular-nums"] },
  winner: { color: STAGE.ink, fontWeight: "900", textAlign: "center", letterSpacing: -0.4 },
  tag: { color: STAGE.inkFaint, fontWeight: "700", textAlign: "center", letterSpacing: 0.6 },
  closing: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  closingText: { color: STAGE.inkFaint, fontWeight: "600", textAlign: "center" },
  clock: { flexDirection: "row", justifyContent: "center" },
  clockGroup: { flexDirection: "row", alignItems: "center" },
  clockDigit: { color: STAGE.ink, fontWeight: "800", fontVariant: ["tabular-nums"], letterSpacing: -0.5 },
  clockColon: { color: STAGE.inkFaint, fontWeight: "600" },
});
