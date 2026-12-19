/**
 * Results of one verified outreach message (plan section 3, "Outreach, PR, partners, creators, affiliates"): each send
 * is verified from the sending provider's records elsewhere; here its outcome is read.
 * - reply: a person answered this touch (the first reply after it and before the next touch to the same address).
 *   Auto-replies do not count; an opt-out or complaint is a reply that is counted as such, not as interest.
 * - complaints: that reply was a complaint.
 * - placement_found: the page the outreach was about (or a page on the same site the person pointed to in the thread;
 *   for a press request, which has no page of its own, any page the journalist pointed to)
 *   was fetched and links to Legiit, or shows the requested item: its title, or a sentence of it as sent (a quote
 *   published without a link is a placement, counted as awareness and never as a visit). A page that could not be
 *   read leaves the reading unknown, never zero.
 * - disclosure_found (creators): where the placement was found, whether that page discloses the collaboration in the
 *   creator's words or with a paid-promotion label. With no placement found it is not read (unknown, never zero).
 * Bounces are not read here: they stay unknown until the sending provider's bounce records are read.
 */
import type pg from "pg";
import type { JobCtx } from "../runner";
import type { DiscoveryItem } from "../../providers/types";
import { all, one } from "../../db/pool";

const OUTREACH_KINDS = new Set(["cold_outreach", "follow_up", "reply", "requested_item"]);
/** Classes that are not a person answering (an auto-reply). */
const NOT_A_REPLY = new Set(["out_of_office"]);
/** Legiit's own hosts: a link to one of these on the prospect's page is the placement. */
const LEGIIT_HOST = /(^|\.)(legiit\.com|legiitleads\.com)$/i;
const URL_IN_TEXT = /\bhttps?:\/\/[^\s<>()"']+/gi;

export interface Reading {
  metric: string;
  value: number | null;
  source: string;
  /** Pages where the placement shows the item without linking to Legiit: link-free awareness. */
  awareness?: Array<{ url: string; outlet: string }>;
}

const hostOf = (u: string): string | null => {
  try {
    return new URL(u).hostname.toLowerCase();
  } catch {
    return null;
  }
};
/** The site a page belongs to, for matching a URL the person sent in the thread (subdomains of it included). */
const siteOf = (host: string) => host.replace(/^www\./, "");

const norm = (s: string) => s.toLowerCase().replace(/[\u2018\u2019\u201c\u201d"']/g, "").replace(/\s+/g, " ").trim();
/**
 * Sentences of the item long enough (eight words or more) that finding one verbatim on a page is not a coincidence;
 * the closing punctuation is left off, since a publication often quotes a sentence mid-paragraph ("...buy," said).
 */
export function distinctiveSentences(body: string | null | undefined): string[] {
  return String(body ?? "").split(/(?<=[.!?])\s+|\n+/).map((x) => norm(x).replace(/[.!?,;:]+$/, "")).filter((x) => x.split(" ").length >= 8);
}

/** The pages read that carry the placement; null when none of the pages could be read. */
function linksLegiit(it: DiscoveryItem): boolean {
  const links = Array.isArray(it.meta?.links) ? (it.meta!.links as unknown[]).filter((x): x is string => typeof x === "string") : [];
  return links.some((l) => LEGIIT_HOST.test(hostOf(l) ?? ""));
}

export function placementPages(items: DiscoveryItem[], urls: string[], item: { title?: string | null; body?: string | null } | null): DiscoveryItem[] | null {
  const read = items.filter((it) => urls.includes(it.url) || urls.includes(String(it.meta?.finalUrl ?? "")));
  if (!read.length) return null;
  const title = norm(String(item?.title ?? ""));
  const sentences = distinctiveSentences(item?.body);
  return read.filter((it) => {
    if (linksLegiit(it)) return true;
    const text = norm(it.text);
    return (title.length >= 12 && text.includes(title)) || sentences.some((x) => text.includes(x));
  });
}

export function placementIn(items: DiscoveryItem[], urls: string[], item: { title?: string | null; body?: string | null } | null): boolean | null {
  const pages = placementPages(items, urls, item);
  return pages === null ? null : pages.length > 0;
}

/** A collaboration disclosed in the creator's own words, or a paid-promotion label on the page. */
export const DISCLOSURE = /#(?:ad|sponsored|partner|collab)\b|\b(?:sponsored\s+by|paid\s+(?:partnership|promotion)|includes\s+paid\s+promotion|in\s+(?:partnership|collaboration)\s+with|(?:a|is\s+a)\s+collaboration\s+with|partnered\s+with|affiliate\s+links?)\b/i;

/** Readings for one verified action; empty when it is not outreach or declares none of these metrics. */
export async function outreachReadings(ctx: JobCtx, a: { id: string; kind: string; account_id: string; recipients: Array<{ address?: string }> | null; conversation_id: string | null; submitted_at: Date | string | null; verified_at: Date | string | null; item?: { title?: string | null; body?: string | null } | null; measurement: { metrics?: string[] } | null; wo_meta: Record<string, unknown> | null }): Promise<Reading[]> {
  const declared = new Set(a.measurement?.metrics ?? []);
  if (!OUTREACH_KINDS.has(a.kind) || !(declared.has("reply") || declared.has("placement_found") || declared.has("complaints"))) return [];
  const { deps } = ctx;
  const out: Reading[] = [];
  const address = String(a.recipients?.[0]?.address ?? "").toLowerCase() || null;
  const sentAt = new Date(a.submitted_at ?? a.verified_at ?? deps.clock.now());

  const facts = await ctx.tx("ov_reconciler", async (c: pg.PoolClient) => {
    // The next touch to the same address bounds which replies answer this one.
    const next = address ? await one(c, `select min(submitted_at) at from ov.actions where id <> $1 and account_id = $2 and submitted_at > $3 and recipients @> $4::jsonb`, [a.id, a.account_id, sentAt, JSON.stringify([{ address }])]) : null;
    const until = next?.at ? new Date(next.at) : null;
    // Every message since this touch: replies to it are those before the next touch; a page the person pointed at
    // counts whenever they sent it.
    const replies = await all(
      c,
      `select m.classification->>'class' as cls, m.body, m.received_at
         from ov.inbound_messages m join ov.conversations cv on cv.id = m.conversation_id left join ov_contacts.contacts ct on ct.id = cv.contact_id
        where m.received_at >= $1
          and (cv.id = $2 or ($3::text is not null and (lower(cv.handle) = $3 or lower(ct.email) = $3)))
        order by m.received_at`,
      [sentAt, a.conversation_id, address],
    );
    return { replies, until };
  });

  const human = facts.replies.filter((r) => r.cls && !NOT_A_REPLY.has(String(r.cls)) && (!facts.until || new Date(r.received_at) < facts.until));
  if (declared.has("reply")) out.push({ metric: "reply", value: human.length ? 1 : 0, source: "inbound.classified" });
  if (declared.has("complaints")) out.push({ metric: "complaints", value: human.some((r) => r.cls === "complaint") ? 1 : 0, source: "inbound.classified" });

  if (declared.has("placement_found")) {
    const page = typeof a.wo_meta?.pageUrl === "string" && /^https?:\/\//i.test(a.wo_meta.pageUrl) ? a.wo_meta.pageUrl : null;
    const site = page ? hostOf(page) : null;
    // URLs the person sent in the thread: on the same site as the page the outreach was about; where it was about no
    // web page (a press request answered by email), any page they pointed to. The read itself is a public fetch.
    const pointed = facts.replies
      .flatMap((r) => String(r.body ?? "").match(URL_IN_TEXT) ?? [])
      .map((u) => u.replace(/[.,;:!?]+$/, ""))
      .filter((u) => {
        const h = hostOf(u);
        if (!h) return false;
        return site ? siteOf(h) === siteOf(site) || h.endsWith(`.${siteOf(site)}`) : true;
      });
    const urls = [...new Set([...(page ? [page] : []), ...pointed])].slice(0, 5);
    const fetch = deps.providers.op("web.page.fetch");
    let value: number | null = null;
    let disclosed: number | null = null;
    let awareness: Array<{ url: string; outlet: string }> = [];
    if (urls.length && fetch?.adapter.read) {
      ctx.usage.providerCalls++;
      try {
        const r = await fetch.adapter.read(deps.providerCtx, { operation: "web.page.fetch", accountId: null, externalAccountId: null, cursor: {}, params: { urls } });
        const pages = placementPages(r.items as DiscoveryItem[], urls, a.item ?? null);
        value = pages === null ? null : pages.length ? 1 : 0;
        awareness = (pages ?? []).filter((it) => !linksLegiit(it)).map((it) => ({ url: String(it.meta?.finalUrl ?? it.url), outlet: hostOf(String(it.meta?.finalUrl ?? it.url)) ?? "unknown" }));
        if (declared.has("disclosure_found") && pages?.length) disclosed = pages.some((it) => DISCLOSURE.test(it.text)) ? 1 : 0;
      } catch (e) {
        deps.log("placement_read_failed", { action: a.id, error: (e as Error).message });
      }
    }
    out.push({ metric: "placement_found", value, source: "web.page.fetch", ...(awareness.length ? { awareness } : {}) });
    if (declared.has("disclosure_found")) out.push({ metric: "disclosure_found", value: disclosed, source: "web.page.fetch" });
  }
  return out;
}
