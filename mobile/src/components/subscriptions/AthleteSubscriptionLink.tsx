import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { router } from "expo-router";
import { theme } from "../../theme";
import { useI18n } from "../../context/I18nContext";
import { supabase } from "../../lib/supabase";

/** "Subscription details ›" on an athlete's report, when the athlete has a (not deleted) subscription. Manager only. */
export function AthleteSubscriptionLink({ payeeId, payeeIsManual }: { payeeId: string; payeeIsManual: boolean }) {
  const { t, isRTL, rowFlip } = useI18n();
  const [subscriptionId, setSubscriptionId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void supabase
      .from("subscriptions")
      .select("id")
      .eq("payee_id", payeeId)
      .eq("payee_is_manual", payeeIsManual)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .then(({ data }) => {
        if (!cancelled) setSubscriptionId((data?.[0] as { id: string } | undefined)?.id ?? null);
      });
    return () => {
      cancelled = true;
    };
  }, [payeeId, payeeIsManual]);

  if (!subscriptionId) return null;
  // A full-width row in the report's card gutter, so it reads as tappable and lines up with the cards below it.
  return (
    <Pressable
      onPress={() => router.push(`/(app)/manager/subscriptions/${subscriptionId}`)}
      style={({ pressed }) => [styles.row, rowFlip && styles.rowRtl, pressed && styles.pressed]}
      accessibilityRole="link"
    >
      <Text style={[styles.text, isRTL && styles.rtl]} numberOfLines={1}>
        {t("subscriptions.report.subscriptionLink")}
      </Text>
      <Text style={styles.chevron}>{isRTL ? "‹" : "›"}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    marginHorizontal: theme.spacing.md,
    marginBottom: theme.spacing.sm,
    minHeight: 48,
    paddingHorizontal: theme.spacing.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing.sm,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.colors.borderMuted,
    backgroundColor: theme.colors.surface,
  },
  rowRtl: { flexDirection: "row-reverse" },
  pressed: { backgroundColor: theme.colors.surfaceElevated },
  text: { flexShrink: 1, fontSize: 15, fontWeight: "700", color: theme.colors.text },
  chevron: { fontSize: 20, fontWeight: "600", color: theme.colors.textMuted },
  rtl: { textAlign: "right", writingDirection: "rtl" },
});
