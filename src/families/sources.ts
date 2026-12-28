/**
 * Source kinds shared by lead modules. Provider-backed kinds name the read operation they use; raw external text
 * goes to the tool-less extractor ("model"), structured readings become findings in code ("code"). Computed kinds
 * read Overvoid's own tables. Every rule that decides "far above", "losing" or "recurring" is relative to the
 * source's own baseline (its median and spread, or a significance test on its own counts), never a preset number.
 */
import { staleYear } from "./blog-titles";
import { evaluateContact } from "../core/policy/contact-eligibility";
import type pg from "pg";
import type { DiscoveryItem } from "../providers/types";
import type { FindingDraft, SourceKindDef } from "./types";
import { EVIDENCE_RULE, offersOwnServices } from "./evidence";
import { applyCategoryListing } from "../legiit/categories";
import { loadChoices, numOrNull } from "../engine/choices";
import { CALCULATOR_ID, specFromFacts, type PriceFact } from "../site/calculator";
import { contentHash } from "../site/document";
import { pageStats } from "../site/store";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const Z95 = 1.959964;

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
}
export function mad(xs: number[]): number {
  const m = median(xs);
  return median(xs.map((x) => Math.abs(x - m)));
}
/** Robust outlier against the subject's own history: above median + 3 × scaled MAD (a standard robust rule). */
export function robustOutlier(value: number, own: number[]): { outlier: boolean; ratio: number } {
  if (own.length < 3) return { outlier: false, ratio: 0 };
  const m = median(own);
  const spread = 1.4826 * mad(own);
  return { outlier: value > m + 3 * Math.max(spread, 1e-9), ratio: m > 0 ? value / m : Infinity };
}
/** Two Poisson counts: is `cur` significantly below `prev`? */
export function significantDrop(cur: number, prev: number): boolean {
  if (prev + cur === 0) return false;
  return (prev - cur) / Math.sqrt(prev + cur) >= Z95;
}
/**
 * Two proportions (successes over trials per arm): is the variant's rate significantly below the control's? A
 * one-sided pooled two-proportion z-test at the same 95% level as every other comparison here.
 */
export function significantlyLowerRate(variantSuccesses: number, variantTrials: number, controlSuccesses: number, controlTrials: number): boolean {
  if (variantTrials <= 0 || controlTrials <= 0) return false;
  const pooled = (variantSuccesses + controlSuccesses) / (variantTrials + controlTrials);
  if (pooled <= 0 || pooled >= 1) return false;
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / variantTrials + 1 / controlTrials));
  return (controlSuccesses / controlTrials - variantSuccesses / variantTrials) / se >= Z95;
}
/** Observed rate significantly below an expected rate (binomial normal approximation). */
export function significantlyBelow(successes: number, trials: number, expectedRate: number): boolean {
  if (trials <= 0 || expectedRate <= 0 || expectedRate >= 1) return false;
  const se = Math.sqrt((expectedRate * (1 - expectedRate)) / trials);
  return (expectedRate - successes / trials) / se >= Z95;
}

function f(d: Omit<FindingDraft, "observedAt" | "freshUntil" | "baseline" | "meta"> & { observedAt: string | Date; freshHours?: number | null; baseline?: Record<string, unknown>; meta?: Record<string, unknown> }): FindingDraft {
  const at = new Date(d.observedAt);
  return { kind: d.kind, summary: d.summary, quote: d.quote, url: d.url, observedAt: at, products: d.products, evidenceStrength: d.evidenceStrength, freshUntil: d.freshHours ? new Date(at.getTime() + d.freshHours * HOUR) : null, baseline: d.baseline ?? {}, meta: d.meta ?? {}, dedupeKey: d.dedupeKey };
}

// ------------------------------------------------------------------------------------------------
// Provider-backed listening (raw text → extractor)
/**
 * A post read through a network's own interface is one person's words with that person's own date. Code checks who is
 * speaking before a buyer need is kept from it (D-067): a writer offering their own services is not asking for any,
 * whatever the reading says. The finding is stamped with the evidence rule it was read under.
 */
const heardPost: NonNullable<SourceKindDef["refine"]> = (d, item) => {
  if (d.meta?.buyerIntent === "buyer" && offersOwnServices(item.text)) return null;
  return { ...d, meta: { ...d.meta, evidenceRule: EVIDENCE_RULE } };
};
export const DISCOURSE_TOPICS: SourceKindDef = { id: "discourse.topics", operation: "discourse.latest.read", needsAccount: true, extraction: "model", params: (s) => ({ noPromotionCategories: s.config.noPromotionCategories ?? [] }), refine: heardPost };
export const YOUTUBE_OWN: SourceKindDef = {
  id: "youtube.own", operation: "youtube.channel.videos", needsAccount: true, extraction: "code",
  // Baseline comparisons and retention peaks are readings taken now: they are observed at read time, and their
  // freshness runs from then. The video's own publication time stays in meta.
  toFindings: (items, src, now) =>
    items.flatMap((it) => {
      const out: FindingDraft[] = [];
      const readAt = now.toISOString();
      const curve = (it.meta?.sameAgeViews as number[] | undefined) ?? [];
      const views = Number(it.metrics?.views ?? NaN);
      if (Number.isFinite(views) && curve.length >= 3) {
        const m = median(curve);
        const spread = 1.4826 * mad(curve);
        if (views > m + 3 * spread) out.push(f({ kind: "video_above_baseline", summary: `"${it.text.slice(0, 100)}" is ahead of the channel's videos at the same age`, quote: it.text.slice(0, 200), url: it.url, observedAt: readAt, products: [], evidenceStrength: 0.8, freshHours: 96, baseline: { sameAgeMedian: m }, meta: { videoId: it.externalId, views, publishedAt: it.observedAt }, dedupeKey: `${src.id}:above:${it.externalId}` }));
        // Trailing is judged per packaging state: once a change is live, a later reading that still trails is new
        // evidence for another concept (selection waits until the change itself has been measured).
        if (views < m - 3 * spread && views >= 0) out.push(f({ kind: "video_below_baseline", summary: `"${it.text.slice(0, 100)}" trails the channel's videos at the same age`, quote: it.text.slice(0, 200), url: it.url, observedAt: readAt, products: [], evidenceStrength: 0.7, freshHours: 168, baseline: { sameAgeMedian: m }, meta: { videoId: it.externalId, views, publishedAt: it.observedAt, title: it.meta?.title, thumbnail: it.meta?.thumbnail, description: it.meta?.description, tags: it.meta?.tags ?? null, stateHash: it.meta?.stateHash ?? null }, dedupeKey: `${src.id}:below:${it.externalId}:${it.meta?.stateHash ?? ""}` }));
      }
      // A rise counts as a peak only when it is larger than three times the curve's own point-to-point variation
      // (a robust spread), so ordinary wobble in the retention curve is not read as a re-watch moment.
      const noise = Number(it.meta?.retentionNoise ?? NaN);
      for (const p of (it.meta?.retentionPeaks as Array<{ startSeconds: number; endSeconds: number; relative: number; audienceWatchRatio: number }> | undefined) ?? []) {
        const rise = p.relative > 0 ? p.audienceWatchRatio - p.audienceWatchRatio / p.relative : 0;
        if (p.relative > 1 && Number.isFinite(noise) && rise > 3 * noise) out.push(f({ kind: "retention_peak", summary: `Retention peak at ${p.startSeconds}s in "${it.text.slice(0, 80)}"`, quote: it.text.slice(0, 200), url: it.url, observedAt: readAt, products: [], evidenceStrength: 0.75, freshHours: 24 * 14, meta: { videoId: it.externalId, publishedAt: it.observedAt, start: p.startSeconds, end: p.endSeconds, relative: p.relative }, dedupeKey: `${src.id}:peak:${it.externalId}:${p.startSeconds}` }));
      }
      return out;
    }),
};

/** Values a search source may use for an unattributed region (Search Console's is undocumented; "zzz" is the ISO
 * 3166-1 user-assigned code for an unknown country). */
const UNKNOWN_COUNTRY = new Set(["unknown", "zzz", "ZZZ"]);

export const GSC_PAGES: SourceKindDef = {
  id: "gsc.pages", operation: "gsc.searchanalytics.query", needsAccount: true, extraction: "code",
  params: (s) => ({ periodDays: s.choice("search.compare_period_days"), searchDemand: true }),
  toFindings: (all, src) => {
    // Searches Legiit does not win are read by the editorial source (searchGaps), which knows the services and the blog.
    const items = all.filter((it) => it.kind !== "search_demand");
    // The property's own dominant country (most impressions in this reading) is its home market; demand from any
    // other country is an international signal. No country is assumed to be home.
    const byCountry = new Map<string, number>();
    for (const it of items) {
      const c = it.meta?.country as string | undefined;
      if (c && !UNKNOWN_COUNTRY.has(c)) byCountry.set(c, (byCountry.get(c) ?? 0) + Number(it.metrics?.impressions ?? 0));
    }
    const home = [...byCountry.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    return items.flatMap((it) => {
      const m = it.metrics ?? {};
      const clicks = Number(m.clicks ?? 0);
      const prev = Number(m.prevClicks ?? 0);
      const impr = Number(m.impressions ?? 0);
      const expectedCtr = Number(it.meta?.expectedCtr ?? NaN); // the property's own CTR at this position
      const out: FindingDraft[] = [];
      const country = (it.meta?.country as string | undefined) ?? null;
      if (significantDrop(clicks, prev)) out.push(f({ kind: "page_losing_clicks", summary: `${it.url} lost search clicks (${prev} → ${clicks})`, quote: `clicks ${prev} → ${clicks}; impressions ${impr}`, url: it.url, observedAt: it.observedAt, products: [], evidenceStrength: 0.85, freshHours: 24 * 14, baseline: { prevClicks: prev }, meta: { query: it.meta?.query ?? null, country, page: it.url }, dedupeKey: `${src.id}:drop:${it.externalId}` }));
      if (Number.isFinite(expectedCtr) && significantlyBelow(clicks, impr, expectedCtr)) out.push(f({ kind: "low_ctr", summary: `${it.url} gets fewer clicks than the site's own rate at its position`, quote: `CTR ${(clicks / Math.max(1, impr) * 100).toFixed(1)}% vs ${(expectedCtr * 100).toFixed(1)}% expected; ${impr} impressions`, url: it.url, observedAt: it.observedAt, products: [], evidenceStrength: 0.8, freshHours: 24 * 14, baseline: { expectedCtr }, meta: { query: it.meta?.query ?? null, country, page: it.url }, dedupeKey: `${src.id}:ctr:${it.externalId}` }));
      if (country && !UNKNOWN_COUNTRY.has(country) && home && country !== home && impr > 0 && clicks > 0) out.push(f({ kind: "country_signal", summary: `Search demand from ${country} for ${it.meta?.query ?? it.url}`, quote: `${impr} impressions, ${clicks} clicks from ${country}`, url: it.url, observedAt: it.observedAt, products: [], evidenceStrength: 0.6, freshHours: 24 * 30, meta: { country, home, query: it.meta?.query ?? null }, dedupeKey: `${src.id}:country:${country}:${it.meta?.query ?? it.url}` }));
      return out;
    });
  },
};

/** Bing Webmaster query and page statistics: the same findings as Search Console where Bing reports the inputs
 * (Bing reports no previous-period clicks or country, so only the click-through finding can arise). */
export const BING_QUERIES: SourceKindDef = { ...GSC_PAGES, id: "bing.queries", operation: "bing.querystats.read", params: undefined };

/**
 * Legiit's sitemap index has one child per section (read 2026-12-19: profile, services, jobs, categories,
 * sub_categories, blogs). Items are classed by the section they were listed in, not by URL shape (a category such as
 * /categories/seo has the same shape as a service URL /<seller>/<service>).
 * - services: a new service (supply), sub_categories: a new subcategory, categories: a new category page.
 * - jobs: buyers' job posts are where freelancers look for work; promoting them would recruit sellers (OD-09), so
 *   they open nothing. profile: a seller's profile page is not evidence of buyer demand; their services are read
 *   individually. blogs: read by the blog inventory source.
 * Staff can keep further path prefixes out through the source's config (excludePathPrefixes).
 */
const SITEMAP_KIND: Record<string, "new_service" | "new_subcategory" | "new_page" | null> = { services: "new_service", sub_categories: "new_subcategory", categories: "new_page", jobs: null, profile: null, blogs: null };

export const LEGIIT_SITEMAP: SourceKindDef = {
  id: "legiit.sitemap", operation: "legiit.sitemap.read", needsAccount: false, extraction: "code",
  params: (s) => ({ excludePathPrefixes: Array.isArray(s.config.excludePathPrefixes) ? s.config.excludePathPrefixes : [] }),
  // The category directory follows the categories and sub_categories sitemaps (listing items; src/legiit/categories.ts).
  apply: async (c, _fresh, _src, now, reading) => void (await applyCategoryListing(c, reading, now)),
  toFindings: (items, src) =>
    items.flatMap((it) => {
      const section = String(it.meta?.section ?? "");
      const kind = section in SITEMAP_KIND ? SITEMAP_KIND[section] : "new_page";
      if (!kind || it.meta?.change !== "new") return [];
      return [f({ kind, summary: `New on legiit.com: ${it.text || it.url}`, quote: it.url, url: it.url, observedAt: it.observedAt, products: ["marketplace"], evidenceStrength: 0.7, freshHours: 24 * 14, meta: { section, inventory: it.meta?.inventory ?? null, thin: it.meta?.thin ?? null, service: kind === "new_service" ? it.url : null }, dedupeKey: `${src.id}:${it.externalId}` })];
    }),
};

export const LEGIIT_RENDER: SourceKindDef = {
  id: "legiit.render", operation: "legiit.pages.render", needsAccount: false, extraction: "code",
  // The pages are Legiit's own service categories, kept current by the source sync and read a few at a time, in turn.
  params: (s) => ({ urls: s.config.urls }),
  heldWithoutUrls: "no page to render yet: waits for the category pages the sitemap source verifies",
  toFindings: (items, src) =>
    items.flatMap((it) => ((it.meta?.issues as string[] | undefined) ?? []).map((issue) => f({ kind: `site_issue:${issue}`, summary: `${issue.replace(/_/g, " ")} on ${it.url}`, quote: String(it.meta?.evidence ?? issue), url: it.url, observedAt: it.observedAt, products: [], evidenceStrength: 0.9, freshHours: null, meta: { issue }, dedupeKey: `${src.id}:${issue}:${it.url}` }))),
};

export const BLOG_INVENTORY: SourceKindDef = {
  id: "blog.inventory", operation: "blog.feed.read", needsAccount: false, extraction: "code",
  toFindings: (items, src, now) =>
    items.flatMap((it) => {
      const out: FindingDraft[] = [];
      // A malformed feed is a site issue for Legiit's developers (family 04 tickets it), not an editorial finding.
      if (it.kind === "feed_issue") {
        const issues = (it.meta?.issues as string[] | undefined) ?? [];
        return [f({ kind: "site_issue:malformed_feed", summary: `malformed feed at ${it.url}`, quote: issues.join("; ").slice(0, 300), url: it.url, observedAt: it.observedAt, products: [], evidenceStrength: 0.9, freshHours: null, meta: { issue: "malformed_feed", issues }, dedupeKey: `${src.id}:feed:${it.externalId}` })];
      }
      if (it.meta?.internalLinks === 0) out.push(f({ kind: "no_internal_links", summary: `"${it.text.slice(0, 100)}" has no internal links`, quote: it.text.slice(0, 200), url: it.url, observedAt: it.observedAt, products: [], evidenceStrength: 0.7, freshHours: null, meta: { title: it.text, body: it.meta?.body ?? null, postId: it.meta?.postId ?? null, stateHash: it.meta?.stateHash ?? null }, dedupeKey: `${src.id}:links:${it.externalId}` }));
      // A year that says when something happened stays true; only one that says the article is current ages.
      const year = staleYear(it.text, now);
      if (year !== null) out.push(f({ kind: "dated_title", summary: `"${it.text.slice(0, 100)}" still presents ${year} as current: bring the content up to date first, then the year`, quote: it.text.slice(0, 200), url: it.url, observedAt: it.observedAt, products: [], evidenceStrength: 0.75, freshHours: null, meta: { title: it.text, year, body: it.meta?.body ?? null, postId: it.meta?.postId ?? null, stateHash: it.meta?.stateHash ?? null }, dedupeKey: `${src.id}:dated:${it.externalId}:${now.getUTCFullYear()}` }));
      return out;
    }),
};

/**
 * The published email address a page gives, on itself or on its site's own contact page, and whether the verified rules
 * let a first message go to it. Both pages' words count: a refusal of unsolicited mail on either one is a refusal.
 */
function publishedContact(it: DiscoveryItem) {
  const contact = it.meta?.contactType === "email" && typeof it.meta?.contact === "string" ? String(it.meta.contact).replace(/^mailto:/i, "") : null;
  // The page's own content, the rest of the page (a footer's address or refusal counts here) and its contact page.
  const other = `${typeof it.meta?.pageRest === "string" ? `\n${it.meta.pageRest}` : ""}${typeof it.meta?.contactPageText === "string" ? `\n${it.meta.contactPageText}` : ""}`;
  const eligibility = contact ? evaluateContact({ address: contact, pageUrl: String(it.meta?.finalUrl ?? it.url), pageText: `${it.text}${other}`, relevantToRecipientsWork: true, declaredCountry: (it.meta?.siteCountry as { country: string; basis: string } | undefined) ?? null }) : null;
  return { contact, eligibility };
}

/**
 * Show pages, read as public pages: those a staff list gives for Chris (config urls, optional) and those discovery
 * found inviting guests (found-pages.ts). A show that asks for guests is a guest-pitch opening: the pitch proposes
 * Chris and waits for his approval of the exact pitch and recipients (rule C). Any other show page gives the ordinary
 * prospect readings (a pitch for a mention, under the outreach rules). A found page is taken up only where its own
 * words make it relevant.
 */
/** What a page reader made of a page, marked with the evidence rule it was read under (evidence.ts). */
const underCurrentRule = (fs: FindingDraft[]): FindingDraft[] => fs.map((x) => ({ ...x, meta: { ...x.meta, evidenceRule: EVIDENCE_RULE } }));

export const PODCAST_SHOWS: SourceKindDef = {
  id: "podcast.shows", operation: "web.page.fetch", needsAccount: false, extraction: "code", params: (s) => ({ urls: s.config.urls }), readsFoundPages: true,
  toFindings: (items, src, now) =>
    underCurrentRule(items.flatMap((it) => {
      if (!it.meta?.acceptsGuests) return WEB_PROSPECTS.toFindings!([it], src, now);
      if (unqualified(it)) return [];
      const { contact, eligibility } = publishedContact(it);
      return [f({ kind: "podcast_guest_invitation", summary: `${it.meta?.title ?? it.url} is booking guests`, quote: `${String(it.meta?.guestInvitationExcerpt ?? "")} ${it.text.slice(0, 240)}`.trim().slice(0, 400), url: it.url, observedAt: it.observedAt, products: [], evidenceStrength: 0.7, freshHours: null, meta: { contact, contactBasis: eligibility?.status ?? null, eligibility, title: it.meta?.title ?? null, country: eligibility?.country ?? null, ...foundMeta(it) }, dedupeKey: `${src.id}:guest:${it.url}` })];
    })),
};

/**
 * Event pages, read as public pages: those a staff list gives (config urls, optional) and those discovery found
 * inviting speakers (found-pages.ts). A page with a public call for speakers is a speaking opening for Chris (family
 * 20): the pitch proposes him, and he approves the exact pitch and its named recipients together before anything is
 * sent (rule C). Audience fit is read from the page's own words (the buyer audiences it names, quoted); a page that
 * names none is a weak fit, and a found page that names nothing relevant is not taken up. Nothing here accepts or
 * schedules anything.
 */
export const EVENT_SPEAKING: SourceKindDef = {
  id: "events.speaking", operation: "web.page.fetch", needsAccount: false, extraction: "code", params: (s) => ({ urls: s.config.urls }), readsFoundPages: true,
  toFindings: (items, src) =>
    underCurrentRule(items.flatMap((it) => {
      if (!it.meta?.acceptsSpeakers || unqualified(it)) return [];
      const { contact, eligibility } = publishedContact(it);
      const overlap = audienceOverlap(it.text);
      const excerpt = String(it.meta?.speakerInvitationExcerpt ?? "").slice(0, 240);
      return [
        f({
          kind: "speaking_invitation",
          summary: `${it.meta?.title ?? it.url} invites speakers${overlap.terms.length ? ` and serves ${overlap.terms.join(", ")}` : ""}`,
          quote: `${excerpt} ${overlap.quote}`.trim().slice(0, 400),
          url: it.url,
          observedAt: it.observedAt,
          products: [],
          evidenceStrength: 0.7,
          freshHours: null,
          meta: {
            contact,
            contactBasis: eligibility?.status ?? null,
            eligibility,
            title: it.meta?.title ?? null,
            country: eligibility?.country ?? null,
            overlapTerms: overlap.terms,
            overlapQuote: overlap.quote,
            invitationExcerpt: excerpt,
            components: { audienceRelevance: overlap.terms.length ? Math.min(0.9, 0.6 + 0.1 * overlap.terms.length) : 0.2 },
            ...foundMeta(it),
          },
          dedupeKey: `${src.id}:speak:${it.url}`,
        }),
      ];
    })),
};

/**
 * The buyer audiences a partner page says it serves, from its own words: agencies, small businesses, marketers,
 * e-commerce stores, startups and the services Legiit's buyers hire for. Each term is quoted from the page.
 */
const AUDIENCE_TERMS: Array<[string, RegExp]> = [
  ["agencies", /\b(?:marketing |digital |seo |creative )?agenc(?:y|ies)\b/i],
  ["small businesses", /\bsmall (?:and medium[- ]sized )?business(?:es)?\b|\bsmbs?\b/i],
  ["marketers", /\bmarketers?\b|\bmarketing teams?\b/i],
  ["e-commerce stores", /\be-?commerce\b|\bonline stores?\b|\bshopify\b/i],
  ["startups", /\bstart-?ups?\b|\bfounders?\b/i],
  ["SEO", /\bseo\b|\bsearch engine optimi[sz]ation\b/i],
];
export function audienceOverlap(text: string): { terms: string[]; quote: string } {
  return termsIn(text, AUDIENCE_TERMS);
}

/** Each named term the text contains (once, case aside), and the sentence around the first, quoted. */
function termsIn(text: string, named: ReadonlyArray<[string, RegExp]>): { terms: string[]; quote: string } {
  const terms: string[] = [];
  let quote = "";
  for (const [name, re] of named) {
    if (terms.some((t) => t.toLowerCase() === name.toLowerCase())) continue;
    const m = re.exec(text);
    if (!m) continue;
    terms.push(name);
    if (!quote) {
      const start = Math.max(text.lastIndexOf(".", m.index) + 1, 0);
      const end = text.indexOf(".", m.index);
      quote = text.slice(start, end < 0 ? text.length : end + 1).trim().slice(0, 240);
    }
  }
  return { terms, quote };
}

/**
 * Why a page nobody listed is relevant, from its own words: it names Legiit, one of Legiit's verified categories
 * (`topics`, the names of the verified category facts) or a buyer audience Legiit serves (AUDIENCE_TERMS). Each term is
 * found in the page and the sentence around the first is quoted. A found page with no such term is not taken up: being
 * cited by an answer engine or linked from somewhere does not make a page relevant.
 */
export function foundPageRelevance(text: string, topics: readonly string[]): { terms: string[]; quote: string } {
  const escape = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const named: Array<[string, RegExp]> = [
    ["Legiit", /\blegiit\b/i],
    ...topics.map((t) => t.trim()).filter(Boolean).map((t): [string, RegExp] => [t, new RegExp(`(?<![\\p{L}\\p{N}])${escape(t)}(?![\\p{L}\\p{N}])`, "iu")]),
    ...AUDIENCE_TERMS,
  ];
  return termsIn(text, named);
}

/** Where a page discovery found came from and why it is relevant (found-pages.ts), carried onto its findings. */
const foundMeta = (it: DiscoveryItem): Record<string, unknown> => (it.meta?.found ? { found: it.meta.found, relevance: it.meta.relevance ?? { terms: [], quote: "" } } : {});
/** A found page whose own words name nothing relevant gives no finding; a page a staff list gives always is read as listed. */
const unqualified = (it: DiscoveryItem): boolean => !!it.meta?.found && !((it.meta?.relevance as { terms?: unknown[] } | undefined)?.terms?.length);

const WEB_PROSPECTS_ID = "web.prospects";

/**
 * Prospect pages, read as public pages: those a staff list gives (config urls, optional) and those discovery found
 * (found-pages.ts: the pages answer engines cite or consult for the panel's buyer questions). A found page is taken
 * up only where its own words make it relevant, or where it links to an old Legiit address. A prospect page that
 * invites podcast guests or speakers goes on to the show and event readers.
 */
export const WEB_PROSPECTS: SourceKindDef = {
  id: WEB_PROSPECTS_ID, operation: "web.page.fetch", needsAccount: false, extraction: "code", params: (s) => ({ urls: s.config.urls }), readsFoundPages: true,
  pages: (it) => [
    ...(it.meta?.acceptsGuests ? [{ url: it.url, for: PODCAST_SHOWS.id, via: "page_invites_guests", context: String(it.meta?.guestInvitationExcerpt ?? "").slice(0, 300) }] : []),
    ...(it.meta?.acceptsSpeakers ? [{ url: it.url, for: EVENT_SPEAKING.id, via: "page_invites_speakers", context: String(it.meta?.speakerInvitationExcerpt ?? "").slice(0, 300) }] : []),
  ],
  toFindings: (items, src) =>
    underCurrentRule(items.flatMap((it) => {
      const text = it.text.toLowerCase();
      const links = (it.meta?.links as string[] | undefined) ?? [];
      const legiitLink = links.some((l) => /(^|\/\/)(www\.)?legiit\.com/i.test(l));
      const oldHost = links.find((l) => /(^|\/\/)[a-z0-9-]+\.legiit\.(net|io)|legiit\.com\/(old|blog-old)\//i.test(l));
      if (!oldHost && unqualified(it)) return [];
      // Contact eligibility from the verified rules for the recipient's location (core/policy/contact-eligibility):
      // only a published email address; every prospect finding is about the recipient's own page.
      const { contact, eligibility } = publishedContact(it);
      const base = { url: it.url, observedAt: it.observedAt, products: [] as string[], meta: { contact, contactBasis: eligibility?.status ?? null, eligibility, title: it.meta?.title ?? null, country: eligibility?.country ?? null, ...foundMeta(it) } };
      if (oldHost) return [f({ ...base, kind: "dead_link_old_host", summary: `${it.meta?.title ?? it.url} links to an old Legiit address`, quote: oldHost, evidenceStrength: 0.85, freshHours: null, dedupeKey: `${src.id}:dead:${it.url}` })];
      // A partner programme (the page's purpose, ahead of any mention of Legiit on it): a candidate only where the page
      // itself shows the audience it serves overlaps Legiit's buyers (quoted), never on the programme alone.
      if (it.meta?.acceptsPartners) {
        const overlap = audienceOverlap(it.text);
        if (overlap.terms.length) return [f({ ...base, kind: "partner_candidate", summary: `${it.meta?.title ?? it.url} invites partners and serves ${overlap.terms.join(", ")}`, quote: `${String(it.meta?.partnerExcerpt ?? "").slice(0, 200)} ${overlap.quote}`.trim().slice(0, 400), evidenceStrength: Math.min(0.85, 0.55 + 0.1 * overlap.terms.length), freshHours: null, meta: { ...base.meta, overlapTerms: overlap.terms, partnerExcerpt: it.meta?.partnerExcerpt ?? null }, dedupeKey: `${src.id}:partner:${it.url}` })];
      }
      if (/\blegiit\b/.test(text) && !legiitLink) return [f({ ...base, kind: "unlinked_mention", summary: `${it.meta?.title ?? it.url} mentions Legiit without a link`, quote: (/[^.]*\blegiit\b[^.]*\./i.exec(it.text)?.[0] ?? "Legiit").slice(0, 300), evidenceStrength: 0.8, freshHours: null, dedupeKey: `${src.id}:mention:${it.url}` })];
      if (it.meta?.isResourceList && !legiitLink) return [f({ ...base, kind: "resource_page_omits_legiit", summary: `${it.meta?.title ?? it.url} lists resources in Legiit's categories without Legiit`, quote: String(it.meta?.listExcerpt ?? it.text.slice(0, 300)), evidenceStrength: 0.7, freshHours: null, dedupeKey: `${src.id}:resource:${it.url}` })];
      if (it.meta?.acceptsContributions) return [f({ ...base, kind: "contribution_invitation", summary: `${it.meta?.title ?? it.url} invites contributions`, quote: String(it.meta?.invitationExcerpt ?? "").slice(0, 300), evidenceStrength: 0.65, freshHours: null, dedupeKey: `${src.id}:contrib:${it.url}` })];
      return [];
    })),
};

// ------------------------------------------------------------------------------------------------
// Computed from Overvoid's own tables (read-only)
type C = pg.PoolClient;

/**
 * Verified original work whose primary metric is a robust outlier against the same account's own recent results
 * (median + 3 scaled MAD). Lookback 30 days, results at least 2 days old: labelled windows (docs/DECISIONS.md).
 */
export async function provenOrganic(c: C, now: Date): Promise<any[]> {
  const rows = (await c.query(
    `select a.id, a.account_id, a.channel, a.public_url, a.payload->>'text' as text, w.family, w.products, w.angle, w.destination_url, w.meta as wo_meta, w.audience,
            (select value from ov.action_metrics m where m.action_id = a.id and m.metric = (w.measurement->'metrics'->>0) and m.value is not null order by observed_at desc limit 1) as v
       from ov.actions a join ov.work_orders w on w.id = a.work_order_id
      where a.state = 'verified' and a.kind = 'original' and a.verified_at between $1 and $2`,
    [new Date(now.getTime() - 30 * DAY), new Date(now.getTime() - 2 * DAY)],
  )).rows.filter((r) => r.v !== null);
  const out: any[] = [];
  for (const r of rows) {
    const own = rows.filter((x) => x.account_id === r.account_id && x.id !== r.id).map((x) => Number(x.v));
    const o = robustOutlier(Number(r.v), own);
    if (o.outlier) out.push({ ...r, v: Number(r.v), med: median(own), n: own.length + 1, ratio: o.ratio });
  }
  return out;
}

export const RESULTS_REVIEW: SourceKindDef = {
  id: "results.review", operation: null, needsAccount: false, extraction: "code",
  compute: async (c: C, src, now) =>
    (await provenOrganic(c, now)).map((r) => f({ kind: "result_above_baseline", summary: `Worked on ${r.channel}: ${String(r.angle).slice(0, 140)}`, quote: String(r.text ?? "").slice(0, 300), url: r.public_url ?? "", observedAt: now, products: r.products ?? [], evidenceStrength: 0.85, freshHours: 24 * 7, baseline: { accountMedian: r.med, n: r.n, ratio: r.ratio }, meta: { actionId: r.id, accountId: r.account_id, channel: r.channel, family: r.family, value: r.v, destination: r.destination_url, buyerIntent: "buyer" }, dedupeKey: `${src.id}:${r.id}` })),
};

export const OPS_HEALTH: SourceKindDef = {
  id: "ops.health", operation: null, needsAccount: false, extraction: "code",
  compute: async (c: C, src, now) => {
    const out: FindingDraft[] = [];
    for (const d of (await c.query(`select url, failure, last_rendered_at from ov.destinations where status = 'failing'`)).rows) {
      out.push(f({ kind: "destination_failing", summary: `Destination failing: ${d.url}`, quote: String(d.failure ?? "failing render"), url: d.url, observedAt: now, products: [], evidenceStrength: 0.95, freshHours: null, meta: { failure: d.failure }, dedupeKey: `${src.id}:dest:${d.url}:${new Date(d.last_rendered_at ?? now).toISOString().slice(0, 10)}` }));
    }
    const visitSource = (await c.query(`select 1 from ov.capability_status where status in ('implemented_unverified', 'tested_in_sandbox', 'verified_live') and (operation like 'ga4.%' or operation like 'clicky.%' or operation like 'tag.%') limit 1`)).rows.length > 0;
    if (visitSource) {
      // Tracking loss is judged against the source's own event rate: the silence since the last event is flagged
      // when that many hours at the source's average hourly rate (events over the span they arrived in, up to four
      // weeks) would make zero events significantly unlikely (the same Poisson test as every other drop). A source
      // with no history raises nothing.
      const r = (await c.query(`select max(received_at) as last, min(received_at) as first, count(*)::int n from ov.events_raw where received_at > $1`, [new Date(now.getTime() - 28 * DAY)])).rows[0];
      const last = r?.last ? new Date(r.last) : null;
      const spanHours = last && r?.first ? (last.getTime() - new Date(r.first).getTime()) / HOUR : 0;
      const hourly = spanHours > 0 ? Number(r.n) / spanHours : 0;
      // Analytics read in batches brings its visits only when it is read: silence counts up to the start of the last
      // good reading (which stamps its visits then), not up to now, or every gap between two readings looks like a loss (D-110). A tag reports as it happens.
      const live = (await c.query(`select 1 from ov.capability_status where status in ('tested_in_sandbox', 'verified_live') and operation like 'tag.%' limit 1`)).rows.length > 0;
      const read = (await c.query(`select max(due_at) as at from ov.jobs where class = 'visits_collect' and state = 'succeeded'`)).rows[0]?.at;
      const until = !live && read ? new Date(read) : now;
      const silentHours = last ? Math.max(0, until.getTime() - last.getTime()) / HOUR : 0;
      if (last && hourly > 0 && significantDrop(0, hourly * silentHours)) out.push(f({ kind: "tracking_loss", summary: `No visit events for ${Math.round(silentHours)} hours while a visit source is connected`, quote: `last event ${last.toISOString()}; about ${hourly.toFixed(2)} events an hour before`, url: "", observedAt: now, products: [], evidenceStrength: 0.9, freshHours: null, meta: { silentHours, hourlyRate: hourly }, dedupeKey: `${src.id}:tracking:${last.toISOString()}` }));
    }
    return out;
  },
};

// ------------------------------------------------------------------------------------------------
// Overvoid's own site (families 07 and 08): computed from the site's own tables and the directory.

const SITE_FAMILY = "08-landing-measurement";

/** A URL without its query and fragment (tracking parameters differ per campaign; the destination does not). */
export function destinationBase(u: string): string | null {
  try {
    const x = new URL(u);
    return `${x.origin}${x.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

async function envOf(c: C): Promise<"production" | "other"> {
  const r = (await c.query(`select name from ov.env_identity where id = 1`)).rows[0];
  return r?.name === "production" ? "production" : "other";
}

async function livePages(c: C): Promise<any[]> {
  return (await c.query(
    `select p.id, p.slug, p.kind, p.account_id, p.state_hash, p.variant_share, p.updated_at,
            lv.document as control, lv.content_hash as control_hash, lv.created_at as control_at,
            vv.document as variant, vv.content_hash as variant_hash,
            (select max(seq) from ov.site_page_versions s where s.page_id = p.id) as max_seq
       from ov.site_pages p
       join ov.site_page_versions lv on lv.id = p.live_version_id
       left join ov.site_page_versions vv on vv.id = p.variant_version_id
      order by p.slug`,
  )).rows;
}

/**
 * Verified catalogue prices changed under a live cost calculator (family 07). The calculator's spec is rebuilt from
 * the verified `price:seo:<service>` facts exactly as the page was built; a different spec is a finding, keyed to the
 * page's live state and the new spec, so the update is prepared once and held for review B like any live change.
 */
export const TOOL_PRICES: SourceKindDef = {
  id: "tools.prices", operation: null, needsAccount: false, extraction: "code",
  compute: async (c: C, src, now) => {
    const facts = (await c.query(`select key, value, sources from ov.facts where status = 'verified' and key like 'price:seo:%' order by key`)).rows as PriceFact[];
    const out: FindingDraft[] = [];
    for (const p of await livePages(c)) {
      const tool = p.control?.tool;
      if (p.kind !== "tool" || tool?.id !== CALCULATOR_ID) continue;
      const spec = specFromFacts(facts, Number(tool.customRows) || 1);
      const cur = contentHash(tool);
      const next = contentHash(spec);
      if (cur === next) continue;
      const was = new Map<string, any>((tool.services ?? []).map((x: any) => [x.id, x]));
      const fresh = new Map(spec.services.map((x) => [x.id, x]));
      const changes = [...new Set([...was.keys(), ...fresh.keys()])].sort().map((id) => {
        const a = was.get(id);
        const b = fresh.get(id);
        return !a ? `${b!.label}: added` : !b ? `${a.label}: removed (buyers enter their own quote)` : a.unitMinor !== b.unitMinor || a.unit !== b.unit ? `${b.label}: ${a.unitMinor} → ${b.unitMinor} minor units per ${b.unit}` : `${b.label}: source ${b.source.readAt}`;
      });
      out.push(f({ kind: "tool_prices_changed", summary: `Verified prices changed under the calculator on /${p.slug}`, quote: changes.join("; ").slice(0, 300) || "currency or source changed", url: `/${p.slug}`, observedAt: now, products: ["marketplace"], evidenceStrength: 0.9, freshHours: null, meta: { slug: p.slug, accountId: p.account_id, stateHash: p.state_hash, toolHash: cur, specHash: next, changes, buyerIntent: "buyer" }, dedupeKey: `${src.id}:${p.slug}:${p.state_hash}:${next}` }));
    }
    return out;
  },
};

/**
 * Live pages and redirects on Overvoid's own site (family 08), judged by code from the directory and the site's own
 * per-version counters (human views and calls to action followed; requests the ingest filter marks are excluded):
 * - a page call to action or redirect whose directory destination stopped being healthy (failing, stale, or no
 *   longer a buyer or neutral destination): the change moves it to a healthy destination of the same product and
 *   destination group, prepared and held under review B;
 * - a page with no variant whose own traffic, at the recorded experiment share, gives each arm the recorded minimum
 *   sample within one recorded measurement window: a variant test is opened (held under review B). With any of the
 *   three choices unrecorded, no variant is opened;
 * - a live variant whose call-to-action rate is significantly below its control's, once both arms reach the
 *   recorded minimum sample and a measurement window has passed: the variant is withdrawn (held under review B).
 */
export const SITE_PAGES: SourceKindDef = {
  id: "site.pages", operation: null, needsAccount: false, extraction: "code",
  compute: async (c: C, src, now) => {
    const out: FindingDraft[] = [];
    const dirs = (await c.query(`select url, product, destination_group, status, destination_class from ov.destinations`)).rows;
    const byBase = new Map<string, any>();
    for (const d of dirs) {
      const b = destinationBase(d.url);
      if (b) byBase.set(b, d);
    }
    const unhealthy = (href: unknown): any | null => {
      const d = typeof href === "string" ? byBase.get(destinationBase(href) ?? "") : null;
      return d && (d.status === "failing" || d.status === "stale" || !["buyer", "neutral"].includes(d.destination_class)) ? d : null;
    };
    const pages = await livePages(c);
    for (const p of pages) {
      const bad = unhealthy(p.control?.cta?.href) ?? unhealthy(p.variant?.cta?.href);
      if (!bad) continue;
      out.push(f({ kind: "site_destination_unhealthy", summary: `/${p.slug} sends buyers to ${bad.url}, which is ${bad.status === "healthy" ? `now classed ${bad.destination_class}` : bad.status}`, quote: `${bad.url}: ${bad.status}, ${bad.destination_class}`, url: `/${p.slug}`, observedAt: now, products: bad.product ? [bad.product] : [], evidenceStrength: 0.95, freshHours: null, meta: { target: "page", slug: p.slug, accountId: p.account_id, stateHash: p.state_hash, oldUrl: bad.url, product: bad.product, group: bad.destination_group, ctaType: p.control?.cta?.type ?? null, buyerIntent: "buyer" }, dedupeKey: `${src.id}:dest:${p.slug}:${p.state_hash}:${bad.url}` }));
    }
    const redirects = (await c.query(`select r.path, r.account_id, r.state_hash, v.target, v.status from ov.site_redirects r join ov.site_redirect_versions v on v.id = r.current_version_id where v.target is not null order by r.path`)).rows;
    for (const r of redirects) {
      const bad = unhealthy(r.target);
      if (!bad) continue;
      out.push(f({ kind: "site_redirect_unhealthy", summary: `${r.path} redirects to ${bad.url}, which is ${bad.status === "healthy" ? `now classed ${bad.destination_class}` : bad.status}`, quote: `${bad.url}: ${bad.status}, ${bad.destination_class}`, url: r.path, observedAt: now, products: bad.product ? [bad.product] : [], evidenceStrength: 0.95, freshHours: null, meta: { target: "redirect", path: r.path, accountId: r.account_id, stateHash: r.state_hash, status: Number(r.status), oldUrl: bad.url, product: bad.product, group: bad.destination_group, buyerIntent: "buyer" }, dedupeKey: `${src.id}:redirect:${r.path}:${r.state_hash}:${bad.url}` }));
    }

    const choices = await loadChoices(c);
    const env = await envOf(c);
    for (const p of pages) {
      if (!p.control?.cta) continue; // no call to action: nothing a variant could be judged on
      const windowHours = numOrNull(choices, "measurement.evaluate_after_hours", ["channel:overvoid_site", `account:${p.account_id}`], now, env);
      const minSample = numOrNull(choices, "learning.min_sample", [`account:${p.account_id}`, `family:${SITE_FAMILY}`], now, env);
      if (windowHours === null || minSample === null || !(windowHours > 0) || !(minSample > 0)) continue;
      if (!p.variant) {
        const share = numOrNull(choices, "experiment.share", [`family:${SITE_FAMILY}`, "channel:overvoid_site"], now, env);
        if (share === null || !(share > 0 && share < 1)) continue;
        // The control's own traffic over one full measurement window (the control must have been live that long).
        if (now.getTime() - new Date(p.control_at).getTime() < windowHours * HOUR) continue;
        const from = new Date(now.getTime() - windowHours * HOUR);
        const fromDay = new Date(`${from.toISOString().slice(0, 10)}T00:00:00Z`);
        const views = (await pageStats(c, p.id, fromDay)).find((x) => x.versionHash === p.control_hash)?.views ?? 0;
        const perHour = views / ((now.getTime() - fromDay.getTime()) / HOUR);
        const perArm = perHour * windowHours * Math.min(share, 1 - share);
        if (perArm < minSample) continue;
        out.push(f({ kind: "site_variant_ready", summary: `/${p.slug} has the traffic for a variant test: about ${Math.floor(perArm)} views per arm in ${windowHours} hours at a ${share} share`, quote: `${views} human views since ${fromDay.toISOString().slice(0, 10)}; minimum sample ${minSample} per arm`, url: `/${p.slug}`, observedAt: now, products: [], evidenceStrength: 0.8, freshHours: null, baseline: { views, perHour, perArm, minSample, windowHours, share }, meta: { slug: p.slug, accountId: p.account_id, stateHash: p.state_hash, share, title: p.control?.title ?? null, buyerIntent: "buyer" }, dedupeKey: `${src.id}:variant:${p.slug}:${p.state_hash}:${p.max_seq}` }));
        continue;
      }
      // A live variant against its control since the page took its current state, after one measurement window.
      const since = new Date(p.updated_at);
      if (now.getTime() - since.getTime() < windowHours * HOUR) continue;
      const stats = await pageStats(c, p.id, since);
      const ctl = stats.find((x) => x.versionHash === p.control_hash);
      const vnt = stats.find((x) => x.versionHash === p.variant_hash);
      if (!ctl || !vnt || ctl.views < minSample || vnt.views < minSample) continue;
      if (!significantlyLowerRate(vnt.ctaClicks, vnt.views, ctl.ctaClicks, ctl.views)) continue;
      out.push(f({ kind: "site_variant_underperforming", summary: `The variant on /${p.slug} converts below its control: ${vnt.ctaClicks}/${vnt.views} against ${ctl.ctaClicks}/${ctl.views}`, quote: `variant ${vnt.ctaClicks} of ${vnt.views} views followed the call to action; control ${ctl.ctaClicks} of ${ctl.views}`, url: `/${p.slug}`, observedAt: now, products: [], evidenceStrength: 0.9, freshHours: null, baseline: { control: { views: ctl.views, clicks: ctl.ctaClicks }, variant: { views: vnt.views, clicks: vnt.ctaClicks }, minSample, since: since.toISOString() }, meta: { slug: p.slug, accountId: p.account_id, stateHash: p.state_hash, buyerIntent: "buyer" }, dedupeKey: `${src.id}:revert:${p.slug}:${p.state_hash}` }));
    }
    return out;
  },
};
