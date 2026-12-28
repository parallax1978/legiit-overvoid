import { describe, expect, it } from "vitest";
import { applyChange, contentHash, isRedirectPath, pageFromRequest, redirectFromRequest, redirectStateHash, sellerRuleDefects, slugFor, stateHashOf, validatePage, type PageDocument, type PageState } from "@/site/document";
import { cspFor, declaredHashes, PREVIEW_CSP, renderPage, SITE_CSP } from "@/site/render";
import { previewHtml, type SitePreview } from "@/site/preview";
import { specFromFacts } from "@/site/calculator";

const dest = "https://legiit.com/categories/seo?utm_source=overvoid&utm_medium=overvoid_site&utm_campaign=07-free-tools&ov_c=wo1";
const tool = specFromFacts([{ key: "price:seo:link_building", value: { label: "Link building", unit: "per link", amount: 25, currency: "USD" }, sources: [{ url: "https://legiit.com/categories/seo", readAt: "2026-12-19" }] }]);

function doc(over: Partial<PageDocument> = {}): PageDocument {
  return { v: 1, kind: "landing", lang: "en", title: "Hire an SEO freelancer", summary: "Find a provider.", sections: [{ heading: null, paragraphs: ["Compare providers."], bullets: [] }], cta: { type: "hire_freelancer", text: "Find a provider", href: dest }, event: null, tool: null, sources: [], ...over };
}
const opts = { url: "https://tools.legiit.com/p", stateHash: "a".repeat(64), versionHash: "b".repeat(64), mode: "public" as const };

describe("page documents", () => {
  it("builds a page from the engine's request: copy as text sections, the tracked destination as a buyer call to action", () => {
    const d = pageFromRequest({ title: "What does SEO cost?", text: "Plan your budget.\n\n# How it works\n- Pick services\n- Enter quantities", destination: dest, ctaType: "use_tool", form: "landing_page", site: { slug: "seo-cost", kind: "tool", tool, ctaType: "hire_freelancer", ctaText: "Find an SEO provider on Legiit" } });
    expect(d).toMatchObject({ kind: "tool", title: "What does SEO cost?", summary: "Plan your budget.", cta: { type: "hire_freelancer", text: "Find an SEO provider on Legiit", href: dest }, tool });
    expect(d.sections[1]).toEqual({ heading: "How it works", paragraphs: [], bullets: ["Pick services", "Enter quantities"] });
    expect(validatePage(d)).toMatchObject({ ok: true });
    expect(slugFor({ site: { slug: "seo-cost" } })).toBe("seo-cost");
    expect(slugFor({ liveTarget: { url: "/seo-cost" } })).toBe("seo-cost");
    expect(slugFor({ liveTarget: { url: "https://tools.legiit.com/seo-cost/" } })).toBe("seo-cost");
  });

  it("refuses unknown keys, markup-free violations, seller-only calls to action and unsafe links", () => {
    expect(validatePage({ ...doc(), html: "<b>x</b>" }).ok).toBe(false);
    expect(validatePage(doc({ cta: { type: "upgrade_seller_plus" as any, text: "Upgrade", href: dest } })).ok).toBe(false);
    expect(validatePage(doc({ cta: { type: "hire_freelancer", text: "Go", href: "javascript:alert(1)" } })).ok).toBe(false);
    expect(validatePage(doc({ cta: { type: "hire_freelancer", text: "Go", href: "https://user:pw@legiit.com/" } })).ok).toBe(false);
    expect(validatePage(doc({ title: "bad\u0007title" })).ok).toBe(false);
    expect(validatePage(doc({ kind: "tool" })).ok).toBe(false); // a tool page needs its calculator
  });

  it("finds seller recruitment in the copy, the call to action or a redirect target", () => {
    expect(sellerRuleDefects(doc())).toEqual([]);
    expect(sellerRuleDefects(doc({ summary: "Become a seller on Legiit and start earning" })).length).toBeGreaterThan(0);
    expect(sellerRuleDefects(null, "https://legiit.com/register/seller").length).toBeGreaterThan(0);
  });

  it("applies each kind of change to the exact live state", () => {
    const live: PageState = { control: doc(), variant: null };
    const copy = applyChange(live, { title: "New title", text: "New copy." });
    expect(copy).toMatchObject({ ok: true, state: { control: { title: "New title", summary: "New copy.", cta: live.control.cta } } });
    const moved = applyChange({ control: doc(), variant: { document: doc({ title: "V" }), share: 0.3 } }, { destination: "https://legiit.com/categories/seo-audits?ov_c=2", site: { change: { kind: "cta" } } });
    expect(moved.ok && moved.state.control.cta?.href).toBe("https://legiit.com/categories/seo-audits?ov_c=2");
    expect(moved.ok && moved.state.variant?.document.cta?.href).toBe("https://legiit.com/categories/seo-audits?ov_c=2");
    expect(moved.ok && moved.state.control.cta?.type).toBe("hire_freelancer");
    expect(applyChange(live, { site: { change: { kind: "cta" } } })).toMatchObject({ ok: false });
    const variant = applyChange(live, { title: "Variant title", text: "Variant copy.", site: { change: { kind: "variant", share: 0.25 } } });
    expect(variant).toMatchObject({ ok: true, state: { control: live.control, variant: { share: 0.25, document: { title: "Variant title", cta: live.control.cta } } } });
    expect(applyChange(live, { site: { change: { kind: "variant", share: 1 } } })).toMatchObject({ ok: false });
    const reverted = applyChange((variant as any).state, { site: { change: { kind: "revert_variant" } } });
    expect(reverted.ok && stateHashOf(reverted.state)).toBe(stateHashOf(live));
    expect(applyChange(live, { site: { change: { kind: "revert_variant" } } })).toMatchObject({ ok: false });
    const toolPage: PageState = { control: doc({ kind: "tool", tool }), variant: null };
    const newTool = { ...tool, services: [{ ...tool.services[0]!, unitMinor: 3000 }] };
    const retooled = applyChange(toolPage, { title: "ignored", text: "ignored", site: { change: { kind: "tool" }, tool: newTool } });
    expect(retooled.ok && retooled.state.control).toEqual({ ...toolPage.control, tool: newTool });
    expect(applyChange(live, { site: { change: { kind: "tool" }, tool: newTool } })).toMatchObject({ ok: false });
  });

  it("hashes states so a revert returns to the same state and a share change is a new state", () => {
    const a: PageState = { control: doc(), variant: { document: doc({ title: "V" }), share: 0.2 } };
    expect(stateHashOf(a)).not.toBe(stateHashOf({ ...a, variant: { ...a.variant!, share: 0.3 } }));
    expect(stateHashOf({ control: doc(), variant: null })).toBe(stateHashOf({ control: JSON.parse(JSON.stringify(doc())), variant: null }));
    expect(redirectStateHash({ path: "/x", target: null, status: 302 })).toBe(redirectStateHash({ path: "/x", target: null, status: null }));
  });

  it("builds redirects from an explicit target or the tracked destination, never on reserved paths", () => {
    expect(redirectFromRequest({ destination: dest, site: { redirect: { path: "/seo-costs" } } })).toEqual({ path: "/seo-costs", target: dest, status: 302 });
    expect(redirectFromRequest({ destination: dest, site: { redirect: { path: "/seo-costs", target: null } } })).toEqual({ path: "/seo-costs", target: null, status: null });
    for (const p of ["/r/abc", "/api/site", "/_next/x", "/.well-known/x", "//evil.com", "/a/../b", "seo"]) expect(isRedirectPath(p)).toBe(false);
  });
});

describe("the page template", () => {
  it("serves a page an agent built in an origin of its own, and refuses one that loads or sends anything elsewhere", () => {
    const html = `<!doctype html><html lang="en"><head><title>T</title><link rel="canonical" href="https://x.example"></head><body><h1>Costs</h1><img src="image:11111111-1111-4111-8111-111111111111"><a href="https://legiit.com/categories/seo">Order</a><script>1</script></body></html>`;
    const built = pageFromRequest({ title: "Costs", text: "Costs", destination: dest, site: { kind: "tool", html, slug: "costs" } });
    expect(validatePage(built)).toMatchObject({ ok: true });
    expect(sellerRuleDefects(built)).toEqual([]);
    const out = renderPage(built, opts).html;
    expect(declaredHashes(out)).toEqual({ state: "a".repeat(64), version: "b".repeat(64) });
    expect(out).toContain('src="/i/11111111-1111-4111-8111-111111111111"');
    expect(out).not.toContain("x.example");
    expect(cspFor(built, "public")).toMatch(/^sandbox allow-scripts /);
    expect(cspFor(built, "public")).not.toContain("allow-same-origin");
    expect(cspFor(doc(), "public")).toBe(SITE_CSP);
    for (const bad of ['<script src="https://evil.example/a.js"></script>', '<iframe src="/x"></iframe>', '<form action="https://evil.example">', '<meta http-equiv="refresh" content="0;url=https://evil.example">', '<img src="//evil.example/a.png">'])
      expect(validatePage({ ...built, html: html.replace("<h1>", `${bad}<h1>`) })).toMatchObject({ ok: false });
    expect(sellerRuleDefects({ ...built, html: html.replace("Costs</h1>", "Become a seller on Legiit</h1>") })).not.toEqual([]);
  });

  it("escapes every text, has no scripts and declares its state and version", () => {
    const evil = doc({ title: `<script>alert("x")</script>`, summary: `"><img src=x onerror=alert(1)>`, sections: [{ heading: "<h1>", paragraphs: ["</p><script>1</script>"], bullets: ["<b>bold</b>"] }] });
    const { html } = renderPage(evil, opts);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<img/i); // the injected tag is text, never an element
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html).not.toMatch(/<iframe|<embed|<object/i);
    expect(declaredHashes(html)).toEqual({ state: "a".repeat(64), version: "b".repeat(64) });
    expect(SITE_CSP).toContain("default-src 'none'");
    expect(SITE_CSP).not.toMatch(/script-src|unsafe-inline/);
    expect(PREVIEW_CSP).toContain("form-action 'none'");
  });

  it("serves the call to action through the counting link on the public page", () => {
    const { html } = renderPage(doc(), { ...opts, ctaHref: "https://tools.legiit.com/p/go?v=bbb" });
    expect(html).toContain('href="https://tools.legiit.com/p/go?v=bbb"');
    const preview = renderPage(doc(), { ...opts, mode: "preview", previewLabel: "Live now" }).html;
    expect(preview).toContain("noindex");
    expect(preview).toContain("Private preview: Live now");
  });

  it("answers the calculator on the server from the query string", () => {
    const page = doc({ kind: "tool", tool });
    const blank = renderPage(page, opts);
    expect(blank.toolUsed).toBe(false);
    expect(blank.html).toContain("$25.00");
    const used = renderPage(page, { ...opts, query: new URLSearchParams("m=3&q_link_building=2&f_link_building=monthly&c1_label=%3Cb%3E&c1_q=1&c1_f=once&c1_price=10") });
    expect(used.toolUsed).toBe(true);
    expect(used.html).toContain("Total: $160.00"); // 25 × 2 × 3 + 10
    expect(used.html).not.toContain("<b>");
    const bad = renderPage(page, { ...opts, query: new URLSearchParams("m=abc") });
    expect(bad.toolUsed).toBe(false);
    expect(bad.html).toContain('role="alert"');
  });

  it("has no seller call to action and no link to the login-gated /tools", () => {
    const { html } = renderPage(doc({ kind: "tool", tool }), { ...opts, query: new URLSearchParams("m=1") });
    expect(html).not.toMatch(/legiit\.com\/tools/);
    expect(html).not.toMatch(/become a seller|start selling|sell on legiit|create (a|your) (first )?(gig|service)/i);
  });
});

describe("review previews", () => {
  it("renders each side and arm of a page change with the same template", () => {
    const live: PageState = { control: doc(), variant: null };
    const next = applyChange(live, { title: "V", text: "Variant.", site: { change: { kind: "variant", share: 0.2 } } });
    if (!next.ok) throw new Error(next.error);
    const site: SitePreview = { kind: "page", slug: "p", live: { state: live, stateHash: stateHashOf(live) }, proposed: { state: next.state, stateHash: stateHashOf(next.state) }, problems: [] };
    const before = previewHtml(site, "live", "control")!;
    expect(declaredHashes(before)).toEqual({ state: stateHashOf(live), version: contentHash(live.control) });
    expect(before).toContain("Private preview: Live now");
    expect(previewHtml(site, "live", "variant")).toBeNull();
    const after = previewHtml(site, "proposed", "variant")!;
    expect(after).toContain("After approval, variant (20% of views)");
    expect(declaredHashes(after).version).toBe(contentHash(next.state.variant!.document));
    expect(previewHtml({ kind: "redirect" }, "live", "control")).toBeNull();
    expect(previewHtml(null, "live", "control")).toBeNull();
  });
});
