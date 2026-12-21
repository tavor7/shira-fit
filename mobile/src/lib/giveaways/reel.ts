/**
 * The name drum: which name sits on each row, and where the drum is at each moment.
 *
 * Nothing here picks a winner. The server returns the winner's index in the frozen entry list and a 32-bit `reel_seed`;
 * buildReelSequence() turns those into the rows the drum passes, with the winner on row `target`. The same inputs
 * always give the same rows, so a replay is the identical animation (and a video renderer could reproduce it).
 */

export type ReelEntry = { name: string; tag: string | null };

/** mulberry32: small, fast, well-distributed. Only shapes the animation; fairness comes from the server. */
export function seededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type ReelSequence = {
  /** Index into the entry list for every row. */
  rows: number[];
  /** Row that lands in the gate: rows[target] === winnerIndex. */
  target: number;
};

/** Rows the drum passes before landing (full motion). ~150 rows over the speed profile reads as a fast blur. */
export const FULL_TARGET_ROW = 150;
/** Rows a reduced-motion crossfade shows before the winner. */
export const REDUCED_TARGET_ROW = 6;
/** Rows drawn after the target so the drum never shows an empty slot below the gate. */
const TAIL_ROWS = 6;

/**
 * Rows for the drum. No entry appears twice in a row, and the winner never appears in the three rows just before the
 * gate, so the landing is not telegraphed. Works for any list length >= 2.
 */
export function buildReelSequence(entryCount: number, winnerIndex: number, seed: number, target = FULL_TARGET_ROW): ReelSequence {
  if (entryCount < 2) throw new Error("buildReelSequence needs at least 2 entries");
  if (winnerIndex < 0 || winnerIndex >= entryCount) throw new Error("winnerIndex out of range");
  const rnd = seededRandom(seed);
  const total = target + 1 + TAIL_ROWS;
  const rows: number[] = new Array(total);
  if (entryCount === 2) {
    // Two names can only alternate; the sequence is fixed so that it ends on the winner.
    for (let i = 0; i < total; i++) rows[i] = (target - i) % 2 === 0 ? winnerIndex : 1 - winnerIndex;
    return { rows, target };
  }
  let prev = -1;
  for (let i = 0; i < total; i++) {
    if (i === target) {
      rows[i] = winnerIndex;
      prev = winnerIndex;
      continue;
    }
    const avoidWinner = (i >= target - 3 && i < target) || i === target + 1;
    let j = Math.floor(rnd() * entryCount);
    for (let guard = 0; guard < 16 && (j === prev || (avoidWinner && j === winnerIndex)); guard++) {
      j = Math.floor(rnd() * entryCount);
    }
    if (j === prev || (avoidWinner && j === winnerIndex)) {
      // Deterministic fallback for tiny lists (2-3 entries).
      j = (prev + 1) % entryCount;
      if (avoidWinner && j === winnerIndex) j = (j + 1) % entryCount;
      if (j === prev) j = (j + 1) % entryCount;
    }
    // Row just before the target must also differ from the winner on the target (handled by avoidWinner) and the
    // row after the winner must differ from it (also avoidWinner).
    rows[i] = j;
    prev = j;
  }
  return { rows, target };
}

/**
 * Drum position over time as a fraction of the distance (0..1), from a velocity curve: a smooth ~1.3s acceleration,
 * a ~2.1s cruise at full speed, then a long decay to zero, so the last names crawl past one at a time.
 */
export type SpeedProfile = { accel: number; cruiseEnd: number; decayPower: number };

export const DRAW_PROFILE: SpeedProfile = { accel: 0.14, cruiseEnd: 0.36, decayPower: 2.7 };

export function velocityAt(u: number, p: SpeedProfile = DRAW_PROFILE): number {
  if (u <= 0 || u >= 1) return 0;
  if (u < p.accel) return Math.sin((Math.PI / 2) * (u / p.accel)) ** 2;
  if (u < p.cruiseEnd) return 1;
  return (1 - (u - p.cruiseEnd) / (1 - p.cruiseEnd)) ** p.decayPower;
}

/** Cumulative distance table, normalised so position(1) === 1 exactly. */
export function buildPositionTable(samples = 1200, p: SpeedProfile = DRAW_PROFILE): Float64Array {
  const table = new Float64Array(samples + 1);
  let acc = 0;
  for (let i = 1; i <= samples; i++) {
    acc += velocityAt((i - 0.5) / samples, p);
    table[i] = acc;
  }
  for (let i = 1; i <= samples; i++) table[i] /= acc;
  table[samples] = 1;
  return table;
}

export function positionAt(table: Float64Array, u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  const n = table.length - 1;
  const x = u * n;
  const i = Math.floor(x);
  return table[i] + (table[i + 1] - table[i]) * (x - i);
}

/** Timings in ms (the approved Fast Lane timeline). */
export const TIMING = {
  holdToStart: 700,
  intro: 2600,
  beat: 860,
  draw: 9000,
  settle: 420,
  /** Row overshoot past the gate before clicking back (rows). */
  overshoot: 0.2,
  revealPause: 420,
  reducedDraw: 4200,
} as const;

/** Drum position in rows at `elapsed` ms into the draw, including the overshoot-and-settle detent. */
export function drumRowAt(elapsed: number, target: number, table: Float64Array): number {
  const { draw, settle, overshoot } = TIMING;
  if (elapsed <= 0) return 0;
  if (elapsed < draw) return (target + overshoot) * positionAt(table, elapsed / draw);
  const x = Math.min(1, (elapsed - draw) / settle);
  return target + overshoot * (1 - x) ** 3;
}

/**
 * Sample the drum curve as keyframes for Animated.interpolate (native driver): input = elapsed ms, output = row.
 * Dense enough that linear interpolation between samples is visually exact.
 */
export function drumKeyframes(target: number, steps = 160): { input: number[]; output: number[] } {
  const table = buildPositionTable();
  const total = TIMING.draw + TIMING.settle;
  const input: number[] = [];
  const output: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = (TIMING.draw * i) / steps;
    input.push(t);
    output.push(drumRowAt(t, target, table));
  }
  for (let i = 1; i <= 12; i++) {
    const t = TIMING.draw + (TIMING.settle * i) / 12;
    input.push(t);
    output.push(drumRowAt(t, target, table));
  }
  input[input.length - 1] = total;
  output[output.length - 1] = target;
  return { input, output };
}

/** Rows per second at full cruise speed for a given target, used to normalise speed to 0..1. */
export function peakRowsPerSecond(target: number, table: Float64Array = buildPositionTable()): number {
  const du = 0.002;
  const u = (DRAW_PROFILE.accel + DRAW_PROFILE.cruiseEnd) / 2;
  return ((target + TIMING.overshoot) * (positionAt(table, u + du) - positionAt(table, u))) / ((du * TIMING.draw) / 1000);
}

/** Normalised drum speed (0..1) at `elapsed` ms: drives motion-blur stretch and the streaming chevrons. */
export function speedAt(elapsed: number, target: number, table: Float64Array, peak: number): number {
  const dt = 16;
  const v = ((drumRowAt(elapsed + dt, target, table) - drumRowAt(elapsed, target, table)) / dt) * 1000;
  return Math.max(0, Math.min(1, Math.abs(v) / peak));
}

/**
 * Moments (ms into the draw) when a new name reaches the gate: one selection haptic each. Ticks closer than
 * `minGapMs` to the previous one are skipped, so the fast phase is a steady buzz and the slow phase ticks every name.
 */
export function tickTimes(target: number, minGapMs = 70): number[] {
  const table = buildPositionTable();
  const out: number[] = [];
  let lastRow = 0;
  let lastAt = -Infinity;
  const end = TIMING.draw + TIMING.settle;
  for (let t = 0; t <= end; t += 4) {
    const row = Math.round(drumRowAt(t, target, table));
    if (row !== lastRow) {
      lastRow = row;
      if (t - lastAt >= minGapMs) {
        out.push(t);
        lastAt = t;
      }
    }
  }
  return out;
}
