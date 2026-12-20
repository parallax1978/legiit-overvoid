/**
 * Overvoid's own marketing site against an installed database, through the real route handlers: the site API
 * (docs/contracts/site-api.md) driven by the site connector, the public pages on the marketing host only, exact-state
 * changes and redirects with their history, idempotency, the seller rule, per-version counters with crawler
 * filtering, immutability and row-level security, the family 07/08 computed sources, and the review-B preview.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { asInstaller, fixtureAccount, harness, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { siteAdapter, siteExternalRefFor } from "../../src/providers/site";
import { provideSitePort } from "../../src/site/port";
import { readSiteConfig, type SiteConfig } from "../../src/site/config";
import { GET as apiGET, POST as apiPOST, PUT as apiPUT } from "../../src/app/api/site/v1/[...path]/route";
import { GET as pubGET, HEAD as pubHEAD } from "../../src/app/site/[[...path]]/route";
import { contentHash, pageFromRequest, redirectStateHash, stateHashOf } from "../../src/site/document";
import { specFromFacts } from "../../src/site/calculator";
import { declaredHashes } from "../../src/site/render";
import { previewHtml, sitePreview } from "../../src/site/preview";
import { SITE_PAGES, TOOL_PRICES } from "../../src/families/sources";
import { familyContext } from "../../src/engine/pipeline/context";
import { writeChoiceVersion } from "../../src/engine/choices";
import type { ChoiceKey } from "../../src/core/operating-choices";
import type { DiscoveryItem, ProviderContext, ReadResult } from "../../src/providers/types";

const API_HOST = "site.emulator.local";
const ORIGIN = "https://tools.legiit.test";
const DASHBOARD = "https://ov.example.test";
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SEO = "https://legiit.com/categories/seo";
const AUDITS = "https://legiit.com/categories/seo-audits";
const SLUG = "seo-outsourcing-cost-calculator";
const OPS = ["site.pages.publish", "site.pages.update", "site.redirects.set", "site.pages.read"];
// Keys are made per run (never fixtures): the site API accepts exactly the key stored for each site account.
const KEYS: Record<string, string> = { "acc-site": randomBytes(24).toString("hex"), "acc-site-2": randomBytes(24).toString("hex") };
const facts = [
  { key: "price:seo:link_building", value: { label: "Link building", unit: "per link", amount: 25, currency: "USD" }, sources: [{ url: SEO, readAt: "2026-12-19" }] },
  { key: "price:seo:seo_audit", value: { label: "SEO audit", unit: "per audit", amount: 150, currency: "USD" }, sources: [{ url: SEO, readAt: "2026-12-19" }] },
];
const tracked = (u: string, c = "wo-1") => `${u}?utm_source=overvoid&utm_medium=overvoid_site&utm_campaign=07-free-tools&ov_c=${c}`;
const PAGE = { title: "What does outsourcing SEO cost?", text: "Add up the SEO work you plan to buy.\n\n# How it works\n- Pick the services\n- Enter how many and how often", form: "landing_page", destination: tracked(SEO), ctaType: "use_tool", site: { slug: SLUG, kind: "tool", tool: specFromFacts(facts), ctaType: "hire_freelancer", ctaText: "Find an SEO provider on Legiit" } };

let h: Harness;
let config: SiteConfig;
let rand = () => 0.99;
let ctx: ProviderContext;
const logs: string[] = [];

/** The network as the connector sees it: the site API and the marketing host are this deployment's own routes. */
async function network(input: string | URL, init?: RequestInit): Promise<Response> {
  const req = new Request(input, init);
  const u = new URL(req.url);
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.text();
  if (u.host === API_HOST) {
    const path = u.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    const r = new Request(req.url, { method: req.method, headers: req.headers, body });
    const c = { params: Promise.resolve({ path }) };
    return req.method === "GET" ? apiGET(r, c) : req.method === "POST" ? apiPOST(r, c) : apiPUT(r, c);
  }
  const headers = new Headers(req.headers);
  headers.set("host", u.host);
  const r = new Request(req.url, { method: req.method, headers });
  const c = { params: Promise.resolve({ path: u.pathname.split("/").filter(Boolean) }) };
  return req.method === "HEAD" ? pubHEAD(r, c) : pubGET(r, c);
}

function api(method: string, path: string, opts: { body?: unknown; key?: string | null; headers?: Record<string, string> } = {}): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json", ...opts.headers };
  const key = opts.key === undefined ? KEYS["acc-site"] : opts.key;
  if (key) headers.authorization = `Bearer ${key}`;
  return network(`https://${API_HOST}${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
}

const visit = (path: string, ua = CHROME, host = ORIGIN) => network(`${host}${path}`, { headers: { "user-agent": ua, accept: "text/html" } });
const exec = (operation: string, payload: Record<string, unknown>, actionKey: string, accountId = "acc-site") => siteAdapter.execute(ctx, { operation, accountId, externalAccountId: "site", actionKey, payload });
const reconcile = (operation: string, payload: Record<string, unknown>, actionKey: string) => siteAdapter.reconcile(ctx, { operation, accountId: "acc-site", externalAccountId: "site", actionKey, externalId: null, contentHash: "h", publicUrl: null, payload });
const stats = async (slug: string) => h.su(`select s.version_hash, s.views, s.cta_clicks, s.tool_uses, s.filtered from ov.site_page_stats s join ov.site_pages p on p.id = s.page_id where p.slug = $1`, [slug]);
const total = (rows: any[], k: string) => rows.reduce((a, r) => a + Number(r[k]), 0);
const choice = (key: ChoiceKey, scope: string, value: number) =>
  asInstaller(h, (c) => writeChoiceVersion(c, { key, scope, value, unit: "test", status: "labelled_assumption", basis: { providerRequirements: [], research: [], firstParty: [] }, method: "test fixture", changeTrigger: "test fixture", rationale: "test fixture", uncertainty: "fixture", applicability: scope, trial: null, evidenceClass: "simulated", createdBy: "test", now: h.clock.now() }));

beforeAll(async () => {
  h = await harness({ adapters: [siteAdapter], handlers: coreHandlers, model: null, fetch: network, credential: async (id) => KEYS[id] ?? null });
  ctx = h.deps.providerCtx;
  config = readSiteConfig({ OV_SITE_ORIGIN: ORIGIN, OV_PUBLIC_URL: DASHBOARD });
  provideSitePort(async () => ({ db: h.deps.db, now: () => h.clock.now(), config, credential: (id) => h.deps.providerCtx.credential(id), random: () => rand(), log: (e) => void logs.push(e) }));
  await fixtureAccount(h.t.su, "acc-site", "legiit", "overvoid_site", "site", OPS);
  await fixtureAccount(h.t.su, "acc-site-2", "legiit", "overvoid_site", "site", OPS);
  for (const [url, title] of [[SEO, "SEO services"], [AUDITS, "SEO audits"]]) {
    await h.su(`insert into ov.destinations (url, destination_class, destination_group, product, status, title) values ($1, 'buyer', 'legiit_com', 'marketplace', 'healthy', $2)`, [url, title]);
  }
  for (const f of facts) await h.su(`insert into ov.facts (key, value, status, sources, verified_at) values ($1, $2, 'verified', $3, now())`, [f.key, f.value, JSON.stringify(f.sources)]);
});

afterAll(async () => {
  provideSitePort(null);
  await h?.close();
});

describe("setup and access", () => {
  it("refuses requests without a site account's key", async () => {
    expect((await api("GET", "/status", { key: null })).status).toBe(401);
    expect((await api("GET", "/status", { key: "x".repeat(48) })).status).toBe(401);
    const ok = await (await api("GET", "/status")).json();
    expect(ok).toMatchObject({ ready: true, marketingOrigin: ORIGIN, account: "acc-site" });
  });

  it("refuses to publish until the marketing host is configured, with the fix, and the capability needs a connection", async () => {
    const saved = config;
    config = readSiteConfig({ OV_PUBLIC_URL: DASHBOARD });
    try {
      const st = await (await api("GET", "/status")).json();
      expect(st).toMatchObject({ ready: false, marketingOrigin: null });
      expect(st.fix).toMatch(/OV_SITE_ORIGIN/);
      const r = await exec("site.pages.publish", PAGE, "wo:setup:1");
      expect(r).toMatchObject({ outcome: "failed", failure: { class: "setup_required" } });
      expect(await h.su(`select 1 from ov.site_pages`)).toHaveLength(0);
      await h.deps.db.tx("ov_app", (c) => c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'health_probe', '{}', $2)`, [`health_probe:test:${randomUUID()}`, h.clock.now()]));
      await h.tick();
      const caps = await h.su(`select operation, status, fix from ov.capability_status where account_id = 'acc-site' and operation = any($1) order by operation`, [OPS]);
      expect(caps.map((c) => c.status)).toEqual(OPS.map(() => "needs_connection"));
      expect(caps[0].fix).toMatch(/OV_SITE_ORIGIN/);
    } finally {
      config = saved;
    }
    await h.su(`update ov.capability_status set status = 'tested_in_sandbox', fix = null where account_id in ('acc-site', 'acc-site-2')`);
    // The same marketing host as the dashboard is refused: every path on that host would serve the site.
    expect(readSiteConfig({ OV_SITE_ORIGIN: DASHBOARD, OV_PUBLIC_URL: DASHBOARD })).toMatchObject({ origin: null });
  });
});

let published: { stateHash: string; controlHash: string };

describe("publishing and the public page", () => {
  it("publishes through the connector, idempotently, and verifies the public page signed out", async () => {
    const r = await exec("site.pages.publish", PAGE, "wo:pub:1");
    expect(r).toMatchObject({ outcome: "submitted", externalId: SLUG, publicUrl: `${ORIGIN}/${SLUG}` });
    // A retry of the same action replays the stored answer: one page, one version.
    expect(await exec("site.pages.publish", PAGE, "wo:pub:1")).toMatchObject({ outcome: "submitted", externalId: SLUG });
    const pages = await h.su(`select p.*, (select count(*)::int from ov.site_page_versions v where v.page_id = p.id) n from ov.site_pages p`);
    expect(pages).toHaveLength(1);
    expect(pages[0]).toMatchObject({ slug: SLUG, kind: "tool", account_id: "acc-site", n: 1, external_ref: await siteExternalRefFor("wo:pub:1") });
    const doc = pageFromRequest(PAGE);
    published = { stateHash: stateHashOf({ control: doc, variant: null }), controlHash: contentHash(doc) };
    expect(pages[0].state_hash).toBe(published.stateHash);
    const rec = await reconcile("site.pages.publish", PAGE, "wo:pub:1");
    expect(rec).toMatchObject({ state: "verified" });
    // The verification fetch identifies as a crawler: never a view.
    expect(total(await stats(SLUG), "views")).toBe(0);
    expect(total(await stats(SLUG), "filtered")).toBe(1);
    const audit = await h.su(`select action, subject, detail from ov.audit_log where action = 'site.page.publish'`);
    expect(audit[0]).toMatchObject({ subject: `page:${SLUG}`, detail: { toState: published.stateHash, controlHash: published.controlHash } });
  });

  it("serves the page only on the marketing host, escaped, script-free, declaring its state", async () => {
    const res = await visit(`/${SLUG}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toMatch(/default-src 'none'/);
    expect(res.headers.get("x-overvoid-state")).toBe(published.stateHash);
    const html = await res.text();
    expect(html).not.toMatch(/<script|<iframe/i);
    expect(declaredHashes(html)).toEqual({ state: published.stateHash, version: published.controlHash });
    expect(html).toContain(`href="${ORIGIN}/${SLUG}/go?v=${published.controlHash}"`);
    expect(html).not.toMatch(/legiit\.com\/tools/);
    expect((await visit(`/${SLUG}`, CHROME, DASHBOARD)).status).toBe(404);
    expect((await visit(`/no-such-page`)).status).toBe(404);
    expect((await network(`${ORIGIN}/${SLUG}`, { method: "HEAD", headers: { "user-agent": CHROME } })).status).toBe(200);
  });

  it("answers the calculator on the server and counts human uses, views and calls to action apart from crawlers", async () => {
    const used = await (await visit(`/${SLUG}?m=6&q_link_building=4&f_link_building=monthly`)).text();
    expect(used).toContain("Total: $600.00");
    await visit(`/${SLUG}?m=6&q_link_building=4`, "Googlebot/2.1 (+http://www.google.com/bot.html)");
    const go = await visit(`/${SLUG}/go?v=${published.controlHash}`);
    expect(go.status).toBe(302);
    expect(go.headers.get("location")).toBe(tracked(SEO));
    expect((await visit(`/${SLUG}/go?v=${"0".repeat(64)}`)).status).toBe(404);
    const s = await stats(SLUG);
    expect(total(s, "views")).toBe(2); // the plain view and the calculator view
    expect(total(s, "tool_uses")).toBe(1);
    expect(total(s, "cta_clicks")).toBe(1);
    expect(total(s, "filtered")).toBe(3); // verification fetch, HEAD and the crawler
  });

  it("refuses recruitment, a taken slug, a missing or reused idempotency key, all without storing anything", async () => {
    const doc = pageFromRequest({ ...PAGE, title: "Become a seller on Legiit", site: { slug: "sell" } });
    const rule = await api("POST", "/pages", { body: { slug: "sell", document: doc, externalRef: "ov-test-1" }, headers: { "idempotency-key": "k-sell" } });
    expect(rule.status).toBe(422);
    expect((await rule.json()).error.code).toBe("seller_rule");
    const ok = pageFromRequest({ ...PAGE, site: { slug: "other" } });
    expect((await api("POST", "/pages", { body: { slug: "other", document: ok, externalRef: "ov-test-2" } })).status).toBe(428);
    const taken = await api("POST", "/pages", { body: { slug: SLUG, document: ok, externalRef: "ov-test-3" }, headers: { "idempotency-key": "k-taken" } });
    expect(taken.status).toBe(409);
    const a = await api("POST", "/pages", { body: { slug: "other", document: ok, externalRef: "ov-test-4" }, headers: { "idempotency-key": "k-other" } });
    expect(a.status).toBe(201);
    const replay = await api("POST", "/pages", { body: { slug: "other", document: ok, externalRef: "ov-test-4" }, headers: { "idempotency-key": "k-other" } });
    expect(replay.status).toBe(201);
    expect(replay.headers.get("idempotency-replayed")).toBe("true");
    const reused = await api("POST", "/pages", { body: { slug: "other-2", document: ok, externalRef: "ov-test-5" }, headers: { "idempotency-key": "k-other" } });
    expect(reused.status).toBe(422);
    expect((await reused.json()).error.code).toBe("idempotency_key_reused");
    expect((await h.su(`select slug from ov.site_pages order by slug`)).map((r) => r.slug)).toEqual(["other", SLUG]);
  });
});

describe("changes to live pages and redirects", () => {
  it("applies a change only to the exact approved state; a stale state writes nothing", async () => {
    const read = (await siteAdapter.read!(ctx, { operation: "site.pages.read", accountId: "acc-site", externalAccountId: "site", cursor: {}, params: {} })) as ReadResult<DiscoveryItem>;
    const item = read.items.find((i) => i.meta?.slug === SLUG)!;
    expect(item.meta).toMatchObject({ stateHash: published.stateHash, assetId: `site:page:${SLUG}` });
    const before = (await h.su(`select count(*)::int n from ov.site_page_versions`))[0].n;
    const stale = await exec("site.pages.update", { ...PAGE, text: "Changed.", liveTarget: { assetId: `site:page:${SLUG}`, url: `/${SLUG}`, stateHash: "f".repeat(64) } }, "wo:stale:1");
    expect(stale).toMatchObject({ outcome: "failed", failure: { class: "policy_denial" } });
    const direct = await api("PUT", `/pages/${SLUG}`, { body: { document: pageFromRequest({ ...PAGE, text: "Changed." }), externalRef: "ov-test-6" }, headers: { "idempotency-key": "k-stale", "if-match": `"${"f".repeat(64)}"` } });
    expect(direct.status).toBe(412);
    expect((await direct.json()).error.currentStateHash).toBe(published.stateHash);
    expect((await api("PUT", `/pages/${SLUG}`, { body: { externalRef: "ov-test-7" }, headers: { "idempotency-key": "k-noif" } })).status).toBe(428);
    const other = await api("PUT", `/pages/${SLUG}`, { key: KEYS["acc-site-2"], body: { externalRef: "ov-test-8" }, headers: { "idempotency-key": "k-owner", "if-match": published.stateHash } });
    expect(other.status).toBe(403);
    expect((await h.su(`select count(*)::int n from ov.site_page_versions`))[0].n).toBe(before);
    expect((await h.su(`select state_hash from ov.site_pages where slug = $1`, [SLUG]))[0].state_hash).toBe(published.stateHash);
  });

  it("shows the reviewer the live and proposed versions, then opens the approved variant exactly", async () => {
    const liveTarget = { assetId: `site:page:${SLUG}`, url: `/${SLUG}`, stateHash: published.stateHash };
    const payload = { ...PAGE, title: "How much does SEO cost to outsource?", text: "Price your SEO plan in a minute.", liveTarget, site: { slug: SLUG, change: { kind: "variant", share: 0.25 } } };
    const preview = await h.deps.db.tx("ov_app", (c) => sitePreview(c, { channel: "overvoid_site", operation: "site.pages.update", payload: { request: payload }, live_target: liveTarget }));
    expect(preview).toMatchObject({ kind: "page", slug: SLUG, live: { stateHash: published.stateHash }, problems: [] });
    if (preview?.kind !== "page" || !preview.proposed) throw new Error("no page preview");
    expect(preview.proposed.state.variant).toMatchObject({ share: 0.25, document: { title: "How much does SEO cost to outsource?" } });
    expect(declaredHashes(previewHtml(preview, "live", "control")!).version).toBe(published.controlHash);
    expect(previewHtml(preview, "proposed", "variant")).toContain("After approval, variant (25% of views)");

    const r = await exec("site.pages.update", payload, "wo:variant:1");
    expect(r).toMatchObject({ outcome: "submitted", externalId: SLUG });
    const row = (await h.su(`select state_hash, variant_share from ov.site_pages where slug = $1`, [SLUG]))[0];
    expect(row.state_hash).toBe(preview.proposed.stateHash);
    expect(Number(row.variant_share)).toBe(0.25);
    expect(await reconcile("site.pages.update", payload, "wo:variant:1")).toMatchObject({ state: "verified" });
    // The variant is served with its share's probability (here the random draw picks it).
    rand = () => 0.1;
    const v = await visit(`/${SLUG}`);
    expect(v.headers.get("x-overvoid-version")).toBe(contentHash(preview.proposed.state.variant!.document));
    rand = () => 0.99;
    expect((await visit(`/${SLUG}`)).headers.get("x-overvoid-version")).toBe(published.controlHash);
    // The approved state stays reconstructible for a preview after the page moved on.
    const back = await h.deps.db.tx("ov_app", (c) => sitePreview(c, { channel: "overvoid_site", operation: "site.pages.update", payload: { request: payload }, live_target: liveTarget }));
    expect(back?.kind === "page" && back.live?.stateHash).toBe(published.stateHash);
  });

  it("sets, moves and removes a redirect, each bound to the redirect's state, with its history", async () => {
    const path = "/seo-costs";
    const empty = redirectStateHash({ path, target: null, status: null });
    const set = { title: "r", text: "r", destination: tracked(SEO, "wo-r"), liveTarget: { assetId: `site:redirect:${path}`, url: path, stateHash: empty }, site: { redirect: { path } } };
    expect(await exec("site.redirects.set", set, "wo:redir:1")).toMatchObject({ outcome: "submitted" });
    expect(await reconcile("site.redirects.set", set, "wo:redir:1")).toMatchObject({ state: "verified" });
    const hop = await visit(path);
    expect(hop.status).toBe(302);
    expect(hop.headers.get("location")).toBe(tracked(SEO, "wo-r"));
    const s1 = redirectStateHash({ path, target: tracked(SEO, "wo-r"), status: 302 });
    expect(await exec("site.redirects.set", { ...set, destination: tracked(AUDITS, "wo-r2") }, "wo:redir:stale")).toMatchObject({ outcome: "failed", failure: { class: "policy_denial" } });
    const moved = { ...set, destination: tracked(AUDITS, "wo-r2"), liveTarget: { ...set.liveTarget, stateHash: s1 } };
    expect(await exec("site.redirects.set", moved, "wo:redir:2")).toMatchObject({ outcome: "submitted" });
    expect((await visit(path)).headers.get("location")).toBe(tracked(AUDITS, "wo-r2"));
    const s2 = redirectStateHash({ path, target: tracked(AUDITS, "wo-r2"), status: 302 });
    const removed = { ...set, liveTarget: { ...set.liveTarget, stateHash: s2 }, site: { redirect: { path, target: null } } };
    const preview = await h.deps.db.tx("ov_app", (c) => sitePreview(c, { channel: "overvoid_site", operation: "site.redirects.set", payload: { request: removed }, live_target: removed.liveTarget }));
    expect(preview).toMatchObject({ kind: "redirect", live: { state: { target: tracked(AUDITS, "wo-r2") } }, proposed: { state: { target: null }, stateHash: empty } });
    expect(await exec("site.redirects.set", removed, "wo:redir:3")).toMatchObject({ outcome: "submitted" });
    expect((await visit(path)).status).toBe(404);
    const hist = await (await api("GET", `/redirects?path=${encodeURIComponent(path)}`)).json();
    expect(hist.redirect).toMatchObject({ target: null, stateHash: empty });
    expect(hist.redirect.versions.map((v: any) => v.target)).toEqual([tracked(SEO, "wo-r"), tracked(AUDITS, "wo-r2"), null]);
    const rule = await api("PUT", "/redirects", { body: { path: "/join", target: "https://legiit.com/register/seller", status: 302, externalRef: "ov-test-9" }, headers: { "idempotency-key": "k-join", "if-match": redirectStateHash({ path: "/join", target: null, status: null }) } });
    expect(rule.status).toBe(422);
    expect((await rule.json()).error.code).toBe("seller_rule");
  });
});

describe("storage rules", () => {
  it("keeps versions immutable and pages undeletable", async () => {
    await expect(h.su(`update ov.site_page_versions set document = '{}'`)).rejects.toThrow();
    await expect(h.su(`delete from ov.site_page_versions`)).rejects.toThrow();
    await expect(h.su(`delete from ov.site_pages where slug = $1`, [SLUG])).rejects.toThrow();
    await expect(h.su(`update ov.site_pages set slug = 'renamed' where slug = $1`, [SLUG])).rejects.toThrow();
    await expect(h.su(`update ov.site_redirect_versions set target = null`)).rejects.toThrow();
  });

  it("gives each role only what it needs", async () => {
    await expect(h.deps.db.tx("ov_ingest", (c) => c.query(`insert into ov.site_pages (slug, kind, account_id, state_hash, external_ref, last_external_ref) values ('x', 'landing', 'acc-site', $1, 'r', 'r')`, ["a".repeat(64)]))).rejects.toThrow();
    await expect(h.deps.db.tx("ov_ingest", (c) => c.query(`select * from ov.site_idempotency`))).rejects.toThrow();
    await expect(h.deps.db.tx("ov_web", (c) => c.query(`update ov.site_pages set updated_at = now()`))).rejects.toThrow();
    await expect(h.deps.db.tx("ov_app", (c) => c.query(`update ov.site_page_versions set action_key = 'x'`))).rejects.toThrow();
    const ingestSees = await h.deps.db.tx("ov_ingest", (c) => c.query(`select count(*)::int n from ov.site_page_versions`));
    const live = await h.su(`select count(*)::int n from ov.site_page_versions v join ov.site_pages p on v.id in (p.live_version_id, p.variant_version_id)`);
    expect(ingestSees.rows[0].n).toBe(live[0].n); // only live versions are readable by the public path
    // Counters cannot be written for a version that is not live.
    await expect(h.deps.db.tx("ov_ingest", (c) => c.query(`insert into ov.site_page_stats (page_id, version_hash, day, views) select id, $1, current_date, 1 from ov.site_pages limit 1`, ["e".repeat(64)]))).rejects.toThrow();
  });
});

describe("families 07 and 08: computed findings and the planning context", () => {
  it("gives families the live pages, their state hashes and the verified prices", async () => {
    const fctx = await h.deps.db.tx("ov_app", (c) => familyContext(c, h.clock.now()));
    const page = fctx.sitePages!.find((p) => p.slug === SLUG)!;
    const row = (await h.su(`select state_hash from ov.site_pages where slug = $1`, [SLUG]))[0];
    expect(page).toMatchObject({ kind: "tool", accountId: "acc-site", stateHash: row.state_hash, toolHash: contentHash(PAGE.site.tool), variant: { share: 0.25 } });
    expect(fctx.prices!.map((p) => p.key)).toEqual(facts.map((f) => f.key).sort());
  });

  it("raises a price update when a verified catalogue price changes under the live calculator", async () => {
    const run = () => h.deps.db.tx("ov_app", (c) => TOOL_PRICES.compute!(c, { id: "07-free-tools:tools.prices", config: {} }, h.clock.now(), () => null));
    expect(await run()).toEqual([]);
    await h.su(`update ov.facts set value = jsonb_set(value, '{amount}', '30') where key = 'price:seo:link_building'`);
    const found = await run();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: "tool_prices_changed", meta: { slug: SLUG, accountId: "acc-site" } });
    expect(found[0]!.quote).toContain("2500 → 3000");
    await h.su(`update ov.facts set value = jsonb_set(value, '{amount}', '25') where key = 'price:seo:link_building'`);
  });

  it("finds a live variant that underperforms its control once both arms reach the recorded sample", async () => {
    const run = () => h.deps.db.tx("ov_app", (c) => SITE_PAGES.compute!(c, { id: "08-landing-measurement:site.pages", config: {} }, h.clock.now(), () => null));
    const page = (await h.su(`select p.id, p.state_hash, lv.content_hash c, vv.content_hash v from ov.site_pages p join ov.site_page_versions lv on lv.id = p.live_version_id join ov.site_page_versions vv on vv.id = p.variant_version_id where p.slug = $1`, [SLUG]))[0];
    // No measurement window recorded: nothing is judged.
    expect((await run()).filter((f) => f.kind.startsWith("site_variant"))).toEqual([]);
    await choice("measurement.evaluate_after_hours", "channel:overvoid_site", 48);
    h.clock.advance(49 * 3600);
    const day = h.clock.now().toISOString().slice(0, 10);
    await h.su(`insert into ov.site_page_stats (page_id, version_hash, day, views, cta_clicks) values ($1, $2, $4, 400, 40), ($1, $3, $4, 120, 1)
                on conflict (page_id, version_hash, day) do update set views = excluded.views, cta_clicks = excluded.cta_clicks`, [page.id, page.c, page.v, day]);
    const found = (await run()).filter((f) => f.kind.startsWith("site_variant"));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: "site_variant_underperforming", meta: { slug: SLUG, stateHash: page.state_hash } });
  });

  it("opens a variant only where the page's own traffic supports the recorded sample, and flags an unhealthy destination", async () => {
    const run = () => h.deps.db.tx("ov_app", (c) => SITE_PAGES.compute!(c, { id: "08-landing-measurement:site.pages", config: {} }, h.clock.now(), () => null));
    // "other" has no variant; give its control a measurement window of traffic.
    const other = (await h.su(`select p.id, p.state_hash, lv.content_hash c from ov.site_pages p join ov.site_page_versions lv on lv.id = p.live_version_id where p.slug = 'other'`))[0];
    const day = h.clock.now().toISOString().slice(0, 10);
    const yesterday = new Date(h.clock.now().getTime() - 86400_000).toISOString().slice(0, 10);
    await h.su(`insert into ov.site_page_stats (page_id, version_hash, day, views) values ($1, $2, $3, 10), ($1, $2, $4, 10)`, [other.id, other.c, day, yesterday]);
    expect((await run()).filter((f) => f.kind === "site_variant_ready")).toEqual([]); // too little traffic for 30 per arm
    await h.su(`update ov.site_page_stats set views = 900 where page_id = $1`, [other.id]);
    const ready = (await run()).filter((f) => f.kind === "site_variant_ready");
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ meta: { slug: "other", stateHash: other.state_hash, share: 0.2 } });
    // The call to action's directory destination fails: a change to a healthy one of the same product is found.
    await h.su(`update ov.destinations set status = 'failing' where url = $1`, [SEO]);
    const bad = (await run()).filter((f) => f.kind === "site_destination_unhealthy");
    expect(bad.map((f) => f.meta?.slug).sort()).toEqual(["other", SLUG]);
    expect(bad[0]).toMatchObject({ meta: { oldUrl: SEO, product: "marketplace", group: "legiit_com" } });
    await h.su(`update ov.destinations set status = 'healthy' where url = $1`, [SEO]);
  });
});
