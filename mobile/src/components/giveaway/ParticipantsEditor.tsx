/**
 * Giveaway entries: add one name, paste a whole list, edit or remove any entry, and resolve the same name appearing
 * twice (same person: remove the extra; different people: give each a tag, which is shown under the name on screen).
 * Long lists render the first rows and expand on demand, so 1,000 entries stay responsive.
 */
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { theme } from "../../theme";
import { useI18n } from "../../context/I18nContext";
import { AppText } from "../AppText";
import { AppIcon } from "../AppIcon";
import { AppTextField } from "../AppTextField";
import { PrimaryButton } from "../PrimaryButton";
import { rowFlipFor } from "../../lib/layoutDirection";
import {
  conflictingEntryKeys,
  findDuplicateNames,
  MAX_NAME_LENGTH,
  MAX_PARTICIPANTS,
  MAX_TAG_LENGTH,
  nameKey,
  newEntryKey,
  parsePastedNames,
  type EditableEntry,
} from "../../lib/giveaways/participants";

const PAGE = 60;

type Props = {
  entries: EditableEntry[];
  onChange: (next: EditableEntry[]) => void;
  disabled?: boolean;
};

function fill(s: string, params: Record<string, string | number>) {
  return Object.entries(params).reduce((acc, [k, v]) => acc.split(`{${k}}`).join(String(v)), s);
}

export function ParticipantsEditor({ entries, onChange, disabled }: Props) {
  const { t, isRTL, language } = useI18n();
  const [name, setName] = useState("");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [paste, setPaste] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [tagFocusKeys, setTagFocusKeys] = useState<Set<string>>(new Set());
  const fmt = new Intl.NumberFormat(language === "he" ? "he-IL" : "en-US");

  const conflicts = useMemo(() => conflictingEntryKeys(entries), [entries]);
  const dupGroups = useMemo(() => findDuplicateNames(entries).filter((g) => g.sameTag), [entries]);
  const parsed = useMemo(() => parsePastedNames(paste), [paste]);
  const room = MAX_PARTICIPANTS - entries.length;

  const addOne = () => {
    const n = name.trim().replace(/\s+/g, " ");
    if (!n || room <= 0) return;
    onChange([...entries, { key: newEntryKey(), name: n.slice(0, MAX_NAME_LENGTH), tag: "" }]);
    setName("");
  };
  const addPasted = () => {
    if (!parsed.length || room <= 0) return;
    const add = parsed.slice(0, room).map((p) => ({ key: newEntryKey(), name: p.name.slice(0, MAX_NAME_LENGTH), tag: p.tag.slice(0, MAX_TAG_LENGTH) }));
    onChange([...entries, ...add]);
    setPaste("");
    setPasteOpen(false);
  };
  const update = (key: string, patch: Partial<EditableEntry>) => onChange(entries.map((e) => (e.key === key ? { ...e, ...patch } : e)));
  const remove = (key: string) => onChange(entries.filter((e) => e.key !== key));

  /** Same person: keep the first entry of each same-name-and-tag set. */
  const removeExtras = () => {
    const seen = new Set<string>();
    onChange(
      entries.filter((e) => {
        const k = `${nameKey(e.name)}|${nameKey(e.tag)}`;
        if (!conflicts.has(e.key)) return true;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
    );
  };
  /** Different people: show their tag fields so each gets a different tag. */
  const markForTags = () => {
    setTagFocusKeys(new Set(conflicts));
    setLimit(Math.max(limit, entries.length));
  };

  const shown = entries.slice(0, limit);
  const row = rowFlipFor(isRTL) ? styles.rowRtl : null;

  return (
    <View style={styles.wrap}>
      <View style={[styles.headRow, row]}>
        <AppText variant="headline" isRTL={isRTL}>{t("giveaways.form.participants")}</AppText>
        <AppText variant="caption" muted isRTL={isRTL}>{fill(t("giveaways.form.participantsCount"), { n: fmt.format(entries.length) })}</AppText>
      </View>

      {!disabled ? (
        <>
          <View style={[styles.addRow, row]}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <AppTextField
                value={name}
                onChangeText={setName}
                placeholder={t("giveaways.form.addName")}
                accessibilityLabel={t("giveaways.form.addName")}
                onSubmitEditing={addOne}
                returnKeyType="done"
                blurOnSubmit={false}
                maxLength={MAX_NAME_LENGTH}
                isRTL={isRTL}
                variant="dark"
              />
            </View>
            <PrimaryButton label={t("giveaways.form.add")} onPress={addOne} disabled={!name.trim() || room <= 0} size="compact" />
          </View>
          <Pressable onPress={() => setPasteOpen((v) => !v)} style={[styles.linkRow, row]} accessibilityRole="button" accessibilityState={{ expanded: pasteOpen }}>
            <AppIcon name="clipboard-outline" size="sm" color={theme.colors.textMuted} />
            <AppText variant="buttonCompact" muted>{t("giveaways.form.paste")}</AppText>
          </Pressable>
          {pasteOpen ? (
            <View style={styles.pasteBox}>
              <AppText variant="helper" muted isRTL={isRTL}>{t("giveaways.form.pasteHint")}</AppText>
              <AppTextField
                value={paste}
                onChangeText={setPaste}
                multiline
                placeholder={t("giveaways.form.pastePlaceholder")}
                accessibilityLabel={t("giveaways.form.paste")}
                isRTL={isRTL}
                variant="dark"
                style={{ minHeight: 140, textAlignVertical: "top" }}
              />
              <PrimaryButton
                label={fill(t("giveaways.form.pasteAdd"), { n: fmt.format(Math.min(parsed.length, room)) })}
                onPress={addPasted}
                disabled={!parsed.length || room <= 0}
                size="compact"
              />
            </View>
          ) : null}
        </>
      ) : null}

      {dupGroups.length ? (
        <View style={styles.dupCard} accessibilityRole="alert">
          <AppText variant="title" isRTL={isRTL}>{t("giveaways.form.dupTitle")}</AppText>
          <AppText variant="secondary" muted isRTL={isRTL}>
            {t("giveaways.form.dupBody")} {dupGroups.map((g) => entries.find((e) => e.key === g.keys[0])?.name).filter(Boolean).join(", ")}
          </AppText>
          {!disabled ? (
            <View style={[styles.dupActions, row]}>
              <PrimaryButton label={t("giveaways.form.dupSamePerson")} onPress={removeExtras} variant="ghost" size="compact" />
              <PrimaryButton label={t("giveaways.form.dupDifferent")} onPress={markForTags} variant="ghost" size="compact" />
            </View>
          ) : null}
        </View>
      ) : null}

      <View style={styles.list}>
        {shown.map((e, i) => {
          const bad = conflicts.has(e.key);
          const showTag = !!e.tag || tagFocusKeys.has(e.key) || bad;
          return (
            <View key={e.key} style={[styles.entry, bad && styles.entryBad]}>
              <View style={[styles.entryRow, row]}>
                <AppText variant="caption" soft style={styles.index}>{fmt.format(i + 1)}</AppText>
                <TextInput
                  value={e.name}
                  onChangeText={(v) => update(e.key, { name: v })}
                  editable={!disabled}
                  maxLength={MAX_NAME_LENGTH}
                  style={[styles.nameInput, isRTL && styles.rtlInput]}
                  accessibilityLabel={fill(t("giveaways.form.editName"), { name: e.name })}
                  placeholderTextColor={theme.colors.fieldPlaceholder}
                />
                {!disabled && !showTag ? (
                  <Pressable onPress={() => setTagFocusKeys(new Set([...tagFocusKeys, e.key]))} hitSlop={8} accessibilityRole="button" accessibilityLabel={t("giveaways.form.tag")} style={styles.iconBtn}>
                    <AppIcon name="pricetag-outline" size="sm" color={theme.colors.textSoft} />
                  </Pressable>
                ) : null}
                {!disabled ? (
                  <Pressable onPress={() => remove(e.key)} hitSlop={8} accessibilityRole="button" accessibilityLabel={fill(t("giveaways.form.remove"), { name: e.name })} style={styles.iconBtn}>
                    <AppIcon name="close" size="sm" color={theme.colors.textMuted} />
                  </Pressable>
                ) : null}
              </View>
              {showTag ? (
                <View style={[styles.entryRow, row, styles.tagRow]}>
                  <AppIcon name="pricetag-outline" size="sm" color={theme.colors.textSoft} />
                  <TextInput
                    value={e.tag}
                    onChangeText={(v) => update(e.key, { tag: v })}
                    editable={!disabled}
                    maxLength={MAX_TAG_LENGTH}
                    placeholder={t("giveaways.form.tagPlaceholder")}
                    placeholderTextColor={theme.colors.fieldPlaceholder}
                    style={[styles.tagInput, isRTL && styles.rtlInput]}
                    accessibilityLabel={t("giveaways.form.tag")}
                  />
                </View>
              ) : null}
            </View>
          );
        })}
      </View>
      {entries.length > shown.length ? (
        <Pressable onPress={() => setLimit(entries.length)} style={styles.more} accessibilityRole="button">
          <AppText variant="buttonCompact">{fill(t("giveaways.detail.showAll"), { n: fmt.format(entries.length) })}</AppText>
        </Pressable>
      ) : null}
      {tagFocusKeys.size ? <AppText variant="helper" soft isRTL={isRTL}>{t("giveaways.form.tagHelp")}</AppText> : null}
      {!disabled && entries.length > 0 ? (
        <Pressable onPress={() => onChange([])} style={[styles.linkRow, row]} accessibilityRole="button">
          <AppIcon name="trash-outline" size="sm" color={theme.colors.textSoft} />
          <AppText variant="buttonCompact" soft>{t("giveaways.form.removeAll")}</AppText>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: theme.spacing.sm },
  headRow: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: theme.spacing.sm },
  rowRtl: { flexDirection: "row-reverse" },
  addRow: { flexDirection: "row", alignItems: "center", gap: theme.spacing.xs },
  linkRow: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: theme.controls.minTouch, alignSelf: "flex-start" },
  pasteBox: { gap: theme.spacing.xs, padding: theme.spacing.sm, borderRadius: theme.radius.md, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.borderMuted },
  dupCard: { gap: 6, padding: theme.spacing.sm, borderRadius: theme.radius.md, backgroundColor: theme.colors.warningBg, borderWidth: 1, borderColor: theme.colors.warningBorder },
  dupActions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing.xs, marginTop: 4 },
  list: { borderRadius: theme.radius.md, overflow: "hidden", borderWidth: 1, borderColor: theme.colors.borderMuted },
  entry: { paddingHorizontal: theme.spacing.sm, paddingVertical: 4, backgroundColor: theme.colors.surface, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.borderMuted },
  entryBad: { backgroundColor: theme.colors.warningBg },
  entryRow: { flexDirection: "row", alignItems: "center", gap: theme.spacing.xs },
  tagRow: { paddingStart: 28 },
  index: { width: 28, textAlign: "center", fontVariant: ["tabular-nums"] },
  nameInput: { flex: 1, minWidth: 0, minHeight: 40, color: theme.colors.text, fontSize: 15, fontWeight: "600" },
  tagInput: { flex: 1, minWidth: 0, minHeight: 36, color: theme.colors.textMuted, fontSize: 13, fontWeight: "600" },
  rtlInput: { textAlign: "right" },
  iconBtn: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  more: { minHeight: theme.controls.minTouch, alignItems: "center", justifyContent: "center", borderRadius: theme.radius.md, backgroundColor: theme.colors.surfaceElevated },
});
