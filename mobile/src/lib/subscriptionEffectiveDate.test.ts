import { planEffectiveDate, splitsBillingPeriod } from "./subscriptionEffectiveDate";

const periods = (...p: [string, string][]) => p.map(([period_start, period_end]) => ({ period_start, period_end }));

describe("planEffectiveDate", () => {
  it("Yuli: day 2 of a period starting on the 1st recommends the period start", () => {
    const plan = planEffectiveDate({
      todayIso: "2026-12-02",
      billingPeriods: periods(["2026-11-01", "2026-12-01"], ["2026-12-01", "2027-01-01"]),
      nextBillingDate: "2027-01-01",
      currentVersionEffectiveFrom: "2026-12-01",
      planStartDate: "2026-11-01",
    });
    expect(plan.defaultId).toBe("periodStart");
    expect(plan.defaultDate).toBe("2026-12-01");
    expect(plan.reason).toEqual({ key: "reasonPeriodStart", date: "2026-12-01" });
    expect(plan.choices.map((c) => c.id)).toEqual(["periodStart", "today", "nextCharge"]);
  });

  it("Yuval: billing on the 29th, day 4 recommends Nov 29, not the calendar month", () => {
    const plan = planEffectiveDate({
      todayIso: "2026-12-02",
      billingPeriods: periods(["2026-10-29", "2026-11-29"], ["2026-11-29", "2026-12-29"]),
      nextBillingDate: "2026-12-29",
      currentVersionEffectiveFrom: "2026-10-29",
      planStartDate: "2026-10-29",
    });
    expect(plan.defaultDate).toBe("2026-11-29");
    expect(splitsBillingPeriod(plan, "2026-12-01", "2026-12-29")).toBe(true);
    expect(splitsBillingPeriod(plan, "2026-11-29", "2026-12-29")).toBe(false);
  });

  it("after the first seven days recommends the next charge", () => {
    const plan = planEffectiveDate({
      todayIso: "2026-12-02",
      billingPeriods: periods(["2026-11-23", "2026-12-23"]),
      nextBillingDate: "2026-12-23",
      currentVersionEffectiveFrom: "2026-10-23",
      planStartDate: "2026-10-23",
    });
    expect(plan.defaultId).toBe("nextCharge");
    expect(plan.reason).toEqual({ key: "reasonNextCharge", date: "2026-11-23" });
  });

  it("day 7 of the period still recommends the period start; day 8 does not", () => {
    const base = { billingPeriods: periods(["2026-12-01", "2027-01-01"]), nextBillingDate: "2027-01-01", currentVersionEffectiveFrom: "2026-11-01", planStartDate: "2026-11-01" };
    expect(planEffectiveDate({ ...base, todayIso: "2026-12-07" }).defaultId).toBe("periodStart");
    expect(planEffectiveDate({ ...base, todayIso: "2026-12-08" }).defaultId).toBe("nextCharge");
  });

  it("a saved later change makes the period start unavailable and falls back to the earliest valid date", () => {
    const plan = planEffectiveDate({
      todayIso: "2026-12-02",
      billingPeriods: periods(["2026-11-29", "2026-12-29"]),
      nextBillingDate: "2026-12-29",
      currentVersionEffectiveFrom: "2026-12-01",
      planStartDate: "2026-10-29",
    });
    expect(plan.choices.find((c) => c.id === "periodStart")?.available).toBe(false);
    expect(plan.defaultId).toBeNull();
    expect(plan.defaultDate).toBe("2026-12-01");
    expect(plan.reason).toEqual({ key: "reasonEarliest", date: "2026-12-01" });
  });

  it("a subscription that hasn't started applies from its start date", () => {
    const plan = planEffectiveDate({
      todayIso: "2026-12-02",
      billingPeriods: [],
      nextBillingDate: "2026-12-12",
      currentVersionEffectiveFrom: "2026-12-12",
      planStartDate: "2026-12-12",
    });
    expect(plan.choices).toEqual([{ id: "subscriptionStart", date: "2026-12-12", available: true }]);
    expect(plan.reason).toEqual({ key: "reasonScheduled" });
  });

  it("does not offer 'today' twice when today is the period start", () => {
    const plan = planEffectiveDate({
      todayIso: "2026-12-01",
      billingPeriods: periods(["2026-12-01", "2027-01-01"]),
      nextBillingDate: "2027-01-01",
      currentVersionEffectiveFrom: "2026-11-01",
      planStartDate: "2026-11-01",
    });
    expect(plan.choices.map((c) => c.id)).toEqual(["periodStart", "nextCharge"]);
  });
});
