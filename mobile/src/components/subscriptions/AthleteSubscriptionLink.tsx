import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { router } from "expo-router";
import { theme } from "../../theme";
import { useI18n } from "../../context/I18nContext";
import { supabase } from "../../lib/supabase";

/** "Subscription details ›" on an athlete's report, when the athlete has a (not deleted) subscription. Manager only. */
export function AthleteSubscriptionLink({ payeeId, payeeIsManual }: { payeeId: string; payeeIsManual: boolean }) {
  const { t, isRTL } = useI18n();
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
  return (
    <Pressable
      onPress={() => router.push(`/(app)/manager/subscriptions/${subscriptionId}`)}
      style={({ pressed }) => [styles.link, pressed && { opacity: 0.8 }]}
      accessibilityRole="link"
    >
      <Text style={[styles.text, isRTL && styles.rtl]}>
        {t("subscriptions.report.subscriptionLink")} {isRTL ? "‹" : "›"}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  link: { minHeight: 40, justifyContent: "center", alignSelf: "stretch" },
  text: { fontSize: 13, fontWeight: "700", color: theme.colors.textMuted, textDecorationLine: "underline" },
  rtl: { textAlign: "right", writingDirection: "rtl" },
});
