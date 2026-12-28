/**
 * The 22 family lead modules (plan section 12). Each owns its sources and turns findings into evidence-bearing
 * opportunities, plans work on granted operations only, and validates its network outputs. The engine applies
 * Chris's priorities, the seller gates, the review holds and every other rule; nothing here can weaken them.
 */
import { SELLER_ONLY_PRODUCTS, type Product } from "../core/types";
import type { AssetDraftContent, Defect, FamilyContext, FamilyModule, FindingRow, OpportunityDraft, OpportunityRow, TicketDraft, WorkOrderDraft } from "./types";
import { aboutBusiness, destinationFor, networkDefects, NOT_OFFERED_RELEVANCE, objectiveFor, offerFor, opportunityFromFinding, planCampaignPiece, planChange, planOn, productsFrom, serviceDestination, SOCIAL, relevanceFrom } from "./kit";
import { isCampaignPiece } from "./campaign-forms";
import * as S from "./sources";
import { brandDefects } from "./claims";
import { firstPartyEligibility } from "../core/policy/contact-eligibility";
import { CALCULATOR_ID, isLoginGatedToolsUrl, specFromFacts } from "../site/calculator";
import { assetIdForPage, assetIdForRedirect, contentHash } from "../site/document";

const HOUR = 3600_000;
const ENGAGE = ["engagements", "qualified_visits"];

const by = (fs: FindingRow[], ...kinds: string[]) => fs.filter((f) => kinds.some((k) => (k.endsWith("*") ? f.kind.startsWith(k.slice(0, -1)) : f.kind === k)));
const isBlog = (url: string) => /\/blog\//.test(url);
const ticket = (f: FindingRow, kind: string, detail: Record<string, unknown> = {}): TicketDraft => ({ url: f.url || "n/a", kind, detail: { summary: f.summary, quote: f.quote, ...detail }, dedupeKey: `${kind}:${f.url}:${f.kind}` });
const forumClassification = (f: FindingRow) => ({ class: "question", requestedItem: null, requestedTopic: f.summary.slice(0, 200), fee: null, proposesChris: false, language: String(f.meta?.language ?? "en").slice(0, 2), summary: f.summary.slice(0, 400) });

const validate = (c: AssetDraftContent, wo: WorkOrderDraft, facts: ReadonlyMap<string, unknown>): Defect[] => [...networkDefects(c, wo), ...brandDefects(c, facts)];

function fam(m: Omit<FamilyModule, "validate"> & { validate?: FamilyModule["validate"] }): FamilyModule {
  return { validate, ...m };
}

/**
 * The angle a follow-on builds on: the work's own angle, without the result summary's prefix and without the
 * follow-on prefix of earlier generations. A follow-on of a follow-on keeps the original angle (and the conversation
 * it answers) instead of stacking prefixes until the summary's length cuts the original off.
 */
export function followOnAngle(summary: string): string {
  return summary.replace(/^Worked on [a-z_]+: /, "").replace(/^(?:Build on what worked: )+/, "");
}

// 01 ---------------------------------------------------------------------------------------------
const F01 = fam({
  id: "01-virtual-cmo", name: "Virtual CMO",
  sourceKinds: [S.RESULTS_REVIEW],
  triggers: ["an opportunity qualifies", "a window is closing", "a fact changes", "verified results arrive", "capacity frees up", "nightly roll-forward of the calendar"],
  successEvent: "every channel reaches its daily minimum of finished work, published or saved as a draft the team can use as it is, and held work sits in the right list",
  fromFindings: (ctx, fs) =>
    by(fs, "result_above_baseline").map((f) => ({
      ...opportunityFromFinding(ctx, f, { family: "01-virtual-cmo", origin: "results", channel: f.meta.channel, accountId: f.meta.accountId, angle: (x) => `Build on what worked: ${followOnAngle(x.summary)}`, windowHours: 72 }),
      destinationUrl: f.meta.destination ?? destinationFor(ctx, productsFrom(f), null),
      meta: { followOn: f.meta.actionId, basedOn: f.baseline },
    })),
  // A campaign's piece goes out in the form and on the channel its plan chose, on the operation that carries that form.
  plan: (ctx, opp) => (isCampaignPiece(opp.meta) ? planCampaignPiece(ctx, opp) : planOn(ctx, opp, { channels: opp.channel ? [opp.channel] : SOCIAL, actionKind: "original", metrics: ENGAGE })),
});

/**
 * What was found on one page is one conversation: it opens one piece of work, led by what a buyer asks there (then the
 * stronger evidence), with everything found on the page as its evidence. Three findings in one thread are not three
 * reasons to post. Where somebody there asks for something Legiit does, a request there for something it does not do
 * is no evidence for that work: it stays on record and is left out.
 */
function onePerConversation(ctx: FamilyContext, fs: FindingRow[]): Array<{ lead: FindingRow; all: FindingRow[] }> {
  const pages = new Map<string, FindingRow[]>();
  for (const f of fs) pages.set(f.url || f.id, [...(pages.get(f.url || f.id) ?? []), f]);
  return [...pages.values()].map((found) => {
    const offered = found.filter((f) => !offerFor(ctx, f).notOffered);
    const all = [...(offered.some((f) => f.meta?.service) ? offered : found)].sort((a, b) => relevanceFrom(b) - relevanceFrom(a) || b.evidence_strength - a.evidence_strength || a.id.localeCompare(b.id));
    return { lead: all[0]!, all };
  });
}

// 02 ---------------------------------------------------------------------------------------------
const F02 = fam({
  id: "02-research-listening", name: "Research and listening",
  sourceKinds: [S.X_SEARCH, S.BLUESKY_SEARCH, S.REDDIT_SEARCH, S.YOUTUBE_OUTLIERS, S.WEB_SEARCH, S.WEB_DEMAND],
  triggers: ["a source cursor falls due", "a change is found", "coverage of a priority audience thins"],
  successEvent: "a finding is used by a work order inside its freshness window",
  fromFindings: (ctx, fs) =>
    onePerConversation(ctx, fs.filter((f) => f.kind !== "research_benchmark")) // another business's benchmark is research, never applied as fact
      .map(({ lead: f, all }) => ({ ...opportunityFromFinding(ctx, f, { family: "02-research-listening", origin: "listening", windowHours: f.kind === "outlier" ? 72 : 48, meta: (x) => ({ service: x.meta?.service ?? null, country: x.meta?.country ?? null }) }), findingIds: all.map((x) => x.id) }))
      // What has nothing to do with anything Legiit sells stays on record below the relevance every item needs (D-121).
      .map((o, i, list) => (aboutBusiness(ctx, fs.find((f) => f.id === list[i]!.findingIds[0])!) ? o : { ...o, components: { ...o.components, audienceRelevance: Math.min(NOT_OFFERED_RELEVANCE, Number(o.components.audienceRelevance ?? 0)) } })),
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
  sourceKinds: [S.GSC_PAGES, S.BING_QUERIES, S.LEGIIT_RENDER, S.BLOG_INVENTORY, S.BLOG_REVISIONS],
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
    ...by(fs, "ai_competitor_only").map((f) => opportunityFromFinding(ctx, f, { family: "05-ai-search", origin: "ai_panel", windowHours: 24 * 30, angle: (x) => `Answer the buyer question "${x.meta?.question}" from verified facts`, meta: (x) => ({ topic: x.meta?.question ?? null }) })),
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
    ...by(fs, "content_gap").map((f) => opportunityFromFinding(ctx, f, { family: "06-editorial", origin: "editorial", windowHours: 24 * 30, angle: (x) => `Article: ${x.meta?.topic ?? x.summary}`, meta: (x) => ({ topic: x.meta?.topic ?? x.summary }) })),
    // An existing post on the topic gets a refresh of the same URL, prepared and held, never a duplicate.
    ...by(fs, "refresh_candidate").map((f) => ({ ...opportunityFromFinding(ctx, f, { family: "06-editorial", origin: "editorial", workKind: "modify_published", linkFree: true, angle: (x) => `Refresh ${x.meta?.existingUrl}: ${x.meta?.topic}` }), meta: { liveUrl: f.meta.existingUrl, before: { title: f.meta.existingTitle }, stateHash: f.meta?.stateHash ?? null } })),
  ],
  plan: (ctx, opp) =>
    opp.work_kind === "modify_published"
      ? planChange(ctx, opp, { channels: ["legiit_blog"], metrics: ["clicks"], linkFree: true })
      : planOn(ctx, opp, { channels: ["legiit_blog", "overvoid_site"], actionKind: "original", metrics: ["qualified_visits", "clicks"] }).slice(0, 1),
});

// 07 ---------------------------------------------------------------------------------------------
/** The buyer SEO outsourcing cost calculator: one page on Overvoid's own site, built by code from verified prices. */
const CALCULATOR_SLUG = "seo-outsourcing-cost-calculator";
const isToolsPage = isLoginGatedToolsUrl;
const liveSiteTarget = (slug: string, stateHash: string) => ({ assetId: assetIdForPage(slug), url: `/${slug}`, stateHash });

/**
 * The calculator's buyer destination: a verified healthy Legiit.com buyer destination for the marketplace, an SEO one
 * when the directory has it, never the login-gated /tools. None verified: the page waits (no page ships without it).
 */
function calculatorDestination(ctx: FamilyContext): string | null {
  const ok = ctx.destinations.filter((d) => d.status === "healthy" && (d.destinationClass === "buyer" || d.destinationClass === "neutral") && d.product === "marketplace" && d.group === "legiit_com" && !isToolsPage(d.url));
  // The whole SEO category first: any other page named for SEO (press release distribution was one) is one service only.
  const whole = ok.find((d) => /\/categories\/seo\/?$/i.test(d.url));
  return (whole ?? ok.find((d) => /\bseo\b/i.test(`${d.url} ${d.title ?? ""}`)) ?? ok[0])?.url ?? null;
}

/** Plans on one site write operation of the opportunity's account (a page change and a redirect are different ops). */
const onSite = (ctx: FamilyContext, opp: OpportunityRow, operation: string, spec: Omit<Parameters<typeof planOn>[2], "channels">) =>
  planOn(ctx, opp, { ...spec, channels: ["overvoid_site"], onePerChannel: false }).filter((w) => w.operation === operation).slice(0, 1);

const F07 = fam({
  id: "07-free-tools", name: "Free tools",
  sourceKinds: [S.COMPUTABLE_QUESTIONS, S.TOOL_PRICES],
  triggers: ["a recurring question with a computable answer", "tool-intent queries", "a verified catalogue price changes under a live calculator"],
  successEvent: "the tool is live and its first verified use events arrive",
  fromFindings: (ctx, fs) => [
    ...by(fs, "computable_question")
      .filter((f) => f.meta?.tool === CALCULATOR_ID)
      .map((f) => ({ ...opportunityFromFinding(ctx, f, { family: "07-free-tools", origin: "questions", channel: "overvoid_site", objective: "buyer_acquisition", windowHours: 24 * 30, angle: () => "SEO outsourcing cost calculator for buyers" }), destinationUrl: calculatorDestination(ctx), meta: { tool: f.meta?.tool } })),
    // New verified prices under the live calculator: the same page with the new spec, held for review B.
    ...by(fs, "tool_prices_changed").map((f) => {
      const o = opportunityFromFinding(ctx, f, { family: "07-free-tools", origin: "tools", workKind: "modify_published", channel: "overvoid_site", accountId: f.meta?.accountId ?? null, linkFree: true, angle: (x) => `Update the calculator on /${x.meta?.slug} to the verified prices` });
      return { ...o, meta: { ...o.meta, slug: f.meta?.slug, stateHash: f.meta?.stateHash, specHash: f.meta?.specHash, before: { changes: f.meta?.changes ?? [] } } };
    }),
  ],
  plan: (ctx, opp) => {
    if (opp.work_kind === "modify_published") {
      const page = ctx.sitePages?.find((p) => p.slug === opp.meta?.slug);
      // The page changed since the finding: the source raises a new finding for its new state.
      if (!page || page.stateHash !== opp.meta?.stateHash || page.kind !== "tool") return [];
      const tool = specFromFacts(ctx.prices ?? [], Number(page.tool?.customRows) || 1);
      if (contentHash(tool) === page.toolHash) return [];
      return onSite(ctx, { ...opp, account_id: page.accountId }, "site.pages.update", { actionKind: "modify_published", metrics: ["tool_uses"], linkFree: true, meta: { request: { site: { slug: page.slug, change: { kind: "tool" }, tool } } } }).map((w) => ({ ...w, liveTarget: liveSiteTarget(page.slug, page.stateHash), meta: { ...w.meta, before: opp.meta?.before ?? null } }));
    }
    if (ctx.sitePages?.some((p) => p.slug === CALCULATOR_SLUG)) return []; // already live: new prices arrive as updates
    const destination = calculatorDestination(ctx);
    if (!destination) return [];
    // Prices only from verified catalogue facts; a service without one is priced by the buyer's own quote.
    const tool = specFromFacts(ctx.prices ?? []);
    return onSite(ctx, { ...opp, destination_url: destination }, "site.pages.publish", { actionKind: "original", metrics: ["tool_uses", "qualified_visits"], meta: { tool: CALCULATOR_ID, request: { site: { slug: CALCULATOR_SLUG, kind: "tool", tool, ctaType: "hire_freelancer", ctaText: "Find an SEO provider on Legiit" } } } });
  },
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

const SITE_CHANGE: Record<string, string> = { site_destination_unhealthy: "cta", site_redirect_unhealthy: "redirect", site_variant_ready: "variant", site_variant_underperforming: "revert_variant" };

const F08 = fam({
  id: "08-landing-measurement", name: "Landing pages and measurement",
  sourceKinds: [S.OPS_HEALTH, S.SITE_PAGES],
  triggers: ["preflight before every linked send", "a destination change", "tracking loss", "a live page's destination stops being healthy", "a page's own traffic supports a variant test", "a live variant underperforms its control"],
  successEvent: "a new page is live at the expected version; an approved variant is live; a difference reaches the sample its own traffic requires",
  fromFindings: (ctx, fs) =>
    by(fs, ...Object.keys(SITE_CHANGE)).flatMap((f) => {
      const change = SITE_CHANGE[f.kind]!;
      const moves = change === "cta" || change === "redirect";
      const to = moves ? replacementFor(ctx, f) : null;
      if (moves && !to) return []; // no healthy destination with the same intent: ticketed, nothing changes
      const where = change === "redirect" ? String(f.meta?.path) : `/${f.meta?.slug}`;
      const angle = change === "cta" ? `Move the call to action on ${where} to a healthy destination` : change === "redirect" ? `Point ${where} at a healthy destination` : change === "variant" ? `A variant of ${where}: ${f.meta?.title ?? ""}` : `Withdraw the underperforming variant on ${where}`;
      // A variant or a revert changes a page, not where it leads: the work serves what the page's own call to action
      // serves (its product and objective). A page with no call to action is awareness (OD-06).
      const pageCta = moves ? null : (ctx.sitePages?.find((p) => p.slug === f.meta?.slug)?.ctaHref ?? null);
      const ctaDest = pageCta ? ctx.destinations.find((d) => S.destinationBase(d.url) === S.destinationBase(pageCta)) : undefined;
      const pageProducts: Product[] = ctaDest?.product ? [ctaDest.product as Product] : [];
      const o = opportunityFromFinding(ctx, f, { family: "08-landing-measurement", origin: "site", workKind: "modify_published", channel: "overvoid_site", accountId: f.meta?.accountId ?? null, linkFree: !moves, objective: moves ? "buyer_acquisition" : pageCta ? objectiveFor(pageProducts, false) : undefined, angle: () => angle });
      return [{ ...o, products: o.products.length ? o.products : pageProducts, destinationUrl: to, meta: { ...o.meta, siteChange: change, slug: f.meta?.slug ?? null, path: f.meta?.path ?? null, stateHash: f.meta?.stateHash, share: f.meta?.share ?? null, redirectStatus: f.meta?.status ?? null, before: moves ? { destination: f.meta?.oldUrl } : null } }];
    }),
  tickets: (ctx, fs) => [
    ...by(fs, "destination_failing", "tracking_loss").map((f) => ticket(f, f.kind)),
    ...by(fs, "site_destination_unhealthy", "site_redirect_unhealthy").filter((f) => !replacementFor(ctx, f)).map((f) => ticket(f, "site_destination_without_replacement", { oldUrl: f.meta?.oldUrl, product: f.meta?.product ?? null })),
  ],
  plan: (ctx, opp) => {
    const change = opp.meta?.siteChange as string | undefined;
    if (!change) {
      return opp.work_kind === "modify_published"
        ? planChange(ctx, opp, { channels: ["overvoid_site"], metrics: ["qualified_visits"] })
        : planOn(ctx, opp, { channels: ["overvoid_site"], actionKind: "original", metrics: ["qualified_visits"] });
    }
    if (change === "redirect") {
      const r = ctx.siteRedirects?.find((x) => x.path === opp.meta?.path);
      if (!r || r.stateHash !== opp.meta?.stateHash) return [];
      return onSite(ctx, { ...opp, account_id: r.accountId }, "site.redirects.set", { actionKind: "modify_published", metrics: ["qualified_visits"], meta: { request: { site: { redirect: { path: r.path, status: r.status } } } } }).map((w) => ({ ...w, liveTarget: { assetId: assetIdForRedirect(r.path), url: r.path, stateHash: r.stateHash }, meta: { ...w.meta, before: { target: r.target, status: r.status } } }));
    }
    const page = ctx.sitePages?.find((p) => p.slug === opp.meta?.slug);
    // The page changed since the finding: the source raises a new finding for its new state, if one is still due.
    if (!page || page.stateHash !== opp.meta?.stateHash) return [];
    if (change === "variant" && (page.variant || !(Number(opp.meta?.share) > 0 && Number(opp.meta?.share) < 1))) return [];
    if (change === "revert_variant" && !page.variant) return [];
    const site = change === "variant" ? { slug: page.slug, change: { kind: "variant", share: Number(opp.meta?.share) } } : { slug: page.slug, change: { kind: change } };
    const metrics = change === "cta" ? ["qualified_visits"] : ["cta_clicks", "qualified_visits"];
    return onSite(ctx, { ...opp, account_id: page.accountId }, "site.pages.update", { actionKind: "modify_published", metrics, linkFree: change !== "cta", meta: { request: { site } } }).map((w) => ({ ...w, liveTarget: liveSiteTarget(page.slug, page.stateHash), meta: { ...w.meta, before: opp.meta?.before ?? { title: page.title, cta: page.ctaHref, variant: page.variant } } }));
  },
});

// 09 ---------------------------------------------------------------------------------------------
const F09 = fam({
  id: "09-organic-social", name: "Organic social",
  sourceKinds: [S.DERIVATIVES, S.SOCIAL_NEEDS],
  triggers: ["derivative tasks", "a time-limited finding", "matured results", "an evidence-based gap since the last post"],
  successEvent: "post id and public permalink",
  // Derivative posts send people where the long form sends them: its own Legiit destination while that page is still
  // healthy, else a healthy page of the same product (else they wait for one). The long form is the source.
  // A need several buyers voiced, or a question an answer engine answers without Legiit, is answered in an original post
  // of its own: no long form, blog access or earlier campaign is needed first.
  fromFindings: (ctx, fs) => [
    ...by(fs, "recurring_need", "unanswered_question").map((f) => opportunityFromFinding(ctx, f, { family: "09-organic-social", origin: "buyer_need", windowHours: 24 * 14, meta: (x) => ({ service: x.meta?.service ?? null, sources: x.meta?.sources ?? null }) })),
    ...by(fs, "new_long_form").map((f) => {
      const o = opportunityFromFinding(ctx, f, { family: "09-organic-social", origin: "derivative", windowHours: 24 * 7, angle: (x) => x.summary });
      // An article on Legiit's blog is its own destination: it enters the directory and is rendered first, and the post
      // waits for that check rather than pointing somewhere else. Reading it is a visit to Legiit.com, so it is judged as
      // work for Legiit's own audience (a labelled starting assumption, D-110); who reads it stays unknown.
      const article = typeof f.meta?.article === "string" ? f.meta.article : null;
      if (article) {
        const ready = ctx.destinations.some((d) => d.url === article);
        return {
          ...o,
          destinationUrl: ready ? article : null,
          registerDestinations: ready ? [] : [{ url: article, product: null, destinationClass: "buyer" as const }],
          components: { ...o.components, audienceRelevance: Math.max(0.8, Number(o.components.audienceRelevance ?? 0)) },
          meta: { ...o.meta, longFormUrl: article, exactDestination: article, awaitingDestination: ready ? undefined : o.products },
        };
      }
      const own = typeof f.meta?.destinationUrl === "string" && ctx.destinations.some((d) => d.url === f.meta?.destinationUrl) ? (f.meta.destinationUrl as string) : null;
      return { ...o, destinationUrl: own ?? o.destinationUrl, meta: { ...o.meta, derivedFrom: [f.meta?.actionId], longFormUrl: f.meta?.longFormUrl ?? null } };
    }),
  ],
  plan: (ctx, opp) => planOn(ctx, opp, { channels: SOCIAL, actionKind: "original", metrics: ENGAGE }),
});

// 10 ---------------------------------------------------------------------------------------------
const F10 = fam({
  id: "10-video-podcasts", name: "YouTube, podcasts and video",
  sourceKinds: [S.YOUTUBE_OWN, S.PODCAST_FEED, S.PODCAST_SHOWS, S.WEB_SEARCH],
  triggers: ["a new upload", "a video above or below its same-age baseline", "a new transcript", "a show that books guests"],
  successEvent: "a new video is public and processed; an approved metadata change is read back",
  fromFindings: (ctx, fs) => [
    ...by(fs, "retention_peak", "video_above_baseline", "new_episode").map((f) => ({ ...opportunityFromFinding(ctx, f, { family: "10-video-podcasts", origin: "video", windowHours: 24 * 7, angle: (x) => `Clip: ${x.summary}` }), meta: { clip: { videoId: f.meta?.videoId ?? null, start: f.meta?.start ?? null, end: f.meta?.end ?? null, enclosure: f.meta?.enclosure ?? null }, existing: { url: f.url, title: f.meta?.title ?? f.summary.replace(/^New episode: /, ""), description: f.meta?.description ?? null, transcript: f.meta?.transcript ?? null } } })),
    // New packaging for a video trailing its same-age baseline: one concept per trailing packaging state. The next
    // concept comes only from a reading under the new packaging, after the change itself was measured (selection),
    // so how many concepts a video gets follows the channel's own results, not a fixed number.
    ...by(fs, "video_below_baseline").map((f) => ({ ...opportunityFromFinding(ctx, f, { family: "10-video-podcasts", origin: "video", workKind: "modify_published", linkFree: true, angle: (x) => `New packaging for "${String(x.meta?.title ?? x.url).slice(0, 80)}"` }), meta: { liveUrl: f.url, videoId: f.meta?.videoId, before: { title: f.meta?.title, thumbnail: f.meta?.thumbnail, description: f.meta?.description, tags: f.meta?.tags ?? null }, stateHash: f.meta?.stateHash ?? null } })),
    // Shows: a guest pitch proposes Chris (rule C: he approves the exact pitch and named recipients together); any
    // other show page is a pitch for a mention under the outreach rules. Only contacts whose eligibility the verified
    // rules establish are pitched.
    // (In this family these kinds come only from the shows source.)
    ...fs
      .filter((f) => ["podcast_guest_invitation", "unlinked_mention", "resource_page_omits_legiit", "dead_link_old_host", "contribution_invitation"].includes(f.kind))
      .filter((f) => f.meta?.contact && f.meta?.eligibility?.status === "eligible")
      .map((f) => {
        const guest = f.kind === "podcast_guest_invitation";
        return { ...opportunityFromFinding(ctx, f, { family: "10-video-podcasts", origin: "shows", workKind: "cold_outreach", linkFree: guest, windowHours: 24 * 21, angle: (x) => (guest ? `Guest pitch for Chris M. Walker: ${x.meta?.title ?? x.url}` : x.summary), mentionTarget: f.url }), meta: { contact: f.meta.contact, contactName: f.meta?.title ?? null, pageUrl: f.url, eligibility: f.meta.eligibility, sequenceKind: "podcast_pitch", proposesChris: guest } };
      }),
  ],
  plan: (ctx, opp) =>
    opp.work_kind === "modify_published"
      ? planChange(ctx, opp, { channels: ["youtube"], metrics: ["views"], linkFree: true, meta: { newThumbnail: true, afterMeasured: true } }, String(opp.meta?.videoId))
      : opp.work_kind === "cold_outreach"
        ? planOn(ctx, opp, { channels: ["outreach", "email"], actionKind: "cold_outreach", metrics: ["reply", "placement_found", "bounces", "complaints"] }).filter((w) => w.operation === "gmail.messages.send").map((w) => ({ ...w, recipients: [{ id: String(opp.meta?.contact), address: String(opp.meta?.contact) }], meta: { ...w.meta, sequenceKind: "podcast_pitch", proposesChris: opp.meta?.proposesChris === true, pageUrl: opp.meta?.pageUrl, eligibility: opp.meta?.eligibility ?? null } }))
        : planOn(ctx, opp, { channels: ["youtube", "tiktok", "instagram", "facebook"], actionKind: "original", metrics: ["views", "engagements"], meta: { clip: opp.meta?.clip ?? null, vertical: true } }),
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
  triggers: ["a creative dependency", "template fatigue", "a brand-kit change", "a new size"],
  successEvent: "the asset passes validators and is used in a verified send",
  fromFindings: () => [],
  plan: () => [],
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
    planOn(ctx, opp, { channels: ["forum", "reddit"], actionKind: "reply", metrics: ["post_still_up", "replies"], linkFree: !!opp.meta?.noPromotion }).map((w) => ({ ...w, conversationId: null, meta: { ...w.meta, classification: opp.meta?.classification, inReplyTo: opp.meta?.topicId, threadId: opp.meta?.threadId, decisionItemKey: `forum:${opp.meta?.topicId}`, disclose: true, noPromotion: !!opp.meta?.noPromotion } })),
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
    return planOn(ctx, opp, { channels, actionKind: "paid_launch", metrics: ["qualified_visits", "clicks", "spend_minor"], descriptors: Array.isArray(opp.meta?.keywords) ? opp.meta.keywords.map(String) : [], meta: { basedOn: opp.meta?.basedOn, organic: opp.meta?.organic, keywords: opp.meta?.keywords ?? [], country: opp.meta?.country ?? null } });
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
    ...by(fs, "newsletter_material").map((f) => ({ ...opportunityFromFinding(ctx, f, { family: "14-email", origin: "newsletter", workKind: "newsletter", windowHours: 24 * 7, angle: (x) => x.summary }), meta: { segment: f.meta?.segment, audienceAccount: f.meta?.audienceAccount ?? null, items: f.meta?.items } })),
    ...by(fs, "return_due").map((f) => ({ ...opportunityFromFinding(ctx, f, { family: "14-email", origin: "return", workKind: "return_campaign", windowHours: 24 * 7, objective: "buyer_return", intents: ["existing_customers"], angle: (x) => x.summary }), meta: { segment: f.meta?.segment, audienceAccount: f.meta?.audienceAccount ?? null, ...(f.meta?.draftOnly === true ? { draftOnly: true } : {}) } })),
  ],
  // A return campaign is judged first on the returning visits it brings (classed per visit from evidence); where no
  // visit's status is known, on qualified visits.
  // An issue about a seller-only product (Seller Plus, seller advertising) is planned for existing sellers only: never
  // widened; whether its audience is the first-party seller record is judged at the audience gate (skipped if not).
  //
  // The issue goes from the account its audience is recorded on: an email list, or one of Legiit's opted-in push
  // segments (docs/contracts/placements-api.md). With an audience on the push interface's account, an on-site placement
  // for the same audience (by its intents) accompanies the issue for the opportunity's own window, where that account
  // holds the placement grant and the work has a buyer destination; seller-only work gets none (Legiit's placement
  // audience cannot be checked against the first-party seller record).
  plan: (ctx, opp) => {
    // An email written before any customer list is recorded is a draft to read, never an issue to send (D-106).
    if (opp.meta?.draftOnly === true && !ctx.granted.every((g) => g.status === "preview")) return [];
    const sellerOnly = ((opp.products ?? []) as Product[]).some((p) => SELLER_ONLY_PRODUCTS.has(p)) || opp.objective === "existing_seller_monetization";
    const isReturn = opp.work_kind === "return_campaign";
    const audienceAccount = typeof opp.meta?.audienceAccount === "string" && opp.meta.audienceAccount ? opp.meta.audienceAccount : null;
    const on = audienceAccount ? { ...opp, account_id: audienceAccount } : opp;
    const segment = String(opp.meta?.segment ?? "all");
    const drafts = planOn(ctx, on, { channels: audienceAccount ? ["email", "push"] : ["email"], actionKind: isReturn ? "return_campaign" : "newsletter", metrics: isReturn ? ["qualified_visits_returning", "qualified_visits", "clicks", "complaints", "unsubscribes"] : ["clicks", "qualified_visits", "complaints", "unsubscribes"], segment, sellerOnly, meta: { items: opp.meta?.items ?? [] } })
      // A push reports no complaints or unsubscribes of its own (Legiit's opt-out is the subscriber's browser or app).
      .map((d) => (d.channel === "push" ? { ...d, measurement: { ...d.measurement, metrics: isReturn ? ["qualified_visits_returning", "qualified_visits", "clicks"] : ["clicks", "qualified_visits"] } } : d));
    const placements = audienceAccount && !sellerOnly && opp.destination_url ? planOn(ctx, on, { channels: ["push"], actionKind: "original", metrics: isReturn ? ["qualified_visits_returning", "qualified_visits", "clicks", "impressions"] : ["clicks", "qualified_visits", "impressions"], segment, meta: { items: opp.meta?.items ?? [], placement: true } }) : [];
    return sellerOnly ? drafts.map((d) => ({ ...d, audience: { ...d.audience, intents: ["existing_sellers"] } })) : [...drafts, ...placements];
  },
  // An expired coupon is removed before sending by the offer check every creative passes (claims.ts offerDefects).
  validate,
});

// 15–17, 19: outreach families share the prospect source and plan cold outreach on the sending account.
// A partner candidate's angle carries the programme the page invites us into, so the intake seller gate reads what
// the partnership would be: a "partner" programme that recruits people to sell is retired before scoring.
function outreachFamily(id: "15-outreach" | "16-digital-pr" | "17-partnerships", name: string, kinds: string[], triggers: string[], successEvent: string, sourceKinds: FamilyModule["sourceKinds"]): FamilyModule {
  return fam({
    id, name, sourceKinds, triggers, successEvent,
    fromFindings: (ctx, fs) => [
      // A cold message goes only to a contact whose eligibility the verified rules establish (contact-eligibility.ts).
      ...fs
        .filter((f) => kinds.includes(f.kind) && f.kind !== "press_request")
        .filter((f) => f.meta?.contact && f.meta?.eligibility?.status === "eligible")
        .map((f) => ({ ...opportunityFromFinding(ctx, f, { family: id, origin: "prospects", workKind: "cold_outreach", windowHours: 24 * 21, angle: (x) => (x.kind === "partner_candidate" && x.meta?.partnerExcerpt ? `${x.summary}. Their programme: ${x.meta.partnerExcerpt}` : x.summary), mentionTarget: f.url }), meta: { contact: f.meta.contact, contactName: f.meta?.title ?? null, pageUrl: f.url, eligibility: f.meta.eligibility, sequenceKind: id === "16-digital-pr" ? "pr" : id === "17-partnerships" ? "partner" : "cold_outreach" } })),
      // A journalist's request is answered as a requested item (held for review A): drafted from verified material,
      // sent only to the platform's allowlisted reply address, and only where the platform's AI-pitch rule is recorded
      // as allowing it (PRESS_REQUESTS).
      ...(kinds.includes("press_request") ? fs : [])
        .filter((f) => f.kind === "press_request" && f.meta?.contact && f.meta?.contactBasis === "requested" && f.meta?.aiPitches === "allowed")
        .map((f) => ({ ...opportunityFromFinding(ctx, f, { family: id, origin: "press", workKind: "requested_item", windowHours: 48, angle: (x) => x.summary }), meta: { contact: f.meta.contact, pageUrl: f.url, requestedItem: "quote", requestedTopic: f.summary, decisionItemKey: `press:${f.id}`, threadId: f.meta?.threadId ?? null, subject: f.meta?.subject ? `Re: ${String(f.meta.subject).replace(/^re:\s*/i, "")}` : null, platform: f.meta?.platform ?? null } })),
    ],
    plan: (ctx, opp) =>
      opp.work_kind === "requested_item"
        ? planOn(ctx, opp, { channels: ["outreach", "email"], actionKind: "requested_item", metrics: ["reply", "placement_found"] }).filter((w) => w.operation === "gmail.messages.send").map((w) => ({ ...w, recipients: [{ id: String(opp.meta?.contact), address: String(opp.meta?.contact) }], meta: { ...w.meta, requestedItem: opp.meta?.requestedItem, requestedTopic: opp.meta?.requestedTopic, decisionItemKey: opp.meta?.decisionItemKey, threadId: opp.meta?.threadId ?? null, subject: opp.meta?.subject ?? null, pageUrl: opp.meta?.pageUrl } }))
        : planOn(ctx, opp, { channels: ["outreach", "email"], actionKind: "cold_outreach", metrics: ["reply", "placement_found", "bounces", "complaints"] }).filter((w) => w.operation === "gmail.messages.send").map((w) => ({ ...w, recipients: [{ id: String(opp.meta?.contact), address: String(opp.meta?.contact) }], meta: { ...w.meta, sequenceKind: opp.meta?.sequenceKind, pageUrl: opp.meta?.pageUrl, eligibility: opp.meta?.eligibility ?? null } })),
  });
}
const F15 = outreachFamily("15-outreach", "Outreach", ["resource_page_omits_legiit", "dead_link_old_host", "unlinked_mention", "contribution_invitation"], ["a prospect opportunity", "a reply", "an evidence-based follow-up time for a non-responder"], "the placement is fetched and the mention or link found", [S.WEB_PROSPECTS, S.WEB_SEARCH]);
const F16 = outreachFamily("16-digital-pr", "Digital PR", ["press_request", "unlinked_mention", "data_story"], ["a matching request", "an unlinked mention", "a data-story opening"], "an earned placement is live; a pitch never counts", [S.PRESS_REQUESTS, S.WEB_PROSPECTS, S.WEB_SEARCH]);
const F17 = outreachFamily("17-partnerships", "Partnerships", ["partner_candidate"], ["a candidate whose audience overlap the evidence supports", "partner activity"], "the partner asset or listing is live", [S.WEB_PROSPECTS, S.WEB_SEARCH]);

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
  sourceKinds: [S.YOUTUBE_CREATORS],
  triggers: ["a creator whose video answers a buyer question", "a creator's mention of Legiit", "a reply in a creator conversation"],
  successEvent: "creator content live with disclosure",
  fromFindings: (ctx, fs) =>
    fs
      .filter((f) => f.kind === "creator_candidate" && f.meta?.contact && f.meta?.eligibility?.status === "eligible")
      .map((f) => {
        const base = opportunityFromFinding(ctx, f, { family: "19-creators", origin: "creators", workKind: "cold_outreach", windowHours: 24 * 21, angle: (x) => `${x.summary}. Their channel says: ${String(x.meta?.channelExcerpt ?? "").slice(0, 300)}`, mentionTarget: f.url });
        return {
          ...base,
          // The creator judgement (sources.ts judgeCreator): relevance from quoted overlap and fit, risk and cost from
          // what they say about paid work; evidence strength is the quality against their own uploads.
          components: { ...base.components, ...(f.meta?.components as Record<string, number> | undefined) },
          meta: { ...base.meta, contact: f.meta.contact, contactName: f.meta?.channelTitle ?? null, pageUrl: f.url, eligibility: f.meta.eligibility, sequenceKind: "creator", creator: { overlapTerms: f.meta?.overlapTerms ?? [], fit: f.meta?.fit ?? null, quality: f.meta?.quality ?? null, cost: f.meta?.cost ?? null } },
        };
      }),
  plan: (ctx, opp) =>
    planOn(ctx, opp, { channels: ["outreach", "email"], actionKind: "cold_outreach", metrics: ["reply", "placement_found", "disclosure_found", "bounces", "complaints"] })
      .filter((w) => w.operation === "gmail.messages.send")
      .map((w) => ({ ...w, recipients: [{ id: String(opp.meta?.contact), address: String(opp.meta?.contact) }], meta: { ...w.meta, sequenceKind: "creator", contactName: opp.meta?.contactName ?? null, pageUrl: opp.meta?.pageUrl, eligibility: opp.meta?.eligibility ?? null } })),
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
  sourceKinds: [S.LEGIIT_CATALOG],
  triggers: ["programme terms change", "a verified existing seller has an audience", "a kit gets no clicks"],
  successEvent: "a partner placement that sends buyers to an existing service, with attribution intact",
  fromFindings: (ctx, fs) =>
    by(fs, "verified_seller_audience")
      .filter((f) => typeof f.meta?.contact === "string" && typeof f.meta?.sellerLink === "string")
      .map((f) => {
        const link = String(f.meta.sellerLink);
        const ready = ctx.destinations.find((d) => d.url === link)?.url ?? null;
        const base = opportunityFromFinding(ctx, f, { family: "18-affiliate-existing-sellers", origin: "sellers", workKind: "cold_outreach", objective: "buyer_distribution_by_existing_sellers", intents: ["existing_sellers"], angle: (x) => `Share pack for ${x.meta?.service ?? "an existing service"} so ${x.meta?.sellerUsername ?? "its seller"} can send their audience to it` });
        return {
          ...base,
          destinationUrl: ready,
          registerDestinations: ready ? [] : [{ url: link, product: "marketplace" as const, destinationClass: "buyer" as const }],
          meta: {
            ...base.meta,
            awaitingDestination: ready ? undefined : ["marketplace"],
            exactDestination: link,
            service: f.meta.service,
            contact: f.meta.contact,
            contactName: f.meta.sellerUsername ?? null,
            sellerStatus: "verified_existing_seller",
            eligibility: firstPartyEligibility(f.meta.subscribed === true, String(f.meta.record ?? "Legiit catalog")),
            sequenceKind: "seller_pack",
          },
        };
      }),
  plan: (ctx, opp) =>
    planOn(ctx, opp, { channels: ["outreach", "email"], actionKind: "cold_outreach", metrics: ["placement_found", "qualified_visits"], sellerOnly: true }).filter((w) => w.operation === "gmail.messages.send").map((w) => ({ ...w, recipients: [{ id: String(opp.meta?.contact), address: String(opp.meta?.contact), sellerStatus: String(opp.meta?.sellerStatus ?? "unknown") }], meta: { ...w.meta, sequenceKind: opp.meta?.sequenceKind, contactName: opp.meta?.contactName ?? null, eligibility: opp.meta?.eligibility ?? null } })),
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
  sourceKinds: [S.EVENTS_VERIFIED, S.EVENT_SPEAKING, S.YOUTUBE_LIVE, S.WEB_SEARCH],
  triggers: ["a verified event record", "its milestones", "a replay", "an event that invites speakers"],
  successEvent: "invitations delivered, replay clips published",
  fromFindings: (ctx, fs) => [
    ...by(fs, "event_*")
      .filter((f) => typeof f.meta?.eventKey === "string" && typeof f.meta?.url === "string" && /^https?:\/\//i.test(String(f.meta.url)))
      .map((f) => {
        const link = String(f.meta.url);
        const ready = ctx.destinations.find((d) => d.url === link)?.url ?? null;
        const products = productsFrom(f);
        const base = opportunityFromFinding(ctx, f, { family: "20-events", origin: "events", angle: (x) => x.summary });
        return {
          ...base,
          destinationUrl: ready,
          registerDestinations: ready ? [] : [{ url: link, product: products[0] ?? null, destinationClass: "buyer" as const }],
          meta: {
            ...base.meta,
            awaitingDestination: ready ? undefined : products,
            exactDestination: link,
            event: f.meta.eventKey,
            milestone: f.meta.milestone,
            startsAt: f.meta.startsAt,
            dueAt: f.meta.dueAt,
            closesAt: f.meta.closesAt,
            segment: f.meta.segment ?? null,
            planMeta: { qr: true, event: f.meta.eventKey, milestone: f.meta.milestone, startsAt: f.meta.startsAt, dueAt: f.meta.dueAt, closesAt: f.meta.closesAt },
          },
        };
      }),
    ...by(fs, "speaking_invitation")
      .filter((f) => f.meta?.contact && f.meta?.eligibility?.status === "eligible")
      .map((f) => ({
        ...opportunityFromFinding(ctx, f, { family: "20-events", origin: "speaking", workKind: "cold_outreach", linkFree: true, windowHours: 24 * 21, angle: (x) => `Speaking pitch for Chris M. Walker: ${x.meta?.title ?? x.url}`, mentionTarget: f.url }),
        meta: { contact: f.meta.contact, contactName: f.meta?.title ?? null, pageUrl: f.url, eligibility: f.meta.eligibility, sequenceKind: "event", proposesChris: true, overlapQuote: f.meta?.overlapQuote ?? null },
      })),
  ],
  plan: (ctx, opp) =>
    opp.work_kind === "cold_outreach"
      ? planOn(ctx, opp, { channels: ["outreach", "email"], actionKind: "cold_outreach", metrics: ["reply", "bounces", "complaints"] })
          .filter((w) => w.operation === "gmail.messages.send")
          .map((w) => ({ ...w, recipients: [{ id: String(opp.meta?.contact), address: String(opp.meta?.contact) }], meta: { ...w.meta, sequenceKind: "event", proposesChris: true, pageUrl: opp.meta?.pageUrl, eligibility: opp.meta?.eligibility ?? null } }))
      : [
          // Email goes to the audience the event record names (its registrants or invitees); none named, none guessed.
          ...(typeof opp.meta?.segment === "string" ? planOn(ctx, opp, { channels: ["email"], actionKind: "newsletter", metrics: ["clicks", "qualified_visits"], segment: opp.meta.segment, meta: { qr: true } }) : []),
          ...planOn(ctx, opp, { channels: SOCIAL, actionKind: "original", metrics: ENGAGE, meta: { qr: true } }),
        ],
});

// 21 ---------------------------------------------------------------------------------------------
const LOCALE: Record<string, string> = { GB: "en-GB", AU: "en-AU", NZ: "en-NZ", IE: "en-IE", CA: "en-CA", IN: "en-IN" };
const F21 = fam({
  id: "21-international-experiments", name: "International and experiments",
  sourceKinds: [S.INTERNATIONAL_SIGNALS, S.WEB_SEARCH],
  triggers: ["country or language evidence", "a new surface", "a trial's decision date"],
  successEvent: "the trial reaches a decision at the sample its own data requires",
  fromFindings: (ctx, fs) =>
    by(fs, "country_opportunity").map((f) => {
      const locale = LOCALE[String(f.meta?.country)] ?? null;
      // A localized link-free awareness campaign needs no landing page; it is reported as awareness, not visits. Its
      // angle is what the country's buyers asked for (the signal's representative buyer finding), never seller interest.
      return { ...opportunityFromFinding(ctx, f, { family: "21-international-experiments", origin: "international", linkFree: true, locale, windowHours: 24 * 14, angle: (x) => `For buyers in ${x.meta?.country}: ${x.quote || x.summary}` }), meta: { country: f.meta?.country, linkFree: true } };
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
