/** Giveaway RPC failures, kept free of the Supabase client so presentation code can import them on their own. */

/** Error codes the giveaway RPCs return, plus "network" for a failed request. Each has a `giveaways.error.*` string. */
export type GiveawayErrorCode =
  | "forbidden"
  | "not_authenticated"
  | "not_found"
  | "not_editable"
  | "version_conflict"
  | "invalid_details"
  | "invalid_content"
  | "invalid_participants"
  | "too_many_participants"
  | "duplicate_participant"
  | "already_drawn"
  | "cancelled"
  | "not_enough_participants"
  | "network";

export class GiveawayError extends Error {
  constructor(public code: GiveawayErrorCode) {
    super(code);
  }
}
