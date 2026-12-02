import { Platform } from "react-native";
import { Stack, useLocalSearchParams } from "expo-router";
import { CorrectLastChangeForm } from "../../../../../src/components/subscriptions/CorrectLastChangeForm";
import { useI18n } from "../../../../../src/context/I18nContext";

export default function ManagerSubscriptionCorrectRoute() {
  const { t } = useI18n();
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <>
      <Stack.Screen options={{ title: t("subscriptions.correct.title"), animation: Platform.OS === "web" ? "fade" : "slide_from_bottom" }} />
      <CorrectLastChangeForm subscriptionId={String(id)} />
    </>
  );
}
