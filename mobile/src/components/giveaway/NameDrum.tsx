/**
 * iOS/Android name drum. One clock (elapsed ms) runs on the native driver; every row's position, tilt, opacity and
 * motion-blur stretch are interpolations of that clock, so the spin never waits on the JS thread. All rows are mounted
 * (about 160 Text views); rows away from the gate sit at opacity 0.
 */
import { useEffect, useMemo, useRef } from "react";
import { Animated, Easing, StyleSheet, Text, View } from "react-native";
import { buildPositionTable, drumKeyframes, peakRowsPerSecond, speedAt, TIMING } from "../../lib/giveaways/reel";
import { Chevron, STAGE } from "./stageKit";
import { DRUM, drumRadius, type NameDrumProps } from "./NameDrum.types";

const SAMPLES_PER_ROW = 4;

export function NameDrum({ entries, sequence, width, mode, startAt, reduced, accent }: NameDrumProps) {
  const u = width / 100;
  const clock = useRef(new Animated.Value(0)).current;
  const total = TIMING.draw + TIMING.settle;
  const frames = useMemo(() => drumKeyframes(sequence.target), [sequence.target]);
  const position = useMemo(
    () => clock.interpolate({ inputRange: frames.input, outputRange: frames.output, extrapolate: "clamp" }),
    [clock, frames]
  );
  const stretch = useMemo(() => {
    const table = buildPositionTable();
    const peak = peakRowsPerSecond(sequence.target, table);
    return clock.interpolate({
      inputRange: frames.input,
      outputRange: frames.input.map((t) => 1 + 0.22 * speedAt(t, sequence.target, table, peak)),
      extrapolate: "clamp",
    });
  }, [clock, frames, sequence.target]);
  const reducedStep = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (mode === "idle") {
      clock.setValue(0);
      return;
    }
    if (mode === "final" || startAt == null) {
      clock.setValue(total);
      reducedStep.setValue(sequence.target);
      return;
    }
    const already = Math.max(0, performance.now() - startAt);
    if (reduced) {
      reducedStep.setValue(0);
      const anim = Animated.timing(reducedStep, {
        toValue: sequence.target,
        duration: Math.max(0, TIMING.reducedDraw - already),
        easing: Easing.linear,
        useNativeDriver: true,
      });
      anim.start();
      return () => anim.stop();
    }
    clock.setValue(Math.min(total, already));
    const anim = Animated.timing(clock, { toValue: total, duration: Math.max(0, total - already), easing: Easing.linear, useNativeDriver: true });
    anim.start();
    return () => anim.stop();
  }, [mode, startAt, reduced, clock, reducedStep, total, sequence.target]);

  const R = drumRadius(width);
  const rowH = DRUM.rowHeightU * u;
  const maxNameW = width * (1 - (2 * DRUM.sideInsetU) / 100);

  const rows = useMemo(() => {
    if (reduced) return null;
    return sequence.rows.map((entryIdx, i) => {
      const input: number[] = [];
      const ty: number[] = [];
      const rx: string[] = [];
      const op: number[] = [];
      const sc: number[] = [];
      for (let k = -DRUM.reach * SAMPLES_PER_ROW; k <= DRUM.reach * SAMPLES_PER_ROW; k++) {
        const p = i + k / SAMPLES_PER_ROW;
        const th = (i - p) * DRUM.stepRad;
        const center = Math.max(0, 1 - Math.abs(i - p) * 2);
        input.push(p);
        ty.push(R * Math.sin(th));
        rx.push(`${(-th * 180) / Math.PI}deg`);
        op.push(Math.abs(th) > 1.45 ? 0 : Math.cos(th) ** 1.8 * (0.3 + 0.7 * center));
        sc.push(0.9 + 0.1 * center);
      }
      const e = entries[entryIdx];
      return { key: i, e, input, ty, rx, op, sc };
    });
  }, [reduced, sequence.rows, entries, R]);

  return (
    <View style={[StyleSheet.absoluteFill, styles.wrap]} pointerEvents="none">
      <View style={[styles.gate, { height: 17 * u, marginTop: -8.5 * u, borderRadius: 4 * u, left: 4 * u, right: 4 * u }]}>
        <View style={[styles.bracket, { left: -1 * u, marginTop: -3.5 * u }]}>
          <Chevron size={7 * u} color={accent} />
        </View>
        <View style={[styles.bracket, { right: -1 * u, marginTop: -3.5 * u }]}>
          <Chevron size={7 * u} color={accent} flip />
        </View>
      </View>
      <View style={styles.drum}>
        {rows
          ? rows.map((r) => (
              <Animated.View
                key={r.key}
                style={[
                  styles.row,
                  {
                    height: rowH,
                    top: -rowH / 2,
                    left: DRUM.sideInsetU * u,
                    right: DRUM.sideInsetU * u,
                    opacity: position.interpolate({ inputRange: r.input, outputRange: r.op, extrapolate: "clamp" }),
                    transform: [
                      { perspective: 120 * u },
                      { translateY: position.interpolate({ inputRange: r.input, outputRange: r.ty, extrapolate: "clamp" }) },
                      { rotateX: position.interpolate({ inputRange: r.input, outputRange: r.rx, extrapolate: "clamp" }) },
                      { scaleX: position.interpolate({ inputRange: r.input, outputRange: r.sc, extrapolate: "clamp" }) },
                      { scaleY: Animated.multiply(position.interpolate({ inputRange: r.input, outputRange: r.sc, extrapolate: "clamp" }), stretch) },
                    ],
                  },
                ]}
              >
                <Text style={[styles.name, { fontSize: DRUM.nameSizeU * u, maxWidth: maxNameW }]} numberOfLines={3} adjustsFontSizeToFit minimumFontScale={DRUM.wrapMinNameSizeU / DRUM.nameSizeU}>
                  {r.e?.name ?? ""}
                </Text>
                {r.e?.tag ? <Text style={[styles.tag, { fontSize: DRUM.tagSizeU * u, marginTop: 1.1 * u }]} numberOfLines={1}>{r.e.tag}</Text> : null}
              </Animated.View>
            ))
          : sequence.rows.slice(0, sequence.target + 1).map((entryIdx, i) => {
              const e = entries[entryIdx];
              const last = i === sequence.target;
              return (
                <Animated.View
                  key={i}
                  style={[
                    styles.row,
                    {
                      height: rowH,
                      top: -rowH / 2,
                      left: DRUM.sideInsetU * u,
                      right: DRUM.sideInsetU * u,
                      opacity: reducedStep.interpolate({
                        inputRange: [i - 1, i - 0.85, i, last ? i + 1 : i + 0.15, i + 1],
                        outputRange: [0, 1, 1, last ? 1 : 0, last ? 1 : 0],
                        extrapolate: "clamp",
                      }),
                    },
                  ]}
                >
                  <Text style={[styles.name, { fontSize: DRUM.nameSizeU * u, maxWidth: maxNameW }]} numberOfLines={3} adjustsFontSizeToFit minimumFontScale={DRUM.wrapMinNameSizeU / DRUM.nameSizeU}>
                    {e?.name ?? ""}
                  </Text>
                  {e?.tag ? <Text style={[styles.tag, { fontSize: DRUM.tagSizeU * u, marginTop: 1.1 * u }]}>{e.tag}</Text> : null}
                </Animated.View>
              );
            })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { justifyContent: "center" },
  gate: {
    position: "absolute",
    top: "50%",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(255,255,255,0.14)",
    backgroundColor: "rgba(255,255,255,0.045)",
  },
  bracket: { position: "absolute", top: "50%", opacity: 0.8 },
  drum: { position: "absolute", left: 0, right: 0, top: "50%", height: 0 },
  row: { position: "absolute", alignItems: "center", justifyContent: "center", backfaceVisibility: "hidden" },
  name: { color: STAGE.ink, fontWeight: "800", textAlign: "center" },
  tag: { color: STAGE.inkFaint, fontWeight: "700", letterSpacing: 0.6, textAlign: "center" },
});
