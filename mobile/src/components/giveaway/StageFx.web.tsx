/**
 * Web/PWA stage effects on one canvas: drifting light dust, chevron shards streaming toward the gate at the drum's
 * speed, the outward chevron burst and slow light rays at the reveal, and falling confetti. One canvas costs one
 * compositor layer, however many particles are in flight.
 */
import { useEffect, useMemo, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { buildPositionTable, peakRowsPerSecond, speedAt } from "../../lib/giveaways/reel";
import { CONFETTI_COLORS, FOCUS_Y, type StageFxProps } from "./StageFx.types";

type Dust = { x: number; y: number; r: number; v: number; p: number };
type Shard = { side: -1 | 1; x: number; y: number; s: number; a: number };
type Piece = { x: number; y: number; vx: number; vy: number; w: number; h: number; rot: number; vr: number; flip: number; vf: number; c: string };

export function StageFx({ width, height, phase, drawStartAt, revealAt, drumTarget, reduced, still }: StageFxProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hostRef = useRef<View | null>(null);
  const state = useRef({ phase, drawStartAt, revealAt, reduced, still });
  state.current = { phase, drawStartAt, revealAt, reduced, still };
  const table = useMemo(() => buildPositionTable(), []);
  const peak = useMemo(() => peakRowsPerSecond(drumTarget, table), [drumTarget, table]);

  // The canvas is created by hand: RN Web has no <canvas> host component.
  useEffect(() => {
    const host = hostRef.current as unknown as HTMLElement | null;
    if (!host) return;
    const c = document.createElement("canvas");
    c.style.position = "absolute";
    c.style.inset = "0";
    c.style.width = "100%";
    c.style.height = "100%";
    c.setAttribute("aria-hidden", "true");
    host.appendChild(c);
    canvasRef.current = c;
    return () => {
      host.removeChild(c);
      canvasRef.current = null;
    };
  }, []);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || width <= 0 || height <= 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.round(width * dpr);
    c.height = Math.round(height * dpr);
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const W = width;
    const H = height;
    const dust: Dust[] = Array.from({ length: 34 }, () => ({ x: Math.random(), y: Math.random(), r: 0.4 + Math.random() * 1.3, v: 0.004 + Math.random() * 0.012, p: Math.random() * 6.28 }));
    let shards: Shard[] = [];
    let confetti: Piece[] = [];
    let burstFor: number | null = null;

    const chevron = (x: number, y: number, s: number, dir: number) => {
      ctx.beginPath();
      ctx.moveTo(x - 4 * s * dir, y - 5 * s);
      ctx.lineTo(x + s * dir, y);
      ctx.lineTo(x - 4 * s * dir, y + 5 * s);
      ctx.stroke();
    };
    const launchConfetti = () => {
      const fy = H * FOCUS_Y;
      for (let i = 0; i < 110; i++) {
        const ang = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.25;
        const sp = 0.5 + Math.random() * 0.9;
        confetti.push({ x: W / 2, y: fy, vx: Math.cos(ang) * sp * W * 0.018, vy: Math.sin(ang) * sp * W * 0.024, w: 3 + Math.random() * 4, h: 7 + Math.random() * 8, rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.3, flip: Math.random() * 6.28, vf: 0.08 + Math.random() * 0.14, c: CONFETTI_COLORS[i % CONFETTI_COLORS.length] });
      }
      for (let i = 0; i < 40; i++) {
        confetti.push({ x: Math.random() * W, y: -20 - Math.random() * H * 0.6, vx: (Math.random() - 0.5) * 0.4, vy: 0.6 + Math.random() * 0.8, w: 3 + Math.random() * 3, h: 7 + Math.random() * 6, rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.2, flip: Math.random() * 6.28, vf: 0.06 + Math.random() * 0.1, c: CONFETTI_COLORS[i % CONFETTI_COLORS.length] });
      }
    };

    let prev = performance.now();
    let raf = 0;
    const frame = (now: number) => {
      const dt = Math.min(48, now - prev);
      prev = now;
      const s = state.current;
      const calm = s.reduced || s.still;
      ctx.clearRect(0, 0, W, H);
      const revealing = (s.phase === "reveal") && s.revealAt != null;

      if (revealing && !calm) {
        const k = Math.min(1, (now - (s.revealAt as number)) / 1200);
        const rot = (now - (s.revealAt as number)) / 9000;
        ctx.save();
        ctx.translate(W / 2, H * FOCUS_Y);
        ctx.rotate(rot);
        for (let i = 0; i < 14; i++) {
          ctx.rotate((Math.PI * 2) / 14);
          const g = ctx.createLinearGradient(0, 0, 0, -H * 0.55);
          g.addColorStop(0, `rgba(217,194,144,${0.075 * k})`);
          g.addColorStop(1, "rgba(217,194,144,0)");
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(-W * 0.06, -H * 0.55);
          ctx.lineTo(W * 0.06, -H * 0.55);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }

      let speed = 0;
      if (s.phase === "draw" && s.drawStartAt != null && !calm) speed = speedAt(now - s.drawStartAt, drumTarget, table, peak);

      for (const d of dust) {
        if (!calm) {
          d.y -= d.v * dt * 0.06 * (1 + speed * 4);
          if (d.y < -0.02) {
            d.y = 1.02;
            d.x = Math.random();
          }
        }
        const tw = 0.35 + 0.35 * Math.sin(now / 900 + d.p);
        ctx.fillStyle = `rgba(255,255,255,${(tw * 0.5).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(d.x * W, d.y * H, d.r, 0, 6.283);
        ctx.fill();
      }

      if (s.phase === "draw" && !calm) {
        if (Math.random() < speed * 0.9) {
          const side: -1 | 1 = Math.random() < 0.5 ? -1 : 1;
          shards.push({ side, x: side < 0 ? -0.1 : 1.1, y: 0.2 + Math.random() * 0.6, s: 0.6 + Math.random() * 0.9, a: 0.15 + Math.random() * 0.35 });
        }
        ctx.lineWidth = 2;
        ctx.lineCap = "square";
        shards = shards.filter((sh) => {
          sh.x -= sh.side * (0.0009 + speed * 0.0042) * dt * sh.s;
          const alive = sh.side < 0 ? sh.x < 0.42 : sh.x > 0.58;
          const fade = sh.side < 0 ? Math.min(1, (0.42 - sh.x) / 0.15) : Math.min(1, (sh.x - 0.58) / 0.15);
          ctx.strokeStyle = `rgba(244,244,245,${(sh.a * fade).toFixed(3)})`;
          chevron(sh.x * W, sh.y * H, sh.s * 1.6, sh.side < 0 ? 1 : -1);
          return alive;
        });
      } else if (shards.length) shards = [];

      if (revealing && !calm && burstFor !== s.revealAt) {
        burstFor = s.revealAt;
        launchConfetti();
      }
      if (!revealing) {
        burstFor = null;
        confetti = [];
      }
      if (revealing && !calm) {
        const t = (now - (s.revealAt as number)) / 900;
        if (t < 1) {
          const e = 1 - (1 - t) ** 3;
          ctx.lineWidth = 3;
          ctx.strokeStyle = `rgba(217,194,144,${((1 - t) * 0.9).toFixed(3)})`;
          for (const dir of [-1, 1]) for (let i = 0; i < 3; i++) chevron(W / 2 + dir * (W * 0.14 + e * W * (0.32 + i * 0.09)), H * FOCUS_Y, 2.2 - i * 0.4, dir);
        }
      }
      if (confetti.length) {
        const k = dt / 16;
        confetti = confetti.filter((p) => {
          p.vy = Math.min(2.6, p.vy + 0.035 * k);
          p.vx *= 0.992;
          p.x += p.vx * k;
          p.y += p.vy * k;
          p.rot += p.vr * k;
          p.flip += p.vf * k;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.scale(Math.cos(p.flip), 1);
          ctx.globalAlpha = Math.max(0, Math.min(1, (H - p.y) / (H * 0.15)));
          ctx.fillStyle = p.c;
          ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
          ctx.restore();
          return p.y < H + 20;
        });
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [width, height, drumTarget, table, peak]);

  return <View ref={hostRef} style={StyleSheet.absoluteFill} pointerEvents="none" />;
}
