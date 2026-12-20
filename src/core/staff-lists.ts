/**
 * Staff lists that steer discovery (task 19). They are optional direction: with every list empty, discovery still
 * finds pages by itself (engine/pipeline/found-pages.ts). Each list is plain items, one per line on the dashboard. Queries and
 * questions are checked against the seller rule when they are saved (and again where they are used); pages must be
 * public http(s) addresses and are fetched through the public-address fetcher like any other read.
 */
import { findRecruitmentWording } from "./policy/seller-rule";

export type StaffListKey = "listening_queries" | "ai_panel_questions" | "watched_pages" | "podcast_feeds" | "podcast_shows" | "speaking_events";

export interface StaffListDef {
  key: StaffListKey;
  title: string;
  help: string;
  kind: "text" | "url";
  /** The discovery source kind whose `config.urls` the list sets (URL lists only). */
  sourceKind: string | null;
  maxItems: number;
  maxLength: number;
}

/**
 * Bounds keep one list from turning a single save into an unbounded number of sources or reads: a query becomes one
 * listening source per granted account; a page is read on every run of its source. They are input limits, not targets.
 */
export const STAFF_LISTS: ReadonlyArray<StaffListDef> = [
  { key: "listening_queries", title: "Listening queries", help: "Buyer searches to listen for on every granted network, beside one per Legiit category. One per line.", kind: "text", sourceKind: null, maxItems: 100, maxLength: 200 },
  { key: "ai_panel_questions", title: "AI answer-panel questions", help: "Buyer questions asked on every answer surface, beside those from Legiit's categories and verified facts. One per line.", kind: "text", sourceKind: null, maxItems: 100, maxLength: 300 },
  { key: "watched_pages", title: "Watched pages", help: "Optional direction: public pages to read for link and mention openings (resource lists, roundups, partner and creator pages). With an answer engine connected, the pages it cites or consults for the panel's questions are read without being listed. One address per line.", kind: "url", sourceKind: "web.prospects", maxItems: 200, maxLength: 2000 },
  { key: "podcast_feeds", title: "Podcast feeds", help: "RSS feeds of Chris's own shows, for clips and episode posts. One address per line.", kind: "url", sourceKind: "podcast.feed", maxItems: 50, maxLength: 2000 },
  { key: "podcast_shows", title: "Podcast shows", help: "Optional direction: show pages to watch for guest bookings. Pages found inviting guests are read without being listed. A pitch that proposes Chris always waits for his approval. One address per line.", kind: "url", sourceKind: "podcast.shows", maxItems: 200, maxLength: 2000 },
  { key: "speaking_events", title: "Event pages", help: "Optional direction: event pages to watch for calls for speakers. Pages found inviting speakers are read without being listed. A pitch that proposes Chris always waits for his approval. One address per line.", kind: "url", sourceKind: "events.speaking", maxItems: 200, maxLength: 2000 },
];

export const staffList = (key: string): StaffListDef | undefined => STAFF_LISTS.find((l) => l.key === key);

/** Items from the textarea: trimmed, blank lines dropped, duplicates kept once (first occurrence). */
export function parseListText(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const t = raw.trim();
    const k = t.toLowerCase();
    if (!t || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

/** Problems with a list, each naming the line it is about; empty when the list can be saved. */
export function validateStaffList(def: StaffListDef, items: ReadonlyArray<string>): string[] {
  const errors: string[] = [];
  if (items.length > def.maxItems) errors.push(`${def.title} holds at most ${def.maxItems} items; this has ${items.length}.`);
  items.forEach((it, i) => {
    const line = `Line ${i + 1}`;
    if (it.length > def.maxLength) errors.push(`${line} is longer than ${def.maxLength} characters.`);
    if (def.kind === "url") {
      let u: URL | null = null;
      try {
        u = new URL(it);
      } catch {
        /* reported below */
      }
      if (!u || (u.protocol !== "https:" && u.protocol !== "http:")) errors.push(`${line} is not a web address (https://…).`);
      else if (u.username || u.password) errors.push(`${line} carries a user name or password; list public pages only.`);
    } else if (findRecruitmentWording({ query: it }).length) {
      errors.push(`${line} looks for people seeking freelance or seller work; Overvoid never recruits sellers.`);
    }
  });
  return errors;
}
