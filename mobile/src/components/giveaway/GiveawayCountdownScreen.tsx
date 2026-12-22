/**
 * Full-screen countdown to a scheduled giveaway, for recording Stories before the draw. Counts against the server
 * clock (see lib/giveaways/schedule.ts). Reaching zero never draws: the manager starts the draw from the giveaway.
 */
import { useEffect, useMemo, useState } from "react";
import { Modal, Pressable, StyleSheet, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { useKeepAwake } from "expo-keep-awake";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "../../context/I18nContext";
import { useReduceMotion } from "../../hooks/useReduceMotion";
import { resolveAllContent, type GiveawayContent, type GiveawayLanguage } from "../../lib/giveaways/content";
import { GiveawayStage } from "./GiveawayStage";
import { stageLabelsFor, useStageSize } from "./GiveawayPresentation";
import { useSuppressLongPressSelection } from "./stageKit";
import { AppIcon } from "../AppIcon";

type Props = {
  visible: boolean;
  language: GiveawayLanguage;
  title: string;
  prize: string;
  content: GiveawayContent;
  participantCount: number;
  scheduledAtMs: number | null;
  serverOffsetMs: number;
  onClose: () => void;
};

function KeepAwake() {
  useKeepAwake("giveaway-countdown");
  return null;
}

export function GiveawayCountdownScreen(props: Props) {
  if (!props.visible) return null;
  return <Body {...props} />;
}

function Body({ language, title, prize, content, participantCount, scheduledAtMs, serverOffsetMs, onClose }: Props) {
  const { t } = useI18n();
  const reduced = useReduceMotion();
  const insets = useSafeAreaInsets();
  const { width, height } = useStageSize();
  useSuppressLongPressSelection();
  const [chrome, setChrome] = useState(true);
  useEffect(() => {
    if (!chrome) return;
    const id = setTimeout(() => setChrome(false), 3000);
    return () => clearTimeout(id);
  }, [chrome]);
  const text = useMemo(() => resolveAllContent(content, language, { title, prize, count: participantCount }), [content, language, title, prize, participantCount]);
  const labels = useMemo(() => stageLabelsFor(language), [language]);
  return (
    <Modal visible animationType="fade" statusBarTranslucent presentationStyle="fullScreen" onRequestClose={onClose} supportedOrientations={["portrait"]}>
      <KeepAwake />
      <StatusBar hidden style="light" />
      <Pressable style={styles.root} onPress={() => setChrome(true)} accessible={false}>
        <View style={{ direction: language === "he" ? "rtl" : "ltr" }}>
          <GiveawayStage
            model={{ language, title, prize, text, entries: [] }}
            labels={labels}
            phase="countdownScreen"
            width={width}
            height={height}
            sequence={null}
            winner={null}
            drawStartAt={null}
            revealAt={null}
            scheduledAtMs={scheduledAtMs}
            serverOffsetMs={serverOffsetMs}
            reduced={reduced}
            insetTop={insets.top}
            insetBottom={insets.bottom}
          />
        </View>
        {chrome ? (
          <Pressable
            onPress={onClose}
            style={[styles.close, { top: insets.top + 12, start: 12 }]}
            accessibilityRole="button"
            accessibilityLabel={t("giveaways.present.close")}
            hitSlop={10}
          >
            <AppIcon name="close" size="md" color="#f4f4f5" />
          </Pressable>
        ) : null}
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#000", alignItems: "center", justifyContent: "center" },
  close: {
    position: "absolute",
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(24,24,28,0.72)",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(255,255,255,0.18)",
  },
});
