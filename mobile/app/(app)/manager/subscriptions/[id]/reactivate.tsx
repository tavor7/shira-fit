import { Redirect, useLocalSearchParams } from "expo-router";

/** Renewal now uses the create form with the previous terms filled in (owner decision D7). */
export default function ManagerReactivateSubscriptionRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Redirect href={`/(app)/manager/subscriptions/create?renewFrom=${String(id)}`} />;
}
