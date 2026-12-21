/**
 * Presentation text editor. Each field shows the default (in the presentation language) as its placeholder; typing
 * replaces it, "Use default" clears it, and optional elements can be hidden. The essentials are always visible; every
 * other text is under "All texts", grouped by presentation screen. Focusing a field shows its screen in the preview.
 */
import { useState } from "react";
import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { theme } from "../../theme";
import { useI18n } from "../../context/I18nContext";
import { AppText } from "../AppText";
import { AppIcon } from "../AppIcon";
import { AnimatedOptionExpand } from "../AnimatedOptionExpand";
import { rowFlipFor } from "../../lib/layoutDirection";
import {
  charCount,
  CONTENT_FIELDS,
  DEFAULT_TEXT,
  ESSENTIAL_FIELDS,
  fillPlaceholders,
  type ContentFieldDef,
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

const STAGE_ORDER: ContentStage[] = ["notification", "countdown", "intro", "reveal"];

function fill(s: string, params: Record<string, string | number>) {
  return Object.entries(params).reduce((acc, [k, v]) => acc.split(`{${k}}`).join(String(v)), s);
}

export function ContentEditor({ content, onChange, language, title, prize, count, onFocusStage }: Props) {
  const { t, isRTL } = useI18n();
  const [open, setOpen] = useState(false);
  const set = (key: ContentFieldKey, patch: { text?: string | null; hidden?: boolean }) =>
    onChange({ ...content, [key]: { ...content[key], ...patch } });

  const field = (f: ContentFieldDef) => {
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
          <AppText variant="label" muted isRTL={isRTL} style={{ flex: 1 }}>{t(`giveaways.field.${f.key}`)}</AppText>
          {f.hideable ? (
            <Pressable
              onPress={() => set(f.key, { hidden: !hidden })}
              hitSlop={8}
              style={styles.chip}
              accessibilityRole="switch"
              accessibilityState={{ checked: !hidden }}
              accessibilityLabel={`${t(`giveaways.field.${f.key}`)}: ${hidden ? t("giveaways.form.hidden") : t("giveaways.form.show")}`}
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
              onChangeText={(v) => set(f.key, { text: v })}
              onFocus={() => onFocusStage(f.stage)}
              placeholder={placeholder || t("giveaways.form.default")}
              placeholderTextColor={theme.colors.fieldPlaceholder}
              multiline={f.multiline}
              style={[styles.input, f.multiline && styles.inputMulti, fieldRtl ? styles.rtlInput : styles.ltrInput, (tooLong || blank) && styles.inputBad]}
              accessibilityLabel={t(`giveaways.field.${f.key}`)}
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
                <Pressable onPress={() => set(f.key, { text: null })} hitSlop={8} accessibilityRole="button">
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

  const essentials = CONTENT_FIELDS.filter((f) => ESSENTIAL_FIELDS.includes(f.key));
  const rest = CONTENT_FIELDS.filter((f) => !ESSENTIAL_FIELDS.includes(f.key));

  return (
    <View style={styles.wrap}>
      <AppText variant="headline" isRTL={isRTL}>{t("giveaways.form.content")}</AppText>
      <AppText variant="secondary" muted isRTL={isRTL}>{t("giveaways.form.contentHint")}</AppText>
      {essentials.map(field)}
      <Pressable onPress={() => setOpen((v) => !v)} style={[styles.advanced, rowFlipFor(isRTL) && styles.rowRtl]} accessibilityRole="button" accessibilityState={{ expanded: open }}>
        <View style={{ flex: 1 }}>
          <AppText variant="title" isRTL={isRTL}>{t("giveaways.form.advanced")}</AppText>
          <AppText variant="caption" muted isRTL={isRTL}>{t("giveaways.form.advancedHint")}</AppText>
        </View>
        <AppIcon name={open ? "chevron-up" : "chevron-down"} size="md" color={theme.colors.textMuted} />
      </Pressable>
      <AnimatedOptionExpand open={open}>
        <View style={styles.wrap}>
          {STAGE_ORDER.map((stage) => {
            const fields = rest.filter((f) => f.stage === stage);
            if (!fields.length) return null;
            return (
              <View key={stage} style={styles.group}>
                <AppText variant="caption" soft isRTL={isRTL} style={styles.groupTitle}>{t(`giveaways.stageName.${stage}`)}</AppText>
                {fields.map(field)}
              </View>
            );
          })}
        </View>
      </AnimatedOptionExpand>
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
  advanced: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing.sm,
    padding: theme.spacing.sm,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.borderMuted,
    minHeight: theme.controls.minTouch,
  },
  group: { gap: theme.spacing.sm, paddingTop: theme.spacing.xs },
  groupTitle: { textTransform: "uppercase", letterSpacing: 0.6 },
});
