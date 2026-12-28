/**
 * Source kinds shared by lead modules. Provider-backed kinds name the read operation they use; raw external text
 * goes to the tool-less extractor ("model"), structured readings become findings in code ("code"). Computed kinds
 * read Overvoid's own tables. Every rule that decides "far above", "losing" or "recurring" is relative to the
 * source's own baseline (its median and spread, or a significance test on its own counts), never a preset number.
 */
import { staleYear } from "./blog-titles";
import { pagesNeedingRevision } from "./blog-pages";
import { evaluateContact, firstPartyEligibility } from "../core/policy/contact-eligibility";
import { findRecruitmentWording } from "../core/policy/seller-rule";
import type pg from "pg";
import { PRODUCTS, type Product } from "../core/types";
import type { DiscoveryItem } from "../providers/types";
import type { FindingDraft, FindingRow, SourceKindDef } from "./types";
import { productsFrom } from "./kit";
import { matchService, serviceWords, type ServicePage } from "./service-match";
import { eventSummary } from "./claims";
import { LANES, productOfNeed, type SearchLane } from "./search-plan";
import { LEGIIT_ON_X, notAsking, writerOf } from "../core/x-posts";
import { EVIDENCE_RULE, currentSql, demandRejection, offersOwnServices, readDemand, standsSql } from "./evidence";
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

const isSponsored = (it: DiscoveryItem) => it.meta?.sponsored === true || /#(ad|sponsored)\b|\bpaid partnership\b/i.test(it.text);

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
/**
 * A listening query as X takes it (D-110): posts a person started. Reposts repeat somebody else's words, and
 * replies to a request are other sellers offering themselves; both were most of what this search read in production.
 * Legiit's own people are left out too (D-118).
 */
export const xQuery = (q: unknown): string => {
  const own = String(q ?? "").trim();
  return own ? `(${own}) -is:retweet -is:reply ${[...LEGIIT_ON_X].map((h) => `-from:${h}`).join(" ")}` : "";
};
/** Why a post X returned is not a request, told before a model reads it (D-118). */
const notARequest: NonNullable<SourceKindDef["skip"]> = (it) => notAsking({ text: it.text, author: it.author ?? null, about: (it.meta?.about as string | null | undefined) ?? null, inReplyTo: (it.meta?.inReplyToUserId as string | null | undefined) ?? null });
export const X_SEARCH: SourceKindDef = { id: "x.search", operation: "x.search.recent", needsAccount: true, extraction: "model", params: (s) => ({ query: xQuery(s.config.query) }), skip: notARequest, refine: heardPost };
export const BLUESKY_SEARCH: SourceKindDef = { id: "bluesky.search", operation: "bluesky.search.posts", needsAccount: true, extraction: "model", params: (s) => ({ query: s.config.query }), refine: heardPost };
export const REDDIT_SEARCH: SourceKindDef = { id: "reddit.search", operation: "reddit.search.read", needsAccount: true, extraction: "model", params: (s) => ({ query: s.config.query, subreddits: s.config.subreddits }), refine: heardPost };
export const DISCOURSE_TOPICS: SourceKindDef = { id: "discourse.topics", operation: "discourse.latest.read", needsAccount: true, extraction: "model", params: (s) => ({ noPromotionCategories: s.config.noPromotionCategories ?? [] }), refine: heardPost };
/**
 * Press requests arrive as emails under a label the owner chooses (a press-request service he subscribes to).
 * The extractor reads them as text; code then decides what can be answered:
 * - the reply address is taken only when exactly one address on a press-platform domain the owner allowlisted
 *   (config.replyDomains) appears in the request (recipients come from allowlisted records, never from free text);
 * - the platform's rule on AI-assisted pitches is a recorded reading (config.platform.aiPitchesAllowed with its
 *   source and date). A platform that bans them, or whose rule is not recorded, is not answered;
 * - a deadline written in the request ("Deadline: ...") bounds the opportunity's window.
 */
export const PRESS_REQUESTS: SourceKindDef = {
  id: "press.requests", operation: "gmail.threads.read", needsAccount: true, extraction: "model", params: (s) => ({ label: s.config.label }),
  refine: (d, item, src) => {
    if (d.kind !== "request") return d;
    const domains = ((src.config.replyDomains ?? []) as string[]).map((x) => String(x).toLowerCase().replace(/^@/, "")).filter(Boolean);
    const allowed = (text: string) => [...new Set((text.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? []).map((a) => a.toLowerCase()))].filter((a) => domains.some((dm) => a.endsWith(`@${dm}`) || a.endsWith(`.${dm}`)));
    const inQuote = allowed(d.quote);
    const inItem = allowed(item.text);
    const contact = inQuote.length === 1 ? inQuote[0]! : inQuote.length === 0 && inItem.length === 1 ? inItem[0]! : null;
    const rule = src.config.platform?.aiPitchesAllowed;
    const aiPitches = rule === true ? "allowed" : rule === false ? "banned" : "unverified";
    const deadlineText = (/deadline[:\s]+([^\n]{4,60})/i.exec(d.quote) ?? (inItem.length === 1 ? /deadline[:\s]+([^\n]{4,60})/i.exec(item.text) : null))?.[1] ?? null;
    const parsed = deadlineText ? Date.parse(deadlineText.trim()) : NaN;
    const freshUntil = Number.isFinite(parsed) && parsed > d.observedAt.getTime() ? new Date(parsed) : d.freshUntil;
    return {
      ...d,
      kind: "press_request",
      freshUntil,
      // The answer goes back in the request's own thread, to the one allowlisted reply address.
      meta: { ...d.meta, contact, contactBasis: contact ? "requested" : null, aiPitches, platform: src.config.platform?.name ?? null, platformRule: src.config.platform ? { source: src.config.platform.source ?? null, readAt: src.config.platform.readAt ?? null } : null, deadlineText, threadId: item.meta?.threadId ?? null, subject: item.meta?.subject ?? null },
    };
  },
};

// ------------------------------------------------------------------------------------------------
// Structured readings (code)
/**
 * A listening query in YouTube's own search syntax: search.list documents "|" as its OR operator (and "-" for NOT);
 * quoted phrases are kept as written.
 */
export function youtubeQuery(q: unknown): string {
  return String(q ?? "").replace(/\s+OR\s+/g, "|").trim();
}

export const YOUTUBE_OUTLIERS: SourceKindDef = {
  id: "youtube.outliers", operation: "youtube.search.list", needsAccount: true, extraction: "code", params: (s) => ({ query: youtubeQuery(s.config.query) }),
  toFindings: (items, src) =>
    items.flatMap((it) => {
      if (isSponsored(it)) return []; // a sponsored spike is not organic demand
      const own = (it.meta?.channelRecentViews as number[] | undefined) ?? [];
      const views = Number(it.metrics?.views ?? NaN);
      if (!Number.isFinite(views)) return [];
      const o = robustOutlier(views, own);
      if (!o.outlier) return [];
      return [f({ kind: "outlier", summary: `${it.text.slice(0, 120)} (${o.ratio.toFixed(1)}× its channel's median)`, quote: it.text.slice(0, 300), url: it.url, observedAt: it.observedAt, products: [], evidenceStrength: Math.min(1, 0.6 + Math.min(0.3, Math.log10(o.ratio) / 3)), freshHours: 72, baseline: { channelMedian: median(own), n: own.length }, meta: { channel: it.meta?.channelId, channelTitle: it.meta?.channelTitle, subscribers: it.meta?.subscribers ?? null, buyerIntent: it.meta?.buyerIntent ?? "unknown", topic: it.meta?.topic ?? null }, dedupeKey: `${src.id}:${it.externalId}` })];
    }),
};

/**
 * Family 19: creators whose videos answer the buyer questions Legiit listens for. A creator is judged on four things
 * together, each from their own published words and numbers, never on size (OD-21):
 * - overlap: the buyer audiences their channel and video name, quoted (audienceOverlap); none quoted is a poor fit
 *   however large the channel is;
 * - fit: whether the video speaks to people buying or hiring. What it teaches is carried into the opportunity's
 *   angle, so a channel that teaches people to start freelancing or selling is retired at the intake seller gate;
 * - quality: how the video did against the creator's own recent uploads (not against other channels), with the
 *   number of uploads that baseline rests on;
 * - cost: what the creator says about paid work. The pitch proposes an unpaid mention and commits nothing; a creator
 *   who says they accept paid sponsorships only is not sent an unpaid request (any fee they quote later is held and
 *   opens its own proposal).
 * The address is the business address the creator published in their channel description; whether a first message
 * may go to it follows the verified rules for the location the page or the channel declares (contact-eligibility).
 */
const BUYER_PROBLEM = /\b(?:hir(?:e|ing)|outsourc\w*|(?:choos|pick|vet)(?:e|ing)?\s+(?:a|an|the right)\s+\w+|(?:buy|order)(?:ing)?\s+(?:\w+\s+){0,2}services?|what\s+(?:to|should\s+you)\s+(?:pay|expect)|before\s+you\s+(?:hire|buy|pay))\b/i;
const PAID_ONLY = /\b(?:paid|sponsored)\s+(?:collaborations?|partnerships?|sponsorships?|integrations?|work)\s+only\b|\bonly\s+(?:accept|do|take)\s+(?:paid|sponsored)\b|\bno\s+(?:unpaid|free)\s+(?:collab\w*|promotions?|mentions?|features?)\b/i;
const RATE = /(?:\$|usd\s?)(\d[\d,]*)(?:\.\d{2})?[^.\n]{0,60}\b(?:sponsor\w*|integration|mention|dedicated|per video)\b|\b(?:sponsor\w*|integration|mention|dedicated)\b[^.\n]{0,60}(?:\$|usd\s?)(\d[\d,]*)/i;
const EMAIL_IN_TEXT = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;

/** The four judgements for one creator, as stored on the finding (exported for tests). */
export function judgeCreator(it: DiscoveryItem): {
  overlap: { terms: string[]; quote: string };
  fit: "buyer_problem" | "unclear";
  quality: { ratio: number | null; n: number; median: number | null; evidenceStrength: number; basis: string };
  cost: { paidOnly: boolean; publishedRate: { amountMinor: number; currency: string; quote: string } | null; component: number };
  audienceRelevance: number;
  risk: number;
} {
  const desc = String(it.meta?.channelDescription ?? "");
  const overlap = audienceOverlap(`${it.text}\n${desc}`);
  const fit = BUYER_PROBLEM.test(it.text) ? "buyer_problem" : "unclear";
  const own = ((it.meta?.channelRecentViews as number[] | undefined) ?? []).filter((n) => Number.isFinite(n));
  const views = Number(it.metrics?.views ?? NaN);
  const med = own.length ? median(own) : null;
  const ratio = Number.isFinite(views) && med && med > 0 ? views / med : null;
  // Against the creator's own uploads only: at least three to form a baseline (the same floor robustOutlier uses).
  const evidenceStrength = own.length < 3 || ratio === null ? 0.45 : ratio >= 1 ? Math.min(0.85, 0.6 + Math.log10(ratio) / 4) : ratio >= 0.5 ? 0.5 : 0.35;
  const basis = own.length < 3 || ratio === null ? `fewer than three recent uploads with views (${own.length}): a limited, labelled trial` : `${ratio.toFixed(2)}× the median of the creator's last ${own.length} uploads`;
  const rate = RATE.exec(desc);
  const paidOnly = PAID_ONLY.test(desc);
  const publishedRate = rate ? { amountMinor: Math.round(Number((rate[1] ?? rate[2]!).replace(/,/g, "")) * 100), currency: "USD", quote: rate[0].slice(0, 160) } : null;
  // Relevance follows the quoted overlap and the fit; with no buyer audience quoted it is low whatever the size.
  const audienceRelevance = overlap.terms.length === 0 ? 0.2 : fit === "buyer_problem" ? Math.min(0.9, 0.6 + 0.1 * overlap.terms.length) : 0.55;
  // An unpaid request to someone who says they take paid work only is unwelcome: it is not sent (risk above the bar).
  const risk = paidOnly ? 0.7 : 0.1;
  return { overlap, fit, quality: { ratio, n: own.length, median: med, evidenceStrength, basis }, cost: { paidOnly, publishedRate, component: paidOnly ? 1 : publishedRate ? 0.5 : 0.2 }, audienceRelevance, risk };
}

export const YOUTUBE_CREATORS: SourceKindDef = {
  id: "youtube.creators", operation: "youtube.search.list", needsAccount: true, extraction: "code", params: (s) => ({ query: youtubeQuery(s.config.query) }),
  toFindings: (items, src) =>
    items.flatMap((it) => {
      const channel = typeof it.meta?.channelId === "string" ? it.meta.channelId : null;
      if (!channel || isSponsored(it)) return []; // a sponsored video says little about the creator's own audience
      const desc = String(it.meta?.channelDescription ?? "");
      const address = EMAIL_IN_TEXT.exec(desc)?.[0]?.toLowerCase() ?? null;
      const channelUrl = String(it.meta?.channelUrl ?? `https://www.youtube.com/channel/${channel}`);
      const declared = typeof it.meta?.channelCountry === "string" ? { country: it.meta.channelCountry, basis: `the channel's declared country (YouTube channel snippet.country: ${it.meta.channelCountry})` } : null;
      const eligibility = address ? evaluateContact({ address, pageUrl: channelUrl, pageText: desc, relevantToRecipientsWork: true, declaredCountry: declared }) : null;
      const j = judgeCreator(it);
      const title = it.text.split("\n")[0]!.slice(0, 160);
      const name = String(it.meta?.channelTitle ?? channel);
      return [
        f({
          kind: "creator_candidate",
          summary: `${name}: "${title}" (${j.overlap.terms.length ? `audience: ${j.overlap.terms.join(", ")}` : "no buyer audience quoted"}; ${j.quality.basis})`,
          quote: (j.overlap.quote || desc.slice(0, 240) || title).slice(0, 300),
          url: it.url, observedAt: it.observedAt, products: [], evidenceStrength: j.quality.evidenceStrength, freshHours: 24 * 14,
          baseline: { channelMedian: j.quality.median, n: j.quality.n },
          meta: {
            channel, channelTitle: name, channelUrl, title: name, videoTitle: title, channelExcerpt: desc.slice(0, 300), subscribers: it.meta?.subscribers ?? null,
            contact: eligibility ? address : null, contactType: address ? "email" : null, contactBasis: eligibility?.status ?? null, eligibility, country: eligibility?.country ?? null,
            overlapTerms: j.overlap.terms, overlapQuote: j.overlap.quote, fit: j.fit, quality: j.quality, cost: j.cost,
            mentionsLegiit: /\blegiit\b/i.test(it.text), buyerIntent: j.fit === "buyer_problem" ? "buyer" : "unknown",
            components: { audienceRelevance: j.audienceRelevance, risk: j.risk, cost: j.cost.component },
          },
          dedupeKey: `${src.id}:creator:${channel}`,
        }),
      ];
    }),
};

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
 * The current revision of the pages that wait for one (D-057). A change to a published post is prepared against its
 * revision, which only Legiit's blog API gives. Once the blog account is connected and granted, this reads exactly the
 * pages with an open proposal and no current revision, whether or not the public feed has anything new to say, and
 * the reading brings each proposal forward.
 */
export const BLOG_REVISIONS: SourceKindDef = {
  id: "blog.revisions", operation: "blog.posts.read", needsAccount: true, extraction: "code",
  pagesToRead: (c, source, limit, now) => pagesNeedingRevision(c, (source.cursor?.checked ?? {}) as Record<string, string>, limit, now),
  heldWithoutUrls: "no proposed change waits for a page's current revision",
  toFindings: () => [],
};

/** How long an AI-panel finding stays fresh (a gap or a wrong fact), and so the longest the panel may wait to retest. */
const AI_FRESH_HOURS = 24 * 30;

export const AI_PANEL: SourceKindDef = {
  // One source per answer surface (an account per provider key). The versioned panel, the model per surface and
  // the fact checks are written into the source's config by source sync from verified facts and staff settings.
  id: "ai.panel", operation: "ai.answers.query", needsAccount: true, extraction: "code",
  params: (s) => ({ questions: s.config.questions ?? [], models: s.config.models ?? {}, checks: s.config.checks ?? [], panelVersion: s.config.panelVersion ?? "" }),
  // The pages an answer engine cites or consults for a buyer question are where that question is answered today: each
  // goes to the prospect readers, which read it once and take it up only where its own words make it relevant.
  pages: (it) => {
    const question = String(it.meta?.question ?? "");
    const urls = (k: "citedUrls" | "consultedUrls") => ((it.meta?.[k] as unknown[] | undefined) ?? []).filter((u): u is string => typeof u === "string");
    return [...urls("citedUrls").map((url) => ({ url, for: WEB_PROSPECTS_ID, via: "ai_panel_cited", context: question })), ...urls("consultedUrls").map((url) => ({ url, for: WEB_PROSPECTS_ID, via: "ai_panel_consulted", context: question }))];
  },
  toFindings: (items, src) =>
    items.flatMap((it) => {
      const out: FindingDraft[] = [];
      const facts = (src.config.facts ?? {}) as Record<string, string>;
      for (const claim of (it.meta?.statedFacts as Array<{ key: string; value: string }> | undefined) ?? []) {
        // The cited Legiit page is where the wrong value is corrected (or ticketed), so it is part of what is the same.
        const correctionUrl = ((it.meta?.citedUrls as string[] | undefined) ?? []).find((u) => /^https?:\/\/([^/]+\.)?legiit(leads)?\.com\//i.test(u)) ?? null;
        if (facts[claim.key] !== undefined && String(facts[claim.key]) !== String(claim.value)) out.push(f({ kind: "ai_wrong_fact", summary: `An answer engine states ${claim.key} = ${claim.value}; the verified value is ${facts[claim.key]}`, quote: it.text.slice(0, 300), url: it.url, observedAt: it.observedAt, products: [], evidenceStrength: 0.85, freshHours: AI_FRESH_HOURS, meta: { key: claim.key, stated: claim.value, verified: facts[claim.key], surface: it.meta?.surface, question: it.meta?.question, correctionUrl }, dedupeKey: `${src.id}:fact:${claim.key}:${it.meta?.surface}:${claim.value}:${correctionUrl ?? "uncited"}` }));
      }
      const cited = (it.meta?.citedDomains as string[] | undefined) ?? [];
      if (!it.meta?.mentionsLegiit && cited.length) out.push(f({ kind: "ai_competitor_only", summary: `For "${it.meta?.question}", ${it.meta?.surface} (API observation) cites ${cited.slice(0, 3).join(", ")} and not Legiit`, quote: it.text.slice(0, 300), url: it.url, observedAt: it.observedAt, products: [], evidenceStrength: 0.7, freshHours: AI_FRESH_HOURS, meta: { question: it.meta?.question, surface: it.meta?.surface, cited }, dedupeKey: `${src.id}:gap:${it.meta?.surface}:${it.meta?.question}` }));
      // Uncited praise is not a ranking: nothing is recorded for it.
      return out;
    }),
  // The same question on the same surface in the same panel version is a retest; what is compared is whether Legiit
  // is cited or mentioned, which other domains are cited, and which facts the answer states.
  retest: {
    key: (it) => (it.meta?.panelVersion && it.meta?.surface && it.meta?.questionId ? `${it.meta.panelVersion}:${it.meta.surface}:${it.meta.questionId}` : null),
    state: (it) => ({
      legiitCited: !!it.meta?.legiitCited,
      mentionsLegiit: !!it.meta?.mentionsLegiit,
      cited: [...((it.meta?.citedDomains as string[] | undefined) ?? [])].sort(),
      facts: [...((it.meta?.statedFacts as Array<{ key: string; value: string }> | undefined) ?? [])].map((x) => `${x.key}=${x.value}`).sort(),
    }),
    findingFreshHours: AI_FRESH_HOURS,
    compares: "Legiit cited or mentioned, other cited domains, stated facts",
  },
};

export const PODCAST_FEED: SourceKindDef = {
  id: "podcast.feed", operation: "rss.feed.read", needsAccount: false, extraction: "code",
  params: (s) => ({ url: s.config.url, urls: s.config.urls }),
  heldWithoutUrls: "no podcast feed listed: add one of Chris's own feeds under Lists to clip and announce its episodes",
  toFindings: (items, src) => items.map((it) => f({ kind: "new_episode", summary: `New episode: ${it.text.slice(0, 120)}`, quote: it.text.slice(0, 300), url: it.url, observedAt: it.observedAt, products: [], evidenceStrength: 0.7, freshHours: 24 * 14, meta: { enclosure: it.meta?.enclosure ?? null, transcript: it.meta?.transcriptUrl ?? null }, dedupeKey: `${src.id}:${it.externalId}` })),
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

/**
 * General web search (D-054): one source per lane (search-plan.ts), its queries kept current by the source sync. What
 * it returns is recorded as it was found, with its query and date; each page goes to the lane's page reader, which
 * reads the page itself. A search result alone never becomes a finding.
 */
export const WEB_SEARCH: SourceKindDef = {
  id: "web.search", operation: "web.search.query", needsAccount: false, extraction: "code",
  params: (s) => ({ lane: s.config.lane, searches: s.config.searches }),
  pages: (it) => {
    const lane = LANES[it.meta?.lane as SearchLane];
    return lane ? [{ url: it.url, for: lane.reader, via: `web_search_${String(it.meta?.lane)}`, context: String(it.meta?.query ?? "").slice(0, 300), title: String(it.meta?.title ?? "") || null, publishedAt: typeof it.meta?.publishedAt === "string" ? it.meta.publishedAt : null }] : [];
  },
  toFindings: () => [],
};

/** How much of a community page the extractor reads: the question opens the thread, and 12,000 characters hold it with
 * its first replies; the rest of a long thread is other people's answers. */
const DEMAND_PAGE_CHARS = 12_000;

/**
 * What code makes of one buyer-need reading of a community page (D-067), for a page just read and for one read again
 * later (evidence-recheck.ts). Null: not kept.
 * - somebody offering their own services, or looking for freelance work, is not a buyer and is dropped (OD-09);
 * - the quote must be a person's own words in the discussion: nothing from the page's navigation, its lists of
 *   related or recommended topics or a machine summary, and nothing from a seller's advertisement (evidence.ts);
 * - three dates are kept apart: when the words were written and the writer's own latest post (from the page), and the
 *   search engine's date for the page, which is recorded as that and never as the date of the request;
 * - a need is current for a month after its writer last wrote (CURRENT_DAYS, a labelled starting assumption). An older
 *   one, a closed one or one on a page that gives no date is kept as a lasting topic with no deadline, weighs less the
 *   older it is, and is never presented as a current request.
 */
export function demandFinding(d: FindingDraft, item: DiscoveryItem, source?: { config?: Record<string, any> }): FindingDraft | null {
  const intent = d.meta?.buyerIntent;
  if (intent === "not_buyer") return null;
  if (intent !== "buyer" && !["question", "complaint"].includes(d.kind)) return null;
  if (findRecruitmentWording({ quote: d.quote, summary: d.summary }).length) return null;
  if (demandRejection(item, d.quote)) return null;
  const found = item.meta?.found as { publishedAt?: string | null; country?: string | null; context?: string | null } | undefined;
  const reading = readDemand(item, d.quote, found?.publishedAt ?? null, d.observedAt);
  // The product whose need was searched for, when the page names none: one of the standing questions per product, or
  // a research question of the marketing strategy in force (the reader's config says which product each asked about).
  const asked = source?.config?.researchProducts?.[found?.context ?? ""];
  const searchedFor = d.products.length ? null : (productOfNeed(found?.context ?? "") ?? (typeof asked === "string" && (PRODUCTS as readonly string[]).includes(asked) ? (asked as Product) : null));
  return {
    ...d,
    products: searchedFor ? [searchedFor] : d.products,
    url: item.url, // the page read, never an address the model wrote
    // An older discussion says less about what buyers want now: a year old weighs as little as an undated one.
    evidenceStrength: Math.max(0.1, d.evidenceStrength - 0.2 * reading.age),
    freshUntil: reading.freshUntil,
    meta: {
      ...d.meta,
      // When the words were written, from the page itself. The search engine's date is under dates.searchEngine.
      publishedAt: reading.dates.said,
      dates: reading.dates,
      freshness: reading.freshness,
      speaker: reading.speaker ? { name: reading.speaker.name, role: reading.speaker.role } : null,
      evidenceFrom: item.meta?.evidenceFrom ?? null,
      evidenceRule: EVIDENCE_RULE,
      ...(searchedFor ? { productFrom: "the need it was searched under" } : {}),
    },
  };
}

/**
 * Community pages where somebody asks for help Legiit's buyers need, found by web search and read as public pages.
 * The page reader gives the discussion's own posts, each under its writer and date; the tool-less extractor reads
 * that text; code then keeps only what a buyer says there in their own words (demandFinding).
 */
export const WEB_DEMAND: SourceKindDef = {
  id: "web.demand", operation: "web.page.fetch", needsAccount: false, extraction: "model", params: (s) => ({ urls: s.config.urls, maxText: DEMAND_PAGE_CHARS }), readsFoundPages: true, asksFirst: true,
  refine: (d, item, source) => demandFinding(d, item, source),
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

/** A seller's own link to their service: the programme's referral parameter with their code, else the plain page. */
export function sellerLinkFor(serviceUrl: string, linkParam: unknown, refCode: unknown): string {
  const u = new URL(serviceUrl);
  if (typeof linkParam === "string" && linkParam && typeof refCode === "string" && refCode) u.searchParams.set(linkParam, refCode);
  return u.toString();
}

/** The first-party record a catalog-verified contact's eligibility and seller status rest on. */
export const catalogRecord = (sourceId: string, sellerId: string) => `catalog:${sourceId}:${sellerId}`;

/**
 * Legiit's catalog feed (docs/contracts/catalog-feed.md, awaiting Legiit's implementation): the first-party record of
 * live services and their sellers (family 18, OD-12).
 * - Seller status: a seller the feed shows as a verified Legiit seller, with an address they agreed to Legiit's
 *   seller emails for, is a verified existing seller on that contact. A later reading that shows the seller
 *   unverified, or no longer consenting, clears what this record set; a status another first-party record set stays.
 * - Findings: an active service of such a seller who lists a public audience on their Legiit profile. The link is the
 *   service page carrying the seller's own referral parameter where the programme defines one, else the plain page;
 *   it is never wrapped. A new programme version changes the link, so a seller then gets a pack with the new link.
 * - A seller the feed does not show as verified, or with no consenting address, opens nothing (no widening).
 */
export const LEGIIT_CATALOG: SourceKindDef = {
  id: "legiit.catalog", operation: "legiit.catalog.read", needsAccount: true, extraction: "code",
  toFindings: (items, src) =>
    items.flatMap((it) => {
      const m = (it.meta ?? {}) as Record<string, any>;
      if (it.kind === "programme") {
        return [f({ kind: "programme_terms", summary: `Legiit's promote-link programme is at version ${String(m.version)}`, quote: it.text.slice(0, 300), url: it.url, observedAt: it.observedAt, products: [], evidenceStrength: 0.9, freshHours: null, meta: { version: m.version ?? null, linkParam: m.linkParam ?? null }, dedupeKey: `${src.id}:programme:${String(m.version)}` })];
      }
      if (it.kind !== "service") return [];
      const audiences = (Array.isArray(m.audiences) ? m.audiences : []).filter((a: any) => typeof a?.url === "string" && /^https?:\/\//.test(a.url));
      if (m.active !== true || m.verifiedSeller !== true || m.consent !== true || typeof m.contact !== "string" || !m.contact || !audiences.length || typeof m.sellerId !== "string") return [];
      let link: string;
      try {
        link = sellerLinkFor(it.url, m.linkParam, m.refCode);
      } catch {
        return [];
      }
      const listed = audiences.map((a: any) => `${String(a.platform ?? "site")} ${a.url}${typeof a.followers === "number" ? ` (${a.followers.toLocaleString("en-US")} followers as Legiit records it)` : ""}`).join("; ");
      return [
        f({
          kind: "verified_seller_audience",
          summary: `${String(m.sellerUsername ?? "A verified seller")} lists an audience and sells "${String(m.title ?? it.text)}" on Legiit`,
          quote: `${String(m.sellerUsername ?? "The seller")} lists on their Legiit profile: ${listed}`.slice(0, 400),
          url: it.url,
          observedAt: it.observedAt,
          products: ["marketplace"],
          evidenceStrength: 0.8,
          freshHours: null,
          meta: { service: String(m.title ?? it.text), serviceUrl: it.url, sellerLink: link, contact: String(m.contact).trim().toLowerCase(), sellerId: m.sellerId, sellerUsername: m.sellerUsername ?? null, audiences, linkParam: m.linkParam ?? null, record: catalogRecord(src.id, m.sellerId), subscribed: true },
          dedupeKey: `${src.id}:pack:${m.sellerId}:${String(m.serviceId ?? it.url)}:${link}`,
        }),
      ];
    }),
  apply: async (c, items, src, now) => {
    const source = `catalog:${src.id}`;
    const at = now.toISOString();
    for (const it of items) {
      if (it.kind !== "service") continue;
      const m = (it.meta ?? {}) as Record<string, any>;
      const sellerId = typeof m.sellerId === "string" && m.sellerId ? m.sellerId : null;
      if (!sellerId) continue;
      const email = typeof m.contact === "string" ? m.contact.trim().toLowerCase() : "";
      const shown = m.verifiedSeller === true && m.consent === true && email.includes("@");
      const record = catalogRecord(src.id, sellerId);
      // What this record set for this seller on any other address (or on this one, when it no longer shows it) goes.
      await c.query(
        `update ov_contacts.contacts set seller_status = 'unknown', status_basis = status_basis - 'seller' where status_basis->'seller'->>'source' = $1 and status_basis->'seller'->>'sellerId' = $2 and ($3 = '' or lower(email) <> $3)`,
        [source, sellerId, shown ? email : ""],
      );
      await c.query(
        `update ov_contacts.contacts set eligibility = $3 where eligibility->>'countryBasis' = $1 and eligibility->>'status' = 'eligible' and ($2 = '' or lower(email) <> $2)`,
        [`first-party record (${record})`, shown ? email : "", { ...firstPartyEligibility(false, record), checkedAt: at }],
      );
      if (!shown) continue;
      const existing = (await c.query(`select id, status_basis, eligibility from ov_contacts.contacts where lower(email) = $1 limit 1`, [email])).rows[0];
      const basis = { source, at, sellerId };
      const eligibility = { ...firstPartyEligibility(true, record), checkedAt: at };
      if (!existing) {
        await c.query(`insert into ov_contacts.contacts (email, name, source, seller_status, status_basis, eligibility) values ($1, $2, $3, 'verified_existing_seller', $4, $5) on conflict (email) do nothing`, [email, m.sellerUsername ?? null, source, { seller: basis }, eligibility]);
        continue;
      }
      // A status another first-party record set (the seller list) stays as that record keeps it.
      const own = !existing.status_basis?.seller || existing.status_basis.seller.source === source;
      if (own) await c.query(`update ov_contacts.contacts set seller_status = 'verified_existing_seller', status_basis = status_basis || $2 where id = $1`, [existing.id, { seller: basis }]);
      if (existing.eligibility?.status !== "eligible") await c.query(`update ov_contacts.contacts set eligibility = $2 where id = $1`, [existing.id, eligibility]);
    }
  },
};

export const RESULTS_REVIEW: SourceKindDef = {
  id: "results.review", operation: null, needsAccount: false, extraction: "code",
  compute: async (c: C, src, now) =>
    (await provenOrganic(c, now)).map((r) => f({ kind: "result_above_baseline", summary: `Worked on ${r.channel}: ${String(r.angle).slice(0, 140)}`, quote: String(r.text ?? "").slice(0, 300), url: r.public_url ?? "", observedAt: now, products: r.products ?? [], evidenceStrength: 0.85, freshHours: 24 * 7, baseline: { accountMedian: r.med, n: r.n, ratio: r.ratio }, meta: { actionId: r.id, accountId: r.account_id, channel: r.channel, family: r.family, value: r.v, destination: r.destination_url, buyerIntent: "buyer" }, dedupeKey: `${src.id}:${r.id}` })),
};

/**
 * Proven organic angles as candidates for a paid test (family 13), only while an ads account holds a granted launch
 * operation. The paid proposal still needs its own purchase approval.
 */
export const PAID_ANGLES: SourceKindDef = {
  id: "paid.angles", operation: null, needsAccount: false, extraction: "code",
  compute: async (c: C, src, now) => {
    const g = await c.query(
      `select 1 from ov.grants g join ov.accounts a on a.id = g.account_id
        where g.revoked_at is null and (g.expires_at is null or g.expires_at > $1) and a.channel = any($2)
          and exists (select 1 from unnest(g.operations) op where op like '%.campaigns.create') limit 1`,
      [now, ["google_ads", "meta_ads"]],
    );
    if (!g.rowCount) return [];
    return (await provenOrganic(c, now))
      .filter((r) => !!r.destination_url)
      .map((r) => f({ kind: "proven_angle", summary: `Proven on ${r.channel}: ${String(r.angle).slice(0, 140)}`, quote: String(r.text ?? "").slice(0, 300), url: r.public_url ?? "", observedAt: now, products: r.products ?? [], evidenceStrength: 0.85, freshHours: 24 * 7, baseline: { accountMedian: r.med, n: r.n, ratio: r.ratio }, meta: { actionId: r.id, accountId: r.account_id, organicChannel: r.channel, value: r.v, destination: r.destination_url, intents: r.audience?.intents ?? [], keywords: Array.isArray(r.wo_meta?.keywords) ? r.wo_meta.keywords : [], country: r.wo_meta?.country ?? null, buyerIntent: "buyer" }, dedupeKey: `${src.id}:${r.id}` }));
  },
};

/** The start of an article in plain words, for the writer of a post about it. */
const openingOf = (html: unknown): string => String(html ?? "").replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/g, " ").replace(/&amp;/g, "&").replace(/&(?:#39|rsquo|lsquo);/g, "'").replace(/&(?:quot|ldquo|rdquo);/g, "\"").replace(/\s+/g, " ").trim();

/**
 * Articles Legiit's team published on its blog after `since`, from the public feed (D-110). People run the blog, so an
 * article reaches it with no action of Overvoid's behind it; it is promoted all the same. The date is the feed's own
 * publishing date: an old article somebody edited is not new. One worded to find sellers is left out (OD-09), and so is
 * one Overvoid published itself, which its own record already covers.
 */
export async function blogPostsSince(c: C, since: Date, now: Date): Promise<Array<{ url: string; title: string; opening: string; published: Date }>> {
  const rows = (await c.query(
    `select distinct on (s.payload->>'url') s.payload->>'url' as url, s.payload->>'text' as title, s.payload->'meta'->>'published' as published, left(s.payload->'meta'->>'body', 4000) as body
       from ov.signals s join ov.sources src on src.id = s.source_id and src.kind = 'blog.inventory'
      where s.payload->>'kind' = 'post' and s.payload->'meta'->>'published' > $1
        and not exists (select 1 from ov.actions a where a.state = 'verified' and a.public_url = s.payload->>'url')
      order by s.payload->>'url', s.observed_at desc, s.id desc`,
    [since.toISOString()],
  )).rows;
  return rows
    .map((r) => ({ url: String(r.url), title: String(r.title ?? "").trim(), opening: openingOf(r.body).slice(0, 300), published: new Date(r.published) }))
    .filter((r) => r.title && r.published > since && r.published <= now && findRecruitmentWording({ title: r.title, opening: r.opening }).length === 0)
    .sort((a, b) => b.published.getTime() - a.published.getTime() || a.url.localeCompare(b.url));
}

const articleProducts = (text: string): Product[] => (/\bcommand center\b/i.test(text) ? ["command_center"] : ["marketplace"]);

export const DERIVATIVES: SourceKindDef = {
  id: "derivatives", operation: null, needsAccount: false, extraction: "code",
  compute: async (c: C, src, now) => {
    const rows = (await c.query(`select a.id, a.channel, a.public_url, a.payload->>'title' as title, a.payload->>'text' as text, w.products, w.destination_url from ov.actions a join ov.work_orders w on w.id = a.work_order_id where a.state = 'verified' and a.kind = 'original' and a.channel in ('legiit_blog', 'youtube', 'overvoid_site') and a.verified_at > $1`, [new Date(now.getTime() - 7 * DAY)])).rows;
const own = rows.map((r) => f({ kind: "new_long_form", summary: `New ${r.channel === "youtube" ? "video" : "article"}: ${r.title ?? String(r.text).slice(0, 80)}`, quote: String(r.title ?? r.text ?? "").slice(0, 300), url: r.public_url ?? "", observedAt: now, products: r.products ?? [], evidenceStrength: 0.8, freshHours: 24 * 7, meta: { actionId: r.id, longFormUrl: r.public_url, destinationUrl: r.destination_url ?? null, buyerIntent: "buyer" }, dedupeKey: `${src.id}:${r.id}` }));
    // The team's own new articles: the post sends people to the article itself.
    const team = (await blogPostsSince(c, new Date(now.getTime() - 7 * DAY), now)).map((p) => f({ kind: "new_long_form", summary: `New article on Legiit's blog: ${p.title}`, quote: (p.opening || p.title).slice(0, 300), url: p.url, observedAt: p.published, products: articleProducts(`${p.title} ${p.opening}`), evidenceStrength: 0.9, freshHours: 24 * 7, meta: { actionId: null, longFormUrl: p.url, article: p.url, title: p.title, buyerIntent: "unknown" }, dedupeKey: `${src.id}:article:${p.url}` }));
    return [...own, ...team];
  },
};

/**
 * Material for an issue: verified original items (blog, YouTube, Overvoid's site) published since the segment's last
 * issue, for each audience recorded on an email or push grant that is not seller-only (the finding names the account the
 * audience is recorded on, so the issue goes from that account). No new verified material means no
 * finding, so a quiet period sends nothing (no filler); while an issue for the segment waits to go, material gathers
 * for the next one. Spacing between issues is the segment's recorded operating choice, applied at send time.
 */
export const NEWSLETTER_MATERIAL: SourceKindDef = {
  id: "newsletter.material", operation: null, needsAccount: false, extraction: "code",
  compute: async (c: C, src, now) => {
    const rows = (await c.query(`select id, account_id from ov.audiences where not seller_only and cardinality(lists) > 0 ${src.config.segment ? "and id = $1" : ""} order by id`, src.config.segment ? [String(src.config.segment)] : [])).rows;
    const configured = src.config.segment && !rows.length ? [{ id: String(src.config.segment), account_id: null }] : rows;
    const out: FindingDraft[] = [];
    for (const { id: segment, account_id: audienceAccount } of configured as Array<{ id: string; account_id: string | null }>) {
      const pending = (await c.query(`select 1 from ov.actions where kind = 'newsletter' and payload->>'segment' = $1 and state in ('eligible', 'scheduled', 'deferred', 'pending_review', 'dispatching') limit 1`, [segment])).rows.length;
      if (pending) continue;
      const last = (await c.query(`select max(created_at) at from ov.actions where kind = 'newsletter' and payload->>'segment' = $1 and state not in ('voided', 'retired', 'declined', 'skipped')`, [segment])).rows[0]?.at;
      const items = (await c.query(`select a.id, a.public_url, coalesce(a.payload->>'title', left(a.payload->>'text', 100)) as title, w.products from ov.actions a join ov.work_orders w on w.id = a.work_order_id where a.state = 'verified' and a.kind = 'original' and a.channel in ('legiit_blog', 'youtube', 'overvoid_site') and ($1::timestamptz is null or a.verified_at > $1) order by a.verified_at`, [last ?? null])).rows;
      // Articles the team published since the last issue (for a first issue, in the last month) are material too (D-110).
      const from = new Date(Math.max(last ? new Date(last).getTime() : 0, now.getTime() - 30 * DAY));
      for (const p of await blogPostsSince(c, from, now)) items.push({ id: p.url, public_url: p.url, title: p.title, products: articleProducts(`${p.title} ${p.opening}`) });
      if (!items.length) continue;
      out.push(f({ kind: "newsletter_material", summary: `${items.length} verified new item(s) for the ${segment} segment since the last issue`, quote: items.map((i) => i.title).join(" | ").slice(0, 300), url: items[0].public_url ?? "", observedAt: now, products: [...new Set(items.flatMap((i) => i.products ?? []))] as string[], evidenceStrength: 0.8, freshHours: 24 * 7, meta: { segment, audienceAccount, items: items.map((i) => ({ id: i.id, url: i.public_url, title: i.title })), buyerIntent: "buyer" }, dedupeKey: `${src.id}:${segment}:${items.map((i) => i.id).join(",").slice(0, 200)}` }));
    }
    return out;
  },
};

/**
 * Existing customers due a return campaign (OD-05): each recorded audience aimed at existing customers that is not
 * seller-only. A new return campaign is opened once the previous one has gone; the spacing between them is the
 * segment's recorded operating choice, applied at send time, so no frequency is assumed here.
 */
export const RETURN_DUE: SourceKindDef = {
  id: "return.due", operation: null, needsAccount: false, extraction: "code",
  compute: async (c: C, src, now) => {
    const segs = (await c.query(`select id, name, account_id from ov.audiences where 'existing_customers' = any(intents) and not seller_only and cardinality(lists) > 0 order by id`)).rows;
    const out: FindingDraft[] = [];
    // No customer list is recorded yet: the first email is still written, once, as a private draft to read (D-106).
    // It needs no list and no permission, and a draft can never be sent.
    if (!segs.length) out.push(f({ kind: "return_due", summary: "Bring past Legiit buyers back: they know they can find someone to do the work, and the open question is what to do next. Command Center suggests the next step", quote: "No email to existing customers has been written yet", url: "", observedAt: now, products: ["command_center"], evidenceStrength: 0.7, freshHours: 24 * 7, meta: { segment: "existing customers", audienceAccount: null, lastReturn: null, buyerIntent: "buyer", draftOnly: true }, dedupeKey: `${src.id}:first-draft` }));
    for (const s of segs) {
      const pending = (await c.query(`select 1 from ov.actions where kind = 'return_campaign' and payload->>'segment' = $1 and state in ('eligible', 'scheduled', 'deferred', 'pending_review', 'dispatching') limit 1`, [s.id])).rows.length;
      if (pending) continue;
      const last = (await c.query(`select id, created_at from ov.actions where kind = 'return_campaign' and payload->>'segment' = $1 and state not in ('voided', 'retired', 'declined', 'skipped') order by created_at desc limit 1`, [s.id])).rows[0];
      out.push(f({ kind: "return_due", summary: `Existing customers in ${s.name} have not had a return campaign${last ? ` since ${new Date(last.created_at).toISOString().slice(0, 10)}` : ""}`, quote: s.name, url: "", observedAt: now, products: ["marketplace"], evidenceStrength: 0.7, freshHours: 24 * 7, meta: { segment: s.id, audienceAccount: s.account_id ?? null, lastReturn: last?.created_at ?? null, buyerIntent: "buyer" }, dedupeKey: `${src.id}:${s.id}:${last?.id ?? "first"}` }));
    }
    return out;
  },
};

/**
 * Milestones of verified events (family 20). An event exists only as a verified record: a fact `event.*` whose own
 * page or first-party record confirmed it (the facts ledger, or a scheduled live stream read from a granted
 * channel). A rumour, an unverified record or a listening finding about an event is never one, so it triggers nothing.
 * When each milestone falls due and how long it stays open come from the recorded operating choice
 * `events.milestones` (start + offsetHours, open for windowHours, never past the start for a milestone before it);
 * with no record there are no milestones.
 */
export const EVENT_MILESTONES = ["announce", "reminder", "replay"] as const;
type MilestoneTiming = { offsetHours: number; windowHours: number };
export function eventMilestones(ev: { startsAt?: unknown }, timing: unknown, now: Date): Array<{ milestone: (typeof EVENT_MILESTONES)[number]; dueAt: Date; closesAt: Date }> {
  const at = typeof ev.startsAt === "string" ? new Date(ev.startsAt) : null;
  if (!at || Number.isNaN(at.getTime()) || !timing || typeof timing !== "object") return [];
  const out: Array<{ milestone: (typeof EVENT_MILESTONES)[number]; dueAt: Date; closesAt: Date }> = [];
  for (const m of EVENT_MILESTONES) {
    const t = (timing as Record<string, MilestoneTiming | undefined>)[m];
    if (!t || !Number.isFinite(t.offsetHours) || !Number.isFinite(t.windowHours) || t.windowHours <= 0) continue;
    const dueAt = new Date(at.getTime() + t.offsetHours * HOUR);
    let closesAt = new Date(dueAt.getTime() + t.windowHours * HOUR);
    if (t.offsetHours < 0 && closesAt > at) closesAt = at;
    if (now >= dueAt && now < closesAt) out.push({ milestone: m, dueAt, closesAt });
  }
  return out;
}

export const EVENTS_VERIFIED: SourceKindDef = {
  id: "events.verified", operation: null, needsAccount: false, extraction: "code",
  compute: async (c: C, src, now, choice) => {
    const timing = choice("events.milestones");
    if (!timing) return [];
    const rows = (await c.query(`select key, value, sources from ov.facts where status = 'verified' and key like 'event.%' order by key`)).rows;
    const out: FindingDraft[] = [];
    for (const r of rows) {
      const ev = r.value ?? {};
      const url = typeof ev.url === "string" && /^https?:\/\//i.test(ev.url) ? ev.url : null;
      const title = String(ev.title ?? r.key).slice(0, 200);
      // The replay links to the recording's page when the record names one, else to the event's own page.
      const replayUrl = typeof ev.replayUrl === "string" && /^https?:\/\//i.test(ev.replayUrl) ? ev.replayUrl : null;
      const products = (Array.isArray(ev.products) ? ev.products : []).filter((p: unknown): p is string => typeof p === "string");
      for (const m of eventMilestones(ev, timing, now)) {
        out.push(
          f({
            kind: `event_${m.milestone}`,
            summary: eventSummary(m.milestone, r.key, ev),
            quote: String(ev.excerpt ?? title).slice(0, 300),
            url: (m.milestone === "replay" && replayUrl) || url || "",
            observedAt: now,
            products,
            evidenceStrength: 0.9,
            freshHours: Math.max(1, (m.closesAt.getTime() - now.getTime()) / HOUR),
            meta: { eventKey: r.key, milestone: m.milestone, title, startsAt: ev.startsAt, dueAt: m.dueAt.toISOString(), closesAt: m.closesAt.toISOString(), url: (m.milestone === "replay" && replayUrl) || url, speakerChris: ev.speakerChris === true, segment: typeof ev.audience === "string" && ev.audience ? ev.audience : null, record: (Array.isArray(r.sources) ? r.sources[0]?.url : null) ?? url, buyerIntent: "buyer" },
            // A moved start or page is a new schedule of milestones; the old unsent work is retired at dispatch.
            dedupeKey: `${src.id}:${r.key}:${String(ev.startsAt)}:${(m.milestone === "replay" && replayUrl) || url}:${m.milestone}`,
          }),
        );
      }
    }
    return out;
  },
};

/**
 * The granted channel's own scheduled live streams (youtube.live.upcoming): each is a first-party event record, kept
 * as a verified `event.youtube:<videoId>` fact (the channel's own scheduling is the record, read from the API), which
 * EVENTS_VERIFIED turns into milestones. A stream read again at a new time updates its record; one that is no longer
 * listed before its start (cancelled, or made private) is withdrawn, so no reminder goes for it. One that has started
 * keeps its record for the replay. YouTube's Developer Policies (III.E.4, read 2026-12-19) require stored API data to
 * be refreshed or deleted within 30 days: every read refreshes what it lists, and a record not refreshed for 30 days
 * keeps no YouTube data. The read makes no findings itself.
 */
const YOUTUBE_DATA_REFRESH_DAYS = 30; // YouTube Developer Policies III.E.4 (provider requirement, not an operating choice)
export const YOUTUBE_LIVE: SourceKindDef = {
  id: "youtube.live", operation: "youtube.live.upcoming", needsAccount: true, extraction: "code",
  params: () => ({}),
  toFindings: () => [],
  apply: async (c, _fresh, src, now, reading) => {
    const at = now.toISOString();
    const listed: string[] = [];
    for (const it of reading) {
      const m = (it.meta ?? {}) as Record<string, any>;
      const videoId = typeof m.videoId === "string" && m.videoId ? m.videoId : null;
      const startsAt = typeof m.scheduledStartTime === "string" && !Number.isNaN(Date.parse(m.scheduledStartTime)) ? new Date(m.scheduledStartTime).toISOString() : null;
      if (it.kind !== "scheduled_live" || !videoId || !startsAt) continue;
      listed.push(videoId);
      const value = {
        title: String(m.title ?? it.text).slice(0, 200),
        startsAt,
        endsAt: typeof m.scheduledEndTime === "string" ? m.scheduledEndTime : null,
        url: it.url,
        excerpt: String(m.description ?? "").slice(0, 300),
        videoId,
        channelId: m.channelId ?? null,
        record: "scheduled live stream on the granted YouTube channel",
      };
      // valueSince: when the current value was first read; kept while the stream's record reads the same, so copy
      // written before a moved start is rewritten at dispatch (dispatch.ts factsChangedSince).
      const sources = [{ url: it.url, readAt: at, via: "youtube.live.upcoming", sourceId: src.id, valueSince: at }];
      await c.query(
        `insert into ov.facts (key, value, status, sources, verified_at, note) values ($1, $2, 'verified', $3, $4, null)
         on conflict (key) do update set value = excluded.value, status = 'verified', verified_at = excluded.verified_at, note = null,
           sources = case when ov.facts.value = excluded.value and ov.facts.sources->0 ? 'valueSince'
                          then jsonb_set(excluded.sources, '{0,valueSince}', ov.facts.sources->0->'valueSince') else excluded.sources end
         where ov.facts.sources->0->>'sourceId' = $5`,
        [`event.youtube:${videoId}`, value, JSON.stringify(sources), now, src.id],
      );
    }
    // Listed no longer, before its start: cancelled or no longer public. Its record is withdrawn.
    await c.query(
      `update ov.facts set status = 'unverified', note = $3
        where key like 'event.youtube:%' and status = 'verified' and sources->0->>'sourceId' = $1 and (value->>'startsAt')::timestamptz > $2 and not (value->>'videoId' = any($4::text[]))`,
      [src.id, now, `no longer scheduled on the channel at ${at}`, listed],
    );
    // Not refreshed for 30 days: the YouTube data it held is removed (the key stays so its history is auditable).
    await c.query(
      `update ov.facts set status = 'unverified', value = jsonb_build_object('videoId', value->>'videoId', 'removed', $3::text), note = $3
        where key like 'event.youtube:%' and sources->0->>'sourceId' = $1 and verified_at < $2 and not (value ? 'removed')`,
      [src.id, new Date(now.getTime() - YOUTUBE_DATA_REFRESH_DAYS * DAY), "YouTube data not refreshed within 30 days is not kept (Developer Policies III.E.4)"],
    );
  },
};

export const INTERNATIONAL_SIGNALS: SourceKindDef = {
  id: "international.signals", operation: null, needsAccount: false, extraction: "code",
  compute: async (c: C, src, now) => {
    // Home market: the country most of the window's country-tagged findings come from (Legiit's own data, never an
    // assumed country). Every other country with corroborated demand is an international opportunity. This source's
    // own conclusions are not evidence: counting them would let a country's opportunities make it the home market.
    const rows = (await c.query(
      `with w as (select * from ov.findings f where observed_at > $1 and meta->>'country' is not null and meta->>'country' <> 'unknown' and kind <> 'country_opportunity' and ${standsSql("f")}),
            home as (select meta->>'country' as country from w group by 1 order by count(*) desc, 1 limit 1)
       select id, kind, meta->>'country' as country, coalesce(source_id, url) as src, summary, quote, meta->>'buyerIntent' as intent
         from w where (kind = 'country_signal' or meta->>'country' is distinct from (select country from home)) order by observed_at, id`,
      [new Date(now.getTime() - 14 * DAY)],
    )).rows;
    // Demand means buyers: a buyer's own need, or search demand measured for the country. A page that merely comes
    // from the country (a partner programme, a resource list, a provider's site) is not demand from it, and neither
    // is a finding about selling on Legiit, however many there are, so a country whose only signal is seller
    // interest opens nothing (OD-09, OD-11).
    const byCountry = new Map<string, typeof rows>();
    for (const r of rows) {
      if (r.intent !== "buyer" && r.kind !== "country_signal") continue;
      if (findRecruitmentWording({ summary: r.summary, quote: r.quote }).length) continue;
      byCountry.set(r.country, [...(byCountry.get(r.country) ?? []), r]);
    }
    const week = Math.floor(now.getTime() / (7 * DAY));
    const out: FindingDraft[] = [];
    for (const [country, rs] of byCountry) {
      const sources = new Set(rs.map((r) => String(r.src))).size;
      // Evidence from two or more independent sources (the corroboration rule used for every recurring signal).
      if (sources < 2) continue;
      // The audience is what the findings show: buyers only when every counted finding was classed as a buyer's.
      const buyerIntent = rs.every((r) => r.intent === "buyer") ? "buyer" : "unknown";
      // The passage shown for the country is a buyer's own need where there is one, never a measurement's label.
      const buyers = rs.filter((r) => r.intent === "buyer");
      const quote = [...(buyers.length ? buyers : rs)].sort((a, b) => String(b.summary).localeCompare(String(a.summary)))[0]!.summary;
      out.push(f({ kind: "country_opportunity", summary: `Demand from ${country} seen in ${rs.length} findings across ${sources} sources`, quote: String(quote).slice(0, 300), url: "", observedAt: now, products: [], evidenceStrength: Math.min(0.9, 0.5 + sources * 0.1), freshHours: 24 * 14, meta: { country, findingIds: rs.map((r) => r.id), buyerIntent, evidenceRule: EVIDENCE_RULE }, dedupeKey: `${src.id}:${country}:${week}:r${EVIDENCE_RULE}` }));
    }
    return out;
  },
};

/** Words of somebody who wants the work done for them. */
const WANTS_TO_BUY = /\b(?:buy(?:ing)?|hir(?:e|ing)|order|purchas(?:e|ing)|pric(?:e|es|ing)|costs?|rates?|quotes?|services?|agenc(?:y|ies)|compan(?:y|ies)|freelancers?|experts?|specialists?|consultants?|affordable|cheap(?:est)?|outsourc\w*|packages?|providers?|best)\b/i;
/** Words of somebody who wants work, wants to learn, or wants something for nothing: not a buyer. */
const NOT_BUYING = /\b(?:jobs?|careers?|salar(?:y|ies)|earn\w*|money|become|courses?|training|certificat\w*|free|log ?in|sign ?(?:in|up)|templates?|generators?|tools?|apps?|software|sell(?:ing|ers?)?|reddit)\b/i;
/** Legiit's own name and the ways people misspell it. */
const OWN_NAME = /\bl[aei]g+[il]*t+\b/i;

export interface SearchSeen { query: string; impressions: number; position: number; page: string; observedAt: string }

/**
 * Articles worth writing, from what buyers type into Google where Legiit is shown past the first page (D-109): one per
 * service Legiit has a category for, the most shown first. Left out: searches by people who are not buying, searches
 * for Legiit itself, and any service search an existing post already answers (the post is the page Google shows for it,
 * or its title is on the same service and on buying it). Existing posts are never touched by this.
 */
export function searchGaps(seen: SearchSeen[], services: ServicePage[], posts: Array<{ title: string; url: string }>): Array<{ service: ServicePage; searches: SearchSeen[]; impressions: number }> {
  const out = new Map<string, { service: ServicePage; searches: SearchSeen[]; impressions: number }>();
  if (!services.length) return [];
  const titles = posts.filter((p) => WANTS_TO_BUY.test(p.title)).map((p) => new Set(serviceWords(p.title)));
  for (const s of seen) {
    if (!WANTS_TO_BUY.test(s.query) || NOT_BUYING.test(s.query) || OWN_NAME.test(s.query) || findRecruitmentWording({ query: s.query }).length) continue;
    if (/\/blog\//.test(s.page)) continue;
    const m = matchService(services, s.query);
    if (m.basis !== "category" || !m.category || /\/categories\/freelancing\b/.test(m.category.url)) continue;
    const words = serviceWords(s.query);
    if (!words.length || titles.some((t) => words.every((w) => t.has(w)))) continue;
    const g = out.get(m.category.url) ?? { service: m.category, searches: [], impressions: 0 };
    g.searches.push(s);
    g.impressions += s.impressions;
    out.set(m.category.url, g);
  }
  return [...out.values()].map((g) => ({ ...g, searches: g.searches.sort((a, b) => b.impressions - a.impressions) })).sort((a, b) => b.impressions - a.impressions);
}

/** The searches of the last reading as article gaps. The most shown service has the strongest evidence. */
async function searchGapFindings(c: C, srcId: string, existing: Array<{ title: string | null; url: string | null }>, now: Date): Promise<FindingDraft[]> {
  const seen = (await c.query(
    `select distinct on (s.payload->>'text') s.payload->>'text' as query, (s.payload->'metrics'->>'impressions')::float as impressions, (s.payload->'metrics'->>'position')::float as position, s.payload->>'url' as page, s.observed_at
       from ov.signals s join ov.sources so on so.id = s.source_id
      where so.kind = 'gsc.pages' and s.payload->>'kind' = 'search_demand' and s.observed_at > $1 order by s.payload->>'text', s.observed_at desc`, [new Date(now.getTime() - 35 * DAY)],
  )).rows.map((r) => ({ query: String(r.query), impressions: Number(r.impressions), position: Number(r.position), page: String(r.page), observedAt: new Date(r.observed_at).toISOString() }));
  if (!seen.length) return [];
  const services = (await c.query(`select value from ov.facts where status = 'verified' and key like 'category:%' and value->>'url' is not null and value->>'name' is not null order by key`)).rows
    .map((r) => ({ name: String(r.value.name), url: String(r.value.url), level: String(r.value.level ?? "category") }));
  const gaps = searchGaps(seen, services, existing.filter((e) => e.title && e.url).map((e) => ({ title: String(e.title), url: String(e.url) })));
  return gaps.map((g, i) => {
    const lead = g.searches[0]!;
    const list = g.searches.slice(0, 5).map((s) => `"${s.query}" (shown ${Math.round(s.impressions)} times, around position ${Math.round(s.position)})`).join("; ");
    return f({
      kind: "content_gap", summary: `Buyers search Google for "${lead.query}" and Legiit is not on the first page`, quote: list.slice(0, 300), url: g.service.url, observedAt: lead.observedAt, products: ["marketplace"],
      evidenceStrength: Math.round((0.9 - (0.3 * i) / gaps.length) * 100) / 100, freshHours: 24 * 30,
      meta: { topic: lead.query, searches: g.searches.slice(0, 10).map(({ query, impressions, position }) => ({ query, impressions, position })), impressions: g.impressions, existingUrl: null, existingTitle: null, buyerIntent: "buyer", service: g.service.name },
      dedupeKey: `${srcId}:search:${new URL(g.service.url).pathname}`,
    });
  });
}

export const EDITORIAL_GAPS: SourceKindDef = {
  id: "editorial.gaps", operation: null, needsAccount: false, extraction: "code",
  compute: async (c: C, src, now) => {
    const rows = (await c.query(
      `select lower(regexp_replace(f.summary, '[^a-zA-Z0-9 ]', '', 'g')) as topic, count(distinct coalesce(f.source_id, f.url))::int sources,
              coalesce(array_agg(distinct p) filter (where p is not null), '{}') prods, max(f.quote) quote, max(f.url) url,
              coalesce(array_agg(distinct f.meta->>'buyerIntent') filter (where f.meta->>'buyerIntent' in ('buyer', 'not_buyer')), '{}') intents,
              coalesce(array_agg(distinct f.meta->>'service') filter (where coalesce(f.meta->>'service', '') <> ''), '{}') services
         from ov.findings f left join lateral unnest(f.products) p on true
        where f.kind in ('question', 'demand', 'complaint', 'comparison') and f.observed_at > $1 and ${standsSql("f")}
        group by 1 having count(distinct coalesce(f.source_id, f.url)) >= 2`,
      [new Date(now.getTime() - 30 * DAY)],
    )).rows;
    // Until the published blog has been read once, a question an existing post already answers cannot be told from
    // a gap: wait for that read rather than open a duplicate article.
    const unread = (await c.query(`select 1 from ov.sources where kind = 'blog.inventory' and active and last_run_at is null limit 1`)).rows.length > 0;
    if (unread) return [];
    const existing = (await c.query(`select payload->>'text' as title, payload->>'url' as url from ov.signals s join ov.sources so on so.id = s.source_id where so.kind = 'blog.inventory'`)).rows;
    const asked = rows.map((r) => {
      const words = String(r.topic).split(/\s+/).filter((w) => w.length > 3);
      const match = existing.find((e) => words.filter((w) => String(e.title ?? "").toLowerCase().includes(w)).length >= Math.max(2, Math.ceil(words.length * 0.6)));
      // Audience fit comes from the people asking, as their findings classed them: buyers, not buyers, or (mixed or
      // unclassed) unknown, which stays unknown (OD-08).
      const intents = (r.intents ?? []) as string[];
      const buyerIntent = intents.length === 1 ? intents[0] : "unknown";
      // The service the questions name, when they all name the same one, so the article links that service's page
      // rather than the product's general page; questions naming different services (or none) name none.
      const services = (r.services ?? []) as string[];
      const service = services.length === 1 ? services[0] : null;
      return f({ kind: match ? "refresh_candidate" : "content_gap", summary: match ? `Recurring question already covered by ${match.url}: ${r.topic}` : `Recurring question with no article: ${r.topic}`, quote: String(r.quote).slice(0, 300), url: match?.url ?? r.url, observedAt: now, products: (r.prods ?? []) as string[], evidenceStrength: Math.min(0.9, 0.5 + r.sources * 0.1), freshHours: 24 * 30, meta: { topic: r.topic, sources: r.sources, existingUrl: match?.url ?? null, existingTitle: match?.title ?? null, buyerIntent, service }, dedupeKey: `${src.id}:${r.topic.slice(0, 120)}` });
    });
    return [...asked, ...(await searchGapFindings(c, src.id, existing, now))];
  },
};

/** A buyer who asks, in their own words, for software to run an agency's client work. */
const ASKS_AGENCY_SOFTWARE = /\b(agency (software|crm|dashboard|tools?)|client portal|white[- ]label)\b/i;

/**
 * What a buyer's finding asks for, as the topic of an original post: help with a service (the marketplace), knowing
 * what the business should work on next (Command Center) or a list of leads (Legiit Leads). The product decides, never
 * a word in the text: a web design agency that wants agency software is not hiring for web design. Null: no single
 * need is named.
 *
 * Command Center has one need (its key keeps its first name, from when the product was taken for agency software; it
 * is internal and never shown). The post's topic is the question the buyer put: what to work on next, which is what
 * the product's own pages say it answers, or what to check in agency software where that is what they asked for.
 */
export function needOf(r: Pick<FindingRow, "products" | "quote" | "summary" | "meta">): { key: string; angle: string; service: string | null } | null {
  const products = productsFrom(r);
  const service = String(r.meta?.service ?? "").trim().toLowerCase();
  if (products.includes("marketplace")) return service ? { key: `service:${service}`, angle: `What to settle before hiring someone for ${service}`, service } : null;
  if (products.includes("command_center")) {
    const agency = ASKS_AGENCY_SOFTWARE.test(`${r.quote ?? ""} ${r.summary ?? ""}`);
    return { key: "agency_software", angle: agency ? "What to check before choosing agency software" : "How to decide what your business should work on next", service: null };
  }
  if (products.includes("legiit_leads")) return { key: "leads", angle: "What to check before buying a list of leads", service: null };
  return !products.length && service ? { key: `service:${service}`, angle: `What to settle before hiring someone for ${service}`, service } : null;
}

/** The evidence window of a need: what buyers asked in this long, and how long one need is not raised again. */
const NEED_DAYS = 30;

/**
 * Family 09's own evidence for an original post: a need at least two different buyers voiced in the last 30 days (each
 * at its own address), or a buyer question an answer engine answered with competitors and without Legiit. A need or
 * question is raised once per window, so the same conversations never justify a second post. How many buyers asked is
 * evidence (meta), never part of the public angle; what sellers ask or offer is never counted (OD-09).
 */
export const SOCIAL_NEEDS: SourceKindDef = {
  id: "social.needs", operation: null, needsAccount: false, extraction: "code",
  compute: async (c: C, _src, now) => {
    const since = new Date(now.getTime() - NEED_DAYS * DAY);
    const rows = (await c.query(
      `select summary, quote, url, products, meta, evidence_strength::float as strength
         from ov.findings f
        where kind in ('question', 'demand', 'complaint', 'request') and meta->>'buyerIntent' = 'buyer' and observed_at > $1
          and ${standsSql("f")} and ${currentSql("f")}
        order by evidence_strength desc, observed_at desc, id`,
      [since],
    )).rows.filter((r) => findRecruitmentWording({ summary: r.summary, quote: r.quote }).length === 0);
    const raised = new Set<string>((await c.query(`select meta->>'need' as need from ov.findings where kind in ('recurring_need', 'unanswered_question') and observed_at > $1`, [since])).rows.map((r) => String(r.need)));
    const day = now.toISOString().slice(0, 10);
    const needs = new Map<string, { angle: string; service: string | null; asked: typeof rows }>();
    for (const r of rows) {
      const n = needOf(r as FindingRow);
      if (!n) continue;
      const known = needs.get(n.key);
      if (known) known.asked.push(r);
      else needs.set(n.key, { angle: n.angle, service: n.service, asked: [r] });
    }
    const out: FindingDraft[] = [];
    for (const [key, { angle, service, asked }] of needs) {
      const urls = [...new Set(asked.map((r) => String(r.url)))];
      // Two people, not two posts: somebody who asks twice is still one buyer (D-118).
      if (new Set(urls.map(writerOf)).size < 2 || raised.has(key)) continue;
      const best = asked[0]!;
      out.push(f({ kind: "recurring_need", summary: angle, quote: String(best.quote).slice(0, 300), url: String(best.url), observedAt: now, products: [...new Set(asked.flatMap((r) => (r.products ?? []) as string[]))], evidenceStrength: Math.min(0.95, Number(best.strength) + 0.1 * (urls.length - 1)), freshHours: 24 * 14, meta: { buyerIntent: "buyer", need: key, service, buyers: urls.length, sources: urls.slice(0, 5) }, dedupeKey: `need:${key}:${day}` }));
    }
    for (const q of (await c.query(`select id, quote, url, products, evidence_strength::float as strength, meta from ov.findings where kind = 'ai_competitor_only' and observed_at > $1 order by observed_at, id`, [since])).rows) {
      const question = String(q.meta?.question ?? "").trim();
      const key = `question:${question.toLowerCase()}`;
      if (!question || raised.has(key) || findRecruitmentWording({ question }).length) continue;
      raised.add(key);
      out.push(f({ kind: "unanswered_question", summary: `Answer a question buyers put to AI assistants: ${question}`, quote: String(q.quote).slice(0, 300), url: String(q.url ?? ""), observedAt: now, products: (q.products ?? []) as string[], evidenceStrength: Number(q.strength), freshHours: 24 * 14, meta: { buyerIntent: q.meta?.buyerIntent ?? "buyer", need: key, service: q.meta?.service ?? null, question }, dedupeKey: `${key}:${day}` }));
    }
    return out;
  },
};

export const COMPUTABLE_QUESTIONS: SourceKindDef = {
  id: "tools.computable", operation: null, needsAccount: false, extraction: "code",
  compute: async (c: C, src, now) => {
    const rows = (await c.query(`select id, summary, quote, url, products, meta->>'buyerIntent' as intent from ov.findings f where kind in ('question', 'demand') and observed_at > $1 and ${standsSql("f")} and (summary ~* '(how much|cost|price|pricing|budget|rate)' or quote ~* '(how much does|what does .* cost|what should i pay)') order by observed_at, id`, [new Date(now.getTime() - 30 * DAY)])).rows;
    // What buying SEO work costs, asked by people who are not known to be anything but buyers. A question about what
    // a seller can earn on Legiit is never buyer demand for this tool, however often it is asked (OD-09, OD-11); the
    // extractor's "not a buyer" stays out too.
    const seo = rows.filter((r) => /\b(seo|backlink|link building|content|outsourc)/i.test(`${r.summary} ${r.quote}`) && r.intent !== "not_buyer" && findRecruitmentWording({ summary: r.summary, quote: r.quote }).length === 0);
    if (seo.length < 2) return [];
    // The audience is what the questions show: buyers only when every counted question was classed as a buyer's.
    const buyerIntent = seo.every((r) => r.intent === "buyer") ? "buyer" : "unknown";
    return [f({ kind: "computable_question", summary: "Buyers keep asking what outsourcing SEO work costs", quote: String(seo[0].quote).slice(0, 300), url: seo[0].url, observedAt: now, products: ["marketplace"], evidenceStrength: Math.min(0.9, 0.5 + seo.length * 0.05), freshHours: 24 * 30, meta: { tool: "seo_outsourcing_cost", findingIds: seo.map((r) => r.id), buyerIntent }, dedupeKey: `${src.id}:seo_outsourcing_cost` })];
  },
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
