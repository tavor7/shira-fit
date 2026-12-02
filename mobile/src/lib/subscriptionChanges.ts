import type { SupabaseClient } from "@supabase/supabase-js";
import { allowancesRecordToArray, type FutureRegistrationItem, type WeeklyLimits } from "./subscriptions";

/**
 * Every subscription change goes through the server's preview_subscription_change (the real change, measured and rolled
 * back) and apply_subscription_change (re-measured under the lock; applied only if unchanged). The app never computes
 * money itself: it shows the preview.
 */
export type SubscriptionChange =
  | { kind: "terms"; effective_from: string; price?: number | null; plan_end_date?: string | null; clear_end_date?: boolean; allowances?: WeeklyLimits }
  | { kind: "freeze"; freeze_from: string; freeze_until: string }
  | { kind: "unfreeze"; freeze_id: string }
  | { kind: "end"; stop_date: string; future_action?: "remove" | "charge_regular_price" }
  | { kind: "delete"; future_action?: "remove" | "charge_regular_price" }
  | { kind: "correct_last"; effective_from?: string | null; price?: number | null; allowances?: WeeklyLimits }
  | { kind: "billing_day"; anchor_day: number; switch_date: string }
  | {
      kind: "create";
      payee_id: string;
      payee_is_manual: boolean;
      price: number;
      start_date: string;
      end_date: string | null;
      anchor_day: number | null;
      allowances: WeeklyLimits;
      initial_payment_amount?: number | null;
      initial_payment_method?: string | null;
      initial_payment_payer_name?: string | null;
      request_id?: string | null;
      renewed_from?: string | null;
    };

export type PreviewTerms = {
  effective_from: string;
  price: number;
  anchor_day: number;
  plan_start: string;
  plan_end: string | null;
  stopped: string | null;
  allowances: Record<string, number | "unlimited">;
} | null;

export type PreviewCoverageChange = {
  registration_id: string | null;
  manual_participant_id: string | null;
  date: string;
  start_time: string;
  before: "none" | "covered" | "extra";
  after: "covered" | "extra";
  reason_after: string | null;
  regular_price: number | null;
};

export type SubscriptionPreview = {
  ok: true;
  kind: SubscriptionChange["kind"];
  blocked: { code: string; detail?: Record<string, unknown> } | null;
  no_change: boolean;
  token: string | null;
  terms?: { before: PreviewTerms; after: PreviewTerms };
  deleted?: boolean;
  periods?: { start: string; end: string; before: number | null; after: number }[];
  next_charge?: { before: { date: string; amount: number } | null; after: { date: string; amount: number } | null };
  balance?: { account_key: string; is_family: boolean; before: number; after: number } | null;
  coverage?: PreviewCoverageChange[];
  future_registrations?: FutureRegistrationItem[];
  delete_impact?: Record<string, unknown> | null;
};

export type ApplyOutcome =
  | { ok: true; action: "applied"; result?: Record<string, unknown> }
  | { ok: true; action: "no_change" }
  | { ok: false; error: "preview_stale"; preview: SubscriptionPreview }
  | { ok: false; error: string; detail?: Record<string, unknown> };

function toServer(change: SubscriptionChange): Record<string, unknown> {
  const c = { ...change } as Record<string, unknown>;
  if ("allowances" in change && change.allowances) c.allowances = allowancesRecordToArray(change.allowances);
  return c;
}

export async function previewSubscriptionChange(
  supabase: SupabaseClient,
  subscriptionId: string | null,
  change: SubscriptionChange
): Promise<SubscriptionPreview | { ok: false; error: string }> {
  const { data, error } = await supabase.rpc("preview_subscription_change", { p_subscription_id: subscriptionId, p_change: toServer(change) });
  if (error) throw error;
  return data as SubscriptionPreview | { ok: false; error: string };
}

export async function applySubscriptionChange(
  supabase: SupabaseClient,
  subscriptionId: string | null,
  change: SubscriptionChange,
  token: string | null
): Promise<ApplyOutcome> {
  const { data, error } = await supabase.rpc("apply_subscription_change", {
    p_subscription_id: subscriptionId,
    p_change: toServer(change),
    p_token: token,
  });
  if (error) throw error;
  return data as ApplyOutcome;
}

export type AccountMember = {
  kind: "app" | "manual";
  id: string;
  name: string | null;
  balance: number;
  subscription_charges: number;
  session_charges: number;
  discounts: number;
  payments_linked: number;
  payments_general: number;
  payments_at_session: number;
};

export type AccountSummary = {
  ok: true;
  account_key: string;
  is_family: boolean;
  hidden: boolean;
  family_name?: string | null;
  balance: number | null;
  members?: AccountMember[];
};

export async function fetchAccountSummary(
  supabase: SupabaseClient,
  payeeId: string,
  payeeIsManual: boolean
): Promise<AccountSummary | null> {
  const { data, error } = await supabase.rpc("manager_account_summary", { p_payee_id: payeeId, p_payee_is_manual: payeeIsManual });
  if (error) return null;
  const o = data as AccountSummary | { ok: false };
  return o.ok ? (o as AccountSummary) : null;
}

export type DuplicateMatch = { kind: "app" | "manual"; id: string; name: string; name_match: boolean; phone_match: boolean; live_subscription_id: string | null };

export async function fetchPotentialDuplicates(supabase: SupabaseClient, payeeId: string, payeeIsManual: boolean): Promise<DuplicateMatch[]> {
  const { data, error } = await supabase.rpc("manager_potential_duplicate_payees", { p_payee_id: payeeId, p_payee_is_manual: payeeIsManual });
  if (error) return [];
  const o = data as { ok: boolean; matches?: DuplicateMatch[] };
  return o.ok ? o.matches ?? [] : [];
}

export type PaymentLink = "auto" | "none" | string;

export async function recordAccountPayment(
  supabase: SupabaseClient,
  input: {
    payeeId: string;
    payeeIsManual: boolean;
    amountIls: number;
    method: string;
    paidAt?: string | null;
    payerName?: string | null;
    note?: string | null;
    link: PaymentLink;
    clientRequestId: string;
  }
): Promise<{ ok: true; payment_id: string; linked_subscription_id: string | null; link_reason?: string } | { ok: false; error: string; outstanding_ils?: number }> {
  const { data, error } = await supabase.rpc("record_account_payment_v2", {
    p_payee_id: input.payeeId,
    p_payee_is_manual: input.payeeIsManual,
    p_amount_ils: input.amountIls,
    p_payment_method: input.method,
    p_paid_at: input.paidAt ?? null,
    p_payer_name: input.payerName ?? null,
    p_note: input.note ?? null,
    p_link: input.link,
    p_client_request_id: input.clientRequestId,
  });
  if (error) throw error;
  return data as { ok: true; payment_id: string; linked_subscription_id: string | null } | { ok: false; error: string };
}

export async function fetchPaymentLinkPreview(
  supabase: SupabaseClient,
  payeeId: string,
  payeeIsManual: boolean,
  amountIls: number,
  method: string,
  paidAt: string | null
): Promise<{ eligible_subscription_id: string | null; auto_link_subscription_id: string | null } | null> {
  const { data, error } = await supabase.rpc("account_payment_link_preview", {
    p_payee_id: payeeId,
    p_payee_is_manual: payeeIsManual,
    p_amount_ils: amountIls,
    p_payment_method: method,
    p_paid_at: paidAt,
  });
  if (error) return null;
  const o = data as { ok: boolean; eligible_subscription_id: string | null; auto_link_subscription_id: string | null };
  return o.ok ? o : null;
}
