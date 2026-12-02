import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { useNavigation } from "expo-router/react-navigation";
import { theme } from "../../theme";
import { useI18n } from "../../context/I18nContext";
import { useToast } from "../../context/ToastContext";
import { useDiscardChangesPrompt } from "../../hooks/useDiscardChangesPrompt";
import { supabase } from "../../lib/supabase";
import { sessionFormStyles as sf } from "../sessionFormStyles";
import { AppSwitch } from "../AppSwitch";
import { DatePickerField } from "../DatePickerField";
import { PrimaryButton } from "../PrimaryButton";
import { WeeklySessionsPicker } from "./WeeklySessionsPicker";
import { SubscriptionPreviewSheet } from "./SubscriptionPreviewSheet";
import { useSubscriptionChange } from "../../hooks/useSubscriptionChange";
import {
  emptyWeeklyLimits,
  rpcGetSubscriptionDetail,
  withUnlimited,
  SUBSCRIPTION_TIERS,
  type WeeklyLimits,
} from "../../lib/subscriptions";
import { planEffectiveDate, splitsBillingPeriod, type EffectiveDateChoiceId, type EffectiveDatePlan } from "../../lib/subscriptionEffectiveDate";
import { subscriptionErrorMessage } from "../../lib/subscriptionErrors";
import { studioTodayIso } from "../../lib/studioWeek";
import { formatISODateFull } from "../../lib/dateFormat";
import { rowFlipFor } from "../../lib/layoutDirection";
import { useScreenContentStyle } from "../../hooks/useScreenLayout";
import { selectionA11y } from "../../lib/a11ySelection";

type Terms = { price: string; clearEndDate: boolean; endDate: string; allowances: WeeklyLimits };

function sameAllowances(a: WeeklyLimits, b: WeeklyLimits): boolean {
  return SUBSCRIPTION_TIERS.every((tier) => (a[tier] ?? 0) === (b[tier] ?? 0));
}

function sameTerms(a: Terms, b: Terms): boolean {
  const pa = Number.parseFloat(a.price.replace(",", "."));
  const pb = Number.parseFloat(b.price.replace(",", "."));
  return (
    pa === pb &&
    a.clearEndDate === b.clearEndDate &&
    (a.clearEndDate || a.endDate === b.endDate) &&
    sameAllowances(a.allowances, b.allowances)
  );
}

/**
 * "Change subscription": what changes, and from when (owner decision D2). The date choices and the recommendation come
 * from the server's own billing periods (planEffectiveDate). Saving opens the server's preview of exactly what changes
 * (money, sessions) and applies only that (useSubscriptionChange). A start-date correction is a separate screen.
 */
export function EditSubscriptionForm({ subscriptionId }: { subscriptionId: string }) {
  const { t, isRTL, language } = useI18n();
  const screenContent = useScreenContentStyle("narrow");
  const { showToast } = useToast();
  const { promptDiscardChanges, discardDialog } = useDiscardChangesPrompt(isRTL);
  const navigation = useNavigation();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [plan, setPlan] = useState<EffectiveDatePlan | null>(null);
  const [nextBillingDate, setNextBillingDate] = useState<string | null>(null);
  const [choice, setChoice] = useState<EffectiveDateChoiceId | "other">("other");
  const [effectiveDate, setEffectiveDate] = useState(studioTodayIso());
  const [price, setPrice] = useState("");
  const [clearEndDate, setClearEndDate] = useState(false);
  const [endDate, setEndDate] = useState("");
  const [allowances, setAllowances] = useState<WeeklyLimits>(emptyWeeklyLimits());
  const [noChange, setNoChange] = useState(false);

  const allowLeaveRef = useRef(false);
  const change = useSubscriptionChange(subscriptionId, () => {
    showToast({ message: t("subscriptions.edit.success"), variant: "success" });
    allowLeaveRef.current = true;
    router.back();
  });
  const [savedTerms, setSavedTerms] = useState<Terms | null>(null);
  const terms: Terms = useMemo(() => ({ price, clearEndDate, endDate, allowances }), [price, clearEndDate, endDate, allowances]);
  const dirtyRef = useRef(false);
  dirtyRef.current = savedTerms !== null && !sameTerms(terms, savedTerms);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await rpcGetSubscriptionDetail(supabase, subscriptionId);
        if (cancelled) return;
        if (!res.ok) {
          setLoadError(subscriptionErrorMessage(res.error, t));
          return;
        }
        const versions = [...res.versions].sort((a, b) => a.version_no - b.version_no);
        const current = versions.find((v) => v.effective_to === null) ?? versions[versions.length - 1];
        const p = planEffectiveDate({
          todayIso: studioTodayIso(),
          billingPeriods: res.billing_periods,
          nextBillingDate: res.next_billing_date,
          currentVersionEffectiveFrom: current?.effective_from ?? studioTodayIso(),
          planStartDate: current?.plan_start_date ?? studioTodayIso(),
        });
        setPlan(p);
        setNextBillingDate(res.next_billing_date);
        setChoice(p.defaultId ?? "other");
        setEffectiveDate(p.defaultDate);
        const loaded: Terms = {
          price: String(current?.monthly_price_ils ?? 0),
          clearEndDate: current?.plan_end_date == null,
          endDate: current?.plan_end_date ?? "",
          allowances: { ...emptyWeeklyLimits(), ...withUnlimited(current?.allowances, current?.unlimited_tiers) },
        };
        setSavedTerms(loaded);
        setPrice(loaded.price);
        setClearEndDate(loaded.clearEndDate);
        setEndDate(loaded.endDate);
        setAllowances(loaded.allowances);
      } catch (e) {
        if (!cancelled) setLoadError(subscriptionErrorMessage(e instanceof Error ? e.message : null, t));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [subscriptionId, t]);

  useEffect(() => {
    return navigation.addListener("beforeRemove", (e) => {
      if (allowLeaveRef.current || !dirtyRef.current) return;
      e.preventDefault();
      promptDiscardChanges(
        t("sessionForm.unsavedTitle"),
        t("sessionForm.unsavedEditBody"),
        { cancel: t("common.cancel"), discard: t("sessionForm.discard") },
        () => {
          allowLeaveRef.current = true;
          navigation.dispatch(e.data.action);
        }
      );
    });
  }, [navigation, t, promptDiscardChanges]);

  function pickChoice(id: EffectiveDateChoiceId | "other") {
    setChoice(id);
    const c = plan?.choices.find((x) => x.id === id);
    if (c) setEffectiveDate(c.date);
  }

  function runEdit() {
    if (savedTerms && sameTerms(terms, savedTerms)) {
      setNoChange(true);
      return;
    }
    const priceNum = Number.parseFloat(price.replace(",", "."));
    void change.start({
      kind: "terms",
      effective_from: effectiveDate,
      price: Number.isFinite(priceNum) ? priceNum : null,
      plan_end_date: clearEndDate ? null : endDate || null,
      clear_end_date: clearEndDate,
      allowances,
    });
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={theme.colors.cta} />
      </View>
    );
  }

  if (loadError || !plan) {
    return (
      <View style={styles.center}>
        <Text style={[styles.errorText, isRTL && styles.rtlText]}>{loadError ?? t("subscriptions.detail.loadError")}</Text>
      </View>
    );
  }

  const date = (iso: string) => formatISODateFull(iso, language);
  const reasonText =
    plan.reason.key === "reasonScheduled"
      ? t("subscriptions.edit.when.reasonScheduled")
      : t(`subscriptions.edit.when.${plan.reason.key}`).replace("{date}", date(plan.reason.date));
  const showMidPeriod = splitsBillingPeriod(plan, effectiveDate, nextBillingDate);
  const isRecommended = (id: EffectiveDateChoiceId | "other") =>
    id === "other" ? plan.defaultId === null : plan.defaultId === id;

  return (
    <>
      <ScrollView contentContainerStyle={[sf.content, screenContent]} style={sf.screen} keyboardShouldPersistTaps="handled">
        <View style={sf.sections}>
          <View style={sf.card}>
            <Text style={[sf.cardTitle, isRTL && styles.rtlText]}>{t("subscriptions.edit.priceLabel")}</Text>
            <TextInput
              value={price}
              onChangeText={(v) => {
                setPrice(v);
                setNoChange(false);
              }}
              keyboardType="decimal-pad"
              inputMode="decimal"
              accessibilityLabel={t("subscriptions.edit.priceLabel")}
              style={[sf.control, sf.controlInput, isRTL && styles.rtlInput]}
            />
          </View>

          <View style={sf.card}>
            <Text style={[sf.cardTitle, isRTL && styles.rtlText]}>{t("subscriptions.edit.allowancesLabel")}</Text>
            <WeeklySessionsPicker
              value={allowances}
              onChange={(v) => {
                setAllowances(v);
                setNoChange(false);
              }}
            />
          </View>

          <View style={sf.card}>
            <View style={[styles.toggleRow, rowFlipFor(isRTL) && styles.rowRtl]}>
              <Text style={[sf.cardTitle, styles.flexText, isRTL && styles.rtlText]}>{t("subscriptions.edit.clearEndDateToggle")}</Text>
              <AppSwitch
                value={clearEndDate}
                onValueChange={(v) => {
                  setClearEndDate(v);
                  setNoChange(false);
                }}
                accessibilityLabel={t("subscriptions.edit.clearEndDateToggle")}
              />
            </View>
            {!clearEndDate ? (
              <View style={styles.spaced}>
                <DatePickerField appearance="embedded" label={t("subscriptions.edit.endDateLabel")} value={endDate} onChange={setEndDate} />
              </View>
            ) : null}
          </View>

          <View style={sf.card}>
            <Text style={[sf.cardTitle, isRTL && styles.rtlText]}>{t("subscriptions.edit.modeLabel")}</Text>
            <View style={styles.choices} accessibilityRole="radiogroup">
              {plan.choices.map((c) => (
                <ChoiceRow
                  key={c.id}
                  label={t(`subscriptions.edit.when.${c.id}`)}
                  detail={c.available ? date(c.date) : t("subscriptions.edit.when.unavailable").replace("{date}", date(plan.minDate))}
                  selected={choice === c.id}
                  recommended={isRecommended(c.id)}
                  disabled={!c.available}
                  onPress={() => pickChoice(c.id)}
                />
              ))}
              <ChoiceRow
                label={t("subscriptions.edit.when.other")}
                detail={choice === "other" ? date(effectiveDate) : undefined}
                selected={choice === "other"}
                recommended={isRecommended("other")}
                onPress={() => pickChoice("other")}
              />
            </View>
            {choice === "other" ? (
              <View style={styles.spaced}>
                <DatePickerField
                  appearance="embedded"
                  label={t("subscriptions.edit.effectiveDateLabel")}
                  value={effectiveDate}
                  onChange={setEffectiveDate}
                  minimumDate={new Date(`${plan.minDate}T12:00:00`)}
                />
              </View>
            ) : null}
            <Text style={[sf.sectionHint, isRTL && sf.sectionHintRtl, styles.reason]}>{reasonText}</Text>
            {showMidPeriod ? (
              <Text style={[sf.sectionHint, isRTL && sf.sectionHintRtl, styles.note]}>{t("subscriptions.edit.when.midPeriodNote")}</Text>
            ) : null}
          </View>

          <View style={styles.footer}>
            {noChange ? (
              <Text style={[styles.noChange, isRTL && styles.rtlText]} accessibilityRole="alert">
                {t("subscriptions.edit.noChange")}
              </Text>
            ) : null}
            <PrimaryButton label={t("subscriptions.edit.submit")} onPress={runEdit} loading={change.busy && !change.open} loadingLabel={t("common.loading")} />
            <Pressable
              onPress={() => router.back()}
              style={({ pressed }) => [styles.secondaryAction, pressed && { opacity: 0.85 }]}
              accessibilityRole="button"
              accessibilityLabel={t("common.cancel")}
            >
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
        confirmLabel={t("subscriptions.preview.confirmChange")}
        onCancel={change.close}
        onConfirm={(a) => void change.confirm(a)}
      />
      {discardDialog}
    </>
  );
}

function ChoiceRow({
  label,
  detail,
  selected,
  recommended,
  disabled,
  onPress,
}: {
  label: string;
  detail?: string;
  selected: boolean;
  recommended: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const { t, isRTL } = useI18n();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.choice, selected && styles.choiceOn, disabled && styles.choiceDisabled, pressed && !selected && { opacity: 0.85 }]}
      {...selectionA11y("radio", selected, disabled)}
    >
      <View style={[styles.choiceRow, rowFlipFor(isRTL) && styles.rowRtl]}>
        <View style={[styles.radio, selected && styles.radioOn]} />
        <View style={styles.choiceText}>
          <View style={[styles.choiceTitleRow, rowFlipFor(isRTL) && styles.rowRtl]}>
            <Text style={[styles.choiceLabel, isRTL && styles.rtlText]}>{label}</Text>
            {recommended ? <Text style={styles.badge}>{t("subscriptions.edit.when.recommended")}</Text> : null}
          </View>
          {detail ? <Text style={[styles.choiceDetail, isRTL && styles.rtlText]}>{detail}</Text> : null}
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.backgroundAlt },
  errorText: { color: theme.colors.error, fontWeight: "700", padding: theme.spacing.lg },
  spaced: { marginTop: theme.spacing.md },
  toggleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: theme.spacing.sm },
  rowRtl: { flexDirection: "row-reverse" },
  flexText: { flexShrink: 1, marginBottom: 0 },
  choices: { gap: 8 },
  choice: {
    borderWidth: 1,
    borderColor: theme.colors.borderMuted,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceElevated,
    paddingVertical: 10,
    paddingHorizontal: 12,
    minHeight: theme.controls.minTouch,
    justifyContent: "center",
  },
  choiceOn: { borderColor: theme.colors.cta },
  choiceDisabled: { opacity: 0.5 },
  choiceRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  radio: { width: 18, height: 18, borderRadius: 9, borderWidth: 2, borderColor: theme.colors.borderInput },
  radioOn: { borderColor: theme.colors.cta, backgroundColor: theme.colors.cta },
  choiceText: { flex: 1, minWidth: 0, gap: 2 },
  choiceTitleRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  choiceLabel: { fontSize: 14, fontWeight: "700", color: theme.colors.text, flexShrink: 1 },
  choiceDetail: { fontSize: 12, fontWeight: "600", color: theme.colors.textMuted },
  badge: {
    fontSize: 11,
    fontWeight: "800",
    color: theme.colors.text,
    backgroundColor: theme.colors.accentLight,
    paddingHorizontal: 8,
    paddingVertical: 1,
    borderRadius: theme.radius.full,
    overflow: "hidden",
  },
  reason: { marginTop: theme.spacing.sm, marginBottom: 0 },
  note: { marginTop: 4, marginBottom: 0 },
  noChange: { color: theme.colors.textMuted, fontSize: 13, fontWeight: "700", lineHeight: 19 },
  footer: { gap: theme.spacing.sm, paddingTop: theme.spacing.xs },
  secondaryAction: { paddingVertical: theme.spacing.sm, alignItems: "center", minHeight: 44, justifyContent: "center" },
  secondaryActionTxt: { color: theme.colors.textMuted, fontWeight: "800" },
  rtlText: { textAlign: "right" },
  rtlInput: { textAlign: "right" },
});
