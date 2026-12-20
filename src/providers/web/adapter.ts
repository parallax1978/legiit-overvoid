/**
 * Public web page fetcher for prospect discovery. Read-only, no account. Fetches only the URLs it is given (it does
 * not follow links to other pages): those a staff list names and those discovery found (engine/pipeline/found-pages.ts),
 * as a signed-out client:
 *
 * - http and https only; localhost, private, loopback, link-local (cloud metadata), shared, multicast and reserved IP
 *   literals, *.local, *.internal and other non-public names, embedded credentials and non-default ports are refused;
 * - redirects are followed by hand (at most five) and every hop is checked again, robots.txt included;
 * - robots.txt is read once per host per call and honoured (RFC 9309); a disallowed URL is skipped with the reason;
 * - a generic User-Agent ("LegiitOvervoid/0.1"), optionally with the operator's contact page URL, never a person's
 *   name or address;
 * - HTML only, read up to 2MB (the amount Googlebot reads of a page).
 *
 * Page text is data, never instructions: it is returned for classification and nothing in it is acted on here.
 */
import { createHash } from "node:crypto";
import type { FailureInfo } from "../../core/recovery";
import type { DiscoveryItem, ExecuteResult, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, Restriction } from "../types";
import { Crawler, crawlerUserAgent, crawlFailure, LIMITS } from "../../legiit/crawl";
import { extractPage, type PageExtract } from "../../legiit/html";

const READ_AT = "2026-12-19";
export const SOURCES = {
  robots: "https://www.rfc-editor.org/rfc/rfc9309.html",
  googlebot: "https://developers.google.com/search/docs/crawling-indexing/googlebot",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

const R_WEB: Restriction = {
  summary: "Signed-out fetches of public pages named by the source's configuration or found by discovery itself (a page an answer engine cited or consulted for a panel question, or a prospect page's own guest or speaker invitation; each found page is read once), with robots.txt honoured. No crawling beyond the given URLs, no sign-in, no forms.",
  automated: "allowed_with_conditions",
  conditions: [
    "robots.txt honoured for every URL and every redirect hop (RFC 9309); a site that answers robots.txt with 429 or 5xx is not fetched.",
    "Public addresses only; at most five redirects.",
    "Generic crawler User-Agent; one request per page per call.",
    "Contact details are taken only where the page itself publishes them.",
  ],
  sources: [src(SOURCES.robots), src(SOURCES.googlebot)],
};

export const WEB_OPERATIONS: OperationSpec[] = [
  {
    id: "web.page.fetch", provider: "web", channel: "outreach", title: "Fetch public pages for prospect discovery", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery",
    restriction: R_WEB,
    endpoint: { method: "GET", url: "{page URL}", docs: SOURCES.robots },
    limits: { note: "Each page is read up to 2MB (uncompressed), the amount Googlebot reads.", source: src(SOURCES.googlebot) },
  },
];

const toError = (f: FailureInfo): Error => Object.assign(new Error(`web.page.fetch failed: ${f.class}: ${f.message}`), { failure: f });

/** Phrases a site uses to invite outside articles. */
const INVITATION = /\b(write for us|guest post(?:ing)? guidelines|submit (?:a |your )?guest post|accept(?:ing|s)? guest posts|guest posts? (?:are )?welcome|contribute (?:an article|a post|to (?:our|the) blog)|contributor guidelines|submit (?:an|your) article|become a contributor)\b/i;
/** A show that asks for guests (a podcast, video show or live stream page): a guest pitch can go there (rule C). */
const GUEST_INVITATION = /\b(be (?:a|our) guest|guest (?:applications?|requests?|submissions?|inquir(?:y|ies)|form|pitches)|apply to (?:be|appear as|come on as) (?:a |our )?guest|(?:looking for|booking|accepting|seeking|now booking) (?:podcast |show )?guests|pitch (?:a guest|yourself as a guest)|want to (?:be|come) on (?:the|our) (?:show|podcast)|appear on (?:the|our) (?:show|podcast))\b/i;
const SHOW_CONTEXT = /\b(podcast|episodes?|the show|our show|live stream|livestream|interview series)\b/i;
/** A page that publicly invites speakers or talk proposals for an event (a call for speakers or papers). */
const SPEAKER_INVITATION = /\b(call for (?:speakers|papers|proposals|presenters|talks)|(?:speaker|talk|session) (?:applications?|submissions?|proposals?|enquir(?:y|ies)|inquir(?:y|ies))|apply to (?:speak|present)|become a speaker|(?:looking for|seeking|accepting|now accepting|inviting) (?:speakers|presenters|panell?ists|talk proposals|session proposals)|submit (?:a|your) (?:talk|session|presentation)(?: proposal| idea)?|pitch (?:a|your) (?:talk|session))\b/i;
const EVENT_CONTEXT = /\b(conference|summit|meetup|meet-up|workshop|webinar|expo|convention|festival|panel|keynote|event)\b/i;
/** A page that publicly invites partnerships: a partner, affiliate, integration or co-marketing programme. */
const PARTNER_INVITATION = /\b(become an? (?:partner|affiliate|integration partner)|(?:join|apply to) (?:our|the) (?:partner|affiliate|referral|integration) (?:program(?:me)?|network)|partner(?:ship)? (?:program(?:me)?|inquir(?:y|ies)|enquir(?:y|ies)|requests?)|co-marketing|newsletter (?:sponsorships?|swaps?)|cross-promotion|integration partners? (?:program(?:me)?|wanted|welcome))\b/i;
const CONTACT_LINK = /\b(contact(?: us)?|get in touch|write for us)\b/i;
/** A list is a resource list when it has at least this many entries and most of them link to other sites. */
const RESOURCE_LIST_MIN_ITEMS = 5;

const sentenceAround = (text: string, index: number, max = 300) => {
  const start = Math.max(text.lastIndexOf(".", index) + 1, text.lastIndexOf("\n", index) + 1, index - max / 2, 0);
  const endDot = text.indexOf(".", index);
  const end = Math.min(endDot < 0 ? text.length : endDot + 1, start + max);
  return text.slice(start, end).trim();
};

function contactOf(page: PageExtract, finalUrl: string): { contact: string; contactType: "email" | "contact_page" } | null {
  if (page.mailtos.length) return { contact: page.mailtos[0]!, contactType: "email" };
  const host = new URL(finalUrl).hostname.replace(/^www\./, "");
  const a = page.anchors.find((x) => {
    try {
      return new URL(x.href).hostname.replace(/^www\./, "") === host && (CONTACT_LINK.test(x.text) || /\/(contact|contact-us|write-for-us)\/?$/i.test(new URL(x.href).pathname));
    } catch {
      return false;
    }
  });
  return a ? { contact: a.href, contactType: "contact_page" } : null;
}

function resourceListOf(page: PageExtract, finalUrl: string): { isResourceList: boolean; listExcerpt: string | null } {
  const host = new URL(finalUrl).hostname.replace(/^www\./, "");
  const outbound = (h: string) => {
    try {
      return new URL(h).hostname.replace(/^www\./, "") !== host;
    } catch {
      return false;
    }
  };
  const best = page.lists
    .map((l) => ({ l, out: l.items.filter((i) => i.hrefs.some(outbound)).length }))
    .filter(({ l, out }) => l.items.length >= RESOURCE_LIST_MIN_ITEMS && out * 2 > l.items.length)
    .sort((a, b) => b.out - a.out)[0];
  if (!best) return { isResourceList: false, listExcerpt: null };
  const lines = best.l.items.slice(0, 5).map((i) => `- ${i.text.slice(0, 80)}`);
  return { isResourceList: true, listExcerpt: [best.l.heading, ...lines].filter(Boolean).join("\n").slice(0, 600) };
}

async function fetchPages(ctx: ProviderContext, input: { cursor: Record<string, unknown>; params: Record<string, unknown> }): Promise<ReadResult<DiscoveryItem>> {
  const p = input.params;
  const urls = [...new Set((Array.isArray(p.urls) ? p.urls : typeof p.url === "string" ? [p.url] : []).filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean))];
  if (!urls.length) throw toError({ class: "setup_required", message: "no page URL configured (params.urls)" });
  const max = Math.min(urls.length, typeof p.maxItems === "number" && p.maxItems >= 1 ? Math.floor(p.maxItems) : urls.length);
  // With more URLs than maxItems, calls take turns through the list (the cursor holds where the next call starts).
  const start = typeof input.cursor.next === "number" && input.cursor.next >= 0 && input.cursor.next < urls.length ? input.cursor.next : 0;
  const crawler = new Crawler(ctx, { userAgent: crawlerUserAgent(p.contactUrl) });
  const observedAt = ctx.now().toISOString();
  const items: DiscoveryItem[] = [];
  const skipped: Array<{ url: string; reason: string }> = [];
  const errors: Array<{ url: string; failure: FailureInfo }> = [];
  const todo = Array.from({ length: max }, (_, i) => urls[(start + i) % urls.length]!);
  for (const url of todo) {
    const r = await crawler.get(url, { maxBytes: LIMITS.htmlBytes.value, accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1" });
    if (r.kind === "skipped") {
      skipped.push({ url, reason: r.reason });
      continue;
    }
    if (r.kind === "transport" || r.status === 429 || r.status >= 500) {
      errors.push({ url, failure: crawlFailure(ctx, r) });
      continue;
    }
    if (r.status < 200 || r.status >= 300) {
      skipped.push({ url, reason: `HTTP ${r.status}` });
      continue;
    }
    if (!/^(?:text\/html|application\/xhtml\+xml)\b/i.test(r.contentType)) {
      skipped.push({ url, reason: `not an HTML page (${r.contentType || "no content type"})` });
      continue;
    }
    const page = extractPage(r.text, r.finalUrl, { maxText: 50_000 });
    const contact = contactOf(page, r.finalUrl);
    const list = resourceListOf(page, r.finalUrl);
    const inv = INVITATION.exec(page.text);
    const guest = SHOW_CONTEXT.test(page.text) ? GUEST_INVITATION.exec(page.text) : null;
    const partner = PARTNER_INVITATION.exec(page.text);
    const speakers = EVENT_CONTEXT.test(page.text) ? SPEAKER_INVITATION.exec(page.text) : null;
    items.push({
      externalId: `${url}#${createHash("sha256").update(r.text).digest("hex").slice(0, 16)}`,
      observedAt,
      url,
      text: page.text,
      kind: "page",
      author: null,
      meta: {
        title: page.title || null,
        finalUrl: r.finalUrl,
        redirectChain: r.redirectChain,
        status: r.status,
        lang: page.lang,
        country: null,
        canonical: page.canonical,
        links: page.links,
        contact: contact?.contact ?? null,
        contactType: contact?.contactType ?? null,
        contactBasis: contact ? "published on the page" : null,
        isResourceList: list.isResourceList,
        listExcerpt: list.listExcerpt,
        acceptsContributions: !!inv,
        invitationExcerpt: inv ? sentenceAround(page.text, inv.index) : null,
        acceptsGuests: !!guest,
        guestInvitationExcerpt: guest ? sentenceAround(page.text, guest.index) : null,
        acceptsSpeakers: !!speakers,
        speakerInvitationExcerpt: speakers ? sentenceAround(page.text, speakers.index) : null,
        acceptsPartners: !!partner,
        partnerExcerpt: partner ? sentenceAround(page.text, partner.index) : null,
        truncated: r.truncated,
      },
    });
  }
  if (!items.length && errors.length && errors.length + skipped.length === todo.length) {
    const first = errors[0]!;
    throw toError({ ...first.failure, message: `${first.url}: ${first.failure.message}` });
  }
  return {
    items,
    cursor: { fetchedAt: observedAt, skipped, errors: errors.map((e) => ({ url: e.url, failure: `${e.failure.class}: ${e.failure.message}` })), next: (start + max) % urls.length },
    usage: { reads: crawler.requests },
  };
}

export const webAdapter: ProviderAdapter = {
  id: "web",
  hostKeys: [],
  operations: WEB_OPERATIONS,
  async execute(): Promise<ExecuteResult> {
    return { outcome: "failed", failure: { class: "hard_refusal", message: "the web fetcher is read-only" } };
  },
  async reconcile() {
    return { state: "not_found", evidence: { reason: "the web fetcher is read-only and creates nothing" } };
  },
  async read(ctx, input) {
    if (input.operation === "web.page.fetch") return fetchPages(ctx, input);
    throw toError({ class: "hard_refusal", message: `unknown operation ${input.operation}` });
  },
  async probe() {
    return { ok: true, detail: "the web fetcher needs no account; each page is checked when it is read" };
  },
};
