export type UserRole = "athlete" | "coach" | "manager";
export type ApprovalStatus = "pending" | "approved" | "rejected";

export interface Profile {
  user_id: string;
  username: string;
  full_name: string;
  phone: string;
  age: number | null;
  gender: "male" | "female";
  address?: string;
  zip_code?: string;
  date_of_birth?: string | null;
  health_declaration_confirmed_at?: string | null;
  approval_status: ApprovalStatus;
  role: UserRole;
  expo_push_token: string | null;
  created_at: string;
  /** #RRGGBB; managers set for coaches/managers for calendar chips */
  calendar_color?: string | null;
  /** When set, athlete account is disabled and cannot use the app. */
  disabled_at?: string | null;
  disabled_by?: string | null;
  /** When true, staff issued a temporary password and the user must set a new one before using the app. */
  must_change_password?: boolean;
  /** Set once this account has answered the one-time "enable notifications?" prompt. Null means it's still due. */
  notifications_onboarded_at?: string | null;
  electronic_receipts_consent_version?: number | null;
  electronic_receipts_consented_at?: string | null;
  whatsapp_notifications_enabled?: boolean;
  whatsapp_opted_in_at?: string | null;
  whatsapp_phone_e164?: string | null;
  /** Dedicated Super User account flag — never settable via any UI/RPC, linked once via migration. */
  is_super_user?: boolean;
}

/** Row shape returned by `super_user_list_hidden_records`. */
export interface SuperUserHiddenRecord {
  hide_id: string;
  session_id: string;
  athlete_user_id: string;
  athlete_name: string;
  session_date: string;
  start_time: string;
  duration_minutes: number;
  coach_name: string | null;
  hidden_at: string;
  hidden_by_name: string | null;
  unhidden_at: string | null;
  unhidden_by_name: string | null;
  /** What this athlete would have owed for this session, had it not been hidden (₪). */
  expected_ils: number | string;
  hide_from_athlete: boolean;
  hide_from_coach: boolean;
  hide_from_manager: boolean;
}

export type ManualParticipant = {
  id: string;
  full_name: string;
  phone: string;
  gender?: string | null;
  date_of_birth?: string | null;
  notes?: string | null;
  linked_user_id?: string | null;
};

export interface TrainingSession {
  id: string;
  session_date: string;
  start_time: string;
  coach_id: string;
  duration_minutes: number;
  max_participants: number;
  is_open_for_registration: boolean;
  /** Staff-only listing; athletes browse only non-hidden open sessions (RLS). */
  is_hidden?: boolean;
  /** One-time price (₪) for every billing slot on this session; overrides tier/athlete pricing. */
  custom_slot_price_ils?: number | null;
  /** One-time coach payout (₪) for this session; overrides the coach_capacity_pricing tier lookup. */
  custom_coach_rate_ils?: number | null;
  /** Uses global kickbox tier rates when billing (session_capacity_pricing.is_kickbox). */
  is_kickbox?: boolean;
  /** Weekly series template id when generated from session_series. */
  series_id?: string | null;
  /** One-off edit breaks future bulk updates from the series template. */
  series_detached?: boolean;
}

/** Row from `training_sessions` with embedded coach profile (see `trainer:profiles!coach_id`). */
export type TrainingSessionWithTrainer = TrainingSession & {
  trainer: { full_name: string; calendar_color?: string | null } | null;
};

export interface SessionRegistration {
  id: string;
  session_id: string;
  user_id: string;
  registered_at: string;
  status: "active" | "cancelled";
  /** null = not recorded; true = arrived; false = absent */
  attended?: boolean | null;
}

/** Row from RPC `participant_registration_history`. */
export type ParticipantHistoryRow = {
  registration_id: string;
  athlete_user_id: string;
  athlete_name: string;
  athlete_phone: string;
  session_id: string;
  session_date: string;
  start_time: string;
  duration_minutes: number;
  /** Session capacity (max participants); relevant for per-session pricing tiers. */
  max_participants?: number;
  reg_status: "active" | "cancelled";
  registered_at: string;
  /** null = not recorded; true = arrived; false = absent */
  attended?: boolean | null;
  /** Payment method when marked arrived (staff workflow). */
  payment_method?: string | null;
  /** Optional amount recorded with payment (same workflow). */
  amount_paid?: number | string | null;
  /** Staff member who last saved payment on this session row. */
  payment_recorded_by_name?: string | null;
  payment_recorded_at?: string | null;
  /** From `cancellations.reason` when the athlete self-cancelled. */
  cancellation_reason?: string | null;
  /** True when cancellation was within 24h of session start (time-based). */
  cancellation_within_24h?: boolean | null;
  /** True when cancellation was within 12h of session start (UI / report filter). */
  cancellation_within_12h?: boolean | null;
  cancelled_at?: string | null;
  /** Active row: bill no-show when absent. */
  charge_no_show?: boolean | null;
  /** Cancelled row: manager chose to charge late-cancel fee. */
  cancellation_charged?: boolean | null;
  cancellation_penalty_collected?: number | string | null;
  /** How the late-cancellation penalty was collected (cash/paybox/mom/other). */
  cancellation_payment_method?: string | null;
  /** `cancellations.user_id` — may differ from athlete_user_id for linked manual participants. */
  cancellation_user_id?: string | null;
  /** Populated for cancelled rows; used for manager fee toggle. */
  cancellation_id?: string | null;
};

/** Row from RPC `manager_coach_sessions_report`. */
export type ManagerCoachSessionReportRow = {
  session_id: string;
  session_date: string;
  start_time: string;
  duration_minutes: number;
  registered_count: number;
  arrived_count: number;
  /** Self-cancels recorded with full charge (within 24h of session start). */
  late_cancellations_within_24h?: number;
  max_participants: number;
  /** Flat tier payout (₪) for this session’s registered headcount. */
  coach_earnings_ils: number | string;
  /** True when arrivals > 0 but no coach rate row for max_participants. */
  coach_rate_missing: boolean;
};

/** Global price when a session’s max_participants equals this capacity. */
export type SessionCapacityPricingRow = {
  id?: string;
  max_participants: number;
  price_ils: number | string;
  is_kickbox?: boolean;
  effective_from?: string;
  effective_to?: string | null;
  updated_at?: string;
};

/** Per-athlete override for a capacity tier; falls back to session_capacity_pricing. */
export type AthleteSessionCapacityPricingRow = {
  id?: string;
  user_id: string | null;
  manual_participant_id?: string | null;
  max_participants: number;
  price_ils: number | string;
  effective_from?: string;
  effective_to?: string | null;
  updated_at?: string;
};

/** Per-coach payment per arrived athlete for sessions with this max_participants. */
export type CoachCapacityPricingRow = {
  id?: string;
  coach_id: string;
  max_participants: number;
  price_ils: number | string;
  effective_from?: string;
  effective_to?: string | null;
  updated_at?: string;
};

/** Manager-authored note shown on week calendars (holidays, closures, info). */
export type StudioCalendarNoteRow = {
  id: string;
  start_date: string;
  end_date: string;
  title: string;
  detail: string | null;
  kind: "holiday" | "closure" | "info";
  audience: "all" | "athletes" | "staff";
  created_at?: string;
  updated_at?: string;
  created_by?: string | null;
};

/** Staff-recorded payment not tied to a session (athlete or manual participant). */
export type AthleteAccountPayment = {
  id: string;
  payee_id: string;
  payee_is_manual: boolean;
  amount_ils: number | string;
  payment_method: string;
  note: string | null;
  /** Who physically paid (e.g. parent), mainly for family billing. */
  payer_name: string | null;
  paid_at: string;
  created_at: string;
  created_by: string | null;
  /** Resolved client-side from profiles.full_name when created_by is set. */
  created_by_name?: string | null;
  /** Set when this payment's financial effect was reversed (receipt cancelled with payment reversal). */
  reversed_at?: string | null;
  reversed_by?: string | null;
  /** Set when this payment was recorded as a subscription payment (not an ordinary account payment). */
  source_subscription_id?: string | null;
};

// Display-only: a subscription billing-ledger event shown as its own Reports timeline line item.
export type SubscriptionChargeHistoryRow = {
  id: string;
  amount_ils: number | string;
  charge_type: "recurring" | "proration" | "freeze_credit" | "stop_proration" | "reversal" | "edit_correction" | "unfreeze_correction";
  created_at: string;
  /** The billing period this charge belongs to — the date the Reports screen attributes it to. */
  period_start: string;
  /** Who the charge is posted to; lets a family report narrow to one member. */
  payee_id?: string;
  payee_is_manual?: boolean;
};
