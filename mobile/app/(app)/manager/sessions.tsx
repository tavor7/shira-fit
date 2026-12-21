import { ListRowSkeleton } from "../../../src/components/ListRowSkeleton";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View, ScrollView, StyleSheet, RefreshControl } from "react-native";
import { router, useFocusEffect, Stack } from "expo-router";
import type { TrainingSessionWithTrainer } from "../../../src/types/database";

import { fetchStaffTrainingSessionsForCalendar } from "../../../src/lib/trainingSessionQueries";
import { fetchActiveSignupCountsBySession, fetchVisibleSignupCountsBySession } from "../../../src/lib/sessionSignupCounts";
import { fetchWaitlistCountsBySession } from "../../../src/lib/waitlistCounts";
import { resolveTrainerAccentColor } from "../../../src/lib/trainerCalendarColor";
import { theme } from "../../../src/theme";
import { SessionsWeekCalendar, type SessionsWeekItem } from "../../../src/components/SessionsWeekCalendar";
import { DaySessionsSheet } from "../../../src/components/DaySessionsSheet";
import { StaffHomeOverview } from "../../../src/components/StaffHomeOverview";
import { StaffAthleteScheduleLookup } from "../../../src/components/StaffAthleteScheduleLookup";
import { PrimaryButton } from "../../../src/components/PrimaryButton";
import { useAuth } from "../../../src/context/AuthContext";
import { useI18n } from "../../../src/context/I18nContext";
import { useAppAlert } from "../../../src/context/AppAlertContext";
import { supabase } from "../../../src/lib/supabase";
import { mergeStaffHomeAlerts, type HomePriorityAlertItem } from "../../../src/lib/homePriorityAlerts";
import { HomePriorityAlerts } from "../../../src/components/HomePriorityAlerts";
import { touchWeeklyRegistrationOpenIfDue } from "../../../src/lib/touchWeeklyRegistrationOpen";
import { isSessionInActiveSeries, maintainSessionSeriesHorizon } from "../../../src/lib/sessionSeries";
import { fetchStudioCalendarNotesForRange, type StudioCalendarNote } from "../../../src/lib/studioCalendarNotes";
import { dedupeSessionsBySignupCount } from "../../../src/lib/dedupeSessionsBySlot";
import { CrossfadeSwap } from "../../../src/components/CrossfadeSwap";
import { ActiveUsersIndicator } from "../../../src/components/ActiveUsersIndicator";
import { useRealtimeRefetch } from "../../../src/hooks/useRealtimeRefetch";
import { useLiveActivityBanner } from "../../../src/hooks/useLiveActivityBanner";
import { LiveActivityBanner } from "../../../src/components/LiveActivityBanner";
import { fetchSessionIdsWithHiddenAthletes } from "../../../src/lib/superUserHidden";
import { displayTimeRange } from "../../../src/lib/displayFormat";
import { useScreenContentStyle } from "../../../src/hooks/useScreenLayout";
import { pluralKey } from "../../../src/lib/pluralKey";
import { usePerfScreen } from "../../../src/hooks/usePerfScreen";
import { createLoadSequencer, showInitialSkeleton } from "../../../src/lib/screenRefresh";
import { UserScopedScreen } from "../../../src/components/UserScopedScreen";
import { RefreshFailedNotice } from "../../../src/components/RefreshFailedNotice";
import { ErrorState } from "../../../src/components/EmptyState";
import { GiveawayHomeCard } from "../../../src/components/giveaway/GiveawayHomeCard";
import { isStaffWeekLoaded, needsEarlierStaffRange, staffCalendarFromDate } from "../../../src/lib/staffCalendarRange";

export default function ManagerSessionsScreen() {
  return (
    <UserScopedScreen>
      <ManagerSessionsScreenContent />
    </UserScopedScreen>
  );
}

function ManagerSessionsScreenContent() {
  const { profile } = useAuth();
  const screenContent = useScreenContentStyle("wide", { selfInset: theme.spacing.md });
  const { language, t, isRTL } = useI18n();
  const { showOk, showConfirm } = useAppAlert();
  const [rows, setRows] = useState<TrainingSessionWithTrainer[]>([]);
  const [signupBySession, setSignupBySession] = useState<Record<string, number>>({});
  /** Role-aware count for card display only — excludes athletes hidden from this viewer's role. Never use for capacity/dedup logic. */
  const [visibleSignupBySession, setVisibleSignupBySession] = useState<Record<string, number>>({});
  const [waitlistBySession, setWaitlistBySession] = useState<Record<string, number>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [loading, setLoading] = useState(true);
  /** Performance Phase 1 / step 5: once the calendar has data, refreshes (focus, realtime) keep it on screen. */
  const [hasData, setHasData] = useState(false);
  /** Performance Phase 2: first session date currently loaded (see staffCalendarRange); null = nothing loaded yet. */
  const [loadedFrom, setLoadedFrom] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const showSkeleton = showInitialSkeleton(loading, hasData);
  const [loadSeq] = useState(createLoadSequencer);
  usePerfScreen("manager.home", !showSkeleton);
  const [sheetDay, setSheetDay] = useState<string | null>(null);
  const [refreshSeq, setRefreshSeq] = useState(0);
  /** Keeps the calendar week when navigating to session detail and back. */
  const [calendarWeekOffset, setCalendarWeekOffset] = useState(0);
  const [weekStartIso, setWeekStartIso] = useState<string>("");
  const [weekRange, setWeekRange] = useState<{ start: string; end: string }>({ start: "", end: "" });
  const [studioNotes, setStudioNotes] = useState<StudioCalendarNote[]>([]);
  const [hiddenSessionIds, setHiddenSessionIds] = useState<Set<string>>(new Set());
  const isSuperUser = profile?.is_super_user === true;
  const weekRangeRef = useRef(weekRange);
  weekRangeRef.current = weekRange;
  const [openWeekBusy, setOpenWeekBusy] = useState(false);
  const [homeAlerts, setHomeAlerts] = useState<HomePriorityAlertItem[]>([]);
  const [priorityAlertsVisibleCount, setPriorityAlertsVisibleCount] = useState<number | null>(null);
  const homeAlertsSig = useMemo(() => homeAlerts.map((x) => x.id).sort().join("|"), [homeAlerts]);

  useEffect(() => {
    setPriorityAlertsVisibleCount(null);
  }, [homeAlertsSig]);

  const dismissStorageUserId = profile?.user_id ?? null;
  const showPriorityAlerts =
    homeAlerts.length > 0 && (priorityAlertsVisibleCount === null || priorityAlertsVisibleCount > 0);

  const alertsSeqRef = useRef(0);
  const load = useCallback(async (isRefresh: boolean) => {
    const ticket = loadSeq.next();
    if (isRefresh) setRefreshing(true);
    else setLoading(true);

    // Idempotent server-side backup for a late cron; doesn't need to block the fetch below.
    void touchWeeklyRegistrationOpenIfDue();
    void maintainSessionSeriesHorizon();
    // Performance Phase 1 / step 3: two request waves before the calendar shows (sessions + week notes, then the counts),
    // instead of five sequential steps. Alerts are computed afterwards: they use the same data but must not hold the
    // calendar back. The sequence guard keeps a slower, older alerts result from overwriting a newer one.
    const w = weekRangeRef.current;
    const fromDate = staffCalendarFromDate(w.start);
    const [{ data, error }, notes] = await Promise.all([
      fetchStaffTrainingSessionsForCalendar({ fromDate }),
      w.start && w.end ? fetchStudioCalendarNotesForRange(w.start, w.end) : Promise.resolve(null),
    ]);
    if (!loadSeq.isLatest(ticket)) return;
    setLoadError(!!error);
    if (error) {
      // Step 5: a failed refresh keeps the sessions already on screen (it used to empty the calendar silently).
      setRefreshing(false);
      setLoading(false);
      return;
    }
    const list = data ? (data as TrainingSessionWithTrainer[]) : [];
    const ids = list.map((s) => s.id);
    const [signup, waitlist, visibleSignup, hidden] = await Promise.all([
      fetchActiveSignupCountsBySession(ids),
      fetchWaitlistCountsBySession(ids),
      fetchVisibleSignupCountsBySession(ids),
      isSuperUser ? fetchSessionIdsWithHiddenAthletes(ids) : Promise.resolve(new Set<string>()),
    ]);
    if (!loadSeq.isLatest(ticket)) return;
    // Sessions and their counts are applied together, so a refresh never shows new sessions with old counts.
    setRows(list);
    setSignupBySession(signup);
    setWaitlistBySession(waitlist);
    setVisibleSignupBySession(visibleSignup);
    setHiddenSessionIds(hidden);
    if (notes) setStudioNotes(notes);
    setLoadedFrom(fromDate);
    setRefreshSeq((n) => n + 1);
    setHasData(true);

    setRefreshing(false);
    setLoading(false);

    const seq = ++alertsSeqRef.current;
    const alerts = await mergeStaffHomeAlerts("manager", list, signup, waitlist, language);
    if (seq === alertsSeqRef.current) setHomeAlerts(alerts);
  }, [language, isSuperUser, loadSeq]);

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

  useFocusEffect(
    useCallback(() => {
      load(false);
    }, [load])
  );

  // Browsing back to (or past) the first loaded week loads the earlier range; an unloaded week shows its loading state.
  const visibleWeekLoaded = isStaffWeekLoaded(weekRange.start, loadedFrom);
  useEffect(() => {
    if (needsEarlierStaffRange(weekRange.start, loadedFrom)) void load(false);
  }, [weekRange.start, loadedFrom, load]);

  const realtimeTables = useMemo(
    () => [
      { table: "training_sessions" },
      { table: "session_registrations" },
      { table: "cancellations" },
      { table: "waitlist_requests" },
      { table: "manual_participants" },
      { table: "session_manual_participants" },
    ],
    []
  );
  // Hidden under a pushed screen: skip, because returning to this screen reloads it anyway (focus effect above).
  useRealtimeRefetch(realtimeTables, () => load(false), 500, "skip");

  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const { current: liveActivityItem, dismissCurrent: dismissLiveActivity } = useLiveActivityBanner(
    profile?.role === "manager",
    (sessionId) => {
      const row = rowsRef.current.find((r) => r.id === sessionId);
      return row ? displayTimeRange(row.start_time, row.duration_minutes ?? 60) : null;
    }
  );

  const visibleRows = useMemo(
    () => dedupeSessionsBySignupCount(rows, signupBySession),
    [rows, signupBySession]
  );

  const items = useMemo<SessionsWeekItem[]>(
    () =>
      visibleRows.map((s) => ({
        key: s.id,
        session_date: s.session_date,
        start_time: s.start_time,
        durationMinutes: s.duration_minutes ?? 60,
        timeLabel: displayTimeRange(s.start_time, s.duration_minutes ?? 60),
        trainerName: s.trainer?.full_name ?? undefined,
        coachId: s.coach_id,
        signedUpCount: visibleSignupBySession[s.id] ?? 0,
        maxParticipants: s.max_participants,
        waitlistCount: waitlistBySession[s.id] ?? 0,
        accentColor: resolveTrainerAccentColor(s.trainer?.calendar_color, s.coach_id),
        showStaffSessionLabels: true,
        isHidden: !!s.is_hidden,
        hasSuperUserHiddenAthlete: isSuperUser && hiddenSessionIds.has(s.id),
        isOpenForRegistration: s.is_open_for_registration,
        isKickbox: !!s.is_kickbox,
        isRecurringSeries: isSessionInActiveSeries(s),
        onPress: () => router.push(`/(app)/manager/session/${s.id}`),
      })),
    [visibleRows, signupBySession, visibleSignupBySession, waitlistBySession, isSuperUser, hiddenSessionIds]
  );

  const sheetItems = useMemo(() => (sheetDay ? items.filter((i) => i.session_date === sheetDay) : []), [items, sheetDay]);

  async function openSelectedWeek() {
    if (!weekStartIso) return;
    const msg = t("managerSessions.openWeekMessage");
    const title = t("managerSessions.openWeekTitle");

    const run = async () => {
      setOpenWeekBusy(true);
      const { data, error } = await supabase.rpc("open_sessions_for_week", { p_week_start: weekStartIso });
      setOpenWeekBusy(false);
      if (error) {
        showOk(t("common.error"), error.message);
        return;
      }
      if (!data?.ok) {
        const m = data?.error ?? "";
        showOk(t("common.failed"), m);
        return;
      }
      const doneMsg = pluralKey(t, "managerSessions.openedCount", data.opened ?? 0).replace("{n}", String(data.opened ?? 0));
      showOk(t("managerSessions.openedTitle"), doneMsg);
      load(true);
    };

    showConfirm({
      title,
      message: msg,
      cancelLabel: t("common.cancel"),
      confirmLabel: t("managerSessions.openWeekConfirm"),
      confirmVariant: "primary",
      onConfirm: () => void run(),
    });
  }

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: t("screen.managerSessions") }} />
      <LiveActivityBanner item={liveActivityItem} onDismiss={dismissLiveActivity} />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.scrollContent, screenContent]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} colors={[theme.colors.cta]} />}
      >
        <View style={styles.activeUsersWrap}>
          <ActiveUsersIndicator />
        </View>
        <GiveawayHomeCard style={styles.alertsWrap} />
        {showPriorityAlerts ? (
          <View style={styles.alertsWrap}>
            <HomePriorityAlerts
              items={homeAlerts}
              dismissStorageUserId={dismissStorageUserId}
              onVisibleCountChange={setPriorityAlertsVisibleCount}
            />
          </View>
        ) : null}
        {loadError && hasData ? <RefreshFailedNotice onRetry={() => void load(false)} /> : null}
        {loadError && !hasData ? (
          <ErrorState
            compact
            title={t("errors.loadFailedTitle")}
            body={t("errors.network")}
            actionLabel={t("auth.retryConnection")}
            onAction={() => void load(false)}
            isRTL={isRTL}
          />
        ) : null}
        <StaffHomeOverview userId={profile?.user_id} sessions={rows} variant="manager" refreshSeq={refreshSeq} />
        <StaffAthleteScheduleLookup variant="manager" />
        <CrossfadeSwap
          loading={showSkeleton}
          skeleton={
            <View style={styles.initialLoading}>
              <ListRowSkeleton />
              <ListRowSkeleton />
              <ListRowSkeleton />
            </View>
          }
        >
          <SessionsWeekCalendar
            items={items}
            isLoading={showSkeleton || !visibleWeekLoaded}
            emptyLabel={t("empty.noSessionsFound")}
            onDayPress={(iso) => setSheetDay(iso)}
            weekOffset={calendarWeekOffset}
            onWeekOffsetChange={setCalendarWeekOffset}
            onWeekChange={(startIso, endIso) => {
              setWeekRange({ start: startIso, end: endIso });
              setWeekStartIso(startIso);
            }}
            calendarNotes={studioNotes}
          />
        </CrossfadeSwap>
        {weekStartIso ? (
          <View style={styles.weekActions}>
            <PrimaryButton
              label={t("managerSessions.openWeekBtn")}
              onPress={() => void openSelectedWeek()}
              loading={openWeekBusy}
              loadingLabel={t("common.loading")}
            />
          </View>
        ) : null}
      </ScrollView>
      <DaySessionsSheet
        visible={sheetDay !== null}
        onClose={() => setSheetDay(null)}
        dateIso={sheetDay ?? ""}
        items={sheetItems}
        variant="manager"
        calendarNotes={studioNotes}
        onCalendarNotesChanged={async () => {
          if (weekRange.start && weekRange.end) {
            setStudioNotes(await fetchStudioCalendarNotesForRange(weekRange.start, weekRange.end));
          }
        }}
        onAddSession={() => {
          const d = sheetDay;
          setSheetDay(null);
          if (d) router.push({ pathname: "/(app)/manager/create-session", params: { date: d } });
        }}
        onChanged={() => void load(true)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.colors.backgroundAlt },
  scroll: { flex: 1 },
  scrollContent: { flexGrow: 1, paddingBottom: theme.spacing.lg },
  activeUsersWrap: { paddingHorizontal: theme.spacing.md, paddingTop: theme.spacing.sm },
  alertsWrap: { paddingHorizontal: theme.spacing.md, paddingTop: theme.spacing.sm },
  weekActions: { paddingHorizontal: theme.spacing.md, paddingBottom: theme.spacing.md },
  initialLoading: { gap: theme.spacing.sm, paddingVertical: theme.spacing.md },
});
