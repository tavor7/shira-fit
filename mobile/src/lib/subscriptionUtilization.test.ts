import { buildOverviewAttention, buildUtilizationViewModel, selectChargesSoon, selectEndingSoon, selectOpenBalances } from "./subscriptionUtilization";
import type { SubscriptionListRow, SubscriptionOverviewBreakdownRow, SubscriptionWeekUtilization } from "./subscriptions";

function week(p: Partial<SubscriptionWeekUtilization>): SubscriptionWeekUtilization {
  return {
    ok: true, week_start: "2026-11-01", week_end: "2026-11-07", mode: "current", available: 0, used: 0, attended: 0, penalty: 0,
    unmarked: 0, reserved: 0, remaining: 0, over_allocated: 0, released: 0, extra_regular_price: 0, rows: [], ...p,
  };
}

describe("buildUtilizationViewModel", () => {
  it("adds used, unmarked and reserved into the headline, and keeps used apart", () => {
    const vm = buildUtilizationViewModel(week({ available: 20, used: 5, unmarked: 4, reserved: 8, remaining: 3 }));
    expect(vm.occupied).toBe(17);
    expect(vm.occupiedPct).toBe(85);
    expect(vm.legend.map((l) => [l.key, l.value])).toEqual([["used", 5], ["unmarked", 4], ["reserved", 8], ["remaining", 3]]);
  });

  it("calls what is left in a closed week unused, and shows no reservations", () => {
    const vm = buildUtilizationViewModel(week({ mode: "closed", available: 13, used: 8, remaining: 5 }));
    expect(vm.legend.map((l) => l.key)).toEqual(["used", "unused"]);
  });

  it("does not show a used figure for a future week", () => {
    const vm = buildUtilizationViewModel(week({ mode: "future", available: 22, reserved: 4, remaining: 18 }));
    expect(vm.legend.map((l) => l.key)).toEqual(["reserved", "remaining"]);
  });

  it("never lets the bar overflow, while the percentage still shows over-allocation", () => {
    const vm = buildUtilizationViewModel(week({ available: 2, used: 2, reserved: 1, over_allocated: 1 }));
    expect(vm.occupiedPct).toBe(150);
    expect(vm.bar.used + vm.bar.unmarked + vm.bar.reserved).toBeCloseTo(100);
  });

  it("reports an empty week", () => {
    expect(buildUtilizationViewModel(week({})).empty).toBe(true);
  });
});

describe("buildOverviewAttention", () => {
  const none = { overAllocated: 0, openBalanceCount: 0, openBalanceIls: 0, chargesNext7Count: 0, chargesNext7Ils: 0, endingNext14Count: 0, pendingCorrections: 0, awaitingAccounting: 0 };
  it("is empty when nothing needs attention", () => {
    expect(buildOverviewAttention(none)).toEqual([]);
  });
  it("keeps an unresolved correction visible, ahead of routine items", () => {
    const items = buildOverviewAttention({ ...none, pendingCorrections: 2, chargesNext7Count: 1, chargesNext7Ils: 360 });
    expect(items.map((i) => i.key)).toEqual(["pendingCorrections", "chargesSoon"]);
    expect(buildOverviewAttention({ ...none, pendingCorrections: 1, awaitingAccounting: 1 }).map((i) => i.key)).toEqual(["pendingCorrections", "awaitingAccounting"]);
  });
  it("puts an integrity problem first", () => {
    const items = buildOverviewAttention({ ...none, overAllocated: 1, openBalanceCount: 2, openBalanceIls: 720 });
    expect(items.map((i) => i.key)).toEqual(["overAllocated", "openBalance"]);
  });
});

function sub(p: Partial<SubscriptionListRow>): SubscriptionListRow {
  return {
    subscription_id: "s", payee_id: "p", payee_is_manual: false, payee_display_name: "Dana", version_id: "v", display_status: "active",
    monthly_price_ils: 360, anchor_day: 1, plan_start_date: "2026-01-01", plan_end_date: null, effective_plan_end_date: null,
    has_no_end_date: true, next_billing_date: null, is_frozen: false, current_weekly_limits: {}, ...p,
  } as SubscriptionListRow;
}

describe("attention lists", () => {
  const today = "2026-11-29";
  it("lists charges from today through seven days ahead, soonest first", () => {
    const items = selectChargesSoon(
      [
        sub({ subscription_id: "late", next_billing_date: "2026-12-06" }),
        sub({ subscription_id: "out", next_billing_date: "2026-12-07" }),
        sub({ subscription_id: "past", next_billing_date: "2026-11-28" }),
        sub({ subscription_id: "today", next_billing_date: today, monthly_price_ils: 450 }),
        sub({ subscription_id: "none" }),
      ],
      today
    );
    expect(items.map((i) => [i.subscriptionId, i.amountIls])).toEqual([["today", 450], ["late", 360]]);
  });
  it("lists only running subscriptions ending within fourteen days", () => {
    const items = selectEndingSoon(
      [
        sub({ subscription_id: "a", effective_plan_end_date: "2026-12-13" }),
        sub({ subscription_id: "f", display_status: "frozen", effective_plan_end_date: "2026-12-01" }),
        sub({ subscription_id: "sched", display_status: "scheduled", effective_plan_end_date: "2026-12-01" }),
        sub({ subscription_id: "far", effective_plan_end_date: "2026-12-14" }),
      ],
      today
    );
    expect(items.map((i) => i.subscriptionId)).toEqual(["f", "a"]);
  });
  it("lists open balances, largest first, including deleted subscriptions that still owe", () => {
    const row = (id: string, outstanding: number, deleted = false) =>
      ({ subscription_id: id, payee_display_name: id, outstanding_ils: outstanding, is_deleted: deleted }) as SubscriptionOverviewBreakdownRow;
    const items = selectOpenBalances([row("a", 360), row("b", 0), row("c", -50), row("d", 720, true)]);
    expect(items.map((i) => [i.subscriptionId, i.isDeleted])).toEqual([["d", true], ["a", false]]);
  });
});
