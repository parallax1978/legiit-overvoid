/**
 * Shared tools for the 22 lead modules: turning findings into evidence-bearing opportunities, planning work only on
 * granted operations, choosing a verified destination, and network validators. Families add their own sources,
 * triggers and checks on top. Nothing here decides priorities (the engine applies Chris's priorities) or the seller
 * rule (enforced by code gates in the engine); these helpers only describe the work.
 */
import { createHash } from "node:crypto";
import type { ActionKind, ChannelId, Product } from "../core/types";
import { findRecruitmentWording, type AudienceIntent, type Objective } from "../core/policy/seller-rule";
import { exclusionHits, parseExclusions } from "../core/policy/exclusions";
import { statedDeadline } from "../core/stated-deadline";
import { matchService, productDoes, tradesInAccess } from "./service-match";
import { olderNote, type Freshness, type SourceDates } from "./evidence";
import type { AssetDraftContent, Defect, FamilyContext, FamilyId, FindingRow, GrantedOperation, OpportunityDraft, OpportunityRow, WorkKind, WorkOrderDraft } from "./types";
import { campaignForm, isCampaignPiece } from "./campaign-forms";
import { DEMAND_SIGNALS } from "./qualify";

const HOUR = 3600_000;
/** Time given to the first render of a newly added service page before the work that wants it is planned: two of the
 * scheduler's five-minute pulses, one to start the check and one to finish it. */
const SERVICE_PAGE_CHECK_MS = 10 * 60_000;

export const SOCIAL: ChannelId[] = ["x", "linkedin", "facebook", "instagram", "threads", "bluesky", "tiktok", "pinterest"];

/**
 * What a private preview of ordinary work may be written for while no account may publish it: an article for the blog,
 * and a post for a network whose finished form is text. Only networks Legiit uses are listed, and none the owner has
 * not asked for: no Bluesky (Chris, 2026-12-22: Legiit has no account there) and none of Meta's (Chris, 2026-12-25).
 * Among these, a channel Legiit already has an account on comes first: that work needs a permission, not a new account.
 */
const PREVIEW_OPERATIONS: Array<{ channel: ChannelId; operation: string }> = [
  { channel: "legiit_blog", operation: "blog.posts.create" },
  { channel: "x", operation: "x.posts.create" },
  { channel: "linkedin", operation: "linkedin.org.posts.create" },
];

/** Last in the order: a page or free tool for Overvoid's own site, for work that is planned for nowhere else (D-107). */
const SITE_PREVIEW: { channel: ChannelId; operation: string } = { channel: "overvoid_site", operation: "site.pages.publish" };

/**
 * A campaign's piece, planned on exactly the operation its form and channel name (campaign-forms.ts), with the action
 * kind that operation carries (an email to the list is a newsletter, not a post). A form or channel outside that table
 * plans nothing: the campaign names the work as an assignment for people instead.
 */
export function planCampaignPiece(ctx: FamilyContext, opp: OpportunityRow): WorkOrderDraft[] {
  const f = campaignForm(opp.meta?.form, opp.channel);
  if (!f) return [];
  return planOn(ctx, opp, { channels: [f.channel], actionKind: f.kind, metrics: f.metrics, onePerChannel: false, ...(f.kind === "newsletter" ? { segment: String(opp.meta?.segment ?? "all") } : {}), meta: { campaignPiece: true } })
    .filter((w) => w.operation === f.operation)
    .slice(0, 1)
    .map((w) => ({ ...w, form: f.form }));
}

/**
 * Whether an opportunity rests on one person's own discussion somewhere else: a request, a problem or a question that
 * a single writer posted. That is a conversation with them, not a subject for a broadcast: the right response is a
 * reply where an account may reply, and otherwise it is evidence for the strategy (D-074).
 */
export function oneDiscussion(findings: ReadonlyArray<Pick<FindingRow, "url" | "meta">>): boolean {
  if (findings.length !== 1) return false;
  const f = findings[0]!;
  const signal = f.meta?.signal;
  if (typeof signal !== "string" || !(DEMAND_SIGNALS as readonly string[]).includes(signal)) return false;
  let host = "";
  try {
    host = new URL(String(f.url ?? "")).hostname.toLowerCase();
  } catch {
    return false;
  }
  return !!host && !/(^|\.)legiit(leads)?\.com$/.test(host);
}

/**
 * What the family would make of this opportunity if an account were allowed to publish it: one draft for one channel,
 * naming no account. Only original work, only for the Legiit identity, only when no granted account can carry it, and
 * only with the same destination rules as real work (none healthy: no preview). Null when there is nothing to show.
 *
 * A campaign's piece is previewed in its own form on its own channel. For other work, `connected` lists the channels
 * Legiit has an account on, which come first.
 */
export function planPreview(plan: (ctx: FamilyContext, opp: OpportunityRow) => WorkOrderDraft[], ctx: FamilyContext, opp: OpportunityRow, connected: ReadonlyArray<ChannelId> = []): WorkOrderDraft | null {
  const email = opp.work_kind === "newsletter" || opp.work_kind === "return_campaign";
  const pitch = opp.work_kind === "cold_outreach";
  if ((opp.work_kind !== "original" && !email && !pitch) || opp.account_id || opp.meta?.identity === "chris_personal") return null;
  if (isCampaignPiece(opp.meta)) {
    const f = campaignForm(opp.meta?.form, opp.channel);
    if (!f) return null;
    const pretend: GrantedOperation[] = [{ accountId: `preview:${f.channel}`, identity: "legiit", channel: f.channel, operation: f.operation, status: "preview" }];
    const d = planCampaignPiece({ ...ctx, granted: pretend, poorFit: [] }, opp).filter((x) => !x.recipients?.length && !x.liveTarget && !x.audience.sellerOnly)[0];
    // A preview is never sendable work, so it is stored as original writing whatever its form (the database allows a
    // preview no other kind); its form says what it is, and on a granted account the piece is planned afresh.
    return d ? { ...d, accountId: null, actionKind: "original" } : null;
  }
  if (email) {
    // An email to Legiit's own list is written before anyone allows it to be sent, so there is something to read when
    // that permission is asked for (D-106). Stored as original writing, like a campaign's email.
    const f = campaignForm("newsletter", "email")!;
    const pretend: GrantedOperation[] = [{ accountId: "preview:email", identity: "legiit", channel: f.channel, operation: f.operation, status: "preview" }];
    const d = plan({ ...ctx, granted: pretend, poorFit: [] }, { ...opp, meta: { ...opp.meta, audienceAccount: null } }).filter((x) => x.operation === f.operation && !x.recipients?.length && !x.liveTarget && !x.audience.sellerOnly && x.destinationUrl)[0];
    return d ? { ...d, accountId: null, actionKind: "original", form: f.form } : null;
  }
  if (pitch) {
    // A first email to a site, show or event is written before a mailbox may send it (D-107). The draft names no
    // recipient: who it is for stays on the opportunity, and the real email is planned with its recipient afresh.
    const pretend: GrantedOperation[] = [{ accountId: "preview:outreach", identity: "legiit", channel: "outreach", operation: "gmail.messages.send", status: "preview" }];
    const d = plan({ ...ctx, granted: pretend, poorFit: [] }, opp).filter((x) => x.actionKind === "cold_outreach" && x.recipients?.length === 1 && !x.liveTarget && !x.audience.sellerOnly)[0];
    return d ? { ...d, accountId: null, actionKind: "original", recipients: [] } : null;
  }
  const order = [...PREVIEW_OPERATIONS.filter((o) => connected.includes(o.channel)), ...PREVIEW_OPERATIONS.filter((o) => !connected.includes(o.channel)), SITE_PREVIEW];
  const pretend: GrantedOperation[] = order.map((o) => ({ accountId: `preview:${o.channel}`, identity: "legiit", channel: o.channel, operation: o.operation, status: "preview" }));
  const d = plan({ ...ctx, granted: pretend, poorFit: [] }, opp).filter((x) => x.actionKind === "original" && !x.recipients?.length && !x.liveTarget && !x.audience.sellerOnly);
  const first = order.map((o) => d.find((x) => x.operation === o.operation)).find(Boolean);
  return first ? { ...first, accountId: null } : null;
}

const X_POST = /^https:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/;

/**
 * Somebody asking on X, now, for work Legiit does (D-121). X lets an app answer only people who wrote to the account
 * first (src/providers/x/adapter.ts), so Overvoid writes the answer and a person posts it. Kept as a private draft: it
 * names no account and the database refuses to send it. Null for anything that is not one person's current request
 * with a page of Legiit's to send them to.
 */
export function answerByHand(ctx: FamilyContext, opp: OpportunityRow): WorkOrderDraft | null {
  const at = X_POST.exec(String(opp.meta?.sourceUrl ?? ""));
  if (!at || opp.meta?.findingKind !== "request" || !opp.meta?.service || !opp.products?.length || !opp.deadline || opp.work_kind !== "original") return null;
  const pretend: GrantedOperation[] = [{ accountId: "preview:x", identity: "legiit", channel: "x", operation: "x.posts.reply", status: "preview" }];
  const d = planOn({ ...ctx, granted: pretend, poorFit: [] }, { ...opp, account_id: null }, { channels: ["x"], actionKind: "reply", metrics: ["qualified_visits"], meta: { answering: { who: `@${at[1]}`, postId: at[2], url: at[0], service: String(opp.meta.service) } } })[0];
  return d?.destinationUrl ? { ...d, accountId: null, actionKind: "original", role: "copywriter" } : null;
}

/** Words that make a video or post about something Legiit's customers buy or do. */
const BUSINESS_SUBJECT = /\b(?:seo|backlinks?|link building|guest posts?|keywords?|google (?:ads|reviews?|business|maps)|marketing|advertis\w+|freelancers?|agency|agencies|outsourc\w+|clients?|small business(?:es)?|startups?|e-?commerce|shopify|wordpress|web ?sites?|web (?:design|develop)\w*|landing pages?|logo|branding|graphic design\w*|copywrit\w+|content writ\w+|video edit\w+|social media (?:manag|market)\w+|virtual assistants?|automation|ai tools?)\b/i;
/** Whether what was found is about anything Legiit sells or its customers do; a popular song or a temple is not (D-121). */
export const aboutBusiness = (ctx: FamilyContext, f: FindingRow): boolean => offerFor(ctx, f).products.length > 0 || (f.kind === "outlier" && BUSINESS_SUBJECT.test(f.quote || f.summary));

/**
 * Whether Legiit's own directory shows it can do the service a buyer names (service-match.ts): a whole category, a
 * subject Legiit has a category for named with work on it, or services listed there now that do it. One shared word is
 * not enough, and a request to be supplied with accounts or licences is turned away. True without a directory or a named service: nothing is known to
 * be missing.
 */
export function offersService(ctx: Pick<FamilyContext, "servicePages" | "servicesListed">, service: string | null | undefined, quote?: string | null): boolean {
  return matchService(ctx.servicePages, service, quote, ctx.servicesListed).offered;
}

/**
 * The Legiit category page for the service a finding names: the category the match rests on, the most specific one
 * the request covers. None matches: null, and the work links the product's own page.
 */
export function servicePageFor(ctx: Pick<FamilyContext, "servicePages" | "servicesListed">, service: string | null | undefined): string | null {
  if (!service || !ctx.servicePages?.length) return null;
  const m = matchService(ctx.servicePages, service);
  return m.offered ? (m.category?.url ?? null) : null;
}

/**
 * The demand Command Center answers, in the words people use for the problem. What the product is comes from Legiit's
 * own pages as the brief for this work quotes them (https://cc.legiit.com/): a place where a business owner gets a
 * plan and is told what to do next, with tools to do it and freelancers to carry it out. It is not an agency's client
 * portal or CRM. These patterns only recognise whose demand a statement is; nothing here is ever stated as a fact
 * about the product (facts come from the verified ledger alone).
 */
const COMMAND_CENTER_DEMAND: readonly RegExp[] = [
  // Does not know what to work on next.
  /\b(?:what|which)(?: \w+){0,3} (?:should|do|can|to) (?:i |we )?(?:do|work on|focus on|prioriti[sz]e|fix|tackle|improve|outsource|delegate)(?: \w+){0,5} (?:next|first)\b/,
  /\b(?:no idea|no clue|not sure|unsure|don't know|do not know|can't decide|cannot decide|can't figure out|cannot figure out|can't tell|cannot tell)(?: \w+){0,2} (?:what|where|which)(?: \w+){0,4} (?:to|i should|we should) (?:do|start|begin|focus|work on|prioriti[sz]e|fix|tackle)\b/,
  /\bwhat (?:my|our) (?:\w+ ){1,3}needs?(?: \w+){0,4} (?:first|next)\b/,
  /\bwhere (?:do|should|to) (?:i |we )?(?:even )?(?:start|begin)\b/,
  /\b(?:tell|tells|told|telling|show|shows) (?:me|us) (?:exactly )?(?:what to (?:do|work on|fix|focus on)|the next steps?|what (?:i|we) should (?:do|work on|fix|focus on))\b/,
  // Does all of it alone.
  /\b(?:do|doing|handle|handling|run|running|manage|managing) (?:everything|it all|all (?:of )?(?:the|my|our) marketing|(?:the|my|our) (?:marketing|business|shop|store|company) (?:all )?(?:alone|myself|by myself|on my own|solo|single[- ]handed(?:ly)?))\b/,
  /\b(?:wear|wearing) (?:all the|every|too many|so many) hats?\b/,
  /\b(?:one[- ]person|one[- ]man|one[- ]woman|solo) (?:business|shop|store|team|company|founder|owner|operation)\b/,
  /\b(?:no|without a|can't afford a|cannot afford a|don't have a|do not have a) marketing (?:team|department|person|manager|director)\b/,
  // Wants a plan without an agency.
  /\b(?:marketing|growth|business) (?:plan|strategy|roadmap|advice|direction)\b[^.?!]{0,80}\b(?:without|instead of|rather than|can't afford|cannot afford|not ready for|cheaper than)\b[^.?!]{0,40}\b(?:agency|agencies|consultants?|cmo|retainer)\b/,
  /\b(?:without|instead of|rather than|can't afford|cannot afford|not ready for|cheaper than|alternative to)\b[^.?!]{0,40}\b(?:agency|agencies|consultants?|cmo|retainer)\b[^.?!]{0,80}\b(?:marketing|growth|business) (?:plan|strategy|roadmap|advice|direction)\b/,
  // Too many separate tools, or one place wanted for it all.
  /\b(?:juggl\w+|too many|tired of|sick of|overwhelmed by|switching between|paying for (?:\w+ ){0,2}(?:different|separate))\b[^.?!]{0,40}\b(?:ai |marketing |seo )?(?:tools|apps|subscriptions|logins|dashboards)\b/,
  /\b(?:one|single) (?:place|tool|platform|app|dashboard|system)\b[^.?!]{0,80}\b(?:plan|marketing|what to (?:do|work on)|next steps?|strategy|run (?:my|our) business|work on)\b/,
  /\b(?:business operating system|ai (?:business |marketing )?(?:advisors?|coach|strategist|co-?pilot)|ai focus groups?)\b/,
];
/** The speaker is an owner talking about their own business or its marketing, not about something else. */
const OWNERS_BUSINESS = /\b(?:marketing|business|shop|store|website|site|customers?|sales|traffic|seo|growth|grow|brand|startup|company)\b/;
/**
 * Somebody looking for work, or for buyers of their own freelance services. Never read as demand for Command Center,
 * whatever else the words say: Overvoid recruits no freelancers or sellers (OD-09).
 */
const SEEKS_WORK = new RegExp(
  [
    String.raw`\b(?:find|finding|get|getting|land|landing|win|winning|looking for|searching for|hunting for|need|want)(?: \w+){0,3} (?:freelance|freelancing|remote|contract|side) (?:work|jobs?|gigs?|clients?|projects?|income)\b`,
    String.raw`\bfreelancers? (?:who (?:is|are) )?(?:looking|searching|hunting) for\b`,
    String.raw`\b(?:looking|searching|hunting) for (?:\w+ ){0,2}(?:work|a job|jobs|gigs?)\b(?! (?:management|orders?|tracking))`,
    String.raw`\b(?:become|becoming|be|start(?:ing)?(?: out)? as|work(?:ing)? as|get(?:ting)? started as) an? (?:\w+ )?(?:freelancer|seller|virtual assistant)\b`,
    String.raw`\bstart(?:ed|ing)? (?:freelancing|selling (?:my|your) (?:services|skills))\b`,
    String.raw`\b(?:sell|selling|offer|offering|list|listing) my (?:services?|skills|gigs?)\b`,
    String.raw`\b(?:i am|i'm|im|as) an? (?:new |aspiring |beginner |full[- ]time |part[- ]time )?(?:freelance\w*|seller)\b`,
    String.raw`\bfreelanc\w*(?: \w+){0,2} here\b`,
    String.raw`\bfreelancing\b`,
    String.raw`\bmy (?:freelance|own freelance) (?:business|career|work|clients?|services?)\b`,
    String.raw`\b(?:get|getting|find|finding|land|landing|win|winning|more|first|new) (?:\w+ ){0,2}gigs?\b`,
    String.raw`\b(?:find|finding|get|getting|land|landing|looking for|searching for) (?:\w+ ){0,2}work as an?\b`,
    String.raw`\b(?:earn|earning|make|making) (?:money|a living|an income|income)(?: \w+){0,2} (?:as an? |online|from home)`,
    String.raw`\b(?:sell|selling|seller) on (?:legiit|fiverr|upwork|a marketplace|marketplaces)\b`,
    String.raw`\b(?:join|joining|sign up|signing up|register|registering)(?: \w+){0,3} as an? (?:seller|freelancer)\b`,
    String.raw`\bmy (?:\w+ )?(?:profile|gigs?) on (?:legiit|fiverr|upwork)\b`,
    String.raw`\b(?:hire me|available for (?:hire|work)|side hustle)\b`,
  ].join("|"),
);

/** Whether words (lower case) voice the demand Command Center answers, or name it. Never true for somebody seeking work. */
function asksForCommandCenter(t: string): boolean {
  if (SEEKS_WORK.test(t) || findRecruitmentWording({ text: t }).length) return false;
  return /\bcommand center\b/.test(t) || (OWNERS_BUSINESS.test(t) && COMMAND_CENTER_DEMAND.some((re) => re.test(t)));
}

/**
 * Product from evidence: the finding's own product tags first; otherwise words in the quote. Unknown stays unknown
 * (an empty list), and the engine treats an item with no product as eligible with no priority boost.
 */
export function productsFrom(f: Pick<FindingRow, "products" | "quote" | "summary">): Product[] {
  if (f.products?.length) return f.products.filter((p) => p !== "unknown") as Product[];
  const t = `${f.summary} ${f.quote}`.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, " ");
  const out: Product[] = [];
  if (asksForCommandCenter(t)) out.push("command_center");
  if (/\b(seo leads|lead list|prospect list|find (seo )?clients for (my|our) agency|local business leads)\b/.test(t)) out.push("legiit_leads");
  if (/\b(hire|outsourc|freelancer for|buy (a |an )?(service|gig)|find (a |an )?(writer|designer|developer|seo|editor)|backlinks?|guest post|logo|website design|content writer)\b/.test(t)) out.push("marketplace");
  return out;
}

export function relevanceFrom(f: FindingRow): number {
  const intent = f.meta?.buyerIntent;
  return intent === "buyer" ? 0.8 : intent === "not_buyer" ? 0.2 : 0.5;
}

/** Default objective by work: buyer acquisition for a linked buyer item, awareness for link-free work. */
export function objectiveFor(products: Product[], linkFree: boolean): Objective {
  if (products.includes("seller_plus") || products.includes("seller_advertising")) return "existing_seller_monetization";
  return linkFree ? "awareness" : "buyer_acquisition";
}

export interface FindingOppOptions {
  family: FamilyId;
  origin: string;
  workKind?: WorkKind;
  channel?: ChannelId | null;
  accountId?: string | null;
  linkFree?: boolean;
  /** Hours the opportunity stays open from the finding (from the finding's own freshness when it has one). */
  windowHours?: number | null;
  angle?: (f: FindingRow) => string;
  objective?: Objective;
  intents?: string[];
  meta?: (f: FindingRow) => Record<string, unknown>;
  locale?: string | null;
  mentionTarget?: string | null;
}

/**
 * Whom work for a buyer finding addresses, by whom each product is sold to. Legiit Leads is a prospecting tool that
 * agencies and freelancers buy to sell their own services to local businesses (legiit.com/about and legiitleads.com,
 * read 2026-12-22): the closed list's software buyers, who are customers (OD-12), not buyers of freelance services.
 * The other products' buyers are buyers of services. Seller-only products never reach here: their audience is set by
 * the existing-seller rules alone.
 */
const PRODUCT_BUYERS: Partial<Record<Product, AudienceIntent>> = { legiit_leads: "software_buyers" };
export function buyerAudience(products: ReadonlyArray<Product>): AudienceIntent[] {
  const out = [...new Set(products.map((p) => PRODUCT_BUYERS[p] ?? "buyers_of_services"))];
  return out.length ? out : ["buyers_of_services"];
}

/** The relevance of a buyer whose need Legiit has nothing for: under the bar every item has to clear (scoring.ts). */
export const NOT_OFFERED_RELEVANCE = 0.2;

/**
 * Which of a finding's products can do what it asks for, and why none can. Each product is held to its own evidence:
 * the marketplace to its verified directory, the software to what its own pages say it does (for a buyer who names a
 * service). A product that cannot do it is left out where another can; where none can, the need is not offered.
 */
export function offerFor(ctx: Pick<FamilyContext, "servicePages" | "servicesListed">, f: FindingRow): { products: Product[]; notOffered: boolean; why: string | null; evidence: string | null } {
  const tagged = productsFrom(f);
  const service = f.meta?.service as string | null | undefined;
  if (tradesInAccess(String(service ?? "").trim() || f.quote)) return { products: tagged, notOffered: true, why: "a request to be supplied with accounts, logins, licences or credits, which Legiit does not sell", evidence: null };
  const match = tagged.includes("marketplace") ? matchService(ctx.servicePages, service, f.quote, ctx.servicesListed) : null;
  const can = tagged.filter((p) => (p === "marketplace" ? match!.offered : f.meta?.buyerIntent !== "buyer" || productDoes(p, service, f.quote)));
  if (tagged.length && !can.length) return { products: tagged, notOffered: true, why: match ? match.reason : `nothing on the product's own pages says it does this ("${String(service).slice(0, 120)}")`, evidence: null };
  return { products: can, notOffered: false, why: null, evidence: can.includes("marketplace") && (match?.category || match?.basis === "services listed") ? match.reason : null };
}

export function opportunityFromFinding(ctx: FamilyContext, f: FindingRow, o: FindingOppOptions): OpportunityDraft {
  const { products, notOffered, why: notOfferedWhy, evidence: serviceEvidence } = offerFor(ctx, f);
  // A need read from a public page carries how current it is, from the page's own dates (evidence.ts). One that is
  // not current (an older discussion, a closed one, a page with no date) is a lasting topic: it has no window to act
  // in, and its angle says so, so nothing made from it reads as a request somebody is making now.
  const freshness = typeof f.meta?.freshness === "string" ? (f.meta.freshness as Freshness) : null;
  const dates = (f.meta?.dates ?? null) as SourceDates | null;
  const lasting = freshness !== null && freshness !== "current";
  const note = freshness && dates ? olderNote(freshness, dates) : null;
  const fresh = f.fresh_until ? new Date(f.fresh_until) : null;
  const window = lasting ? null : (fresh ?? (o.windowHours ? new Date(new Date(f.observed_at).getTime() + o.windowHours * HOUR) : null));
  // A need the writer dated in their own words closes the window when that time passes (latest reading), if sooner.
  // The time runs from when they wrote it (the page's date for their words), not from when Overvoid read the page.
  const saidAt = dates?.said ? new Date(dates.said) : new Date(f.observed_at);
  const stated = !lasting && typeof f.meta?.statedTimeframe === "string" ? statedDeadline(f.meta.statedTimeframe, saidAt) : null;
  const deadline = stated && (!window || stated < window) ? stated : window;
  const dest = o.linkFree ? null : destinationFor(ctx, products, f.meta?.service ?? null);
  // The product has pages in the directory but none renders healthy now: the work waits for one (a failing page is
  // ticketed and rechecked). It is not relabelled as link-free awareness, which is only what was meant to be link-free
  // (OD-06).
  const awaiting = !o.linkFree && !dest && products.some((p) => ctx.directoryProducts?.includes(p)) ? products.filter((p) => ctx.directoryProducts?.includes(p)) : null;
  // A buyer who names a service is sent to that service's own category page once it renders healthy with services
  // listed; until then (or if it never does) the product's page stands. A page not in the directory yet is added and
  // rendered now, and the work is planned after that check instead of before it.
  // Demand for something Legiit does not list is not demand for the marketplace, whoever asks. It stays on record as
  // considered, below the relevance every item needs, and is never answered with an unrelated category (offerFor).
  const service = f.meta?.service as string | null | undefined;
  const servicePage = !o.linkFree && !notOffered && f.meta?.buyerIntent === "buyer" && products.includes("marketplace") ? servicePageFor(ctx, service) : null;
  const known = !!servicePage && ctx.destinations.some((d) => d.url === servicePage);
  const angle = o.angle ? o.angle(f) : f.summary;
  return {
    family: o.family,
    origin: o.origin,
    findingIds: [f.id],
    products,
    objective: o.objective ?? objectiveFor(products, !!o.linkFree || (!dest && !awaiting)),
    // Targeting, not classification: the finding's buyer intent stays recorded (unknown stays unknown) while work
    // with no evidenced buyer intent is aimed at the account's own relevant audience.
    audienceIntents: o.intents ?? (f.meta?.buyerIntent === "buyer" ? buyerAudience(products) : ["general_relevant"]),
    angle: note ? `${note}: ${angle}` : angle,
    workKind: o.workKind ?? "original",
    channel: o.channel ?? null,
    accountId: o.accountId ?? null,
    destinationUrl: dest,
    mentionTarget: o.mentionTarget ?? null,
    locale: o.locale ?? (f.meta?.country === "GB" ? "en-GB" : f.meta?.country === "AU" ? "en-AU" : null),
    deadline,
    nextCheckAt: servicePage && !known ? new Date(ctx.now.getTime() + SERVICE_PAGE_CHECK_MS) : ctx.now,
    ...(servicePage && !known ? { registerDestinations: [{ url: servicePage, product: "marketplace" as const, destinationClass: "buyer" as const }] } : {}),
    ownerRole: "strategist",
    dedupeKey: `${o.family}:${o.origin}:${f.id}`,
    components: { evidenceStrength: f.evidence_strength, audienceRelevance: notOffered ? Math.min(NOT_OFFERED_RELEVANCE, relevanceFrom(f)) : relevanceFrom(f) },
    meta: {
      findingKind: f.kind, sourceUrl: f.url,
      ...(servicePage ? { servicePage } : {}),
      ...(serviceEvidence ? { serviceEvidence } : {}),
      ...(notOffered ? { notOffered: service ?? f.quote.slice(0, 120), notOfferedWhy } : {}),
      ...(freshness ? { demand: freshness, saidAt: dates?.said ?? null, speakerLastActive: dates?.speakerLastActive ?? null } : {}),
      ...(typeof f.meta?.evidenceRule === "number" ? { evidenceRule: f.meta.evidenceRule } : {}),
      ...(awaiting ? { awaitingDestination: awaiting } : {}),
      ...(o.meta ? o.meta(f) : {}),
    },
  };
}

/**
 * A verified healthy buyer destination for the products (and the single service when evidence names one), from the
 * directory. Legiit.com, Legiit Leads and other destinations stay separate groups. Null when none is verified:
 * the work is then link-free or waits.
 */
/** The verified healthy buyer page for one named service or subcategory, and nothing else (no product fallback). */
export function serviceDestination(ctx: FamilyContext, service: string): string | null {
  const healthy = ctx.destinations.filter((d) => d.status === "healthy" && (d.destinationClass === "buyer" || d.destinationClass === "neutral"));
  return healthy.find((d) => d.url.includes(service) || (d.title ?? "").toLowerCase().includes(service.toLowerCase()))?.url ?? null;
}

export function destinationFor(ctx: FamilyContext, products: Product[], service: string | null): string | null {
  const healthy = ctx.destinations.filter((d) => d.status === "healthy" && (d.destinationClass === "buyer" || d.destinationClass === "neutral"));
  if (service) {
    const s = healthy.find((d) => d.url.includes(service) || (d.title ?? "").toLowerCase().includes(service.toLowerCase()));
    if (s) return s.url;
  }
  // The product's own page. Another service's category page never stands in for it: a buyer who wants a logo is not
  // sent to the SEO category because that page happens to be healthy.
  const category = new Set((ctx.servicePages ?? []).map((p) => p.url));
  for (const p of products) {
    const d = healthy.find((x) => x.product === p && !category.has(x.url));
    if (d) return d.url;
  }
  return null;
}

/** Granted, usable write operations on these channels that can carry this kind of action. */
export function grantedWrites(ctx: FamilyContext, channels: ReadonlyArray<ChannelId>, kind: ActionKind, opSupports: (op: string, kind: ActionKind) => boolean): GrantedOperation[] {
  return ctx.granted.filter((g) => channels.includes(g.channel) && opSupports(g.operation, kind));
}

/**
 * Operation catalogue the families plan with: which action kinds each write operation can carry. The provider
 * adapters declare the same in their OperationSpec (the engine refuses a mismatch at dispatch); this table lets a
 * family plan without importing every adapter.
 */
export const WRITE_OPS: Record<string, { kinds: ActionKind[]; form: string; role: WorkOrderDraft["role"] }> = {
  "x.posts.create": { kinds: ["original"], form: "post", role: "copywriter" },
  "x.posts.reply": { kinds: ["reply"], form: "reply", role: "responder" },
  "linkedin.org.posts.create": { kinds: ["original"], form: "post", role: "copywriter" },
  "linkedin.org.comments.reply": { kinds: ["reply"], form: "reply", role: "responder" },
  "facebook.page.posts.create": { kinds: ["original"], form: "post", role: "copywriter" },
  "facebook.page.comments.reply": { kinds: ["reply"], form: "reply", role: "responder" },
  "instagram.media.publish": { kinds: ["original"], form: "image_post", role: "copywriter" },
  "instagram.comments.reply": { kinds: ["reply"], form: "reply", role: "responder" },
  "threads.posts.create": { kinds: ["original"], form: "post", role: "copywriter" },
  "threads.replies.create": { kinds: ["reply"], form: "reply", role: "responder" },
  "bluesky.posts.create": { kinds: ["original"], form: "post", role: "copywriter" },
  "bluesky.posts.reply": { kinds: ["reply"], form: "reply", role: "responder" },
  "tiktok.video.publish": { kinds: ["original"], form: "vertical_video", role: "copywriter" },
  "pinterest.pins.create": { kinds: ["original"], form: "pin", role: "copywriter" },
  "youtube.videos.insert": { kinds: ["original"], form: "video", role: "copywriter" },
  "youtube.videos.update": { kinds: ["modify_published"], form: "video_metadata", role: "copywriter" },
  "youtube.comments.reply": { kinds: ["reply", "requested_item"], form: "reply", role: "responder" },
  "discourse.topics.create": { kinds: ["original"], form: "topic", role: "copywriter" },
  "discourse.posts.reply": { kinds: ["reply"], form: "reply", role: "responder" },
  "blog.posts.create": { kinds: ["original"], form: "article", role: "copywriter" },
  "blog.posts.update": { kinds: ["modify_published"], form: "article_refresh", role: "copywriter" },
  "site.pages.publish": { kinds: ["original"], form: "landing_page", role: "copywriter" },
  "site.pages.update": { kinds: ["modify_published"], form: "landing_page_change", role: "copywriter" },
  "site.redirects.set": { kinds: ["modify_published"], form: "redirect", role: "copywriter" },
  "getresponse.newsletters.send": { kinds: ["newsletter", "return_campaign"], form: "newsletter", role: "copywriter" },
  "activecampaign.campaigns.send": { kinds: ["newsletter", "return_campaign"], form: "newsletter", role: "copywriter" },
  "push.campaigns.send": { kinds: ["newsletter", "return_campaign"], form: "push_notification", role: "copywriter" },
  "placements.create": { kinds: ["original"], form: "onsite_placement", role: "copywriter" },
  "gmail.messages.send": { kinds: ["cold_outreach", "follow_up", "reply", "requested_item"], form: "email", role: "copywriter" },
  "googleads.campaigns.create": { kinds: ["paid_launch"], form: "search_campaign", role: "copywriter" },
  "googleads.campaigns.pause": { kinds: ["paid_pause"], form: "pause", role: "analyst" },
  "googleads.budgets.reduce": { kinds: ["paid_reduce"], form: "reduce", role: "analyst" },
  "metaads.campaigns.create": { kinds: ["paid_launch"], form: "social_campaign", role: "copywriter" },
  "metaads.campaigns.pause": { kinds: ["paid_pause"], form: "pause", role: "analyst" },
  "metaads.budgets.reduce": { kinds: ["paid_reduce"], form: "reduce", role: "analyst" },
};

export const opSupports = (op: string, kind: ActionKind) => !!WRITE_OPS[op]?.kinds.includes(kind);

export interface PlanSpec {
  channels: ReadonlyArray<ChannelId>;
  actionKind: ActionKind;
  metrics: string[];
  dependsOn?: string[];
  /** Plan on one account per channel (no identical posts across accounts on networks that forbid it). */
  onePerChannel?: boolean;
  linkFree?: boolean;
  segment?: string | null;
  sellerOnly?: boolean;
  /** Free-text targeting terms the work will carry (search keywords, interests, community names). Every seller-rule
   *  gate reads them as targeting (OD-10). */
  descriptors?: string[];
  meta?: Record<string, unknown>;
}

/**
 * Work orders on granted operations only. The opportunity's own account wins; otherwise the Legiit identity is used,
 * and Chris's personal accounts only when the opportunity names that identity (separate grants, OD-07).
 */
export function planOn(ctx: FamilyContext, opp: OpportunityRow, spec: PlanSpec): WorkOrderDraft[] {
  // Linked work whose product had no healthy page when it was found takes one once a page heals, else it waits.
  const awaiting = !spec.linkFree && !opp.destination_url && Array.isArray(opp.meta?.awaitingDestination) ? (opp.meta.awaitingDestination as Product[]) : null;
  if (awaiting) {
    // Work that names one exact page (a seller's own service page with their parameter) takes only that page once it
    // renders healthy, never another page of the product.
    const exact = typeof opp.meta?.exactDestination === "string" ? opp.meta.exactDestination : null;
    const healed = exact ? (ctx.destinations.find((d) => d.url === exact)?.url ?? null) : destinationFor(ctx, awaiting, (opp.meta?.service as string | undefined) ?? null);
    if (!healed) return [];
    opp = { ...opp, destination_url: healed };
  }
  if (!spec.linkFree && typeof opp.meta?.servicePage === "string" && ctx.destinations.some((d) => d.url === opp.meta!.servicePage)) opp = { ...opp, destination_url: opp.meta.servicePage };
  const wantIdentity = opp.meta?.identity === "chris_personal" ? "chris_personal" : "legiit";
  const granted = grantedWrites(ctx, spec.channels, spec.actionKind, opSupports).filter((g) => (opp.account_id ? g.accountId === opp.account_id : g.identity === wantIdentity));
  // Original work goes where the audience fits. An account whose own results show a poor fit for one of the work's
  // products (its work there drew less than work of the same or a higher priority class) is left out while the work
  // has another account to go to, with the lesson recorded on the plan. Where every remaining account is a poor fit,
  // the work is still planned there and marked, so selection ranks it after same-class work in that account's pool:
  // the lesson moves effort toward the better-performing work of the same priority, never hands the slot to
  // lower-priority work (OD-02), and the account keeps producing the results that can overturn it. No result yet is
  // no evidence of poor fit. A fit lesson lasts until those results change it (D-047), so where the work has other
  // accounts the poor-fit account still takes the recorded exploration share of it (experiment.share; a stable draw
  // per opportunity and account, fitExplored on the plan): its results for the product keep arriving, and the lesson
  // can be confirmed or cleared on them instead of holding for want of evidence. It stops once that work reaches what
  // one re-evaluation needs (`needed`, learning.min_sample) inside the results window (D-048), and resumes as it ages out.
  const products: string[] = opp.products ?? [];
  const unfit = spec.actionKind === "original" ? (ctx.poorFit ?? []).filter((x) => products.includes(x.product)) : [];
  // Restrictions Chris configured on a grant (OD-21): an account whose exclusions cover this work, or whose exclusions
  // cannot be read, is left out; the send gate checks the finished content again.
  const excluded = granted
    .map((g) => {
      const ex = parseExclusions(g.exclusions);
      const hits = exclusionHits(ex.list, { texts: [opp.angle], urls: [opp.destination_url, opp.mention_target], countries: [opp.meta?.country as string | undefined], products });
      return { accountId: g.accountId, detail: ex.invalid ? "exclusions cannot be read" : hits.map((x) => x.detail).join("; ") };
    })
    .filter((x) => x.detail);
  const allowed = granted.filter((g) => !excluded.some((x) => x.accountId === g.accountId));
  const fitting = allowed.filter((g) => !unfit.some((x) => x.accountId === g.accountId));
  const share = ctx.exploreShare ?? null;
  const fitExplored = fitting.length && share !== null && share > 0 ? unfit.filter((x) => allowed.some((g) => g.accountId === x.accountId) && !(typeof x.needed === "number" && x.needed > 0 && (x.explored ?? 0) >= x.needed) && stableDraw(`${opp.family}|${opp.angle}|${x.accountId}|${x.product}`) < share) : [];
  const exploring = allowed.filter((g) => fitExplored.some((x) => x.accountId === g.accountId));
  const candidates = fitting.length ? [...exploring, ...fitting] : allowed;
  const fitSkipped = fitting.length ? unfit.filter((x) => granted.some((g) => g.accountId === x.accountId) && !fitExplored.some((e) => e.accountId === x.accountId)) : [];
  const poorFitOn = fitting.length ? [] : unfit.filter((x) => allowed.some((g) => g.accountId === x.accountId));
  const out: WorkOrderDraft[] = [];
  const seen = new Set<string>();
  for (const g of candidates) {
    const key = spec.onePerChannel === false ? `${g.accountId}:${g.operation}` : g.channel;
    if (seen.has(key)) continue;
    seen.add(key);
    const w = WRITE_OPS[g.operation]!;
    // Instagram and TikTok captions carry no clickable link: those placements are link-free by platform rule.
    const linkFree = !!spec.linkFree || g.channel === "instagram" || g.channel === "tiktok";
    const dest = linkFree ? null : opp.destination_url;
    out.push({
      channel: g.channel,
      accountId: g.accountId,
      operation: g.operation,
      form: w.form,
      actionKind: spec.actionKind,
      audience: { intents: opp.audience_intents ?? [], descriptors: spec.descriptors ?? [], sellerOnly: !!spec.sellerOnly, segment: spec.segment ?? null },
      destinationUrl: dest,
      mentionTarget: opp.mention_target,
      measurement: { metrics: spec.metrics, dependsOn: spec.dependsOn ?? [] },
      role: w.role,
      variant: linkFree ? { link: false } : undefined,
      meta: { ...spec.meta, ...opp.meta?.planMeta, ...(fitSkipped.length ? { fitSkipped } : {}), ...(fitExplored.length ? { fitExplored } : {}), ...(poorFitOn.length ? { poorFitOn } : {}), ...(excluded.length ? { excludedOn: [...new Map(excluded.map((x) => [x.accountId, x])).values()] } : {}) },
    });
  }
  return out;
}

/**
 * A stable draw in [0, 1) from a key: the same opportunity and account always draw the same, so a replan agrees. The key
 * holds only what the work and the lesson's question are (family, angle, account, product), never a generated id, so a
 * lesson recorded again on new results, a restart or a copied database draws the same way.
 */
function stableDraw(key: string): number {
  return parseInt(createHash("sha256").update(key).digest("hex").slice(0, 8), 16) / 0x1_0000_0000;
}

/**
 * A change to a published asset (review B, OD-15): planned against the latest read of that asset (its revision and
 * what it shows now), which becomes the change's "before" and the live target its approval covers. Without a known
 * revision nothing is planned: a change prepared blind could not be checked against the live asset at send time.
 */
export function planChange(ctx: FamilyContext, opp: OpportunityRow, spec: Omit<PlanSpec, "actionKind">, assetId?: string): WorkOrderDraft[] {
  const url = String(opp.meta?.liveUrl ?? "");
  if (!url) return [];
  const seen = ctx.live?.get(url);
  const stateHash = seen?.stateHash ?? (opp.meta?.stateHash ? String(opp.meta.stateHash) : "");
  if (!stateHash) return [];
  const before = seen?.before ?? (opp.meta?.before as Record<string, unknown> | undefined) ?? null;
  return planOn(ctx, opp, { ...spec, actionKind: "modify_published" }).map((w) => ({ ...w, liveTarget: { assetId: assetId ?? url, url, stateHash }, meta: { ...w.meta, before } }));
}

/** Network validators shared by families (provider text limits are checked by the engine from the operation). */
export function networkDefects(content: AssetDraftContent, wo: WorkOrderDraft): Defect[] {
  const d: Defect[] = [];
  const text = content.text;
  if (wo.channel === "instagram" && /\bhttps?:\/\//.test(text)) d.push({ code: "link_in_caption", detail: "Instagram captions carry no clickable link; move the destination to the profile or remove it" });
  if (["newsletter", "return_campaign"].includes(wo.actionKind) && !content.title) d.push({ code: "no_subject", detail: "an email issue needs a subject line" });
  if (wo.actionKind === "cold_outreach" && /\b(act now|limited time|only \d+ left|last chance)\b/i.test(text)) d.push({ code: "false_urgency", detail: "no false scarcity or urgency" });
  if (wo.destinationUrl && wo.variant?.link !== false && !content.links.some((l) => l.startsWith(wo.destinationUrl!.split("?")[0]!))) d.push({ code: "destination_missing", detail: "the planned destination is not linked" });
  if (/\b(testimonial|"[^"]{10,}"\s*[-–—]\s*[A-Z][a-z]+)/.test(text) && !/source:/i.test(text)) d.push({ code: "unsourced_quote", detail: "quotes and testimonials need a verified source" });
  return d;
}

/**
 * The affiliation disclosure a community reply carries (family 12: "affiliation disclosure … follow disclosure and
 * link restrictions"). Written in code from the account's identity, never by a model, so it is always present and
 * always true: a Legiit account says it is Legiit's; Chris's personal account says he founded Legiit.
 */
export function disclosureLine(identity: string | null | undefined): string {
  return identity === "chris_personal" ? "Disclosure: I founded Legiit." : "Disclosure: I'm part of the Legiit team.";
}

/** Hours from now until a finding stops being fresh, or null. */
export function hoursLeft(ctx: FamilyContext, f: FindingRow): number | null {
  return f.fresh_until ? (new Date(f.fresh_until).getTime() - ctx.now.getTime()) / HOUR : null;
}
