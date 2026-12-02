import { useCallback, useState } from "react";
import { useI18n } from "../context/I18nContext";
import { useToast } from "../context/ToastContext";
import { supabase } from "../lib/supabase";
import {
  applySubscriptionChange,
  previewSubscriptionChange,
  type SubscriptionChange,
  type SubscriptionPreview,
} from "../lib/subscriptionChanges";
import { subscriptionErrorMessage } from "../lib/subscriptionErrors";

/**
 * Preview → confirm → apply for one subscription change. The sheet shows the server's preview; confirming sends its token,
 * and a stale preview (the data changed meanwhile) replaces the sheet's content and asks again, never applying silently.
 */
export function useSubscriptionChange(subscriptionId: string | null, onApplied: (result: Record<string, unknown> | undefined) => void) {
  const { t } = useI18n();
  const { showToast } = useToast();
  const [change, setChange] = useState<SubscriptionChange | null>(null);
  const [preview, setPreview] = useState<SubscriptionPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);

  const start = useCallback(
    async (next: SubscriptionChange) => {
      if (busy) return;
      setBusy(true);
      setNotice(undefined);
      try {
        const res = await previewSubscriptionChange(supabase, subscriptionId, next);
        if (!res.ok) {
          showToast({ message: subscriptionErrorMessage((res as { error: string }).error, t), variant: "error" });
          return;
        }
        setChange(next);
        setPreview(res as SubscriptionPreview);
      } catch (e) {
        showToast({ message: subscriptionErrorMessage(e instanceof Error ? e.message : null, t), variant: "error" });
      } finally {
        setBusy(false);
      }
    },
    [busy, subscriptionId, showToast, t]
  );

  const close = useCallback(() => {
    setPreview(null);
    setChange(null);
    setNotice(undefined);
  }, []);

  const confirm = useCallback(
    async (futureAction: "remove" | "charge_regular_price" | null) => {
      if (!change || !preview || busy) return;
      setBusy(true);
      try {
        const withChoice = futureAction && (change.kind === "end" || change.kind === "delete") ? { ...change, future_action: futureAction } : change;
        const res = await applySubscriptionChange(supabase, subscriptionId, withChoice, preview.token);
        if (res.ok && res.action === "applied") {
          close();
          onApplied(res.result);
          return;
        }
        if (res.ok && res.action === "no_change") {
          close();
          showToast({ message: t("subscriptions.preview.noChange"), variant: "info" });
          return;
        }
        if (!res.ok && res.error === "preview_stale" && "preview" in res) {
          setPreview(res.preview);
          setNotice(t("subscriptions.preview.stale"));
          return;
        }
        showToast({ message: subscriptionErrorMessage(!res.ok ? res.error : null, t), variant: "error" });
      } catch (e) {
        showToast({ message: subscriptionErrorMessage(e instanceof Error ? e.message : null, t), variant: "error" });
      } finally {
        setBusy(false);
      }
    },
    [busy, change, close, onApplied, preview, showToast, subscriptionId, t]
  );

  return { start, confirm, close, preview, busy, notice, open: preview !== null };
}
