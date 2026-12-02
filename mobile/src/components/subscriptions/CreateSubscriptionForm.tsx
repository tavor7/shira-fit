import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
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
import { PayeePickerModal, type PayeePickerRow } from "../PayeePickerModal";
import { formatISODateFull } from "../../lib/dateFormat";
import { studioTodayIso } from "../../lib/studioWeek";
import { SubscriptionPreviewSheet } from "./SubscriptionPreviewSheet";
import { useSubscriptionChange } from "../../hooks/useSubscriptionChange";
import { fetchAccountSummary, fetchPotentialDuplicates, type DuplicateMatch } from "../../lib/subscriptionChanges";
import { WeeklySessionsPicker } from "./WeeklySessionsPicker";
import { SegmentedChoice } from "../SegmentedChoice";
import {
  durationMatchingEndDate,
  endDateForDuration,
  SUBSCRIPTION_DURATION_MONTHS,
  type SubscriptionDurationMonths,
} from "../../lib/subscriptionDuration";
import {
  applySuggestion,
  editPrice,
  fetchGroupPriceDefaults,
  formatPriceInput,
  groupOnlyQuota,
  suggestedMonthlyPrice,
  type GroupPriceDefaults,
  type PriceFieldState,
} from "../../lib/subscriptionPriceDefaults";
import { rpcGetSubscriptionTermsStatus } from "../../lib/subscriptionTerms";
import { pluralKey } from "../../lib/pluralKey";
import {
  emptyWeeklyLimits,
  generateClientRequestId,
  rpcGetSubscriptionDetail,
  withUnlimited,
  validateCreateSubscriptionInput,
  type WeeklyLimits,
} from "../../lib/subscriptions";
import { rowFlipFor } from "../../lib/layoutDirection";
import { displayMoney } from "../../lib/displayFormat";
import { useScreenContentStyle } from "../../hooks/useScreenLayout";
import { SESSION_PAYMENT_METHOD_KEYS, paymentMethodHistoryLabel, type SessionPaymentMethodKey } from "../../lib/paymentMethod";

type DurationChoice = SubscriptionDurationMonths | "custom";

const DURATION_LABEL_KEYS: Record<SubscriptionDurationMonths, string> = {
  1: "subscriptions.create.duration1m",
  3: "subscriptions.create.duration3m",
  6: "subscriptions.create.duration6m",
  12: "subscriptions.create.duration12m",
};

/**
 * Field order (athlete → weekly quotas → dates/duration → monthly price → summary → create) lets the price come last,
 * after the settings it depends on: a group-only quota of 1-4 pre-fills the configured default price
 * (subscriptionPriceDefaults.ts rules), which the manager can override.
 *
 * Full pushed-screen create form, matching CreateSessionForm's shell (sessionFormStyles card
 * sections, footer save + secondary cancel link, discard-changes guard on back navigation) rather
 * than a modal popup — this app presents every creation flow as a screen, not a sheet.
 */
export function CreateSubscriptionForm({ renewFromId }: { renewFromId?: string } = {}) {
  const { t, language, isRTL } = useI18n();
  const screenContent = useScreenContentStyle("narrow");
  const { showToast } = useToast();
  const { promptDiscardChanges, discardDialog } = useDiscardChangesPrompt(isRTL);
  const navigation = useNavigation();

  const [payeePickerOpen, setPayeePickerOpen] = useState(false);
  const [payee, setPayee] = useState<PayeePickerRow | null>(null);
  const [priceField, setPriceField] = useState<PriceFieldState>({ text: "", source: "empty" });
  const price = priceField.text;
  // Studio calendar date (Asia/Jerusalem), not the device's.
  const [startDate, setStartDate] = useState(() => studioTodayIso());
  const [noEndDate, setNoEndDate] = useState(true);
  const [endDate, setEndDate] = useState("");
  const [duration, setDuration] = useState<DurationChoice | null>(null);
  const [allowances, setAllowances] = useState<WeeklyLimits>(() => ({ ...emptyWeeklyLimits(), group: 2 }));
  const [priceDefaults, setPriceDefaults] = useState<GroupPriceDefaults>({});
  const [errors, setErrors] = useState<Set<string>>(new Set());
  const [recordInitialPayment, setRecordInitialPayment] = useState(false);
  const [initialPaymentAmount, setInitialPaymentAmount] = useState("");
  const [initialPaymentMethod, setInitialPaymentMethod] = useState<SessionPaymentMethodKey>("cash");
  const [initialPaymentPayerName, setInitialPaymentPayerName] = useState("");
  // Stable for this submit attempt and any of its retries, so a duplicate tap never double-records.
  const clientRequestIdRef = useRef(generateClientRequestId());
  const allowLeaveRef = useRef(false);
  // Billing day (D1): the start date's day unless the manager picks another one.
  const [customAnchor, setCustomAnchor] = useState(false);
  const [anchorText, setAnchorText] = useState("");
  const [duplicates, setDuplicates] = useState<DuplicateMatch[]>([]);
  const [accountBalance, setAccountBalance] = useState<number | null>(null);
  const startDayOfMonth = /^\d{4}-\d{2}-\d{2}$/.test(startDate) ? Number(startDate.slice(8, 10)) : null;
  const anchorParsed = Number.parseInt(anchorText, 10);
  const anchorDay = Number.isInteger(anchorParsed) && anchorParsed >= 1 && anchorParsed <= 31 ? anchorParsed : null;

  const change = useSubscriptionChange(null, (result) => {
    const newId = result?.subscription_id as string | undefined;
    void (async () => {
      let awaitingTerms = false;
      if (newId) {
        try {
          const statuses = await rpcGetSubscriptionTermsStatus(supabase, [newId]);
          awaitingTerms = statuses[newId]?.status === "pending";
        } catch {
          // informational only; the detail screen shows the status too
        }
      }
      showToast({
        message: t(renewFromId ? "subscriptions.reactivate.success" : awaitingTerms ? "subscriptions.create.successAwaitingTerms" : "subscriptions.create.success"),
        variant: "success",
      });
      allowLeaveRef.current = true;
      router.replace(newId ? `/(app)/manager/subscriptions/${newId}` : "/(app)/manager/subscriptions");
    })();
  });

  // Who is being picked: existing debt on the account, and possible duplicate people (D9, a warning only).
  useEffect(() => {
    let cancelled = false;
    setDuplicates([]);
    setAccountBalance(null);
    if (!payee) return;
    const manual = payee.kind === "manual";
    void fetchPotentialDuplicates(supabase, payee.id, manual).then((m) => {
      if (!cancelled) setDuplicates(m);
    });
    void fetchAccountSummary(supabase, payee.id, manual).then((s) => {
      if (!cancelled) setAccountBalance(s?.balance ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [payee]);

  // Renewal (D7): the previous subscription's terms, editable.
  useEffect(() => {
    if (!renewFromId) return;
    let cancelled = false;
    void (async () => {
      const res = await rpcGetSubscriptionDetail(supabase, renewFromId);
      if (cancelled || !res.ok) return;
      const latest = [...res.versions].sort((a, b) => a.version_no - b.version_no).pop();
      const sub = res.subscription;
      const table = sub.payee_is_manual ? "manual_participants" : "profiles";
      const { data } = await supabase.from(table).select("full_name").eq(sub.payee_is_manual ? "id" : "user_id", sub.payee_id).maybeSingle();
      if (cancelled) return;
      setPayee({ kind: sub.payee_is_manual ? "manual" : "app", id: sub.payee_id, full_name: (data as { full_name?: string } | null)?.full_name ?? "" } as PayeePickerRow);
      if (latest) {
        setPriceField({ text: formatPriceInput(latest.monthly_price_ils), source: "manual" });
        setAllowances({ ...emptyWeeklyLimits(), ...withUnlimited(latest.allowances, latest.unlimited_tiers) });
        setCustomAnchor(true);
        setAnchorText(String(latest.anchor_day));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [renewFromId]);

  const formSerialized = useMemo(
    () => JSON.stringify({ payeeId: payee?.id ?? "", price, startDate, noEndDate, endDate, allowances }),
    [payee, price, startDate, noEndDate, endDate, allowances]
  );
  const baselineRef = useRef(formSerialized);
  const formSerializedRef = useRef(formSerialized);
  formSerializedRef.current = formSerialized;

  useEffect(() => {
    let cancelled = false;
    // Suggestions only; if the defaults can't be loaded the manager simply enters the price.
    fetchGroupPriceDefaults(supabase)
      .then((d) => {
        if (!cancelled) setPriceDefaults(d);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const suggestion = useMemo(() => suggestedMonthlyPrice(allowances, priceDefaults), [allowances, priceDefaults]);
  const groupQuota = groupOnlyQuota(allowances);

  // A suggested price follows the quota; a price the manager typed is never overwritten.
  useEffect(() => {
    setPriceField((cur) => applySuggestion(cur, suggestion));
  }, [suggestion]);

  function onStartDateChange(next: string) {
    setStartDate(next);
    if (typeof duration === "number") setEndDate(endDateForDuration(next, duration) ?? "");
  }

  function onDurationChange(next: DurationChoice) {
    setDuration(next);
    if (typeof next === "number") setEndDate(endDateForDuration(startDate, next) ?? "");
  }

  function onEndDateChange(next: string) {
    setEndDate(next);
    // A manual end date keeps a preset highlighted only if it is exactly that preset's date; otherwise it is Custom.
    setDuration(durationMatchingEndDate(startDate, next) ?? "custom");
  }

  useEffect(() => {
    return navigation.addListener("beforeRemove", (e) => {
      if (allowLeaveRef.current) return;
      if (formSerializedRef.current === baselineRef.current) return;
      e.preventDefault();
      promptDiscardChanges(
        t("sessionForm.unsavedTitle"),
        t("sessionForm.unsavedCreateBody"),
        { cancel: t("common.cancel"), discard: t("sessionForm.discard") },
        () => {
          allowLeaveRef.current = true;
          navigation.dispatch(e.data.action);
        }
      );
    });
  }, [navigation, t, promptDiscardChanges]);

  function confirmLeaveThen(go: () => void) {
    if (formSerializedRef.current === baselineRef.current) {
      allowLeaveRef.current = true;
      go();
      return;
    }
    promptDiscardChanges(
      t("sessionForm.unsavedTitle"),
      t("sessionForm.unsavedCreateBody"),
      { cancel: t("common.cancel"), discard: t("sessionForm.discard") },
      () => {
        allowLeaveRef.current = true;
        go();
      }
    );
  }

  const priceNum = Number.parseFloat(price.replace(",", "."));

  // Default the initial-payment amount to the current monthly price the moment the toggle turns
  // on (not continuously afterward -- once set, a manager's own edit to either field is never
  // silently overwritten).
  function onToggleInitialPayment(next: boolean) {
    setRecordInitialPayment(next);
    if (next && !initialPaymentAmount && Number.isFinite(priceNum) && priceNum > 0) {
      setInitialPaymentAmount(formatPriceInput(priceNum));
    }
  }

  const initialPaymentAmountNum = Number.parseFloat(initialPaymentAmount.replace(",", "."));

  const input = useMemo(
    () => ({
      payeeId: payee?.id ?? "",
      payeeIsManual: payee?.kind === "manual",
      monthlyPriceIls: priceNum,
      startDate,
      endDate: noEndDate ? null : endDate || null,
      allowances,
      // clientRequestId is intentionally NOT read here (refs must not be read during render) --
      // submit() attaches it directly from clientRequestIdRef right before the RPC call.
      initialPayment:
        recordInitialPayment && Number.isFinite(initialPaymentAmountNum) && initialPaymentAmountNum > 0
          ? {
              amountIls: initialPaymentAmountNum,
              paymentMethod: initialPaymentMethod,
              payerName: initialPaymentPayerName.trim() || null,
            }
          : null,
    }),
    [
      payee,
      priceNum,
      startDate,
      noEndDate,
      endDate,
      allowances,
      recordInitialPayment,
      initialPaymentAmountNum,
      initialPaymentMethod,
      initialPaymentPayerName,
    ]
  );

  function submit() {
    const problems = validateCreateSubscriptionInput(input);
    const errSet = new Set(problems.map((p) => p.field));
    if (recordInitialPayment && (!Number.isFinite(initialPaymentAmountNum) || initialPaymentAmountNum <= 0)) {
      errSet.add("initialPaymentAmount");
    }
    if (customAnchor && anchorDay === null) errSet.add("anchorDay");
    if (errSet.size > 0) {
      setErrors(errSet);
      return;
    }
    setErrors(new Set());
    // The server creates it inside a rolled-back preview first (first charge, covered bookings), then for real on confirm.
    void change.start({
      kind: "create",
      payee_id: input.payeeId,
      payee_is_manual: input.payeeIsManual,
      price: input.monthlyPriceIls,
      start_date: input.startDate,
      end_date: input.endDate,
      anchor_day: customAnchor ? anchorDay : null,
      allowances: input.allowances,
      initial_payment_amount: input.initialPayment?.amountIls ?? null,
      initial_payment_method: input.initialPayment?.paymentMethod ?? null,
      initial_payment_payer_name: input.initialPayment?.payerName ?? null,
      request_id: clientRequestIdRef.current,
      renewed_from: renewFromId ?? null,
    });
  }

  const anchorShown = customAnchor && anchorDay !== null ? anchorDay : startDayOfMonth;
  const summaryLine = payee && Number.isFinite(priceNum) && priceNum >= 0
    ? t("subscriptions.create.summaryLine")
        .replace("{name}", payee.full_name)
        .replace("{price}", displayMoney(priceNum))
        .replace("{start}", formatISODateFull(startDate, language))
    : null;

  return (
    <>
      <ScrollView contentContainerStyle={[sf.content, screenContent]} style={sf.screen} keyboardShouldPersistTaps="handled">
        <View style={sf.sections}>
          <View style={sf.card}>
            <Text style={[sf.cardTitle, isRTL && styles.rtlText]}>{t("subscriptions.create.payeeLabel")}</Text>
            <PrimaryButton
              label={payee ? payee.full_name : t("subscriptions.create.pickPayee")}
              onPress={() => setPayeePickerOpen(true)}
              variant="ghost"
              disabled={!!renewFromId}
            />
            {errors.has("payee") ? <Text style={[sf.error, isRTL && styles.rtlText]}>{t("subscriptions.errPayeeRequired")}</Text> : null}
            {accountBalance != null && accountBalance !== 0 ? (
              <Text style={[styles.payeeNote, isRTL && styles.rtlText]}>
                {accountBalance > 0
                  ? t("subscriptions.create.existingDebt").replace("{amount}", displayMoney(accountBalance))
                  : t("subscriptions.create.existingCredit").replace("{amount}", displayMoney(-accountBalance))}
              </Text>
            ) : null}
            {duplicates.length ? (
              <View style={styles.duplicateBox} accessibilityRole="alert">
                {duplicates.map((d) => (
                  <Text key={d.id} style={[styles.duplicateText, isRTL && styles.rtlText]}>
                    {t(d.live_subscription_id ? "subscriptions.create.duplicateWithSubscription" : "subscriptions.create.duplicate")
                      .replace("{name}", d.name)
                      .replace("{kind}", t(d.kind === "manual" ? "subscriptions.create.duplicateManual" : "subscriptions.create.duplicateApp"))
                      .replace("{match}", t(d.phone_match ? "subscriptions.create.matchPhone" : "subscriptions.create.matchName"))}
                  </Text>
                ))}
                <Text style={[styles.duplicateHint, isRTL && styles.rtlText]}>{t("subscriptions.create.duplicateHint")}</Text>
              </View>
            ) : null}
          </View>

          <View style={sf.card}>
            <Text style={[sf.cardTitle, isRTL && styles.rtlText]}>{t("subscriptions.create.allowancesLabel")}</Text>
            <WeeklySessionsPicker value={allowances} onChange={setAllowances} />
          </View>

          <View style={sf.card}>
            <Text style={[sf.cardTitle, isRTL && styles.rtlText]}>{t("subscriptions.datesTitle")}</Text>
            <DatePickerField appearance="embedded" label={t("subscriptions.create.startDateLabel")} value={startDate} onChange={onStartDateChange} />
            {errors.has("startDate") ? <Text style={[sf.error, isRTL && styles.rtlText]}>{t("subscriptions.errStartDateInvalid")}</Text> : null}

            <View style={[styles.toggleRow, styles.spaced, rowFlipFor(isRTL) && styles.toggleRowRtl]}>
              <Text style={[sf.label, isRTL && sf.labelRtl, styles.flexLabel]}>
                {anchorShown != null ? t("subscriptions.create.billingDayLine").replace("{day}", String(anchorShown)) : t("subscriptions.detail.billingDay")}
              </Text>
              <AppSwitch
                value={customAnchor}
                onValueChange={(v) => {
                  setCustomAnchor(v);
                  if (v && !anchorText && startDayOfMonth) setAnchorText(String(startDayOfMonth));
                }}
                accessibilityLabel={t("subscriptions.create.customBillingDay")}
              />
            </View>
            <Text style={[sf.sectionHint, isRTL && sf.sectionHintRtl, styles.priceHint]}>{t("subscriptions.create.customBillingDay")}</Text>
            {customAnchor ? (
              <View style={styles.spaced}>
                <TextInput
                  value={anchorText}
                  onChangeText={(v) => setAnchorText(v.replace(/[^0-9]/g, "").slice(0, 2))}
                  keyboardType="number-pad"
                  inputMode="numeric"
                  placeholder="1–31"
                  accessibilityLabel={t("subscriptions.detail.billingDay")}
                  style={[sf.control, sf.controlInput, isRTL && styles.rtlInput]}
                />
                {errors.has("anchorDay") || (anchorText && anchorDay === null) ? (
                  <Text style={[sf.error, isRTL && styles.rtlText]}>{t("subscriptions.billingDay.invalidDay")}</Text>
                ) : null}
                {anchorDay !== null && anchorDay !== startDayOfMonth ? (
                  <Text style={[sf.sectionHint, isRTL && sf.sectionHintRtl, styles.priceHint]}>{t("subscriptions.create.firstPeriodProrated")}</Text>
                ) : null}
              </View>
            ) : null}

            <View style={[styles.toggleRow, styles.spaced, rowFlipFor(isRTL) && styles.toggleRowRtl]}>
              <Text style={[sf.label, isRTL && sf.labelRtl]}>{t("subscriptions.create.noEndDateToggle")}</Text>
              <AppSwitch value={noEndDate} onValueChange={setNoEndDate} accessibilityLabel={t("subscriptions.create.noEndDateToggle")} />
            </View>
            {!noEndDate ? (
              <View style={styles.spaced}>
                <Text style={[sf.label, isRTL && sf.labelRtl, styles.durationLabel]}>{t("subscriptions.create.durationLabel")}</Text>
                <SegmentedChoice<string>
                  options={SUBSCRIPTION_DURATION_MONTHS.map((m) => ({ value: String(m), label: t(DURATION_LABEL_KEYS[m]) }))}
                  value={typeof duration === "number" ? String(duration) : null}
                  onChange={(v) => onDurationChange(Number(v) as SubscriptionDurationMonths)}
                  isRTL={isRTL}
                  accessibilityLabel={t("subscriptions.create.durationLabel")}
                />
                {duration === "custom" && endDate ? (
                  <Text style={[sf.sectionHint, isRTL && sf.sectionHintRtl, styles.durationCustom]}>
                    {t("subscriptions.create.durationCustom")}
                  </Text>
                ) : null}
                <Text style={[sf.sectionHint, isRTL && sf.sectionHintRtl, styles.durationHint]}>{t("subscriptions.create.durationHint")}</Text>
                <DatePickerField
                  appearance="embedded"
                  label={t("subscriptions.create.endDateLabel")}
                  value={endDate}
                  onChange={onEndDateChange}
                  minimumDate={startDate ? new Date(startDate) : undefined}
                />
                {errors.has("endDate") ? <Text style={[sf.error, isRTL && styles.rtlText]}>{t("subscriptions.errEndDateInvalid")}</Text> : null}
              </View>
            ) : null}
          </View>

          <View style={sf.card}>
            <Text style={[sf.cardTitle, isRTL && styles.rtlText]}>{t("subscriptions.create.priceLabel")}</Text>
            <TextInput
              value={price}
              onChangeText={(txt) => setPriceField(editPrice(txt))}
              keyboardType="decimal-pad"
              inputMode="decimal"
              placeholder="0"
              accessibilityLabel={t("subscriptions.create.priceLabel")}
              style={[sf.control, sf.controlInput, isRTL && styles.rtlInput]}
            />
            {errors.has("price") ? <Text style={[sf.error, isRTL && styles.rtlText]}>{t("subscriptions.errPriceInvalid")}</Text> : null}
            {suggestion && priceField.source === "suggested" ? (
              <Text style={[sf.sectionHint, isRTL && sf.sectionHintRtl, styles.priceHint]}>
                {pluralKey(t, "subscriptions.create.priceDefaultApplied", suggestion.quota).replace("{n}", String(suggestion.quota))}
              </Text>
            ) : null}
            {suggestion && priceField.source === "manual" && price.trim() !== formatPriceInput(suggestion.price) ? (
              <View style={[styles.defaultRow, rowFlipFor(isRTL) && styles.toggleRowRtl]}>
                <Text style={[sf.sectionHint, isRTL && sf.sectionHintRtl, styles.defaultRowText]}>
                  {pluralKey(t, "subscriptions.create.priceDefaultAvailable", suggestion.quota)
                    .replace("{n}", String(suggestion.quota))
                    .replace("{price}", displayMoney(suggestion.price))}
                </Text>
                <Pressable
                  onPress={() => setPriceField({ text: formatPriceInput(suggestion.price), source: "suggested" })}
                  style={({ pressed }) => [styles.useDefault, pressed && { opacity: 0.85 }]}
                  accessibilityRole="button"
                >
                  <Text style={styles.useDefaultTxt}>{t("subscriptions.create.priceUseDefault")}</Text>
                </Pressable>
              </View>
            ) : null}
            {!suggestion && groupQuota != null ? (
              <Text style={[sf.sectionHint, isRTL && sf.sectionHintRtl, styles.priceHint]}>
                {pluralKey(t, "subscriptions.create.priceNoDefault", groupQuota).replace("{n}", String(groupQuota))}
              </Text>
            ) : null}
            {/^\d{4}-\d{2}-\d{2}$/.test(startDate) ? (
              <Text style={[sf.sectionHint, isRTL && sf.sectionHintRtl, styles.priceHint]}>
                {t("subscriptions.create.priceMonthlyHint").replace("{d}", String(Number(startDate.slice(8, 10))))}
              </Text>
            ) : null}
          </View>

          <View style={sf.card}>
            <View style={[styles.toggleRow, rowFlipFor(isRTL) && styles.toggleRowRtl]}>
              <Text style={[sf.cardTitle, isRTL && styles.rtlText]}>{t("subscriptions.create.initialPaymentToggle")}</Text>
              <AppSwitch
                value={recordInitialPayment}
                onValueChange={onToggleInitialPayment}
                accessibilityLabel={t("subscriptions.create.initialPaymentToggle")}
              />
            </View>
            {recordInitialPayment ? (
              <View style={styles.spaced}>
                <Text style={[sf.label, isRTL && sf.labelRtl]}>{t("billing.amount")}</Text>
                <TextInput
                  value={initialPaymentAmount}
                  onChangeText={setInitialPaymentAmount}
                  keyboardType="decimal-pad"
                  inputMode="decimal"
                  placeholder="0"
                  style={[sf.control, sf.controlInput, isRTL && styles.rtlInput]}
                />
                {errors.has("initialPaymentAmount") ? (
                  <Text style={[sf.error, isRTL && styles.rtlText]}>{t("subscriptions.errInitialPaymentAmountInvalid")}</Text>
                ) : null}
                <Text style={[sf.label, isRTL && sf.labelRtl, styles.durationLabel]}>{t("billing.method")}</Text>
                <View style={[styles.methodRow, rowFlipFor(isRTL) && styles.toggleRowRtl]}>
                  {SESSION_PAYMENT_METHOD_KEYS.map((m) => {
                    const on = initialPaymentMethod === m;
                    return (
                      <Pressable
                        key={m}
                        onPress={() => setInitialPaymentMethod(m)}
                        style={({ pressed }) => [styles.methodChip, on && styles.methodChipOn, pressed && !on && { opacity: 0.9 }]}
                      >
                        <Text style={[styles.methodChipTxt, on && styles.methodChipTxtOn]}>{paymentMethodHistoryLabel(m, language)}</Text>
                      </Pressable>
                    );
                  })}
                </View>
                <Text style={[sf.label, isRTL && sf.labelRtl, styles.durationLabel]}>{t("families.payerNameLabel")}</Text>
                <TextInput
                  value={initialPaymentPayerName}
                  onChangeText={setInitialPaymentPayerName}
                  placeholder={t("families.payerNamePlaceholder")}
                  style={[sf.control, sf.controlInput, isRTL && styles.rtlInput]}
                />
                <Text style={[sf.sectionHint, isRTL && sf.sectionHintRtl, styles.priceHint]}>
                  {t("subscriptions.create.initialPaymentHint")}
                </Text>
              </View>
            ) : null}
          </View>

          {summaryLine ? (
            <View style={sf.card}>
              <Text style={[sf.cardTitle, isRTL && styles.rtlText]}>{t("subscriptions.create.summaryTitle")}</Text>
              <Text style={[styles.summaryLine, isRTL && styles.rtlText]}>{summaryLine}</Text>
              <Text style={[styles.summaryLine, isRTL && styles.rtlText]}>
                {noEndDate
                  ? t("subscriptions.create.summaryNoEnd")
                  : endDate
                    ? t("subscriptions.create.summaryEnd").replace("{end}", formatISODateFull(endDate, language))
                    : ""}
              </Text>
            </View>
          ) : null}

          <View style={styles.footer}>
            <PrimaryButton
              label={t("subscriptions.create.submit")}
              onPress={() => void submit()}
              loading={change.busy && !change.open}
              loadingLabel={t("common.loading")}
            />
            <Pressable
              onPress={() => confirmLeaveThen(() => router.back())}
              style={({ pressed }) => [styles.secondaryAction, pressed && { opacity: 0.85 }]}
              accessibilityRole="button"
              accessibilityLabel={t("common.cancel")}
            >
              <Text style={styles.secondaryActionTxt}>{t("common.cancel")}</Text>
            </Pressable>
          </View>
        </View>
      </ScrollView>
      <PayeePickerModal visible={payeePickerOpen} onClose={() => setPayeePickerOpen(false)} onSelect={setPayee} />
      <SubscriptionPreviewSheet
        visible={change.open}
        preview={change.preview}
        busy={change.busy}
        notice={change.notice}
        confirmLabel={t(renewFromId ? "subscriptions.reactivate.submit" : "subscriptions.create.submit")}
        onCancel={change.close}
        onConfirm={(a) => void change.confirm(a)}
      />
      {discardDialog}
    </>
  );
}

const styles = StyleSheet.create({
  spaced: { marginTop: theme.spacing.md },
  toggleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  toggleRowRtl: { flexDirection: "row-reverse" },
  summaryLine: { fontSize: 14, fontWeight: "600", color: theme.colors.text, lineHeight: 20 },
  durationLabel: { marginBottom: theme.spacing.xs },
  durationCustom: { marginTop: theme.spacing.xs, marginBottom: 0, fontWeight: "700" },
  durationHint: { marginTop: theme.spacing.xs, marginBottom: theme.spacing.sm },
  priceHint: { marginTop: theme.spacing.xs, marginBottom: 0 },
  defaultRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: theme.spacing.sm, marginTop: theme.spacing.xs },
  defaultRowText: { flex: 1, marginBottom: 0 },
  useDefault: { minHeight: 44, justifyContent: "center", paddingHorizontal: theme.spacing.sm },
  useDefaultTxt: { color: theme.colors.cta, fontWeight: "800" },
  footer: { gap: theme.spacing.sm, paddingTop: theme.spacing.xs },
  secondaryAction: { paddingVertical: theme.spacing.sm, alignItems: "center", minHeight: 44, justifyContent: "center" },
  secondaryActionTxt: { color: theme.colors.textMuted, fontWeight: "800" },
  rtlText: { textAlign: "right" },
  rtlInput: { textAlign: "right" },
  flexLabel: { flexShrink: 1, marginBottom: 0 },
  payeeNote: { marginTop: theme.spacing.sm, fontSize: 13, fontWeight: "700", color: theme.colors.text },
  duplicateBox: { marginTop: theme.spacing.sm, padding: 10, borderRadius: theme.radius.md, backgroundColor: theme.colors.warningBg, gap: 4 },
  duplicateText: { fontSize: 13, fontWeight: "700", color: theme.colors.text, lineHeight: 19 },
  duplicateHint: { fontSize: 12, fontWeight: "600", color: theme.colors.textMuted },
  methodRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 },
  methodChip: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: theme.radius.full,
    borderWidth: 1,
    borderColor: theme.colors.borderMuted,
    backgroundColor: theme.colors.surfaceElevated,
  },
  methodChipOn: { backgroundColor: theme.colors.cta, borderColor: theme.colors.cta },
  methodChipTxt: { fontSize: 13, fontWeight: "800", color: theme.colors.text },
  methodChipTxtOn: { color: theme.colors.ctaText },
});
