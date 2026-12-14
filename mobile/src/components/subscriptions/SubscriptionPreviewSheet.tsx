import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { theme } from "../../theme";
import { useI18n } from "../../context/I18nContext";
import { AppModal } from "../AppModal";
import { PrimaryButton } from "../PrimaryButton";
import { displayMoney } from "../../lib/displayFormat";
import { formatISODateDayMonth, formatISODateFull } from "../../lib/dateFormat";
import { rowFlipFor } from "../../lib/layoutDirection";
import { selectionA11y } from "../../lib/a11ySelection";
import { subscriptionErrorMessage } from "../../lib/subscriptionErrors";
import { tierLabelKey, type SubscriptionTier } from "../../lib/subscriptions";
import type { PreviewTerms, SubscriptionPreview } from "../../lib/subscriptionChanges";

type FutureAction = "remove" | "charge_regular_price";

type Props = {
  visible: boolean;
  preview: SubscriptionPreview | null;
  busy: boolean;
  /** Shown above the content, e.g. "the data changed, check again". */
  notice?: string;
  confirmLabel: string;
  destructive?: boolean;
  onCancel: () => void;
  onConfirm: (futureAction: FutureAction | null) => void;
};

/**
 * What a subscription change will do, exactly as the server measured it (preview_subscription_change): terms before and
 * after, billing periods whose charge changes, the next charge, the account balance, sessions whose coverage changes, and
 * for ending/deleting, what happens to upcoming bookings. Nothing here is calculated on the device.
 */
export function SubscriptionPreviewSheet({ visible, preview, busy, notice, confirmLabel, destructive, onCancel, onConfirm }: Props) {
  const { t, language, isRTL } = useI18n();
  const [futureAction, setFutureAction] = useState<FutureAction | null>(null);
  const [choiceMissing, setChoiceMissing] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  useEffect(() => {
    setFutureAction(null);
    setChoiceMissing(false);
  }, [preview]);

  const arrow = isRTL ? "←" : "→";
  const money = (n: number | null | undefined) => (n == null ? "—" : displayMoney(n));
  const date = (iso: string | null | undefined) => (iso ? formatISODateFull(iso, language) : "—");
  const future = preview?.future_registrations ?? [];
  const needsChoice = !preview?.blocked && future.length > 0 && (preview?.kind === "end" || preview?.kind === "delete");
  const futureTotal = future.reduce((s, f) => s + (Number(f.regular_price_ils) || 0), 0);
  const termRows = preview?.terms ? termDiff(preview.terms.before, preview.terms.after, t, date, ` ${arrow} `) : [];
  const flip = rowFlipFor(isRTL);
  // A period whose amount is unchanged (a freeze only moves its dates) is not a money change; the next charge line shows the move.
  const changedPeriods = (preview?.periods ?? []).filter((p) => p.before == null || Number(p.before) !== Number(p.after));

  return (
    <AppModal visible={visible} onClose={onCancel} variant="dialog" scrollContent="short" backdropAccessibilityLabel={t("common.cancel")}>
      <View style={styles.card}>
        <ScrollView ref={scrollRef} style={styles.body} contentContainerStyle={styles.bodyContent}>
          <Text style={[styles.title, isRTL && styles.rtl]} accessibilityRole="header">
            {t("subscriptions.preview.title")}
          </Text>
          {notice ? (
            <Text style={[styles.notice, isRTL && styles.rtl]} accessibilityRole="alert">
              {notice}
            </Text>
          ) : null}

          {!preview ? null : preview.blocked ? (
            <Text style={[styles.blocked, isRTL && styles.rtl]}>{blockedMessage(preview.blocked, t, date)}</Text>
          ) : preview.no_change ? (
            <Text style={[styles.muted, isRTL && styles.rtl]}>{t("subscriptions.preview.noChange")}</Text>
          ) : (
            <>
              {termRows.length ? (
                <Block title={t("subscriptions.preview.termsTitle")} isRTL={isRTL}>
                  {termRows.map((r) => (
                    <Line key={r.label} label={r.label} value={r.value} flip={flip} isRTL={isRTL} />
                  ))}
                </Block>
              ) : null}

              <Block title={t("subscriptions.preview.moneyTitle")} isRTL={isRTL}>
                {changedPeriods.map((p) => (
                  <Line
                    key={p.start}
                    label={t("subscriptions.preview.period")
                      .replace("{start}", formatISODateDayMonth(p.start, language))
                      .replace("{end}", formatISODateDayMonth(p.end, language))}
                    value={p.before == null ? `${t("subscriptions.preview.newCharge")} ${money(p.after)}` : `${money(p.before)} ${arrow} ${money(p.after)}`}
                    flip={flip}
                    isRTL={isRTL}
                  />
                ))}
                {changedPeriods.length === 0 && preview.kind !== "create" ? (
                  <Text style={[styles.muted, isRTL && styles.rtl]}>{t("subscriptions.preview.noChargeChange")}</Text>
                ) : null}
                {preview.next_charge?.after || preview.next_charge?.before ? (
                  <Line
                    label={t("subscriptions.preview.nextCharge")}
                    value={
                      nextChargeText(preview.next_charge, date, money, arrow, t("subscriptions.preview.noNextCharge"))
                    }
                    flip={flip}
                    isRTL={isRTL}
                  />
                ) : null}
                {preview.balance ? (
                  <Line
                    label={t(preview.balance.is_family ? "subscriptions.preview.familyBalance" : "subscriptions.preview.balance")}
                    value={
                      preview.balance.before === preview.balance.after
                        ? money(preview.balance.after)
                        : `${money(preview.balance.before)} ${arrow} ${money(preview.balance.after)}`
                    }
                    strong
                    flip={flip}
                    isRTL={isRTL}
                  />
                ) : null}
              </Block>

              {(preview.coverage ?? []).length ? (
                <Block title={t("subscriptions.preview.sessionsTitle")} isRTL={isRTL}>
                  {(preview.coverage ?? []).slice(0, 8).map((c) => (
                    <Line
                      key={`${c.registration_id ?? c.manual_participant_id}`}
                      label={`${formatISODateDayMonth(c.date, language)} · ${c.start_time}`}
                      value={
                        c.after === "covered"
                          ? t("subscriptions.preview.becomesCovered")
                          : t("subscriptions.preview.becomesExtra").replace("{price}", money(c.regular_price))
                      }
                      flip={flip}
                      isRTL={isRTL}
                    />
                  ))}
                  {(preview.coverage ?? []).length > 8 ? (
                    <Text style={[styles.muted, isRTL && styles.rtl]}>
                      {t("subscriptions.impact.moreItems").replace("{n}", String((preview.coverage ?? []).length - 8))}
                    </Text>
                  ) : null}
                </Block>
              ) : null}

              {needsChoice ? (
                <Block title={t("subscriptions.futureRegs.title")} isRTL={isRTL}>
                  {future.slice(0, 6).map((f) => (
                    <Line
                      key={`${f.registration_id ?? f.manual_participant_id}`}
                      label={formatISODateFull(f.session_date, language)}
                      value={t(tierLabelKey(f.tier as SubscriptionTier))}
                      flip={flip}
                      isRTL={isRTL}
                    />
                  ))}
                  <Choice
                    label={t("subscriptions.futureRegs.optionRemoveTitle")}
                    detail={t("subscriptions.futureRegs.optionRemoveDesc")}
                    selected={futureAction === "remove"}
                    onPress={() => {
                      setFutureAction("remove");
                      setChoiceMissing(false);
                    }}
                    isRTL={isRTL}
                  />
                  <Choice
                    label={t("subscriptions.futureRegs.optionChargeTitle")}
                    detail={t("subscriptions.preview.keepAtRegularPrice").replace("{amount}", money(futureTotal))}
                    selected={futureAction === "charge_regular_price"}
                    onPress={() => {
                      setFutureAction("charge_regular_price");
                      setChoiceMissing(false);
                    }}
                    isRTL={isRTL}
                  />
                  {choiceMissing ? (
                    <Text style={[styles.notice, isRTL && styles.rtl]} accessibilityRole="alert">
                      {t("subscriptions.futureRegs.chooseFirst")}
                    </Text>
                  ) : null}
                </Block>
              ) : null}
            </>
          )}
        </ScrollView>

        <View style={[styles.actions, flip && styles.rowRtl]}>
          <PrimaryButton label={t("common.cancel")} onPress={onCancel} variant="ghost" style={styles.btn} />
          {preview && !preview.blocked && !preview.no_change ? (
            <PrimaryButton
              label={confirmLabel}
              onPress={() => {
                // The choice sits below the fold on small screens: a disabled button gave no clue why tapping did nothing.
                if (needsChoice && !futureAction) {
                  setChoiceMissing(true);
                  scrollRef.current?.scrollToEnd({ animated: true });
                  return;
                }
                onConfirm(needsChoice ? futureAction : null);
              }}
              loading={busy}
              variant={destructive ? "danger" : "cta"}
              style={styles.btn}
            />
          ) : null}
        </View>
      </View>
    </AppModal>
  );
}

function nextChargeText(
  nc: SubscriptionPreview["next_charge"],
  date: (iso: string | null | undefined) => string,
  money: (n: number | null | undefined) => string,
  arrow: string,
  none: string
): string {
  const fmt = (x: { date: string; amount: number } | null | undefined) => (x ? `${date(x.date)} · ${money(x.amount)}` : none);
  const b = nc?.before ?? null;
  const a = nc?.after ?? null;
  if (b && a && b.date === a.date && Number(b.amount) === Number(a.amount)) return fmt(a);
  return b ? `${fmt(b)} ${arrow} ${fmt(a)}` : fmt(a);
}

function termDiff(
  before: PreviewTerms,
  after: PreviewTerms,
  t: (k: string) => string,
  date: (iso: string | null | undefined) => string,
  arrow: string
): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [];
  if (!after) return rows;
  const fmtAllow = (v: number | "unlimited" | undefined) => (v === "unlimited" ? t("subscriptions.sessions.unlimited") : String(v ?? 0));
  if (!before || before.price !== after.price) {
    rows.push({ label: t("subscriptions.detail.price"), value: before ? `${displayMoney(before.price)}${arrow}${displayMoney(after.price)}` : displayMoney(after.price) });
  }
  const tiers = new Set([...Object.keys(before?.allowances ?? {}), ...Object.keys(after.allowances ?? {})]);
  for (const tier of tiers) {
    const b = before?.allowances?.[tier];
    const a = after.allowances?.[tier];
    if (before && b === a) continue;
    rows.push({ label: t(tierLabelKey(tier as SubscriptionTier)), value: before ? `${fmtAllow(b)}${arrow}${fmtAllow(a)}` : fmtAllow(a) });
  }
  if (before && before.effective_from !== after.effective_from) {
    rows.push({ label: t("subscriptions.preview.effectiveFrom"), value: date(after.effective_from) });
  }
  if (before && before.anchor_day !== after.anchor_day) {
    rows.push({ label: t("subscriptions.detail.billingDay"), value: `${before.anchor_day}${arrow}${after.anchor_day}` });
  }
  if (before && before.stopped !== after.stopped && after.stopped) {
    rows.push({ label: t("subscriptions.preview.endsFrom"), value: date(after.stopped) });
  }
  if (before && before.plan_end !== after.plan_end) {
    rows.push({ label: t("subscriptions.rowEnd"), value: after.plan_end ? date(after.plan_end) : t("subscriptions.noEndDate") });
  }
  return rows;
}

function blockedMessage(blocked: { code: string; detail?: Record<string, unknown> }, t: (k: string) => string, date: (iso: string | null | undefined) => string): string {
  const d = blocked.detail ?? {};
  const known = t(`subscriptions.err.${blocked.code}`);
  const text = known === `subscriptions.err.${blocked.code}` ? subscriptionErrorMessage(blocked.code, t) : known;
  return text
    .replace("{from}", date(d.freeze_from as string))
    .replace("{until}", date(d.freeze_until as string))
    .replace("{earliest}", date(d.earliest as string))
    .replace("{latest}", date(d.latest as string));
}

function Block({ title, isRTL, children }: { title: string; isRTL: boolean; children: React.ReactNode }) {
  return (
    <View style={styles.block}>
      <Text style={[styles.blockTitle, isRTL && styles.rtl]}>{title}</Text>
      {children}
    </View>
  );
}

function Line({ label, value, strong, flip, isRTL }: { label: string; value: string; strong?: boolean; flip: boolean; isRTL: boolean }) {
  return (
    <View style={[styles.line, flip && styles.rowRtl]}>
      <Text style={[styles.lineLabel, isRTL && styles.rtl]}>{label}</Text>
      <Text style={[styles.lineValue, strong && styles.lineStrong, isRTL && styles.rtl]}>{value}</Text>
    </View>
  );
}

function Choice({ label, detail, selected, onPress, isRTL }: { label: string; detail: string; selected: boolean; onPress: () => void; isRTL: boolean }) {
  return (
    <Pressable onPress={onPress} style={[styles.choice, selected && styles.choiceOn]} {...selectionA11y("radio", selected)}>
      <Text style={[styles.choiceLabel, isRTL && styles.rtl]}>{label}</Text>
      <Text style={[styles.muted, isRTL && styles.rtl]}>{detail}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { padding: theme.spacing.lg, flexShrink: 1, minHeight: 0 },
  body: { flexShrink: 1 },
  bodyContent: { gap: theme.spacing.md },
  title: { ...theme.typography.headline, color: theme.colors.text },
  notice: { fontSize: 13, fontWeight: "700", color: theme.colors.text, backgroundColor: theme.colors.warningBg, padding: 10, borderRadius: theme.radius.md },
  blocked: { fontSize: 14, fontWeight: "700", color: theme.colors.text, lineHeight: 21 },
  muted: { fontSize: 13, fontWeight: "500", color: theme.colors.textMuted, lineHeight: 19 },
  block: { gap: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.borderMuted, paddingTop: theme.spacing.sm },
  blockTitle: { fontSize: 12, fontWeight: "800", color: theme.colors.textSoft },
  line: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: theme.spacing.sm },
  rowRtl: { flexDirection: "row-reverse" },
  lineLabel: { fontSize: 13, fontWeight: "600", color: theme.colors.textMuted, flexShrink: 1 },
  lineValue: { fontSize: 13, fontWeight: "800", color: theme.colors.text, fontVariant: ["tabular-nums"], flexShrink: 0, maxWidth: "60%" },
  lineStrong: { fontSize: 15 },
  choice: { borderWidth: 1, borderColor: theme.colors.borderMuted, borderRadius: theme.radius.md, padding: 10, gap: 2, backgroundColor: theme.colors.surfaceElevated },
  choiceOn: { borderColor: theme.colors.cta },
  choiceLabel: { fontSize: 14, fontWeight: "800", color: theme.colors.text },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing.sm, marginTop: theme.spacing.md },
  btn: { flexGrow: 1, flexShrink: 1, minWidth: 120 },
  rtl: { textAlign: "right", writingDirection: "rtl" },
});
