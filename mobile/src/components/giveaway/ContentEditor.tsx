/**
 * Presentation text editor: one list, grouped in the order the texts appear. Each field shows the default (in the
 * presentation language) as its placeholder; typing replaces it, "Use default" clears it, and optional elements can
 * be hidden. The on-screen title is the giveaway title, so it has no field here, and the countdown and intro screens
 * share one subtitle (the field writes both keys). Focusing a field shows its screen in the preview.
 */
import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { theme } from "../../theme";
import { useI18n } from "../../context/I18nContext";
import { AppText } from "../AppText";
import { AppIcon } from "../AppIcon";
import { rowFlipFor } from "../../lib/layoutDirection";
import {
  charCount,
  CONTENT_FIELD_BY_KEY,
  DEFAULT_TEXT,
  fillPlaceholders,
  type ContentFieldKey,
  type ContentStage,
  type GiveawayContent,
  type GiveawayLanguage,
} from "../../lib/giveaways/content";

type Props = {
  content: GiveawayContent;
  onChange: (next: GiveawayContent) => void;
  language: GiveawayLanguage;
  title: string;
  prize: string;
  count: number;
  onFocusStage: (stage: ContentStage) => void;
};

/** One input. `keys[0]` is read; every key is written, so linked screens always show the same text. */
type EditorField = { keys: readonly ContentFieldKey[]; label?: string };

const GROUPS: readonly { id: string; stage: ContentStage; fields: readonly EditorField[] }[] = [
  { id: "screens", stage: "intro", fields: [{ keys: ["intro_subtitle", "countdown_subtitle"], label: "subtitle" }, { keys: ["prize_description"] }] },
  { id: "reveal", stage: "reveal", fields: [{ keys: ["winner_headline"] }, { keys: ["congrats_message"] }, { keys: ["closing_message"] }] },
  { id: "notification", stage: "notification", fields: [{ keys: ["notification_title"] }, { keys: ["notification_body"] }] },
];

function fill(s: string, params: Record<string, string | number>) {
  return Object.entries(params).reduce((acc, [k, v]) => acc.split(`{${k}}`).join(String(v)), s);
}

export function ContentEditor({ content, onChange, language, title, prize, count, onFocusStage }: Props) {
  const { t, isRTL } = useI18n();
  const set = (keys: readonly ContentFieldKey[], patch: { text?: string | null; hidden?: boolean }) => {
    const next = { ...content };
    for (const k of keys) next[k] = { ...content[k], ...patch };
    onChange(next);
  };

  const field = (ef: EditorField, stage: ContentStage) => {
    const f = CONTENT_FIELD_BY_KEY[ef.keys[0]];
    const label = t(`giveaways.field.${ef.label ?? f.key}`);
    const entry = content[f.key];
    const text = typeof entry?.text === "string" ? entry.text : "";
    const hidden = f.hideable && entry?.hidden === true;
    const def = DEFAULT_TEXT[language][f.key];
    const placeholder = def ? fillPlaceholders(def, { title: title || "…", prize: prize || "…", count }, language) : "";
    const n = charCount(text.trim());
    const tooLong = n > f.maxLength;
    const blank = typeof entry?.text === "string" && entry.text.length > 0 && n === 0;
    const fieldRtl = language === "he";
    return (
      <View key={f.key} style={[styles.field, hidden && styles.fieldHidden]}>
        <View style={[styles.fieldHead, rowFlipFor(isRTL) && styles.rowRtl]}>
          <AppText variant="label" muted isRTL={isRTL} style={{ flex: 1 }}>{label}</AppText>
          {f.hideable ? (
            <Pressable
              onPress={() => {
                set(ef.keys, { hidden: !hidden });
                onFocusStage(stage);
              }}
              hitSlop={8}
              style={styles.chip}
              accessibilityRole="switch"
              accessibilityState={{ checked: !hidden }}
              accessibilityLabel={`${label}: ${hidden ? t("giveaways.form.hidden") : t("giveaways.form.show")}`}
            >
              <AppIcon name={hidden ? "eye-off-outline" : "eye-outline"} size="sm" color={theme.colors.textMuted} />
              <AppText variant="tab" muted>{hidden ? t("giveaways.form.show") : t("giveaways.form.hide")}</AppText>
            </Pressable>
          ) : null}
        </View>
        {hidden ? (
          <AppText variant="helper" soft isRTL={isRTL}>{t("giveaways.form.hidden")}</AppText>
        ) : (
          <>
            <TextInput
              value={text}
              onChangeText={(v) => set(ef.keys, { text: v })}
              onFocus={() => onFocusStage(stage)}
              placeholder={placeholder || t("giveaways.form.default")}
              placeholderTextColor={theme.colors.fieldPlaceholder}
              multiline={f.multiline}
              style={[styles.input, f.multiline && styles.inputMulti, fieldRtl ? styles.rtlInput : styles.ltrInput, (tooLong || blank) && styles.inputBad]}
              accessibilityLabel={label}
              accessibilityHint={placeholder ? `${t("giveaways.form.default")}: ${placeholder}` : undefined}
            />
            <View style={[styles.fieldFoot, rowFlipFor(isRTL) && styles.rowRtl]}>
              <AppText variant="helper" color={tooLong || blank ? theme.colors.error : theme.colors.textSoft} isRTL={isRTL} style={{ flex: 1 }}>
                {tooLong
                  ? fill(t("giveaways.form.tooLong"), { max: f.maxLength })
                  : blank
                    ? t("giveaways.form.blank")
                    : f.placeholders.length
                      ? fill(t("giveaways.form.placeholders"), { placeholders: f.placeholders.map((p) => `{${p}}`).join(" ") })
                      : ""}
              </AppText>
              {text ? (
                <Pressable onPress={() => set(ef.keys, { text: null })} hitSlop={8} accessibilityRole="button">
                  <AppText variant="tab" muted>{t("giveaways.form.useDefault")}</AppText>
                </Pressable>
              ) : null}
              <AppText variant="caption" soft style={styles.counter}>{fill(t("giveaways.form.chars"), { n, max: f.maxLength })}</AppText>
            </View>
          </>
        )}
      </View>
    );
  };

  return (
    <View style={styles.wrap}>
      <AppText variant="headline" isRTL={isRTL}>{t("giveaways.form.content")}</AppText>
      <AppText variant="secondary" muted isRTL={isRTL}>{t("giveaways.form.contentHint")}</AppText>
      {GROUPS.map((g) => (
        <View key={g.id} style={styles.group}>
          <AppText variant="caption" soft isRTL={isRTL} style={styles.groupTitle}>{t(`giveaways.group.${g.id}`)}</AppText>
          {g.fields.map((f) => field(f, g.stage))}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: theme.spacing.sm },
  rowRtl: { flexDirection: "row-reverse" },
  field: { gap: 6 },
  fieldHidden: { opacity: 0.75 },
  fieldHead: { flexDirection: "row", alignItems: "center", gap: theme.spacing.xs },
  fieldFoot: { flexDirection: "row", alignItems: "center", gap: theme.spacing.sm },
  chip: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10, minHeight: 32, borderRadius: theme.radius.full, backgroundColor: theme.colors.surfaceElevated },
  input: {
    minHeight: theme.controls.inputHeight,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.fieldBg,
    color: theme.colors.fieldText,
    fontSize: 16,
    borderWidth: 1,
    borderColor: theme.colors.borderInput,
  },
  inputMulti: { minHeight: 84, textAlignVertical: "top" },
  inputBad: { borderColor: theme.colors.error },
  rtlInput: { textAlign: "right", writingDirection: "rtl" },
  ltrInput: { textAlign: "left", writingDirection: "ltr" },
  counter: { fontVariant: ["tabular-nums"] },
  group: { gap: theme.spacing.sm, paddingTop: theme.spacing.sm },
  groupTitle: { textTransform: "uppercase", letterSpacing: 0.6 },
});
