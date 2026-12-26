/**
 * Giveaway presentation copy: every marketing text the presentation shows, with a default per presentation language.
 *
 * A giveaway stores only what the manager changed: `{ [key]: { text?: string | null; hidden?: boolean } }`. A missing
 * or null `text` means "use the default"; `hidden` removes an optional element. The field list, lengths and which
 * fields can be hidden must match `_giveaway_content_fields()` in supabase/migrations/20261221120000_giveaways.sql, and
 * the two notification defaults must match `_giveaway_notification_text` (checked by content.test.ts).
 *
 * Placeholders: {title} and {prize} are filled in when the text is shown. Only marketing copy lives here: the
 * presentation has no fixed stage labels (no "Giveaway" eyebrow, participant count, "Get ready" or "Drawing" captions).
 */

export type GiveawayLanguage = "he" | "en";

export type ContentFieldKey =
  | "notification_title"
  | "notification_body"
  | "countdown_title"
  | "countdown_subtitle"
  | "intro_title"
  | "intro_subtitle"
  | "prize_description"
  | "winner_headline"
  | "congrats_message"
  | "closing_message";

/** The presentation stage a field appears on (the editor groups by it and the preview jumps to it). */
export type ContentStage = "notification" | "countdown" | "intro" | "reveal";

export type ContentFieldDef = {
  key: ContentFieldKey;
  stage: ContentStage;
  maxLength: number;
  hideable: boolean;
  multiline: boolean;
  /** Placeholders worth offering for this field. */
  placeholders: readonly ("title" | "prize" | "count")[];
};

export const CONTENT_FIELDS: readonly ContentFieldDef[] = [
  { key: "notification_title", stage: "notification", maxLength: 60, hideable: false, multiline: false, placeholders: ["title", "prize"] },
  { key: "notification_body", stage: "notification", maxLength: 160, hideable: false, multiline: true, placeholders: ["title", "prize"] },
  { key: "countdown_title", stage: "countdown", maxLength: 60, hideable: false, multiline: false, placeholders: ["title", "prize"] },
  { key: "countdown_subtitle", stage: "countdown", maxLength: 120, hideable: true, multiline: true, placeholders: ["title", "prize"] },
  { key: "intro_title", stage: "intro", maxLength: 60, hideable: false, multiline: false, placeholders: ["title", "prize"] },
  { key: "intro_subtitle", stage: "intro", maxLength: 120, hideable: true, multiline: true, placeholders: ["title", "prize"] },
  { key: "prize_description", stage: "intro", maxLength: 160, hideable: true, multiline: true, placeholders: ["prize"] },
  { key: "winner_headline", stage: "reveal", maxLength: 40, hideable: true, multiline: false, placeholders: [] },
  { key: "congrats_message", stage: "reveal", maxLength: 220, hideable: true, multiline: true, placeholders: ["prize"] },
  { key: "closing_message", stage: "reveal", maxLength: 160, hideable: true, multiline: true, placeholders: ["title"] },
] as const;

export const CONTENT_FIELD_BY_KEY: Readonly<Record<ContentFieldKey, ContentFieldDef>> = Object.fromEntries(
  CONTENT_FIELDS.map((f) => [f.key, f])
) as Record<ContentFieldKey, ContentFieldDef>;

/** Defaults. An empty string means "nothing unless the manager writes something" (shown as empty, not as hidden). */
export const DEFAULT_TEXT: Readonly<Record<GiveawayLanguage, Readonly<Record<ContentFieldKey, string>>>> = {
  en: {
    notification_title: "It's giveaway time",
    notification_body: "{title} is ready to draw.",
    countdown_title: "{title}",
    countdown_subtitle: "",
    intro_title: "{title}",
    intro_subtitle: "",
    prize_description: "",
    winner_headline: "Giveaway winner",
    congrats_message: "Congratulations! See you at the studio.",
    closing_message: "",
  },
  he: {
    notification_title: "הגיע הזמן להגרלה",
    notification_body: "{title}: ההגרלה מוכנה להתחלה.",
    countdown_title: "{title}",
    countdown_subtitle: "",
    intro_title: "{title}",
    intro_subtitle: "",
    prize_description: "",
    winner_headline: "הזוכה בהגרלה",
    congrats_message: "מזל טוב! נתראה בסטודיו.",
    closing_message: "",
  },
};

export type ContentEntry = { text?: string | null; hidden?: boolean };
export type GiveawayContent = Partial<Record<ContentFieldKey, ContentEntry>>;

export type PlaceholderValues = { title: string; prize: string; count?: number };

export function fillPlaceholders(text: string, values: PlaceholderValues, language: GiveawayLanguage): string {
  const count = values.count == null ? "" : new Intl.NumberFormat(language === "he" ? "he-IL" : "en-US").format(values.count);
  return text
    .split("{title}").join(values.title)
    .split("{prize}").join(values.prize)
    .split("{count}").join(count);
}

/** The text to show, or null when hidden or (for empty defaults) never written. */
export function resolveContent(
  content: GiveawayContent | null | undefined,
  key: ContentFieldKey,
  language: GiveawayLanguage,
  values: PlaceholderValues
): string | null {
  const def = CONTENT_FIELD_BY_KEY[key];
  const entry = content?.[key];
  if (def.hideable && entry?.hidden) return null;
  const custom = typeof entry?.text === "string" ? entry.text.trim() : "";
  const raw = custom || DEFAULT_TEXT[language][key];
  if (!raw) return null;
  const filled = fillPlaceholders(raw, values, language).trim();
  return filled || null;
}

export type ResolvedContent = Record<ContentFieldKey, string | null>;

export function resolveAllContent(
  content: GiveawayContent | null | undefined,
  language: GiveawayLanguage,
  values: PlaceholderValues
): ResolvedContent {
  const out = {} as ResolvedContent;
  for (const f of CONTENT_FIELDS) out[f.key] = resolveContent(content, f.key, language, values);
  return out;
}

export type ContentIssue = { key: ContentFieldKey; reason: "too_long" | "blank" };

/** Client-side mirror of the server check; the editor blocks saving while this returns anything. */
export function validateContent(content: GiveawayContent): ContentIssue[] {
  const issues: ContentIssue[] = [];
  for (const f of CONTENT_FIELDS) {
    const e = content[f.key];
    const t = e?.text;
    // An erased field means "use the default", and a hidden one has no input to fix: neither is saved as invalid.
    if (typeof t !== "string" || t === "" || (f.hideable && e?.hidden)) continue;
    const len = [...t.trim()].length;
    if (len === 0) issues.push({ key: f.key, reason: "blank" });
    else if (len > f.maxLength) issues.push({ key: f.key, reason: "too_long" });
  }
  return issues;
}

/** Drop empty custom texts (= default) and hidden flags on fields that cannot be hidden, for saving. */
export function normalizeContentForSave(content: GiveawayContent): GiveawayContent {
  const out: GiveawayContent = {};
  for (const f of CONTENT_FIELDS) {
    const e = content[f.key];
    if (!e) continue;
    const hidden = f.hideable && e.hidden === true;
    let text = typeof e.text === "string" && e.text.trim() ? e.text.trim() : null;
    if (hidden && text !== null && charCount(text) > f.maxLength) text = null;
    if (text === null && !hidden) continue;
    out[f.key] = hidden ? { text, hidden: true } : { text };
  }
  return out;
}

/** Character count as a person counts it (surrogate pairs and emoji count once). */
export function charCount(text: string): number {
  return [...text].length;
}
