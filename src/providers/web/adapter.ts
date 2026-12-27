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
import type { DiscoveryItem, ExecuteResult, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, Restriction, WebSearchQuery } from "../types";
import { countryOf, refusalIn } from "../../core/policy/contact-eligibility";
import { namesExcludedBrand } from "../../core/policy/exclusions";
import { Crawler, crawlerUserAgent, crawlFailure, LIMITS } from "../../legiit/crawl";
import { extractPage, type PageExtract } from "../../legiit/html";
import { readPage, renderDiscussion } from "../../legiit/page-content";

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

const SEARCH_DOCS = "https://vercel.com/docs/ai-gateway/models-and-providers/web-search";

export const WEB_OPERATIONS: OperationSpec[] = [
  {
    id: "web.page.fetch", provider: "web", channel: "outreach", title: "Fetch public pages for prospect discovery", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery",
    restriction: R_WEB,
    endpoint: { method: "GET", url: "{page URL}", docs: SOURCES.robots },
    limits: { note: "Each page is read up to 2MB (uncompressed), the amount Googlebot reads.", source: src(SOURCES.googlebot) },
  },
  {
    id: "web.search.query", provider: "web", channel: "outreach", title: "Search the public web for demand, mentions and prospects", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery",
    restriction: {
      summary: "General web search through the model gateway the owner configured. A result is a lead: the page it names is read separately, with robots.txt honoured, before anything is made of it.",
      automated: "allowed_with_conditions",
      conditions: ["Billed per search on the gateway's ordinary usage ($5 per 1,000 searches, plus the tokens of the model request that carries it).", "Results are recorded as search observations with their query, never as rankings."],
      sources: [{ url: SEARCH_DOCS, readAt: "2026-12-22" }],
    },
    endpoint: { method: "POST", url: "https://ai-gateway.vercel.sh/v4/ai/language-model", docs: SEARCH_DOCS },
    limits: { note: "At most 20 results a search and 20 domains in its filter.", source: { url: SEARCH_DOCS, readAt: "2026-12-22" } },
  },
];

const toError = (f: FailureInfo, op = "web.page.fetch"): Error => Object.assign(new Error(`${op} failed: ${f.class}: ${f.message}`), { failure: f });

/** Results asked for per search: the tool's documented default. The price is per search, not per result. */
export const RESULTS_PER_SEARCH = 10;

/** Phrases a site uses to invite outside articles. */
const INVITATION = /\b(write for us|guest post(?:ing)? guidelines|submit (?:a |your )?guest post|accept(?:ing|s)? guest posts|guest posts? (?:are )?welcome|contribute (?:an article|a post|to (?:our|the) blog)|contributor guidelines|submit (?:an|your) article|become a contributor)\b/i;
/** A show that asks for guests (a podcast, video show or live stream page): a guest pitch can go there (rule C). */
const GUEST_INVITATION = /\b(be (?:a|our) guest|guest (?:applications?|requests?|submissions?|inquir(?:y|ies)|form|pitches)|apply to (?:be|appear as|come on as) (?:a |our )?guest|(?:looking for|booking|accepting|seeking|now booking) (?:podcast |show )?guests|pitch (?:a guest|yourself as a guest)|want to (?:be|come) on (?:the|our) (?:show|podcast)|appear on (?:the|our) (?:show|podcast))\b/i;
const SHOW_CONTEXT = /\b(podcast|episodes?|the show|our show|live stream|livestream|interview series)\b/i;
/** A page that publicly invites speakers or talk proposals for an event (a call for speakers or papers). */
const SPEAKER_INVITATION = /\b(call for (?:speakers|papers|proposals|presenters|talks)|(?:speaker|talk|session) (?:applications?|submissions?|proposals?|nominations?|enquir(?:y|ies)|inquir(?:y|ies))|apply to (?:speak|present)|become a speaker|(?:looking for|seeking|accepting|now accepting|inviting) (?:speakers|presenters|panell?ists|talk proposals|session proposals)|submit (?:a|your) (?:talk|session|presentation)(?: proposal| idea)?|pitch (?:a|your) (?:talk|session))\b/i;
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
  const link = contactLinkOf(page, finalUrl);
  return link ? { contact: link, contactType: "contact_page" } : null;
}

/** The site's own contact page, as this page links it. */
function contactLinkOf(page: PageExtract, finalUrl: string): string | null {
  const host = new URL(finalUrl).hostname.replace(/^www\./, "");
  const a = page.anchors.find((x) => {
    try {
      return new URL(x.href).hostname.replace(/^www\./, "") === host && (CONTACT_LINK.test(x.text) || /\/(contact|contact-us|write-for-us)\/?$/i.test(new URL(x.href).pathname));
    } catch {
      return false;
    }
  });
  return a ? a.href : null;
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

/**
 * Sites whose pages belong to somebody else: the site's own contact page reaches the directory or the platform, not the
 * show, event or business the page is about, so it is never used as that page's contact.
 */
const HOSTS_OTHERS = /(^|\.)(apple|spotify|youtube|google|facebook|instagram|linkedin|x|twitter|reddit|quora|medium|substack|github|eventbrite|meetup|sessionize|papercall|lu|luma|podstatus|listennotes|podchaser|podbean|buzzsprout|libsyn|goodpods|rephonic|podmatch|matchmaker|typeform|jotform|airtable|notion|slideshare|issuu|wikipedia)\.[a-z.]{2,6}$/i;

/** The page where a site's owner says who and where they are: its terms, then its privacy notice, then its about page. */
const OWNER_PAGES = [/\bterms\b/i, /\bprivacy\b/i, /\b(?:about|imprint|legal)\b/i];
async function readOwnerPage(crawler: Crawler, from: PageExtract, pageUrl: string): Promise<{ url: string; country: string | null; refusal: string | null } | null> {
  const host = new URL(pageUrl).hostname.toLowerCase().replace(/^www\./, "");
  if (HOSTS_OTHERS.test(host)) return null;
  const own = from.anchors.filter((x) => {
    try {
      const u = new URL(x.href);
      return u.hostname.toLowerCase().replace(/^www\./, "") === host && u.pathname !== new URL(pageUrl).pathname;
    } catch {
      return false;
    }
  });
  const link = OWNER_PAGES.map((re) => own.find((x) => re.test(x.text) || re.test(new URL(x.href).pathname.replace(/[-_/]+/g, " ")))).find(Boolean);
  if (!link) return null;
  const r = await crawler.get(link.href, { maxBytes: LIMITS.htmlBytes.value, accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1" });
  if (r.kind === "skipped" || r.kind === "transport" || r.status < 200 || r.status >= 300 || !/^(?:text\/html|application\/xhtml\+xml)\b/i.test(r.contentType)) return null;
  const text = extractPage(r.text, r.finalUrl, { maxText: 60_000 }).text;
  return { url: r.finalUrl, country: countryOf(r.finalUrl, text).country, refusal: refusalIn(text) };
}

/** A site's own contact page: one more page of the same site, its words, and an address on the site's own domain if it gives one. */
async function readContactPage(crawler: Crawler, contactUrl: string, pageUrl: string): Promise<{ contact: string | null; url: string; text: string } | null> {
  const host = new URL(pageUrl).hostname.toLowerCase().replace(/^www\./, "");
  if (HOSTS_OTHERS.test(host) || contactUrl.replace(/[#?].*$/, "") === pageUrl.replace(/[#?].*$/, "")) return null;
  const r = await crawler.get(contactUrl, { maxBytes: LIMITS.htmlBytes.value, accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1" });
  if (r.kind === "skipped" || r.kind === "transport" || r.status < 200 || r.status >= 300 || !/^(?:text\/html|application\/xhtml\+xml)\b/i.test(r.contentType)) return null;
  const page = extractPage(r.text, r.finalUrl, { maxText: 8_000 });
  const own = page.mailtos.find((m) => {
    const domain = m.split("@")[1]?.toLowerCase() ?? "";
    return !!domain && (domain === host || host.endsWith(`.${domain}`) || domain.endsWith(`.${host}`));
  });
  return { contact: own ?? null, url: r.finalUrl, text: page.text };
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
    const maxText = typeof p.maxText === "number" && p.maxText > 0 ? Math.min(50_000, Math.floor(p.maxText)) : 50_000;
    const page = readPage(r.text, r.finalUrl, { maxText, readAt: ctx.now() });
    // What the page is read for is its own content (D-067): a discussion's posts, each with its writer and date, or the
    // page's text without navigation, sidebars, footers and lists of related or recommended pages. An invitation, a
    // mention or a request found only in those parts is not something this page says. The whole page is still read
    // where it protects somebody: the address that tells the owner's country, a refusal of unsolicited messages.
    const shown = page.discussion ? renderDiscussion(page.discussion, maxText) : null;
    // The page's title is the page's own word for what it is: it is read with the content when the content does not
    // already carry it (a page whose heading sits in its banner).
    const titled = page.title && !page.content.toLowerCase().includes(page.title.toLowerCase().slice(0, 60)) ? `${page.title}\n${page.content}`.slice(0, maxText) : page.content;
    const own = shown?.text ?? titled;
    const published = contactOf(page, r.finalUrl);
    const list = resourceListOf(page, r.finalUrl);
    const inv = INVITATION.exec(own);
    const guest = SHOW_CONTEXT.test(own) ? GUEST_INVITATION.exec(own) : null;
    const partner = PARTNER_INVITATION.exec(own);
    const speakers = EVENT_CONTEXT.test(own) ? SPEAKER_INVITATION.exec(own) : null;
    // A page worth writing to that gives no address, or not where its owner is (the rules for a first message depend on
    // the country): the site's own contact page may.
    const worthWriting = !!(inv || guest || partner || speakers || list.isResourceList || /\blegiit\b/i.test(own));
    const link = worthWriting && (published?.contactType !== "email" || countryOf(r.finalUrl, page.text).country === null) ? contactLinkOf(page, r.finalUrl) : null;
    const via = link ? await readContactPage(crawler, link, r.finalUrl) : null;
    const contact = published?.contactType !== "email" && via?.contact ? { contact: via.contact, contactType: "email" as const } : published;
    // Which rules a first message falls under depends on where the owner is. An address neither page places is looked up
    // once more on the site's own terms, privacy or about page, where owners give their postal address (D-110).
    const placed = countryOf(r.finalUrl, `${page.text}\n${via?.text ?? ""}`);
    const home = worthWriting && contact?.contactType === "email" && !placed.country && !/several countries/.test(placed.basis) ? await readOwnerPage(crawler, page, r.finalUrl) : null;
    items.push({
      externalId: `${url}#${createHash("sha256").update(r.text).digest("hex").slice(0, 16)}`,
      observedAt,
      url,
      text: own,
      kind: "page",
      author: null,
      meta: {
        title: page.title || null,
        evidenceFrom: shown ? "the discussion's own posts" : "the page's own content",
        ...(shown && page.discussion ? { posts: shown.posts.slice(0, 80), discussion: { title: page.discussion.title, board: page.discussion.board, from: page.discussion.from, posts: page.discussion.posts.length, lastPostAt: page.dates.modified } } : {}),
        pageDates: page.dates,
        ...(page.rest ? { pageRest: page.rest.slice(0, 6_000) } : {}),
        finalUrl: r.finalUrl,
        redirectChain: r.redirectChain,
        status: r.status,
        lang: page.lang,
        country: null,
        canonical: page.canonical,
        links: page.links,
        contact: contact?.contact ?? null,
        contactType: contact?.contactType ?? null,
        contactBasis: contact && contact === published ? "published on the page" : contact ? "published on the site's own contact page" : null,
        ...(via || home?.refusal ? { contactPageUrl: via?.url ?? home!.url, contactPageText: [via?.text, home?.refusal].filter(Boolean).join("\n") } : {}),
        ...(home?.country ? { siteCountry: { country: home.country, basis: `a ${home.country} postal address on the site's own page ${home.url}` } } : {}),
        isResourceList: list.isResourceList,
        listExcerpt: list.listExcerpt,
        acceptsContributions: !!inv,
        invitationExcerpt: inv ? sentenceAround(own, inv.index) : null,
        acceptsGuests: !!guest,
        guestInvitationExcerpt: guest ? sentenceAround(own, guest.index) : null,
        acceptsSpeakers: !!speakers,
        speakerInvitationExcerpt: speakers ? sentenceAround(own, speakers.index) : null,
        acceptsPartners: !!partner,
        partnerExcerpt: partner ? sentenceAround(own, partner.index) : null,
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

interface SearchParams {
  lane?: string;
  searches?: Array<{ q: string; recency?: WebSearchQuery["recency"]; include?: string[]; exclude?: string[]; country?: string }>;
  maxItems?: number;
}

/**
 * The next few of the source's searches, taking turns through the whole list (the cursor holds where the next run
 * starts). `maxItems` is the recorded number of searches per run. A search that fails after others succeeded ends the
 * run there with what was found; the next run starts at the one that failed.
 *
 * Questions that have never been asked go first (`cursor.first`, written when the list gains questions:
 * sources-sync.ts): what a new strategy wants found out, or a corrected question about a product, is asked now and
 * not when the round comes back to its place in the list, which for the buyers' questions takes days. The round keeps
 * its place: it goes on from where it was once the new questions are asked. A question no longer in the list is
 * dropped unasked.
 */
async function searchWeb(ctx: ProviderContext, input: { cursor: Record<string, unknown>; params: Record<string, unknown> }): Promise<ReadResult<DiscoveryItem>> {
  const p = input.params as SearchParams;
  const fail = (f: FailureInfo) => toError(f, "web.search.query");
  if (!ctx.search) throw fail({ class: "setup_required", message: "no web search is configured (it runs through the model gateway: OV_MODEL_PROVIDER)" });
  const list = (p.searches ?? []).filter((s) => typeof s?.q === "string" && s.q.trim());
  if (!list.length) throw fail({ class: "setup_required", message: "no question to search for: Legiit's categories have not been read yet" });
  const n = Math.min(list.length, typeof p.maxItems === "number" && p.maxItems >= 1 ? Math.floor(p.maxItems) : 1);
  const start = typeof input.cursor.next === "number" && input.cursor.next >= 0 ? input.cursor.next % list.length : 0;
  const first = [...new Set((Array.isArray(input.cursor.first) ? input.cursor.first : []).filter((q): q is string => typeof q === "string"))].filter((q) => list.some((s) => s.q === q));
  // This run's questions: the new ones, then the round from where it stands. `round` is how far the round has moved
  // once the question is asked (a question just asked as a new one is passed over, not asked twice).
  const plan: Array<{ s: (typeof list)[number]; round: number | null }> = first.slice(0, n).map((q) => ({ s: list.find((x) => x.q === q)!, round: null }));
  for (let step = 0; plan.length < n && step < list.length; step++) {
    const s = list[(start + step) % list.length]!;
    if (!plan.some((x) => x.s.q === s.q)) plan.push({ s, round: step + 1 });
  }
  const at = ctx.now().toISOString();
  const items: DiscoveryItem[] = [];
  const ran: Array<{ q: string; results: number }> = [];
  let error: string | null = null;
  let moved = 0;
  for (const { s, round } of plan) {
    try {
      const r = await ctx.search.search({ query: s.q, maxResults: RESULTS_PER_SEARCH, recency: s.recency ?? null, includeDomains: s.include, excludeDomains: s.exclude, country: s.country ?? null });
      ran.push({ q: s.q, results: r.hits.length });
      if (round !== null) moved = round;
      for (const h of r.hits) {
        if (namesExcludedBrand(h.url, h.title)) continue;
        items.push({
          externalId: h.url, observedAt: at, url: h.url, text: `${h.title}\n${h.snippet}`.trim(), kind: "search_result", author: null,
          meta: { title: h.title || null, publishedAt: h.publishedAt, query: s.q, askedAs: r.askedAs, lane: p.lane ?? null, country: s.country ?? null, engine: r.engine, searchReference: r.reference },
        });
      }
    } catch (e) {
      const f = (e as { failure?: FailureInfo }).failure ?? { class: "transient" as const, message: String((e as Error).message ?? e).slice(0, 300) };
      if (!ran.length) throw fail(f);
      error = `${f.class}: ${f.message}`;
      break;
    }
  }
  const left = first.filter((q) => !ran.some((x) => x.q === q));
  return { items, cursor: { next: (start + moved) % list.length, searchedAt: at, ran, ...(left.length ? { first: left } : {}), ...(error ? { error } : {}) }, usage: { reads: ran.length } };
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
    if (input.operation === "web.search.query") return searchWeb(ctx, input);
    throw toError({ class: "hard_refusal", message: `unknown operation ${input.operation}` });
  },
  async probe() {
    return { ok: true, detail: "the web fetcher needs no account; each page is checked when it is read" };
  },
};
