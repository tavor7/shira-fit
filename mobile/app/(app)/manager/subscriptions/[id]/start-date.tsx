import { Platform } from "react-native";
import { Stack, useLocalSearchParams } from "expo-router";
import { StartDateCorrectionForm } from "../../../../../src/components/subscriptions/StartDateCorrectionForm";
import { useI18n } from "../../../../../src/context/I18nContext";

export default function ManagerSubscriptionStartDateRoute() {
  const { t } = useI18n();
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <>
      <Stack.Screen
        options={{ title: t("subscriptions.startDate.title"), animation: Platform.OS === "web" ? "fade" : "slide_from_bottom" }}
      />
      <StartDateCorrectionForm subscriptionId={String(id)} />
    </>
  );
}
