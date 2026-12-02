import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { theme } from "../../theme";
import { useI18n } from "../../context/I18nContext";
import { SegmentedChoice } from "../SegmentedChoice";
import { AllowancesEditor } from "./AllowancesEditor";
import { isUnlimited, SUBSCRIPTION_TIERS, UNLIMITED, type WeeklyLimits } from "../../lib/subscriptions";
import { rowFlipFor } from "../../lib/layoutDirection";

// Zero ("not included") stays available under "Other"; six options fit a 320px screen.
const QUICK_COUNTS = ["1", "2", "3", "4"] as const;
const UNLIMITED_CHOICE = "unlimited";
const NON_GROUP_TIERS = SUBSCRIPTION_TIERS.filter((t) => t !== "group");

/**
 * Group sessions first (owner decision D10): quick counts for the common case, "Other" for any count, "∞" for unlimited
 * (D8), and the six smaller session sizes behind "More session types". The value always carries all seven tiers, so a
 * hidden tier is never reset, and the section opens by itself whenever a non-group tier is in use.
 */
export function WeeklySessionsPicker({ value, onChange }: { value: WeeklyLimits; onChange: (next: WeeklyLimits) => void }) {
  const { t, isRTL } = useI18n();
  const group = value.group ?? 0;
  const groupUnlimited = isUnlimited(group);
  const usesOtherTiers = NON_GROUP_TIERS.some((tier) => (value[tier] ?? 0) !== 0);
  const [moreOpen, setMoreOpen] = useState(usesOtherTiers);
  const [customOpen, setCustomOpen] = useState(group > 4 || group === 0);
  const showMore = moreOpen || usesOtherTiers;
  const showCustom = !groupUnlimited && (customOpen || group > 4 || group === 0);
  const selected = groupUnlimited ? UNLIMITED_CHOICE : showCustom ? null : String(group);

  return (
    <View style={styles.wrap}>
      <Text style={[styles.question, isRTL && styles.rtl]}>{t("subscriptions.sessions.groupQuestion")}</Text>
      <SegmentedChoice<string>
        options={[
          ...QUICK_COUNTS.map((n) => ({ value: n, label: n })),
          { value: UNLIMITED_CHOICE, label: "∞" },
        ]}
        value={selected}
        onChange={(v) => {
          if (v === UNLIMITED_CHOICE) {
            setCustomOpen(false);
            onChange({ ...value, group: UNLIMITED });
            return;
          }
          setCustomOpen(false);
          onChange({ ...value, group: Number(v) });
        }}
        isRTL={isRTL}
        accessibilityLabel={t("subscriptions.sessions.groupQuestion")}
      />
      {!showCustom ? (
        <Pressable
          onPress={() => {
            setCustomOpen(true);
            if (groupUnlimited) onChange({ ...value, group: 5 });
          }}
          style={({ pressed }) => [styles.otherLink, pressed && { opacity: 0.8 }]}
          accessibilityRole="button"
        >
          <Text style={[styles.otherText, isRTL && styles.rtl]}>{t("subscriptions.sessions.otherNumber")}</Text>
        </Pressable>
      ) : null}
      {groupUnlimited ? <Text style={[styles.note, isRTL && styles.rtl]}>{t("subscriptions.sessions.groupUnlimitedHint")}</Text> : null}
      {showCustom ? <AllowancesEditor value={value} onChange={onChange} label="" tiers={["group"]} /> : null}

      <Pressable
        onPress={() => setMoreOpen((o) => !o)}
        disabled={usesOtherTiers}
        style={({ pressed }) => [styles.moreToggle, rowFlipFor(isRTL) && styles.rowRtl, pressed && { opacity: 0.8 }]}
        accessibilityRole="button"
        accessibilityState={{ expanded: showMore }}
      >
        <Text style={[styles.moreTitle, isRTL && styles.rtl]}>
          {showMore && !usesOtherTiers ? t("subscriptions.sessions.hideMoreTiers") : t("subscriptions.sessions.moreTiers")}
        </Text>
        {!showMore ? <Text style={[styles.moreHint, isRTL && styles.rtl]}>{t("subscriptions.sessions.moreTiersHint")}</Text> : null}
      </Pressable>
      {showMore ? <AllowancesEditor value={value} onChange={onChange} label="" tiers={NON_GROUP_TIERS} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: theme.spacing.sm },
  question: { fontSize: 14, fontWeight: "700", color: theme.colors.text },
  otherLink: { alignSelf: "flex-start", minHeight: 36, justifyContent: "center" },
  otherText: { fontSize: 13, fontWeight: "700", color: theme.colors.textMuted, textDecorationLine: "underline" },
  note: { fontSize: 12, fontWeight: "600", color: theme.colors.textMuted },
  moreToggle: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", gap: 8, minHeight: theme.controls.minTouch, paddingVertical: 8 },
  rowRtl: { flexDirection: "row-reverse" },
  moreTitle: { fontSize: 13, fontWeight: "800", color: theme.colors.cta, textDecorationLine: "underline" },
  moreHint: { fontSize: 12, fontWeight: "600", color: theme.colors.textSoft, flexShrink: 1 },
  rtl: { textAlign: "right", writingDirection: "rtl" },
});
