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
import { DatePickerField } from "../DatePickerField";
import { PrimaryButton } from "../PrimaryButton";
import { SubscriptionPreviewSheet } from "./SubscriptionPreviewSheet";
import { studioTodayIso } from "../../lib/studioWeek";
import { useScreenContentStyle } from "../../hooks/useScreenLayout";

/** "End subscription": choose from when, then the server's preview (final charge, balance, upcoming bookings) and confirm. */
export function StopSubscriptionForm({ subscriptionId }: { subscriptionId: string }) {
  const { t, isRTL } = useI18n();
  const screenContent = useScreenContentStyle("narrow");
  const { showToast } = useToast();
  const { promptDiscardChanges, discardDialog } = useDiscardChangesPrompt(isRTL);
  const navigation = useNavigation();

  const today = studioTodayIso();
  const [stopDate, setStopDate] = useState(today);
  const allowLeaveRef = useRef(false);
  const dirtyRef = useRef(false);
  dirtyRef.current = stopDate !== today;

  const change = useSubscriptionChange(subscriptionId, () => {
    showToast({ message: t("subscriptions.stop.success"), variant: "success" });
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
            <Text style={[sf.sectionHint, isRTL && sf.sectionHintRtl, styles.explanation]}>{t("subscriptions.stop.explanation")}</Text>
            <DatePickerField appearance="embedded" label={t("subscriptions.stop.effectiveDateLabel")} value={stopDate} onChange={setStopDate} />
          </View>
          <View style={styles.footer}>
            <PrimaryButton
              label={t("subscriptions.preview.checkAndContinue")}
              onPress={() => void change.start({ kind: "end", stop_date: stopDate })}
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
        confirmLabel={t("subscriptions.stop.submit")}
        destructive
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
