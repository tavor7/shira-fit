/**
 * Giveaway haptics (owner decision D5: haptics only, no sound). Every call is fire-and-forget: on web, on devices
 * without a haptic engine, or when the OS refuses, nothing happens and nothing throws.
 */
import * as Haptics from "expo-haptics";
import { Platform } from "react-native";

const supported = Platform.OS === "ios" || Platform.OS === "android";

function safe(run: () => Promise<void>) {
  if (!supported) return;
  try {
    void run().catch(() => undefined);
  } catch {
    // Unsupported hardware: silent by design.
  }
}

export const giveawayHaptics = {
  holdComplete: () => safe(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)),
  beat: () => safe(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)),
  tick: () => safe(() => Haptics.selectionAsync()),
  reveal: () => safe(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)),
};
