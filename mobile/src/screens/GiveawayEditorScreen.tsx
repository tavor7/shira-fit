/**
 * Create or edit a giveaway: details, time, participants and every presentation text, with a live preview of each
 * presentation screen and a full rehearsal of the unsaved draft. After the draw only the presentation language and
 * text can change (the result, entries, prize and time are locked server-side).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { router } from "expo-router";
import { useNavigation } from "expo-router/react-navigation";
import { theme } from "../theme";
import { useI18n } from "../context/I18nContext";
import { useToast } from "../context/ToastContext";
import { useScreenContentStyle } from "../hooks/useScreenLayout";
import { useDiscardChangesPrompt } from "../hooks/useDiscardChangesPrompt";
import { AppText } from "../components/AppText";
import { AppTextField } from "../components/AppTextField";
import { PrimaryButton } from "../components/PrimaryButton";
import { SegmentedChoice } from "../components/SegmentedChoice";
import { DatePickerField } from "../components/DatePickerField";
import { TimePickerField } from "../components/TimePickerField";
import { LoadingState } from "../components/LoadingState";
import { EmptyState } from "../components/EmptyState";
import { ParticipantsEditor } from "../components/giveaway/ParticipantsEditor";
import { ContentEditor } from "../components/giveaway/ContentEditor";
import { GiveawayStagePreview, type PreviewScreen } from "../components/giveaway/GiveawayStagePreview";
import { GiveawayPresentation } from "../components/giveaway/GiveawayPresentation";
import { normalizeContentForSave, validateContent, type ContentStage, type GiveawayContent, type GiveawayLanguage } from "../lib/giveaways/content";
import { toEditable, toSavePayload, validateEntries, type EditableEntry } from "../lib/giveaways/participants";
import { defaultScheduleWallTime, isoToStudioWallTime, studioWallTimeToIso } from "../lib/giveaways/schedule";
import { demoEntries, rehearsalPick } from "../lib/giveaways/demo";
import { fetchServerOffsetMs, getGiveaway, GiveawayError, saveGiveaway, updateGiveawayContent, type GiveawayRow } from "../lib/giveaways/api";

type Props = { giveawayId: string | null };

type Draft = {
  title: string;
  prize: string;
  language: GiveawayLanguage;
  when: "now" | "scheduled";
  date: string;
  time: string;
  entries: EditableEntry[];
  content: GiveawayContent;
};

function snapshot(d: Draft) {
  return JSON.stringify({ ...d, entries: d.entries.map((e) => [e.name, e.tag]) });
}

export default function GiveawayEditorScreen({ giveawayId }: Props) {
  const { t, isRTL, language: uiLanguage } = useI18n();
  const { showToast } = useToast();
  const content = useScreenContentStyle("wide");
  const navigation = useNavigation();
  const { promptDiscardChanges, discardDialog } = useDiscardChangesPrompt(isRTL);
  const { width } = useWindowDimensions();
  const twoColumns = width >= 980;

  const [loading, setLoading] = useState(giveawayId != null);
  const [missing, setMissing] = useState(false);
  const [row, setRow] = useState<GiveawayRow | null>(null);
  const [draft, setDraft] = useState<Draft>(() => {
    const d = defaultScheduleWallTime(Date.now());
    return { title: "", prize: "", language: uiLanguage === "he" ? "he" : "en", when: "scheduled", date: d.date, time: d.time, entries: [], content: {} };
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showIssues, setShowIssues] = useState(false);
  const [screen, setScreen] = useState<PreviewScreen>("intro");
  const [rehearsing, setRehearsing] = useState(false);
  const [serverOffset, setServerOffset] = useState(0);
  const initial = useRef<string>(snapshot(draft));
  const allowLeave = useRef(false);

  const locked = row?.status === "completed";

  useEffect(() => {
    void fetchServerOffsetMs().then(setServerOffset);
  }, []);

  useEffect(() => {
    if (!giveawayId) return;
    let alive = true;
    void getGiveaway(giveawayId)
      .then((d) => {
        if (!alive) return;
        if (!d) {
          setMissing(true);
          return;
        }
        const g = d.giveaway;
        const wall = g.scheduled_at ? isoToStudioWallTime(g.scheduled_at) : defaultScheduleWallTime(Date.now());
        const next: Draft = {
          title: g.title,
          prize: g.prize,
          language: g.language,
          when: g.scheduled_at ? "scheduled" : "now",
          date: wall.date,
          time: wall.time,
          entries: toEditable(d.participants.map((p) => ({ name: p.display_name, tag: p.tag }))),
          content: g.content ?? {},
        };
        setRow(g);
        setDraft(next);
        initial.current = snapshot(next);
      })
      .catch(() => alive && setError(t("giveaways.error.network")))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [giveawayId, t]);

  const dirty = snapshot(draft) !== initial.current;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => {
    return navigation.addListener("beforeRemove", (e) => {
      if (allowLeave.current || !dirtyRef.current) return;
      e.preventDefault();
      promptDiscardChanges(t("giveaways.form.discardTitle"), t("giveaways.form.discardBody"), { cancel: t("giveaways.confirm.keep"), discard: t("giveaways.form.discard") }, () => {
        allowLeave.current = true;
        navigation.dispatch(e.data.action);
      });
    });
  }, [navigation, t, promptDiscardChanges]);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));

  const scheduledIso = draft.when === "scheduled" ? studioWallTimeToIso(draft.date, draft.time) : null;
  const inPast = scheduledIso != null && Date.parse(scheduledIso) <= Date.now() + serverOffset;

  const issues = useMemo(() => {
    const list: string[] = [];
    const titleLen = [...draft.title.trim()].length;
    const prizeLen = [...draft.prize.trim()].length;
    if (!locked) {
      if (titleLen < 1 || titleLen > 60) list.push(t("giveaways.issue.title"));
      if (prizeLen < 1 || prizeLen > 80) list.push(t("giveaways.issue.prize"));
      for (const i of validateEntries(draft.entries)) list.push(t(`giveaways.issue.${i}`));
    }
    if (validateContent(draft.content).length) list.push(t("giveaways.issue.content"));
    return list;
  }, [draft, locked, t]);

  const save = useCallback(async () => {
    setShowIssues(true);
    if (issues.length) return;
    setSaving(true);
    setError(null);
    try {
      const c = normalizeContentForSave(draft.content);
      let id = giveawayId;
      if (locked && row) {
        await updateGiveawayContent(row.id, row.version, draft.language, c);
      } else {
        const res = await saveGiveaway({
          id: giveawayId,
          expectedVersion: row?.version ?? null,
          title: draft.title.trim(),
          prize: draft.prize.trim(),
          language: draft.language,
          content: c,
          scheduledAt: scheduledIso,
          participants: toSavePayload(draft.entries),
        });
        id = res.id;
      }
      allowLeave.current = true;
      showToast({ message: t("giveaways.toast.saved"), variant: "success" });
      if (giveawayId) router.back();
      else router.replace(`/(app)/manager/giveaways/${id}` as never);
    } catch (e) {
      setError(t(`giveaways.error.${e instanceof GiveawayError ? e.code : "network"}`));
    } finally {
      setSaving(false);
    }
  }, [issues, draft, giveawayId, locked, row, scheduledIso, showToast, t]);

  const onFocusStage = (stage: ContentStage) => setScreen(stage);
  const previewEntries = draft.entries.length >= 2 ? draft.entries.map((e) => ({ name: e.name || "—", tag: e.tag || null })) : demoEntries(draft.language);
  const previewWidth = twoColumns ? 300 : Math.min(300, width - 64);

  if (loading) return <LoadingState label={t("common.loading")} />;
  if (missing) return <EmptyState tone="notFound" title={t("giveaways.detail.notFound")} isRTL={isRTL} />;

  const preview = (
    <View style={styles.previewCard}>
      <AppText variant="headline" isRTL={isRTL}>{t("giveaways.form.preview")}</AppText>
      <AppText variant="caption" muted isRTL={isRTL}>{t("giveaways.form.previewHint")}</AppText>
      <GiveawayStagePreview
        language={draft.language}
        title={draft.title.trim() || t("giveaways.form.titlePlaceholder")}
        prize={draft.prize.trim() || t("giveaways.form.prizePlaceholder")}
        content={draft.content}
        entries={previewEntries}
        winnerIndex={Math.min(3, previewEntries.length - 1)}
        scheduledAtMs={scheduledIso ? Date.parse(scheduledIso) : null}
        screen={screen}
        onScreenChange={setScreen}
        width={previewWidth}
        screenLabel={(s) => t(`giveaways.stageName.${s}`)}
        notificationHint={t("giveaways.notificationPreview")}
      />
      <PrimaryButton label={t("giveaways.form.rehearse")} onPress={() => setRehearsing(true)} variant="ghost" />
    </View>
  );

  const form = (
    <View style={styles.form}>
      {locked ? (
        <View style={styles.note}>
          <AppText variant="secondary" isRTL={isRTL}>{t("giveaways.form.lockedAfterDraw")}</AppText>
        </View>
      ) : null}
      <View style={styles.section}>
        <AppText variant="headline" isRTL={isRTL}>{t("giveaways.form.details")}</AppText>
        <AppTextField
          label={t("giveaways.form.title")}
          value={draft.title}
          onChangeText={(v) => set("title", v)}
          placeholder={t("giveaways.form.titlePlaceholder")}
          maxLength={60}
          editable={!locked}
          isRTL={isRTL}
          variant="dark"
        />
        <AppTextField
          label={t("giveaways.form.prize")}
          value={draft.prize}
          onChangeText={(v) => set("prize", v)}
          placeholder={t("giveaways.form.prizePlaceholder")}
          maxLength={80}
          editable={!locked}
          isRTL={isRTL}
          variant="dark"
        />
        <AppText variant="label" muted isRTL={isRTL}>{t("giveaways.form.language")}</AppText>
        <SegmentedChoice
          options={[{ value: "he", label: "עברית" }, { value: "en", label: "English" }]}
          value={draft.language}
          onChange={(v) => set("language", v as GiveawayLanguage)}
          isRTL={isRTL}
          accessibilityLabel={t("giveaways.form.language")}
        />
      </View>

      {!locked ? (
        <View style={styles.section}>
          <AppText variant="headline" isRTL={isRTL}>{t("giveaways.form.when")}</AppText>
          <SegmentedChoice
            options={[{ value: "scheduled", label: t("giveaways.form.whenScheduled") }, { value: "now", label: t("giveaways.form.whenNow") }]}
            value={draft.when}
            onChange={(v) => set("when", v as Draft["when"])}
            isRTL={isRTL}
            accessibilityLabel={t("giveaways.form.when")}
          />
          {draft.when === "scheduled" ? (
            <View style={[styles.dateRow, isRTL && styles.rowRtl]}>
              <View style={styles.dateCol}>
                <DatePickerField label={t("giveaways.form.date")} value={draft.date} onChange={(v) => set("date", v)} />
              </View>
              <View style={styles.dateCol}>
                <TimePickerField label={t("giveaways.form.time")} value={draft.time} onChange={(v) => set("time", v)} />
              </View>
            </View>
          ) : null}
          {inPast ? <AppText variant="helper" color={theme.colors.warning} isRTL={isRTL}>{t("giveaways.form.inPast")}</AppText> : null}
        </View>
      ) : null}

      <View style={styles.section}>
        <ParticipantsEditor entries={draft.entries} onChange={(v) => set("entries", v)} disabled={locked} />
      </View>

      {!twoColumns ? preview : null}

      <View style={styles.section}>
        <ContentEditor
          content={draft.content}
          onChange={(v) => set("content", v)}
          language={draft.language}
          title={draft.title.trim() || t("giveaways.form.titlePlaceholder")}
          prize={draft.prize.trim() || t("giveaways.form.prizePlaceholder")}
          count={draft.entries.length}
          onFocusStage={onFocusStage}
        />
      </View>

      {showIssues && issues.length ? (
        <View style={styles.issues} accessibilityRole="alert">
          {issues.map((i) => (
            <AppText key={i} variant="secondary" color={theme.colors.error} isRTL={isRTL}>{i}</AppText>
          ))}
        </View>
      ) : null}
      {error ? <AppText variant="secondary" color={theme.colors.error} isRTL={isRTL} accessibilityRole="alert">{error}</AppText> : null}
      <PrimaryButton label={giveawayId ? t("giveaways.form.saveChanges") : t("giveaways.form.save")} onPress={() => void save()} loading={saving} />
    </View>
  );

  return (
    <>
      <ScrollView style={styles.screen} contentContainerStyle={[styles.content, content]} keyboardShouldPersistTaps="handled">
        {twoColumns ? (
          <View style={[styles.columns, isRTL && styles.rowRtl]}>
            <View style={{ flex: 1, minWidth: 0 }}>{form}</View>
            <View style={styles.side}>{preview}</View>
          </View>
        ) : (
          form
        )}
      </ScrollView>
      {discardDialog}
      <GiveawayPresentation
        visible={rehearsing}
        mode="rehearsal"
        language={draft.language}
        title={draft.title.trim() || t("giveaways.form.titlePlaceholder")}
        prize={draft.prize.trim() || t("giveaways.form.prizePlaceholder")}
        content={normalizeContentForSave(draft.content)}
        entries={demoEntries(draft.language)}
        resolveDraw={async () => {
          const entries = demoEntries(draft.language);
          const pick = rehearsalPick(entries.length);
          return { entries, winnerIndex: pick.winnerIndex, seed: pick.seed };
        }}
        onClose={() => setRehearsing(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.colors.backgroundAlt },
  content: { padding: theme.spacing.md, paddingBottom: theme.spacing.xl * 2 },
  columns: { flexDirection: "row", gap: theme.spacing.lg, alignItems: "flex-start" },
  rowRtl: { flexDirection: "row-reverse" },
  side: { width: 340, position: "sticky" as never, top: theme.spacing.md },
  form: { gap: theme.spacing.lg },
  section: { gap: theme.spacing.sm },
  note: { padding: theme.spacing.sm, borderRadius: theme.radius.md, backgroundColor: theme.colors.infoBg, borderWidth: 1, borderColor: theme.colors.infoBorder },
  dateRow: { flexDirection: "row", gap: theme.spacing.sm, flexWrap: "wrap" },
  dateCol: { flex: 1, minWidth: 150 },
  previewCard: { gap: theme.spacing.sm, padding: theme.spacing.md, borderRadius: theme.radius.lg, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.borderMuted, alignItems: "stretch" },
  issues: { gap: 4, padding: theme.spacing.sm, borderRadius: theme.radius.md, backgroundColor: theme.colors.errorBg, borderWidth: 1, borderColor: theme.colors.errorBorder },
});
