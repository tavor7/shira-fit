import { Stack } from "expo-router";
import GiveawayEditorScreen from "../../../../src/screens/GiveawayEditorScreen";
import { useI18n } from "../../../../src/context/I18nContext";

export default function ManagerGiveawayNewRoute() {
  const { t } = useI18n();
  return (
    <>
      <Stack.Screen options={{ title: t("screen.giveawayNew") }} />
      <GiveawayEditorScreen giveawayId={null} />
    </>
  );
}
