import { useCallback, useMemo, useState } from "react";
import { rpcGetSubscriptionTermsStatus } from "../lib/subscriptionTerms";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { theme } from "../theme";
import { useI18n } from "../context/I18nContext";
import { supabase } from "../lib/supabase";
import { AppSearchField } from "../components/AppSearchField";
import { EmptyState } from "../components/EmptyState";
import { ListRowSkeleton } from "../components/ListRowSkeleton";
import { PrimaryButton } from "../components/PrimaryButton";
import { SlidingPillTabBar } from "../components/SlidingPillTabBar";
import { FadeSlideIn } from "../components/FadeSlideIn";
import { ManagerMoneyHubTabs } from "../components/ManagerOverviewTabs";
import { formatISODateFull } from "../lib/dateFormat";
import type { LanguageCode } from "../i18n/translations";
import {
  rpcListActiveSubscriptions,
  rpcListSubscriptionHistory,
  type SubscriptionHistoryRow,
  type SubscriptionListRow,
} from "../lib/subscriptions";
import { rowFlipFor } from "../lib/layoutDirection";
import { fetchPayeeSearchInfo, matchesSubscriptionSearch, type PayeeSearchMap } from "../lib/subscriptionSearch";
import { balanceKey, fetchAccountBalances, type AccountBalanceMap } from "../lib/paymentReminders";
import { weeklySessionsText } from "../lib/subscriptionPlanText";
import { SegmentedChoice } from "../components/SegmentedChoice";
import { withUnlimited } from "../lib/subscriptions";
import { displayMoney } from "../lib/displayFormat";
import { useScreenContentStyle } from "../hooks/useScreenLayout";
import { usePerfScreen } from "../hooks/usePerfScreen";

type Tab = "active" | "history";

function statusLabelKey(status: string): string {
  switch (status) {
    case "active":
      return "subscriptions.statusActive";
    case "frozen":
      return "subscriptions.statusFrozen";
    case "scheduled":
      return "subscriptions.statusScheduled";
    case "stopped":
      return "subscriptions.statusStopped";
    case "completed":
      return "subscriptions.statusCompleted";
    case "superseded":
      return "subscriptions.statusSuperseded";
    default:
      return "subscriptions.statusActive";
  }
}

export function ManagerSubscriptionsScreen() {
  const { t, language, isRTL } = useI18n();
  const screenContent = useScreenContentStyle("standard");

  const [tab, setTab] = useState<Tab>("active");
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<SubscriptionListRow[]>([]);
  const [history, setHistory] = useState<SubscriptionHistoryRow[]>([]);
  const [loading, setLoading] = useState(true);
  usePerfScreen("manager.subscriptions", !loading);
  const [error, setError] = useState<string | null>(null);
  const [awaitingTerms, setAwaitingTerms] = useState<Set<string>>(new Set());
  // The account (or family) balance, the same figure as the search chips and the payment-reminder card.
  const [balances, setBalances] = useState<AccountBalanceMap | null>(null);
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "frozen" | "scheduled">("all");
  const [searchInfo, setSearchInfo] = useState<PayeeSearchMap>(new Map());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [a, h] = await Promise.all([rpcListActiveSubscriptions(supabase), rpcListSubscriptionHistory(supabase)]);
      // The balance is extra information on the row; without it the list is still right, so a failure only hides it.
      fetchAccountBalances()
        .then(setBalances)
        .catch(() => setBalances(null));
      setActive(a);
      setHistory(h);
      fetchPayeeSearchInfo(supabase, [...a, ...h])
        .then(setSearchInfo)
        .catch(() => setSearchInfo(new Map()));
      // Terms status is informational here (the server enforces the hold); a failure just hides the chip.
      rpcGetSubscriptionTermsStatus(supabase, a.map((r) => r.subscription_id))
        .then((m) => setAwaitingTerms(new Set(Object.values(m).filter((x) => x.status === "pending").map((x) => x.subscription_id))))
        .catch(() => setAwaitingTerms(new Set()));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("subscriptions.errorLoad"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  // Refetch every time this screen regains focus (e.g. returning from Create/Edit/Freeze/Stop/
  // Reactivate, which are now separate pushed routes, not modals that could refresh state inline).
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  const filteredActive = useMemo(
    () =>
      active.filter(
        (r) =>
          matchesSubscriptionSearch(r.payee_display_name, searchInfo.get(r.payee_id), query) &&
          (statusFilter === "all" || (statusFilter === "frozen" ? r.is_frozen : r.display_status === statusFilter && !r.is_frozen))
      ),
    [active, query, searchInfo, statusFilter]
  );

  const filteredHistory = useMemo(
    () => history.filter((r) => matchesSubscriptionSearch(r.payee_display_name, searchInfo.get(r.payee_id), query)),
    [history, query, searchInfo]
  );

  const tabs = useMemo(
    () => [
      { id: "active" as const, label: t("subscriptions.tabActive") },
      { id: "history" as const, label: t("subscriptions.tabHistory") },
    ],
    [t]
  );

  return (
    <View style={styles.screen}>
      <ManagerMoneyHubTabs />
      <ScrollView style={styles.scroll} contentContainerStyle={[styles.content, screenContent]} keyboardShouldPersistTaps="handled">
        <View style={[styles.headerRow, rowFlipFor(isRTL) && styles.headerRowRtl]}>
          <Text style={[styles.title, isRTL && styles.rtl]}>{t("subscriptions.title")}</Text>
          <PrimaryButton
            label={t("subscriptions.create")}
            onPress={() => router.push("/(app)/manager/subscriptions/create")}
            style={styles.createBtn}
          />
        </View>

        <SlidingPillTabBar tabs={tabs} active={tab} onChange={(id) => setTab(id as Tab)} style={styles.tabBar} />

        <AppSearchField
          value={query}
          onChangeText={setQuery}
          onSearch={() => {}}
          placeholder={t("subscriptions.searchPlaceholder")}
          isRTL={isRTL}
          style={styles.search}
        />

        {tab === "active" ? (
          <SegmentedChoice<"all" | "active" | "frozen" | "scheduled">
            options={[
              { value: "all", label: t("subscriptions.filterAll") },
              { value: "active", label: t("subscriptions.statusActive") },
              { value: "frozen", label: t("subscriptions.statusFrozen") },
              { value: "scheduled", label: t("subscriptions.filterScheduled") },
            ]}
            value={statusFilter}
            onChange={setStatusFilter}
            isRTL={isRTL}
            accessibilityLabel={t("subscriptions.filterLabel")}
            style={styles.filter}
          />
        ) : null}

        <FadeSlideIn key={tab} style={styles.body}>
          {loading ? (
            <View style={styles.skeletons}>
              <ListRowSkeleton />
              <ListRowSkeleton />
              <ListRowSkeleton />
            </View>
          ) : error ? (
            <EmptyState
              tone="error"
              title={t("subscriptions.errorLoad")}
              actionLabel={t("subscriptions.retry")}
              onAction={() => void load()}
              isRTL={isRTL}
            />
          ) : tab === "active" ? (
            filteredActive.length === 0 ? (
              <EmptyState icon="list-outline" title={t("subscriptions.emptyActiveTitle")} body={t("subscriptions.emptyActiveBody")} isRTL={isRTL} />
            ) : (
              filteredActive.map((row) => (
                <ActiveSubscriptionRow
                  key={row.subscription_id}
                  row={row}
                  language={language}
                  isRTL={isRTL}
                  t={t}
                  awaitingTerms={awaitingTerms.has(row.subscription_id)}
                  balance={balances?.[balanceKey(row.payee_is_manual ? "manual" : "app", row.payee_id)]}
                  familyName={searchInfo.get(row.payee_id)?.familyName ?? null}
                  onPress={() => router.push(`/(app)/manager/subscriptions/${row.subscription_id}`)}
                />
              ))
            )
          ) : filteredHistory.length === 0 ? (
            <EmptyState icon="archive-outline" title={t("subscriptions.emptyHistoryTitle")} body={t("subscriptions.emptyHistoryBody")} isRTL={isRTL} />
          ) : (
            filteredHistory.map((row) => (
              <HistorySubscriptionRow
                key={row.subscription_id}
                row={row}
                isRTL={isRTL}
                t={t}
                onPress={() => router.push(`/(app)/manager/subscriptions/${row.subscription_id}`)}
              />
            ))
          )}
        </FadeSlideIn>
      </ScrollView>
    </View>
  );
}

function ActiveSubscriptionRow({
  row,
  language,
  isRTL,
  t,
  awaitingTerms,
  balance,
  familyName,
  onPress,
}: {
  row: SubscriptionListRow;
  language: LanguageCode;
  isRTL: boolean;
  t: (k: string) => string;
  awaitingTerms?: boolean;
  balance?: { balance: number | null; is_family: boolean };
  familyName?: string | null;
  onPress: () => void;
}) {
  return (
    <Pressable style={({ pressed }) => [styles.row, pressed && styles.rowPressed]} onPress={onPress} accessibilityRole="button">
      <View style={[styles.rowTop, rowFlipFor(isRTL) && styles.rowTopRtl]}>
        <Text style={[styles.rowName, isRTL && styles.rtl]} numberOfLines={1}>
          {row.payee_display_name}
        </Text>
        <View style={[styles.badges, rowFlipFor(isRTL) && styles.badgesRtl]}>
          {awaitingTerms ? (
            <View style={[styles.badge, styles.badgeTerms]}>
              <Text style={styles.badgeText}>{t("subscriptions.terms.pendingChip")}</Text>
            </View>
          ) : null}
          {row.is_frozen ? (
            <View style={[styles.badge, styles.badgeFrozen]}>
              <Text style={styles.badgeText}>{t("subscriptions.frozenBadge")}</Text>
            </View>
          ) : null}
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{t(statusLabelKey(row.display_status))}</Text>
          </View>
        </View>
      </View>
      {familyName ? (
        <Text style={[styles.rowFamily, isRTL && styles.rtl]} numberOfLines={1}>
          {t("subscriptions.detail.familyTag").replace("{name}", familyName)}
        </Text>
      ) : null}
      <Text style={[styles.rowSub, isRTL && styles.rtl]}>
        {weeklySessionsText(withUnlimited(row.current_weekly_limits, row.unlimited_tiers), t).join(" · ")} ·{" "}
        {t("athleteSubscription.priceLine").replace("{price}", displayMoney(row.monthly_price_ils))}
      </Text>
      {row.next_billing_date ? (
        <Text style={[styles.rowMetaText, isRTL && styles.rtl]}>
          {t(row.display_status === "scheduled" ? "subscriptions.overview.firstChargeLabel" : "subscriptions.rowNextBilling")}: {formatISODateFull(row.next_billing_date, language)}
        </Text>
      ) : null}
      {balance?.balance != null && Math.abs(balance.balance) > 0.005 ? (
        <Text style={[styles.rowBalance, balance.balance > 0 && styles.rowOwes, isRTL && styles.rtl]}>
          {balance.balance > 0
            ? t(balance.is_family ? "subscriptions.rowFamilyOwes" : "billing.balanceOwes").replace("{n}", displayMoney(balance.balance))
            : t("billing.balanceCredit").replace("{n}", displayMoney(-balance.balance))}
        </Text>
      ) : null}
    </Pressable>
  );
}

function HistorySubscriptionRow({
  row,
  isRTL,
  t,
  onPress,
}: {
  row: SubscriptionHistoryRow;
  isRTL: boolean;
  t: (k: string) => string;
  onPress: () => void;
}) {
  return (
    <Pressable style={({ pressed }) => [styles.row, pressed && styles.rowPressed]} onPress={onPress} accessibilityRole="button">
      <View style={[styles.rowTop, rowFlipFor(isRTL) && styles.rowTopRtl]}>
        <Text style={[styles.rowName, isRTL && styles.rtl]} numberOfLines={1}>
          {row.payee_display_name}
        </Text>
        <View style={[styles.badges, rowFlipFor(isRTL) && styles.badgesRtl]}>
          {row.is_tombstoned ? (
            <View style={[styles.badge, styles.badgeMuted]}>
              <Text style={styles.badgeText}>{t("subscriptions.tombstonedBadge")}</Text>
            </View>
          ) : (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{t(statusLabelKey(row.display_status))}</Text>
            </View>
          )}
        </View>
      </View>
      <Text style={[styles.rowSub, isRTL && styles.rtl]}>{t("athleteSubscription.priceLine").replace("{price}", displayMoney(row.monthly_price_ils))}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.colors.backgroundAlt },
  scroll: { flex: 1 },
  content: { paddingHorizontal: theme.spacing.md, paddingTop: theme.spacing.sm, paddingBottom: 40 },
  // Wraps so "New subscription" drops below the title instead of running off narrow screens.
  headerRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: theme.spacing.sm, marginBottom: theme.spacing.sm },
  headerRowRtl: { flexDirection: "row-reverse" },
  title: { ...theme.typography.headline, color: theme.colors.text },
  createBtn: { flexShrink: 0 },
  tabBar: { marginBottom: theme.spacing.sm },
  search: { marginBottom: theme.spacing.md },
  body: { gap: theme.spacing.sm },
  skeletons: { gap: theme.spacing.sm },
  row: {
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.colors.borderMuted,
    padding: theme.spacing.md,
    gap: 4,
    marginBottom: theme.spacing.sm,
  },
  rowPressed: { opacity: 0.85 },
  rowTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: theme.spacing.sm },
  rowTopRtl: { flexDirection: "row-reverse" },
  rowName: { fontSize: 15, fontWeight: "800", color: theme.colors.text, flex: 1 },
  badges: { flexDirection: "row", gap: 6 },
  badgesRtl: { flexDirection: "row-reverse" },
  badge: { paddingVertical: 3, paddingHorizontal: 8, borderRadius: theme.radius.full, backgroundColor: theme.colors.surfaceElevated },
  badgeFrozen: { backgroundColor: "#2a2a3f" },
  badgeTerms: { backgroundColor: theme.colors.warningBg },
  badgeMuted: { backgroundColor: theme.colors.borderMuted },
  badgeText: { fontSize: 11, fontWeight: "800", color: theme.colors.textMuted },
  filter: { marginBottom: theme.spacing.md },
  rowBalance: { fontSize: 13, fontWeight: "800", color: theme.colors.textMuted },
  rowOwes: { color: theme.colors.error },
  rowFamily: { fontSize: 12, fontWeight: "700", color: theme.colors.textMuted },
  rowSub: { fontSize: 14, fontWeight: "700", color: theme.colors.text },
  rowMeta: { flexDirection: "row", gap: theme.spacing.md, flexWrap: "wrap" },
  rowMetaRtl: { flexDirection: "row-reverse" },
  rowMetaText: { fontSize: 12, fontWeight: "600", color: theme.colors.textSoft },
  rtl: { textAlign: "right", writingDirection: "rtl" },
});
