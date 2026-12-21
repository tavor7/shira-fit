/**
 * Giveaway entries in the editor: parsing a pasted block and spotting the same name twice.
 *
 * The server refuses two entries with the same name and the same tag (`_giveaway_name_key` in the giveaways migration);
 * nameKey() normalises the same way, so the editor flags exactly what the server would refuse.
 */

export const MAX_PARTICIPANTS = 1000;
export const MIN_PARTICIPANTS = 2;
export const MAX_NAME_LENGTH = 80;
export const MAX_TAG_LENGTH = 40;

export type EditableEntry = { key: string; name: string; tag: string };

/** Lowercase, single spaces, no Hebrew vowel marks or cantillation. */
export function nameKey(text: string | null | undefined): string {
  return (text ?? "")
    .replace(/[֑-ׇ]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/**
 * One entry per line, or comma/semicolon separated on a single line. Strips list numbering and bullets ("1.", "2)",
 * "-", "•", "*"), and a trailing " / tag" becomes the tag. Blank lines are ignored.
 */
export function parsePastedNames(text: string): { name: string; tag: string }[] {
  const lines = text.split(/\r?\n/);
  const pieces = lines.length === 1 ? lines[0].split(/[,;]/) : lines.flatMap((l) => (l.includes("\t") ? l.split("\t") : [l]));
  const out: { name: string; tag: string }[] = [];
  for (const piece of pieces) {
    const cleaned = piece.replace(/^\s*(?:\d{1,4}\s*[.)\]-]|[-•*·–])\s*/u, "").replace(/[\s,;]+$/u, "").trim();
    if (!cleaned) continue;
    const slash = cleaned.indexOf(" / ");
    const name = (slash > 0 ? cleaned.slice(0, slash) : cleaned).trim().replace(/\s+/g, " ");
    const tag = slash > 0 ? cleaned.slice(slash + 3).trim().replace(/\s+/g, " ") : "";
    if (name) out.push({ name, tag });
  }
  return out;
}

export type DuplicateGroup = { nameKey: string; keys: string[]; sameTag: boolean };

/**
 * Entries sharing a name. `sameTag` groups are what the server refuses (same name and same tag, including both
 * untagged); a group whose tags all differ is allowed and returned only so the editor can show the tags in use.
 */
export function findDuplicateNames(entries: readonly EditableEntry[]): DuplicateGroup[] {
  const byName = new Map<string, EditableEntry[]>();
  for (const e of entries) {
    const k = nameKey(e.name);
    if (!k) continue;
    const list = byName.get(k);
    if (list) list.push(e);
    else byName.set(k, [e]);
  }
  const groups: DuplicateGroup[] = [];
  for (const [k, list] of byName) {
    if (list.length < 2) continue;
    const tags = new Set(list.map((e) => nameKey(e.tag)));
    groups.push({ nameKey: k, keys: list.map((e) => e.key), sameTag: tags.size < list.length });
  }
  return groups;
}

/** Entry keys involved in a refused duplicate (same name and same tag). */
export function conflictingEntryKeys(entries: readonly EditableEntry[]): Set<string> {
  const seen = new Map<string, string[]>();
  for (const e of entries) {
    const k = `${nameKey(e.name)}|${nameKey(e.tag)}`;
    if (!nameKey(e.name)) continue;
    const list = seen.get(k);
    if (list) list.push(e.key);
    else seen.set(k, [e.key]);
  }
  const out = new Set<string>();
  for (const list of seen.values()) if (list.length > 1) list.forEach((key) => out.add(key));
  return out;
}

export type EntriesIssue = "too_few" | "too_many" | "blank_name" | "name_too_long" | "tag_too_long" | "duplicate";

export function validateEntries(entries: readonly EditableEntry[]): EntriesIssue[] {
  const issues = new Set<EntriesIssue>();
  if (entries.length < MIN_PARTICIPANTS) issues.add("too_few");
  if (entries.length > MAX_PARTICIPANTS) issues.add("too_many");
  for (const e of entries) {
    const n = [...e.name.trim()].length;
    if (n === 0) issues.add("blank_name");
    if (n > MAX_NAME_LENGTH) issues.add("name_too_long");
    if ([...e.tag.trim()].length > MAX_TAG_LENGTH) issues.add("tag_too_long");
  }
  if (conflictingEntryKeys(entries).size > 0) issues.add("duplicate");
  return [...issues];
}

let keySeq = 0;
export function newEntryKey(): string {
  keySeq += 1;
  return `e${Date.now().toString(36)}${keySeq}`;
}

export function toEditable(list: readonly { name: string; tag?: string | null }[]): EditableEntry[] {
  return list.map((p) => ({ key: newEntryKey(), name: p.name, tag: p.tag ?? "" }));
}

export function toSavePayload(entries: readonly EditableEntry[]): { name: string; tag: string | null }[] {
  return entries.map((e) => ({ name: e.name.trim().replace(/\s+/g, " "), tag: e.tag.trim() ? e.tag.trim().replace(/\s+/g, " ") : null }));
}
