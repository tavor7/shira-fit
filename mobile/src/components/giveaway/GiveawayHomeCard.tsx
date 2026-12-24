/**
 * Home countdown card, switching to "It's time" at the scheduled moment (server clock).
 *   - manager: the next scheduled giveaway once it is within a day, or at any time if it is shown on every home
 *     screen; opens the giveaway.
 *   - everyone (athlete and coach homes): giveaways a manager chose to show on every home screen, until drawn or
 *     cancelled; opens the read-only full-screen countdown.
 * Shows nothing when there is no such giveaway.
 */
import { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { theme } from "../../theme";
import { useI18n } from "../../context/I18nContext";
import { AppText } from "../AppText";
import { AppIcon } from "../AppIcon";
import { gradient } from "./stageKit";
import { countdownParts } from "../../lib/giveaways/schedule";
import { fetchServerOffsetMs, listHomeCountdowns, listScheduledGiveaways } from "../../lib/giveaways/api";
import { formatDateTimeForDisplay } from "../../lib/dateFormat";

const SHOW_WITHIN_MS = 24 * 60 * 60 * 1000;

type Scheduled = { id: string; title: string; scheduled_at: string | null; home_audience?: "none" | "everyone" };

export function GiveawayHomeCard({ style, audience = "manager" }: { style?: StyleProp<ViewStyle>; audience?: "manager" | "everyone" }) {
  const forManager = audience === "manager";
  const { t, isRTL, language } = useI18n();
  const [items, setItems] = useState<Scheduled[]>([]);
  const [offset, setOffset] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const [list, o] = await Promise.all([forManager ? listScheduledGiveaways() : listHomeCountdowns(), fetchServerOffsetMs()]);
      setItems(list);
      setOffset(o);
    } catch {
      // The card is optional; the giveaways screen shows load errors.
    }
  }, [forManager]);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  const serverNow = now + offset;
  const next = items
    .filter((g) => g.scheduled_at && (!forManager || g.home_audience === "everyone" || Date.parse(g.scheduled_at) - serverNow < SHOW_WITHIN_MS) && serverNow - Date.parse(g.scheduled_at) < 6 * 3600 * 1000)
    .sort((a, b) => Date.parse(a.scheduled_at!) - Date.parse(b.scheduled_at!))[0];

  useEffect(() => {
    if (!next) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [next]);

  if (!next) return null;
  const at = Date.parse(next.scheduled_at!);
  const due = at <= serverNow;
  const p = countdownParts(at - serverNow);
  const cells = [
    { v: p.days * 24 + p.hours, l: t("giveaways.stage.hours") },
    { v: p.minutes, l: t("giveaways.stage.minutes") },
    { v: p.seconds, l: t("giveaways.stage.seconds") },
  ];
  return (
    <View style={style}>
    <Pressable
      onPress={() => router.push((forManager ? `/(app)/manager/giveaways/${next.id}` : `/(app)/giveaway/${next.id}`) as never)}
      style={({ pressed }) => [styles.card, due && styles.cardDue, pressed && { opacity: 0.92 }]}
      accessibilityRole="button"
      accessibilityLabel={`${t("giveaways.home.cardTitle")}: ${next.title}`}
    >
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.glow, gradient("radial-gradient(80% 90% at 100% 0%, rgba(217,194,144,0.12), rgba(217,194,144,0) 60%)")]} />
      <View style={[styles.head, isRTL && styles.rowRtl]}>
        <AppIcon name="gift-outline" size="sm" color={theme.colors.textMuted} />
        <AppText variant="label" muted isRTL={isRTL} style={{ flex: 1 }}>{t("giveaways.home.cardTitle")}</AppText>
        <AppText variant="caption" soft>{formatDateTimeForDisplay(next.scheduled_at!, language)}</AppText>
      </View>
      <AppText variant="headline" isRTL={isRTL} numberOfLines={2}>{next.title}</AppText>
      {due ? (
        <AppText variant="title" isRTL={isRTL}>{t("giveaways.status.due")}</AppText>
      ) : (
        <View style={[styles.clock, { direction: "ltr" }]}>
          {cells.map((c) => (
            <View key={c.l} style={styles.cell}>
              <AppText variant="display" style={styles.digit}>{String(c.v).padStart(2, "0")}</AppText>
              <AppText variant="caption" soft>{c.l}</AppText>
            </View>
          ))}
        </View>
      )}
      <View style={styles.cta}>
        <AppText variant="buttonCompact" color={theme.colors.ctaText}>{t(forManager ? "giveaways.home.open" : "giveaways.home.watch")}</AppText>
      </View>
    </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: theme.spacing.sm, padding: theme.spacing.md, borderRadius: theme.radius.lg, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.borderMuted, overflow: "hidden" },
  cardDue: { borderColor: theme.colors.cta },
  glow: { borderRadius: theme.radius.lg },
  head: { flexDirection: "row", alignItems: "center", gap: 6 },
  rowRtl: { flexDirection: "row-reverse" },
  clock: { flexDirection: "row", gap: theme.spacing.xs },
  cell: { flex: 1, alignItems: "center", paddingVertical: 8, borderRadius: theme.radius.md, backgroundColor: theme.colors.surfaceElevated, borderWidth: 1, borderColor: theme.colors.border },
  digit: { fontSize: 26, lineHeight: 30, fontVariant: ["tabular-nums"] },
  cta: { minHeight: 44, borderRadius: theme.radius.md, backgroundColor: theme.colors.cta, alignItems: "center", justifyContent: "center" },
});
