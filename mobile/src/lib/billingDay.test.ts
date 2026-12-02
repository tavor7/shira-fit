import { billingDaySwitchOptions, nextBillingDayAfter } from "./billingDay";

describe("nextBillingDayAfter", () => {
  it("clamps to the month's last day like the server", () => {
    expect(nextBillingDayAfter(31, "2027-01-30")).toBe("2027-01-31");
    expect(nextBillingDayAfter(31, "2027-01-31")).toBe("2027-02-28");
    expect(nextBillingDayAfter(29, "2028-01-29")).toBe("2028-02-29");
    expect(nextBillingDayAfter(30, "2027-02-28")).toBe("2027-03-30");
    expect(nextBillingDayAfter(1, "2026-12-31")).toBe("2027-01-01");
  });
});

describe("billingDaySwitchOptions", () => {
  it("Yuval: from the 29th to the 1st offers Dec 1 (inside the period) and Jan 1", () => {
    expect(billingDaySwitchOptions(1, { start: "2026-11-29", end: "2026-12-29" })).toEqual([
      { date: "2026-12-01", insideCurrentPeriod: true },
      { date: "2027-01-01", insideCurrentPeriod: false },
    ]);
  });
  it("a day equal to the period end offers only that date", () => {
    expect(billingDaySwitchOptions(29, { start: "2026-11-01", end: "2026-12-01" })).toEqual([
      { date: "2026-11-29", insideCurrentPeriod: true },
      { date: "2026-12-29", insideCurrentPeriod: false },
    ]);
  });
});
