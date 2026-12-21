/**
 * The presentation's running order as plain data, so the sequence (and what happens when the draw request is slow or
 * fails) is testable without rendering. GiveawayPresentation executes it.
 *
 *   standby --hold--> intro (2.6s, the draw request is sent now) --> 3, 2, 1 (0.86s each)
 *     --> [wait for the server's result if it is still in flight] --> draw (9.4s) --> pause --> reveal (stays)
 *
 * A failed request stops on the last countdown beat with an error; retrying asks the same idempotent RPC again, so a
 * request that actually succeeded before the connection dropped returns the same winner.
 */
import { TIMING } from "./reel";

export type ShowMode = "live" | "rehearsal" | "replay" | "result";

export type ShowStep =
  | { kind: "intro"; ms: number }
  | { kind: "beat"; value: number; ms: number }
  | { kind: "awaitResult" }
  | { kind: "draw"; ms: number }
  | { kind: "pause"; ms: number }
  | { kind: "reveal" };

export function showSteps(reduced: boolean): ShowStep[] {
  return [
    { kind: "intro", ms: TIMING.intro },
    { kind: "beat", value: 3, ms: TIMING.beat },
    { kind: "beat", value: 2, ms: TIMING.beat },
    { kind: "beat", value: 1, ms: TIMING.beat },
    { kind: "awaitResult" },
    { kind: "draw", ms: reduced ? TIMING.reducedDraw : TIMING.draw + TIMING.settle },
    { kind: "pause", ms: reduced ? 300 : TIMING.revealPause },
    { kind: "reveal" },
  ];
}

/** "result" opens straight on the winner (recovering an interrupted presentation); every other mode starts at standby. */
export function initialPhase(mode: ShowMode): "standby" | "reveal" {
  return mode === "result" ? "reveal" : "standby";
}

/** Total length from the hold to the reveal, excluding network wait. */
export function showDurationMs(reduced: boolean): number {
  return showSteps(reduced).reduce((sum, s) => sum + ("ms" in s ? s.ms : 0), 0);
}
