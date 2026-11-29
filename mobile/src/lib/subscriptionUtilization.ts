import { addDaysToISODate } from "./sessionTime";
import type { SubscriptionListRow, SubscriptionOverviewBreakdownRow, SubscriptionWeekUtilization } from "./subscriptions";

export type UtilizationLegendKey = "used" | "unmarked" | "reserved" | "remaining" | "unused";

export type UtilizationViewModel = {
  /** Sessions holding allowance: used + unmarked + reserved. */
  occupied: number;
  available: number;
  /** Rounded share of `available`, not clamped: over-allocation must stay visible. */
  occupiedPct: number;
  /** Widths of the bar's parts in percent. Always sums to at most 100, whatever the data says. */
  bar: { used: number; unmarked: number; reserved: number };
  legend: { key: UtilizationLegendKey; value: number }[];
  empty: boolean;
};

function pct(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}

/**
 * Display shaping only: every number comes from manager_subscription_week_utilization. In a closed week nothing can still
 * happen, so "remaining" reads as "unused". An ended session with no attendance recorded keeps its own entry and is never
 * presented as attended.
 */
export function buildUtilizationViewModel(u: SubscriptionWeekUtilization): UtilizationViewModel {
  const occupied = u.used + u.unmarked + u.reserved;
  const scale = Math.max(u.available, occupied);
  const legend: UtilizationViewModel["legend"] = [];
  if (u.mode !== "future" || u.used > 0) legend.push({ key: "used", value: u.used });
  if (u.unmarked > 0) legend.push({ key: "unmarked", value: u.unmarked });
  if (u.mode !== "closed") legend.push({ key: "reserved", value: u.reserved });
  legend.push({ key: u.mode === "closed" ? "unused" : "remaining", value: u.remaining });
  return {
    occupied,
    available: u.available,
    occupiedPct: pct(occupied, u.available),
    bar: {
      used: scale > 0 ? (u.used / scale) * 100 : 0,
      unmarked: scale > 0 ? (u.unmarked / scale) * 100 : 0,
      reserved: scale > 0 ? (u.reserved / scale) * 100 : 0,
    },
    legend,
    empty: u.available === 0 && occupied === 0,
  };
}

export type OverviewAttentionItem = { key: string; count: number; amountIls?: number };

/** At most what a manager should act on, in order of consequence. Nothing is shown when nothing needs attention. */
export function buildOverviewAttention(input: {
  overAllocated: number;
  openBalanceCount: number;
  openBalanceIls: number;
  chargesNext7Count: number;
  chargesNext7Ils: number;
  endingNext14Count: number;
  pendingCorrections: number;
  awaitingAccounting: number;
}): OverviewAttentionItem[] {
  const out: OverviewAttentionItem[] = [];
  if (input.overAllocated > 0) out.push({ key: "overAllocated", count: input.overAllocated });
  if (input.pendingCorrections > 0) out.push({ key: "pendingCorrections", count: input.pendingCorrections });
  if (input.awaitingAccounting > 0) out.push({ key: "awaitingAccounting", count: input.awaitingAccounting });
  if (input.openBalanceCount > 0) out.push({ key: "openBalance", count: input.openBalanceCount, amountIls: input.openBalanceIls });
  if (input.chargesNext7Count > 0) out.push({ key: "chargesSoon", count: input.chargesNext7Count, amountIls: input.chargesNext7Ils });
  if (input.endingNext14Count > 0) out.push({ key: "endingSoon", count: input.endingNext14Count });
  return out;
}

export type OverviewAccountItem = { subscriptionId: string; name: string; date: string | null; amountIls: number | null; isDeleted: boolean };

/**
 * Who is behind a "Needs attention" count. Each selection mirrors the filter manager_subscription_overview_stats counts
 * with, so the list always matches the number on the row it opens from.
 */
export function selectChargesSoon(rows: SubscriptionListRow[], todayIso: string): OverviewAccountItem[] {
  const until = addDaysToISODate(todayIso, 7);
  return rows
    .filter((r) => r.next_billing_date != null && r.next_billing_date >= todayIso && r.next_billing_date <= until)
    .sort((a, b) => (a.next_billing_date as string).localeCompare(b.next_billing_date as string))
    .map((r) => ({ subscriptionId: r.subscription_id, name: r.payee_display_name, date: r.next_billing_date, amountIls: r.monthly_price_ils, isDeleted: false }));
}

export function selectEndingSoon(rows: SubscriptionListRow[], todayIso: string): OverviewAccountItem[] {
  const until = addDaysToISODate(todayIso, 14);
  return rows
    .filter(
      (r) =>
        (r.display_status === "active" || r.display_status === "frozen") &&
        r.effective_plan_end_date != null &&
        r.effective_plan_end_date >= todayIso &&
        r.effective_plan_end_date <= until
    )
    .sort((a, b) => (a.effective_plan_end_date as string).localeCompare(b.effective_plan_end_date as string))
    .map((r) => ({ subscriptionId: r.subscription_id, name: r.payee_display_name, date: r.effective_plan_end_date, amountIls: null, isDeleted: false }));
}

export function selectOpenBalances(rows: SubscriptionOverviewBreakdownRow[]): OverviewAccountItem[] {
  return rows
    .filter((r) => r.outstanding_ils > 0)
    .sort((a, b) => b.outstanding_ils - a.outstanding_ils)
    .map((r) => ({ subscriptionId: r.subscription_id, name: r.payee_display_name, date: null, amountIls: r.outstanding_ils, isDeleted: r.is_deleted }));
}
