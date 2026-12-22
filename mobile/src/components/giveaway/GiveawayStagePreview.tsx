/**
 * Editor preview: a small, static render of each presentation screen with the manager's current (unsaved) text, plus
 * a mock of the "it's time" notification. Uses the real GiveawayStage in `still` mode, so what the manager sees here
 * is exactly how the copy wraps and scales on the full-screen stage.
 */
import { useMemo } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { theme } from "../../theme";
import { resolveAllContent, type GiveawayContent, type GiveawayLanguage } from "../../lib/giveaways/content";
import { buildReelSequence, REDUCED_TARGET_ROW, type ReelEntry } from "../../lib/giveaways/reel";
import { GiveawayStage } from "./GiveawayStage";
import { stageLabelsFor } from "./GiveawayPresentation";
import type { StagePhase } from "./StageFx.types";
import { Chevron } from "./stageKit";

export type PreviewScreen = "notification" | "countdown" | "standby" | "intro" | "countdown321" | "draw" | "reveal";

export const PREVIEW_SCREENS: readonly PreviewScreen[] = ["notification", "countdown", "standby", "intro", "countdown321", "draw", "reveal"];

const PHASE: Record<Exclude<PreviewScreen, "notification">, StagePhase> = {
  countdown: "countdownScreen",
  standby: "standby",
  intro: "intro",
  countdown321: "countdown",
  draw: "draw",
  reveal: "reveal",
};

type Props = {
  language: GiveawayLanguage;
  title: string;
  prize: string;
  content: GiveawayContent;
  entries: readonly ReelEntry[];
  /** Sample winner for the draw and reveal screens. */
  winnerIndex?: number;
  scheduledAtMs: number | null;
  serverOffsetMs?: number;
  /** The screens to offer, in order (default: all). */
  screens?: readonly PreviewScreen[];
  screen: PreviewScreen;
  onScreenChange: (s: PreviewScreen) => void;
  width: number;
  screenLabel: (s: PreviewScreen) => string;
  notificationHint: string;
  rehearsal?: boolean;
};

export function GiveawayStagePreview({ language, title, prize, content, entries, winnerIndex = 0, scheduledAtMs, serverOffsetMs = 0, screens = PREVIEW_SCREENS, screen, onScreenChange, width, screenLabel, notificationHint, rehearsal }: Props) {
  const height = Math.round((width * 16) / 9);
  const safeEntries = entries.length >= 2 ? entries : [{ name: title || "—", tag: null }, { name: prize || "—", tag: null }];
  const w = Math.min(Math.max(0, winnerIndex), safeEntries.length - 1);
  const text = useMemo(() => resolveAllContent(content, language, { title, prize, count: safeEntries.length }), [content, language, title, prize, safeEntries.length]);
  const sequence = useMemo(() => buildReelSequence(safeEntries.length, w, 7, REDUCED_TARGET_ROW), [safeEntries.length, w]);
  const labels = useMemo(() => stageLabelsFor(language), [language]);
  const rtl = language === "he";

  return (
    <View style={styles.wrap}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabsScroll} contentContainerStyle={styles.tabs}>
        {screens.map((s) => {
          const on = s === screen;
          return (
            <Pressable
              key={s}
              onPress={() => onScreenChange(s)}
              style={[styles.tab, on && styles.tabOn]}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
            >
              <Text style={[styles.tabText, on && styles.tabTextOn]}>{screenLabel(s)}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
      <View style={[styles.frame, { width, height }]}>
        {screen === "notification" ? (
          <View style={[styles.notifStage, { width, height }]}>
            <View style={[styles.notif, rtl && styles.notifRtl]}>
              <View style={styles.notifIcon}>
                <Chevron size={18} color="#0a0a0b" />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[styles.notifApp, rtl && styles.rtlText]}>Shira Fit</Text>
                <Text style={[styles.notifTitle, rtl && styles.rtlText]}>{text.notification_title}</Text>
                <Text style={[styles.notifBody, rtl && styles.rtlText]}>{text.notification_body}</Text>
              </View>
            </View>
            <Text style={styles.notifHint}>{notificationHint}</Text>
          </View>
        ) : (
          <View style={{ direction: rtl ? "rtl" : "ltr" }}>
            <GiveawayStage
              model={{ language, title, prize, text, entries: safeEntries }}
              labels={labels}
              phase={PHASE[screen]}
              width={width}
              height={height}
              beat={3}
              sequence={sequence}
              winner={safeEntries[w]}
              drawStartAt={null}
              revealAt={screen === "reveal" ? 1 : null}
              scheduledAtMs={scheduledAtMs ?? Date.now() + 2 * 3600 * 1000 + 14 * 60 * 1000}
              serverOffsetMs={serverOffsetMs}
              reduced={false}
              still
              rehearsal={rehearsal}
            />
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: theme.spacing.sm, alignItems: "center" },
  tabsScroll: { alignSelf: "stretch", flexGrow: 0 },
  tabs: { gap: 6, paddingHorizontal: 2 },
  tab: {
    minHeight: theme.controls.chipHeight,
    paddingHorizontal: 12,
    borderRadius: theme.radius.full,
    backgroundColor: theme.colors.surfaceElevated,
    borderWidth: 1,
    borderColor: theme.colors.border,
    justifyContent: "center",
  },
  tabOn: { backgroundColor: theme.colors.cta, borderColor: theme.colors.cta },
  tabText: { ...theme.typography.tab, color: theme.colors.textMuted },
  tabTextOn: { color: theme.colors.ctaText },
  frame: { borderRadius: 22, overflow: "hidden", borderWidth: 1, borderColor: theme.colors.border, backgroundColor: "#050506" },
  notifStage: { backgroundColor: "#0b0b0d", padding: 14, justifyContent: "flex-start", paddingTop: 40, gap: 10 },
  notif: { flexDirection: "row", gap: 10, padding: 12, borderRadius: 16, backgroundColor: "rgba(60,60,67,0.55)", alignItems: "flex-start" },
  notifRtl: { flexDirection: "row-reverse" },
  notifIcon: { width: 32, height: 32, borderRadius: 8, backgroundColor: theme.colors.cta, alignItems: "center", justifyContent: "center" },
  notifApp: { color: "rgba(244,244,245,0.6)", fontSize: 11, fontWeight: "600" },
  notifTitle: { color: theme.colors.text, fontSize: 14, fontWeight: "700", marginTop: 2 },
  notifBody: { color: "rgba(244,244,245,0.85)", fontSize: 13, lineHeight: 18, marginTop: 2 },
  notifHint: { color: theme.colors.textSoft, fontSize: 12, textAlign: "center" },
  rtlText: { textAlign: "right" },
});
