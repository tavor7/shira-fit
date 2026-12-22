/**
 * Manager-wide "it's time" announcement (push taps are opened by GiveawayPushOpener, for every role).
 *
 * The due state comes from data, not from the push: scheduled times are loaded on launch, on resume and every few
 * minutes, and a timer flips the banner on exactly at the scheduled moment (server clock). So a manager who has the
 * app open, reopens it later, or never received the push still sees the announcement. Reaching zero never draws.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Animated, Easing, Pressable, StyleSheet, View } from "react-native";
import { router, usePathname } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { theme } from "../../theme";
import { useI18n } from "../../context/I18nContext";
import { useReduceMotion } from "../../hooks/useReduceMotion";
import { useRefetchOnResume } from "../../hooks/useRefetchOnResume";
import { AppText } from "../AppText";
import { AppIcon } from "../AppIcon";
import { msUntilNextDue } from "../../lib/giveaways/schedule";
import { fetchServerOffsetMs, listScheduledGiveaways } from "../../lib/giveaways/api";

const REFRESH_MS = 5 * 60 * 1000;
/** A giveaway stays announced for this long after its time (it remains due on its own screen afterwards). */
const ANNOUNCE_WINDOW_MS = 6 * 60 * 60 * 1000;

type Scheduled = { id: string; title: string; status: string; scheduled_at: string | null };

export function GiveawayDueAnnouncer() {
  const { t, isRTL } = useI18n();
  const reduced = useReduceMotion();
  const insets = useSafeAreaInsets();
  const pathname = usePathname() ?? "";
  const [items, setItems] = useState<Scheduled[]>([]);
  const [offset, setOffset] = useState(0);
  const [tick, setTick] = useState(0);
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const slide = useRef(new Animated.Value(0)).current;

  const load = useCallback(async () => {
    try {
      const [list, o] = await Promise.all([listScheduledGiveaways(), fetchServerOffsetMs()]);
      setItems(list);
      setOffset(o);
    } catch {
      // Offline: keep what we had; the next resume or refresh tries again.
    }
  }, []);
  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(id);
  }, [load]);
  useRefetchOnResume(() => void load(), () => true, 15_000);

  // Flip to "due" at the exact moment, not at the next refresh.
  useEffect(() => {
    const ms = msUntilNextDue(items, Date.now() + offset);
    if (ms == null || ms > 2 ** 31 - 1) return;
    const id = setTimeout(() => setTick((n) => n + 1), ms + 250);
    return () => clearTimeout(id);
  }, [items, offset, tick]);

  const serverNow = Date.now() + offset;
  const due = items.find(
    (g) =>
      g.status === "scheduled" &&
      g.scheduled_at &&
      Date.parse(g.scheduled_at) <= serverNow &&
      serverNow - Date.parse(g.scheduled_at) < ANNOUNCE_WINDOW_MS &&
      !dismissed.has(g.id)
  );
  const onGiveawayScreen = /\/manager\/giveaways/.test(pathname);
  const visible = !!due && !onGiveawayScreen;

  useEffect(() => {
    Animated.timing(slide, { toValue: visible ? 1 : 0, duration: reduced ? 0 : 420, easing: Easing.out(Easing.exp), useNativeDriver: true }).start();
  }, [visible, slide, reduced]);

  if (!due) return null;
  return (
    <Animated.View
      pointerEvents={visible ? "box-none" : "none"}
      style={[
        styles.wrap,
        { top: insets.top + 8, opacity: slide, transform: [{ translateY: slide.interpolate({ inputRange: [0, 1], outputRange: [-24, 0] }) }] },
      ]}
    >
      <View style={[styles.banner, isRTL && styles.rowRtl]} accessibilityRole="alert" accessibilityLiveRegion="assertive">
        <View style={styles.icon}>
          <AppIcon name="gift" size="md" color={theme.colors.ctaText} />
        </View>
        <AppText variant="title" color={theme.colors.ctaText} isRTL={isRTL} style={{ flex: 1 }} numberOfLines={2}>
          {t("giveaways.due.banner").split("{title}").join(due.title)}
        </AppText>
        <Pressable
          onPress={() => router.push(`/(app)/manager/giveaways/${due.id}` as never)}
          style={styles.open}
          accessibilityRole="button"
        >
          <AppText variant="buttonCompact" color={theme.colors.cta}>{t("giveaways.due.open")}</AppText>
        </Pressable>
        <Pressable onPress={() => setDismissed(new Set([...dismissed, due.id]))} hitSlop={10} style={styles.close} accessibilityRole="button" accessibilityLabel={t("giveaways.due.dismiss")}>
          <AppIcon name="close" size="sm" color={theme.colors.ctaText} />
        </Pressable>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", left: 12, right: 12, zIndex: 1000, alignItems: "center" },
  banner: {
    width: "100%",
    maxWidth: 560,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing.sm,
    padding: theme.spacing.sm,
    borderRadius: theme.radius.lg,
    backgroundColor: theme.colors.cta,
    shadowColor: "#000",
    shadowOpacity: 0.4,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 10,
  },
  rowRtl: { flexDirection: "row-reverse" },
  icon: { width: 36, height: 36, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(10,10,11,0.08)" },
  open: { minHeight: 40, paddingHorizontal: 16, borderRadius: theme.radius.md, backgroundColor: theme.colors.ctaText, justifyContent: "center" },
  close: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
});
