/**
 * Giveaway time: studio-time entry, server-clock countdowns and the due state.
 *
 * Scheduled times are stored as UTC instants and entered/shown in studio time (Asia/Jerusalem), whatever the phone's
 * zone. Countdowns never count a timer down: they compute "scheduled - server now" on every tick, where server now is
 * the phone clock plus an offset measured against the database (re-measured on launch and on resume), so sleeping,
 * backgrounding, refreshing or a wrong phone clock cannot make a countdown drift or fire early.
 */

export const STUDIO_TZ = "Asia/Jerusalem";

export type CountdownParts = { totalMs: number; days: number; hours: number; minutes: number; seconds: number };

/** Remaining time split for display; negative remaining time reads as zero. Seconds round up so 00:00:00 means due. */
export function countdownParts(remainingMs: number): CountdownParts {
  const totalMs = Math.max(0, remainingMs);
  let s = Math.ceil(totalMs / 1000);
  const days = Math.floor(s / 86400);
  s -= days * 86400;
  const hours = Math.floor(s / 3600);
  s -= hours * 3600;
  const minutes = Math.floor(s / 60);
  s -= minutes * 60;
  return { totalMs, days, hours, minutes, seconds: s };
}

/**
 * Offset to add to Date.now() to get the server's clock, from one round trip: the server time is assumed to have been
 * read halfway between sending and receiving.
 */
export function serverOffsetFrom(sentAtMs: number, receivedAtMs: number, serverNowMs: number): number {
  return Math.round(serverNowMs - (sentAtMs + receivedAtMs) / 2);
}

export type GiveawayTimingState = "immediate" | "upcoming" | "due" | "completed" | "cancelled";

export function timingState(
  g: { status: "scheduled" | "completed" | "cancelled"; scheduled_at: string | null },
  serverNowMs: number
): GiveawayTimingState {
  if (g.status === "completed") return "completed";
  if (g.status === "cancelled") return "cancelled";
  if (!g.scheduled_at) return "immediate";
  return Date.parse(g.scheduled_at) <= serverNowMs ? "due" : "upcoming";
}

/** Milliseconds until the next scheduled giveaway becomes due (for one timer that flips the UI at zero), or null. */
export function msUntilNextDue(list: readonly { status: string; scheduled_at: string | null }[], serverNowMs: number): number | null {
  let best: number | null = null;
  for (const g of list) {
    if (g.status !== "scheduled" || !g.scheduled_at) continue;
    const d = Date.parse(g.scheduled_at) - serverNowMs;
    if (d > 0 && (best == null || d < best)) best = d;
  }
  return best;
}

const partsFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: STUDIO_TZ,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function zoneParts(ms: number): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  const parts = partsFormat.formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return { y: get("year"), mo: get("month"), d: get("day"), h: get("hour") % 24, mi: get("minute"), s: get("second") };
}

/** Studio-time offset from UTC at an instant, in ms (e.g. +2h or +3h). */
function zoneOffsetMs(ms: number): number {
  const p = zoneParts(ms);
  const asUtc = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/**
 * "YYYY-MM-DD" + "HH:MM" in studio time -> UTC ISO string. Handles both DST changes: a wall time that does not exist
 * (spring forward) moves forward by the gap; an ambiguous one (fall back) takes the first occurrence.
 */
export function studioWallTimeToIso(isoDate: string, hhmm: string): string | null {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  const tm = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!dm || !tm) return null;
  const guess = Date.UTC(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), Number(tm[1]), Number(tm[2]));
  const first = guess - zoneOffsetMs(guess);
  const second = guess - zoneOffsetMs(first);
  return new Date(Math.min(first, second)).toISOString();
}

/** UTC instant -> studio-time "YYYY-MM-DD" and "HH:MM" for the date and time pickers. */
export function isoToStudioWallTime(iso: string): { date: string; time: string } {
  const p = zoneParts(Date.parse(iso));
  const pad = (n: number) => String(n).padStart(2, "0");
  return { date: `${p.y}-${pad(p.mo)}-${pad(p.d)}`, time: `${pad(p.h)}:${pad(p.mi)}` };
}

/** Default schedule for a new giveaway: the next whole hour at least 30 minutes away, studio time. */
export function defaultScheduleWallTime(nowMs: number): { date: string; time: string } {
  const t = new Date(nowMs + 30 * 60 * 1000);
  t.setUTCMinutes(0, 0, 0);
  return isoToStudioWallTime(new Date(t.getTime() + 60 * 60 * 1000).toISOString());
}
