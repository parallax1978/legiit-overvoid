import { describe, expect, it } from "vitest";
import { familyById } from "@/families/registry";
import { destinationBase, significantlyLowerRate } from "@/families/sources";
import type { FamilyContext, FindingRow, OpportunityDraft, OpportunityRow, WorkOrderDraft } from "@/families/types";
import { evaluateSellerRule } from "@/core/policy/seller-rule";
import { applyChange, contentHash, pageFromRequest, stateHashOf, type PageDocument, type PageState } from "@/site/document";
import { specFromFacts } from "@/site/calculator";
import { trackedUrl } from "@/engine/pipeline/produce";

const F07 = familyById("07-free-tools")!;
const F08 = familyById("08-landing-measurement")!;
const now = new Date("2027-01-10T00:00:00Z");
const src = { url: "https://legiit.com/categories/seo", readAt: "2026-12-19" };
const prices = [
  { key: "price:seo:link_building", value: { label: "Link building", unit: "per link", amount: 25, currency: "USD" }, sources: [src] },
  { key: "price:seo:seo_audit", value: { label: "SEO audit", unit: "per audit", amount: 150, currency: "USD" }, sources: [src] },
];
const SITE_OPS = ["site.pages.publish", "site.pages.update", "site.redirects.set", "site.pages.read"];
const SEO = "https://legiit.com/categories/seo";
const AUDITS = "https://legiit.com/categories/seo-audits";

function ctx(over: Partial<FamilyContext> = {}): FamilyContext {
  return {
    now,
    granted: SITE_OPS.map((operation) => ({ accountId: "acc-site", identity: "legiit" as const, channel: "overvoid_site" as const, operation, status: "tested_in_sandbox" })),
    destinations: [
      { url: "https://legiit.com/tools", product: "marketplace", group: "legiit_com", status: "healthy", destinationClass: "buyer", title: "Tools" },
      { url: SEO, product: "marketplace", group: "legiit_com", status: "healthy", destinationClass: "buyer", title: "SEO services" },
      { url: AUDITS, product: "marketplace", group: "legiit_com", status: "healthy", destinationClass: "buyer", title: "SEO audits" },
      { url: "https://leads.legiit.com/", product: "legiit_leads", group: "legiit_leads", status: "healthy", destinationClass: "buyer", title: "Leads" },
    ],
    prices,
    sitePages: [],
    siteRedirects: [],
    ...over,
  };
}

function finding(kind: string, meta: Record<string, unknown>, over: Partial<FindingRow> = {}): FindingRow {
  return { id: `f-${kind}`, family: "x", kind, summary: kind, quote: kind, url: "/p", observed_at: now, products: ["marketplace"], evidence_strength: 0.9, fresh_until: null, baseline: {}, meta, source_id: "s", ...over };
}

function row(d: OpportunityDraft): OpportunityRow {
  return { id: "opp-1", family: d.family, origin: d.origin, finding_ids: d.findingIds, products: d.products, objective: d.objective, audience_intents: d.audienceIntents, angle: d.angle, work_kind: d.workKind, channel: d.channel ?? null, account_id: d.accountId ?? null, destination_url: d.destinationUrl ?? null, mention_target: null, locale: null, deadline: null, meta: d.meta ?? {}, evidence_class: "live" };
}

/** The provider request the engine builds for a work order (produce.ts), with the copywriter's title and text. */
function request(w: WorkOrderDraft, copy: { title: string; text: string }): Record<string, any> {
  const destination = w.destinationUrl && w.variant?.link !== false ? trackedUrl(w.destinationUrl, { id: "wo1", channel: w.channel, family: "f" }) : null;
  return { title: copy.title, text: copy.text, destination, ctaType: "use_tool", form: w.form, liveTarget: w.liveTarget ?? null, ...(w.meta?.request as object) };
}

const page = (over: Partial<PageDocument> = {}): PageDocument => ({ v: 1, kind: "landing", lang: "en", title: "Hire SEO help", summary: "", sections: [], cta: { type: "hire_freelancer", text: "Find a provider", href: `${SEO}?ov_c=1` }, event: null, tool: null, sources: [], ...over });
function summary(slug: string, state: PageState) {
  return { slug, kind: state.control.kind, accountId: "acc-site", title: state.control.title, stateHash: stateHashOf(state), tool: (state.control.tool as any) ?? null, toolHash: state.control.tool ? contentHash(state.control.tool) : null, ctaHref: state.control.cta?.href ?? null, variant: state.variant ? { share: state.variant.share, ctaHref: state.variant.document.cta?.href ?? null } : null };
}

describe("family 07: the buyer SEO outsourcing cost calculator", () => {
  const q = finding("computable_question", { tool: "seo_outsourcing_cost", buyerIntent: "buyer" });

  it("plans the calculator page on site.pages.publish once the computable question exists", () => {
    const opps = F07.fromFindings(ctx(), [q]);
    expect(opps).toHaveLength(1);
    expect(opps[0]).toMatchObject({ workKind: "original", channel: "overvoid_site", objective: "buyer_acquisition", destinationUrl: SEO });
    const plan = F07.plan(ctx(), row(opps[0]!));
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ operation: "site.pages.publish", actionKind: "original", destinationUrl: SEO, accountId: "acc-site" });
    const site = (plan[0]!.meta as any).request.site;
    expect(site).toMatchObject({ slug: "seo-outsourcing-cost-calculator", kind: "tool", ctaType: "hire_freelancer" });
    expect(site.tool).toEqual(specFromFacts(prices));
  });

  it("never sends buyers to the login-gated /tools and waits without a verified buyer destination", () => {
    const onlyTools = ctx({ destinations: [ctx().destinations[0]!] });
    expect(F07.fromFindings(onlyTools, [q])[0]!.destinationUrl).toBeNull();
    expect(F07.plan(onlyTools, row(F07.fromFindings(ctx(), [q])[0]!))).toEqual([]);
    const content = { channel: "overvoid_site" as const, form: "landing_page", title: "t", text: "See legiit.com/tools for more", links: [SEO] };
    expect(F07.validate(content, { channel: "overvoid_site", destinationUrl: SEO } as WorkOrderDraft, new Map()).map((d) => d.code)).toContain("login_gated_link");
  });

  it("prices only from verified facts; with none, buyers enter their own quotes", () => {
    const plan = F07.plan(ctx({ prices: [] }), row(F07.fromFindings(ctx(), [q])[0]!));
    expect((plan[0]!.meta as any).request.site.tool).toMatchObject({ currency: null, services: [] });
  });

  it("builds a page that passes the seller rule and the family's validator", () => {
    const c = ctx();
    const w = F07.plan(c, row(F07.fromFindings(c, [q])[0]!))[0]!;
    const copy = { title: "What does outsourcing SEO cost?", text: "Add up the SEO work you plan to buy, with Legiit catalogue prices.\n\n# How it works\n- Pick the services\n- Enter how many and how often" };
    const p = request(w, copy);
    const doc = pageFromRequest(p);
    expect(doc.cta).toMatchObject({ type: "hire_freelancer", text: "Find an SEO provider on Legiit" });
    expect(doc.cta!.href.startsWith(SEO)).toBe(true);
    const gate = evaluateSellerRule("send", {
      objective: "buyer_acquisition",
      products: ["marketplace"],
      creative: { title: doc.title, text: [doc.summary, ...doc.sections.flatMap((s) => [s.heading ?? "", ...s.paragraphs, ...s.bullets])].join("\n"), ctas: [{ type: doc.cta!.type, text: doc.cta!.text, href: doc.cta!.href }], links: [doc.cta!.href] },
      targeting: { intents: ["buyers_of_services"], descriptors: [], sellerOnly: false, expansion: { lookalike: false, broadMatch: false, interestExpansion: false } },
    });
    expect(gate).toMatchObject({ passed: true, outcome: "pass" });
    const content = { channel: "overvoid_site" as const, form: w.form, title: copy.title, text: copy.text, links: [p.destination] };
    expect(F07.validate(content, w, new Map())).toEqual([]);
  });

  it("does not publish a second calculator; new verified prices update the live one under review B", () => {
    const live: PageState = { control: page({ kind: "tool", tool: specFromFacts(prices) }), variant: null };
    const c = ctx({ sitePages: [summary("seo-outsourcing-cost-calculator", live)] });
    expect(F07.plan(c, row(F07.fromFindings(ctx(), [q])[0]!))).toEqual([]);
    const newer = [{ ...prices[0]!, value: { ...prices[0]!.value, amount: 30 } }, prices[1]!];
    const f = finding("tool_prices_changed", { slug: "seo-outsourcing-cost-calculator", accountId: "acc-site", stateHash: stateHashOf(live), specHash: "x", changes: ["Link building: 2500 → 3000"] });
    const opp = F07.fromFindings(c, [f])[0]!;
    expect(opp).toMatchObject({ workKind: "modify_published", accountId: "acc-site" });
    const plan = F07.plan({ ...c, prices: newer }, row(opp));
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ operation: "site.pages.update", actionKind: "modify_published", liveTarget: { assetId: "site:page:seo-outsourcing-cost-calculator", url: "/seo-outsourcing-cost-calculator", stateHash: stateHashOf(live) } });
    const next = applyChange(live, request(plan[0]!, { title: "ignored", text: "ignored" }));
    expect(next.ok && next.state.control).toEqual({ ...live.control, tool: specFromFacts(newer) });
    // Nothing to change once the prices match, or once the page moved to another state.
    expect(F07.plan(c, row(opp))).toEqual([]);
    expect(F07.plan({ ...c, prices: newer, sitePages: [{ ...c.sitePages![0]!, stateHash: "0".repeat(64) }] }, row(opp))).toEqual([]);
  });
});

describe("family 08: live pages, redirects and variants", () => {
  const live: PageState = { control: page(), variant: null };
  const pages = [summary("hire-seo", live)];

  it("moves a call to action whose destination stopped being healthy to a healthy one with the same intent", () => {
    const f = finding("site_destination_unhealthy", { target: "page", slug: "hire-seo", accountId: "acc-site", stateHash: stateHashOf(live), oldUrl: SEO, product: "marketplace", group: "legiit_com" });
    const c = ctx({ sitePages: pages, destinations: ctx().destinations.filter((d) => d.url !== SEO) });
    const opp = F08.fromFindings(c, [f])[0]!;
    expect(opp).toMatchObject({ workKind: "modify_published", destinationUrl: AUDITS, accountId: "acc-site", meta: { siteChange: "cta" } });
    const w = F08.plan(c, row(opp));
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ operation: "site.pages.update", actionKind: "modify_published", destinationUrl: AUDITS, liveTarget: { assetId: "site:page:hire-seo", stateHash: stateHashOf(live) } });
    const next = applyChange(live, request(w[0]!, { title: "t", text: "x" }));
    expect(next.ok && next.state.control.cta?.href.startsWith(AUDITS)).toBe(true);
    expect(next.ok && next.state.control.title).toBe(live.control.title);
  });

  it("tickets an unhealthy destination with no healthy replacement and changes nothing", () => {
    const f = finding("site_destination_unhealthy", { target: "page", slug: "hire-seo", accountId: "acc-site", stateHash: stateHashOf(live), oldUrl: "https://leads.legiit.com/", product: "legiit_leads", group: "legiit_leads" });
    const c = ctx({ sitePages: pages });
    expect(F08.fromFindings(c, [f])).toEqual([]);
    expect(F08.tickets!(c, [f]).map((t) => t.kind)).toEqual(["site_destination_without_replacement"]);
  });

  it("points a redirect at a healthy destination, bound to the redirect's state", () => {
    const r = { path: "/seo-costs", accountId: "acc-site", target: `${SEO}?ov_c=1`, status: 302, stateHash: "r".repeat(64) };
    const f = finding("site_redirect_unhealthy", { target: "redirect", path: r.path, accountId: "acc-site", stateHash: r.stateHash, status: 302, oldUrl: SEO, product: "marketplace", group: "legiit_com" });
    const c = ctx({ siteRedirects: [r], destinations: ctx().destinations.filter((d) => d.url !== SEO) });
    const w = F08.plan(c, row(F08.fromFindings(c, [f])[0]!));
    expect(w[0]).toMatchObject({ operation: "site.redirects.set", actionKind: "modify_published", destinationUrl: AUDITS, liveTarget: { assetId: "site:redirect:/seo-costs", url: "/seo-costs", stateHash: r.stateHash } });
    expect((w[0]!.meta as any).request.site.redirect).toEqual({ path: "/seo-costs", status: 302 });
    expect(F08.plan({ ...c, siteRedirects: [{ ...r, stateHash: "s".repeat(64) }] }, row(F08.fromFindings(c, [f])[0]!))).toEqual([]);
  });

  it("opens a variant at the recorded share and withdraws an underperforming one, both held as live changes", () => {
    const ready = finding("site_variant_ready", { slug: "hire-seo", accountId: "acc-site", stateHash: stateHashOf(live), share: 0.2, title: "Hire SEO help" });
    const c = ctx({ sitePages: pages });
    const vw = F08.plan(c, row(F08.fromFindings(c, [ready])[0]!));
    expect(vw[0]).toMatchObject({ operation: "site.pages.update", actionKind: "modify_published", destinationUrl: null, variant: { link: false } });
    expect((vw[0]!.meta as any).request.site).toEqual({ slug: "hire-seo", change: { kind: "variant", share: 0.2 } });
    const withVariant = applyChange(live, request(vw[0]!, { title: "A clearer title", text: "Other copy." }));
    if (!withVariant.ok) throw new Error(withVariant.error);
    expect(withVariant.state.variant).toMatchObject({ share: 0.2, document: { title: "A clearer title", cta: live.control.cta } });
    // A variant is never opened without a recorded share, or over a running one.
    expect(F08.plan(c, row(F08.fromFindings(c, [{ ...ready, meta: { ...ready.meta, share: null } }])[0]!))).toEqual([]);
    const running = [summary("hire-seo", withVariant.state)];
    const loses = finding("site_variant_underperforming", { slug: "hire-seo", accountId: "acc-site", stateHash: stateHashOf(withVariant.state) });
    const rw = F08.plan(ctx({ sitePages: running }), row(F08.fromFindings(ctx({ sitePages: running }), [loses])[0]!));
    expect((rw[0]!.meta as any).request.site).toEqual({ slug: "hire-seo", change: { kind: "revert_variant" } });
    const reverted = applyChange(withVariant.state, request(rw[0]!, { title: "x", text: "y" }));
    expect(reverted.ok && stateHashOf(reverted.state)).toBe(stateHashOf(live));
  });
});

describe("site source helpers", () => {
  it("compares destinations without their tracking parameters", () => {
    expect(destinationBase(`${SEO}/?utm_source=overvoid&ov_c=1#x`)).toBe(SEO);
    expect(destinationBase("not a url")).toBeNull();
  });

  it("calls a variant worse only when the difference is significant", () => {
    expect(significantlyLowerRate(20, 1000, 60, 1000)).toBe(true);
    expect(significantlyLowerRate(55, 1000, 60, 1000)).toBe(false);
    expect(significantlyLowerRate(60, 1000, 20, 1000)).toBe(false); // better, not worse
    expect(significantlyLowerRate(0, 0, 5, 100)).toBe(false);
    expect(significantlyLowerRate(0, 100, 0, 100)).toBe(false);
  });
});
