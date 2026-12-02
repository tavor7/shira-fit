import { Platform } from "react-native";
import { Stack, useLocalSearchParams } from "expo-router";
import { CreateSubscriptionForm } from "../../../../src/components/subscriptions/CreateSubscriptionForm";
import { useI18n } from "../../../../src/context/I18nContext";

export default function ManagerCreateSubscriptionRoute() {
  const { t } = useI18n();
  // ?renewFrom=<subscription id>: renewal (D7) is the create form with the previous terms filled in.
  const { renewFrom } = useLocalSearchParams<{ renewFrom?: string }>();
  const renewFromId = typeof renewFrom === "string" && renewFrom ? renewFrom : undefined;
  return (
    <>
      <Stack.Screen
        options={{
          title: t(renewFromId ? "subscriptions.reactivate.title" : "subscriptions.create.title"),
          animation: Platform.OS === "web" ? "fade" : "slide_from_bottom",
        }}
      />
      <CreateSubscriptionForm renewFromId={renewFromId} />
    </>
  );
}
