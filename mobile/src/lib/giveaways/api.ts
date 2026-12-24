/**
 * Giveaway data access. Reads go straight to the manager-only tables (RLS); every change goes through the RPCs in
 * supabase/migrations/20261221120000_giveaways.sql. No call here can choose a winner: conductDraw sends only the id.
 */
import { supabase } from "../supabase";
import type { GiveawayContent, GiveawayLanguage } from "./content";
import { serverOffsetFrom } from "./schedule";
import { GiveawayError, type GiveawayErrorCode } from "./errors";

export type GiveawayStatus = "scheduled" | "completed" | "cancelled";
export type HomeAudience = "none" | "everyone";
export type NotifyAudience = "managers" | "everyone";

export type GiveawayRow = {
  id: string;
  title: string;
  prize: string;
  language: GiveawayLanguage;
  content: GiveawayContent;
  scheduled_at: string | null;
  status: GiveawayStatus;
  home_audience: HomeAudience;
  notify_audience: NotifyAudience;
  version: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  completed_by: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
};

export type ParticipantRow = { id: string; display_name: string; tag: string | null; position: number };

export type DrawEntry = { id: string; name: string; tag: string | null };

export type DrawResult = {
  giveaway_id: string;
  entries: DrawEntry[];
  entries_count: number;
  entries_sha256: string;
  winner_index: number;
  winner_participant_id: string;
  winner_name: string;
  winner_tag: string | null;
  reel_seed: number;
  drawn_by: string | null;
  drawn_at: string;
};

export type GiveawayListItem = GiveawayRow & {
  participant_count: number;
  draw: Pick<DrawResult, "winner_name" | "winner_tag" | "drawn_at"> | null;
};

export type GiveawayDetail = {
  giveaway: GiveawayRow;
  participants: ParticipantRow[];
  draw: DrawResult | null;
  people: Record<string, string>;
};

export { GiveawayError, type GiveawayErrorCode } from "./errors";

const GIVEAWAY_COLUMNS =
  "id,title,prize,language,content,scheduled_at,status,home_audience,notify_audience,version,created_by,created_at,updated_at,completed_by,completed_at,cancelled_at";

type RpcResult = { ok: boolean; error?: string; [k: string]: unknown };

async function rpc(name: string, args: Record<string, unknown>): Promise<RpcResult> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new GiveawayError("network");
  const r = data as RpcResult | null;
  if (!r || r.ok !== true) throw new GiveawayError(((r?.error as GiveawayErrorCode) ?? "network") as GiveawayErrorCode);
  return r;
}

export async function fetchServerOffsetMs(): Promise<number> {
  const sent = Date.now();
  const { data, error } = await supabase.rpc("giveaway_server_now");
  const received = Date.now();
  if (error || typeof data !== "string") return 0;
  const server = Date.parse(data);
  return Number.isFinite(server) ? serverOffsetFrom(sent, received, server) : 0;
}

export async function listGiveaways(): Promise<GiveawayListItem[]> {
  const { data, error } = await supabase
    .from("giveaways")
    .select(`${GIVEAWAY_COLUMNS}, giveaway_participants(count), giveaway_draws(winner_name, winner_tag, drawn_at)`)
    .order("created_at", { ascending: false });
  if (error) throw new GiveawayError("network");
  return (data ?? []).map((row) => {
    const r = row as unknown as GiveawayRow & {
      giveaway_participants: { count: number }[] | null;
      giveaway_draws: GiveawayListItem["draw"][] | GiveawayListItem["draw"] | null;
    };
    const draws = Array.isArray(r.giveaway_draws) ? r.giveaway_draws : r.giveaway_draws ? [r.giveaway_draws] : [];
    const { giveaway_participants, giveaway_draws: _d, ...rest } = r;
    void _d;
    return { ...rest, content: rest.content ?? {}, participant_count: giveaway_participants?.[0]?.count ?? 0, draw: draws[0] ?? null };
  });
}

/** Scheduled giveaways only: what the due banner and the home countdown card need. */
export async function listScheduledGiveaways(): Promise<Pick<GiveawayRow, "id" | "title" | "status" | "scheduled_at" | "home_audience">[]> {
  const { data, error } = await supabase.from("giveaways").select("id,title,status,scheduled_at,home_audience").eq("status", "scheduled").not("scheduled_at", "is", null);
  if (error) throw new GiveawayError("network");
  return (data ?? []) as Pick<GiveawayRow, "id" | "title" | "status" | "scheduled_at" | "home_audience">[];
}

export async function getGiveaway(id: string): Promise<GiveawayDetail | null> {
  const [g, p, d] = await Promise.all([
    supabase.from("giveaways").select(GIVEAWAY_COLUMNS).eq("id", id).maybeSingle(),
    supabase.from("giveaway_participants").select("id,display_name,tag,position").eq("giveaway_id", id).order("position"),
    supabase
      .from("giveaway_draws")
      .select("giveaway_id,entries,entries_count,entries_sha256,winner_index,winner_participant_id,winner_name,winner_tag,reel_seed,drawn_by,drawn_at")
      .eq("giveaway_id", id)
      .maybeSingle(),
  ]);
  if (g.error || p.error || d.error) throw new GiveawayError("network");
  if (!g.data) return null;
  const giveaway = { ...(g.data as unknown as GiveawayRow) };
  giveaway.content = giveaway.content ?? {};
  const draw = (d.data as unknown as DrawResult | null) ?? null;
  const ids = [giveaway.created_by, giveaway.completed_by, draw?.drawn_by].filter((x): x is string => !!x);
  const people: Record<string, string> = {};
  if (ids.length) {
    const { data } = await supabase.from("profiles").select("user_id, full_name").in("user_id", [...new Set(ids)]);
    for (const row of (data ?? []) as { user_id: string; full_name: string | null }[]) people[row.user_id] = row.full_name ?? "";
  }
  return { giveaway, participants: (p.data ?? []) as ParticipantRow[], draw, people };
}

export type SaveGiveawayInput = {
  id: string | null;
  expectedVersion: number | null;
  title: string;
  prize: string;
  language: GiveawayLanguage;
  content: GiveawayContent;
  scheduledAt: string | null;
  participants: { name: string; tag: string | null }[];
  homeAudience: HomeAudience;
  notifyAudience: NotifyAudience;
};

export async function saveGiveaway(input: SaveGiveawayInput): Promise<{ id: string; version: number }> {
  const r = await rpc("giveaway_save", {
    p_id: input.id,
    p_expected_version: input.expectedVersion,
    p_title: input.title,
    p_prize: input.prize,
    p_language: input.language,
    p_content: input.content,
    p_scheduled_at: input.scheduledAt,
    p_participants: input.participants,
    p_home_audience: input.homeAudience,
    p_notify_audience: input.notifyAudience,
  });
  return { id: String(r.id), version: Number(r.version) };
}

export async function updateGiveawayContent(id: string, expectedVersion: number, language: GiveawayLanguage, content: GiveawayContent) {
  const r = await rpc("giveaway_update_content", { p_id: id, p_expected_version: expectedVersion, p_language: language, p_content: content });
  return { version: Number(r.version) };
}

export async function rescheduleGiveaway(id: string, scheduledAt: string | null) {
  await rpc("giveaway_reschedule", { p_id: id, p_scheduled_at: scheduledAt });
}

export async function setGiveawayCancelled(id: string, cancelled: boolean) {
  await rpc("giveaway_set_cancelled", { p_id: id, p_cancelled: cancelled });
}

export async function deleteGiveaway(id: string) {
  await rpc("giveaway_delete", { p_id: id });
}

/** The draw. Safe to retry: once drawn, every call returns the same saved result (already_drawn = true). */
export async function conductDraw(id: string): Promise<{ draw: DrawResult; alreadyDrawn: boolean }> {
  const r = await rpc("conduct_giveaway_draw", { p_giveaway_id: id });
  return { draw: r.draw as DrawResult, alreadyDrawn: r.already_drawn === true };
}

/** A giveaway a manager chose to show on every home screen: only what its countdown needs. */
export type HomeCountdown = {
  id: string;
  title: string;
  prize: string;
  language: GiveawayLanguage;
  scheduled_at: string;
  content: GiveawayContent;
};

/** Any approved user. Scheduled giveaways with home_audience = everyone (see giveaway_home_countdowns). */
export async function listHomeCountdowns(): Promise<HomeCountdown[]> {
  const r = await rpc("giveaway_home_countdowns", {});
  return (r.giveaways as HomeCountdown[] | undefined) ?? [];
}
