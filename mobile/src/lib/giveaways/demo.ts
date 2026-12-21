/**
 * Rehearsal: demonstration names and a local, unsaved pick. Rehearsal never calls the server, never touches a real
 * giveaway and never sends a notification. The list includes a long name and a same-name pair with tags, so a
 * rehearsal also shows how those look.
 */
import type { GiveawayLanguage } from "./content";
import type { ReelEntry } from "./reel";

const DEMO: Record<GiveawayLanguage, ReelEntry[]> = {
  en: [
    "Maya Cohen", "Yael Abraham", "Tamar Mizrahi", "Shira Peretz", "Daniel Biton", "Roni Dahan", "Ori Azoulay",
    "Michal Friedman", "Adi Shapira", "Lior Gabay", "Hadar Malka", "Avigail Rosenberg-Ben Haim", "Gali Ohayon",
    "Omer Haddad", "Shani Golan", "Itay Sasson", "Inbal Vaknin", "Mor Alon", "Keren Yosef", "Tal Ben David",
  ].map((name) => ({ name, tag: null as string | null })).concat([
    { name: "Noa Levi", tag: "Tue 18:00" },
    { name: "Noa Levi", tag: "Thu 07:00" },
  ]),
  he: [
    "מאיה כהן", "יעל אברהם", "תמר מזרחי", "שירה פרץ", "דניאל ביטון", "רוני דהן", "אורי אזולאי", "מיכל פרידמן",
    "עדי שפירא", "ליאור גבאי", "הדר מלכה", "אביגיל רוזנברג-בן חיים", "גלי אוחיון", "עומר חדד", "שני גולן",
    "איתי ששון", "ענבל וקנין", "מור אלון", "קרן יוסף", "טל בן דוד",
  ].map((name) => ({ name, tag: null as string | null })).concat([
    { name: "נועה לוי", tag: "שלישי 18:00" },
    { name: "נועה לוי", tag: "חמישי 07:00" },
  ]),
};

export function demoEntries(language: GiveawayLanguage): ReelEntry[] {
  return DEMO[language];
}

function randomU32(): number {
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint32Array) => Uint32Array } }).crypto;
  if (c?.getRandomValues) return c.getRandomValues(new Uint32Array(1))[0];
  return Math.floor(Math.random() * 4294967296);
}

/** Unbiased local pick for rehearsal (same rejection sampling as the server). */
export function rehearsalPick(n: number): { winnerIndex: number; seed: number } {
  const limit = Math.floor(4294967296 / n) * n;
  let x = randomU32();
  while (x >= limit) x = randomU32();
  return { winnerIndex: x % n, seed: randomU32() };
}
