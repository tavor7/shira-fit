/**
 * One giveaway: its countdown, the presentation (rehearse, start, or after the draw: show the result / replay), time
 * changes, cancel/restore and delete, and the saved result with its frozen entry list.
 *
 * The live presentation opens on top of this screen. If it is closed, the app is refreshed or it crashes mid-draw,
 * this screen reloads from the server and shows the saved winner with "Show result" and "Replay"; nothing here can
 * draw again or change the winner.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { theme } from "../theme";
import { STAGE } from "../components/giveaway/stageKit";
import { useI18n } from "../context/I18nContext";
import { useToast } from "../context/ToastContext";
import { useAppAlert } from "../context/AppAlertContext";
import { useScreenContentStyle } from "../hooks/useScreenLayout";
import { useRefetchOnResume } from "../hooks/useRefetchOnResume";
import { AppText } from "../components/AppText";
import { AppIcon, type AppIconName } from "../components/AppIcon";
import { PrimaryButton } from "../components/PrimaryButton";
import { DatePickerField } from "../components/DatePickerField";
import { TimePickerField } from "../components/TimePickerField";
import { LoadingState } from "../components/LoadingState";
import { EmptyState, ErrorState } from "../components/EmptyState";
import { GiveawayPresentation, type DrawOutcome } from "../components/giveaway/GiveawayPresentation";
import { GiveawayCountdownScreen } from "../components/giveaway/GiveawayCountdownScreen";
import { rowFlipFor } from "../lib/layoutDirection";
import { formatDateTimeForDisplay } from "../lib/dateFormat";
import { countdownParts, defaultScheduleWallTime, isoToStudioWallTime, studioWallTimeToIso, timingState } from "../lib/giveaways/schedule";
import { demoEntries, rehearsalPick } from "../lib/giveaways/demo";
import type { ShowMode } from "../lib/giveaways/show";
import {
  conductDraw,
  deleteGiveaway,
  fetchServerOffsetMs,
  getGiveaway,
  GiveawayError,
  rescheduleGiveaway,
  setGiveawayCancelled,
  type DrawResult,
  type GiveawayDetail,
} from "../lib/giveaways/api";

/** The giveaway reveal's champagne, reused for winner details in the manager screens. */
const GIVEAWAY_ACCENT = STAGE.champagne;

function fill(s: string, params: Record<string, string | number>) {
  return Object.entries(params).reduce((acc, [k, v]) => acc.split(`{${k}}`).join(String(v)), s);
}

function outcomeOf(d: DrawResult): DrawOutcome {
  return { entries: d.entries.map((e) => ({ name: e.name, tag: e.tag })), winnerIndex: d.winner_index, seed: Number(d.reel_seed) };
}

export default function GiveawayDetailScreen({ giveawayId }: { giveawayId: string }) {
  const { t, isRTL, language } = useI18n();
  const { showToast } = useToast();
  const { showConfirm } = useAppAlert();
  const content = useScreenContentStyle("standard");
  const [detail, setDetail] = useState<GiveawayDetail | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "missing" | "error">("loading");
  const [refreshing, setRefreshing] = useState(false);
  const [offset, setOffset] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [show, setShow] = useState<ShowMode | null>(null);
  const [countdownOpen, setCountdownOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [allEntries, setAllEntries] = useState(false);
  const [resched, setResched] = useState<{ date: string; time: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [d, o] = await Promise.all([getGiveaway(giveawayId), fetchServerOffsetMs()]);
      setOffset(o);
      if (!d) {
        setState("missing");
        return;
      }
      setDetail(d);
      setState("ready");
    } catch {
      setState((s) => (s === "ready" ? s : "error"));
    }
  }, [giveawayId]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );
  useRefetchOnResume(() => void load(), () => true, 5_000);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const g = detail?.giveaway;
  const serverNow = now + offset;
  const timing = g ? timingState(g, serverNow) : null;
  const scheduledMs = g?.scheduled_at ? Date.parse(g.scheduled_at) : null;
  const fmt = new Intl.NumberFormat(language === "he" ? "he-IL" : "en-US");
  const who = (id: string | null | undefined) => (id && detail?.people[id]) || t("giveaways.detail.someone");
  const when = (iso: string) => formatDateTimeForDisplay(iso, language);

  const resolveLive = useCallback(async () => {
    const { draw } = await conductDraw(giveawayId);
    return outcomeOf(draw);
  }, [giveawayId]);
  const resolveSaved = useCallback(async () => {
    if (detail?.draw) return outcomeOf(detail.draw);
    const d = await getGiveaway(giveawayId);
    if (!d?.draw) throw new GiveawayError("not_found");
    return outcomeOf(d.draw);
  }, [detail, giveawayId]);
  const resolveRehearsal = useCallback(async () => {
    const entries = demoEntries(g?.language ?? "he");
    const pick = rehearsalPick(entries.length);
    return { entries, winnerIndex: pick.winnerIndex, seed: pick.seed };
  }, [g?.language]);

  const startLive = async () => {
    // Re-read first: another manager may have drawn it a moment ago.
    const fresh = await getGiveaway(giveawayId).catch(() => null);
    if (fresh) setDetail(fresh);
    if (fresh?.draw || fresh?.giveaway.status === "completed") {
      showToast({ message: t("giveaways.detail.alreadyDrawn"), variant: "info" });
      return;
    }
    if (fresh?.giveaway.status === "cancelled") return;
    if (fresh && fresh.participants.length < 2) {
      showToast({ message: t("giveaways.error.not_enough_participants"), variant: "error" });
      return;
    }
    const sched = fresh?.giveaway.scheduled_at ? Date.parse(fresh.giveaway.scheduled_at) : null;
    if (sched && sched > Date.now() + offset) {
      showConfirm({
        title: t("giveaways.confirm.earlyTitle"),
        message: fill(t("giveaways.confirm.earlyBody"), { when: when(fresh!.giveaway.scheduled_at!) }),
        cancelLabel: t("giveaways.confirm.keep"),
        confirmLabel: t("giveaways.confirm.earlyOk"),
        onConfirm: () => setShow("live"),
      });
      return;
    }
    setShow("live");
  };

  const confirmReplay = () => {
    if (!detail?.draw) return;
    showConfirm({
      title: t("giveaways.confirm.replayTitle"),
      message: fill(t("giveaways.confirm.replayBody"), { when: when(detail.draw.drawn_at), name: detail.draw.winner_name }),
      cancelLabel: t("giveaways.confirm.keep"),
      confirmLabel: t("giveaways.confirm.replayOk"),
      onConfirm: () => setShow("replay"),
    });
  };

  const run = async (key: string, fn: () => Promise<void>, toast: string) => {
    setBusy(key);
    try {
      await fn();
      showToast({ message: t(toast), variant: "success" });
      await load();
    } catch (e) {
      showToast({ message: t(`giveaways.error.${e instanceof GiveawayError ? e.code : "network"}`), variant: "error" });
      await load();
    } finally {
      setBusy(null);
    }
  };

  const confirmCancel = () =>
    showConfirm({
      title: t("giveaways.confirm.cancelTitle"),
      message: t("giveaways.confirm.cancelBody"),
      cancelLabel: t("giveaways.confirm.keep"),
      confirmLabel: t("giveaways.confirm.cancelOk"),
      confirmVariant: "danger",
      onConfirm: () => void run("cancel", () => setGiveawayCancelled(giveawayId, true), "giveaways.toast.cancelled"),
    });

  const confirmDelete = () =>
    showConfirm({
      title: t("giveaways.confirm.deleteTitle"),
      message: detail?.draw ? fill(t("giveaways.confirm.deleteBodyDrawn"), { name: detail.draw.winner_name }) : t("giveaways.confirm.deleteBody"),
      cancelLabel: t("giveaways.confirm.keep"),
      confirmLabel: t("giveaways.confirm.deleteOk"),
      confirmVariant: "danger",
      onConfirm: () =>
        void (async () => {
          setBusy("delete");
          try {
            await deleteGiveaway(giveawayId);
            showToast({ message: t("giveaways.toast.deleted"), variant: "success" });
            router.replace("/(app)/manager/giveaways" as never);
          } catch (e) {
            showToast({ message: t(`giveaways.error.${e instanceof GiveawayError ? e.code : "network"}`), variant: "error" });
          } finally {
            setBusy(null);
          }
        })(),
    });

  const saveReschedule = (iso: string | null) =>
    void run(
      "resched",
      async () => {
        await rescheduleGiveaway(giveawayId, iso);
        setResched(null);
      },
      "giveaways.toast.rescheduled"
    );

  const entries = useMemo(() => {
    if (!detail) return [];
    if (detail.draw) return detail.draw.entries.map((e) => ({ id: e.id, name: e.name, tag: e.tag }));
    return detail.participants.map((p) => ({ id: p.id, name: p.display_name, tag: p.tag }));
  }, [detail]);

  if (state === "loading") return <LoadingState label={t("common.loading")} />;
  if (state === "missing") return <EmptyState tone="notFound" title={t("giveaways.detail.notFound")} isRTL={isRTL} />;
  if (state === "error" || !g || !detail) return <ErrorState title={t("giveaways.error.network")} actionLabel={t("giveaways.present.retry")} onAction={() => void load()} isRTL={isRTL} />;

  const row = rowFlipFor(isRTL) ? styles.rowRtl : null;
  const parts = countdownParts((scheduledMs ?? serverNow) - serverNow);
  const statusLabel =
    timing === "upcoming"
      ? fill(t("giveaways.status.upcoming"), { time: `${parts.days ? `${parts.days}d ` : ""}${String(parts.hours).padStart(2, "0")}:${String(parts.minutes).padStart(2, "0")}:${String(parts.seconds).padStart(2, "0")}` })
      : t(`giveaways.status.${timing}`);
  const shownEntries = allEntries ? entries : entries.slice(0, 12);

  const action = (key: string, icon: AppIconName, title: string, sub: string, onPress: () => void, primary?: boolean) => (
    <Pressable key={key} onPress={onPress} disabled={busy != null} style={({ pressed }) => [styles.action, primary && styles.actionPrimary, row, pressed && { opacity: 0.85 }]} accessibilityRole="button">
      <View style={[styles.actionIcon, primary && styles.actionIconPrimary]}>
        <AppIcon name={icon} size="md" color={primary ? theme.colors.ctaText : theme.colors.text} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText variant="title" color={primary ? theme.colors.ctaText : undefined} isRTL={isRTL}>{title}</AppText>
        <AppText variant="caption" color={primary ? "rgba(10,10,11,0.7)" : theme.colors.textMuted} isRTL={isRTL}>{sub}</AppText>
      </View>
    </Pressable>
  );

  return (
    <>
      <ScrollView
        style={styles.screen}
        contentContainerStyle={[styles.content, content]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} tintColor={theme.colors.text} />}
      >
        <View style={styles.hero}>
          <View style={[styles.statusPill, timing === "due" && styles.statusDue, timing === "completed" && styles.statusDone, timing === "cancelled" && styles.statusCancelled]}>
            <AppText variant="tab" color={timing === "due" ? theme.colors.ctaText : theme.colors.text} style={{ fontVariant: ["tabular-nums"] }}>{statusLabel}</AppText>
          </View>
          <AppText variant="display" isRTL={isRTL}>{g.title}</AppText>
          <AppText variant="title" muted isRTL={isRTL}>{g.prize}</AppText>
          <AppText variant="caption" soft isRTL={isRTL}>
            {g.scheduled_at ? fill(t("giveaways.detail.scheduledFor"), { when: when(g.scheduled_at) }) : t("giveaways.detail.whenNow")} · {fill(t("giveaways.list.entries"), { n: fmt.format(entries.length) })}
          </AppText>
        </View>

        {g.status === "completed" && detail.draw ? (
          <View style={styles.winnerCard}>
            <AppText variant="label" color={GIVEAWAY_ACCENT} isRTL={isRTL}>{t("giveaways.detail.winner")}</AppText>
            <AppText variant="display" isRTL={isRTL} style={{ fontSize: 28, lineHeight: 32 }}>{detail.draw.winner_name}</AppText>
            {detail.draw.winner_tag ? <AppText variant="secondary" muted isRTL={isRTL}>{detail.draw.winner_tag}</AppText> : null}
            <AppText variant="caption" soft isRTL={isRTL}>{fill(t("giveaways.detail.drawnAt"), { when: when(detail.draw.drawn_at), who: who(detail.draw.drawn_by) })}</AppText>
          </View>
        ) : null}

        <View style={styles.actions}>
          {g.status === "scheduled" ? (
            <>
              {action("start", "play", t("giveaways.detail.start"), t("giveaways.detail.startSub"), () => void startLive(), true)}
              {action("rehearse", "albums-outline", t("giveaways.detail.rehearse"), t("giveaways.detail.rehearseSub"), () => setShow("rehearsal"))}
              {g.scheduled_at && timing === "upcoming"
                ? action("countdown", "timer-outline", t("giveaways.detail.countdownScreen"), t("giveaways.detail.countdownScreenSub"), () => setCountdownOpen(true))
                : null}
            </>
          ) : null}
          {g.status === "completed" && detail.draw ? (
            <>
              <View style={styles.note}>
                <AppText variant="title" isRTL={isRTL}>{t("giveaways.detail.alreadyDrawn")}</AppText>
                <AppText variant="caption" muted isRTL={isRTL}>{t("giveaways.detail.alreadyDrawnSub")}</AppText>
              </View>
              {action("result", "trophy-outline", t("giveaways.detail.showResult"), t("giveaways.detail.showResultSub"), () => setShow("result"), true)}
              {action("replay", "refresh", t("giveaways.detail.replay"), t("giveaways.detail.replaySub"), confirmReplay)}
            </>
          ) : null}
        </View>

        <View style={styles.manage}>
          {g.status === "scheduled" ? (
            <>
              <PrimaryButton label={t("giveaways.detail.edit")} variant="ghost" onPress={() => router.push(`/(app)/manager/giveaways/${g.id}/edit` as never)} />
              <PrimaryButton
                label={t("giveaways.detail.reschedule")}
                variant="ghost"
                onPress={() => setResched(resched ? null : g.scheduled_at ? isoToStudioWallTime(g.scheduled_at) : defaultScheduleWallTime(Date.now()))}
              />
              {resched ? (
                <View style={styles.reschedBox}>
                  <View style={[styles.dateRow, isRTL && styles.rowRtl]}>
                    <View style={styles.dateCol}>
                      <DatePickerField label={t("giveaways.form.date")} value={resched.date} onChange={(v) => setResched({ ...resched, date: v })} />
                    </View>
                    <View style={styles.dateCol}>
                      <TimePickerField label={t("giveaways.form.time")} value={resched.time} onChange={(v) => setResched({ ...resched, time: v })} />
                    </View>
                  </View>
                  <View style={[styles.btnRow, row]}>
                    <PrimaryButton label={t("giveaways.form.saveChanges")} size="compact" loading={busy === "resched"} onPress={() => saveReschedule(studioWallTimeToIso(resched.date, resched.time))} />
                    <PrimaryButton label={t("giveaways.form.whenNow")} size="compact" variant="ghost" onPress={() => saveReschedule(null)} />
                  </View>
                </View>
              ) : null}
              <PrimaryButton label={t("giveaways.detail.cancel")} variant="ghost" onPress={confirmCancel} loading={busy === "cancel"} />
            </>
          ) : null}
          {g.status === "completed" ? (
            <PrimaryButton label={t("giveaways.detail.editContent")} variant="ghost" onPress={() => router.push(`/(app)/manager/giveaways/${g.id}/edit` as never)} />
          ) : null}
          {g.status === "cancelled" ? (
            <PrimaryButton label={t("giveaways.detail.restore")} variant="ghost" loading={busy === "restore"} onPress={() => void run("restore", () => setGiveawayCancelled(giveawayId, false), "giveaways.toast.restored")} />
          ) : null}
          <PrimaryButton label={t("giveaways.detail.delete")} variant="danger" onPress={confirmDelete} loading={busy === "delete"} />
        </View>

        <View style={styles.section}>
          <AppText variant="headline" isRTL={isRTL}>
            {detail.draw ? fill(t("giveaways.detail.frozenEntries"), { n: fmt.format(entries.length) }) : `${t("giveaways.detail.participants")} · ${fmt.format(entries.length)}`}
          </AppText>
          <View style={styles.list}>
            {shownEntries.map((e, i) => {
              const won = detail.draw?.winner_participant_id === e.id;
              return (
                <View key={e.id} style={[styles.entry, row, won && styles.entryWon]}>
                  <AppText variant="caption" soft style={styles.index}>{fmt.format(i + 1)}</AppText>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <AppText variant="body" isRTL={isRTL}>{e.name}</AppText>
                    {e.tag ? <AppText variant="caption" muted isRTL={isRTL}>{e.tag}</AppText> : null}
                  </View>
                  {won ? <AppIcon name="trophy" size="sm" color={GIVEAWAY_ACCENT} accessibilityLabel={t("giveaways.detail.winner")} /> : null}
                </View>
              );
            })}
          </View>
          {entries.length > 12 ? (
            <PrimaryButton
              label={allEntries ? t("giveaways.detail.showLess") : fill(t("giveaways.detail.showAll"), { n: fmt.format(entries.length) })}
              variant="ghost"
              size="compact"
              onPress={() => setAllEntries(!allEntries)}
            />
          ) : null}
        </View>

        <View style={styles.meta}>
          <AppText variant="caption" soft isRTL={isRTL}>{fill(t("giveaways.detail.createdBy"), { when: when(g.created_at), who: who(g.created_by) })}</AppText>
          {detail.draw ? (
            <>
              <AppText variant="caption" soft isRTL={isRTL}>{t("giveaways.detail.fingerprint")}</AppText>
              <AppText variant="caption" muted selectable style={styles.hash}>{detail.draw.entries_sha256}</AppText>
              <AppText variant="helper" soft isRTL={isRTL}>{t("giveaways.detail.fingerprintHelp")}</AppText>
            </>
          ) : null}
        </View>
      </ScrollView>

      <GiveawayPresentation
        visible={show != null}
        mode={show ?? "rehearsal"}
        language={g.language}
        title={g.title}
        prize={g.prize}
        content={g.content}
        entries={show === "rehearsal" ? demoEntries(g.language) : entries.map((e) => ({ name: e.name, tag: e.tag }))}
        resolveDraw={show === "live" ? resolveLive : show === "rehearsal" ? resolveRehearsal : resolveSaved}
        onClose={() => {
          setShow(null);
          void load();
        }}
      />
      <GiveawayCountdownScreen
        visible={countdownOpen}
        language={g.language}
        title={g.title}
        prize={g.prize}
        content={g.content}
        participantCount={entries.length}
        scheduledAtMs={scheduledMs}
        serverOffsetMs={offset}
        onClose={() => setCountdownOpen(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.colors.backgroundAlt },
  content: { padding: theme.spacing.md, paddingBottom: theme.spacing.xl * 2, gap: theme.spacing.lg },
  rowRtl: { flexDirection: "row-reverse" },
  hero: { gap: 6 },
  statusPill: { alignSelf: "flex-start", paddingHorizontal: 12, minHeight: 30, justifyContent: "center", borderRadius: theme.radius.full, backgroundColor: theme.colors.surfaceElevated, borderWidth: 1, borderColor: theme.colors.border, marginBottom: 4 },
  statusDue: { backgroundColor: theme.colors.cta, borderColor: theme.colors.cta },
  statusDone: { borderColor: "rgba(217,194,144,0.5)" },
  statusCancelled: { opacity: 0.7 },
  winnerCard: { gap: 4, padding: theme.spacing.md, borderRadius: theme.radius.lg, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: "rgba(217,194,144,0.35)" },
  actions: { gap: theme.spacing.sm },
  action: { flexDirection: "row", alignItems: "center", gap: theme.spacing.sm, padding: theme.spacing.md, borderRadius: theme.radius.lg, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.borderMuted, minHeight: 72 },
  actionPrimary: { backgroundColor: theme.colors.cta, borderColor: theme.colors.cta },
  actionIcon: { width: 40, height: 40, borderRadius: theme.radius.sm, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.surfaceElevated },
  actionIconPrimary: { backgroundColor: "rgba(10,10,11,0.08)" },
  note: { gap: 2, padding: theme.spacing.sm, borderRadius: theme.radius.md, backgroundColor: theme.colors.infoBg, borderWidth: 1, borderColor: theme.colors.infoBorder },
  manage: { gap: theme.spacing.xs },
  reschedBox: { gap: theme.spacing.sm, padding: theme.spacing.sm, borderRadius: theme.radius.md, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.borderMuted },
  dateRow: { flexDirection: "row", gap: theme.spacing.sm, flexWrap: "wrap" },
  dateCol: { flex: 1, minWidth: 150 },
  btnRow: { flexDirection: "row", gap: theme.spacing.xs, flexWrap: "wrap" },
  section: { gap: theme.spacing.sm },
  list: { borderRadius: theme.radius.md, overflow: "hidden", borderWidth: 1, borderColor: theme.colors.borderMuted },
  entry: { flexDirection: "row", alignItems: "center", gap: theme.spacing.sm, paddingHorizontal: theme.spacing.sm, paddingVertical: 10, backgroundColor: theme.colors.surface, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.borderMuted },
  entryWon: { backgroundColor: "rgba(217,194,144,0.10)" },
  index: { width: 32, textAlign: "center", fontVariant: ["tabular-nums"] },
  meta: { gap: 4 },
  hash: { fontFamily: "monospace" },
});
