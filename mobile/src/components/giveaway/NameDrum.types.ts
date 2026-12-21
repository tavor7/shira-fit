import type { ReelEntry, ReelSequence } from "../../lib/giveaways/reel";

export type NameDrumProps = {
  entries: readonly ReelEntry[];
  sequence: ReelSequence;
  /** Stage width in px; everything is sized from it. */
  width: number;
  /**
   * "idle": nothing shown yet. "run": spin from row 0 to the target (startAt = performance.now() when it began, so a
   * re-render mid-spin never restarts it). "final": parked on the winner (previews, recovery).
   */
  mode: "idle" | "run" | "final";
  startAt: number | null;
  reduced: boolean;
  accent: string;
};

/** Drum geometry in stage units (1u = 1% of stage width). */
export const DRUM = {
  rowHeightU: 15,
  stepRad: (22 * Math.PI) / 180,
  nameSizeU: 7.6,
  minNameSizeU: 3.8,
  /** Smallest size for a name wrapped onto 2-3 lines (80-character names). */
  wrapMinNameSizeU: 3.2,
  tagSizeU: 2.9,
  sideInsetU: 13,
  /** Rows either side of the gate that can be visible. */
  reach: 4,
} as const;

export function drumRadius(width: number): number {
  const rowH = (DRUM.rowHeightU * width) / 100;
  return rowH / (2 * Math.tan(DRUM.stepRad / 2));
}
