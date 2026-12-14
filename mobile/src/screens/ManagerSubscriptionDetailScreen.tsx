import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { theme } from "../theme";
import { useI18n } from "../context/I18nContext";
import { useToast } from "../context/ToastContext";
import { supabase } from "../lib/supabase";
import { EmptyState } from "../components/EmptyState";
import { AppModal } from "../components/AppModal";
import { PrimaryButton } from "../components/PrimaryButton";
import { AppIcon } from "../components/AppIcon";
import { WeeklyAllowanceMeter } from "../components/WeeklyAllowanceMeter";
import { AccountSummaryCard } from "../components/AccountSummaryCard";
import { AddAccountPaymentModal } from "../components/AddAccountPaymentModal";
import { SubscriptionPreviewSheet } from "../components/subscriptions/SubscriptionPreviewSheet";
import { formatISODateDayMonth, formatISODateFull } from "../lib/dateFormat";
import { studioTodayIso, weekBoundsSunday, addStudioWeeksIso } from "../lib/studioWeek";
import { tierUsageFromRow, sessionsLeftLabel, usedOfLimitLabel, extraSessionsLabel } from "../lib/athleteSubscription";
import {
  currentEffectiveChargeAmount,
  fetchSubscriptionPayments,
  rpcGetSubscriptionDetail,
  rpcGetSubscriptionWeeklyUsage,
  tierLabelKey,
  withUnlimited,
  type SubscriptionDetail,
  type SubscriptionPaymentRow,
  type SubscriptionVersionRow,
  type SubscriptionWeeklyUsage,
} from "../lib/subscriptions";
import { fetchAccountSummary, type AccountSummary } from "../lib/subscriptionChanges";
import { weeklySessionsText } from "../lib/subscriptionPlanText";
import { paymentMethodHistoryLabel } from "../lib/paymentMethod";
import { rowFlipFor } from "../lib/layoutDirection";
import { managerTermsStatusText, rpcGetSubscriptionTermsStatus, type ManagerTermsStatusItem } from "../lib/subscriptionTerms";
import { displayMoney } from "../lib/displayFormat";
import { subscriptionErrorMessage } from "../lib/subscriptionErrors";
import { useSubscriptionChange } from "../hooks/useSubscriptionChange";
import { useScreenContentStyle } from "../hooks/useScreenLayout";
import { usePerfScreen } from "../hooks/usePerfScreen";

const ACTIVE_STATUSES = new Set(["active", "frozen", "scheduled"]);

const STATUS_LABEL_KEYS: Record<string, string> = {
  active: "subscriptions.statusActive",
  frozen: "subscriptions.statusFrozen",
  scheduled: "subscriptions.statusScheduled",
  stopped: "subscriptions.statusStopped",
  completed: "subscriptions.statusCompleted",
};

/**
 * One subscription, in the order a manager needs it: who and what (plan, next charge), what the account owes (the same
 * balance as everywhere else), the common actions, this week's sessions, and the history. Every change goes through
 * the server's preview (SubscriptionPreviewSheet) before it is applied.
 */
export function ManagerSubscriptionDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, language, isRTL } = useI18n();
  const screenContent = useScreenContentStyle("standard");
  const { showToast } = useToast();

  const [detail, setDetail] = useState<SubscriptionDetail | null>(null);
  const [payeeName, setPayeeName] = useState("");
  const [loading, setLoading] = useState(true);
  usePerfScreen("manager.subscriptionDetail", !loading);
  const [error, setError] = useState<string | null>(null);
  const [terms, setTerms] = useState<ManagerTermsStatusItem | null>(null);
  const [payments, setPayments] = useState<SubscriptionPaymentRow[]>([]);
  const [summary, setSummary] = useState<AccountSummary | null>(null);
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [weekOffset, setWeekOffset] = useState(0);
  const [usage, setUsage] = useState<SubscriptionWeeklyUsage | null>(null);
  const [usageLoading, setUsageLoading] = useState(true);
  const [usageError, setUsageError] = useState(false);

  const loadPayments = useCallback(async () => {
    if (!id) return;
    try {
      setPayments(await fetchSubscriptionPayments(supabase, String(id)));
    } catch {
      // Non-critical: the subscription detail itself already loaded; leave the list empty.
    }
  }, [id]);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const res = await rpcGetSubscriptionDetail(supabase, String(id));
      if (!res.ok) {
        setError(res.error);
        setDetail(null);
        return;
      }
      setDetail(res);
      const sub = res.subscription;
      rpcGetSubscriptionTermsStatus(supabase, [sub.id])
        .then((m) => setTerms(m[sub.id] ?? null))
        .catch(() => setTerms(null));
      fetchAccountSummary(supabase, sub.payee_id, sub.payee_is_manual)
        .then(setSummary)
        .catch(() => setSummary(null));
      if (sub.payee_is_manual) {
        const { data } = await supabase.from("manual_participants").select("full_name").eq("id", sub.payee_id).maybeSingle();
        setPayeeName(data?.full_name ?? "");
      } else {
        const { data } = await supabase.from("profiles").select("full_name").eq("user_id", sub.payee_id).maybeSingle();
        setPayeeName(data?.full_name ?? "");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t("subscriptions.detail.loadError"));
    } finally {
      setLoading(false);
    }
  }, [id, t]);

  // Refetch on every focus: returning from a change screen must show fresh state.
  useFocusEffect(
    useCallback(() => {
      void load();
      void loadPayments();
    }, [load, loadPayments])
  );

  const weekStart = addStudioWeeksIso(weekBoundsSunday(studioTodayIso()).start, weekOffset);

  const loadUsage = useCallback(
    async (cancelledRef: { current: boolean }) => {
      if (!id) return;
      setUsageLoading(true);
      setUsageError(false);
      try {
        const res = await rpcGetSubscriptionWeeklyUsage(supabase, String(id), weekStart);
        if (cancelledRef.current) return;
        if (!res.ok) {
          setUsage(null);
          setUsageError(true);
          return;
        }
        setUsage(res);
      } catch {
        if (!cancelledRef.current) {
          setUsage(null);
          setUsageError(true);
        }
      } finally {
        if (!cancelledRef.current) setUsageLoading(false);
      }
    },
    [id, weekStart]
  );

  useEffect(() => {
    const cancelledRef = { current: false };
    void loadUsage(cancelledRef);
    return () => {
      cancelledRef.current = true;
    };
  }, [loadUsage]);

  const unfreeze = useSubscriptionChange(id ? String(id) : null, () => {
    showToast({ message: t("subscriptions.unfreeze.success"), variant: "success" });
    void load();
    void loadUsage({ current: false });
  });
  const remove = useSubscriptionChange(id ? String(id) : null, () => {
    showToast({ message: t("subscriptions.delete.success"), variant: "success" });
    router.replace("/(app)/manager/subscriptions");
  });

  if (loading && !detail) {
    return (
      <View style={styles.centerScreen}>
        <ActivityIndicator color={theme.colors.cta} />
      </View>
    );
  }

  if (error || !detail) {
    return (
      <View style={styles.screen}>
        <EmptyState
          tone="error"
          title={t("subscriptions.detail.loadError")}
          body={error ? subscriptionErrorMessage(error, t) : undefined}
          actionLabel={t("subscriptions.retry")}
          onAction={() => void load()}
          isRTL={isRTL}
        />
      </View>
    );
  }

  const versions = [...detail.versions].sort((a, b) => a.version_no - b.version_no);
  const current: SubscriptionVersionRow | undefined = versions.find((v) => v.effective_to === null) ?? versions[versions.length - 1];
  const isActiveGroup = current ? ACTIVE_STATUSES.has(current.display_status) : false;
  const isTombstoned = detail.subscription.deleted_at != null;
  const today = studioTodayIso();
  const activeFreeze = detail.freezes.find((f) => !f.cancelled_at && f.freeze_from <= today && f.freeze_until >= today);
  const currentPeriod = detail.billing_periods.find((p) => p.period_start <= today && today < p.period_end);
  const limits = withUnlimited(current?.allowances, current?.unlimited_tiers);
  // The server accepts a start-date correction only with no charges, payments, freezes or completed sessions; it re-checks.
  const canCorrectStartDate =
    !isTombstoned && versions.length === 1 && detail.billing_periods.length === 0 && detail.freezes.length === 0 && payments.length === 0;
  const canCorrectLast = !isTombstoned && isActiveGroup && versions.filter((v) => v.effective_to !== v.effective_from).length > 1;
  const canChangeBillingDay = !isTombstoned && isActiveGroup && !!currentPeriod;
  const flip = rowFlipFor(isRTL);
  const payee = detail.subscription;
  const openReport = () =>
    router.push(
      payee.payee_is_manual
        ? `/(app)/manager/participant-history?presetManualId=${payee.payee_id}`
        : `/(app)/manager/participant-history?presetUserId=${payee.payee_id}`
    );
  const go = (path: string) => {
    setMoreOpen(false);
    router.push(`/(app)/manager/subscriptions/${id}/${path}` as never);
  };

  return (
    <View style={styles.screen}>
      <ScrollView style={styles.scroll} contentContainerStyle={[styles.content, screenContent]}>
        <View style={[styles.headerRow, flip && styles.rowRtl]}>
          <Text style={[styles.title, isRTL && styles.rtl]} numberOfLines={2}>
            {payeeName || t("subscriptions.detail.title")}
          </Text>
          {current ? (
            <View style={[styles.statusPill, isTombstoned && styles.statusPillMuted]}>
              <Text style={styles.statusPillText}>
                {t(isTombstoned ? "subscriptions.statusDeleted" : STATUS_LABEL_KEYS[current.display_status] ?? "subscriptions.statusActive")}
              </Text>
            </View>
          ) : null}
        </View>
        {current ? (
          <View style={styles.planBlock}>
            {weeklySessionsText(limits, t).map((line) => (
              <Text key={line} style={[styles.planLine, isRTL && styles.rtl]}>
                {line}
              </Text>
            ))}
            <Text style={[styles.planPrice, isRTL && styles.rtl]}>
              {t("athleteSubscription.priceLine").replace("{price}", displayMoney(current.monthly_price_ils))}
            </Text>
            {detail.next_billing_date ? (
              <Text style={[styles.planMeta, isRTL && styles.rtl]}>
                {t(current.display_status === "scheduled" ? "subscriptions.overview.firstChargeLabel" : "subscriptions.rowNextBilling")}:{" "}
                {formatISODateFull(detail.next_billing_date, language)}
              </Text>
            ) : null}
            {activeFreeze ? (
              <Text style={[styles.planMeta, isRTL && styles.rtl]}>
                {t("subscriptions.detail.frozenNotice")
                  .replace("{from}", formatISODateFull(activeFreeze.freeze_from, language))
                  .replace("{until}", formatISODateFull(activeFreeze.freeze_until, language))}
              </Text>
            ) : null}
          </View>
        ) : null}

        <AccountSummaryCard summary={summary} onRecordPayment={isTombstoned ? undefined : () => setPaymentModalOpen(true)} onOpenReport={openReport} />

        {!isTombstoned ? (
          <View style={[styles.actions, flip && styles.rowRtl]}>
            {isActiveGroup ? (
              <>
                <PrimaryButton label={t("subscriptions.action.edit")} onPress={() => go("edit")} style={styles.actionMain} />
                <PrimaryButton label={t("subscriptions.action.freeze")} onPress={() => go("freeze")} variant="ghost" style={styles.actionBtn} />
              </>
            ) : (
              <PrimaryButton label={t("subscriptions.action.reactivate")} onPress={() => go("reactivate")} style={styles.actionMain} />
            )}
            <Pressable
              onPress={() => setMoreOpen(true)}
              disabled={remove.busy}
              style={({ pressed }) => [styles.moreBtn, pressed && { opacity: 0.8 }]}
              accessibilityRole="button"
              accessibilityLabel={t("subscriptions.detail.moreActions")}
            >
              {remove.busy && !remove.open ? <ActivityIndicator color={theme.colors.text} /> : <AppIcon name="ellipsis-horizontal" color={theme.colors.text} />}
            </Pressable>
          </View>
        ) : null}

        <View style={styles.section}>
          <View style={[styles.weekNavRow, flip && styles.rowRtl]}>
            <Text style={[styles.sectionTitle, isRTL && styles.rtl]}>{t("subscriptions.detail.usageTitle")}</Text>
            <View style={[styles.weekNav, flip && styles.rowRtl]}>
              <Pressable onPress={() => setWeekOffset((w) => w - 1)} style={styles.weekNavBtn} accessibilityRole="button" accessibilityLabel={t("dashboard.a11yPrevWeek")}>
                <Text style={styles.weekNavChevron}>{isRTL ? "→" : "←"}</Text>
              </Pressable>
              <Text style={styles.weekNavLabel} numberOfLines={1}>
                {t("athleteSubscription.weekRange")
                  .replace("{from}", formatISODateDayMonth(weekStart, language))
                  .replace("{to}", formatISODateDayMonth(weekBoundsSunday(weekStart).end, language))}
              </Text>
              <Pressable onPress={() => setWeekOffset((w) => w + 1)} style={styles.weekNavBtn} accessibilityRole="button" accessibilityLabel={t("dashboard.a11yNextWeek")}>
                <Text style={styles.weekNavChevron}>{isRTL ? "←" : "→"}</Text>
              </Pressable>
            </View>
          </View>
          {usageLoading ? (
            <ActivityIndicator color={theme.colors.cta} style={styles.usageSpinner} />
          ) : usageError ? (
            <Text style={[styles.muted, isRTL && styles.rtl]}>{t("subscriptions.detail.usageLoadError")}</Text>
          ) : !usage || usage.usage.length === 0 ? (
            <Text style={[styles.muted, isRTL && styles.rtl]}>{t("subscriptions.detail.noUsage")}</Text>
          ) : (
            usage.usage.map((row, idx) => {
              const u = tierUsageFromRow(row);
              const unlimited = row.unlimited === true;
              return (
                <View key={u.tier} style={idx > 0 ? styles.meterRowDivider : undefined}>
                  <WeeklyAllowanceMeter
                    title={t(tierLabelKey(u.tier))}
                    used={u.used}
                    limit={unlimited ? Math.max(u.used, 1) : u.weeklyLimit}
                    usedLabel={unlimited ? t("subscriptions.sessions.usedThisWeek").replace("{n}", String(u.used)) : usedOfLimitLabel(u.used, u.weeklyLimit, t)}
                    statusLabel={unlimited ? t("subscriptions.sessions.unlimited") : u.exhausted ? t("athleteSubscription.allowanceUsedUp") : sessionsLeftLabel(u.remaining, t)}
                    noteLabel={u.extra > 0 ? extraSessionsLabel(u.extra, t) : undefined}
                    exhausted={!unlimited && u.exhausted}
                    isRTL={isRTL}
                  />
                </View>
              );
            })
          )}
        </View>

        <View style={styles.section}>
          <Text style={[styles.sectionTitle, isRTL && styles.rtl]}>{t("subscriptions.detail.overview")}</Text>
          <KeyValue label={t("subscriptions.rowStart")} value={formatISODateFull(current?.plan_start_date ?? "", language)} isRTL={isRTL} />
          {current?.stopped_effective_date ? (
            // A stop overrides the configured end: show the date coverage ends from, as the stop sheet named it.
            <KeyValue
              label={t("subscriptions.stop.effectiveDateLabel")}
              value={formatISODateFull(current.stopped_effective_date, language)}
              isRTL={isRTL}
            />
          ) : (
            <KeyValue
              label={t("subscriptions.rowEnd")}
              value={current?.has_no_end_date || !current?.effective_plan_end_date ? t("subscriptions.noEndDate") : formatISODateFull(current.effective_plan_end_date, language)}
              isRTL={isRTL}
            />
          )}
          <KeyValue
            label={t("subscriptions.detail.billingDay")}
            value={t("subscriptions.detail.billingDayValue").replace("{day}", String(current?.anchor_day ?? ""))}
            isRTL={isRTL}
          />
          {terms ? (
            <KeyValue label={t("subscriptions.terms.label")} value={managerTermsStatusText(terms, t, (iso) => formatISODateFull(iso, language))} isRTL={isRTL} />
          ) : null}
        </View>

        <View style={styles.section}>
          <Pressable onPress={() => setHistoryOpen((o) => !o)} accessibilityRole="button" accessibilityState={{ expanded: historyOpen }} style={[styles.historyToggle, flip && styles.rowRtl]}>
            <Text style={[styles.sectionTitle, styles.noMargin, isRTL && styles.rtl]}>{t("subscriptions.detail.historyTitle")}</Text>
            <Text style={styles.chevron}>{historyOpen ? "▴" : "▾"}</Text>
          </Pressable>
          {historyOpen ? (
            <View style={styles.historyBody}>
              <Text style={[styles.subTitle, isRTL && styles.rtl]}>{t("subscriptions.detail.versionHistoryTitle")}</Text>
              {versions
                .filter((v) => v.effective_to !== v.effective_from)
                .map((v) => (
                  <Text key={v.id} style={[styles.muted, isRTL && styles.rtl]}>
                    {t("subscriptions.detail.versionLine")
                      .replace("{start}", formatISODateFull(v.effective_from, language))
                      .replace("{end}", v.effective_to ? formatISODateFull(v.effective_to, language) : t("subscriptions.detail.versionOngoing"))
                      .replace("{price}", displayMoney(v.monthly_price_ils))}
                    {" · "}
                    {weeklySessionsText(withUnlimited(v.allowances, v.unlimited_tiers), t).join(", ")}
                  </Text>
                ))}

              <Text style={[styles.subTitle, isRTL && styles.rtl]}>{t("subscriptions.detail.billingHistoryTitle")}</Text>
              {detail.billing_periods.length === 0 ? (
                <Text style={[styles.muted, isRTL && styles.rtl]}>{t("subscriptions.detail.noBillingYet")}</Text>
              ) : (
                detail.billing_periods.map((p) => {
                  const amount = currentEffectiveChargeAmount(p.charges);
                  const corrected = p.charges.some((c) => c.charge_type === "reversal");
                  return (
                    <View key={p.period_id} style={[styles.kv, flip && styles.rowRtl]}>
                      <Text style={[styles.muted, styles.shrink, isRTL && styles.rtl]}>
                        {t("subscriptions.detail.periodLabel")
                          .replace("{start}", formatISODateFull(p.period_start, language))
                          .replace("{end}", formatISODateFull(p.period_end, language))}
                        {corrected ? ` · ${t("subscriptions.detail.periodCorrected")}` : ""}
                      </Text>
                      <Text style={styles.kvValue}>{amount != null ? displayMoney(amount) : "—"}</Text>
                    </View>
                  );
                })
              )}

              <Text style={[styles.subTitle, isRTL && styles.rtl]}>{t("subscriptions.detail.freezeHistoryTitle")}</Text>
              {detail.freezes.length === 0 ? (
                <Text style={[styles.muted, isRTL && styles.rtl]}>{t("subscriptions.detail.noFreezes")}</Text>
              ) : (
                detail.freezes.map((f) => (
                  <View key={f.id} style={[styles.kv, flip && styles.rowRtl]}>
                    <Text style={[styles.muted, styles.shrink, isRTL && styles.rtl]}>
                      {formatISODateFull(f.freeze_from, language)} – {formatISODateFull(f.freeze_until, language)}
                      {f.cancelled_at ? ` (${t("subscriptions.unfreeze.statusCancelled")})` : f.ended_early_at ? ` (${t("subscriptions.unfreeze.statusEndedEarly")})` : ""}
                    </Text>
                    {!f.cancelled_at && !f.ended_early_at && !isTombstoned ? (
                      <Pressable onPress={() => void unfreeze.start({ kind: "unfreeze", freeze_id: f.id })} style={styles.inlineBtn} accessibilityRole="button">
                        <Text style={styles.inlineBtnText}>{t("subscriptions.unfreeze.action")}</Text>
                      </Pressable>
                    ) : null}
                  </View>
                ))
              )}

              <Text style={[styles.subTitle, isRTL && styles.rtl]}>{t("subscriptions.detail.linkedPaymentsTitle")}</Text>
              {payments.length === 0 ? (
                <Text style={[styles.muted, isRTL && styles.rtl]}>{t("subscriptions.payment.noPayments")}</Text>
              ) : (
                payments.map((p) => (
                  <View key={p.id} style={[styles.kv, flip && styles.rowRtl]}>
                    <Text style={[styles.muted, styles.shrink, isRTL && styles.rtl]} numberOfLines={1}>
                      {formatISODateFull(p.paid_at, language)} · {paymentMethodHistoryLabel(p.payment_method, language)}
                      {p.reversed_at ? ` (${t("subscriptions.payment.reversed")})` : ""}
                    </Text>
                    <Text style={styles.kvValue}>{displayMoney(p.amount_ils)}</Text>
                  </View>
                ))
              )}
            </View>
          ) : null}
        </View>
      </ScrollView>

      <AppModal visible={moreOpen} onClose={() => setMoreOpen(false)} variant="sheet" backdropAccessibilityLabel={t("common.cancel")}>
        <View style={styles.moreSheet}>
          <Text style={[styles.moreTitle, isRTL && styles.rtl]}>{t("subscriptions.detail.moreActions")}</Text>
          {isActiveGroup ? <MoreItem label={t("subscriptions.action.stop")} isRTL={isRTL} onPress={() => go("stop")} /> : null}
          {canCorrectLast ? <MoreItem label={t("subscriptions.action.correctLast")} isRTL={isRTL} onPress={() => go("correct")} /> : null}
          {canChangeBillingDay ? <MoreItem label={t("subscriptions.action.billingDay")} isRTL={isRTL} onPress={() => go("billing-day")} /> : null}
          {canCorrectStartDate ? <MoreItem label={t("subscriptions.action.correctStartDate")} isRTL={isRTL} onPress={() => go("start-date")} /> : null}
          <MoreItem
            label={t("subscriptions.action.delete")}
            danger
            isRTL={isRTL}
            onPress={() => {
              setMoreOpen(false);
              void remove.start({ kind: "delete" });
            }}
          />
          <PrimaryButton label={t("common.cancel")} onPress={() => setMoreOpen(false)} variant="ghost" />
        </View>
      </AppModal>

      <AddAccountPaymentModal
        visible={paymentModalOpen}
        onClose={() => setPaymentModalOpen(false)}
        payeeId={payee.payee_id}
        payeeIsManual={payee.payee_is_manual}
        payeeLabel={payeeName}
        showPayerName
        defaultAmountIls={summary?.balance && summary.balance > 0 ? summary.balance : null}
        onSaved={async () => {
          await loadPayments();
          setSummary(await fetchAccountSummary(supabase, payee.payee_id, payee.payee_is_manual));
        }}
      />
      <SubscriptionPreviewSheet
        visible={unfreeze.open}
        preview={unfreeze.preview}
        busy={unfreeze.busy}
        notice={unfreeze.notice}
        confirmLabel={t("subscriptions.unfreeze.confirm")}
        onCancel={unfreeze.close}
        onConfirm={(a) => void unfreeze.confirm(a)}
      />
      <SubscriptionPreviewSheet
        visible={remove.open}
        preview={remove.preview}
        busy={remove.busy}
        notice={remove.notice}
        confirmLabel={t("subscriptions.delete.confirmLabel")}
        destructive
        onCancel={remove.close}
        onConfirm={(a) => void remove.confirm(a)}
      />
    </View>
  );
}

function MoreItem({ label, onPress, danger, isRTL }: { label: string; onPress: () => void; danger?: boolean; isRTL: boolean }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.moreItem, pressed && { opacity: 0.8 }]} accessibilityRole="button">
      <Text style={[styles.moreItemText, danger && styles.moreItemDanger, isRTL && styles.rtl]}>{label}</Text>
    </Pressable>
  );
}

function KeyValue({ label, value, isRTL }: { label: string; value: string; isRTL: boolean }) {
  return (
    <View style={[styles.kv, rowFlipFor(isRTL) && styles.rowRtl]}>
      <Text style={[styles.kvLabel, isRTL && styles.rtl]}>{label}</Text>
      <Text style={[styles.kvValue, isRTL && styles.rtl]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.colors.backgroundAlt },
  centerScreen: { flex: 1, backgroundColor: theme.colors.backgroundAlt, alignItems: "center", justifyContent: "center" },
  scroll: { flex: 1 },
  content: { padding: theme.spacing.md, paddingBottom: 60 },
  headerRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: theme.spacing.sm },
  rowRtl: { flexDirection: "row-reverse" },
  title: { fontSize: 20, fontWeight: "800", color: theme.colors.text, flexShrink: 1 },
  statusPill: { paddingVertical: 3, paddingHorizontal: 10, borderRadius: theme.radius.full, backgroundColor: theme.colors.surfaceElevated },
  statusPillMuted: { backgroundColor: theme.colors.borderMuted },
  statusPillText: { fontSize: 12, fontWeight: "800", color: theme.colors.textMuted },
  planBlock: { marginTop: 6, marginBottom: theme.spacing.md, gap: 2 },
  planLine: { fontSize: 15, fontWeight: "700", color: theme.colors.text },
  planPrice: { fontSize: 15, fontWeight: "800", color: theme.colors.text },
  planMeta: { fontSize: 13, fontWeight: "600", color: theme.colors.textMuted },
  actions: { flexDirection: "row", alignItems: "stretch", gap: theme.spacing.sm, marginBottom: theme.spacing.md },
  actionMain: { flexGrow: 2, flexShrink: 1, flexBasis: 0 },
  actionBtn: { flexGrow: 1, flexShrink: 1, flexBasis: 0 },
  moreBtn: {
    width: 52,
    minHeight: theme.controls.minTouch,
    borderRadius: theme.radius.full,
    borderWidth: 1,
    borderColor: theme.colors.borderMuted,
    backgroundColor: theme.colors.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  section: {
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.colors.borderMuted,
    padding: theme.spacing.md,
    marginBottom: theme.spacing.md,
    gap: 6,
  },
  sectionTitle: { fontSize: 12, fontWeight: "800", color: theme.colors.textSoft, marginBottom: 2 },
  noMargin: { marginBottom: 0 },
  subTitle: { fontSize: 13, fontWeight: "800", color: theme.colors.text, marginTop: theme.spacing.sm },
  weekNavRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  weekNav: { flexDirection: "row", alignItems: "center", gap: theme.spacing.xs },
  weekNavBtn: { padding: 6, minWidth: 32, alignItems: "center" },
  weekNavChevron: { fontSize: 16, fontWeight: "800", color: theme.colors.text },
  weekNavLabel: { fontSize: 12, fontWeight: "700", color: theme.colors.textMuted, minWidth: 92, textAlign: "center" },
  usageSpinner: { paddingVertical: theme.spacing.sm },
  meterRowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.borderMuted },
  kv: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: theme.spacing.sm },
  kvLabel: { ...theme.typography.caption, color: theme.colors.textMuted },
  kvValue: { fontSize: 13, fontWeight: "800", color: theme.colors.text, flexShrink: 1, fontVariant: ["tabular-nums"] },
  shrink: { flexShrink: 1 },
  muted: { ...theme.typography.caption, color: theme.colors.textMuted },
  historyToggle: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 32 },
  chevron: { fontSize: 14, color: theme.colors.textMuted },
  historyBody: { gap: 4 },
  inlineBtn: { minHeight: 44, justifyContent: "center", paddingHorizontal: 8 },
  inlineBtnText: { fontSize: 13, fontWeight: "800", color: theme.colors.text, textDecorationLine: "underline" },
  moreSheet: { padding: theme.spacing.lg, gap: 4 },
  moreTitle: { ...theme.typography.headline, color: theme.colors.text, marginBottom: theme.spacing.sm },
  moreItem: { minHeight: 48, justifyContent: "center", borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.borderMuted },
  moreItemText: { fontSize: 15, fontWeight: "700", color: theme.colors.text },
  moreItemDanger: { color: theme.colors.error },
  rtl: { textAlign: "right", writingDirection: "rtl" },
});
