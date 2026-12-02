import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { useNavigation } from "expo-router/react-navigation";
import { theme } from "../../theme";
import { useI18n } from "../../context/I18nContext";
import { useToast } from "../../context/ToastContext";
import { useDiscardChangesPrompt } from "../../hooks/useDiscardChangesPrompt";
import { useSubscriptionChange } from "../../hooks/useSubscriptionChange";
import { sessionFormStyles as sf } from "../sessionFormStyles";
import { DateRangeFormPanel } from "../DateRangeFormPanel";
import { PrimaryButton } from "../PrimaryButton";
import { SubscriptionPreviewSheet } from "./SubscriptionPreviewSheet";
import { addStudioDaysIso, studioTodayIso } from "../../lib/studioWeek";
import { useScreenContentStyle } from "../../hooks/useScreenLayout";

/** Freeze for a vacation: dates, then the server's preview (moved charge date, affected bookings, balance) and confirm. */
export function FreezeSubscriptionForm({ subscriptionId }: { subscriptionId: string }) {
  const { t, isRTL } = useI18n();
  const screenContent = useScreenContentStyle("narrow");
  const { showToast } = useToast();
  const { promptDiscardChanges, discardDialog } = useDiscardChangesPrompt(isRTL);
  const navigation = useNavigation();

  const today = studioTodayIso();
  // A week by default (inclusive dates), a typical vacation; a one-day freeze is rarely what is meant.
  const defaultUntil = addStudioDaysIso(today, 6);
  const [freezeFrom, setFreezeFrom] = useState(today);
  const [freezeUntil, setFreezeUntil] = useState(defaultUntil);
  const allowLeaveRef = useRef(false);
  const dirtyRef = useRef(false);
  dirtyRef.current = freezeFrom !== today || freezeUntil !== defaultUntil;

  const change = useSubscriptionChange(subscriptionId, () => {
    showToast({ message: t("subscriptions.freeze.success"), variant: "success" });
    allowLeaveRef.current = true;
    router.back();
  });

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

  return (
    <>
      <ScrollView contentContainerStyle={[sf.content, screenContent]} style={sf.screen} keyboardShouldPersistTaps="handled">
        <View style={sf.sections}>
          <View style={sf.card}>
            <Text style={[sf.sectionHint, isRTL && sf.sectionHintRtl, styles.explanation]}>{t("subscriptions.freeze.explanation")}</Text>
            <DateRangeFormPanel
              fromLabel={t("subscriptions.freeze.fromLabel")}
              toLabel={t("subscriptions.freeze.untilLabel")}
              start={freezeFrom}
              end={freezeUntil}
              onStartChange={setFreezeFrom}
              onEndChange={setFreezeUntil}
              minimumEnd={freezeFrom ? new Date(`${freezeFrom}T12:00:00`) : undefined}
            />
          </View>
          <View style={styles.footer}>
            <PrimaryButton
              label={t("subscriptions.preview.checkAndContinue")}
              onPress={() => void change.start({ kind: "freeze", freeze_from: freezeFrom, freeze_until: freezeUntil })}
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
        confirmLabel={t("subscriptions.freeze.submit")}
        onCancel={change.close}
        onConfirm={(a) => void change.confirm(a)}
      />
      {discardDialog}
    </>
  );
}

const styles = StyleSheet.create({
  explanation: { marginTop: 0 },
  footer: { gap: theme.spacing.sm, paddingTop: theme.spacing.xs },
  secondaryAction: { paddingVertical: theme.spacing.sm, alignItems: "center", minHeight: 44, justifyContent: "center" },
  secondaryActionTxt: { color: theme.colors.textMuted, fontWeight: "800" },
});
