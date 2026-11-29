import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PaymentReminderCard } from "../components/PaymentReminderCard";
import { AccountBalanceChip, useAccountBalances } from "../components/AccountBalanceChip";
import { balanceKey } from "../lib/paymentReminders";
import { View, Text, SectionList, Pressable, Platform, Linking } from "react-native";
import { useLocalSearchParams, usePathname, useRouter, type Href } from "expo-router";
import { ReportDateRangeControls } from "../components/ReportDateRangeControls";
import { ListRowSkeleton } from "../components/ListRowSkeleton";
import { EmptyState } from "../components/EmptyState";
import { FadeSlideIn } from "../components/FadeSlideIn";
import { AnimatedOptionExpand } from "../components/AnimatedOptionExpand";
import { CrossfadeSwap } from "../components/CrossfadeSwap";
import { useCountUp } from "../hooks/useCountUp";
import { theme } from "../theme";
import { AddAccountPaymentModal } from "../components/AddAccountPaymentModal";
import { AddDiscountModal } from "../components/AddDiscountModal";
import { AppSearchSheet } from "../components/AppSearchSheet";
import { ReversePaymentModal } from "../components/ReversePaymentModal";
import { supabase } from "../lib/supabase";
import { athletePickerLabel, athleteSearchSubtitle } from "../lib/displayName";

import { isValidISODateString, lastNDaysRangeISO } from "../lib/isoDate";
import { formatISODateFull } from "../lib/dateFormat";
import type { AthleteAccountPayment, ParticipantHistoryRow, SubscriptionChargeHistoryRow } from "../types/database";
import { useI18n } from "../context/I18nContext";
import { useToast } from "../context/ToastContext";
import { useAppAlert } from "../context/AppAlertContext";
import { useAuth } from "../context/AuthContext";
import {
  fetchHiddenRegistrationKeys,
  fetchHiddenRegistrationKeysResult,
  hiddenRegistrationKey,
} from "../lib/superUserHidden";
import { getDocumentPdfSignedUrl, logDocumentEvent } from "../lib/documents";
import {
  coerceSessionPaymentMethodKey,
  normalizePaymentMethodKey,
  paymentMethodHistoryLabel,
  isSessionPaymentRecorded,
  type SessionPaymentMethodKey,
} from "../lib/paymentMethod";
import {
  type AthleteFamily,
  type AthleteFamilyMember,
  memberPayeeKey,
  fetchAthleteFamilyForPayeeResult,
  resolveFamilyMemberByPayee,
} from "../lib/athleteFamilies";
import {
  lookupFailures,
  reportStateAfterLoad,
  type LookupFailure,
  type ParticipantHistoryReportState,
} from "../lib/participantHistoryLoad";
import { RefreshFailedNotice } from "../components/RefreshFailedNotice";
import type { PricingRateTierRow } from "../lib/pricingRates";
import {
  computeBillingSummary,
  historyForMember,
  isManualParticipantRow,
  mergedHistorySections,
  parseMoney,
  rosterOverrideKey,
  type Athlete,
  type PickerRow,
  type QuickLinked,
} from "../lib/participantHistoryHelpers";
import { fetchSessionBillingPriceIls } from "../lib/sessionSlotPrice";
import { participantHistoryStyles as styles } from "./participantHistoryStyles";
import { PaymentHistoryRow } from "../components/PaymentHistoryRow";
import { SubscriptionChargeHistoryRow as SubscriptionChargeHistoryRowView } from "../components/SubscriptionChargeHistoryRow";
import { SessionHistoryRow } from "../components/SessionHistoryRow";
import { EditSessionAmountModal } from "../components/EditSessionAmountModal";
import { rowFlipFor } from "../lib/layoutDirection";
import { displayTimeRange, displayMoney } from "../lib/displayFormat";
import { useScreenContentStyle } from "../hooks/useScreenLayout";
import { pluralKey } from "../lib/pluralKey";
import { ReportPageHeader } from "../components/ReportPageHeader";
import { usePerfScreen } from "../hooks/usePerfScreen";

export default function ParticipantHistoryScreen({
  hideTitle = false,
  headerExtra,
}: { hideTitle?: boolean; headerExtra?: ReactNode } = {}) {
  const { presetUserId, presetManualId, presetStart, presetEnd } = useLocalSearchParams<{
    presetUserId?: string;
    presetManualId?: string;
    presetStart?: string;
    presetEnd?: string;
  }>();
  const presetUid =
    typeof presetUserId === "string" ? presetUserId : Array.isArray(presetUserId) ? presetUserId[0] : undefined;
  const presetManual =
    typeof presetManualId === "string"
      ? presetManualId
      : Array.isArray(presetManualId)
        ? presetManualId[0]
        : undefined;
  const presetStartIso =
    typeof presetStart === "string" ? presetStart : Array.isArray(presetStart) ? presetStart[0] : undefined;
  const presetEndIso =
    typeof presetEnd === "string" ? presetEnd : Array.isArray(presetEnd) ? presetEnd[0] : undefined;
  const awaitingPresetAthlete = !!(presetUid || presetManual);
  const { language, t, isRTL } = useI18n();
  const screenContent = useScreenContentStyle("standard", { selfInset: theme.spacing.md });
  /** Web sets `html dir=rtl`; extra row-reverse there mirrors layout twice. */
  const rtlRowFlip = rowFlipFor(isRTL);
  const { showToast } = useToast();
  const { showConfirm } = useAppAlert();
  const { profile } = useAuth();
  const isSuperUser = profile?.is_super_user === true;
  const [hiddenKeys, setHiddenKeys] = useState<Set<string>>(new Set());
  const [receiptBySourceId, setReceiptBySourceId] = useState<
    Record<string, { id: string; document_number: string; pdf_url: string | null; signature_hash: string | null }>
  >({});
  const pathname = usePathname();
  const router = useRouter();
  const isCoachHistory = pathname?.startsWith("/coach/participant-history") ?? false;
  /** Dedicated route or Reports hub athlete tab (embedded via ManagerReportsScreen). */
  const isManagerHistory =
    (pathname?.startsWith("/manager/participant-history") ?? false) ||
    (pathname?.startsWith("/manager/reports") ?? false);
  /** Studio finance (account payments, balance, receipts) is manager-only (RLS + RPCs); coaches see sessions and attendance. */
  const showFinance = !isCoachHistory;
  const pickerBalances = useAccountBalances(isManagerHistory);

  const openSession = useCallback(
    (sessionId: string) => {
      const href = (
        isCoachHistory ? `/(app)/coach/session/${sessionId}` : `/(app)/manager/session/${sessionId}`
      ) as Href;
      router.push(href);
    },
    [isCoachHistory, router]
  );
  const [start, setStart] = useState(() => {
    if (presetStartIso && isValidISODateString(presetStartIso.trim())) return presetStartIso.trim();
    return lastNDaysRangeISO(30).start;
  });
  const [end, setEnd] = useState(() => {
    if (presetEndIso && isValidISODateString(presetEndIso.trim())) return presetEndIso.trim();
    return lastNDaysRangeISO(30).end;
  });
  const [presetResolved, setPresetResolved] = useState(!awaitingPresetAthlete);
  const [athleteId, setAthleteId] = useState<string>("");
  const [athleteLabel, setAthleteLabel] = useState<string>("");
  const [phone, setPhone] = useState(""); // used as RPC filter; set from athlete selection
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQ, setPickerQ] = useState("");
  const [athletes, setAthletes] = useState<PickerRow[]>([]);
  const [athletesLoading, setAthletesLoading] = useState(false);
  const [loading, setLoading] = useState(false);
  usePerfScreen("participantHistory", !loading);
  const [hasSearched, setHasSearched] = useState(false);
  const [rows, setRows] = useState<ParticipantHistoryRow[]>([]);
  const [accountPayments, setAccountPayments] = useState<AthleteAccountPayment[]>([]);
  const [coveredRegistrationIds, setCoveredRegistrationIds] = useState<Set<string>>(new Set());
  const [subscriptionCharges, setSubscriptionCharges] = useState<SubscriptionChargeHistoryRow[]>([]);
  const [globalTiers, setGlobalTiers] = useState<PricingRateTierRow[]>([]);
  const [athleteTiers, setAthleteTiers] = useState<PricingRateTierRow[]>([]);
  const [globalKickboxTiers, setGlobalKickboxTiers] = useState<PricingRateTierRow[]>([]);
  const [sessionCustomPriceById, setSessionCustomPriceById] = useState<Record<string, number | null>>({});
  const [sessionRosterPriceByKey, setSessionRosterPriceByKey] = useState<Record<string, number>>({});
  const [sessionKickboxById, setSessionKickboxById] = useState<Record<string, boolean>>({});
  const [sessionCoachById, setSessionCoachById] = useState<Record<string, string>>({});
  const [payeeIsManual, setPayeeIsManual] = useState(false);
  const [familyContext, setFamilyContext] = useState<AthleteFamily | null>(null);
  const [memberScopeKey, setMemberScopeKey] = useState<string | null>(null);
  const [athleteTiersByMember, setAthleteTiersByMember] = useState<Record<string, PricingRateTierRow[]>>({});
  const [addPayOpen, setAddPayOpen] = useState(false);
  const [addDiscountOpen, setAddDiscountOpen] = useState(false);
  const [editAccountPayment, setEditAccountPayment] = useState<AthleteAccountPayment | null>(null);
  const [deletingPaymentId, setDeletingPaymentId] = useState<string | null>(null);
  const [reversePaymentId, setReversePaymentId] = useState<string | null>(null);
  /** True after a successful Load for the current athlete/date range (hides billing card on fetch error). */
  const [reportReady, setReportReady] = useState(false);
  /**
   * Whether what is on screen can be trusted (participantHistoryLoad): a failed lookup that the amounts depend on never
   * shows as an empty or complete report. `completeReportKeyRef` = the selection (athlete, payee kind, dates) whose report
   * on screen came from a load where every required lookup succeeded — only that same selection's failed background
   * refresh may keep it, marked out of date. Another athlete's figures never stand in for this one's.
   */
  const [reportState, setReportState] = useState<ParticipantHistoryReportState>({ kind: "ok", missingDetails: [] });
  const completeReportKeyRef = useRef<string | null>(null);
  const selectionKey = `${athleteId}|${payeeIsManual ? "m" : "u"}|${start.trim()}|${end.trim()}`;
  const selectionKeyRef = useRef(selectionKey);
  useLayoutEffect(() => {
    selectionKeyRef.current = selectionKey;
  }, [selectionKey]);
  const [emptyHint, setEmptyHint] = useState<string>(t("participantHistory.emptyDefault"));
  const [editAmountOpen, setEditAmountOpen] = useState(false);
  const [editAmountBusy, setEditAmountBusy] = useState(false);
  const [editAmountStr, setEditAmountStr] = useState("");
  const [editMethod, setEditMethod] = useState<SessionPaymentMethodKey | "">("");
  const [editReg, setEditReg] = useState<ParticipantHistoryRow | null>(null);
  const [policyBusyId, setPolicyBusyId] = useState<string | null>(null);
  const [removingRegId, setRemovingRegId] = useState<string | null>(null);
  const [attendanceBusyId, setAttendanceBusyId] = useState<string | null>(null);
  const [expandedAttendanceId, setExpandedAttendanceId] = useState<string | null>(null);
  const [hideToggleBusyKey, setHideToggleBusyKey] = useState<string | null>(null);

  function interpolateName(template: string, name: string) {
    return template.replace(/\{name\}/g, name);
  }

  function memberForRow(reg: ParticipantHistoryRow): AthleteFamilyMember | null {
    if (!familyContext) return null;
    return familyContext.members.find((m) => m.id === reg.athlete_user_id) ?? null;
  }

  function memberKeyForRow(reg: ParticipantHistoryRow): string | null {
    const m = memberForRow(reg);
    if (m) return memberPayeeKey(m.kind, m.id);
    if (familyContext) return memberPayeeKey(payeeIsManual ? "manual" : "app", reg.athlete_user_id);
    return null;
  }

  function isManualHistoryRow(reg: ParticipantHistoryRow): boolean {
    return isManualParticipantRow(reg, familyContext, athleteId, payeeIsManual);
  }

  function showError(msg: string) {
    showToast({ message: t("common.error"), detail: msg, variant: "error" });
  }

  async function openReceipt(doc: { id: string; pdf_url: string | null; signature_hash: string | null }) {
    if (!doc.pdf_url) {
      showToast({ message: t("ui.participantHistory.pdfNotReady"), variant: "error" });
      return;
    }
    try {
      const url = await getDocumentPdfSignedUrl(doc.pdf_url, doc.signature_hash ?? doc.id);
      await logDocumentEvent(doc.id, "document_viewed");
      if (Platform.OS === "web") window.open(url, "_blank", "noopener,noreferrer");
      else await Linking.openURL(url);
    } catch (e) {
      showError(e instanceof Error ? e.message : String(e));
    }
  }

  async function reverseSubscriptionPayment(reason: string) {
    if (!reversePaymentId) return;
    setDeletingPaymentId(reversePaymentId);
    const { data, error } = await supabase.rpc("manager_reverse_account_payment", { p_payment_id: reversePaymentId, p_reason: reason });
    setDeletingPaymentId(null);
    const code = error ? error.message : data?.ok === true ? null : String(data?.error ?? "failed");
    if (code) {
      showError(code === "has_receipt_history" ? t("billing.cannotDeleteReceiptedPaymentMessage") : code);
      return;
    }
    setReversePaymentId(null);
    showToast({ message: t("billing.paymentReversedToast"), variant: "success" });
    await load({ silent: true });
  }

  function confirmDeleteAccountPayment(paymentId: string) {
    showConfirm({
      title: t("ui.participantHistory.confirm"),
      message: t("billing.deletePaymentConfirm"),
      cancelLabel: t("common.cancel"),
      confirmLabel: t("billing.deletePayment"),
      confirmVariant: "danger",
      onConfirm: () => {
        void (async () => {
          setDeletingPaymentId(paymentId);
          const { error } = await supabase.from("athlete_account_payments").delete().eq("id", paymentId);
          setDeletingPaymentId(null);
          if (error) {
            showError(
              error.message.includes("account_payment_locked_receipt_issued")
                ? t("billing.cannotModifyPaymentMessage")
                : error.message.includes("account_payment_has_receipt_history")
                  ? t("billing.cannotDeleteReceiptedPaymentMessage")
                  : error.message.includes("account_payment_reversed_immutable")
                    ? t("billing.cannotModifyReversedPaymentMessage")
                    : error.message
            );
            return;
          }
          showToast({ message: t("billing.paymentDeleted"), variant: "success" });
          await load({ silent: true });
        })();
      },
    });
  }

  async function applyLateCancellationCharge(cancellationId: string, charge: boolean) {
    if (policyBusyId) return;
    setPolicyBusyId(`lc:${cancellationId}`);
    try {
      const { data, error } = await supabase.rpc("manager_set_cancellation_charge", {
        p_cancellation_id: cancellationId,
        p_charge: charge,
      });
      if (error) {
        showError(error.message);
        return;
      }
      if (data?.ok !== true) {
        const code = String(data?.error ?? "failed");
        showError(code === "not_late_cancellation" ? t("managerSession.notLateCancellationError") : code);
        return;
      }
      await load({ silent: true });
    } finally {
      setPolicyBusyId(null);
    }
  }

  async function setCancellationPenaltyCollected(
    cancellationId: string,
    amount: number,
    paymentMethod: SessionPaymentMethodKey | ""
  ) {
    const { data, error } = await supabase.rpc("manager_set_cancellation_penalty_collected", {
      p_cancellation_id: cancellationId,
      p_collected_ils: amount,
      p_payment_method: paymentMethod || null,
    });
    if (error) {
      showError(error.message);
      return;
    }
    if (data?.ok !== true) {
      showError(String(data?.error ?? "failed"));
      return;
    }
    await load({ silent: true });
  }

  async function markCancellationPenaltyFull(
    cancellationId: string,
    sessionId: string,
    userId: string,
    paymentMethod: SessionPaymentMethodKey | ""
  ) {
    if (policyBusyId) return;
    setPolicyBusyId(`lc:${cancellationId}`);
    try {
      let amount: number;
      try {
        amount = await fetchSessionBillingPriceIls(supabase, sessionId, userId);
      } catch (e) {
        showError(e instanceof Error ? e.message : String(e));
        return;
      }
      if (amount <= 0) return;
      await setCancellationPenaltyCollected(cancellationId, amount, paymentMethod);
    } finally {
      setPolicyBusyId(null);
    }
  }

  async function resetCancellationPenaltyCollected(cancellationId: string) {
    if (policyBusyId) return;
    setPolicyBusyId(`lc:${cancellationId}`);
    try {
      await setCancellationPenaltyCollected(cancellationId, 0, "");
    } finally {
      setPolicyBusyId(null);
    }
  }

  async function applyNoShowCharge(reg: ParticipantHistoryRow, charge: boolean) {
    const key = `ns:${reg.registration_id}`;
    if (policyBusyId) return;
    setPolicyBusyId(key);
    try {
      const isManualRow = isManualHistoryRow(reg);
      const res = isManualRow
        ? await supabase.rpc("set_manual_participant_attendance", {
            p_session_id: reg.session_id,
            p_manual_participant_id: reg.athlete_user_id,
            p_status: "absent",
            p_payment_method: null,
            p_amount_paid: null,
            p_charge_no_show: charge,
          })
        : await supabase.rpc("set_registration_attendance", {
            p_session_id: reg.session_id,
            p_user_id: reg.athlete_user_id,
            p_status: "absent",
            p_payment_method: null,
            p_amount_paid: null,
            p_charge_no_show: charge,
          });
      if (res.error) {
        showError(res.error.message);
        return;
      }
      if (res.data?.ok !== true) {
        showError(String(res.data?.error ?? "failed"));
        return;
      }
      await load({ silent: true });
    } finally {
      setPolicyBusyId(null);
    }
  }

  async function applyAttendance(reg: ParticipantHistoryRow, status: "unset" | "arrived" | "absent") {
    const key = `att:${reg.registration_id}`;
    if (attendanceBusyId) return;
    const current =
      reg.attended === true ? "arrived" : reg.attended === false ? "absent" : "unset";
    if (current === status) return;

    setAttendanceBusyId(key);
    try {
      const isManualRow = isManualHistoryRow(reg);
      const chargeNoShow = status === "absent" && reg.charge_no_show === true;
      const hasPay = isSessionPaymentRecorded(reg.payment_method);
      const method =
        status === "arrived" && hasPay
          ? normalizePaymentMethodKey(reg.payment_method) === "(none)"
            ? null
            : reg.payment_method
          : status === "absent" && chargeNoShow && hasPay
            ? reg.payment_method
            : null;
      const amtRaw = method != null ? parseMoney(reg.amount_paid) : null;
      const amountPaid = amtRaw !== null && amtRaw >= 0 ? amtRaw : null;

      const res = isManualRow
        ? await supabase.rpc("set_manual_participant_attendance", {
            p_session_id: reg.session_id,
            p_manual_participant_id: reg.athlete_user_id,
            p_status: status,
            p_payment_method: method,
            p_amount_paid: amountPaid,
            p_charge_no_show: chargeNoShow,
          })
        : await supabase.rpc("set_registration_attendance", {
            p_session_id: reg.session_id,
            p_user_id: reg.athlete_user_id,
            p_status: status,
            p_payment_method: method,
            p_amount_paid: amountPaid,
            p_charge_no_show: chargeNoShow,
          });
      if (res.error) {
        showError(res.error.message);
        return;
      }
      if (res.data?.ok !== true) {
        showError(String(res.data?.error ?? "failed"));
        return;
      }
      await load({ silent: true });
      setExpandedAttendanceId(null);
    } finally {
      setAttendanceBusyId(null);
    }
  }

  function openEditAmount(reg: ParticipantHistoryRow) {
    setEditReg(reg);
    const raw = reg.amount_paid;
    const s = raw !== null && raw !== undefined && String(raw).trim() !== "" ? String(raw) : "";
    setEditAmountStr(s);
    setEditMethod(coerceSessionPaymentMethodKey(reg.payment_method, ""));
    setEditAmountOpen(true);
  }

  async function saveEditAmount() {
    if (!editReg) return;
    if (!athleteId) return;
    const method = editMethod.length > 0 ? editMethod : null;
    const amtTrim = editAmountStr.replace(",", ".").trim();
    const amt = amtTrim.length === 0 ? null : Number.parseFloat(amtTrim);
    if (amt !== null && (!Number.isFinite(amt) || amt < 0)) {
      showError(t("ui.participantHistory.enterAValidAmount0"));
      return;
    }
    if (method === null && amt !== null) {
      showError(t("ui.participantHistory.chooseAPaymentMethodToSet"));
      return;
    }

    // Preserve current attendance + payment method; only allowed when attended=true.
    const status = "arrived";

    setEditAmountBusy(true);
    const isManualRow = isManualHistoryRow(editReg);
    const res = isManualRow
      ? await supabase.rpc("set_manual_participant_attendance", {
          p_session_id: editReg.session_id,
          p_manual_participant_id: editReg.athlete_user_id,
          p_status: status,
          p_payment_method: method,
          p_amount_paid: amt,
          p_charge_no_show: false,
        })
      : await supabase.rpc("set_registration_attendance", {
          p_session_id: editReg.session_id,
          p_user_id: editReg.athlete_user_id,
          p_status: status,
          p_payment_method: method,
          p_amount_paid: amt,
          p_charge_no_show: false,
        });
    setEditAmountBusy(false);

    if (res.error) {
      showError(res.error.message);
      return;
    }
    if (res.data?.ok !== true) {
      showError(String(res.data?.error ?? "failed"));
      return;
    }
    setEditAmountOpen(false);
    setEditReg(null);
    await load({ silent: true });
  }

  function confirmRemoveRegistration(reg: ParticipantHistoryRow) {
    const name = (reg.athlete_name || athleteLabel).trim() || (t("ui.participantHistory.thisAthlete"));
    const when = `${formatISODateFull(reg.session_date, language)} · ${displayTimeRange(reg.start_time, reg.duration_minutes ?? 60)}`;
    showConfirm({
      title: t("participantHistory.removeRegistrationTitle"),
      message: t("participantHistory.removeRegistrationMessage").replace("{name}", name).replace("{when}", when),
      cancelLabel: t("common.cancel"),
      confirmLabel: t("participantHistory.removeRegistration"),
      confirmVariant: "danger",
      onConfirm: () => void removeRegistration(reg),
    });
  }

  async function removeRegistration(reg: ParticipantHistoryRow) {
    if (!athleteId || removingRegId) return;
    setRemovingRegId(reg.registration_id);
    try {
      const isManualRow = isManualHistoryRow(reg);
      const res = isManualRow
        ? await supabase.rpc("remove_manual_participant_from_session", {
            p_session_id: reg.session_id,
            p_manual_participant_id: reg.athlete_user_id,
          })
        : await supabase.rpc(isManagerHistory ? "manager_remove_athlete" : "coach_remove_athlete", {
            p_session_id: reg.session_id,
            p_user_id: reg.athlete_user_id,
          });
      if (res.error) {
        showError(res.error.message);
        return;
      }
      if (res.data?.ok !== true) {
        showError(String(res.data?.error ?? "failed"));
        return;
      }
      showToast({ message: t("participantHistory.registrationRemoved"), variant: "success" });
      await load({ silent: true });
    } finally {
      setRemovingRegId(null);
    }
  }

  async function toggleHideAthlete(reg: ParticipantHistoryRow, currentlyHidden: boolean) {
    const key = hiddenRegistrationKey(reg.session_id, reg.athlete_user_id);
    if (hideToggleBusyKey) return;
    setHideToggleBusyKey(key);
    try {
      const rpcName = currentlyHidden ? "super_user_unhide_registration" : "super_user_hide_registration";
      const { data, error } = await supabase.rpc(rpcName, {
        p_session_id: reg.session_id,
        p_user_id: reg.athlete_user_id,
      });
      if (error) {
        showError(error.message);
        return;
      }
      if (data?.ok !== true) {
        showError(String(data?.error ?? "failed"));
        return;
      }
      showToast({ message: t(currentlyHidden ? "superUser.unhidden" : "superUser.hidden"), variant: "success" });
      setHiddenKeys(await fetchHiddenRegistrationKeys([...new Set(rows.map((r) => r.session_id))]));
    } finally {
      setHideToggleBusyKey(null);
    }
  }

  function confirmToggleHideAthlete(reg: ParticipantHistoryRow) {
    const currentlyHidden = hiddenKeys.has(hiddenRegistrationKey(reg.session_id, reg.athlete_user_id));
    const name = (reg.athlete_name || athleteLabel).trim() || (t("ui.participantHistory.thisAthlete"));
    showConfirm({
      title: t(currentlyHidden ? "superUser.unhideConfirmTitle" : "superUser.hideConfirmTitle"),
      message: interpolateName(t(currentlyHidden ? "superUser.unhideConfirmMessage" : "superUser.hideConfirmMessage"), name),
      cancelLabel: t("common.cancel"),
      confirmLabel: t(currentlyHidden ? "superUser.unhideAction" : "superUser.hideAction"),
      confirmVariant: currentlyHidden ? "primary" : "danger",
      onConfirm: () => void toggleHideAthlete(reg, currentlyHidden),
    });
  }

  // In a family report, the member the list and totals are narrowed to (null = the whole family). The family's data is
  // already loaded, so switching only filters it; the current-balance card stays family-wide.
  const scopedMember =
    familyContext?.members.find((m) => memberPayeeKey(m.kind, m.id) === memberScopeKey) ?? null;
  const scoped = useMemo(
    () =>
      scopedMember
        ? historyForMember(scopedMember, rows, accountPayments, subscriptionCharges)
        : { rows, payments: accountPayments, charges: subscriptionCharges },
    [scopedMember, rows, accountPayments, subscriptionCharges]
  );
  // New payments / discounts go to the member on screen, or to the picked athlete for the whole family.
  const actionPayee = scopedMember
    ? { id: scopedMember.id, isManual: scopedMember.kind === "manual", label: scopedMember.name?.trim() || athleteLabel }
    : { id: athleteId, isManual: payeeIsManual, label: athleteLabel };
  const subscriptionChargesIls = useMemo(
    () => scoped.charges.reduce((sum, c) => sum + (parseMoney(c.amount_ils) ?? 0), 0),
    [scoped.charges]
  );

  const sections = useMemo(() => {
    if (!hasSearched) return [];
    return scopedMember
      ? mergedHistorySections(scoped.rows, scoped.payments, scopedMember.name?.trim() || "—", null, scoped.charges)
      : mergedHistorySections(scoped.rows, scoped.payments, athleteLabel, familyContext, scoped.charges);
  }, [hasSearched, scoped, scopedMember, athleteLabel, familyContext]);

  const billingSummary = useMemo(() => {
    if (!hasSearched || !athleteId) return null;
    return computeBillingSummary(
      scoped.rows,
      scoped.payments,
      globalTiers,
      athleteTiers,
      globalKickboxTiers,
      sessionCustomPriceById,
      sessionKickboxById,
      sessionRosterPriceByKey,
      isManualHistoryRow,
      familyContext ? athleteTiersByMember : undefined,
      familyContext ? memberKeyForRow : undefined,
      coveredRegistrationIds,
      subscriptionChargesIls
    );
  }, [
    hasSearched,
    athleteId,
    scoped,
    globalTiers,
    athleteTiers,
    athleteTiersByMember,
    familyContext,
    globalKickboxTiers,
    sessionCustomPriceById,
    sessionKickboxById,
    sessionRosterPriceByKey,
    payeeIsManual,
    coveredRegistrationIds,
    subscriptionChargesIls,
  ]);

  const billingReceivedDisplay = useCountUp(billingSummary?.received ?? 0);
  const billingExpectedDisplay = useCountUp(billingSummary?.expected ?? 0);
  const billingBalanceDisplay = useCountUp(billingSummary?.balance ?? 0);
  const billingDiscountDisplay = useCountUp(billingSummary?.discountTotal ?? 0);

  // Performance Phase 5: the family effect below and load() both ask for the same athlete's family at the same moment;
  // the second caller shares the request still in flight (nothing is cached once it settles).
  const familyInFlightRef = useRef<{ key: string; promise: ReturnType<typeof fetchAthleteFamilyForPayeeResult> } | null>(null);
  const fetchFamilyShared = useCallback((id: string, manual: boolean) => {
    const key = `${manual ? "m" : "u"}:${id}`;
    const running = familyInFlightRef.current;
    if (running && running.key === key) return running.promise;
    const promise = fetchAthleteFamilyForPayeeResult(id, manual);
    familyInFlightRef.current = { key, promise };
    const clear = () => {
      if (familyInFlightRef.current?.promise === promise) familyInFlightRef.current = null;
    };
    promise.then(clear, clear);
    return promise;
  }, []);

  useEffect(() => {
    // Another athlete opens on the whole family again, not on a member of the previous family.
    setMemberScopeKey(null);
  }, [athleteId, payeeIsManual]);

  useEffect(() => {
    if (!athleteId) {
      setFamilyContext(null);
      return;
    }
    void (async () => {
      // On failure keep what is there: load() reports the failure (a failed lookup is not "no family").
      const { family, error } = await fetchFamilyShared(athleteId, payeeIsManual);
      if (!error) setFamilyContext(family);
    })();
  }, [athleteId, payeeIsManual, fetchFamilyShared]);

  useEffect(() => {
    const uid = presetUid;
    if (!uid) return;
    void (async () => {
      const { data, error } = await supabase
        .from("profiles")
        .select("full_name, username, phone")
        .eq("user_id", uid)
        .maybeSingle();
      if (error || !data) {
        setPresetResolved(true);
        return;
      }
      setAthleteId(uid);
      setPayeeIsManual(false);
      setAthleteLabel(athletePickerLabel(data.full_name ?? "", data.phone));
      setPhone((data.phone ?? "").trim());
      setPresetResolved(true);
    })();
  }, [presetUid]);

  useEffect(() => {
    const mid = presetManual;
    if (!mid || presetUid) return;
    void (async () => {
      const { data, error } = await supabase
        .from("manual_participants")
        .select("full_name, phone, linked_user_id")
        .eq("id", mid)
        .maybeSingle();
      if (error || !data) {
        setPresetResolved(true);
        return;
      }
      const linked = (data.linked_user_id ?? "").trim() || null;
      setAthleteId(linked ?? mid);
      setPayeeIsManual(!linked);
      setAthleteLabel(
        `${data.full_name} · ${data.phone ?? ""} · ${
          linked
            ? t("ui.participantHistory.quickAddLink")
            : t("ui.participantHistory.noAccount")
        }`
      );
      setPhone((data.phone ?? "").trim());
      setPresetResolved(true);
    })();
  }, [presetManual, presetUid, language, t]);

  useEffect(() => {
    if (presetStartIso && isValidISODateString(presetStartIso.trim())) {
      setStart(presetStartIso.trim());
    }
    if (presetEndIso && isValidISODateString(presetEndIso.trim())) {
      setEnd(presetEndIso.trim());
    }
  }, [presetStartIso, presetEndIso]);

  const loadAthletes = useCallback(async (termRaw: string) => {
    const q = termRaw.trim();
    setAthletesLoading(true);
    let query = supabase
      .from("profiles")
      .select("user_id, full_name, username, phone")
      .in("role", ["athlete", "coach"])
      .is("disabled_at", null)
      .order("full_name", { ascending: true })
      .limit(200);
    if (q.length > 0) {
      query = query.or(`full_name.ilike.%${q}%,username.ilike.%${q}%,phone.ilike.%${q}%`);
    }
    const { data, error } = await query;

    let mQuery = supabase
      .from("manual_participants")
      .select("id, full_name, phone, linked_user_id")
      .is("disabled_at", null)
      .order("full_name", { ascending: true })
      .limit(200);
    if (q.length > 0) {
      mQuery = mQuery.or(`full_name.ilike.%${q}%,phone.ilike.%${q}%`);
    }
    const { data: mData, error: mErr } = await mQuery;

    setAthletesLoading(false);
    if (error) {
      setAthletes([]);
      return;
    }
    const base = ((data as Athlete[]) ?? []).map((a) => ({ kind: "athlete" as const, ...a }));
    const quick = mErr ? [] : (((mData as QuickLinked[]) ?? []).map((m) => ({ kind: "quick" as const, ...m })));

    const seen = new Set<string>(base.map((b) => b.user_id));
    // Dedup linked quick entries that already appear in the athlete list.
    // Unlinked quick adds (linked_user_id = null) should always show.
    const quickDedup = quick.filter((m) => (m.linked_user_id ? !seen.has(m.linked_user_id) : true));
    setAthletes([...quickDedup, ...base]);
  }, []);

  const loadSeqRef = useRef(0);

  const load = useCallback(async (opts?: { silent?: boolean }) => {
    const myKey = `${athleteId}|${payeeIsManual ? "m" : "u"}|${start.trim()}|${end.trim()}`;
    // A load for a selection that is no longer on screen (e.g. the refresh after an action on athlete A, finishing after
    // switching to athlete B) does nothing, and does not void the current selection's load.
    if (selectionKeyRef.current !== myKey) return;
    const mySeq = ++loadSeqRef.current;
    const isCurrent = () => mySeq === loadSeqRef.current && selectionKeyRef.current === myKey;
    const silent = opts?.silent === true;
    const s = start.trim();
    const e = end.trim();
    if (!isValidISODateString(s) || !isValidISODateString(e)) {
      showError(t("ui.participantHistory.pleaseChooseValidStartAndEnd"));
      return;
    }
    if (s > e) {
      showError(t("ui.participantHistory.startDateMustBeOnOr"));
      return;
    }
    if (!athleteId) {
      showError(t("ui.participantHistory.chooseAnAthleteFirst"));
      return;
    }
    if (!silent) {
      setLoading(true);
      setReportReady(false);
      setReportState({ kind: "ok", missingDetails: [] });
      if (completeReportKeyRef.current !== myKey) {
        // A different selection's rows / totals must not stay on screen, under this athlete's name, while this loads.
        completeReportKeyRef.current = null;
        setRows([]);
        setAccountPayments([]);
        setCoveredRegistrationIds(new Set());
        setSubscriptionCharges([]);
        setReceiptBySourceId({});
      }
    }

    // A lookup the amounts depend on failed: never show totals computed without it. A first load (or anything without a
    // complete report on screen) shows an error + retry instead of rows / totals — it used to clear the report and leave
    // "No records" behind once the toast was gone. A background refresh keeps the complete report it had, marked out of
    // date. Nothing is saved anywhere; this only decides what is shown.
    const failLoad = (failures: LookupFailure[]) => {
      const state = reportStateAfterLoad(failures, { silent, hasCompleteReport: completeReportKeyRef.current === myKey });
      if (state.kind === "failed") {
        completeReportKeyRef.current = null;
        setRows([]);
        setAccountPayments([]);
        setCoveredRegistrationIds(new Set());
        setSubscriptionCharges([]);
        setReceiptBySourceId({});
        setReportReady(false);
        setHasSearched(true);
      }
      setReportState(state);
      setLoading(false);
      if (state.kind !== "ok") showError(state.message);
    };

    const familyRes = await fetchFamilyShared(athleteId, payeeIsManual);
    if (!isCurrent()) return;
    if (familyRes.error) {
      // Without the family the report would silently cover one member only (other members' sessions and payments missing).
      failLoad(lookupFailures({ family: familyRes }));
      return;
    }
    const activeFamily = familyRes.family;
    setFamilyContext(activeFamily);

    const familyId = activeFamily?.id ?? null;
    const familyMembers = activeFamily?.members ?? [];
    const phoneArg =
      familyId ? null : phone.trim().length > 0 ? phone.trim() : null;

    const histPromise = supabase.rpc("participant_registration_history", {
      p_start: s,
      p_end: e,
      p_phone_search: phoneArg,
      p_athlete_key: familyId ? null : athleteId,
      p_family_id: familyId,
    });

    const pricePromise = supabase
      .from("session_capacity_pricing")
      .select("max_participants, price_ils, is_kickbox, effective_from, effective_to");

    let acctPromise;
    if (!showFinance) {
      acctPromise = Promise.resolve({ data: [] as AthleteAccountPayment[], error: null });
    } else if (familyId && familyMembers.length > 0) {
      const orParts = familyMembers.map(
        (m) => `and(payee_id.eq.${m.id},payee_is_manual.eq.${m.kind === "manual"})`
      );
      acctPromise = supabase
        .from("athlete_account_payments")
        .select("id, payee_id, payee_is_manual, amount_ils, payment_method, note, payer_name, paid_at, created_at, created_by, reversed_at, reversed_by, source_subscription_id")
        .gte("paid_at", s)
        .lte("paid_at", e)
        .or(orParts.join(","))
        .order("paid_at", { ascending: false });
    } else {
      acctPromise = supabase
        .from("athlete_account_payments")
        .select("id, payee_id, payee_is_manual, amount_ils, payment_method, note, payer_name, paid_at, created_at, created_by, reversed_at, reversed_by, source_subscription_id")
        .gte("paid_at", s)
        .lte("paid_at", e)
        .eq("payee_id", athleteId)
        .eq("payee_is_manual", payeeIsManual)
        .order("paid_at", { ascending: false });
    }

    // Net subscription charges (recurring/proration minus reversals) whose billing period
    // starts inside this report's range — same attribution rule as the backend's
    // _period_merged_athlete_finance / manager_weekly_stats_core, so this report and the
    // Dashboard never disagree about which period a charge belongs to.
    type SubChargeQueryRow = {
      id: string;
      amount_ils: number | string;
      charge_type: SubscriptionChargeHistoryRow["charge_type"];
      created_at: string;
      payee_id: string;
      payee_is_manual: boolean;
      subscription_billing_periods: { period_start: string } | { period_start: string }[] | null;
    };
    let subChargesPromise;
    if (!showFinance) {
      subChargesPromise = Promise.resolve({ data: [] as SubChargeQueryRow[], error: null });
    } else if (familyId && familyMembers.length > 0) {
      const orParts = familyMembers.map(
        (m) => `and(payee_id.eq.${m.id},payee_is_manual.eq.${m.kind === "manual"})`
      );
      subChargesPromise = supabase
        .from("subscription_charges")
        .select("id, amount_ils, charge_type, created_at, payee_id, payee_is_manual, subscription_billing_periods!inner(period_start)")
        .gte("subscription_billing_periods.period_start", s)
        .lte("subscription_billing_periods.period_start", e)
        .or(orParts.join(","));
    } else {
      subChargesPromise = supabase
        .from("subscription_charges")
        .select("id, amount_ils, charge_type, created_at, payee_id, payee_is_manual, subscription_billing_periods!inner(period_start)")
        .gte("subscription_billing_periods.period_start", s)
        .lte("subscription_billing_periods.period_start", e)
        .eq("payee_id", athleteId)
        .eq("payee_is_manual", payeeIsManual);
    }

    const ovPromise =
      familyId && familyMembers.length > 0
        ? Promise.all(
            familyMembers.map(async (m) => {
              const res =
                m.kind === "manual"
                  ? await supabase
                      .from("athlete_session_capacity_pricing")
                      .select("max_participants, price_ils, effective_from, effective_to")
                      .eq("manual_participant_id", m.id)
                  : await supabase
                      .from("athlete_session_capacity_pricing")
                      .select("max_participants, price_ils, effective_from, effective_to")
                      .eq("user_id", m.id);
              return { key: memberPayeeKey(m.kind, m.id), error: res.error, data: res.data };
            })
          )
        : payeeIsManual
          ? supabase
              .from("athlete_session_capacity_pricing")
              .select("max_participants, price_ils, effective_from, effective_to")
              .eq("manual_participant_id", athleteId)
          : supabase
              .from("athlete_session_capacity_pricing")
              .select("max_participants, price_ils, effective_from, effective_to")
              .eq("user_id", athleteId);

    const [histRes, priceRes, acctRes, ovRes, subChargesRes] = await Promise.all([
      histPromise,
      pricePromise,
      acctPromise,
      ovPromise,
      subChargesPromise,
    ]);

    // A newer load() call started while these were in flight — drop this stale response
    // instead of letting it clobber the more recent (possibly broader) result.
    if (!isCurrent()) return;

    // Subscription charges are part of the expected total, so their failure is not "no charges" (it was unchecked).
    const ovFailure = Array.isArray(ovRes)
      ? (ovRes.find((chunk) => chunk.error) ?? null)
      : (ovRes as { error?: { message: string } | null });
    const primaryFailures = lookupFailures({
      history: histRes,
      globalTiers: priceRes,
      payments: acctRes,
      athleteTiers: ovFailure,
      subscriptionCharges: subChargesRes,
    });
    if (primaryFailures.length > 0) {
      failLoad(primaryFailures);
      return;
    }

    const tierRowMap: Record<string, PricingRateTierRow[]> = {};
    let athTiers: PricingRateTierRow[] = [];
    if (familyId && Array.isArray(ovRes)) {
      for (const chunk of ovRes) {
        tierRowMap[chunk.key] = (
          (chunk.data as {
            max_participants: number;
            price_ils: number | string;
            effective_from: string;
            effective_to?: string | null;
          }[]) ?? []
        ).map((o) => ({
          max_participants: Number(o.max_participants),
          price_ils: o.price_ils,
          effective_from: o.effective_from,
          effective_to: o.effective_to,
        }));
      }
      const pickerKey = memberPayeeKey(payeeIsManual ? "manual" : "app", athleteId);
      athTiers = tierRowMap[pickerKey] ?? [];
    } else {
      const singleOv = ovRes as { data?: unknown };
      athTiers = (
        (singleOv.data as {
          max_participants: number;
          price_ils: number | string;
          effective_from: string;
          effective_to?: string | null;
        }[]) ?? []
      ).map((o) => ({
        max_participants: Number(o.max_participants),
        price_ils: o.price_ils,
        effective_from: o.effective_from,
        effective_to: o.effective_to,
      }));
    }

    const next = (histRes.data as ParticipantHistoryRow[]) ?? [];
    const payRows = (acctRes.data as AthleteAccountPayment[]) ?? [];
    const sessionIds = [...new Set(next.map((r) => r.session_id).filter(Boolean))];
    const staffIds = [...new Set(payRows.map((p) => p.created_by).filter((id): id is string => !!id))];
    const receiptSourceIds = [
      ...new Set([...next.map((r) => r.registration_id), ...payRows.map((p) => p.id)]),
    ];
    // activeFamily, not familyContext: the state set above is not visible inside this call yet.
    const isManualRow = (r: ParticipantHistoryRow) => isManualParticipantRow(r, activeFamily, athleteId, payeeIsManual);
    const appRegIds = next.filter((r) => !isManualRow(r)).map((r) => r.registration_id);
    const manualRegIds = next.filter((r) => isManualRow(r)).map((r) => r.registration_id);

    // Performance Phase 5: everything below depends only on the history / payments above, not on each other, so it is
    // requested in one parallel wave (it used to be five waves one after another: coverage, staff names, receipts,
    // sessions, roster prices). Results are applied together, after the stale-load check, so the report never shows
    // rows without their coverage / receipts / prices. A failed lookup is not an empty result: coverage and prices decide
    // amounts (→ failLoad); receipts, staff names and hidden markers only add details (→ shown as missing).
    const noRows = <T,>() => Promise.resolve({ data: [] as T[], error: null });
    const [appCovRes, manualCovRes, hiddenRes, staffRes, docRes, sessRes, rosterPriceRes] = await Promise.all([
      showFinance && appRegIds.length > 0
        ? supabase
            .from("subscription_registration_coverage")
            .select("registration_id")
            .eq("covered", true)
            .in("registration_id", appRegIds)
        : noRows<{ registration_id: string | null }>(),
      showFinance && manualRegIds.length > 0
        ? supabase
            .from("subscription_registration_coverage")
            .select("manual_participant_id")
            .eq("covered", true)
            .in("manual_participant_id", manualRegIds)
        : noRows<{ manual_participant_id: string | null }>(),
      isSuperUser
        ? fetchHiddenRegistrationKeysResult(sessionIds)
        : Promise.resolve({ keys: new Set<string>(), error: null as string | null }),
      staffIds.length > 0
        ? supabase.from("profiles").select("user_id, full_name").in("user_id", staffIds)
        : noRows<{ user_id: string; full_name: string | null }>(),
      showFinance && receiptSourceIds.length > 0
        ? supabase
            .from("documents")
            .select("id, source_id, document_number, pdf_url, signature_hash")
            .in("source_id", receiptSourceIds)
            .eq("status", "ACTIVE")
        : noRows<{ id: string; source_id: string; document_number: string; pdf_url: string | null; signature_hash: string | null }>(),
      sessionIds.length > 0
        ? supabase
            .from("training_sessions")
            .select("id, custom_slot_price_ils, is_kickbox, trainer:profiles!coach_id(full_name)")
            .in("id", sessionIds)
        : noRows<{ id: string; custom_slot_price_ils?: number | null; is_kickbox?: boolean; trainer?: unknown }>(),
      sessionIds.length > 0
        ? supabase
            .from("session_roster_slot_prices")
            .select("session_id, user_id, manual_participant_id, price_ils")
            .in("session_id", sessionIds)
        : noRows<{ session_id: string; user_id: string | null; manual_participant_id: string | null; price_ils: number | string }>(),
    ]);
    if (!isCurrent()) return;

    const waveFailures = lookupFailures({
      coverage: appCovRes.error ? appCovRes : manualCovRes,
      sessionPrices: sessRes,
      rosterPrices: rosterPriceRes,
      receipts: docRes,
      staffNames: staffRes,
      hiddenKeys: hiddenRes,
    });
    const outcome = reportStateAfterLoad(waveFailures, { silent, hasCompleteReport: completeReportKeyRef.current === myKey });
    if (outcome.kind !== "ok") {
      failLoad(waveFailures);
      return;
    }
    const detailsMissing = new Set(outcome.missingDetails);

    setRows(next);

    if (!showFinance) {
      setCoveredRegistrationIds(new Set());
    } else {
      const covered = new Set<string>();
      for (const row of (appCovRes.data ?? []) as { registration_id: string | null }[]) {
        if (row.registration_id) covered.add(row.registration_id);
      }
      for (const row of (manualCovRes.data ?? []) as { manual_participant_id: string | null }[]) {
        if (row.manual_participant_id) covered.add(row.manual_participant_id);
      }
      setCoveredRegistrationIds(covered);
    }

    const subChargeRows =
      (subChargesRes.data as {
        id: string;
        amount_ils: number | string;
        charge_type: SubscriptionChargeHistoryRow["charge_type"];
        created_at: string;
        payee_id: string;
        payee_is_manual: boolean;
        subscription_billing_periods: { period_start: string } | { period_start: string }[] | null;
      }[] | null) ?? [];
    setSubscriptionCharges(
      subChargeRows.map((r) => {
        const periods = r.subscription_billing_periods;
        const periodStart = Array.isArray(periods) ? periods[0]?.period_start : periods?.period_start;
        return {
          id: r.id,
          amount_ils: r.amount_ils,
          charge_type: r.charge_type,
          created_at: r.created_at,
          period_start: periodStart ?? r.created_at,
          payee_id: r.payee_id,
          payee_is_manual: r.payee_is_manual,
        };
      })
    );

    setHiddenKeys(hiddenRes.keys);
    const nameByStaff: Record<string, string> = Object.fromEntries(
      ((staffRes.data ?? []) as { user_id: string; full_name: string | null }[]).map((p) => [p.user_id, (p.full_name ?? "").trim()])
    );
    setAccountPayments(
      payRows.map((p) => ({
        ...p,
        created_by_name: p.created_by ? nameByStaff[p.created_by] ?? null : null,
      }))
    );
    if (showFinance && receiptSourceIds.length > 0 && !detailsMissing.has("receipts")) {
      setReceiptBySourceId(
        Object.fromEntries(
          ((docRes.data ?? []) as {
            id: string;
            source_id: string;
            document_number: string;
            pdf_url: string | null;
            signature_hash: string | null;
          }[]).map((d) => [
            d.source_id,
            { id: d.id, document_number: d.document_number, pdf_url: d.pdf_url, signature_hash: d.signature_hash },
          ])
        )
      );
    } else {
      setReceiptBySourceId({});
    }
    const stdTiers: PricingRateTierRow[] = [];
    const kickTiers: PricingRateTierRow[] = [];
    for (const r of (priceRes.data as {
      max_participants: number;
      price_ils: number | string;
      is_kickbox?: boolean;
      effective_from: string;
      effective_to?: string | null;
    }[]) ?? []) {
      const tier: PricingRateTierRow = {
        max_participants: Number(r.max_participants),
        price_ils: r.price_ils,
        effective_from: r.effective_from,
        effective_to: r.effective_to,
      };
      if (r.is_kickbox) kickTiers.push(tier);
      else stdTiers.push(tier);
    }
    setGlobalTiers(stdTiers);
    setGlobalKickboxTiers(kickTiers);
    setAthleteTiers(athTiers);
    setAthleteTiersByMember(tierRowMap);

    if (sessionIds.length > 0) {
      const customMap: Record<string, number | null> = {};
      const kickboxMap: Record<string, boolean> = {};
      const coachMap: Record<string, string> = {};
      for (const sid of sessionIds) {
        customMap[sid] = null;
        kickboxMap[sid] = false;
        coachMap[sid] = "";
      }
      for (const row of (sessRes.data as {
        id: string;
        custom_slot_price_ils?: number | null;
        is_kickbox?: boolean;
        trainer?: { full_name: string } | { full_name: string }[] | null;
      }[]) ?? []) {
        const raw = row.custom_slot_price_ils;
        customMap[row.id] = raw != null && Number.isFinite(Number(raw)) ? Number(raw) : null;
        kickboxMap[row.id] = !!row.is_kickbox;
        const tr = row.trainer ? (Array.isArray(row.trainer) ? row.trainer[0] : row.trainer) : null;
        coachMap[row.id] = (tr?.full_name ?? "").trim();
      }
      setSessionCustomPriceById(customMap);
      setSessionKickboxById(kickboxMap);
      setSessionCoachById(coachMap);

      const rosterMap: Record<string, number> = {};
      for (const row of (rosterPriceRes.data as {
        session_id: string;
        user_id: string | null;
        manual_participant_id: string | null;
        price_ils: number | string;
      }[]) ?? []) {
        const n = Number(row.price_ils);
        const payeeId = row.user_id ?? row.manual_participant_id;
        if (!Number.isFinite(n) || !payeeId) continue;
        rosterMap[rosterOverrideKey(row.session_id, row.manual_participant_id != null, payeeId)] = n;
      }
      setSessionRosterPriceByKey(rosterMap);
    } else {
      setSessionCustomPriceById({});
      setSessionKickboxById({});
      setSessionCoachById({});
      setSessionRosterPriceByKey({});
    }


    if (next.length === 0 && ((acctRes.data as unknown[]) ?? []).length === 0) {
      setEmptyHint(t("ui.participantHistory.noRecordsForThoseDates"));
    }

    completeReportKeyRef.current = myKey;
    setReportState(outcome);
    if (!silent) setLoading(false);
    setReportReady(true);
    setHasSearched(true);
  }, [start, end, phone, athleteId, payeeIsManual, language, isSuperUser, t, showFinance, fetchFamilyShared]);

  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    if (!athleteId || !presetResolved) return;
    const s = start.trim();
    const e = end.trim();
    if (!isValidISODateString(s) || !isValidISODateString(e) || s > e) return;
    void loadRef.current();
  }, [athleteId, start, end, payeeIsManual, presetResolved]);

  return (
    <View style={styles.screen}>
      <AppSearchSheet
        visible={pickerOpen}
        onClose={() => {
          setPickerOpen(false);
          setPickerQ("");
        }}
        title={t("ui.participantHistory.athletes")}
        dismissLabel={language === "he" ? t("common.ok") : "Done"}
        isRTL={isRTL}
        backdropAccessibilityLabel={t("ui.participantHistory.dismiss")}
        searchConfig={{
          value: pickerQ,
          onChangeText: setPickerQ,
          onSearch: (term) => void loadAthletes(term),
          placeholder: t("ui.participantHistory.searchNameUsernamePhone"),
          loading: athletesLoading,
        }}
        data={athletes}
        keyExtractor={(item) => (item.kind === "athlete" ? item.user_id : `quick:${item.id}`)}
        renderItem={({ item }) => (
          <Pressable
            style={({ pressed }) => [styles.pickerItem, pressed && { opacity: 0.85 }]}
            onPress={() => {
              if (item.kind === "athlete") {
                setAthleteId(item.user_id);
                setPayeeIsManual(false);
                setAthleteLabel(athletePickerLabel(item.full_name, item.phone));
                setPhone(item.phone);
              } else {
                setAthleteId(item.linked_user_id ?? item.id);
                setPayeeIsManual(!item.linked_user_id);
                setAthleteLabel(
                  `${item.full_name} · ${item.phone} · ${
                    item.linked_user_id
                      ? t("ui.participantHistory.quickAddLink")
                      : t("ui.participantHistory.noAccount")
                  }`
                );
                setPhone(item.phone);
              }
              setPickerOpen(false);
            }}
          >
            <View style={[styles.pickerItemRow, rtlRowFlip && styles.pickerItemRowRtl]}>
              <View style={styles.pickerItemText}>
                <Text style={styles.pickerItemName}>{item.full_name}</Text>
                <Text style={styles.pickerItemRole}>
                  {item.kind === "athlete" ? athleteSearchSubtitle(item.phone) : `${item.phone} · ${t("participantHistory.quickAdd")}`}
                </Text>
              </View>
              {pickerBalances ? (
                <AccountBalanceChip
                  row={pickerBalances[item.kind === "athlete" ? balanceKey("app", item.user_id) : balanceKey("manual", item.id)]}
                />
              ) : null}
            </View>
          </Pressable>
        )}
        ListEmptyComponent={<EmptyState icon="search-outline" title={t("participantHistory.noAthletes")} isRTL={isRTL} />}
      />

      <ReversePaymentModal
        visible={reversePaymentId !== null}
        busy={deletingPaymentId !== null && deletingPaymentId === reversePaymentId}
        onCancel={() => setReversePaymentId(null)}
        onConfirm={(reason) => void reverseSubscriptionPayment(reason)}
      />
      <AddAccountPaymentModal
        visible={addPayOpen}
        onClose={() => {
          setAddPayOpen(false);
          setEditAccountPayment(null);
        }}
        payeeId={editAccountPayment?.payee_id ?? actionPayee.id}
        payeeIsManual={editAccountPayment?.payee_is_manual ?? actionPayee.isManual}
        payeeLabel={
          editAccountPayment
            ? resolveFamilyMemberByPayee(
                familyContext,
                editAccountPayment.payee_id ?? athleteId,
                editAccountPayment.payee_is_manual ?? payeeIsManual
              )?.name?.trim() ||
              athleteLabel
            : actionPayee.label
        }
        editPayment={editAccountPayment}
        showPayerName={!!familyContext}
        onSaved={() => load({ silent: true })}
      />

      <AddDiscountModal
        visible={addDiscountOpen}
        onClose={() => setAddDiscountOpen(false)}
        payeeId={actionPayee.id}
        payeeIsManual={actionPayee.isManual}
        payeeLabel={actionPayee.label}
        onSaved={() => load({ silent: true })}
      />

      <EditSessionAmountModal
        visible={editAmountOpen}
        onClose={() => {
          if (editAmountBusy) return;
          setEditAmountOpen(false);
          setEditReg(null);
        }}
        busy={editAmountBusy}
        reg={editReg}
        method={editMethod}
        onMethodChange={setEditMethod}
        amountStr={editAmountStr}
        onAmountStrChange={setEditAmountStr}
        onSave={() => void saveEditAmount()}
        language={language}
        isRTL={isRTL}
        t={t}
      />

      <SectionList
        style={styles.list}
        sections={sections}
        keyExtractor={(item) =>
          item.kind === "session"
            ? item.reg.registration_id
            : item.kind === "payment"
              ? `pay:${item.pay.id}`
              : `charge:${item.charge.id}`
        }
        ListHeaderComponent={
          <>
            {headerExtra}
            {!hideTitle ? (
              <ReportPageHeader
                title={t(isCoachHistory ? "menu.coachHistory" : "menu.athleteActivity")}
                description={isCoachHistory ? undefined : t("reports.athleteTabHint")}
              />
            ) : null}
            <View style={styles.filters}>
              <ReportDateRangeControls
                start={start}
                end={end}
                onChange={({ start: s, end: e }) => {
                  setStart(s);
                  setEnd(e);
                }}
              />
              <Pressable style={styles.pickerTouch} onPress={() => { setPickerQ(""); setPickerOpen(true); }}>
                <Text style={athleteLabel ? styles.pickerText : styles.pickerPlaceholder}>
                  {athleteLabel || (t("ui.participantHistory.chooseAnAthlete"))}
                </Text>
              </Pressable>
              {athleteId ? (
                <Pressable
                  style={({ pressed }) => [styles.clearSel, pressed && { opacity: 0.9 }]}
                  onPress={() => {
                    setAthleteId("");
                    setAthleteLabel("");
                    setPhone("");
                    setPayeeIsManual(false);
                    setFamilyContext(null);
                    setAthleteTiersByMember({});
                    setRows([]);
                    setAccountPayments([]);
                    setCoveredRegistrationIds(new Set());
        setSubscriptionCharges([]);
                    setReportReady(false);
                    setHasSearched(false);
                  }}
                >
                  <Text style={styles.clearSelTxt}>{t("common.clearSelection")}</Text>
                </Pressable>
              ) : null}
            </View>

            {isManagerHistory && athleteId ? (
              <PaymentReminderCard
                payeeId={athleteId}
                payeeIsManual={payeeIsManual}
                refreshKey={accountPayments.reduce((sum, row) => sum + Number(row.amount_ils ?? 0), 0)}
                style={styles.reminderCard}
              />
            ) : null}
            {familyContext && athleteId ? (
              <View style={styles.familyBanner}>
                <View style={styles.familyBannerHead}>
                  <Text style={[styles.familyBannerTitle, isRTL && styles.rtlText]} numberOfLines={2}>
                    {familyContext.name}
                  </Text>
                  <Text style={[styles.familyBannerMeta, isRTL && styles.rtlText]}>
                    {pluralKey(t, "families.reportMeta", familyContext.members.length).replace("{n}", String(familyContext.members.length))}
                  </Text>
                </View>
                <View
                  style={styles.familyMembersPanel}
                  accessibilityRole="radiogroup"
                  accessibilityLabel={t("families.reportScopeLabel")}
                >
                  <Text style={[styles.familyMembersLabel, isRTL && styles.rtlText]}>
                    {t("families.reportScopeLabel")}
                  </Text>
                  <Pressable
                    onPress={() => setMemberScopeKey(null)}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: !scopedMember }}
                    style={({ pressed }) => [
                      styles.familyMemberCard,
                      styles.familyScopeOption,
                      rtlRowFlip && styles.familyScopeOptionRtl,
                      !scopedMember && styles.familyScopeOptionOn,
                      pressed && { opacity: 0.9 },
                    ]}
                  >
                    <View style={[styles.familyScopeDot, !scopedMember && styles.familyScopeDotOn]}>
                      {!scopedMember ? <View style={styles.familyScopeDotInner} /> : null}
                    </View>
                    <Text style={[styles.familyMemberName, styles.familyScopeText, isRTL && styles.rtlText]} numberOfLines={1}>
                      {t("families.reportWholeFamily")}
                    </Text>
                  </Pressable>
                  {familyContext.members.map((m) => {
                    const phone = (m.phone ?? "").trim();
                    const key = memberPayeeKey(m.kind, m.id);
                    const selected = scopedMember != null && memberPayeeKey(scopedMember.kind, scopedMember.id) === key;
                    return (
                      <Pressable
                        key={key}
                        onPress={() => setMemberScopeKey(key)}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: selected }}
                        style={({ pressed }) => [
                          styles.familyMemberCard,
                          styles.familyScopeOption,
                          rtlRowFlip && styles.familyScopeOptionRtl,
                          selected && styles.familyScopeOptionOn,
                          pressed && { opacity: 0.9 },
                        ]}
                      >
                        <View style={[styles.familyScopeDot, selected && styles.familyScopeDotOn]}>
                          {selected ? <View style={styles.familyScopeDotInner} /> : null}
                        </View>
                        <View style={styles.familyScopeText}>
                          <View style={[styles.familyMemberMain, rtlRowFlip && styles.familyMemberMainRtl]}>
                            <Text style={[styles.familyMemberName, isRTL && styles.rtlText]} numberOfLines={1}>
                              {m.name?.trim() || "—"}
                            </Text>
                            {m.kind === "manual" ? (
                              <View style={styles.familyMemberBadge}>
                                <Text style={styles.familyMemberBadgeTxt}>
                                  {t("ui.participantHistory.quickAdd")}
                                </Text>
                              </View>
                            ) : null}
                          </View>
                          <Text
                            style={[
                              styles.familyMemberPhone,
                              isRTL ? styles.familyMemberPhoneRtl : styles.ltrText,
                            ]}
                            numberOfLines={1}
                          >
                            {phone || "—"}
                          </Text>
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : null}

            {/* In the header, not the list's empty slot: the list keeps its athlete section header even with no rows. */}
            {athleteId && !loading && reportState.kind === "failed" ? (
              <EmptyState
                tone="error"
                title={t("participantHistory.loadFailedTitle")}
                body={t("participantHistory.loadFailedBody")}
                actionLabel={t("auth.retryConnection")}
                onAction={() => void load()}
                isRTL={isRTL}
              />
            ) : null}
            {athleteId && !loading && reportState.kind === "stale" ? (
              <RefreshFailedNotice message={t("participantHistory.refreshFailedAmounts")} onRetry={() => void load()} />
            ) : null}
            {athleteId && !loading && reportState.kind === "ok" && reportState.missingDetails.length > 0 ? (
              <EmptyState
                compact
                tone="error"
                title={t("participantHistory.missingDetails").replace(
                  "{items}",
                  reportState.missingDetails.map((d) => t(`participantHistory.missingDetail.${d}`)).join(", ")
                )}
                actionLabel={t("auth.retryConnection")}
                onAction={() => void load()}
                isRTL={isRTL}
              />
            ) : null}
            <CrossfadeSwap
              loading={!!(athleteId && loading)}
              skeleton={
                <View style={styles.loadingSkeletonStack}>
                  <ListRowSkeleton />
                  <ListRowSkeleton />
                </View>
              }
            >
            {showFinance && billingSummary && athleteId && reportReady ? (
              <View style={[styles.billingCard, reportState.kind === "stale" && styles.billingCardStale]}>
                <Text style={[styles.billingTitle, isRTL && styles.rtlText]}>{t("billing.summaryTitle")}</Text>
                <View style={[styles.billingStatGrid, rtlRowFlip && styles.billingStatGridRtl]}>
                  <View style={styles.billingStatTile}>
                    <Text style={[styles.billingStatLabel, isRTL && styles.rtlText]}>{t("billing.received")}</Text>
                    <Text style={[styles.billingStatValue, isRTL && styles.rtlText]}>
                      {displayMoney(billingReceivedDisplay)}
                    </Text>
                  </View>
                  <View style={styles.billingStatTile}>
                    <Text style={[styles.billingStatLabel, isRTL && styles.rtlText]}>{t("billing.expected")}</Text>
                    <Text style={[styles.billingStatValue, isRTL && styles.rtlText]}>
                      {displayMoney(billingExpectedDisplay)}
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.billingStatTile,
                      billingSummary.balance > 0
                        ? styles.billingStatTileOwed
                        : billingSummary.balance < 0
                          ? styles.billingStatTileCredit
                          : null,
                    ]}
                  >
                    {/* This tile is this period's own expected-minus-received, not a lifetime
                        outstanding/credit figure -- a late payment for a charge from an
                        EARLIER period lands as "received" in a LATER period's own window
                        with no charge of its own to offset it, which is a benign catch-up,
                        not a genuine overpayment. "balanceOwes"/"balanceCredit" (reused
                        as-is on the subscription detail screen's real lifetime balance)
                        would misleadingly suggest that reading here, so this tile uses its
                        own period-scoped wording instead. The direction label sits above the
                        amount (rather than inlined into one sentence) so the amount itself
                        keeps the same size/weight and one-line guarantee as the other tiles
                        and is never truncated. */}
                    <Text style={[styles.billingStatLabel, isRTL && styles.rtlText]} numberOfLines={2}>
                      {billingSummary.balance > 0
                        ? t("billing.balanceOwesPeriodLabel")
                        : billingSummary.balance < 0
                          ? t("billing.balanceReceivedMorePeriodLabel")
                          : t("billing.balance")}
                    </Text>
                    <Text
                      style={[
                        styles.billingStatValue,
                        isRTL && styles.rtlText,
                        billingSummary.balance > 0
                          ? styles.billingStatValueOwed
                          : billingSummary.balance < 0
                            ? styles.billingStatValueCredit
                            : null,
                      ]}
                      numberOfLines={1}
                    >
                      {billingSummary.balance === 0
                        ? t("billing.balanceEven")
                        : displayMoney(Math.abs(billingBalanceDisplay))}
                    </Text>
                  </View>
                </View>
                <AnimatedOptionExpand open={billingSummary.byMethod.length > 0}>
                  <View style={styles.billingMethodsBlock}>
                    <Text style={[styles.billingMethodsTitle, isRTL && styles.rtlText]}>{t("billing.byMethod")}</Text>
                    <View style={[styles.billingMethodGrid, rtlRowFlip && styles.billingMethodGridRtl]}>
                      {billingSummary.byMethod.map((x) => (
                        <View key={x.key} style={styles.billingMethodTile}>
                          <Text style={[styles.billingMethodLabel, isRTL && styles.rtlText]} numberOfLines={1}>
                            {paymentMethodHistoryLabel(x.key, language)}
                          </Text>
                          <Text style={[styles.billingMethodValue, isRTL && styles.rtlText]}>
                            {displayMoney(x.total)}
                          </Text>
                        </View>
                      ))}
                    </View>
                  </View>
                </AnimatedOptionExpand>
                <AnimatedOptionExpand open={billingSummary.discountTotal > 0}>
                  {/* Discounts are not a payment method and are never folded into Received/By
                      method — shown on their own line so they can't be misread as money collected. */}
                  <View style={[styles.billingDiscountRow, rtlRowFlip && styles.billingDiscountRowRtl]}>
                    <Text style={[styles.billingDiscountLabel, isRTL && styles.rtlText]}>
                      {t("billing.discountsLabel")}
                    </Text>
                    <Text style={[styles.billingDiscountValue, isRTL && styles.rtlText]}>
                      {displayMoney(billingDiscountDisplay)}
                    </Text>
                  </View>
                </AnimatedOptionExpand>
                <AnimatedOptionExpand open={billingSummary.missingRuleCount > 0}>
                  <Text style={[styles.billingWarn, isRTL && styles.rtlText]}>
                    {t("billing.missingRules").replace("{n}", String(billingSummary.missingRuleCount))}
                  </Text>
                </AnimatedOptionExpand>
                <View style={[styles.addPayBtnRow, rowFlipFor(isRTL) && styles.addPayBtnRowRtl]}>
                  <Pressable
                    style={({ pressed }) => [styles.addPayBtn, pressed && { opacity: 0.9 }]}
                    onPress={() => {
                      setEditAccountPayment(null);
                      setAddPayOpen(true);
                    }}
                  >
                    <Text style={styles.addPayBtnTxt}>{t("billing.addPayment")}</Text>
                  </Pressable>
                  <Pressable
                    style={({ pressed }) => [styles.addDiscountBtn, pressed && { opacity: 0.9 }]}
                    onPress={() => setAddDiscountOpen(true)}
                  >
                    <Text style={styles.addDiscountBtnTxt}>{t("billing.addDiscount")}</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}
            </CrossfadeSwap>
          </>
        }
        renderSectionHeader={({ section: { title } }) => (
          <View style={[styles.sectionHead, rowFlipFor(isRTL) && styles.sectionHeadRtl]}>
            <Text style={[styles.sectionTitle, isRTL && styles.rtlText]} numberOfLines={1} ellipsizeMode="tail">
              {title}
            </Text>
          </View>
        )}
        renderItem={({ item, index }) =>
          item.kind === "payment" ? (
            <FadeSlideIn delay={Math.min(index, theme.motion.maxStaggerIndex) * 30}>
              <PaymentHistoryRow
                pay={item.pay}
                familyContext={familyContext}
                isRTL={isRTL}
                rtlRowFlip={rtlRowFlip}
                language={language}
                t={t}
                deletingPaymentId={deletingPaymentId}
                onEdit={(pay) => {
                  setEditAccountPayment(pay);
                  setAddPayOpen(true);
                }}
                onDelete={item.pay.source_subscription_id ? setReversePaymentId : confirmDeleteAccountPayment}
                receiptDocumentNumber={receiptBySourceId[item.pay.id]?.document_number ?? null}
                reporterUnavailable={reportState.kind === "ok" && reportState.missingDetails.includes("staffNames")}
                onViewReceipt={() => {
                  const doc = receiptBySourceId[item.pay.id];
                  if (doc) void openReceipt(doc);
                }}
              />
            </FadeSlideIn>
          ) : item.kind === "charge" ? (
            <FadeSlideIn delay={Math.min(index, theme.motion.maxStaggerIndex) * 30}>
              <SubscriptionChargeHistoryRowView charge={item.charge} isRTL={isRTL} language={language} t={t} />
            </FadeSlideIn>
          ) : (
            <FadeSlideIn delay={Math.min(index, theme.motion.maxStaggerIndex) * 30}>
            <SessionHistoryRow
              reg={item.reg}
              isCovered={coveredRegistrationIds.has(item.reg.registration_id)}
              superUserHidden={isSuperUser && hiddenKeys.has(hiddenRegistrationKey(item.reg.session_id, item.reg.athlete_user_id))}
              canToggleHide={
                isSuperUser &&
                // Unknown hidden state: do not offer hide / unhide based on a guess.
                !(reportState.kind === "ok" && reportState.missingDetails.includes("hiddenKeys")) &&
                isManagerHistory &&
                item.reg.reg_status === "active" &&
                !isManualHistoryRow(item.reg)
              }
              hideToggleBusy={hideToggleBusyKey === hiddenRegistrationKey(item.reg.session_id, item.reg.athlete_user_id)}
              onToggleHideAthlete={() => confirmToggleHideAthlete(item.reg)}
              receiptDocumentNumber={receiptBySourceId[item.reg.registration_id]?.document_number ?? null}
              onViewReceipt={() => {
                const doc = receiptBySourceId[item.reg.registration_id];
                if (doc) void openReceipt(doc);
              }}
              isRTL={isRTL}
              rtlRowFlip={rtlRowFlip}
              language={language}
              t={t}
              familyContext={familyContext}
              isManagerHistory={isManagerHistory}
              isCoachHistory={isCoachHistory}
              memberKeyForRow={memberKeyForRow}
              isManualRow={isManualHistoryRow}
              rosterPriceByKey={sessionRosterPriceByKey}
              athleteTiersByMember={athleteTiersByMember}
              athleteTiers={athleteTiers}
              globalTiers={globalTiers}
              globalKickboxTiers={globalKickboxTiers}
              sessionCustomPriceById={sessionCustomPriceById}
              sessionKickboxById={sessionKickboxById}
              sessionCoachById={sessionCoachById}
              expandedAttendanceId={expandedAttendanceId}
              attendanceBusyId={attendanceBusyId}
              removingRegId={removingRegId}
              policyBusyId={policyBusyId}
              openSession={openSession}
              applyAttendance={applyAttendance}
              setExpandedAttendanceId={setExpandedAttendanceId}
              openEditAmount={openEditAmount}
              confirmRemoveRegistration={confirmRemoveRegistration}
              applyNoShowCharge={applyNoShowCharge}
              applyLateCancellationCharge={applyLateCancellationCharge}
              markCancellationPenaltyFull={markCancellationPenaltyFull}
              resetCancellationPenaltyCollected={resetCancellationPenaltyCollected}
            />
            </FadeSlideIn>
          )
        }
        ListEmptyComponent={
          !athleteId ? (
            <EmptyState icon="person-outline" title={t("participantHistory.chooseAthlete")} isRTL={isRTL} />
          ) : !hasSearched || loading || reportState.kind === "failed" ? null : (
            <EmptyState icon="file-tray-outline" title={emptyHint} isRTL={isRTL} />
          )
        }
        contentContainerStyle={[styles.listContent, screenContent]}
        stickySectionHeadersEnabled={false}
      />
    </View>
  );
}
