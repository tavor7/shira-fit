import type { SupabaseClient } from "@supabase/supabase-js";

/** What a subscription row can be found by, besides the athlete's own name. */
export type PayeeSearchInfo = { phone: string | null; username: string | null; familyName: string | null };
export type PayeeSearchMap = Map<string, PayeeSearchInfo>;

/**
 * Phone, username and family name for the listed payees, so a manager can find "Yuval Fuchs" by typing the Hebrew
 * family name or a phone number. Reads only tables the manager can already read; a failure just narrows the search.
 */
export async function fetchPayeeSearchInfo(
  supabase: SupabaseClient,
  payees: { payee_id: string; payee_is_manual: boolean }[]
): Promise<PayeeSearchMap> {
  const appIds = [...new Set(payees.filter((p) => !p.payee_is_manual).map((p) => p.payee_id))];
  const manualIds = [...new Set(payees.filter((p) => p.payee_is_manual).map((p) => p.payee_id))];
  const map: PayeeSearchMap = new Map();
  const [profiles, manuals, members] = await Promise.all([
    appIds.length ? supabase.from("profiles").select("user_id, phone, username").in("user_id", appIds) : Promise.resolve({ data: [] }),
    manualIds.length ? supabase.from("manual_participants").select("id, phone").in("id", manualIds) : Promise.resolve({ data: [] }),
    supabase.from("athlete_family_members").select("user_id, manual_participant_id, athlete_families(name)"),
  ]);
  for (const p of (profiles.data ?? []) as { user_id: string; phone: string | null; username: string | null }[]) {
    map.set(p.user_id, { phone: p.phone, username: p.username, familyName: null });
  }
  for (const m of (manuals.data ?? []) as { id: string; phone: string | null }[]) {
    map.set(m.id, { phone: m.phone, username: null, familyName: null });
  }
  type MemberRow = { user_id: string | null; manual_participant_id: string | null; athlete_families: { name: string } | { name: string }[] | null };
  for (const f of (members.data ?? []) as MemberRow[]) {
    const id = f.user_id ?? f.manual_participant_id;
    if (!id) continue;
    const fam = Array.isArray(f.athlete_families) ? f.athlete_families[0] : f.athlete_families;
    const cur = map.get(id) ?? { phone: null, username: null, familyName: null };
    map.set(id, { ...cur, familyName: fam?.name ?? null });
  }
  return map;
}

const digits = (s: string) => s.replace(/\D/g, "");

/** Name, family name and username match as text; a query of 3+ digits also matches the phone number's digits. */
export function matchesSubscriptionSearch(name: string, info: PayeeSearchInfo | undefined, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const text = [name, info?.familyName ?? "", info?.username ?? ""].join(" ").toLowerCase();
  if (text.includes(q)) return true;
  const qd = digits(q);
  return qd.length >= 3 && qd.length === q.replace(/[\s-]/g, "").length && digits(info?.phone ?? "").includes(qd);
}
