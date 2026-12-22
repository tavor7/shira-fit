import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View, ScrollView, StyleSheet, RefreshControl } from "react-native";
import { router, useFocusEffect, Stack } from "expo-router";
import { hasSessionNotEnded, sessionStartsAt } from "../../../src/lib/sessionTime";
import { supabase } from "../../../src/lib/supabase";
import type { TrainingSessionWithTrainer } from "../../../src/types/database";
import { fetchAthleteOpenSessionsForCalendar } from "../../../src/lib/trainingSessionQueries";
import { fetchActiveSignupCountsBySession } from "../../../src/lib/sessionSignupCounts";
import { resolveTrainerAccentColor } from "../../../src/lib/trainerCalendarColor";
import { theme } from "../../../src/theme";
import { SessionsWeekCalendar, type SessionsWeekItem } from "../../../src/components/SessionsWeekCalendar";
import { formatISODateWeekdayDayMonth } from "../../../src/lib/dateFormat";
import { firstWordOfDisplayName } from "../../../src/lib/displayName";
import { DaySessionsSheet } from "../../../src/components/DaySessionsSheet";
import { useI18n } from "../../../src/context/I18nContext";
import { useToast } from "../../../src/context/ToastContext";
import { checkWaitlistSpotsAndNotify } from "../../../src/lib/waitlistSpotNotifier";
import { syncPushRegistrationIfStale } from "../../../src/lib/pushSyncSchedule";
import { touchWeeklyRegistrationOpenIfDue } from "../../../src/lib/touchWeeklyRegistrationOpen";
import { fetchAthleteHomeAlertItems, type HomePriorityAlertItem } from "../../../src/lib/homePriorityAlerts";
import { HomePriorityAlerts } from "../../../src/components/HomePriorityAlerts";
import { GiveawayHomeCard } from "../../../src/components/giveaway/GiveawayHomeCard";
import { useAuth } from "../../../src/context/AuthContext";
import { appendNetworkHint } from "../../../src/lib/networkErrors";
import { fetchStudioCalendarNotesForRange, type StudioCalendarNote } from "../../../src/lib/studioCalendarNotes";
import {
  weekBoundsSunday,
  studioTodayIso,
  ATHLETE_BROWSE_MAX_WEEK_OFFSET,
} from "../../../src/lib/studioWeek";
import { AppText } from "../../../src/components/AppText";
import { EmptyState, ErrorState } from "../../../src/components/EmptyState";
import { ListRowSkeleton } from "../../../src/components/ListRowSkeleton";
import { FadeSlideIn } from "../../../src/components/FadeSlideIn";
import { PressableScale } from "../../../src/components/PressableScale";
import { rowFlipFor } from "../../../src/lib/layoutDirection";
import { displayTimeRange } from "../../../src/lib/displayFormat";
import { useScreenContentStyle } from "../../../src/hooks/useScreenLayout";
import { usePerfScreen } from "../../../src/hooks/usePerfScreen";
import { getCurrentUserId } from "../../../src/lib/currentUser";
import { sessionIdsOnCalendar } from "../../../src/lib/athleteCalendarMerge";
import { createLoadSequencer, showInitialSkeleton } from "../../../src/lib/screenRefresh";
import { UserScopedScreen } from "../../../src/components/UserScopedScreen";
import { RefreshFailedNotice } from "../../../src/components/RefreshFailedNotice";

export default function AthleteSessionsScreen() {
  return (
    <UserScopedScreen>
      <AthleteSessionsScreenContent />
    </UserScopedScreen>
  );
}

function AthleteSessionsScreenContent() {
  const { profile, session } = useAuth();
  const screenContent = useScreenContentStyle("wide");
  const { language, t, isRTL } = useI18n();
  const { showToast } = useToast();
  const [rows, setRows] = useState<TrainingSessionWithTrainer[]>([]);
  const [signupBySession, setSignupBySession] = useState<Record<string, number>>({});
  const [myRegSessionIds, setMyRegSessionIds] = useState<string[]>([]);
  const [myWaitlistSessionIds, setMyWaitlistSessionIds] = useState<string[]>([]);
  const [waitlistJoiningId, setWaitlistJoiningId] = useState<string | null>(null);
  const waitlistBusyRef = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loading, setLoading] = useState(true);
  /** Performance Phase 1 / step 5: once the calendar has data, refreshes keep it on screen (no skeleton). */
  const [hasData, setHasData] = useState(false);
  const showSkeleton = showInitialSkeleton(loading, hasData);
  const [loadSeq] = useState(createLoadSequencer);
  usePerfScreen("athlete.home", !showSkeleton);
  /** The week's sessions failed to load: show an error with retry instead of an empty (or endlessly loading) calendar. */
  const [calendarError, setCalendarError] = useState(false);
  const [sheetDay, setSheetDay] = useState<string | null>(null);
  const [calendarWeekOffset, setCalendarWeekOffset] = useState(0);
  const defaultWeek = useMemo(() => weekBoundsSunday(studioTodayIso()), []);
  const [myUpcoming, setMyUpcoming] = useState<TrainingSessionWithTrainer[]>([]);
  /** Loading and failure are distinct from "no upcoming sessions" (which is only shown after a successful load). */
  const [upcomingStatus, setUpcomingStatus] = useState<"loading" | "ready" | "error">("loading");
  const [homeAlerts, setHomeAlerts] = useState<HomePriorityAlertItem[]>([]);
  const [priorityAlertsVisibleCount, setPriorityAlertsVisibleCount] = useState<number | null>(null);
  const [weekRange, setWeekRange] = useState<{ start: string; end: string }>({ start: "", end: "" });
  const [studioNotes, setStudioNotes] = useState<StudioCalendarNote[]>([]);
  const weekRangeRef = useRef(weekRange);
  weekRangeRef.current = weekRange;
  const homeAlertsSig = useMemo(() => homeAlerts.map((x) => x.id).sort().join("|"), [homeAlerts]);

  useEffect(() => {
    setPriorityAlertsVisibleCount(null);
  }, [homeAlertsSig]);

  const dismissStorageUserId = profile?.user_id ?? session?.user?.id ?? null;
  const showPriorityAlerts =
    homeAlerts.length > 0 && (priorityAlertsVisibleCount === null || priorityAlertsVisibleCount > 0);

  const load = useCallback(async (isRefresh: boolean) => {
    const ticket = loadSeq.next();
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    // Idempotent server-side backup for a late cron; doesn't need to block the fetch below.
    void touchWeeklyRegistrationOpenIfDue();
    try {
      // Performance Phase 1 / step 3: everything that depends only on the user runs in one wave (it used to be ~7
      // sequential round trips); only the capacity counts need the session list. The athlete's own registrations and
      // waitlist rows are fetched by user id and matched to the calendar here, instead of sending every calendar
      // session id in the URL (a list that grew every week).
      const uid = await getCurrentUserId();
      const w = weekRangeRef.current;
      const notesRange = w.start && w.end ? w : { start: defaultWeek.start, end: defaultWeek.end };
      const [calendarRes, alertItems, myRegsRes, myWaitRes, notes] = await Promise.all([
        fetchAthleteOpenSessionsForCalendar(uid),
        fetchAthleteHomeAlertItems(language),
        uid ? supabase.from("session_registrations").select("session_id").eq("user_id", uid).eq("status", "active") : null,
        uid ? supabase.from("waitlist_requests").select("session_id").eq("user_id", uid) : null,
        fetchStudioCalendarNotesForRange(notesRange.start, notesRange.end),
      ]);
      if (!loadSeq.isLatest(ticket)) return;
      setHomeAlerts(alertItems);
      const { data, error } = calendarRes;
      setCalendarError(!!error);
      // Nothing else on the calendar can be shown without its sessions; fail fast instead of retrying each dependent query.
      // A failed refresh keeps the sessions already on screen (step 5); the notice says they may be out of date.
      if (error) return;
      const list = !error && data ? (data as TrainingSessionWithTrainer[]) : [];
      // Sessions and their counts are applied together, so a refresh never shows new sessions with old counts.
      const counts = await fetchActiveSignupCountsBySession(list.map((s) => s.id));
      if (!loadSeq.isLatest(ticket)) return;
      setRows(list);
      setSignupBySession(counts);

      if (uid && list.length > 0) {
        setMyRegSessionIds(sessionIdsOnCalendar(myRegsRes?.data as { session_id: string }[] | null, list));
        setMyWaitlistSessionIds(sessionIdsOnCalendar(myWaitRes?.data as { session_id: string }[] | null, list));
      } else {
        setMyRegSessionIds([]);
        setMyWaitlistSessionIds([]);
      }

      setStudioNotes(notes);
      setHasData(true);
    } catch {
      if (loadSeq.isLatest(ticket)) setCalendarError(true);
    } finally {
      // Only the newest load ends the loading state (an older one finishing late must not hide a newer one's spinner).
      if (loadSeq.isLatest(ticket)) {
        setRefreshing(false);
        setLoading(false);
      }
    }
  }, [language, defaultWeek.start, defaultWeek.end, loadSeq]);

  useEffect(() => {
    if (!weekRange.start || !weekRange.end) return;
    let cancelled = false;
    void fetchStudioCalendarNotesForRange(weekRange.start, weekRange.end).then((n) => {
      if (!cancelled) setStudioNotes(n);
    });
    return () => {
      cancelled = true;
    };
  }, [weekRange.start, weekRange.end]);

  const joinWaitlistForSession = useCallback(
    async (sessionId: string) => {
      if (waitlistBusyRef.current) return;
      const sess = rows.find((x) => x.id === sessionId);
      if (
        sess &&
        !hasSessionNotEnded(sess.session_date, sess.start_time, sess.duration_minutes ?? 60)
      ) {
        showToast({
          message: t("athleteCalendar.waitlistHeading"),
          detail: t("athleteSession.sessionEndedNoRegister"),
          variant: "error",
        });
        return;
      }
      waitlistBusyRef.current = true;
      setWaitlistJoiningId(sessionId);
      try {
        const { data, error } = await supabase.rpc("request_waitlist", { p_session_id: sessionId });
        if (error) {
          showToast({
            message: t("common.error"),
            detail: appendNetworkHint(error, t("network.offlineHint")),
            variant: "error",
          });
        } else if (data?.ok) {
          showToast({ message: t("athleteCalendar.waitlistJoinedToast"), variant: "success" });
          setMyWaitlistSessionIds((prev) => (prev.includes(sessionId) ? prev : [...prev, sessionId]));
        } else {
          showToast({
            message: t("athleteCalendar.waitlistHeading"),
            detail:
              data?.error === "session_started"
                ? t("athleteSession.waitlistSessionStarted")
                : typeof data?.error === "string"
                  ? data.error
                  : "",
            variant: "error",
          });
        }
      } finally {
        waitlistBusyRef.current = false;
        setWaitlistJoiningId(null);
      }
    },
    [rows, showToast, t]
  );

  const loadMyUpcoming = useCallback(async () => {
    const uid = await getCurrentUserId();
    if (!uid) {
      setMyUpcoming([]);
      setUpcomingStatus("ready");
      return;
    }

    const { data, error } = await supabase
      .from("session_registrations")
      .select(
        `training_sessions!inner(
          id,
          session_date,
          start_time,
          coach_id,
          duration_minutes,
          max_participants,
          is_open_for_registration,
          is_hidden,
          trainer:profiles!coach_id(full_name, calendar_color)
        )`
      )
      .eq("user_id", uid)
      .eq("status", "active");

    if (error || !data) {
      setMyUpcoming([]);
      setUpcomingStatus("error");
      return;
    }

    const now = new Date();
    const sessions: TrainingSessionWithTrainer[] = [];
    for (const r of data as any[]) {
      const s = Array.isArray(r.training_sessions) ? r.training_sessions[0] : r.training_sessions;
      if (!s?.id) continue;
      const startsAt = sessionStartsAt(s.session_date, s.start_time);
      if (startsAt.getTime() <= now.getTime()) continue; // only yet-to-occur
      sessions.push(s as TrainingSessionWithTrainer);
    }

    sessions.sort(
      (a, b) => sessionStartsAt(a.session_date, a.start_time).getTime() - sessionStartsAt(b.session_date, b.start_time).getTime()
    );
    setMyUpcoming(sessions);
    setUpcomingStatus("ready");
  }, []);

  useFocusEffect(
    useCallback(() => {
      load(false);
      void loadMyUpcoming();
      // Safety-net push re-sync: at most every 10 minutes (login and preference changes sync immediately elsewhere).
      syncPushRegistrationIfStale();
      void checkWaitlistSpotsAndNotify();
    }, [load, loadMyUpcoming])
  );

  const regSet = useMemo(() => new Set(myRegSessionIds), [myRegSessionIds.join("|")]);
  const wlSet = useMemo(() => new Set(myWaitlistSessionIds), [myWaitlistSessionIds.join("|")]);

  const items = useMemo<SessionsWeekItem[]>(
    () =>
      rows.map((s) => {
        const c = signupBySession[s.id] ?? 0;
        const m = s.max_participants;
        const full = m > 0 && c >= m;
        const regOpen = !!s.is_open_for_registration;
        const sessionNotEnded = hasSessionNotEnded(s.session_date, s.start_time, s.duration_minutes ?? 60);
        const registered = regSet.has(s.id);
        const waitlisted = wlSet.has(s.id);
        const showJoinWl = full && regOpen && sessionNotEnded && !registered && !waitlisted;

        return {
          key: s.id,
          session_date: s.session_date,
          start_time: s.start_time,
          durationMinutes: s.duration_minutes ?? 60,
          timeLabel: displayTimeRange(s.start_time, s.duration_minutes ?? 60),
          trainerName: s.trainer?.full_name ?? undefined,
          coachId: s.coach_id,
          signedUpCount: c,
          maxParticipants: m,
          accentColor: resolveTrainerAccentColor(s.trainer?.calendar_color, s.coach_id),
          isKickbox: !!s.is_kickbox,
          isOpenForRegistration: regOpen,
          athleteRegistered: registered,
          athleteOnWaitlist: waitlisted,
          onJoinWaitlist: showJoinWl ? () => void joinWaitlistForSession(s.id) : undefined,
          waitlistJoining: waitlistJoiningId === s.id,
          onPress: () => router.push(`/(app)/athlete/session/${s.id}`),
        };
      }),
    [rows, signupBySession, regSet, wlSet, joinWaitlistForSession, waitlistJoiningId]
  );

  const sheetItems = useMemo(() => (sheetDay ? items.filter((i) => i.session_date === sheetDay) : []), [items, sheetDay]);

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: t("screen.athleteSessions") }} />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.scrollContent, screenContent]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              await load(true);
              await loadMyUpcoming();
            }}
            colors={[theme.colors.cta]}
          />
        }
      >
        <GiveawayHomeCard audience="everyone" style={styles.alertsTop} />
        {showPriorityAlerts ? (
          <View style={styles.alertsTop}>
            <HomePriorityAlerts
              items={homeAlerts}
              dismissStorageUserId={dismissStorageUserId}
              onVisibleCountChange={setPriorityAlertsVisibleCount}
            />
          </View>
        ) : null}
        {/* Both loads failed (offline): one error with one retry below, not two identical ones. */}
        {upcomingStatus === "error" && calendarError && !hasData ? null : (
        <View
          style={[
            styles.myUpcomingCard,
            { marginTop: showPriorityAlerts ? theme.spacing.sm : theme.spacing.md },
          ]}
        >
          <AppText variant="title" isRTL={isRTL} style={styles.myUpcomingTitle}>
            {t("athleteSessions.upcomingTitle")}
          </AppText>
          {upcomingStatus === "loading" && myUpcoming.length === 0 ? (
            <View style={styles.myUpcomingList}>
              <ListRowSkeleton />
            </View>
          ) : upcomingStatus === "error" ? (
            <ErrorState
              compact
              title={t("errors.loadFailedTitle")}
              body={t("errors.network")}
              actionLabel={t("auth.retryConnection")}
              onAction={() => void loadMyUpcoming()}
              isRTL={isRTL}
            />
          ) : myUpcoming.length === 0 ? (
            <EmptyState
              compact
              title={t("athleteSessions.noUpcoming")}
              isRTL={isRTL}
              style={styles.myUpcomingEmpty}
            />
          ) : (
            <View style={styles.myUpcomingList}>
              {myUpcoming.map((s, index) => {
                const trainer = s.trainer?.full_name ? firstWordOfDisplayName(s.trainer.full_name) : "";
                const time = displayTimeRange(s.start_time, s.duration_minutes ?? 60);
                const meta = trainer ? `${time} · ${trainer}` : time;
                const accent = resolveTrainerAccentColor(s.trainer?.calendar_color, s.coach_id);
                return (
                  <FadeSlideIn key={s.id} delay={Math.min(index, theme.motion.maxStaggerIndex) * 30}>
                    <PressableScale
                      onPress={() => router.push(`/(app)/athlete/session/${s.id}`)}
                      style={styles.upcomingRow}
                      accessibilityRole="button"
                      accessibilityLabel={`${formatISODateWeekdayDayMonth(s.session_date, language)} ${meta}`}
                    >
                      <View style={styles.upcomingRowInner}>
                        {accent ? <View style={[styles.upcomingAccent, { backgroundColor: accent }]} /> : null}
                        <View style={[styles.upcomingBody, rowFlipFor(isRTL) && styles.upcomingBodyRtl]}>
                          <AppText variant="body" isRTL={isRTL} style={styles.upcomingDay}>
                            {formatISODateWeekdayDayMonth(s.session_date, language)}
                          </AppText>
                          <AppText variant="caption" muted isRTL={isRTL} numberOfLines={1} style={styles.upcomingMeta}>
                            {meta}
                          </AppText>
                        </View>
                      </View>
                    </PressableScale>
                  </FadeSlideIn>
                );
              })}
            </View>
          )}
        </View>
        )}

        {calendarError && hasData ? <RefreshFailedNotice onRetry={() => void load(false)} /> : null}
        {calendarError && !hasData ? (
          <ErrorState
            title={t("errors.loadFailedTitle")}
            body={t("errors.network")}
            actionLabel={t("auth.retryConnection")}
            onAction={() => {
              void load(false);
              if (upcomingStatus === "error") void loadMyUpcoming();
            }}
            isRTL={isRTL}
          />
        ) : (
          <SessionsWeekCalendar
            items={items}
            isLoading={showSkeleton}
            emptyLabel={t("dashboard.noSessionsThisWeek")}
            onDayPress={(iso) => setSheetDay(iso)}
            weekOffset={calendarWeekOffset}
            onWeekOffsetChange={setCalendarWeekOffset}
            maxWeekOffset={ATHLETE_BROWSE_MAX_WEEK_OFFSET}
            onWeekChange={(startIso, endIso) => setWeekRange({ start: startIso, end: endIso })}
            calendarNotes={studioNotes}
          />
        )}
      </ScrollView>
      <DaySessionsSheet
        visible={sheetDay !== null}
        onClose={() => setSheetDay(null)}
        dateIso={sheetDay ?? ""}
        items={sheetItems}
        variant="athlete"
        calendarNotes={studioNotes}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.colors.backgroundAlt },
  scroll: { flex: 1 },
  // flex:1 on a ScrollView's contentContainerStyle clamps it to the viewport height and disables
  // scrolling past it — flexGrow:1 alone lets short content stretch without capping tall content.
  scrollContent: { flexGrow: 1, justifyContent: "flex-start", paddingHorizontal: theme.spacing.md },
  alertsTop: { marginTop: theme.spacing.md },
  myUpcomingCard: {
    padding: theme.spacing.md,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.colors.borderMuted,
    backgroundColor: theme.colors.surface,
    gap: theme.spacing.sm,
  },
  myUpcomingTitle: { fontWeight: "900" },
  myUpcomingEmpty: { paddingVertical: theme.spacing.sm },
  myUpcomingList: { gap: theme.spacing.xs },
  upcomingRow: {
    flexDirection: "row",
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.colors.borderMuted,
    backgroundColor: theme.colors.backgroundAlt,
    overflow: "hidden",
  },
  /** PressableScale wraps children in its own Animated.View, so the row layout is reapplied here. */
  upcomingRowInner: { flexDirection: "row" },
  upcomingAccent: { width: 3, alignSelf: "stretch" },
  upcomingBody: { flex: 1, paddingVertical: 10, paddingHorizontal: theme.spacing.sm, gap: 2 },
  upcomingBodyRtl: { alignItems: "flex-end" },
  upcomingDay: { letterSpacing: 0.1 },
  upcomingMeta: {},
});
