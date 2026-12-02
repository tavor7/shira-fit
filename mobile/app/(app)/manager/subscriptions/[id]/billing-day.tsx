import { Platform } from "react-native";
import { Stack, useLocalSearchParams } from "expo-router";
import { BillingDayChangeForm } from "../../../../../src/components/subscriptions/BillingDayChangeForm";
import { useI18n } from "../../../../../src/context/I18nContext";

export default function ManagerSubscriptionBillingDayRoute() {
  const { t } = useI18n();
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <>
      <Stack.Screen options={{ title: t("subscriptions.billingDay.title"), animation: Platform.OS === "web" ? "fade" : "slide_from_bottom" }} />
      <BillingDayChangeForm subscriptionId={String(id)} />
    </>
  );
}
