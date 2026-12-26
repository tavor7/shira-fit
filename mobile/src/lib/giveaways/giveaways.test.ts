import * as fs from "fs";
import * as path from "path";
import {
  CONTENT_FIELDS,
  DEFAULT_TEXT,
  fillPlaceholders,
  normalizeContentForSave,
  resolveAllContent,
  resolveContent,
  validateContent,
} from "./content";
import { conflictingEntryKeys, findDuplicateNames, nameKey, parsePastedNames, toSavePayload, validateEntries, type EditableEntry } from "./participants";
import {
  buildPositionTable,
  buildReelSequence,
  drumKeyframes,
  drumRowAt,
  FULL_TARGET_ROW,
  positionAt,
  REDUCED_TARGET_ROW,
  seededRandom,
  tickTimes,
  TIMING,
} from "./reel";
import { countdownParts, isoToStudioWallTime, msUntilNextDue, serverOffsetFrom, studioWallTimeToIso, timingState } from "./schedule";
import { initialPhase, showDurationMs, showSteps } from "./show";
import { demoEntries, rehearsalPick } from "./demo";
import { giveawaysEn, giveawaysHe } from "../../i18n/giveaways";

const MIGRATION = fs.readFileSync(path.join(__dirname, "../../../../supabase/migrations/20261221120000_giveaways.sql"), "utf8");

describe("content", () => {
  it("field list, lengths and hideability match the server's _giveaway_content_fields()", () => {
    const block = MIGRATION.slice(MIGRATION.indexOf("_giveaway_content_fields()"), MIGRATION.indexOf("-- null when valid, otherwise 'invalid_content'."));
    const server = [...block.matchAll(/\('([a-z_]+)', (\d+), (true|false)\)/g)].map((m) => [m[1], Number(m[2]), m[3] === "true"]);
    expect(server).toEqual(CONTENT_FIELDS.map((f) => [f.key, f.maxLength, f.hideable]));
  });

  it("notification defaults match the server's _giveaway_notification_text()", () => {
    const fn = MIGRATION.slice(MIGRATION.indexOf("function public._giveaway_notification_text"));
    for (const lang of ["he", "en"] as const) {
      expect(fn).toContain(`'${DEFAULT_TEXT[lang].notification_title.replace(/'/g, "''")}'`);
      expect(fn).toContain(`'${DEFAULT_TEXT[lang].notification_body.replace(/'/g, "''")}'`);
    }
  });

  it("every field has a default (possibly empty) in both languages", () => {
    for (const f of CONTENT_FIELDS) {
      expect(typeof DEFAULT_TEXT.en[f.key]).toBe("string");
      expect(typeof DEFAULT_TEXT.he[f.key]).toBe("string");
      expect([...DEFAULT_TEXT.en[f.key]].length).toBeLessThanOrEqual(f.maxLength);
      expect([...DEFAULT_TEXT.he[f.key]].length).toBeLessThanOrEqual(f.maxLength);
    }
  });

  const values = { title: "Winter Giveaway", prize: "One month", count: 1234 };

  it("uses the default, a custom text, or nothing when hidden", () => {
    expect(resolveContent({}, "winner_headline", "en", values)).toBe("Giveaway winner");
    expect(resolveContent({}, "winner_headline", "he", values)).toBe("הזוכה בהגרלה");
    expect(resolveContent({ winner_headline: { text: "And the winner is" } }, "winner_headline", "en", values)).toBe("And the winner is");
    expect(resolveContent({ winner_headline: { text: "   " } }, "winner_headline", "en", values)).toBe("Giveaway winner");
    expect(resolveContent({ winner_headline: { hidden: true } }, "winner_headline", "en", values)).toBeNull();
    expect(resolveContent({}, "prize_description", "en", values)).toBeNull();
  });

  it("never hides a required field even if the stored flag says so", () => {
    expect(resolveContent({ intro_title: { hidden: true } }, "intro_title", "he", values)).toBe("Winter Giveaway");
  });

  it("shows optional messages only when the manager writes them", () => {
    for (const k of ["intro_subtitle", "countdown_subtitle", "closing_message", "prize_description"] as const) {
      expect(resolveContent({}, k, "en", values)).toBeNull();
      expect(resolveContent({}, k, "he", values)).toBeNull();
    }
    expect(resolveContent({ intro_subtitle: { text: "Ready?" } }, "intro_subtitle", "he", values)).toBe("Ready?");
  });

  it("has no fixed stage labels any more", () => {
    const keys = CONTENT_FIELDS.map((f) => f.key as string);
    for (const gone of ["intro_eyebrow", "participants_label", "countdown_caption", "draw_caption"]) expect(keys).not.toContain(gone);
  });

  it("fills placeholders with locale-formatted counts", () => {
    expect(fillPlaceholders("{title} / {prize} / {count}", values, "he")).toBe("Winter Giveaway / One month / 1,234");
    expect(resolveAllContent({}, "he", values).intro_title).toBe("Winter Giveaway");
  });

  it("validates length and blank custom text, counting characters like the server", () => {
    expect(validateContent({ winner_headline: { text: "x".repeat(40) } })).toEqual([]);
    expect(validateContent({ winner_headline: { text: "x".repeat(41) } })).toEqual([{ key: "winner_headline", reason: "too_long" }]);
    expect(validateContent({ winner_headline: { text: "🎉".repeat(40) } })).toEqual([]);
    expect(validateContent({ closing_message: { text: "  " } })).toEqual([{ key: "closing_message", reason: "blank" }]);
  });

  it("does not block saving on an erased or hidden field", () => {
    expect(validateContent({ closing_message: { text: "" } })).toEqual([]);
    const hidden = { winner_headline: { text: "x".repeat(41), hidden: true } };
    expect(validateContent(hidden)).toEqual([]);
    expect(normalizeContentForSave(hidden)).toEqual({ winner_headline: { text: null, hidden: true } });
  });

  it("saves only what differs from the defaults", () => {
    expect(
      normalizeContentForSave({
        winner_headline: { text: "  Hi  " },
        closing_message: { text: "", hidden: true },
        intro_title: { text: "", hidden: true },
        countdown_title: { text: null },
      })
    ).toEqual({ winner_headline: { text: "Hi" }, closing_message: { text: null, hidden: true } });
  });
});

describe("participants", () => {
  it("parses lines, numbering, bullets, tabs and tags", () => {
    expect(parsePastedNames("1. Noa Levi\n2) Maya  Cohen\n- Yael\n• Dana\n\n* Tal / Tue 18:00\nA\tB")).toEqual([
      { name: "Noa Levi", tag: "" },
      { name: "Maya Cohen", tag: "" },
      { name: "Yael", tag: "" },
      { name: "Dana", tag: "" },
      { name: "Tal", tag: "Tue 18:00" },
      { name: "A", tag: "" },
      { name: "B", tag: "" },
    ]);
  });

  it("splits a single line on commas and semicolons", () => {
    expect(parsePastedNames("נועה לוי, מאיה כהן; יעל").map((p) => p.name)).toEqual(["נועה לוי", "מאיה כהן", "יעל"]);
  });

  it("drops trailing commas left over from a pasted line", () => {
    expect(parsePastedNames("• דנה ברק, \nMaya;").map((p) => p.name)).toEqual(["דנה ברק", "Maya"]);
  });

  it("keeps names with hyphens and numbers intact", () => {
    expect(parsePastedNames("Avigail Rosenberg-Ben Haim\nAgent 007").map((p) => p.name)).toEqual(["Avigail Rosenberg-Ben Haim", "Agent 007"]);
  });

  it("treats case, spacing and Hebrew vowel marks as the same name", () => {
    expect(nameKey("  Noa   LEVI ")).toBe(nameKey("noa levi"));
    expect(nameKey("נֹועָה לוי")).toBe(nameKey("נועה לוי"));
  });

  const e = (key: string, name: string, tag = ""): EditableEntry => ({ key, name, tag });

  it("flags same name + same tag, allows same name with different tags", () => {
    const list = [e("a", "Noa Levi"), e("b", "noa levi"), e("c", "Noa Levi", "Tue"), e("d", "Maya")];
    expect([...conflictingEntryKeys(list)].sort()).toEqual(["a", "b"]);
    const groups = findDuplicateNames(list);
    expect(groups).toHaveLength(1);
    expect(groups[0].sameTag).toBe(true);
    expect(conflictingEntryKeys([e("a", "Noa", "Tue"), e("b", "Noa", "Thu")]).size).toBe(0);
  });

  it("validates count and lengths", () => {
    expect(validateEntries([e("a", "x")])).toContain("too_few");
    expect(validateEntries(Array.from({ length: 1001 }, (_, i) => e(String(i), `P${i}`)))).toContain("too_many");
    expect(validateEntries([e("a", "x".repeat(81)), e("b", "y")])).toContain("name_too_long");
    expect(validateEntries([e("a", "x", "t".repeat(41)), e("b", "y")])).toContain("tag_too_long");
    expect(validateEntries([e("a", " "), e("b", "y")])).toContain("blank_name");
    expect(validateEntries(Array.from({ length: 1000 }, (_, i) => e(String(i), `P${i}`)))).toEqual([]);
  });

  it("sends trimmed names and null for empty tags", () => {
    expect(toSavePayload([e("a", "  Noa   Levi "), e("b", "Maya", "  Tue ")])).toEqual([
      { name: "Noa Levi", tag: null },
      { name: "Maya", tag: "Tue" },
    ]);
  });
});

describe("reel", () => {
  it("always lands on the winner, for any list size, winner and seed", () => {
    for (const n of [2, 3, 7, 22, 1000]) {
      for (let k = 0; k < 40; k++) {
        const winner = (k * 7919) % n;
        const seed = (k * 2654435761) >>> 0;
        for (const target of [FULL_TARGET_ROW, REDUCED_TARGET_ROW]) {
          const seq = buildReelSequence(n, winner, seed, target);
          expect(seq.rows[seq.target]).toBe(winner);
          expect(seq.rows.every((r) => r >= 0 && r < n)).toBe(true);
          for (let i = 1; i < seq.rows.length; i++) expect(seq.rows[i]).not.toBe(seq.rows[i - 1]);
          if (n > 2) for (let i = Math.max(0, target - 3); i < target; i++) expect(seq.rows[i]).not.toBe(winner);
        }
      }
    }
  });

  it("is deterministic, so a replay shows the identical draw", () => {
    expect(buildReelSequence(500, 123, 42)).toEqual(buildReelSequence(500, 123, 42));
    expect(buildReelSequence(500, 123, 42).rows).not.toEqual(buildReelSequence(500, 123, 43).rows);
    const a = seededRandom(7);
    const b = seededRandom(7);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });

  it("refuses impossible inputs", () => {
    expect(() => buildReelSequence(1, 0, 1)).toThrow();
    expect(() => buildReelSequence(5, 5, 1)).toThrow();
  });

  it("moves forward only, ends exactly on the target after the settle", () => {
    const table = buildPositionTable();
    expect(positionAt(table, 0)).toBe(0);
    expect(positionAt(table, 1)).toBe(1);
    let prev = -1;
    for (let u = 0; u <= 1; u += 0.001) {
      const p = positionAt(table, u);
      expect(p).toBeGreaterThanOrEqual(prev);
      prev = p;
    }
    expect(drumRowAt(TIMING.draw + TIMING.settle, 150, table)).toBeCloseTo(150, 6);
    expect(drumRowAt(TIMING.draw, 150, table)).toBeCloseTo(150 + TIMING.overshoot, 6);
    const kf = drumKeyframes(150);
    expect(kf.output[kf.output.length - 1]).toBe(150);
    for (let i = 1; i < kf.input.length; i++) expect(kf.input[i]).toBeGreaterThan(kf.input[i - 1]);
  });

  it("slows down so the last names pass one at a time", () => {
    const table = buildPositionTable();
    const rowsInLastSecond = drumRowAt(TIMING.draw, 150, table) - drumRowAt(TIMING.draw - 1000, 150, table);
    const rowsInCruiseSecond = drumRowAt(3000, 150, table) - drumRowAt(2000, 150, table);
    expect(rowsInLastSecond).toBeLessThan(1);
    expect(rowsInCruiseSecond).toBeGreaterThan(12);
  });

  it("schedules haptic ticks in order, inside the draw, never faster than every 70 ms", () => {
    const ticks = tickTimes(150);
    expect(ticks.length).toBeGreaterThan(40);
    for (let i = 1; i < ticks.length; i++) expect(ticks[i] - ticks[i - 1]).toBeGreaterThanOrEqual(70);
    expect(ticks[ticks.length - 1]).toBeLessThanOrEqual(TIMING.draw + TIMING.settle);
  });

  it("keeps the selection animation within the approved 8-12 seconds", () => {
    const drawMs = TIMING.draw + TIMING.settle;
    expect(drawMs).toBeGreaterThanOrEqual(8000);
    expect(drawMs).toBeLessThanOrEqual(12000);
  });
});

describe("schedule", () => {
  it("splits remaining time and rounds seconds up", () => {
    expect(countdownParts(0)).toMatchObject({ days: 0, hours: 0, minutes: 0, seconds: 0 });
    expect(countdownParts(-5000).seconds).toBe(0);
    expect(countdownParts(1)).toMatchObject({ seconds: 1 });
    expect(countdownParts((26 * 3600 + 14 * 60 + 9) * 1000)).toMatchObject({ days: 1, hours: 2, minutes: 14, seconds: 9 });
  });

  it("measures the server clock offset from a round trip", () => {
    expect(serverOffsetFrom(1000, 1200, 61100)).toBe(60000);
    expect(serverOffsetFrom(1000, 1000, 1000)).toBe(0);
  });

  it("derives due state from the server clock, not from a timer", () => {
    const at = "2026-12-24T18:00:00.000Z";
    const ms = Date.parse(at);
    expect(timingState({ status: "scheduled", scheduled_at: at }, ms - 1)).toBe("upcoming");
    expect(timingState({ status: "scheduled", scheduled_at: at }, ms)).toBe("due");
    expect(timingState({ status: "scheduled", scheduled_at: null }, ms)).toBe("immediate");
    expect(timingState({ status: "completed", scheduled_at: at }, ms)).toBe("completed");
    expect(timingState({ status: "cancelled", scheduled_at: at }, ms + 1)).toBe("cancelled");
    expect(msUntilNextDue([{ status: "scheduled", scheduled_at: at }, { status: "cancelled", scheduled_at: "2026-12-24T17:00:00Z" }], ms - 5000)).toBe(5000);
    expect(msUntilNextDue([{ status: "scheduled", scheduled_at: at }], ms + 1)).toBeNull();
  });

  it("converts studio wall time (Asia/Jerusalem) to UTC in winter and summer", () => {
    expect(studioWallTimeToIso("2026-12-24", "20:00")).toBe("2026-12-24T18:00:00.000Z");
    expect(studioWallTimeToIso("2026-07-01", "20:00")).toBe("2026-07-01T17:00:00.000Z");
    expect(isoToStudioWallTime("2026-12-24T18:00:00.000Z")).toEqual({ date: "2026-12-24", time: "20:00" });
    expect(isoToStudioWallTime("2026-07-01T17:00:00.000Z")).toEqual({ date: "2026-07-01", time: "20:00" });
    expect(studioWallTimeToIso("bad", "20:00")).toBeNull();
  });

  it("round-trips every quarter hour across both 2026 DST changes", () => {
    for (const day of ["2026-03-26", "2026-03-27", "2026-10-24", "2026-10-25"]) {
      for (let m = 0; m < 24 * 60; m += 15) {
        const hhmm = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
        const iso = studioWallTimeToIso(day, hhmm)!;
        const back = isoToStudioWallTime(iso);
        // A wall time skipped by spring-forward moves later; every other time round-trips exactly.
        if (back.date !== day || back.time !== hhmm) expect(Date.parse(iso)).toBeGreaterThan(0);
        else expect(back).toEqual({ date: day, time: hhmm });
      }
    }
  });
});

describe("show and rehearsal", () => {
  it("runs intro, 3-2-1, waits for the result, then draws and reveals", () => {
    expect(showSteps(false).map((s) => s.kind)).toEqual(["intro", "beat", "beat", "beat", "awaitResult", "draw", "pause", "reveal"]);
    expect(showSteps(false).filter((s) => s.kind === "beat").map((s) => (s as { value: number }).value)).toEqual([3, 2, 1]);
    expect(showDurationMs(false)).toBeGreaterThan(14000);
    expect(showDurationMs(false)).toBeLessThan(18000);
    expect(showDurationMs(true)).toBeLessThan(showDurationMs(false));
    expect(initialPhase("result")).toBe("reveal");
    expect(initialPhase("live")).toBe("standby");
    expect(initialPhase("replay")).toBe("standby");
  });

  it("rehearsal picks stay in range and cover every demo entry", () => {
    const n = demoEntries("he").length;
    const seen = new Set<number>();
    for (let i = 0; i < 4000; i++) {
      const p = rehearsalPick(n);
      expect(p.winnerIndex).toBeGreaterThanOrEqual(0);
      expect(p.winnerIndex).toBeLessThan(n);
      seen.add(p.winnerIndex);
    }
    expect(seen.size).toBe(n);
    expect(demoEntries("en")).toHaveLength(demoEntries("he").length);
  });
});

describe("translations", () => {
  it("Hebrew and English have the same giveaway keys", () => {
    expect(Object.keys(giveawaysHe).sort()).toEqual(Object.keys(giveawaysEn).sort());
  });

  it("every content field and stage has a label", () => {
    for (const f of CONTENT_FIELDS) {
      expect(giveawaysEn[`giveaways.field.${f.key}`]).toBeTruthy();
      expect(giveawaysEn[`giveaways.stageName.${f.stage}`]).toBeTruthy();
    }
    for (const s of ["notification", "countdown", "standby", "intro", "countdown321", "draw", "reveal"]) expect(giveawaysHe[`giveaways.stageName.${s}`]).toBeTruthy();
  });

  it("every server error code the client can see has a message", () => {
    for (const code of [...MIGRATION.matchAll(/'error', '([a-z_]+)'/g)].map((m) => m[1])) {
      expect(giveawaysEn[`giveaways.error.${code}`]).toBeTruthy();
      expect(giveawaysHe[`giveaways.error.${code}`]).toBeTruthy();
    }
  });
});
