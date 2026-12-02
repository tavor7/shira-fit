/**
 * Calendar helpers for the billing day (1–31). Same rule as the server's subscription_next_anchor_after: a day past the
 * end of a month falls on that month's last day. Only offers dates; every amount comes from the server's preview.
 */
function lastDayOfMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function iso(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** The first date strictly after `fromIso` that falls on `day`. */
export function nextBillingDayAfter(day: number, fromIso: string): string {
  const y = +fromIso.slice(0, 4);
  const m = +fromIso.slice(5, 7);
  const inMonth = iso(y, m, Math.min(day, lastDayOfMonth(y, m)));
  if (inMonth > fromIso) return inMonth;
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return iso(ny, nm, Math.min(day, lastDayOfMonth(ny, nm)));
}

function dayBefore(isoDate: string): string {
  const d = new Date(`${isoDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Switch dates the server accepts for a new billing day: the first such day inside the current period (if any), and the
 * first one on or after the period's end.
 */
export function billingDaySwitchOptions(day: number, period: { start: string; end: string }): { date: string; insideCurrentPeriod: boolean }[] {
  const out: { date: string; insideCurrentPeriod: boolean }[] = [];
  const first = nextBillingDayAfter(day, period.start);
  if (first < period.end) out.push({ date: first, insideCurrentPeriod: true });
  const after = nextBillingDayAfter(day, dayBefore(period.end));
  if (!out.some((o) => o.date === after)) out.push({ date: after, insideCurrentPeriod: false });
  return out;
}
