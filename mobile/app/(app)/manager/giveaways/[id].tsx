import { Stack, useLocalSearchParams } from "expo-router";
import GiveawayDetailScreen from "../../../../src/screens/GiveawayDetailScreen";
import { useI18n } from "../../../../src/context/I18nContext";

export default function ManagerGiveawayDetailRoute() {
  const { t } = useI18n();
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <>
      <Stack.Screen options={{ title: t("screen.giveawayDetail") }} />
      <GiveawayDetailScreen giveawayId={String(id)} key={String(id)} />
    </>
  );
}
