import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { theme } from "../../theme";
import { useI18n } from "../../context/I18nContext";
import { useToast } from "../../context/ToastContext";
import { supabase } from "../../lib/supabase";
import { sessionFormStyles as sf } from "../sessionFormStyles";
import { DatePickerField } from "../DatePickerField";
import { PrimaryButton } from "../PrimaryButton";
import { WeeklySessionsPicker } from "./WeeklySessionsPicker";
import { SubscriptionPreviewSheet } from "./SubscriptionPreviewSheet";
import { useSubscriptionChange } from "../../hooks/useSubscriptionChange";
import { emptyWeeklyLimits, rpcGetSubscriptionDetail, withUnlimited, type WeeklyLimits } from "../../lib/subscriptions";
import { weeklySessionsText } from "../../lib/subscriptionPlanText";
import { studioTodayIso } from "../../lib/studioWeek";
import { formatISODateFull } from "../../lib/dateFormat";
import { displayMoney } from "../../lib/displayFormat";
import { selectionA11y } from "../../lib/a11ySelection";
import { useScreenContentStyle } from "../../hooks/useScreenLayout";

type Last = { effectiveFrom: string; price: number; limits: WeeklyLimits };

/**
 * "Correct the last change" (D6): fixes the date, price or sessions of the change saved most recently, within the current
 * or previous billing period. The server enforces the window, keeps the before/after in the history, and reverses and
 * re-charges the affected periods; the preview shows exactly that.
 */
export function CorrectLastChangeForm({ subscriptionId }: { subscriptionId: string }) {
  const { t, isRTL, language } = useI18n();
  const screenContent = useScreenContentStyle("narrow");
  const { showToast } = useToast();
  const [loading, setLoading] = useState(true);
  const [last, setLast] = useState<Last | null>(null);
  const [periodStart, setPeriodStart] = useState<string | null>(null);
  const [dateChoice, setDateChoice] = useState<"keep" | "periodStart" | "other">("keep");
  const [otherDate, setOtherDate] = useState(studioTodayIso());
  const [price, setPrice] = useState("");
  const [limits, setLimits] = useState<WeeklyLimits>(emptyWeeklyLimits());

  const change = useSubscriptionChange(subscriptionId, () => {
    showToast({ message: t("subscriptions.correct.success"), variant: "success" });
    router.back();
  });

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await rpcGetSubscriptionDetail(supabase, subscriptionId);
        if (cancelled || !res.ok) return;
        const cur = res.versions.find((v) => v.effective_to === null);
        const today = studioTodayIso();
        const p = res.billing_periods.find((x) => x.period_start <= today && today < x.period_end);
        if (cur) {
          const l = { effectiveFrom: cur.effective_from, price: cur.monthly_price_ils, limits: withUnlimited(cur.allowances, cur.unlimited_tiers) };
          setLast(l);
          setPrice(String(l.price));
          setLimits({ ...emptyWeeklyLimits(), ...l.limits });
          setOtherDate(l.effectiveFrom);
        }
        setPeriodStart(p?.period_start ?? null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [subscriptionId]);

  const effectiveFrom = useMemo(
    () => (dateChoice === "periodStart" && periodStart ? periodStart : dateChoice === "other" ? otherDate : last?.effectiveFrom ?? null),
    [dateChoice, periodStart, otherDate, last]
  );

  if (loading || !last) {
    return (
      <View style={styles.center}>
        {loading ? <ActivityIndicator color={theme.colors.cta} /> : <Text style={styles.muted}>{t("subscriptions.detail.loadError")}</Text>}
      </View>
    );
  }

  const priceNum = Number.parseFloat(price.replace(",", "."));
  const submit = () =>
    void change.start({
      kind: "correct_last",
      effective_from: effectiveFrom,
      price: Number.isFinite(priceNum) ? priceNum : null,
      allowances: limits,
    });

  return (
    <>
      <ScrollView contentContainerStyle={[sf.content, screenContent]} style={sf.screen} keyboardShouldPersistTaps="handled">
        <View style={sf.sections}>
          <View style={sf.card}>
            <Text style={[sf.cardTitle, isRTL && styles.rtl]}>{t("subscriptions.correct.lastChange")}</Text>
            <Text style={[styles.summary, isRTL && styles.rtl]}>
              {t("subscriptions.correct.lastChangeLine")
                .replace("{date}", formatISODateFull(last.effectiveFrom, language))
                .replace("{price}", displayMoney(last.price))}
            </Text>
            <Text style={[styles.muted, isRTL && styles.rtl]}>{weeklySessionsText(last.limits, t).join(" · ")}</Text>
            <Text style={[sf.sectionHint, isRTL && sf.sectionHintRtl, styles.hint]}>{t("subscriptions.correct.hint")}</Text>
          </View>

          <View style={sf.card}>
            <Text style={[sf.cardTitle, isRTL && styles.rtl]}>{t("subscriptions.edit.modeLabel")}</Text>
            <View style={styles.choices}>
              <Choice label={t("subscriptions.correct.keepDate")} detail={formatISODateFull(last.effectiveFrom, language)} selected={dateChoice === "keep"} onPress={() => setDateChoice("keep")} isRTL={isRTL} />
              {periodStart && periodStart !== last.effectiveFrom ? (
                <Choice
                  label={t("subscriptions.edit.when.periodStart")}
                  detail={formatISODateFull(periodStart, language)}
                  selected={dateChoice === "periodStart"}
                  onPress={() => setDateChoice("periodStart")}
                  isRTL={isRTL}
                />
              ) : null}
              <Choice label={t("subscriptions.edit.when.other")} selected={dateChoice === "other"} onPress={() => setDateChoice("other")} isRTL={isRTL} />
            </View>
            {dateChoice === "other" ? (
              <View style={styles.spaced}>
                <DatePickerField appearance="embedded" label={t("subscriptions.edit.effectiveDateLabel")} value={otherDate} onChange={setOtherDate} />
              </View>
            ) : null}
          </View>

          <View style={sf.card}>
            <Text style={[sf.cardTitle, isRTL && styles.rtl]}>{t("subscriptions.edit.priceLabel")}</Text>
            <TextInput
              value={price}
              onChangeText={setPrice}
              keyboardType="decimal-pad"
              inputMode="decimal"
              accessibilityLabel={t("subscriptions.edit.priceLabel")}
              style={[sf.control, sf.controlInput, isRTL && styles.rtlInput]}
            />
          </View>

          <View style={sf.card}>
            <Text style={[sf.cardTitle, isRTL && styles.rtl]}>{t("subscriptions.edit.allowancesLabel")}</Text>
            <WeeklySessionsPicker value={limits} onChange={setLimits} />
          </View>

          <View style={styles.footer}>
            <PrimaryButton label={t("subscriptions.preview.checkAndContinue")} onPress={submit} loading={change.busy && !change.open} loadingLabel={t("common.loading")} />
            <Pressable onPress={() => router.back()} style={styles.secondaryAction} accessibilityRole="button">
              <Text style={styles.secondaryActionTxt}>{t("common.cancel")}</Text>
            </Pressable>
          </View>
        </View>
      </ScrollView>
      <SubscriptionPreviewSheet
        visible={change.open}
        preview={change.preview}
        busy={change.busy}
        notice={change.notice}
        confirmLabel={t("subscriptions.correct.confirm")}
        onCancel={change.close}
        onConfirm={(a) => void change.confirm(a)}
      />
    </>
  );
}

function Choice({ label, detail, selected, onPress, isRTL }: { label: string; detail?: string; selected: boolean; onPress: () => void; isRTL: boolean }) {
  return (
    <Pressable onPress={onPress} style={[styles.choice, selected && styles.choiceOn]} {...selectionA11y("radio", selected)}>
      <Text style={[styles.choiceLabel, isRTL && styles.rtl]}>{label}</Text>
      {detail ? <Text style={[styles.muted, isRTL && styles.rtl]}>{detail}</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.backgroundAlt },
  summary: { fontSize: 15, fontWeight: "800", color: theme.colors.text },
  muted: { fontSize: 13, fontWeight: "600", color: theme.colors.textMuted },
  hint: { marginTop: theme.spacing.sm, marginBottom: 0 },
  spaced: { marginTop: theme.spacing.md },
  choices: { gap: 8 },
  choice: {
    borderWidth: 1,
    borderColor: theme.colors.borderMuted,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceElevated,
    padding: 12,
    gap: 2,
    minHeight: theme.controls.minTouch,
  },
  choiceOn: { borderColor: theme.colors.cta },
  choiceLabel: { fontSize: 14, fontWeight: "800", color: theme.colors.text },
  footer: { gap: theme.spacing.sm, paddingTop: theme.spacing.xs },
  secondaryAction: { paddingVertical: theme.spacing.sm, alignItems: "center", minHeight: 44, justifyContent: "center" },
  secondaryActionTxt: { color: theme.colors.textMuted, fontWeight: "800" },
  rtl: { textAlign: "right", writingDirection: "rtl" },
  rtlInput: { textAlign: "right" },
});
