export type StagePhase = "countdownScreen" | "standby" | "intro" | "countdown" | "draw" | "reveal";

export type StageFxProps = {
  width: number;
  height: number;
  phase: StagePhase;
  /** performance.now() when the drum started / the winner was revealed; drives speed-linked and one-shot effects. */
  drawStartAt: number | null;
  revealAt: number | null;
  drumTarget: number;
  reduced: boolean;
  /** Static previews render the resting look only (no particles in flight). */
  still?: boolean;
};

/** Vertical centre of the gate and of the winner's name, as a fraction of stage height. */
export const FOCUS_Y = 0.47;

export const CONFETTI_COLORS = ["#f4f4f5", "#d9c290", "#bfa66f", "#a1a1aa", "#ece4cf"];
