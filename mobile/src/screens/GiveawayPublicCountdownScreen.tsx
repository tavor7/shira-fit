/**
 * Read-only full-screen countdown for any signed-in role: opened from the home card or the giveaway push when a
 * manager shows the giveaway to everyone. Reads giveaway_home_countdowns(), so it never sees participants or results;
 * a giveaway that was drawn, cancelled or hidden shows a short "no longer on" note instead.
 */
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { router } from "expo-router";
import { theme } from "../theme";
import { useI18n } from "../context/I18nContext";
import { useAuth } from "../context/AuthContext";
import { LoadingState } from "../components/LoadingState";
import { EmptyState } from "../components/EmptyState";
import { PrimaryButton } from "../components/PrimaryButton";
import { GiveawayCountdownScreen } from "../components/giveaway/GiveawayCountdownScreen";
import { fetchServerOffsetMs, listHomeCountdowns, type HomeCountdown } from "../lib/giveaways/api";
import { getSessionsHomeHref } from "../lib/sessionsHomeNavigation";

export default function GiveawayPublicCountdownScreen({ giveawayId }: { giveawayId: string }) {
  const { t, isRTL } = useI18n();
  const { profile } = useAuth();
  const [item, setItem] = useState<HomeCountdown | null | undefined>(undefined);
  const [offset, setOffset] = useState(0);

  useEffect(() => {
    let alive = true;
    void Promise.all([listHomeCountdowns(), fetchServerOffsetMs()])
      .then(([list, o]) => {
        if (!alive) return;
        setOffset(o);
        setItem(list.find((g) => g.id === giveawayId) ?? null);
      })
      .catch(() => alive && setItem(null));
    return () => {
      alive = false;
    };
  }, [giveawayId]);

  const leave = () => {
    if (router.canGoBack()) router.back();
    else router.replace((getSessionsHomeHref(profile?.role, false) ?? "/") as never);
  };

  if (item === undefined) return <LoadingState label={t("common.loading")} />;
  if (!item) {
    return (
      <View style={styles.screen}>
        <EmptyState tone="notFound" title={t("giveaways.home.notFound")} isRTL={isRTL} />
        <PrimaryButton label={t("common.back")} onPress={leave} variant="ghost" />
      </View>
    );
  }
  return (
    <View style={styles.screen}>
      <GiveawayCountdownScreen
        visible
        language={item.language}
        title={item.title}
        prize={item.prize}
        content={item.content}
        participantCount={0}
        scheduledAtMs={Date.parse(item.scheduled_at)}
        serverOffsetMs={offset}
        onClose={leave}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.colors.backgroundAlt, padding: theme.spacing.md, gap: theme.spacing.md, justifyContent: "center" },
});
