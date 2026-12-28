/**
 * Shared tools for the 22 lead modules: turning findings into evidence-bearing opportunities, planning work only on
 * granted operations, choosing a verified destination, and network validators. Families add their own sources,
 * triggers and checks on top. Nothing here decides priorities (the engine applies Chris's priorities) or the seller
 * rule (enforced by code gates in the engine); these helpers only describe the work.
 */
import { createHash } from "node:crypto";
import type { ActionKind, ChannelId, Product } from "../core/types";
import { findRecruitmentWording, type Objective } from "../core/policy/seller-rule";
import { exclusionHits, parseExclusions } from "../core/policy/exclusions";
import type { AssetDraftContent, Defect, FamilyContext, FindingRow, GrantedOperation, OpportunityRow, WorkOrderDraft } from "./types";

export const SOCIAL: ChannelId[] = ["x", "linkedin", "facebook", "instagram", "threads", "bluesky", "tiktok", "pinterest"];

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
