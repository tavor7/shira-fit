import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { theme } from "../../theme";
import { useI18n } from "../../context/I18nContext";
import { useToast } from "../../context/ToastContext";
import { supabase } from "../../lib/supabase";
import { sessionFormStyles as sf } from "../sessionFormStyles";
import { PrimaryButton } from "../PrimaryButton";
import { SubscriptionPreviewSheet } from "./SubscriptionPreviewSheet";
import { useSubscriptionChange } from "../../hooks/useSubscriptionChange";
import { rpcGetSubscriptionDetail } from "../../lib/subscriptions";
import { billingDaySwitchOptions } from "../../lib/billingDay";
import { studioTodayIso } from "../../lib/studioWeek";
import { formatISODateFull } from "../../lib/dateFormat";
import { selectionA11y } from "../../lib/a11ySelection";
import { useScreenContentStyle } from "../../hooks/useScreenLayout";

/** "Change billing day" (D1): the new day, then when to switch; the server's preview shows the short period's charge. */
export function BillingDayChangeForm({ subscriptionId }: { subscriptionId: string }) {
  const { t, isRTL, language } = useI18n();
  const screenContent = useScreenContentStyle("narrow");
  const { showToast } = useToast();
  const [loading, setLoading] = useState(true);
  const [currentDay, setCurrentDay] = useState<number | null>(null);
  const [period, setPeriod] = useState<{ start: string; end: string } | null>(null);
  const [dayText, setDayText] = useState("");
  const [switchDate, setSwitchDate] = useState<string | null>(null);

  const change = useSubscriptionChange(subscriptionId, () => {
    showToast({ message: t("subscriptions.billingDay.success"), variant: "success" });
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
        setCurrentDay(cur?.anchor_day ?? null);
        setPeriod(p ? { start: p.period_start, end: p.period_end } : null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [subscriptionId]);

  const day = Number.parseInt(dayText, 10);
  const validDay = Number.isInteger(day) && day >= 1 && day <= 31 && day !== currentDay;
  const options = useMemo(() => (validDay && period ? billingDaySwitchOptions(day, period) : []), [validDay, day, period]);
  const selected = options.find((o) => o.date === switchDate) ?? null;

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={theme.colors.cta} />
      </View>
    );
  }

  return (
    <>
      <ScrollView contentContainerStyle={[sf.content, screenContent]} style={sf.screen} keyboardShouldPersistTaps="handled">
        <View style={sf.sections}>
          <View style={sf.card}>
            <Text style={[sf.sectionHint, isRTL && sf.sectionHintRtl]}>
              {t("subscriptions.billingDay.current").replace("{day}", String(currentDay ?? "—"))}
            </Text>
            <Text style={[sf.label, isRTL && sf.labelRtl]}>{t("subscriptions.billingDay.newDay")}</Text>
            <TextInput
              value={dayText}
              onChangeText={(v) => {
                setDayText(v.replace(/[^0-9]/g, "").slice(0, 2));
                setSwitchDate(null);
              }}
              keyboardType="number-pad"
              inputMode="numeric"
              placeholder="1–31"
              accessibilityLabel={t("subscriptions.billingDay.newDay")}
              style={[sf.control, sf.controlInput, isRTL && styles.rtlInput]}
            />
            {dayText && !validDay ? <Text style={[sf.error, isRTL && styles.rtl]}>{t("subscriptions.billingDay.invalidDay")}</Text> : null}
          </View>

          {options.length ? (
            <View style={sf.card}>
              <Text style={[sf.cardTitle, isRTL && styles.rtl]}>{t("subscriptions.billingDay.switchWhen")}</Text>
              <View style={styles.choices}>
                {options.map((o) => (
                  <Pressable
                    key={o.date}
                    onPress={() => setSwitchDate(o.date)}
                    style={[styles.choice, switchDate === o.date && styles.choiceOn]}
                    {...selectionA11y("radio", switchDate === o.date)}
                  >
                    <Text style={[styles.choiceLabel, isRTL && styles.rtl]}>{formatISODateFull(o.date, language)}</Text>
                    <Text style={[styles.choiceDetail, isRTL && styles.rtl]}>
                      {o.insideCurrentPeriod ? t("subscriptions.billingDay.insidePeriod") : t("subscriptions.billingDay.afterPeriod")}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}

          <View style={styles.footer}>
            <PrimaryButton
              label={t("subscriptions.preview.checkAndContinue")}
              onPress={() => selected && void change.start({ kind: "billing_day", anchor_day: day, switch_date: selected.date })}
              disabled={!selected}
              loading={change.busy && !change.open}
              loadingLabel={t("common.loading")}
            />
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
        confirmLabel={t("subscriptions.billingDay.confirm")}
        onCancel={change.close}
        onConfirm={(a) => void change.confirm(a)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.backgroundAlt },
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
  choiceDetail: { fontSize: 12, fontWeight: "600", color: theme.colors.textMuted },
  footer: { gap: theme.spacing.sm, paddingTop: theme.spacing.xs },
  secondaryAction: { paddingVertical: theme.spacing.sm, alignItems: "center", minHeight: 44, justifyContent: "center" },
  secondaryActionTxt: { color: theme.colors.textMuted, fontWeight: "800" },
  rtl: { textAlign: "right", writingDirection: "rtl" },
  rtlInput: { textAlign: "right" },
});
