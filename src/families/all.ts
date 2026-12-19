/**
 * The 22 family lead modules (plan section 12). Each owns its sources and turns findings into evidence-bearing
 * opportunities, plans work on granted operations only, and validates its network outputs. The engine applies
 * Chris's priorities, the seller gates, the review holds and every other rule; nothing here can weaken them.
 */
import type { Product } from "../core/types";
import type { AssetDraftContent, Defect, FamilyContext, FamilyModule, FindingRow, OpportunityDraft, OpportunityRow, TicketDraft, WorkOrderDraft } from "./types";
import { destinationFor, networkDefects, opportunityFromFinding, planChange, planOn, productsFrom, serviceDestination, SOCIAL } from "./kit";
import * as S from "./sources";
import { firstPartyEligibility } from "../core/policy/contact-eligibility";

const HOUR = 3600_000;
const ENGAGE = ["engagements", "qualified_visits"];

const by = (fs: FindingRow[], ...kinds: string[]) => fs.filter((f) => kinds.some((k) => (k.endsWith("*") ? f.kind.startsWith(k.slice(0, -1)) : f.kind === k)));
const isBlog = (url: string) => /\/blog\//.test(url);
const ticket = (f: FindingRow, kind: string, detail: Record<string, unknown> = {}): TicketDraft => ({ url: f.url || "n/a", kind, detail: { summary: f.summary, quote: f.quote, ...detail }, dedupeKey: `${kind}:${f.url}:${f.kind}` });
const forumClassification = (f: FindingRow) => ({ class: "question", requestedItem: null, requestedTopic: f.summary.slice(0, 200), fee: null, proposesChris: false, language: String(f.meta?.language ?? "en").slice(0, 2), summary: f.summary.slice(0, 400) });

/** The value of a verified fact (its `value` field, or the fact itself when it is a plain value), or null. */
function verifiedValue(facts: ReadonlyMap<string, unknown>, key: string): string | null {
  const v = facts.get(key);
  if (v === undefined || v === null) return null;
  const inner = typeof v === "object" && "value" in (v as Record<string, unknown>) ? (v as Record<string, unknown>).value : v;
  return inner === undefined || inner === null || typeof inner === "object" ? null : String(inner);
}

/**
 * Claims and brand checks from family 11 apply to every family's creative. A claim the sources disagree on stays
 * blocked until it is reconciled as a verified fact; once it is, only the verified value may be stated.
 */
function brandDefects(c: AssetDraftContent, facts: ReadonlyMap<string, unknown>): Defect[] {
  const d: Defect[] = [];
  if (/\b100k\+?\s+businesses\b/i.test(c.text)) d.push({ code: "blocked_claim", detail: "'100K+ businesses' conflicts across sources and is blocked until reconciled" });
  if (/\b55[- ]point vetting\b/i.test(c.text)) d.push({ code: "blocked_claim", detail: "'55-point vetting' has no verified source" });
  if (/leads/i.test(c.text)) {
    const verified = verifiedValue(facts, "legiit_leads.trial_days");
    for (const m of c.text.matchAll(/\b(\d+)[- ]day (?:free )?trial\b/gi)) {
      if (verified === null) d.push({ code: "blocked_claim", detail: "the Legiit Leads trial length conflicts across sources (7 vs 14 days) and is not stated until reconciled" });
      else if (m[1] !== verified) d.push({ code: "wrong_fact", detail: `states a ${m[1]}-day Legiit Leads trial; the verified length is ${verified} days` });
    }
  }
  if (/\b6,?000\+?\b/.test(c.text)) d.push({ code: "blocked_claim", detail: "no unverified category or service counts" });
  return d;
}
const validate = (c: AssetDraftContent, wo: WorkOrderDraft, facts: ReadonlyMap<string, unknown>): Defect[] => [...networkDefects(c, wo), ...brandDefects(c, facts)];

function fam(m: Omit<FamilyModule, "validate"> & { validate?: FamilyModule["validate"] }): FamilyModule {
  return { validate, ...m };
}

// 01 ---------------------------------------------------------------------------------------------
const F01 = fam({
  id: "01-virtual-cmo", name: "Virtual CMO",
  sourceKinds: [S.RESULTS_REVIEW],
  triggers: ["an opportunity qualifies", "a window is closing", "a fact changes", "verified results arrive", "capacity frees up", "nightly roll-forward of the calendar"],
  successEvent: "qualifying work is verified as delivered, held work sits in the right list, and an empty stretch has a recorded reason and a next search",
  fromFindings: (ctx, fs) =>
    by(fs, "result_above_baseline").map((f) => ({
      ...opportunityFromFinding(ctx, f, { family: "01-virtual-cmo", origin: "results", channel: f.meta.channel, accountId: f.meta.accountId, angle: (x) => `Build on what worked: ${x.summary.replace(/^Worked on [a-z_]+: /, "")}`, windowHours: 72 }),
      destinationUrl: f.meta.destination ?? destinationFor(ctx, productsFrom(f), null),
      meta: { followOn: f.meta.actionId, basedOn: f.baseline },
    })),
  plan: (ctx, opp) => planOn(ctx, opp, { channels: opp.channel ? [opp.channel] : SOCIAL, actionKind: "original", metrics: ENGAGE }),
});

// 02 ---------------------------------------------------------------------------------------------
const F02 = fam({
  id: "02-research-listening", name: "Research and listening",
  sourceKinds: [S.X_SEARCH, S.BLUESKY_SEARCH, S.REDDIT_SEARCH, S.YOUTUBE_OUTLIERS],
  triggers: ["a source cursor falls due", "a change is found", "coverage of a priority audience thins"],
  successEvent: "a finding is used by a work order inside its freshness window",
  fromFindings: (ctx, fs) =>
    fs
      .filter((f) => f.kind !== "research_benchmark") // another business's benchmark is research, never applied as fact
      .map((f) => opportunityFromFinding(ctx, f, { family: "02-research-listening", origin: "listening", windowHours: f.kind === "outlier" ? 72 : 48, meta: (x) => ({ service: x.meta?.service ?? null, country: x.meta?.country ?? null }) })),
  plan: (ctx, opp) => planOn(ctx, opp, { channels: SOCIAL, actionKind: "original", metrics: ENGAGE }),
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
  fromFindings: (ctx, fs) =>
    by(fs, "new_subcategory", "new_service", "single_service_demand")
      .filter((f) => f.meta?.thin !== true) // a thin new subcategory is flagged, not promoted
      .filter((f) => !!kitDestination(ctx, f)) // promote only a verified destination
      .map((f) => ({ ...opportunityFromFinding(ctx, f, { family: "03-product-marketing", origin: "catalog", windowHours: 24 * 14, angle: (x) => (x.kind === "new_service" || x.meta?.service ? `A service buyers can hire now: ${x.summary}` : x.summary) }), destinationUrl: kitDestination(ctx, f) })),
  tickets: (ctx, fs) => [
    ...by(fs, "new_subcategory").filter((f) => f.meta?.thin === true).map((f) => ticket(f, "thin_subcategory")),
    ...by(fs, "new_subcategory", "new_service", "single_service_demand").filter((f) => f.meta?.thin !== true && !!f.meta?.service && !kitDestination(ctx, f)).map((f) => ticket(f, "unverified_destination", { note: "not promoted until its own page renders with services listed" })),
    ...by(fs, "demand_without_supply").map((f) => ticket(f, "demand_without_supply", { note: "reported to Legiit; never answered by recruiting sellers" })),
  ],
  plan: (ctx, opp) => [...planOn(ctx, opp, { channels: SOCIAL, actionKind: "original", metrics: ENGAGE })],
});

// 04 ---------------------------------------------------------------------------------------------
const F04 = fam({
  id: "04-seo", name: "SEO",
  sourceKinds: [S.GSC_PAGES, S.BING_QUERIES, S.LEGIIT_RENDER, S.BLOG_INVENTORY],
  triggers: ["a crawl cursor", "a search-data change", "a sitemap difference", "a site release marker"],
  successEvent: "new supporting content is live, or an approved fix is confirmed by a recrawl; later the page beats its prior period and a control group",
  fromFindings: (ctx, fs) =>
    by(fs, "page_losing_clicks", "low_ctr", "no_internal_links", "dated_title")
      .filter((f) => isBlog(f.url)) // refreshes only inside the authorised blog collection; everything else is a ticket
      .map((f) => ({
        ...opportunityFromFinding(ctx, f, { family: "04-seo", origin: "search", workKind: "modify_published", linkFree: true, angle: (x) => `Refresh ${x.url}: ${x.summary}` }),
        meta: { liveUrl: f.url, before: { title: f.meta?.title ?? null, body: f.meta?.body ?? null }, stateHash: f.meta?.stateHash ?? null, reason: f.kind },
      })),
  tickets: (_ctx, fs) => [...by(fs, "site_issue:*").map((f) => ticket(f, f.kind.replace("site_issue:", ""))), ...by(fs, "page_losing_clicks", "low_ctr").filter((f) => !isBlog(f.url)).map((f) => ticket(f, `seo_${f.kind}`))],
  plan: (ctx, opp) =>
    planChange(ctx, opp, { channels: ["legiit_blog"], metrics: ["clicks", "impressions"], linkFree: true }),
});

// 05 ---------------------------------------------------------------------------------------------
const F05 = fam({
  id: "05-ai-search", name: "AI search",
  sourceKinds: [S.AI_PANEL],
  triggers: ["the panel schedule", "a fact change", "a competitor citation", "llms.txt drift"],
  successEvent: "citation state changes on retest; AI-referred sessions reach the page",
  fromFindings: (ctx, fs) => [
    ...by(fs, "ai_competitor_only").map((f) => opportunityFromFinding(ctx, f, { family: "05-ai-search", origin: "ai_panel", windowHours: 24 * 30, angle: (x) => `Answer "${x.meta?.question}" with a sourced page` })),
    ...by(fs, "ai_wrong_fact").filter((f) => f.meta?.correctionUrl && isBlog(String(f.meta.correctionUrl))).map((f) => ({ ...opportunityFromFinding(ctx, f, { family: "05-ai-search", origin: "ai_panel", workKind: "modify_published", linkFree: true, angle: (x) => `Correct ${x.meta?.key} on our own page` }), meta: { liveUrl: f.meta.correctionUrl, before: f.meta?.before ?? null, stateHash: f.meta?.stateHash ?? null } })),
  ],
  tickets: (_ctx, fs) => [...by(fs, "ai_wrong_fact").filter((f) => !f.meta?.correctionUrl || !isBlog(String(f.meta.correctionUrl))).map((f) => ticket(f, "ai_wrong_fact", { key: f.meta?.key, stated: f.meta?.stated, verified: f.meta?.verified })), ...by(fs, "llms_txt_drift").map((f) => ticket(f, "llms_txt"))],
  plan: (ctx, opp) =>
    opp.work_kind === "modify_published"
      ? planChange(ctx, opp, { channels: ["legiit_blog"], metrics: ["ai_citations"], linkFree: true })
      : planOn(ctx, opp, { channels: ["legiit_blog", "overvoid_site"], actionKind: "original", metrics: ["ai_citations", "qualified_visits"] }).slice(0, 1),
});

// 06 ---------------------------------------------------------------------------------------------
const F06 = fam({
  id: "06-editorial", name: "Editorial",
  sourceKinds: [S.EDITORIAL_GAPS],
  triggers: ["a gap or stale-inventory opportunity", "a newly verified fact"],
  successEvent: "a new article's public URL serves the expected canonical and body; an approved refresh is live",
  fromFindings: (ctx, fs) => [
    ...by(fs, "content_gap").map((f) => opportunityFromFinding(ctx, f, { family: "06-editorial", origin: "editorial", windowHours: 24 * 30, angle: (x) => `Article: ${x.meta?.topic ?? x.summary}` })),
    // An existing post on the topic gets a refresh of the same URL, prepared and held, never a duplicate.
    ...by(fs, "refresh_candidate").map((f) => ({ ...opportunityFromFinding(ctx, f, { family: "06-editorial", origin: "editorial", workKind: "modify_published", linkFree: true, angle: (x) => `Refresh ${x.meta?.existingUrl}: ${x.meta?.topic}` }), meta: { liveUrl: f.meta.existingUrl, before: { title: f.meta.existingTitle }, stateHash: f.meta?.stateHash ?? null } })),
  ],
  plan: (ctx, opp) =>
    opp.work_kind === "modify_published"
      ? planChange(ctx, opp, { channels: ["legiit_blog"], metrics: ["clicks"], linkFree: true })
      : planOn(ctx, opp, { channels: ["legiit_blog", "overvoid_site"], actionKind: "original", metrics: ["qualified_visits", "clicks"] }).slice(0, 1),
});

// 07 ---------------------------------------------------------------------------------------------
const F07 = fam({
  id: "07-free-tools", name: "Free tools",
  sourceKinds: [S.COMPUTABLE_QUESTIONS],
  triggers: ["a recurring question with a computable answer", "tool-intent queries"],
  successEvent: "the tool is live and its first verified use events arrive",
  fromFindings: (ctx, fs) => by(fs, "computable_question").map((f) => ({ ...opportunityFromFinding(ctx, f, { family: "07-free-tools", origin: "questions", windowHours: 24 * 30, angle: () => "SEO outsourcing cost calculator for buyers" }), meta: { tool: f.meta?.tool } })),
  plan: (ctx, opp) => planOn(ctx, opp, { channels: ["overvoid_site"], actionKind: "original", metrics: ["tool_uses", "qualified_visits"], meta: { tool: opp.meta?.tool } }),
  validate: (c, wo, facts) => {
    const d = validate(c, wo, facts);
    if (/legiit\.com\/tools\b/.test(c.text)) d.push({ code: "login_gated_link", detail: "no link to the login-gated /tools" });
    return d;
  },
});

// 08 ---------------------------------------------------------------------------------------------
const F08 = fam({
  id: "08-landing-measurement", name: "Landing pages and measurement",
  sourceKinds: [S.OPS_HEALTH],
  triggers: ["preflight before every linked send", "a destination change", "tracking loss"],
  successEvent: "a new page is live at the expected version; an approved variant is live; a difference reaches the sample its own traffic requires",
  fromFindings: () => [],
  tickets: (_ctx, fs) => by(fs, "destination_failing", "tracking_loss").map((f) => ticket(f, f.kind)),
  plan: (ctx, opp) =>
    opp.work_kind === "modify_published"
      ? planChange(ctx, opp, { channels: ["overvoid_site"], metrics: ["qualified_visits"] })
      : planOn(ctx, opp, { channels: ["overvoid_site"], actionKind: "original", metrics: ["qualified_visits"] }),
});

// 09 ---------------------------------------------------------------------------------------------
const F09 = fam({
  id: "09-organic-social", name: "Organic social",
  sourceKinds: [S.DERIVATIVES],
  triggers: ["derivative tasks", "a time-limited finding", "matured results", "an evidence-based gap since the last post"],
  successEvent: "post id and public permalink",
  fromFindings: (ctx, fs) => by(fs, "new_long_form").map((f) => ({ ...opportunityFromFinding(ctx, f, { family: "09-organic-social", origin: "derivative", windowHours: 24 * 7, angle: (x) => x.summary }), destinationUrl: f.meta?.longFormUrl ?? destinationFor(ctx, productsFrom(f), null), meta: { derivedFrom: [f.meta?.actionId] } })),
  plan: (ctx, opp) => planOn(ctx, opp, { channels: SOCIAL, actionKind: "original", metrics: ENGAGE }),
});

// 10 ---------------------------------------------------------------------------------------------
const F10 = fam({
  id: "10-video-podcasts", name: "YouTube, podcasts and video",
  sourceKinds: [S.YOUTUBE_OWN, S.PODCAST_FEED],
  triggers: ["a new upload", "a video above or below its same-age baseline", "a new transcript"],
  successEvent: "a new video is public and processed; an approved metadata change is read back",
  fromFindings: (ctx, fs) => [
    ...by(fs, "retention_peak", "video_above_baseline", "new_episode").map((f) => ({ ...opportunityFromFinding(ctx, f, { family: "10-video-podcasts", origin: "video", windowHours: 24 * 7, angle: (x) => `Clip: ${x.summary}` }), meta: { clip: { videoId: f.meta?.videoId ?? null, start: f.meta?.start ?? null, end: f.meta?.end ?? null, enclosure: f.meta?.enclosure ?? null } } })),
    ...by(fs, "video_below_baseline").map((f) => ({ ...opportunityFromFinding(ctx, f, { family: "10-video-podcasts", origin: "video", workKind: "modify_published", linkFree: true, angle: (x) => `New packaging for ${x.url}` }), meta: { liveUrl: f.url, videoId: f.meta?.videoId, before: { title: f.meta?.title, thumbnail: f.meta?.thumbnail, description: f.meta?.description, tags: f.meta?.tags ?? null }, stateHash: f.meta?.stateHash ?? null } })),
  ],
  plan: (ctx, opp) =>
    opp.work_kind === "modify_published"
      ? planChange(ctx, opp, { channels: ["youtube"], metrics: ["views"], linkFree: true }, String(opp.meta?.videoId))
      : planOn(ctx, opp, { channels: ["youtube", "tiktok", "instagram", "facebook"], actionKind: "original", metrics: ["views", "engagements"], meta: { clip: opp.meta?.clip ?? null, vertical: true } }),
});

// 11 ---------------------------------------------------------------------------------------------
const F11 = fam({
  id: "11-brand-creative", name: "Brand and creative",
  sourceKinds: [],
  triggers: ["a creative dependency", "template fatigue", "a brand-kit change", "a new size"],
  successEvent: "the asset passes validators and is used in a verified send",
  fromFindings: () => [],
  plan: () => [],
  validate: (c, wo, facts) => [...validate(c, wo, facts), ...(c.imageText ?? []).filter((t) => t.length > 90).map((t) => ({ code: "overflow", detail: `on-image text too long: ${t.slice(0, 40)}…` }))],
});

// 12 ---------------------------------------------------------------------------------------------
const F12 = fam({
  id: "12-community", name: "Community",
  sourceKinds: [S.DISCOURSE_TOPICS, S.REDDIT_SEARCH],
  triggers: ["a matching question in an allowed community", "an unanswered forum topic", "a mention"],
  successEvent: "an approved reply is posted and is still up after the community's usual moderation time",
  fromFindings: (ctx, fs) =>
    fs
      .filter((f) => !["support", "refund", "dispute", "selling_question"].includes(f.kind)) // these go to staff, no marketing reply
      .filter((f) => f.kind === "question" && Number(f.meta?.metrics?.replies ?? f.meta?.replies ?? 0) === 0)
      .map((f) => ({
        ...opportunityFromFinding(ctx, f, { family: "12-community", origin: "community", workKind: "reply", linkFree: !!f.meta?.noPromotion, windowHours: 72, angle: (x) => `Answer: ${x.summary}` }),
        meta: { topicId: f.meta?.topicId ?? f.url, threadId: f.meta?.topicId ?? f.url, classification: forumClassification(f), noPromotion: !!f.meta?.noPromotion },
      })),
  tickets: (_ctx, fs) => fs.filter((f) => ["support", "refund", "dispute", "selling_question"].includes(f.kind)).map((f) => ticket(f, "support_routing", { note: "routed to staff; no marketing reply" })),
  plan: (ctx, opp) =>
    planOn(ctx, opp, { channels: ["forum", "reddit"], actionKind: "reply", metrics: ["post_still_up", "replies"], linkFree: !!opp.meta?.noPromotion }).map((w) => ({ ...w, conversationId: null, meta: { ...w.meta, classification: opp.meta?.classification, inReplyTo: opp.meta?.topicId, threadId: opp.meta?.threadId, decisionItemKey: `forum:${opp.meta?.topicId}` } })),
});

// 13 ---------------------------------------------------------------------------------------------
const F13 = fam({
  id: "13-paid", name: "Paid",
  sourceKinds: [S.PAID_ANGLES],
  triggers: ["a proven organic angle (draft)", "a breach on a managed campaign (reduce)", "a recorded approval (launch)", "spend drift (reconcile)"],
  successEvent: "the approved run delivered inside its cap and dates, spend reconciled",
  // A paid test of a proven organic angle: one proposal per angle and ads platform, to the same verified buyer
  // destination. The seller rule runs at intake, at the work order, at audience selection and at launch.
  fromFindings: (ctx, fs) =>
    by(fs, "proven_angle")
      .filter((f) => !!f.meta?.destination)
      .map((f) => ({
        ...opportunityFromFinding(ctx, f, { family: "13-paid", origin: "paid", workKind: "paid_launch", angle: (x) => `Paid test of a proven angle: ${x.summary.replace(/^Proven on [a-z_]+: /, "")}`, intents: (f.meta?.intents as string[] | undefined)?.length ? (f.meta.intents as string[]) : undefined }),
        destinationUrl: String(f.meta.destination),
        meta: { basedOn: f.meta.actionId, organic: { channel: f.meta.organicChannel, value: f.meta.value, baseline: f.baseline, url: f.url }, keywords: f.meta.keywords ?? [], country: f.meta.country ?? null },
      })),
  plan: (ctx, opp) => {
    // Search ads need keywords from evidence (search queries); without them only social placements are planned.
    const channels = (["google_ads", "meta_ads"] as const).filter((ch) => ch !== "google_ads" || (Array.isArray(opp.meta?.keywords) && opp.meta.keywords.length > 0));
    return planOn(ctx, opp, { channels, actionKind: "paid_launch", metrics: ["qualified_visits", "clicks", "spend_minor"], meta: { basedOn: opp.meta?.basedOn, organic: opp.meta?.organic, keywords: opp.meta?.keywords ?? [], country: opp.meta?.country ?? null } });
  },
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
  sourceKinds: [S.NEWSLETTER_MATERIAL, S.RETURN_DUE],
  triggers: ["enough verified items for a segment", "a verified event", "existing customers due a return campaign", "the previous issue's results"],
  successEvent: "provider message id, sent status, complaints inside the provider's threshold",
  fromFindings: (ctx, fs) => [
    ...by(fs, "newsletter_material").map((f) => ({ ...opportunityFromFinding(ctx, f, { family: "14-email", origin: "newsletter", workKind: "newsletter", windowHours: 24 * 7, angle: (x) => x.summary }), meta: { segment: f.meta?.segment, items: f.meta?.items } })),
    ...by(fs, "return_due").map((f) => ({ ...opportunityFromFinding(ctx, f, { family: "14-email", origin: "return", workKind: "return_campaign", windowHours: 24 * 7, objective: "buyer_return", intents: ["existing_customers"], angle: (x) => x.summary }), meta: { segment: f.meta?.segment } })),
  ],
  plan: (ctx, opp) => planOn(ctx, opp, { channels: ["email"], actionKind: opp.work_kind === "return_campaign" ? "return_campaign" : "newsletter", metrics: ["clicks", "qualified_visits", "complaints", "unsubscribes"], segment: String(opp.meta?.segment ?? "all"), meta: { items: opp.meta?.items ?? [] } }),
  validate: (c, wo, facts) => {
    const d = validate(c, wo, facts);
    if (/\b(coupon|code)\b[^.]*\b(expired|expires (yesterday|last))/i.test(c.text)) d.push({ code: "expired_offer", detail: "an expired coupon is removed before sending" });
    return d;
  },
});

// 15–17, 19: outreach families share the prospect source and plan cold outreach on the sending account.
function outreachFamily(id: "15-outreach" | "16-digital-pr" | "17-partnerships" | "19-creators", name: string, kinds: string[], triggers: string[], successEvent: string, sourceKinds: FamilyModule["sourceKinds"]): FamilyModule {
  return fam({
    id, name, sourceKinds, triggers, successEvent,
    fromFindings: (ctx, fs) => [
      // A cold message goes only to a contact whose eligibility the verified rules establish (contact-eligibility.ts).
      ...fs
        .filter((f) => kinds.includes(f.kind) && f.kind !== "press_request")
        .filter((f) => f.meta?.contact && f.meta?.eligibility?.status === "eligible")
        .map((f) => ({ ...opportunityFromFinding(ctx, f, { family: id, origin: "prospects", workKind: "cold_outreach", windowHours: 24 * 21, angle: (x) => x.summary, mentionTarget: f.url }), meta: { contact: f.meta.contact, contactName: f.meta?.title ?? null, pageUrl: f.url, eligibility: f.meta.eligibility, sequenceKind: id === "16-digital-pr" ? "pr" : id === "17-partnerships" ? "partner" : id === "19-creators" ? "creator" : "cold_outreach" } })),
      // A journalist's request is answered as a requested item (held for review A): drafted from verified material,
      // sent only to the platform's allowlisted reply address, and only where the platform's AI-pitch rule is recorded
      // as allowing it (PRESS_REQUESTS).
      ...(kinds.includes("press_request") ? fs : [])
        .filter((f) => f.kind === "press_request" && f.meta?.contact && f.meta?.contactBasis === "requested" && f.meta?.aiPitches === "allowed")
        .map((f) => ({ ...opportunityFromFinding(ctx, f, { family: id, origin: "press", workKind: "requested_item", windowHours: 48, angle: (x) => x.summary }), meta: { contact: f.meta.contact, pageUrl: f.url, requestedItem: "quote", requestedTopic: f.summary, conversationId: `press:${f.id}`, platform: f.meta?.platform ?? null } })),
    ],
    plan: (ctx, opp) =>
      opp.work_kind === "requested_item"
        ? planOn(ctx, opp, { channels: ["outreach", "email"], actionKind: "requested_item", metrics: ["reply", "placement_found"] }).filter((w) => w.operation === "gmail.messages.send").map((w) => ({ ...w, recipients: [{ id: String(opp.meta?.contact), address: String(opp.meta?.contact) }], conversationId: String(opp.meta?.conversationId), meta: { ...w.meta, requestedItem: opp.meta?.requestedItem, requestedTopic: opp.meta?.requestedTopic, conversationId: opp.meta?.conversationId, pageUrl: opp.meta?.pageUrl } }))
        : planOn(ctx, opp, { channels: ["outreach", "email"], actionKind: "cold_outreach", metrics: ["reply", "placement_found", "bounces", "complaints"] }).filter((w) => w.operation === "gmail.messages.send").map((w) => ({ ...w, recipients: [{ id: String(opp.meta?.contact), address: String(opp.meta?.contact) }], meta: { ...w.meta, sequenceKind: opp.meta?.sequenceKind, pageUrl: opp.meta?.pageUrl, eligibility: opp.meta?.eligibility ?? null } })),
  });
}
const F15 = outreachFamily("15-outreach", "Outreach", ["resource_page_omits_legiit", "dead_link_old_host", "unlinked_mention", "contribution_invitation"], ["a prospect opportunity", "a reply", "an evidence-based follow-up time for a non-responder"], "the placement is fetched and the mention or link found", [S.WEB_PROSPECTS]);
const F16 = outreachFamily("16-digital-pr", "Digital PR", ["press_request", "unlinked_mention", "data_story"], ["a matching request", "an unlinked mention", "a data-story opening"], "an earned placement is live; a pitch never counts", [S.PRESS_REQUESTS, S.WEB_PROSPECTS]);
const F17 = outreachFamily("17-partnerships", "Partnerships", ["partner_candidate"], ["a candidate whose audience overlap the evidence supports", "partner activity"], "the partner asset or listing is live", [S.WEB_PROSPECTS]);
const F19 = outreachFamily("19-creators", "Creators", ["outlier", "creator_candidate"], ["a creator outlier on a buyer problem", "a mention", "existing licensed content"], "creator content live with disclosure", [S.YOUTUBE_OUTLIERS]);

// 18 ---------------------------------------------------------------------------------------------
const F18 = fam({
  id: "18-affiliate-existing-sellers", name: "Affiliate and existing sellers",
  sourceKinds: [],
  triggers: ["programme terms change", "a verified existing seller has an audience", "a kit gets no clicks"],
  successEvent: "a partner placement that sends buyers to an existing service, with attribution intact",
  fromFindings: (ctx, fs) =>
    by(fs, "verified_seller_audience").map((f) => ({ ...opportunityFromFinding(ctx, f, { family: "18-affiliate-existing-sellers", origin: "sellers", workKind: "cold_outreach", objective: "buyer_distribution_by_existing_sellers", intents: ["existing_sellers"], angle: (x) => `Share pack for ${x.meta?.service ?? "your existing service"}: send buyers to it` }), destinationUrl: f.meta?.serviceUrl ?? null, meta: { contact: f.meta?.contact, sellerStatus: "verified_existing_seller", segment: f.meta?.segment ?? null, eligibility: firstPartyEligibility(f.meta?.subscribed === true, String(f.meta?.segment ?? "seller record")) } })),
  plan: (ctx, opp) =>
    planOn(ctx, opp, { channels: ["outreach", "email"], actionKind: "cold_outreach", metrics: ["placement_found", "qualified_visits"], sellerOnly: true, segment: (opp.meta?.segment as string) ?? null }).filter((w) => w.operation === "gmail.messages.send").map((w) => ({ ...w, recipients: [{ id: String(opp.meta?.contact), address: String(opp.meta?.contact), sellerStatus: String(opp.meta?.sellerStatus ?? "unknown") }], meta: { ...w.meta, eligibility: opp.meta?.eligibility ?? null } })),
  validate: (c, wo, facts) => {
    const d = validate(c, wo, facts);
    if (/\b(custom|special|higher) (commission|rate)\b/i.test(c.text)) d.push({ code: "custom_rate", detail: "no custom rate is offered" });
    return d;
  },
});

// 20 ---------------------------------------------------------------------------------------------
const F20 = fam({
  id: "20-events", name: "Events",
  sourceKinds: [S.EVENTS_VERIFIED],
  triggers: ["a verified event record", "its milestones", "a replay"],
  successEvent: "invitations delivered, replay clips published",
  fromFindings: (ctx, fs) => by(fs, "event_*").map((f) => ({ ...opportunityFromFinding(ctx, f, { family: "20-events", origin: "events", windowHours: 48, angle: (x) => x.summary }), destinationUrl: f.meta?.url ?? null, meta: { event: f.meta?.eventKey, milestone: f.meta?.milestone, qr: true } })),
  plan: (ctx, opp) => [...planOn(ctx, opp, { channels: ["email"], actionKind: "newsletter", metrics: ["clicks", "registrations"], segment: "all" }), ...planOn(ctx, opp, { channels: SOCIAL, actionKind: "original", metrics: ENGAGE })],
});

// 21 ---------------------------------------------------------------------------------------------
const LOCALE: Record<string, string> = { GB: "en-GB", AU: "en-AU", NZ: "en-NZ", IE: "en-IE", CA: "en-CA", IN: "en-IN" };
const F21 = fam({
  id: "21-international-experiments", name: "International and experiments",
  sourceKinds: [S.INTERNATIONAL_SIGNALS],
  triggers: ["country or language evidence", "a new surface", "a trial's decision date"],
  successEvent: "the trial reaches a decision at the sample its own data requires",
  fromFindings: (ctx, fs) =>
    by(fs, "country_opportunity").map((f) => {
      const locale = LOCALE[String(f.meta?.country)] ?? null;
      // A localized link-free awareness campaign needs no landing page; it is reported as awareness, not visits.
      return { ...opportunityFromFinding(ctx, f, { family: "21-international-experiments", origin: "international", linkFree: true, locale, windowHours: 24 * 14, angle: (x) => `For buyers in ${x.meta?.country}: ${x.summary}` }), meta: { country: f.meta?.country, linkFree: true } };
    }),
  plan: (ctx, opp) => planOn(ctx, opp, { channels: SOCIAL, actionKind: "original", metrics: ["engagements", "awareness"], linkFree: true }),
});

// 22 ---------------------------------------------------------------------------------------------
const F22 = fam({
  id: "22-operations-qa", name: "Operations, analytics and QA",
  sourceKinds: [S.OPS_HEALTH],
  triggers: ["every event", "every send", "health probes", "anomalies"],
  successEvent: "arithmetic invariants hold and coverage is reported",
  fromFindings: () => [],
  tickets: (_ctx, fs) => by(fs, "destination_failing", "tracking_loss").map((f) => ticket(f, f.kind)),
  plan: () => [],
});

export const FAMILIES: readonly FamilyModule[] = [F01, F02, F03, F04, F05, F06, F07, F08, F09, F10, F11, F12, F13, F14, F15, F16, F17, F18, F19, F20, F21, F22];

export type { FamilyContext, OpportunityDraft, OpportunityRow, Product };
export const _test = { brandDefects, HOUR };
