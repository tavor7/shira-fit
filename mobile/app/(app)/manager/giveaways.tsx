import { Stack } from "expo-router";
import GiveawaysListScreen from "../../../src/screens/GiveawaysListScreen";
import { useI18n } from "../../../src/context/I18nContext";

export default function ManagerGiveawaysRoute() {
  const { t } = useI18n();
  return (
    <>
      <Stack.Screen options={{ title: t("screen.giveaways") }} />
      <GiveawaysListScreen />
    </>
  );
}
