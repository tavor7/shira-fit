import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { theme } from "../../theme";
import { useI18n } from "../../context/I18nContext";
import { useToast } from "../../context/ToastContext";
import { supabase } from "../../lib/supabase";
import { sessionFormStyles as sf } from "../sessionFormStyles";
import { DatePickerField } from "../DatePickerField";
import { PrimaryButton } from "../PrimaryButton";
import {
  rpcCorrectSubscriptionStartDateWithFutureRegistrations,
  rpcGetSubscriptionDetail,
  type StartDateCorrectionOutcome,
} from "../../lib/subscriptions";
import { subscriptionErrorMessage } from "../../lib/subscriptionErrors";
import { formatISODateFull } from "../../lib/dateFormat";
import { useScreenContentStyle } from "../../hooks/useScreenLayout";

/**
 * Corrects the start date of a subscription that has no charges, payments or completed sessions yet (in practice: one
 * that hasn't started). Always shows what changes first: the server's dry run (confirmed=false) lists every upcoming
 * session whose coverage would change, and confirming re-runs it with confirmed=true, which re-validates eligibility.
 */
export function StartDateCorrectionForm({ subscriptionId }: { subscriptionId: string }) {
  const { t, isRTL, language } = useI18n();
  const screenContent = useScreenContentStyle("narrow");
  const { showToast } = useToast();

  const [loading, setLoading] = useState(true);
  const [current, setCurrent] = useState("");
  const [draft, setDraft] = useState("");
  const [preview, setPreview] = useState<StartDateCorrectionOutcome | null>(null);
  const [ineligible, setIneligible] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await rpcGetSubscriptionDetail(supabase, subscriptionId);
        if (cancelled || !res.ok) return;
        const first = [...res.versions].sort((a, b) => a.version_no - b.version_no)[0];
        setCurrent(first?.plan_start_date ?? "");
        setDraft(first?.plan_start_date ?? "");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [subscriptionId]);

  async function run(confirmed: boolean) {
    if (busy || !draft || draft === current) return;
    setBusy(true);
    try {
      const res = await rpcCorrectSubscriptionStartDateWithFutureRegistrations(supabase, subscriptionId, draft, confirmed);
      if (!res.ok) {
        setPreview(null);
        if (res.error === "has_history") setIneligible(true);
        else showToast({ message: subscriptionErrorMessage(res.error, t), variant: "error" });
        return;
      }
      if (!confirmed) {
        setPreview(res);
        return;
      }
      showToast({ message: t("subscriptions.edit.startDateSuccess"), variant: "success" });
      router.back();
    } catch (e) {
      showToast({ message: subscriptionErrorMessage(e instanceof Error ? e.message : null, t), variant: "error" });
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={theme.colors.cta} />
      </View>
    );
  }

  return (
    <ScrollView contentContainerStyle={[sf.content, screenContent]} style={sf.screen} keyboardShouldPersistTaps="handled">
      <View style={sf.sections}>
        <View style={sf.card}>
          <Text style={[sf.sectionHint, isRTL && sf.sectionHintRtl]}>{t("subscriptions.edit.startDateHint")}</Text>
          <DatePickerField
            appearance="embedded"
            label={t("subscriptions.edit.startDateLabel")}
            value={draft}
            onChange={(v) => {
              setDraft(v);
              setPreview(null);
              setIneligible(false);
            }}
          />
          {ineligible ? (
            <Text style={[styles.muted, isRTL && styles.rtl]}>{t("subscriptions.edit.startDateHasHistory")}</Text>
          ) : null}
          {preview ? (
            <View style={styles.previewBox}>
              <Text style={[styles.previewSummary, isRTL && styles.rtl]}>
                {preview.count === 0
                  ? t("subscriptions.edit.startDateNoSessionsChange")
                  : t("subscriptions.edit.startDatePreviewSummary").replace("{n}", String(preview.count))}
              </Text>
              {preview.items.slice(0, 8).map((it) => (
                <Text key={`${it.registration_id ?? it.manual_participant_id}-${it.session_date}`} style={[styles.muted, isRTL && styles.rtl]}>
                  {formatISODateFull(it.session_date, language)} ·{" "}
                  {it.new_covered ? t("subscriptions.edit.startDatePreviewNowCovered") : t("subscriptions.edit.startDatePreviewNoLongerCovered")}
                </Text>
              ))}
              {preview.count > 8 ? (
                <Text style={[styles.muted, isRTL && styles.rtl]}>
                  {t("subscriptions.edit.startDatePreviewMore").replace("{n}", String(preview.count - 8))}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>
        <View style={styles.footer}>
          {preview ? (
            <PrimaryButton label={t("subscriptions.edit.startDateConfirmApply")} onPress={() => void run(true)} loading={busy} loadingLabel={t("common.loading")} />
          ) : (
            <PrimaryButton
              label={t("subscriptions.edit.startDatePreviewButton")}
              onPress={() => void run(false)}
              loading={busy}
              loadingLabel={t("common.loading")}
              disabled={!draft || draft === current || ineligible}
            />
          )}
          <Pressable onPress={() => router.back()} style={styles.secondaryAction} accessibilityRole="button">
            <Text style={styles.secondaryActionTxt}>{t("common.cancel")}</Text>
          </Pressable>
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.backgroundAlt },
  muted: { color: theme.colors.textMuted, fontSize: 13, lineHeight: 18, marginTop: theme.spacing.sm },
  previewBox: { marginTop: theme.spacing.sm, gap: 2 },
  previewSummary: { fontWeight: "800", color: theme.colors.text, fontSize: 14 },
  footer: { gap: theme.spacing.sm, paddingTop: theme.spacing.xs },
  secondaryAction: { paddingVertical: theme.spacing.sm, alignItems: "center", minHeight: 44, justifyContent: "center" },
  secondaryActionTxt: { color: theme.colors.textMuted, fontWeight: "800" },
  rtl: { textAlign: "right", writingDirection: "rtl" },
});
