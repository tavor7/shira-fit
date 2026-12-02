/**
 * A subscription RPC's error code as a sentence the manager can act on. Raw codes are never shown: an unknown code
 * falls back to the generic message.
 */
const KNOWN_CODES = new Set([
  "forbidden",
  "subscription_not_found",
  "no_current_version",
  "concurrent_modification",
  "effective_from_before_current_version",
  "effective_from_required",
  "invalid_price",
  "invalid_allowance",
  "invalid_start_date",
  "invalid_date_range",
  "has_history",
  "freeze_overlap",
  "invalid_freeze_dates",
  "freeze_dates_required",
  "freeze_not_found",
  "stop_date_required",
  "future_registration_action_required",
  "future_registrations_changed",
  "future_registrations_expectation_required",
  "subscription_has_payments",
  "delete_impact_changed",
  "conflicting_active_subscription",
  "source_subscription_not_found",
  "invalid_payee",
  "no_change_to_correct",
  "correction_window_passed",
  "correction_before_previous_change",
  "correction_after_next_charge",
  "correction_overlaps_freeze",
  "correction_receipt_protected",
  "no_current_period",
  "subscription_ended",
  "switch_date_in_freeze",
  "switch_date_out_of_range",
  "switch_date_not_billing_day",
  "switch_date_required",
  "later_change_pending",
  "invalid_anchor_day",
  "client_update_required",
  "invalid_amount",
  "invalid_payment_method",
  "invalid_subscription",
]);

const ALIASES: Record<string, string> = {
  future_registrations_expectation_required: "future_registrations_changed",
};

export function subscriptionErrorKey(code: string | null | undefined): string {
  if (!code) return "subscriptions.genericError";
  if (/failed to fetch|network/i.test(code)) return "subscriptions.err.network";
  if (!KNOWN_CODES.has(code)) return "subscriptions.genericError";
  return `subscriptions.err.${ALIASES[code] ?? code}`;
}

export function subscriptionErrorMessage(code: string | null | undefined, t: (key: string) => string): string {
  return t(subscriptionErrorKey(code));
}
