import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { theme } from "../theme";
import { useI18n } from "../context/I18nContext";
import { displayMoney } from "../lib/displayFormat";
import { rowFlipFor } from "../lib/layoutDirection";
import type { AccountSummary } from "../lib/subscriptionChanges";

/**
 * The athlete's (or family's) one balance, all time, from manager_account_summary: the same number as the search chips
 * and the payment-reminder card. The breakdown only reads recorded rows; shared family payments are not split.
 */
export function AccountSummaryCard({
  summary,
  onRecordPayment,
  onOpenReport,
}: {
  summary: AccountSummary | null;
  onRecordPayment?: () => void;
  onOpenReport?: () => void;
}) {
  const { t, isRTL } = useI18n();
  const [open, setOpen] = useState(false);
  const flip = rowFlipFor(isRTL);
  if (!summary) return null;

  const members = summary.members ?? [];
  const balance = summary.balance;
  const sum = (k: keyof (typeof members)[number]) => members.reduce((s, m) => s + (Number(m[k]) || 0), 0);
  const payments = sum("payments_linked") + sum("payments_general") + sum("payments_at_session");
  const label = summary.is_family ? t("account.familyBalance") : t("account.balance");

  return (
    <View style={styles.card}>
      <View style={[styles.head, flip && styles.rowRtl]}>
        <View style={styles.headText}>
          <Text style={[styles.label, isRTL && styles.rtl]}>{label}</Text>
          {summary.is_family && summary.family_name ? (
            <Text style={[styles.sub, isRTL && styles.rtl]} numberOfLines={1}>
              {summary.family_name}
            </Text>
          ) : null}
        </View>
        <Text style={[styles.amount, balance != null && balance > 0 && styles.owe, balance != null && balance < 0 && styles.credit]}>
          {balance == null
            ? t("paymentReminder.balanceUnavailable")
            : balance === 0
              ? t("billing.balanceEven")
              : balance > 0
                ? displayMoney(balance)
                : t("billing.balanceCredit").replace("{n}", displayMoney(-balance))}
        </Text>
      </View>
      <Text style={[styles.sub, isRTL && styles.rtl]}>{t("account.allTime")}</Text>

      {members.length ? (
        <Pressable onPress={() => setOpen((o) => !o)} accessibilityRole="button" accessibilityState={{ expanded: open }} style={styles.toggle}>
          <Text style={[styles.toggleText, isRTL && styles.rtl]}>{open ? t("account.hideBreakdown") : t("account.showBreakdown")}</Text>
        </Pressable>
      ) : null}
      {open ? (
        <View style={styles.breakdown}>
          {summary.is_family
            ? members.map((m) => (
                <Row key={m.id} label={t("account.memberCharges").replace("{name}", m.name ?? "—")} value={displayMoney(m.subscription_charges + m.session_charges)} flip={flip} isRTL={isRTL} />
              ))
            : null}
          <Row label={t("account.subscriptionCharges")} value={displayMoney(sum("subscription_charges"))} flip={flip} isRTL={isRTL} />
          <Row label={t("account.sessionCharges")} value={displayMoney(sum("session_charges"))} flip={flip} isRTL={isRTL} />
          {sum("discounts") ? <Row label={t("account.discounts")} value={`−${displayMoney(sum("discounts"))}`} flip={flip} isRTL={isRTL} /> : null}
          <Row label={t(summary.is_family ? "account.paymentsShared" : "account.payments")} value={`−${displayMoney(payments)}`} flip={flip} isRTL={isRTL} />
          {sum("payments_linked") ? (
            <Text style={[styles.note, isRTL && styles.rtl]}>
              {t("account.paymentsLinkedNote").replace("{n}", displayMoney(sum("payments_linked")))}
            </Text>
          ) : null}
        </View>
      ) : null}

      {onRecordPayment || onOpenReport ? (
        <View style={[styles.actions, flip && styles.rowRtl]}>
          {onRecordPayment ? (
            <Pressable onPress={onRecordPayment} style={({ pressed }) => [styles.primary, pressed && { opacity: 0.85 }]} accessibilityRole="button">
              <Text style={styles.primaryText}>{t("subscriptions.payment.recordAction")}</Text>
            </Pressable>
          ) : null}
          {onOpenReport ? (
            <Pressable onPress={onOpenReport} style={styles.link} accessibilityRole="link">
              <Text style={[styles.linkText, isRTL && styles.rtl]}>
                {t("subscriptions.detail.openReport")} {isRTL ? "‹" : "›"}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function Row({ label, value, flip, isRTL }: { label: string; value: string; flip: boolean; isRTL: boolean }) {
  return (
    <View style={[styles.row, flip && styles.rowRtl]}>
      <Text style={[styles.rowLabel, isRTL && styles.rtl]}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.colors.borderMuted,
    padding: theme.spacing.md,
    marginBottom: theme.spacing.md,
    gap: 4,
  },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: theme.spacing.sm },
  headText: { flexShrink: 1, minWidth: 0 },
  rowRtl: { flexDirection: "row-reverse" },
  label: { fontSize: 13, fontWeight: "800", color: theme.colors.textMuted },
  sub: { fontSize: 12, fontWeight: "600", color: theme.colors.textSoft },
  amount: { fontSize: 22, fontWeight: "800", color: theme.colors.text, fontVariant: ["tabular-nums"] },
  owe: { color: theme.colors.error },
  credit: { color: theme.colors.success },
  toggle: { minHeight: 36, justifyContent: "center" },
  toggleText: { fontSize: 13, fontWeight: "700", color: theme.colors.textMuted, textDecorationLine: "underline" },
  breakdown: { gap: 4, paddingTop: 4, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.borderMuted },
  row: { flexDirection: "row", justifyContent: "space-between", gap: theme.spacing.sm },
  rowLabel: { fontSize: 13, fontWeight: "600", color: theme.colors.textMuted, flexShrink: 1 },
  rowValue: { fontSize: 13, fontWeight: "800", color: theme.colors.text, fontVariant: ["tabular-nums"] },
  note: { fontSize: 12, fontWeight: "600", color: theme.colors.textSoft },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: theme.spacing.md, marginTop: theme.spacing.sm },
  primary: {
    backgroundColor: theme.colors.cta,
    borderRadius: theme.radius.full,
    paddingHorizontal: 16,
    minHeight: 40,
    justifyContent: "center",
  },
  primaryText: { color: theme.colors.ctaText, fontWeight: "800", fontSize: 14 },
  link: { minHeight: 40, justifyContent: "center" },
  linkText: { fontSize: 13, fontWeight: "700", color: theme.colors.textMuted, textDecorationLine: "underline" },
  rtl: { textAlign: "right", writingDirection: "rtl" },
});
