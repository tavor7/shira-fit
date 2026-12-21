/**
 * Manager giveaways: upcoming (with live countdowns), completed (with winners) and cancelled. Refreshes on focus, on
 * resume and on pull; countdowns tick against the server clock.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { theme } from "../theme";
import { STAGE } from "../components/giveaway/stageKit";
import { useI18n } from "../context/I18nContext";
import { useScreenContentStyle } from "../hooks/useScreenLayout";
import { useRefetchOnResume } from "../hooks/useRefetchOnResume";
import { AppText } from "../components/AppText";
import { AppIcon } from "../components/AppIcon";
import { PrimaryButton } from "../components/PrimaryButton";
import { SegmentedChoice } from "../components/SegmentedChoice";
import { EmptyState, ErrorState } from "../components/EmptyState";
import { ListRowSkeleton } from "../components/ListRowSkeleton";
import { FadeSlideIn } from "../components/FadeSlideIn";
import { ManagerStudioSetupTabs } from "../components/ManagerOverviewTabs";
import { rowFlipFor } from "../lib/layoutDirection";
import { formatDateTimeForDisplay } from "../lib/dateFormat";
import { countdownParts, timingState } from "../lib/giveaways/schedule";
import { fetchServerOffsetMs, listGiveaways, type GiveawayListItem } from "../lib/giveaways/api";

/** The giveaway reveal's champagne, reused for winner details in the manager screens. */
const GIVEAWAY_ACCENT = STAGE.champagne;

type Tab = "upcoming" | "completed" | "cancelled";

function fill(s: string, params: Record<string, string | number>) {
  return Object.entries(params).reduce((acc, [k, v]) => acc.split(`{${k}}`).join(String(v)), s);
}

export function formatRemaining(ms: number): string {
  const p = countdownParts(ms);
  const hms = `${String(p.hours).padStart(2, "0")}:${String(p.minutes).padStart(2, "0")}:${String(p.seconds).padStart(2, "0")}`;
  return p.days ? `${p.days}d ${hms}` : hms;
}

export default function GiveawaysListScreen() {
  const { t, isRTL, language } = useI18n();
  const content = useScreenContentStyle("standard");
  const [items, setItems] = useState<GiveawayListItem[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [refreshing, setRefreshing] = useState(false);
  const [tab, setTab] = useState<Tab>("upcoming");
  const [offset, setOffset] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const [list, o] = await Promise.all([listGiveaways(), fetchServerOffsetMs()]);
      setItems(list);
      setOffset(o);
      setState("ready");
    } catch {
      setState((s) => (s === "ready" ? s : "error"));
    }
  }, []);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );
  useRefetchOnResume(() => void load(), () => true, 5_000);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const serverNow = now + offset;
  const groups = useMemo(() => {
    const upcoming = items
      .filter((g) => g.status === "scheduled")
      .sort((a, b) => (a.scheduled_at ? Date.parse(a.scheduled_at) : 0) - (b.scheduled_at ? Date.parse(b.scheduled_at) : 0));
    const completed = items.filter((g) => g.status === "completed").sort((a, b) => Date.parse(b.completed_at ?? b.updated_at) - Date.parse(a.completed_at ?? a.updated_at));
    const cancelled = items.filter((g) => g.status === "cancelled");
    return { upcoming, completed, cancelled };
  }, [items]);
  const fmt = new Intl.NumberFormat(language === "he" ? "he-IL" : "en-US");
  const list = groups[tab];
  const row = rowFlipFor(isRTL) ? styles.rowRtl : null;

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.content, content]}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} tintColor={theme.colors.text} />}
    >
      <ManagerStudioSetupTabs />
      <AppText variant="display" isRTL={isRTL}>{t("giveaways.list.title")}</AppText>
      <AppText variant="secondary" muted isRTL={isRTL}>{t("giveaways.list.hint")}</AppText>
      <PrimaryButton label={t("giveaways.list.new")} onPress={() => router.push("/(app)/manager/giveaways/new" as never)} />
      <SegmentedChoice
        options={(["upcoming", "completed", "cancelled"] as Tab[]).map((v) => ({ value: v, label: t(`giveaways.list.tab.${v}`) }))}
        value={tab}
        onChange={(v) => setTab(v as Tab)}
        isRTL={isRTL}
      />
      {state === "loading" ? (
        <View style={{ gap: 8 }}>
          <ListRowSkeleton />
          <ListRowSkeleton />
        </View>
      ) : state === "error" ? (
        <ErrorState title={t("giveaways.list.loadError")} actionLabel={t("giveaways.present.retry")} onAction={() => void load()} isRTL={isRTL} />
      ) : list.length === 0 ? (
        <EmptyState
          title={t(tab === "upcoming" ? "giveaways.list.emptyUpcoming" : tab === "completed" ? "giveaways.list.emptyCompleted" : "giveaways.list.emptyCancelled")}
          icon="gift-outline"
          isRTL={isRTL}
        />
      ) : (
        <View style={styles.list}>
          {list.map((g, i) => {
            const timing = timingState(g, serverNow);
            const status =
              timing === "upcoming" && g.scheduled_at
                ? fill(t("giveaways.status.upcoming"), { time: formatRemaining(Date.parse(g.scheduled_at) - serverNow) })
                : t(`giveaways.status.${timing}`);
            return (
              <FadeSlideIn key={g.id} delay={Math.min(i, theme.motion.maxStaggerIndex) * 30}>
                <Pressable
                  onPress={() => router.push(`/(app)/manager/giveaways/${g.id}` as never)}
                  style={({ pressed }) => [styles.card, timing === "due" && styles.cardDue, pressed && { opacity: 0.9 }]}
                  accessibilityRole="button"
                >
                  <View style={[styles.cardRow, row]}>
                    <View style={[styles.icon, timing === "due" && styles.iconDue]}>
                      <AppIcon name={g.status === "completed" ? "trophy-outline" : "gift-outline"} size="md" color={timing === "due" ? theme.colors.ctaText : theme.colors.textMuted} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <AppText variant="title" isRTL={isRTL} numberOfLines={2}>{g.title}</AppText>
                      <AppText variant="secondary" muted isRTL={isRTL} numberOfLines={1}>{g.prize}</AppText>
                      <AppText variant="caption" color={timing === "due" ? theme.colors.text : theme.colors.textSoft} isRTL={isRTL} style={{ fontVariant: ["tabular-nums"] }}>
                        {status}
                        {g.scheduled_at && timing !== "completed" ? ` · ${formatDateTimeForDisplay(g.scheduled_at, language)}` : ""}
                        {` · ${fill(t("giveaways.list.entries"), { n: fmt.format(g.participant_count) })}`}
                      </AppText>
                      {g.draw ? (
                        <AppText variant="caption" color={GIVEAWAY_ACCENT} isRTL={isRTL}>{fill(t("giveaways.list.winner"), { name: g.draw.winner_name })}</AppText>
                      ) : null}
                    </View>
                    <AppIcon name={isRTL ? "chevron-back" : "chevron-forward"} size="sm" color={theme.colors.textSoft} />
                  </View>
                </Pressable>
              </FadeSlideIn>
            );
          })}
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.colors.backgroundAlt },
  content: { padding: theme.spacing.md, paddingBottom: theme.spacing.xl, gap: theme.spacing.md },
  rowRtl: { flexDirection: "row-reverse" },
  list: { gap: theme.spacing.sm },
  card: { padding: theme.spacing.md, borderRadius: theme.radius.lg, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.borderMuted },
  cardDue: { borderColor: theme.colors.cta },
  cardRow: { flexDirection: "row", alignItems: "center", gap: theme.spacing.sm },
  icon: { width: 40, height: 40, borderRadius: theme.radius.sm, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.surfaceElevated },
  iconDue: { backgroundColor: theme.colors.cta },
});
