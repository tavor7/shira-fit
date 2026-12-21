/**
 * iOS/Android stage effects with Animated on the native driver: drifting light dust, the outward chevron burst, a slow
 * champagne glow and falling confetti at the reveal. Each particle is one view moved by transforms only.
 */
import { useEffect, useMemo, useRef } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import { Chevron, gradient, STAGE } from "./stageKit";
import { CONFETTI_COLORS, FOCUS_Y, type StageFxProps } from "./StageFx.types";

const DUST = 14;
const CONFETTI = 56;

function rand(min: number, max: number) {
  return min + Math.random() * (max - min);
}

export function StageFx({ width, height, phase, revealAt, reduced, still }: StageFxProps) {
  const calm = reduced || still;
  const revealing = phase === "reveal" && revealAt != null;

  const dust = useMemo(
    () => Array.from({ length: DUST }, () => ({ x: Math.random(), r: rand(1, 2.4), dur: rand(9000, 16000), offset: Math.random(), v: new Animated.Value(0) })),
    []
  );
  useEffect(() => {
    if (calm) return;
    const loops = dust.map((d) => {
      d.v.setValue(d.offset);
      const loop = Animated.loop(
        Animated.sequence([
          Animated.timing(d.v, { toValue: 1, duration: d.dur * (1 - d.offset), easing: Easing.linear, useNativeDriver: true }),
          Animated.timing(d.v, { toValue: 0, duration: 0, useNativeDriver: true }),
          Animated.timing(d.v, { toValue: d.offset, duration: d.dur * d.offset, easing: Easing.linear, useNativeDriver: true }),
        ])
      );
      loop.start();
      return loop;
    });
    return () => loops.forEach((l) => l.stop());
  }, [dust, calm]);

  const burst = useRef(new Animated.Value(0)).current;
  const glow = useRef(new Animated.Value(0)).current;
  const pieces = useMemo(
    () =>
      Array.from({ length: CONFETTI }, (_, i) => {
        const fromTop = i >= CONFETTI * 0.7;
        return {
          color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
          w: rand(4, 7),
          h: rand(8, 14),
          x0: fromTop ? rand(0, width) : width / 2,
          y0: fromTop ? rand(-height * 0.5, -20) : height * FOCUS_Y,
          dx: fromTop ? rand(-30, 30) : rand(-width * 0.55, width * 0.55),
          peak: fromTop ? 0 : rand(height * 0.12, height * 0.38),
          spin: rand(-720, 720),
          flips: Math.round(rand(3, 8)),
          dur: rand(2600, 4200),
          delay: fromTop ? rand(100, 900) : rand(0, 120),
          v: new Animated.Value(0),
        };
      }),
    // New pieces for each reveal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [width, height, revealAt]
  );

  useEffect(() => {
    if (!revealing) {
      burst.setValue(0);
      glow.setValue(0);
      return;
    }
    if (calm) {
      glow.setValue(1);
      return;
    }
    burst.setValue(0);
    const anims = [
      Animated.timing(burst, { toValue: 1, duration: 900, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
      Animated.timing(glow, { toValue: 1, duration: 1200, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      ...pieces.map((p) => Animated.timing(p.v, { toValue: 1, duration: p.dur, delay: p.delay, easing: Easing.linear, useNativeDriver: true })),
    ];
    pieces.forEach((p) => p.v.setValue(0));
    const all = Animated.parallel(anims);
    all.start();
    return () => all.stop();
  }, [revealing, calm, burst, glow, pieces]);

  const fy = height * FOCUS_Y;
  const u = width / 100;

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Animated.View
        style={[
          styles.glow,
          { width: width * 1.6, height: width * 1.6, left: -width * 0.3, top: fy - width * 0.8, opacity: glow },
          gradient("radial-gradient(closest-side, rgba(217,194,144,0.20), rgba(217,194,144,0.06) 55%, rgba(217,194,144,0) 100%)"),
        ]}
      />
      {dust.map((d, i) => (
        <Animated.View
          key={i}
          style={{
            position: "absolute",
            left: d.x * width,
            top: 0,
            width: d.r * 2,
            height: d.r * 2,
            borderRadius: d.r,
            backgroundColor: "rgba(255,255,255,0.45)",
            transform: [{ translateY: d.v.interpolate({ inputRange: [0, 1], outputRange: [height * 1.02, -height * 0.02] }) }],
          }}
        />
      ))}
      {revealing && !calm
        ? [-1, 1].flatMap((dir) =>
            [0, 1, 2].map((i) => (
              <Animated.View
                key={`${dir}${i}`}
                style={{
                  position: "absolute",
                  top: fy - 5 * u,
                  left: width / 2 - 5 * u,
                  opacity: burst.interpolate({ inputRange: [0, 1], outputRange: [0.9, 0] }),
                  transform: [{ translateX: burst.interpolate({ inputRange: [0, 1], outputRange: [dir * width * 0.14, dir * width * (0.46 + i * 0.09)] }) }],
                }}
              >
                <Chevron size={10 * u * (1 - i * 0.18)} color={STAGE.champagne} flip={dir < 0} />
              </Animated.View>
            ))
          )
        : null}
      {revealing && !calm
        ? pieces.map((p, i) => (
            <Animated.View
              key={i}
              style={{
                position: "absolute",
                left: p.x0 - p.w / 2,
                top: p.y0 - p.h / 2,
                width: p.w,
                height: p.h,
                backgroundColor: p.color,
                transform: [
                  { translateX: p.v.interpolate({ inputRange: [0, 1], outputRange: [0, p.dx] }) },
                  {
                    translateY: p.v.interpolate({
                      inputRange: [0, 0.25, 0.5, 0.75, 1],
                      outputRange: [0, -p.peak, (height - p.y0) * 0.22, (height - p.y0) * 0.6, height + 40 - p.y0],
                    }),
                  },
                  { rotate: p.v.interpolate({ inputRange: [0, 1], outputRange: ["0deg", `${p.spin}deg`] }) },
                  {
                    scaleX: p.v.interpolate({
                      inputRange: Array.from({ length: p.flips * 2 + 1 }, (_, k) => k / (p.flips * 2)),
                      outputRange: Array.from({ length: p.flips * 2 + 1 }, (_, k) => (k % 2 === 0 ? 1 : -1)),
                    }),
                  },
                ],
              }}
            />
          ))
        : null}
    </View>
  );
}

const styles = StyleSheet.create({
  glow: { position: "absolute", borderRadius: 9999 },
});
