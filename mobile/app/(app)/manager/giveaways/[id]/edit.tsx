import { Stack, useLocalSearchParams } from "expo-router";
import GiveawayEditorScreen from "../../../../../src/screens/GiveawayEditorScreen";
import { useI18n } from "../../../../../src/context/I18nContext";

export default function ManagerGiveawayEditRoute() {
  const { t } = useI18n();
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <>
      <Stack.Screen options={{ title: t("screen.giveawayEdit") }} />
      <GiveawayEditorScreen giveawayId={String(id)} key={String(id)} />
    </>
  );
}
