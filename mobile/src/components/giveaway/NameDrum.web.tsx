/**
 * Web/PWA name drum. React Native's Animated runs on the JS thread on web, and driving one node per name would write
 * ~150 styles a frame; instead one requestAnimationFrame loop positions a pool of nine rows directly (transform and
 * opacity only, so the browser composites without layout), and a row's text changes only when it wraps to a new name.
 */
import { useEffect, useMemo, useRef } from "react";
import { StyleSheet, Text, View } from "react-native";
import { buildPositionTable, drumRowAt, peakRowsPerSecond, speedAt, TIMING } from "../../lib/giveaways/reel";
import { Chevron, STAGE, STAGE_FONT } from "./stageKit";
import { DRUM, drumRadius, type NameDrumProps } from "./NameDrum.types";

const POOL = DRUM.reach * 2 + 1;
const POOL_SLOTS = Array.from({ length: POOL }, (_, k) => k);

type RowRefs = { box: HTMLElement | null; name: HTMLElement | null; tag: HTMLElement | null; shown: number | null };

let measureEl: HTMLSpanElement | null = null;
/** Width of a name in the drum's real font, measured once per name with an off-screen element (exact, unlike canvas). */
function measure(text: string, px: number): number {
  if (typeof document === "undefined") return text.length * px * 0.6;
  if (!measureEl) {
    measureEl = document.createElement("span");
    measureEl.style.cssText = "position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;white-space:nowrap;font-weight:800;";
    measureEl.style.fontFamily = STAGE_FONT ?? "system-ui";
    document.body.appendChild(measureEl);
  }
  measureEl.style.fontSize = `${px}px`;
  measureEl.textContent = text;
  return measureEl.getBoundingClientRect().width;
}

export function NameDrum({ entries, sequence, width, mode, startAt, reduced, accent }: NameDrumProps) {
  const u = width / 100;
  const rows = useRef<RowRefs[]>(Array.from({ length: POOL }, () => ({ box: null, name: null, tag: null, shown: null })));
  const gateL = useRef<HTMLElement | null>(null);
  const gateR = useRef<HTMLElement | null>(null);
  const table = useMemo(() => buildPositionTable(), []);
  const peak = useMemo(() => peakRowsPerSecond(sequence.target, table), [sequence.target, table]);
  const fitCache = useRef(new Map<number, { size: number; lines: number }>());

  useEffect(() => {
    fitCache.current.clear();
  }, [width, entries]);

  useEffect(() => {
    const R = drumRadius(width);
    const maxW = width * (1 - (2 * DRUM.sideInsetU) / 100);
    // One line when the name fits at or above the minimum size; otherwise wrap to 2-3 lines so no name is ever cut.
    const nameFit = (entryIdx: number) => {
      const cached = fitCache.current.get(entryIdx);
      if (cached) return cached;
      const base = DRUM.nameSizeU * u;
      const w = Math.max(1, measure(entries[entryIdx]?.name ?? "", base));
      let fit = { size: base * Math.min(1, maxW / w), lines: 1 };
      if (fit.size < DRUM.minNameSizeU * u) {
        const lines = w * (DRUM.minNameSizeU / DRUM.nameSizeU) > 2 * maxW * 0.9 ? 3 : 2;
        // Wrapped lines break at word boundaries, so budget 80% of each line.
        fit = { size: Math.max(DRUM.wrapMinNameSizeU * u, Math.min(DRUM.minNameSizeU * u * 1.25, base * ((lines * maxW * 0.8) / w))), lines };
      }
      fitCache.current.set(entryIdx, fit);
      return fit;
    };
    const setRowText = (r: RowRefs, rowIndex: number) => {
      if (r.shown === rowIndex || !r.name || !r.tag) return;
      r.shown = rowIndex;
      const entryIdx = sequence.rows[Math.min(Math.max(rowIndex, 0), sequence.rows.length - 1)];
      const e = entries[entryIdx];
      r.name.textContent = e?.name ?? "";
      const fit = nameFit(entryIdx);
      r.name.style.fontSize = `${fit.size}px`;
      r.name.style.lineHeight = `${fit.size * 1.06}px`;
      r.name.style.whiteSpace = fit.lines > 1 ? "normal" : "nowrap";
      r.name.style.setProperty("-webkit-line-clamp", String(fit.lines));
      r.tag.textContent = e?.tag ?? "";
      r.tag.style.display = e?.tag ? "block" : "none";
    };
    let lastTick = -1;
    const nudge = () => {
      if (!gateL.current || !gateR.current) return;
      gateL.current.style.transform = `translateX(${1.4 * u}px)`;
      gateR.current.style.transform = `translateX(${-1.4 * u}px)`;
      gateL.current.style.opacity = "1";
      gateR.current.style.opacity = "1";
      window.setTimeout(() => {
        if (gateL.current) { gateL.current.style.transform = ""; gateL.current.style.opacity = ""; }
        if (gateR.current) { gateR.current.style.transform = ""; gateR.current.style.opacity = ""; }
      }, 90);
    };
    const render = (p: number, speed: number) => {
      const base = Math.floor(p) - DRUM.reach;
      for (let k = 0; k < POOL; k++) {
        const r = rows.current[k];
        if (!r.box) continue;
        const i = base + k;
        const th = (i - p) * DRUM.stepRad;
        if (i < 0 || i >= sequence.rows.length || Math.abs(th) > 1.45) {
          r.box.style.opacity = "0";
          continue;
        }
        setRowText(r, i);
        const center = Math.max(0, 1 - Math.abs(i - p) * 2);
        const op = Math.cos(th) ** 1.8 * (0.3 + 0.7 * center) * (1 - speed * 0.35 * (1 - center));
        const s = 0.9 + 0.1 * center;
        r.box.style.opacity = op.toFixed(3);
        r.box.style.transform = `translateY(${(R * Math.sin(th)).toFixed(2)}px) rotateX(${(-th).toFixed(4)}rad) scale(${s.toFixed(3)}, ${(s * (1 + speed * 0.22)).toFixed(3)})`;
      }
      const tick = Math.round(p);
      if (tick !== lastTick) {
        if (lastTick !== -1) nudge();
        lastTick = tick;
      }
    };
    const renderReduced = (rowIndex: number) => {
      for (let k = 0; k < POOL; k++) {
        const r = rows.current[k];
        if (!r.box) continue;
        if (k !== DRUM.reach) {
          r.box.style.opacity = "0";
          continue;
        }
        if (r.shown !== rowIndex) {
          setRowText(r, rowIndex);
          r.box.style.opacity = "1";
          r.box.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 260, fill: "forwards" });
        }
        r.box.style.transform = "none";
      }
    };

    for (const r of rows.current) r.shown = null;
    if (mode === "idle") {
      for (const r of rows.current) if (r.box) r.box.style.opacity = "0";
      return;
    }
    if (mode === "final" || startAt == null) {
      if (reduced) renderReduced(sequence.target);
      else render(sequence.target, 0);
      return;
    }
    let raf = 0;
    const frame = () => {
      const e = performance.now() - startAt;
      if (reduced) {
        const step = Math.min(sequence.target, Math.floor((e / TIMING.reducedDraw) * (sequence.target + 1)));
        renderReduced(step);
        if (e < TIMING.reducedDraw) raf = requestAnimationFrame(frame);
        return;
      }
      render(drumRowAt(e, sequence.target, table), speedAt(e, sequence.target, table, peak));
      if (e < TIMING.draw + TIMING.settle) raf = requestAnimationFrame(frame);
      else render(sequence.target, 0);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [entries, sequence, width, u, mode, startAt, reduced, table, peak]);

  const rowH = DRUM.rowHeightU * u;
  return (
    <View style={[StyleSheet.absoluteFill, styles.wrap]} pointerEvents="none">
      <View style={[styles.gate, { height: 17 * u, marginTop: -8.5 * u, borderRadius: 4 * u, left: 4 * u, right: 4 * u }]}>
        <View ref={(n) => { gateL.current = n as unknown as HTMLElement; }} style={[styles.bracket, { left: -1 * u, width: 7 * u, height: 7 * u, marginTop: -3.5 * u }]}>
          <Chevron size={7 * u} color={accent} />
        </View>
        <View ref={(n) => { gateR.current = n as unknown as HTMLElement; }} style={[styles.bracket, { right: -1 * u, width: 7 * u, height: 7 * u, marginTop: -3.5 * u }]}>
          <Chevron size={7 * u} color={accent} flip />
        </View>
      </View>
      <View style={[styles.drum, { perspective: 120 * u } as object]}>
        {POOL_SLOTS.map((k) => (
          <View
            key={k}
            ref={(n) => { rows.current[k].box = n as unknown as HTMLElement; }}
            style={[styles.row, { height: rowH, top: -rowH / 2, left: DRUM.sideInsetU * u, right: DRUM.sideInsetU * u, opacity: 0 }]}
          >
            <Text ref={(n) => { rows.current[k].name = n as unknown as HTMLElement; }} style={[styles.name, { fontSize: DRUM.nameSizeU * u }]} numberOfLines={3} />
            <Text ref={(n) => { rows.current[k].tag = n as unknown as HTMLElement; }} style={[styles.tag, { fontSize: DRUM.tagSizeU * u, marginTop: 1.1 * u }]} numberOfLines={1} />
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: "stretch", justifyContent: "center" },
  gate: {
    position: "absolute",
    top: "50%",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(255,255,255,0.14)",
    backgroundImage: "linear-gradient(90deg, rgba(255,255,255,0), rgba(255,255,255,0.055) 18%, rgba(255,255,255,0.055) 82%, rgba(255,255,255,0))",
  } as object,
  bracket: { position: "absolute", top: "50%", opacity: 0.75, transitionProperty: "transform, opacity", transitionDuration: "90ms" } as object,
  drum: { position: "absolute", left: 0, right: 0, top: "50%", height: 0, transformStyle: "preserve-3d" } as object,
  row: { position: "absolute", alignItems: "center", justifyContent: "center", backfaceVisibility: "hidden", willChange: "transform, opacity" } as object,
  name: { color: STAGE.ink, fontWeight: "800", fontFamily: STAGE_FONT, textAlign: "center", alignSelf: "stretch" } as object,
  tag: { color: STAGE.inkFaint, fontWeight: "700", fontFamily: STAGE_FONT, letterSpacing: 0.6, textAlign: "center" } as object,
});
