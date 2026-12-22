import { Stack, useLocalSearchParams } from "expo-router";
import GiveawayPublicCountdownScreen from "../../../src/screens/GiveawayPublicCountdownScreen";

export default function GiveawayPublicCountdownRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <GiveawayPublicCountdownScreen giveawayId={String(id)} key={String(id)} />
    </>
  );
}
