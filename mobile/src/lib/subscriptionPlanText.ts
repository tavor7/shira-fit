import { isUnlimited, SUBSCRIPTION_TIERS, tierLabelKey, type WeeklyLimits } from "./subscriptions";
import { pluralKey } from "./pluralKey";

/**
 * A plan's sessions per week in words, group first: "2 group sessions a week", "Unlimited group sessions",
 * then any other session size ("Personal session (1): 1 a week").
 */
export function weeklySessionsText(limits: WeeklyLimits, t: (k: string) => string): string[] {
  const lines: string[] = [];
  const group = limits.group ?? 0;
  if (isUnlimited(group)) lines.push(t("subscriptions.plan.groupUnlimited"));
  else if (group > 0) lines.push(pluralKey(t, "subscriptions.plan.groupPerWeek", group).replace("{n}", String(group)));
  for (const tier of SUBSCRIPTION_TIERS) {
    if (tier === "group") continue;
    const v = limits[tier] ?? 0;
    if (isUnlimited(v)) lines.push(t("subscriptions.plan.otherTierUnlimited").replace("{tier}", t(tierLabelKey(tier))));
    else if (v > 0) lines.push(t("subscriptions.plan.otherTier").replace("{tier}", t(tierLabelKey(tier))).replace("{n}", String(v)));
  }
  if (!lines.length) lines.push(t("subscriptions.notIncluded"));
  return lines;
}
