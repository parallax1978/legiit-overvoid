/**
 * The 22 marketing families: what each reads to measure and to find faults on Legiit's own pages, and the checks its
 * finished work must pass. What to make is decided by the agents (src/agents), never here.
 */
import { type Product } from "../core/types";
import type { AssetDraftContent, Defect, FamilyContext, FamilyModule, FindingRow, OpportunityDraft, OpportunityRow, TicketDraft, WorkOrderDraft } from "./types";
import { destinationFor, networkDefects, productsFrom, serviceDestination } from "./kit";
import * as S from "./sources";
import { brandDefects } from "./claims";
import { isLoginGatedToolsUrl } from "../site/calculator";

const by = (fs: FindingRow[], ...kinds: string[]) => fs.filter((f) => kinds.some((k) => (k.endsWith("*") ? f.kind.startsWith(k.slice(0, -1)) : f.kind === k)));
const isBlog = (url: string) => /\/blog\//.test(url);
const ticket = (f: FindingRow, kind: string, detail: Record<string, unknown> = {}): TicketDraft => ({ url: f.url || "n/a", kind, detail: { summary: f.summary, quote: f.quote, ...detail }, dedupeKey: `${kind}:${f.url}:${f.kind}` });
const validate = (c: AssetDraftContent, wo: WorkOrderDraft, facts: ReadonlyMap<string, unknown>): Defect[] => [...networkDefects(c, wo), ...brandDefects(c, facts)];

function fam(m: Omit<FamilyModule, "validate"> & { validate?: FamilyModule["validate"] }): FamilyModule {
  return { validate, ...m };
}

/** When it acts: its channel lead works out the biggest opportunity from the strategy, the results and its research. */
const CHOSEN = ["the marketing lead or a channel lead chooses it"];

// 01 ---------------------------------------------------------------------------------------------
const F01 = fam({
  id: "01-virtual-cmo", name: "Virtual CMO",
  sourceKinds: [S.RESULTS_REVIEW],
  triggers: CHOSEN,
  successEvent: "a strategy every channel works from, changed when the results say to",
});

// 02 ---------------------------------------------------------------------------------------------
const F02 = fam({
  id: "02-research-listening", name: "Research and listening",
  sourceKinds: [],
  triggers: CHOSEN,
  successEvent: "a finding is used by a work order inside its freshness window",
});

// 03 ---------------------------------------------------------------------------------------------
// A kit for one service or subcategory links to that page only, once it renders with services listed; the product's
// general page is no stand-in for it. Without that page the item is reported as a ticket, not promoted.
const kitDestination = (ctx: FamilyContext, f: FindingRow): string | null => (f.meta?.service ? serviceDestination(ctx, String(f.meta.service)) : destinationFor(ctx, productsFrom(f), null));
const F03 = fam({
  id: "03-product-marketing", name: "Product marketing",
  sourceKinds: [S.LEGIIT_SITEMAP],
  triggers: ["a new subcategory", "a supply shift", "a price change", "a claim conflict", "demand without supply", "evidence for a single service"],
  successEvent: "a kit is used in a verified delivery and its destination passes the inventory check",
  tickets: (ctx, fs) => [
    ...by(fs, "new_subcategory").filter((f) => f.meta?.thin === true).map((f) => ticket(f, "thin_subcategory")),
    ...by(fs, "new_subcategory", "new_service", "single_service_demand").filter((f) => f.meta?.thin !== true && !!f.meta?.service && !kitDestination(ctx, f)).map((f) => ticket(f, "unverified_destination", { note: "not promoted until its own page renders with services listed" })),
    ...by(fs, "demand_without_supply").map((f) => ticket(f, "demand_without_supply", { note: "reported to Legiit; never answered by recruiting sellers" })),
  ],
});

// 04 ---------------------------------------------------------------------------------------------
const F04 = fam({
  id: "04-seo", name: "SEO",
  sourceKinds: [S.GSC_PAGES, S.BING_QUERIES, S.LEGIIT_RENDER, S.BLOG_INVENTORY],
  triggers: ["a crawl cursor", "a search-data change", "a sitemap difference", "a site release marker"],
  successEvent: "new supporting content is live, or an approved fix is confirmed by a recrawl; later the page beats its prior period and a control group",
  tickets: (_ctx, fs) => [...by(fs, "site_issue:*").map((f) => ticket(f, f.kind.replace("site_issue:", ""))), ...by(fs, "page_losing_clicks", "low_ctr").filter((f) => !isBlog(f.url)).map((f) => ticket(f, `seo_${f.kind}`))],
});

// 05 ---------------------------------------------------------------------------------------------
const F05 = fam({
  id: "05-ai-search", name: "AI search",
  sourceKinds: [],
  triggers: CHOSEN,
  successEvent: "citation state changes on retest; AI-referred sessions reach the page",
  tickets: (_ctx, fs) => [...by(fs, "ai_wrong_fact").filter((f) => !f.meta?.correctionUrl || !isBlog(String(f.meta.correctionUrl))).map((f) => ticket(f, "ai_wrong_fact", { key: f.meta?.key, stated: f.meta?.stated, verified: f.meta?.verified })), ...by(fs, "llms_txt_drift").map((f) => ticket(f, "llms_txt"))],
});

// 06 ---------------------------------------------------------------------------------------------
const F06 = fam({
  id: "06-editorial", name: "Editorial",
  sourceKinds: [],
  triggers: CHOSEN,
  successEvent: "a new article's public URL serves the expected canonical and body; an approved refresh is live",
});

const isToolsPage = isLoginGatedToolsUrl;
const F07 = fam({
  id: "07-free-tools", name: "Free tools",
  sourceKinds: [S.TOOL_PRICES],
  triggers: CHOSEN,
  successEvent: "the tool is live and its first verified use events arrive",
  validate: (c, wo, facts) => {
    const d = validate(c, wo, facts);
    if (/legiit\.com\/tools\b/i.test(c.text) || c.links.some(isToolsPage)) d.push({ code: "login_gated_link", detail: "no link to the login-gated /tools" });
    return d;
  },
});

// 08 ---------------------------------------------------------------------------------------------
/**
 * A healthy directory destination with the same intent as one that stopped being healthy: the same product and
 * destination group, a buyer or neutral class, a different URL, never /tools. None: a ticket, no change.
 */
function replacementFor(ctx: FamilyContext, f: FindingRow): string | null {
  const product = f.meta?.product;
  const old = S.destinationBase(String(f.meta?.oldUrl ?? ""));
  if (!product) return null;
  return ctx.destinations.find((d) => d.status === "healthy" && (d.destinationClass === "buyer" || d.destinationClass === "neutral") && d.product === product && d.group === f.meta?.group && S.destinationBase(d.url) !== old && !isToolsPage(d.url))?.url ?? null;
}

const F08 = fam({
  id: "08-landing-measurement", name: "Landing pages and measurement",
  sourceKinds: [S.OPS_HEALTH, S.SITE_PAGES],
  triggers: ["preflight before every linked send", "a destination change", "tracking loss", "a live page's destination stops being healthy", "a page's own traffic supports a variant test", "a live variant underperforms its control"],
  successEvent: "a new page is live at the expected version; an approved variant is live; a difference reaches the sample its own traffic requires",
  tickets: (ctx, fs) => [
    ...by(fs, "destination_failing", "tracking_loss").map((f) => ticket(f, f.kind)),
    ...by(fs, "site_destination_unhealthy", "site_redirect_unhealthy").filter((f) => !replacementFor(ctx, f)).map((f) => ticket(f, "site_destination_without_replacement", { oldUrl: f.meta?.oldUrl, product: f.meta?.product ?? null })),
  ],
});

// 09 ---------------------------------------------------------------------------------------------
const F09 = fam({
  id: "09-organic-social", name: "Organic social",
  sourceKinds: [],
  triggers: CHOSEN,
  successEvent: "post id and public permalink",
});

// 10 ---------------------------------------------------------------------------------------------
const F10 = fam({
  id: "10-video-podcasts", name: "YouTube, podcasts and video",
  sourceKinds: [S.YOUTUBE_OWN],
  triggers: CHOSEN,
  successEvent: "a new video is public and processed; an approved metadata change is read back",
});

// 11 ---------------------------------------------------------------------------------------------
/**
 * Family 11 opens no opportunities of its own: it runs inside every family's production. A creative dependency is a
 * work order whose operation needs an image or video (src/media/pipeline.ts, rendered at the size the platform
 * requires); a brand-kit change is read at every render (src/media/brand.ts); template fatigue is the layout
 * experiment (src/engine/pipeline/variants.ts, judged by learning); and the claims checks (./claims.ts) read every
 * field of every creative, including the text drawn on an image, where a blocked claim goes back to the designer.
 */
const F11 = fam({
  id: "11-brand-creative", name: "Brand and creative",
  sourceKinds: [],
  triggers: CHOSEN,
  successEvent: "the asset passes validators and is used in a verified send",
});

// 12 ---------------------------------------------------------------------------------------------
const F12 = fam({
  id: "12-community", name: "Community",
  sourceKinds: [S.DISCOURSE_TOPICS],
  triggers: CHOSEN,
  successEvent: "an approved reply is posted and is still up after the community's usual moderation time",
  tickets: (_ctx, fs) => fs.filter((f) => ["support", "refund", "dispute", "selling_question"].includes(f.kind)).map((f) => ticket(f, "support_routing", { note: "routed to staff; no marketing reply" })),
  // Every community answer carries its affiliation disclosure; where the community bans promotion it carries no link.
  validate: (c, wo, facts) => [
    ...validate(c, wo, facts),
    ...(wo.meta?.disclose === true && !/^Disclosure: /m.test(c.text) ? [{ code: "disclosure_missing", detail: "a community answer states its affiliation with Legiit" }] : []),
    ...(wo.meta?.noPromotion === true && /\bhttps?:\/\/|\bwww\./i.test(c.text) ? [{ code: "link_in_no_promotion_community", detail: "this community bans promotion: the answer carries no link" }] : []),
  ],
});

// 13 ---------------------------------------------------------------------------------------------
const F13 = fam({
  id: "13-paid", name: "Paid",
  sourceKinds: [],
  triggers: CHOSEN,
  successEvent: "the approved run delivered inside its cap and dates, spend reconciled",
  validate: (c, wo, facts) => {
    const d = validate(c, wo, facts);
    if (!c.title) d.push({ code: "no_headline", detail: "an ad needs a headline" });
    if (!wo.destinationUrl) d.push({ code: "no_destination", detail: "a paid test needs a verified buyer destination" });
    return d;
  },
});

// 14 ---------------------------------------------------------------------------------------------
const F14 = fam({
  id: "14-email", name: "Email",
  sourceKinds: [],
  triggers: CHOSEN,
  successEvent: "provider message id, sent status, complaints inside the provider's threshold",
  // An expired coupon is removed before sending by the offer check every creative passes (claims.ts offerDefects).
  validate,
});

function outreachFamily(id: "15-outreach" | "16-digital-pr" | "17-partnerships", name: string, successEvent: string): FamilyModule {
  return fam({ id, name, sourceKinds: [], triggers: CHOSEN, successEvent });
}
const F15 = outreachFamily("15-outreach", "Outreach", "the placement is fetched and the mention or link found");
const F16 = outreachFamily("16-digital-pr", "Digital PR", "an earned placement is live; a pitch never counts");
const F17 = outreachFamily("17-partnerships", "Partnerships", "the partner asset or listing is live");

// 19 ---------------------------------------------------------------------------------------------
/**
 * 19: creators. Candidates are creators whose videos answer the buyer questions Legiit listens for (sources.ts
 * YOUTUBE_CREATORS), each judged on audience overlap, fit, quality and cost together from their own words and numbers.
 * Size is not a component: a small channel whose audience is Legiit's buyers can qualify, and a large channel whose
 * audience is not is declined at selection with its reasons recorded.
 * - The first pitch proposes an unpaid mention and commits nothing; it asks, in a line written in code, that any
 *   mention be disclosed (produce.ts). It sends on its own like any cold pitch; follow-ups go to non-responders.
 * - Every reply is drafted and held for review A. A quoted fee stops the sequence, holds the neutral acknowledgement
 *   and opens a proposal that needs a purchase approval. An unpaid collaboration proceeds through approved replies.
 * - Success is the creator's content live with the mention and a disclosure (outreach-results.ts: disclosure_found).
 * - What the creator's channel teaches is part of the angle, so a channel that teaches people to start freelancing or
 *   selling is retired at the intake seller gate; one that teaches buyers how to hire stays eligible.
 */
const OFFERS_PAYMENT = /\b(?:we(?:'|\u2019)?ll\s+pay|we\s+(?:will|can|would)\s+pay|(?:paid|sponsored)\s+(?:collab\w*|partnership|sponsorship|placement|mention)|our\s+budget|compensat\w+|a\s+fee\s+of|commission\s+of)\b|\$\s?\d/i;
const F19 = fam({
  id: "19-creators", name: "Creators",
  sourceKinds: [],
  triggers: CHOSEN,
  successEvent: "creator content live with disclosure",
  // A pitch offers no payment: money is committed only through a proposal and its purchase approval.
  validate: (c, wo, facts) => {
    const d = validate(c, wo, facts);
    const pay = OFFERS_PAYMENT.exec(c.text);
    if (pay) d.push({ code: "offers_payment", detail: `"${pay[0]}": the pitch proposes an unpaid mention; any payment needs its own proposal and approval` });
    return d;
  },
});

// 18 ---------------------------------------------------------------------------------------------
/**
 * 18: existing sellers and affiliates send buyers to existing services (OD-12). Evidence is Legiit's catalog feed, the
 * first-party record (sources.ts LEGIIT_CATALOG): a verified existing seller who lists an audience gets a share pack
 * for one of their own live services.
 * - Seller-only work: it goes only to that seller, whose status the audience and send gates read again from the
 *   first-party record (seller-status.ts); a seller the record does not show as verified gets nothing, and the pack is
 *   never sent to anyone else.
 * - The link is the seller's own: that service page with their referral parameter. It enters the directory and is
 *   used only once it renders healthy as a buyer page with the parameter intact through every redirect (ops.ts); no
 *   other page stands in for it.
 * - No custom rate is offered, and no pack invites anyone to sell (the seller rule's gates read the finished pack).
 * - A pack the seller asks for in a reply is a requested item, held for review A like any other.
 */
const F18 = fam({
  id: "18-affiliate-existing-sellers", name: "Affiliate and existing sellers",
  sourceKinds: [],
  triggers: CHOSEN,
  successEvent: "a partner placement that sends buyers to an existing service, with attribution intact",
  validate: (c, wo, facts) => {
    const d = validate(c, wo, facts);
    const rate = /\b(?:custom|special|higher|better|bonus|increased) (?:commission|rate|payout)s?\b/i.exec(c.text);
    if (rate) d.push({ code: "custom_rate", detail: `"${rate[0]}": no custom rate is offered; the programme's published terms apply` });
    return d;
  },
});

// 20 ---------------------------------------------------------------------------------------------
/**
 * 20: events. Two kinds of work.
 * - Invitations for a verified event record (sources.ts EVENTS_VERIFIED: a verified `event.*` fact, never a rumour or
 *   a trend finding). Each milestone (announce, reminder, replay) is due when the `events.milestones` operating choice
 *   says and stays open until its window closes; the send time inside it comes from the audience's own active hours
 *   (timing.ts). The link is the event's own page and nothing else: it enters the directory unrendered and is used only
 *   once its rendered check passes (a page that recruits sellers never does). Each invitation carries a QR code for
 *   its short link (links.ts).
 * - A speaking pitch for Chris to an event that publicly invites speakers (sources.ts EVENT_SPEAKING). It proposes him,
 *   so he approves the exact pitch and its named recipients together (rule C), whatever reviews A and B are. Nothing
 *   accepts, schedules or commits him: wording that would is refused by code (approvals.ts detectCommitsChris).
 */
const F20 = fam({
  id: "20-events", name: "Events",
  sourceKinds: [],
  triggers: CHOSEN,
  successEvent: "invitations delivered, replay clips published",
});

const F21 = fam({
  id: "21-international-experiments", name: "International and experiments",
  sourceKinds: [],
  triggers: CHOSEN,
  successEvent: "the trial reaches a decision at the sample its own data requires",
});

// 22 ---------------------------------------------------------------------------------------------
const F22 = fam({
  id: "22-operations-qa", name: "Operations, analytics and QA",
  sourceKinds: [S.OPS_HEALTH],
  triggers: ["every event", "every send", "health probes", "anomalies"],
  successEvent: "arithmetic invariants hold and coverage is reported",
  tickets: (_ctx, fs) => by(fs, "destination_failing", "tracking_loss").map((f) => ticket(f, f.kind)),
});

export const FAMILIES: readonly FamilyModule[] = [F01, F02, F03, F04, F05, F06, F07, F08, F09, F10, F11, F12, F13, F14, F15, F16, F17, F18, F19, F20, F21, F22];

export type { FamilyContext, OpportunityDraft, OpportunityRow, Product };