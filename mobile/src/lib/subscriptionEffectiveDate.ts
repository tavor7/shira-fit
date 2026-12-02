/**
 * "When does the change apply?" choices for a subscription change, and the recommended one (owner decision D2):
 * within the first seven days of the current billing period, its start; after that, the next charge. Periods are the
 * server's own billing-period rows (already shifted by freezes), never the calendar month. A date before the current
 * version's start is rejected by the server, so such a choice is offered as unavailable and never preselected.
 */
export type EffectiveDateChoiceId = "periodStart" | "today" | "nextCharge" | "subscriptionStart";

export type EffectiveDateChoice = { id: EffectiveDateChoiceId; date: string; available: boolean };

export type EffectiveDateReason =
  | { key: "reasonPeriodStart" | "reasonNextCharge"; date: string }
  | { key: "reasonScheduled" }
  | { key: "reasonEarliest"; date: string };

export type EffectiveDatePlan = {
  choices: EffectiveDateChoice[];
  /** The recommended choice, or null when the recommendation is a custom date (`defaultDate`). */
  defaultId: EffectiveDateChoiceId | null;
  defaultDate: string;
  reason: EffectiveDateReason;
  /** The earliest date the server accepts (the current version's start). */
  minDate: string;
  currentPeriod: { start: string; end: string } | null;
};

export type EffectiveDateInput = {
  todayIso: string;
  billingPeriods: { period_start: string; period_end: string }[];
  nextBillingDate: string | null;
  currentVersionEffectiveFrom: string;
  planStartDate: string;
};

const FIRST_DAYS_WINDOW = 7;

function daysBetween(fromIso: string, toIso: string): number {
  const a = Date.UTC(+fromIso.slice(0, 4), +fromIso.slice(5, 7) - 1, +fromIso.slice(8, 10));
  const b = Date.UTC(+toIso.slice(0, 4), +toIso.slice(5, 7) - 1, +toIso.slice(8, 10));
  return Math.round((b - a) / 86400000);
}

export function planEffectiveDate(input: EffectiveDateInput): EffectiveDatePlan {
  const { todayIso, billingPeriods, nextBillingDate, currentVersionEffectiveFrom: minDate, planStartDate } = input;
  const current = billingPeriods.find((p) => p.period_start <= todayIso && todayIso < p.period_end) ?? null;
  const ok = (d: string) => d >= minDate;
  const choices: EffectiveDateChoice[] = [];

  if (!current && planStartDate > todayIso) {
    const start = planStartDate >= minDate ? planStartDate : minDate;
    choices.push({ id: "subscriptionStart", date: start, available: true });
    return {
      choices,
      defaultId: "subscriptionStart",
      defaultDate: start,
      reason: { key: "reasonScheduled" },
      minDate,
      currentPeriod: null,
    };
  }

  if (current) choices.push({ id: "periodStart", date: current.period_start, available: ok(current.period_start) });
  if (!current || current.period_start !== todayIso) choices.push({ id: "today", date: todayIso, available: ok(todayIso) });
  if (nextBillingDate && nextBillingDate > todayIso) {
    choices.push({ id: "nextCharge", date: nextBillingDate, available: ok(nextBillingDate) });
  }

  const byId = (id: EffectiveDateChoiceId) => choices.find((c) => c.id === id);
  let wanted: EffectiveDateChoice | undefined;
  let reason: EffectiveDateReason;
  if (current && daysBetween(current.period_start, todayIso) < FIRST_DAYS_WINDOW) {
    wanted = byId("periodStart");
    reason = { key: "reasonPeriodStart", date: current.period_start };
  } else {
    wanted = byId("nextCharge") ?? byId("today");
    reason = current ? { key: "reasonNextCharge", date: current.period_start } : { key: "reasonEarliest", date: minDate };
  }

  if (wanted && wanted.available) {
    return { choices, defaultId: wanted.id, defaultDate: wanted.date, reason, minDate, currentPeriod: current && { start: current.period_start, end: current.period_end } };
  }
  // The recommendation is before a change that is already saved: the earliest valid date instead, said plainly.
  return {
    choices,
    defaultId: choices.find((c) => c.available && c.date === minDate)?.id ?? null,
    defaultDate: minDate,
    reason: { key: "reasonEarliest", date: minDate },
    minDate,
    currentPeriod: current && { start: current.period_start, end: current.period_end },
  };
}

/** True when a date falls strictly inside a billing period, so that period's charge is split by days. */
export function splitsBillingPeriod(plan: EffectiveDatePlan, dateIso: string, nextBillingDate: string | null): boolean {
  if (!plan.currentPeriod) return false;
  return dateIso !== plan.currentPeriod.start && dateIso !== nextBillingDate && dateIso !== plan.currentPeriod.end;
}
