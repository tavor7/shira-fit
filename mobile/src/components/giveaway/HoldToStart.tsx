/**
 * Press-and-hold start control on the standby stage: a 36-segment bezel around the logo lights up segment by segment
 * while the manager holds (0.7s), with a soft glow swelling behind it. Releasing early drains it back. A held, deliberate
 * gesture means a stray tap while setting up a screen recording never starts the draw.
 */
import { useEffect, useRef } from "react";
import { Animated, Easing, Platform, Pressable, StyleSheet, View } from "react-native";
import { TIMING } from "../../lib/giveaways/reel";
import { giveawayHaptics } from "../../lib/giveaways/haptics";
import { gradient, STAGE } from "./stageKit";

const SEGMENTS = 36;

type Props = {
  size: number;
  disabled?: boolean;
  onComplete: () => void;
  accessibilityLabel: string;
  /** Static previews: show the resting bezel only. */
  still?: boolean;
};

export function HoldToStart({ size, disabled, onComplete, accessibilityLabel, still }: Props) {
  const progress = useRef(new Animated.Value(0)).current;
  const idle = useRef(new Animated.Value(0)).current;
  const anim = useRef<Animated.CompositeAnimation | null>(null);
  const done = useRef(false);

  useEffect(() => {
    if (still) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(idle, { toValue: 1, duration: 1800, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(idle, { toValue: 0, duration: 1800, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [idle, still]);

  const begin = () => {
    if (disabled || done.current) return;
    anim.current?.stop();
    anim.current = Animated.timing(progress, { toValue: 1, duration: TIMING.holdToStart, easing: Easing.linear, useNativeDriver: true });
    anim.current.start(({ finished }) => {
      if (!finished || done.current) return;
      done.current = true;
      giveawayHaptics.holdComplete();
      onComplete();
    });
  };
  const release = () => {
    if (done.current) return;
    anim.current?.stop();
    anim.current = Animated.timing(progress, { toValue: 0, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    anim.current.start();
  };

  const radius = size / 2;
  const segLen = size * 0.055;
  const segW = Math.max(2, size * 0.012);

  return (
    <Pressable
      onPressIn={begin}
      onPressOut={release}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityActions={[{ name: "activate" }]}
      onAccessibilityAction={() => {
        if (done.current || disabled) return;
        done.current = true;
        onComplete();
      }}
      style={[styles.hit, { width: size, height: size, borderRadius: radius }]}
    >
      <Animated.View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          { borderRadius: radius, opacity: Animated.add(Animated.multiply(idle, 0.25), Animated.multiply(progress, 0.75)) },
          gradient("radial-gradient(closest-side, rgba(255,255,255,0.16), rgba(255,255,255,0.04) 60%, rgba(255,255,255,0) 100%)"),
          { transform: [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1.06] }) }] },
        ]}
      />
      {Array.from({ length: SEGMENTS }, (_, i) => {
        const angle = (i / SEGMENTS) * 360;
        const lit = progress.interpolate({
          inputRange: [i / SEGMENTS, (i + 0.9) / SEGMENTS],
          outputRange: [0.16, 1],
          extrapolate: "clamp",
        });
        return (
          <View
            key={i}
            pointerEvents="none"
            style={[styles.spoke, { width: size, height: size, transform: [{ rotate: `${angle}deg` }] }]}
          >
            <Animated.View style={{ width: segW, height: segLen, borderRadius: segW / 2, backgroundColor: STAGE.ink, opacity: lit }} />
          </View>
        );
      })}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // touch-action none: on touch screens a slight drift must not turn the hold into a scroll and cancel it.
  hit: { alignItems: "center", justifyContent: "center", ...(Platform.OS === "web" ? ({ touchAction: "none", cursor: "pointer" } as object) : null) },
  spoke: { position: "absolute", left: 0, top: 0, alignItems: "center" },
});
