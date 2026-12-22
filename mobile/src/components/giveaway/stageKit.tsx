/**
 * Shared pieces of the giveaway presentation stage ("Fast Lane"): palette, sizing in stage units, text fitting,
 * gradients and the brand chevron.
 *
 * Everything on the stage is sized in `u` = 1% of the stage width, so the same layout works on a 360px Android, a
 * 430px iPhone, the small editor preview and a desktop frame. Text never relies on measuring: fitFontSize() picks a
 * size from the length (all copy is length-capped), text wraps, and FitColumn scales a column down as a last resort.
 */
import { useEffect, useState, type ReactNode } from "react";
import { Platform, StyleSheet, Text, View, type LayoutChangeEvent, type StyleProp, type TextProps, type ViewStyle } from "react-native";

export const STAGE = {
  canvas: "#050506",
  ink: "#f4f4f5",
  inkSoft: "rgba(244,244,245,0.74)",
  inkFaint: "rgba(244,244,245,0.5)",
  /** Muted champagne: the reveal's only colour (owner decision D4). */
  champagne: "#d9c290",
  champagneSoft: "rgba(217,194,144,0.22)",
  rehearsal: "#fbbf24",
} as const;

/** Body face: the app's system font (SF / Roboto / system-ui), as in the rest of Shira Fit. */
export const STAGE_FONT = Platform.select({ web: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans Hebrew', sans-serif", default: undefined });

/**
 * Font size for a text that may wrap: `base` while the text is short, shrinking with the square root of its length
 * beyond `charsAtBase`, never below `min`. The square root keeps long copy readable instead of tiny.
 */
export function fitFontSize(text: string, base: number, min: number, charsAtBase: number): number {
  const len = [...text].length;
  if (len <= charsAtBase) return base;
  return Math.max(min, base * Math.sqrt(charsAtBase / len));
}

/** CSS gradient as a style: `backgroundImage` on web, `experimental_backgroundImage` on native (RN 0.76+). */
export function gradient(css: string): ViewStyle {
  return (Platform.OS === "web" ? { backgroundImage: css } : { experimental_backgroundImage: css }) as unknown as ViewStyle;
}

export const BACKDROP_STYLE: ViewStyle = {
  backgroundColor: STAGE.canvas,
  ...gradient(
    "radial-gradient(120% 60% at 50% -8%, rgba(255,255,255,0.10), rgba(255,255,255,0) 60%), radial-gradient(90% 55% at 50% 54%, rgba(255,255,255,0.045), rgba(255,255,255,0) 70%), linear-gradient(180deg, #0b0b0d 0%, #050506 70%)"
  ),
};

/** The logo's double chevron (»), drawn from four rotated bars so it needs no SVG dependency. `flip` points it left. */
export function Chevron({ size, color, flip, thickness }: { size: number; color: string; flip?: boolean; thickness?: number }) {
  const t = thickness ?? Math.max(2, size * 0.11);
  const arm = size * 0.42;
  const bar = (x: number, rot: string, y: number): ViewStyle => ({
    position: "absolute",
    left: x,
    top: y,
    width: arm,
    height: t,
    borderRadius: t / 4,
    backgroundColor: color,
    transform: [{ rotate: rot }],
  });
  const mid = size / 2 - t / 2;
  const off = arm * 0.35;
  return (
    <View style={{ width: size, height: size, transform: flip ? [{ scaleX: -1 }] : undefined }} pointerEvents="none">
      {[size * 0.12, size * 0.44].map((x) => (
        <View key={x}>
          <View style={bar(x, "45deg", mid - off)} />
          <View style={bar(x, "-45deg", mid + off)} />
        </View>
      ))}
    </View>
  );
}

/**
 * A column that scales itself down (to at most `minScale`) when its content is taller than the space it has, so the
 * longest allowed copy never overflows the stage. Normal copy is unaffected (scale 1).
 */
export function FitColumn({ children, style, minScale = 0.72 }: { children: ReactNode; style?: StyleProp<ViewStyle>; minScale?: number }) {
  const [boxH, setBoxH] = useState(0);
  const [contentH, setContentH] = useState(0);
  const scale = boxH > 0 && contentH > boxH ? Math.max(minScale, boxH / contentH) : 1;
  return (
    <View style={[styles.fitBox, style]} onLayout={(e: LayoutChangeEvent) => setBoxH(e.nativeEvent.layout.height)} pointerEvents="box-none">
      <View
        style={[styles.fitContent, scale !== 1 && { transform: [{ scale }] }]}
        onLayout={(e: LayoutChangeEvent) => setContentH(e.nativeEvent.layout.height)}
        pointerEvents="box-none"
      >
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fitBox: { flex: 1, justifyContent: "center", overflow: "visible" },
  fitContent: { alignItems: "center" },
});

/**
 * Stage text with an explicit paragraph direction. React Native Web gives every Text `dir="auto"`, which judges a line
 * like "22 משתתפים" by its first strong character and can lay a Hebrew line out left to right when it starts with a
 * number or nested text; the presentation language decides instead.
 */
export function StageText({ rtl, ...rest }: TextProps & { rtl: boolean }) {
  const dirProps = Platform.OS === "web" ? ({ dir: rtl ? "rtl" : "ltr" } as object) : {};
  return <Text {...dirProps} {...rest} />;
}

/** Tracking for uppercase eyebrows: wide when short, tighter as the label grows, so long custom labels stay tidy. */
export function eyebrowTracking(text: string, u: number, rtl: boolean): number {
  if (rtl) return 0.25 * u;
  const len = [...text].length;
  return len <= 14 ? 1.3 * u : len <= 24 ? 0.7 * u : 0.3 * u;
}

const NO_SELECT_STYLE_ID = "giveaway-no-select";

/**
 * Web only, while a full-screen giveaway view is open: no text selection, no iOS long-press callout (Copy / Look Up /
 * Save Image) and no context menu. On iPhone Safari a long press on the stage otherwise selects the logo, shows the
 * callout and cancels the press, so press-and-hold could never start the draw. Restored when the view closes.
 */
export function useSuppressLongPressSelection(active = true) {
  useEffect(() => {
    if (!active || Platform.OS !== "web" || typeof document === "undefined") return;
    let style = document.getElementById(NO_SELECT_STYLE_ID) as HTMLStyleElement | null;
    const created = !style;
    if (!style) {
      style = document.createElement("style");
      style.id = NO_SELECT_STYLE_ID;
      style.textContent =
        "body, body * { -webkit-touch-callout: none !important; -webkit-user-select: none !important; user-select: none !important; -webkit-tap-highlight-color: transparent !important; } body img { -webkit-user-drag: none !important; pointer-events: none !important; }";
      document.head.appendChild(style);
    }
    const prevent = (e: Event) => e.preventDefault();
    document.addEventListener("contextmenu", prevent, true);
    document.addEventListener("selectstart", prevent, true);
    window.getSelection?.()?.removeAllRanges();
    return () => {
      document.removeEventListener("contextmenu", prevent, true);
      document.removeEventListener("selectstart", prevent, true);
      if (created) style?.remove();
    };
  }, [active]);
}
