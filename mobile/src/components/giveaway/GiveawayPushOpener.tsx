/**
 * Native: a tap on a giveaway "it's time" push opens the path it carries (cold start included), for every role.
 * Managers get the giveaway itself; athletes and coaches the read-only countdown (see _giveaways_announce_due).
 * Web pushes are opened by public/sw.js with the same path check.
 */
import { useEffect } from "react";
import { Platform } from "react-native";
import { router } from "expo-router";
import * as Notifications from "expo-notifications";

const GIVEAWAY_PATH = /^\/(manager\/giveaways|giveaway)\/[0-9a-f-]{36}$/i;

function giveawayHref(data: unknown): string | null {
  const d = data as { kind?: string; url?: string } | null;
  if (d?.kind !== "giveaway_due" || typeof d.url !== "string" || !GIVEAWAY_PATH.test(d.url)) return null;
  return `/(app)${d.url}`;
}

export function GiveawayPushOpener() {
  useEffect(() => {
    if (Platform.OS === "web") return;
    try {
      const href = giveawayHref(Notifications.getLastNotificationResponse()?.notification.request.content.data);
      if (href) {
        // Handled once: the OS keeps the last response, which would otherwise reopen this giveaway on every launch.
        Notifications.clearLastNotificationResponse();
        router.push(href as never);
      }
    } catch {
      // No launch response available on this platform/build.
    }
    const sub = Notifications.addNotificationResponseReceivedListener((r) => {
      const href = giveawayHref(r.notification.request.content.data);
      if (!href) return;
      Notifications.clearLastNotificationResponse();
      router.push(href as never);
    });
    return () => sub.remove();
  }, []);
  return null;
}
