/**
 * Contract tests: the site connector against the site emulator, which serves the site API contract
 * (site.emulator.local, docs/contracts/site-api.md) and the public pages (sitepub.emulator.local). The real server
 * (src/site) is exercised through its route handlers against a database in tests/db/site.test.ts.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createSiteEmulator, siteContentHash, sitePageStateHash, siteRedirectStateHash, type SiteEmulator } from "../../../packages/emulators/src/site";
import { siteAdapter, SITE_OPERATIONS, siteExternalRefFor, HOSTS } from "@/providers/site";
import { contentHash, pageFromRequest, pageStateHash, redirectStateHash, stateHashOf } from "@/site/document";
import { restrictedCapability, type DiscoveryItem, type ProviderContext, type ReadResult } from "@/providers/types";

const API = "site.emulator.local";
const PUB = "sitepub.emulator.local";
const KEY = "k".repeat(40);
const DEST = "https://legiit.com/categories/seo?utm_source=overvoid&ov_c=wo-1";
const HEALTHY = "https://legiit.com/categories/seo/seo-audits?utm_source=overvoid&ov_c=wo-2";

let now: Date;
let router: Router;
let site: SiteEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2027-01-04T12:00:00Z");
  router = createRouter();
  site = createSiteEmulator({ now: () => now });
  router.register(API, site.handle);
  router.register(PUB, site.handlePublic);
  site.keys.set(KEY, "acct-site");
  creds = { "acct-site": KEY };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const PAGE = { title: "Hire an SEO auditor", text: "Find a vetted auditor for your site.\n\n## What you get\n\n- A crawl report\n- Prioritised fixes", form: "landing_page", destination: DEST, ctaType: "hire_freelancer", site: { slug: "hire-an-seo-auditor" } };
const exec = (operation: string, payload: Record<string, unknown>, actionKey = "act-1", accountId = "acct-site") => siteAdapter.execute(ctx, { operation, accountId, externalAccountId: "site", actionKey, payload });
const reconcile = (operation: string, payload: Record<string, unknown>, actionKey = "act-1", externalId: string | null = null) => siteAdapter.reconcile(ctx, { operation, accountId: "acct-site", externalAccountId: "site", actionKey, externalId, contentHash: "h", publicUrl: null, payload });
const writes = (method?: string) => router.effects(API, method);

async function published(): Promise<string> {
  const r = await exec("site.pages.publish", PAGE);
  expect(r.outcome).toBe("submitted");
  return site.pages.get("hire-an-seo-auditor")!.stateHash;
}

describe("site connector: declarations", () => {
  it("tags every operation as Overvoid's own surface, with no spend and public-fetch verification", () => {
    expect(SITE_OPERATIONS.map((o) => o.id).sort()).toEqual(["site.pages.publish", "site.pages.read", "site.pages.update", "site.redirects.set"]);
    const byId = Object.fromEntries(SITE_OPERATIONS.map((o) => [o.id, o]));
    expect(byId["site.pages.publish"]).toMatchObject({ channel: "overvoid_site", spendEffect: "none", actionKinds: ["original"], verification: "public_fetch", isRead: false });
    expect(byId["site.pages.update"]).toMatchObject({ spendEffect: "none", actionKinds: ["modify_published"], verification: "public_fetch", isRead: false });
    expect(byId["site.redirects.set"]).toMatchObject({ spendEffect: "none", actionKinds: ["modify_published"], verification: "public_fetch", isRead: false });
    expect(byId["site.pages.read"]).toMatchObject({ spendEffect: "none", actionKinds: [], verification: "none", isRead: true });
    for (const op of SITE_OPERATIONS) {
      expect(op.restriction.summary).toMatch(/Overvoid's own surface/);
      expect(op.restriction.automated).toBe("allowed_with_conditions");
      expect(restrictedCapability(op)).toBeNull();
      expect(op.restriction.sources).toEqual([{ url: "docs/contracts/site-api.md", readAt: "2026-12-19" }]);
      expect(op.endpoint.docs).toBe("docs/contracts/site-api.md");
    }
    expect(HOSTS).toEqual({});
    expect(siteAdapter.hostKeys).toEqual(["site"]);
  });

  it("hashes exactly as the contract says (the emulator and the server agree)", () => {
    const doc = pageFromRequest(PAGE);
    expect(siteContentHash(doc)).toBe(contentHash(doc));
    expect(sitePageStateHash(contentHash(doc), null)).toBe(pageStateHash({ control: contentHash(doc), variant: null }));
    expect(sitePageStateHash("a".repeat(64), { hash: "b".repeat(64), share: 0.25 })).toBe(pageStateHash({ control: "a".repeat(64), variant: { hash: "b".repeat(64), share: 0.25 } }));
    expect(siteRedirectStateHash("/x", "https://legiit.com/", 302)).toBe(redirectStateHash({ path: "/x", target: "https://legiit.com/", status: 302 }));
    expect(siteRedirectStateHash("/x", null, null)).toBe(redirectStateHash({ path: "/x", target: null, status: null }));
  });
});

describe("site.pages.publish", () => {
  it("publishes the page built from the request, with the tracked destination as the buyer call to action, and verifies it publicly", async () => {
    const r = await exec("site.pages.publish", PAGE);
    expect(r).toMatchObject({ outcome: "submitted", externalId: "hire-an-seo-auditor", publicUrl: `https://${PUB}/hire-an-seo-auditor` });
    const post = writes("POST");
    expect(post).toHaveLength(1);
    const ref = await siteExternalRefFor("act-1");
    expect(post[0]!.body).toMatchObject({ slug: "hire-an-seo-auditor", externalRef: ref, actionKey: "act-1" });
    const doc = post[0]!.body.document;
    expect(doc).toMatchObject({ v: 1, kind: "landing", title: PAGE.title, summary: "Find a vetted auditor for your site.", cta: { type: "hire_freelancer", text: "Find a provider", href: DEST } });
    expect(doc.sections).toEqual([{ heading: null, paragraphs: ["Find a vetted auditor for your site."], bullets: [] }, { heading: "What you get", paragraphs: [], bullets: ["A crawl report", "Prioritised fixes"] }]);
    expect(router.ledger.find((e) => e.host === API && e.method === "POST")!.query).toEqual({});
    const v = await reconcile("site.pages.publish", PAGE);
    expect(v.state).toBe("verified");
    expect((v as any).evidence).toMatchObject({ httpStatus: 200, declaredState: stateHashOf({ control: doc, variant: null }) });
    // The public check is a signed-out GET that identifies itself as a robot (never counted as a view).
    const pub = router.ledger.filter((e) => e.host === PUB);
    expect(pub.every((e) => e.method === "GET")).toBe(true);
    expect(site.stats.get("hire-an-seo-auditor")?.views ?? 0).toBe(0);
  });

  it("a lost response after success is unknown; reconcile finds the page by the action key without a second write", async () => {
    router.inject({ host: API, method: "POST", path: "/pages", kind: "timeout_after_success" });
    const r = await exec("site.pages.publish", PAGE);
    expect(r.outcome).toBe("unknown");
    expect(writes("POST")).toHaveLength(1);
    const v = await reconcile("site.pages.publish", PAGE);
    expect(v.state).toBe("verified");
    expect(writes("POST")).toHaveLength(1); // reconcile never resends
    // A retry with the same action key replays the stored answer instead of publishing twice.
    const again = await exec("site.pages.publish", PAGE);
    expect(again).toMatchObject({ outcome: "submitted", externalId: "hire-an-seo-auditor" });
    expect(site.pages.size).toBe(1);
  });

  it("reconcile of a page another action made, or of no page, is not_found", async () => {
    expect((await reconcile("site.pages.publish", PAGE)).state).toBe("not_found");
    await exec("site.pages.publish", PAGE, "act-other");
    expect((await reconcile("site.pages.publish", PAGE, "act-1")).state).toBe("not_found");
  });

  it("success the public cannot see is delivered_not_public", async () => {
    await exec("site.pages.publish", PAGE);
    site.hidden.add("hire-an-seo-auditor");
    const v = await reconcile("site.pages.publish", PAGE);
    expect(v.state).toBe("delivered_not_public");
    expect((v as any).evidence).toMatchObject({ httpStatus: 404 });
  });

  it("refuses with the fix while the marketing host is not configured (setup_required, nothing written)", async () => {
    site.origin = null;
    const r = await exec("site.pages.publish", PAGE);
    expect(r).toMatchObject({ outcome: "failed", failure: { class: "setup_required" } });
    expect(writes()).toHaveLength(0);
    expect(site.pages.size).toBe(0);
    const probe = await siteAdapter.probe!(ctx, { operation: "site.pages.publish", accountId: "acct-site", externalAccountId: "site" });
    expect(probe).toMatchObject({ ok: false, status: "needs_connection" });
  });

  it("a 5xx is unknown (it may have taken effect); a missing key makes no call", async () => {
    router.inject({ host: API, method: "POST", path: "/pages", kind: "status", status: 503 });
    expect((await exec("site.pages.publish", PAGE)).outcome).toBe("unknown");
    creds["acct-site"] = null;
    const before = router.ledger.length;
    expect(await exec("site.pages.publish", PAGE)).toMatchObject({ outcome: "failed", failure: { class: "missing_credential" } });
    expect(router.ledger.length).toBe(before);
  });

  it("a page the model would not validate (no title) is a content defect, nothing sent", async () => {
    const r = await exec("site.pages.publish", { ...PAGE, title: "" });
    expect(r).toMatchObject({ outcome: "failed", failure: { class: "content_defect" } });
    expect(router.ledger.filter((e) => e.host === API)).toHaveLength(0);
  });
});

describe("site.pages.update (review B, bound to the approved state hash)", () => {
  it("changes the live page to the exact state derived from the approved state, with If-Match", async () => {
    const approved = await published();
    const change = { ...PAGE, title: "Hire an SEO auditor today", text: "Book an audit in minutes.", liveTarget: { assetId: "site:page:hire-an-seo-auditor", url: `https://${PUB}/hire-an-seo-auditor`, stateHash: approved } };
    const r = await exec("site.pages.update", change, "act-2");
    expect(r).toMatchObject({ outcome: "submitted", externalId: "hire-an-seo-auditor" });
    const put = writes("PUT");
    expect(put).toHaveLength(1);
    expect(router.ledger.filter((e) => e.host === API && e.method === "PUT")[0]).toBeDefined();
    const p = site.pages.get("hire-an-seo-auditor")!;
    expect(p.control.document).toMatchObject({ title: "Hire an SEO auditor today", sections: [{ heading: null, paragraphs: ["Book an audit in minutes."], bullets: [] }], cta: { href: DEST } });
    const v = await reconcile("site.pages.update", change, "act-2");
    expect(v.state).toBe("verified");
    expect((v as any).evidence.declaredState).toBe(p.stateHash);
  });

  it("refuses a stale state hash: nothing is written", async () => {
    const approved = await published();
    // Someone else changes the page after approval.
    await exec("site.pages.update", { ...PAGE, text: "Changed elsewhere.", liveTarget: { assetId: "x", url: "x", stateHash: approved } }, "act-other");
    const before = writes("PUT").length;
    const r = await exec("site.pages.update", { ...PAGE, text: "My approved change.", liveTarget: { assetId: "x", url: "x", stateHash: approved } }, "act-2");
    expect(r).toMatchObject({ outcome: "failed", failure: { class: "policy_denial" } });
    expect(writes("PUT").length).toBe(before);
    // And without an approved state at all, nothing is even read.
    const reads = router.ledger.length;
    expect(await exec("site.pages.update", { ...PAGE, text: "x" }, "act-3")).toMatchObject({ outcome: "failed", failure: { class: "policy_denial" } });
    expect(router.ledger.length).toBe(reads);
  });

  it("the server's own If-Match check refuses a change that lands between the read and the write (412)", async () => {
    const approved = await published();
    router.inject({ host: API, method: "PUT", kind: "status", status: 412, body: { error: { code: "state_changed", message: "changed", currentStateHash: "f".repeat(64) } } });
    const r = await exec("site.pages.update", { ...PAGE, text: "x y z", liveTarget: { assetId: "x", url: "x", stateHash: approved } }, "act-2");
    expect(r).toMatchObject({ outcome: "failed", failure: { class: "policy_denial" } });
  });

  it("timeout after success reconciles without a second write", async () => {
    const approved = await published();
    const change = { ...PAGE, text: "New copy.", liveTarget: { assetId: "x", url: "x", stateHash: approved } };
    router.inject({ host: API, method: "PUT", kind: "timeout_after_success" });
    expect((await exec("site.pages.update", change, "act-2")).outcome).toBe("unknown");
    expect(writes("PUT")).toHaveLength(1);
    const v = await reconcile("site.pages.update", change, "act-2");
    expect(v.state).toBe("verified");
    expect(writes("PUT")).toHaveLength(1);
  });

  it("reconcile: still in the approved state is not_found; another state is failed", async () => {
    const approved = await published();
    const change = { ...PAGE, text: "New copy.", liveTarget: { assetId: "x", url: "x", stateHash: approved } };
    expect((await reconcile("site.pages.update", change, "act-2")).state).toBe("not_found");
    await exec("site.pages.update", { ...change, text: "Other copy." }, "act-other");
    expect((await reconcile("site.pages.update", change, "act-2")).state).toBe("failed");
  });

  it("opens a live variant with the recorded share, moves the call to action, and reverts the variant, each an exact state", async () => {
    let approved = await published();
    const lt = () => ({ assetId: "site:page:hire-an-seo-auditor", url: "u", stateHash: approved });
    await exec("site.pages.update", { ...PAGE, title: "Audit your SEO this week", text: "A variant angle.", site: { slug: "hire-an-seo-auditor", change: { kind: "variant", share: 0.3 } }, liveTarget: lt() }, "act-v");
    let p = site.pages.get("hire-an-seo-auditor")!;
    expect(p.variant).toMatchObject({ share: 0.3, document: { title: "Audit your SEO this week" } });
    expect(p.control.document.title).toBe(PAGE.title);
    approved = p.stateHash;
    await exec("site.pages.update", { ...PAGE, destination: HEALTHY, site: { slug: "hire-an-seo-auditor", change: { kind: "cta" } }, liveTarget: lt() }, "act-c");
    p = site.pages.get("hire-an-seo-auditor")!;
    expect(p.control.document.cta.href).toBe(HEALTHY);
    expect(p.variant!.document.cta.href).toBe(HEALTHY);
    expect(p.control.document.title).toBe(PAGE.title); // only the call to action moved
    approved = p.stateHash;
    await exec("site.pages.update", { ...PAGE, site: { slug: "hire-an-seo-auditor", change: { kind: "revert_variant" } }, liveTarget: lt() }, "act-r");
    p = site.pages.get("hire-an-seo-auditor")!;
    expect(p.variant).toBeNull();
    expect((await reconcile("site.pages.update", { ...PAGE, site: { slug: "hire-an-seo-auditor", change: { kind: "revert_variant" } }, liveTarget: lt() }, "act-r")).state).toBe("verified");
  });
});

describe("site.redirects.set", () => {
  it("sets a redirect from the empty state, reverts it as another exact version, and verifies the public answer", async () => {
    const empty = redirectStateHash({ path: "/seo-costs", target: null, status: null });
    const set = { site: { redirect: { path: "/seo-costs", status: 302 } }, destination: DEST, liveTarget: { assetId: "site:redirect:/seo-costs", url: `https://${PUB}/seo-costs`, stateHash: empty } };
    const r = await exec("site.redirects.set", set, "act-r1");
    expect(r).toMatchObject({ outcome: "submitted", externalId: "redirect:/seo-costs" });
    expect((await reconcile("site.redirects.set", set, "act-r1")).state).toBe("verified");
    const s1 = site.redirects.get("/seo-costs")!.stateHash;
    const move = { ...set, destination: HEALTHY, liveTarget: { ...set.liveTarget, stateHash: s1 } };
    await exec("site.redirects.set", move, "act-r2");
    const s2 = site.redirects.get("/seo-costs")!.stateHash;
    const revert = { site: { redirect: { path: "/seo-costs", target: DEST, status: 302 } }, liveTarget: { ...set.liveTarget, stateHash: s2 } };
    await exec("site.redirects.set", revert, "act-r3");
    const red = site.redirects.get("/seo-costs")!;
    expect(red.versions.map((v) => v.target)).toEqual([DEST, HEALTHY, DEST]);
    expect(red.stateHash).toBe(s1); // the revert is the same exact state as the first version
    expect((await reconcile("site.redirects.set", revert, "act-r3")).state).toBe("verified");
  });

  it("refuses a stale redirect state; nothing is written", async () => {
    const r = await exec("site.redirects.set", { site: { redirect: { path: "/x" } }, destination: DEST, liveTarget: { assetId: "a", url: "u", stateHash: "0".repeat(64) } });
    expect(r).toMatchObject({ outcome: "failed", failure: { class: "policy_denial" } });
    expect(writes("PUT")).toHaveLength(0);
  });
});

describe("site.pages.read, metrics and probe", () => {
  it("reports each live page with the state hash a later change must be approved against", async () => {
    const approved = await published();
    const r = (await siteAdapter.read!(ctx, { operation: "site.pages.read", accountId: "acct-site", externalAccountId: "site", cursor: {}, params: {} })) as ReadResult<DiscoveryItem>;
    expect(r.items).toHaveLength(1);
    expect(r.items[0]!.meta).toMatchObject({ slug: "hire-an-seo-auditor", stateHash: approved, assetId: "site:page:hire-an-seo-auditor", ctaHref: DEST });
    // That state hash is exactly what an update accepts.
    const u = await exec("site.pages.update", { ...PAGE, text: "From the read.", liveTarget: { assetId: "x", url: "x", stateHash: String(r.items[0]!.meta!.stateHash) } }, "act-2");
    expect(u.outcome).toBe("submitted");
    expect(router.ledger.filter((e) => e.host === API && e.method === "GET").every((e) => !e.tookEffect)).toBe(true);
  });

  it("metrics are first-party counters; probe is read-only", async () => {
    await published();
    await router.fetch(`https://${PUB}/hire-an-seo-auditor`, { headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/131.0" } });
    const m = await siteAdapter.metrics!(ctx, { operation: "site.pages.publish", accountId: "acct-site", externalAccountId: "site", externalIds: ["hire-an-seo-auditor"] });
    expect(m.items.find((i) => i.metric === "views")!.value).toBe(1);
    const before = router.ledger.length;
    const p = await siteAdapter.probe!(ctx, { operation: "site.pages.publish", accountId: "acct-site", externalAccountId: "site" });
    expect(p.ok).toBe(true);
    expect(router.ledger.slice(before).every((e) => e.method === "GET")).toBe(true);
    creds["acct-site"] = "wrong-key-".repeat(5);
    expect(await siteAdapter.probe!(ctx, { operation: "site.pages.publish", accountId: "acct-site", externalAccountId: "site" })).toMatchObject({ ok: false, status: "needs_connection" });
  });
});
