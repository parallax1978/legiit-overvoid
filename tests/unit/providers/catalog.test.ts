/**
 * Contract tests: the catalog feed connector against the Legiit emulator, which serves the public site
 * (legiit.emulator.local) and Overvoid's catalog feed contract (catalog.emulator.local,
 * docs/contracts/catalog-feed.md). The emulator pages at CATALOG_MAX_PAGE_SIZE records.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { CATALOG_MAX_PAGE_SIZE, createLegiitEmulator, type LegiitEmulator } from "../../../packages/emulators/src/legiit";
import { catalogAdapter, CATALOG_OPERATIONS, HOSTS } from "@/providers/catalog";
import { restrictedCapability, type DiscoveryItem, type ProviderContext, type ReadResult } from "@/providers/types";

const SITE = "legiit.emulator.local";
const API = "catalog.emulator.local";
const L = "https://legiit.com";
const OP = "legiit.catalog.read";

let now: Date;
let router: Router;
let site: LegiitEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2026-12-19T12:00:00Z");
  router = createRouter();
  site = createLegiitEmulator({ now: () => now });
  router.register(SITE, site.handle);
  router.register(API, site.handle);
  site.catalogTokens.set("catalog-token", ["catalog:read"]);
  site.catalogTokens.set("no-scope-token", ["blog.posts:read"]);
  site.seedService({
    id: "svc-1", title: "Technical SEO audit", category: "SEO",
    seller: { id: "usr-1", username: "seo-pro", refCode: "seo-pro", contact: { email: "  Owner@Example.COM ", consent: "seller_updates" }, audiences: [{ url: "https://www.youtube.com/@seo-pro", platform: "youtube", followers: 12000 }, { url: "javascript:alert(1)", platform: "x", followers: null }] },
  });
  site.seedService({ id: "svc-2", title: "Local SEO citations", category: "SEO", seller: { id: "usr-1", username: "seo-pro" } });
  site.seedService({ id: "svc-3", title: "Blog article writing", category: null, seller: { id: "usr-2", username: "writer" } });
  creds = { "acct-catalog": "catalog-token" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const read = (cursor: Record<string, unknown> = {}, params: Record<string, unknown> = {}, accountId: string | null = "acct-catalog") => catalogAdapter.read!(ctx, { operation: OP, accountId, externalAccountId: accountId ? "catalog" : null, cursor, params }) as Promise<ReadResult<DiscoveryItem>>;
const probe = (accountId = "acct-catalog") => catalogAdapter.probe!(ctx, { operation: OP, accountId, externalAccountId: "catalog" });
const servicesCalls = () => router.ledger.filter((e) => e.host === API && e.path === "/services");
/** The failure a rejected read carries (null when the read succeeded). */
const failure = (p: Promise<unknown>) => p.then(() => null, (e) => (e as { failure?: unknown }).failure ?? e);
const kinds = (r: ReadResult<DiscoveryItem>) => r.items.map((i) => (i.kind === "service" ? `${i.kind}:${i.meta!.serviceId}` : i.kind));

/** Read whole passes until the feed says the pass is done. */
async function readPass(cursor: Record<string, unknown> = {}) {
  const items: DiscoveryItem[] = [];
  for (let i = 0; i < 20; i++) {
    const r = await read(cursor);
    items.push(...r.items);
    cursor = r.cursor;
    if (r.cursor.done) break;
  }
  return { items, cursor };
}

describe("catalog connector: declarations", () => {
  it("declares one read-only discovery operation with no spend, unverified until Legiit implements the contract", () => {
    expect(CATALOG_OPERATIONS).toHaveLength(1);
    const op = CATALOG_OPERATIONS[0]!;
    expect(op).toMatchObject({ id: OP, provider: "catalog", channel: "legiit_destinations", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery", endpoint: { method: "GET", url: "https://legiit.com/api/overvoid/catalog/v1/services", docs: "docs/contracts/catalog-feed.md" } });
    expect(op.restriction.automated).toBe("unverified");
    expect(op.restriction.summary).toMatch(/contract defined by Overvoid, awaiting Legiit implementation/);
    expect(op.restriction.sources).toEqual([{ url: "docs/contracts/catalog-feed.md", readAt: "2026-12-19" }]);
    expect(op.restriction.conditions.join(" ")).toMatch(/catalog:read/);
    expect(restrictedCapability(op)?.status).toBe("needs_review");
    expect(HOSTS).toEqual({ catalog: "https://legiit.com/api/overvoid/catalog/v1" });
    expect(catalogAdapter.hostKeys).toEqual(["catalog"]);
  });

  it("execute and reconcile refuse: the feed is read-only and nothing is called", async () => {
    const r = await catalogAdapter.execute(ctx, { operation: OP, accountId: "acct-catalog", externalAccountId: "catalog", actionKey: "a", payload: {} });
    expect(r).toMatchObject({ outcome: "failed", failure: { class: "hard_refusal" } });
    expect((await catalogAdapter.reconcile(ctx, { operation: OP, accountId: "acct-catalog", externalAccountId: "catalog", actionKey: "a", externalId: null, contentHash: "h", publicUrl: null, payload: {} })).state).toBe("not_found");
    expect(await failure(catalogAdapter.read!(ctx, { operation: "legiit.catalog.write", accountId: "acct-catalog", externalAccountId: "catalog", cursor: {}, params: {} }))).toMatchObject({ class: "hard_refusal" });
    expect(router.ledger).toHaveLength(0);
  });
});

describe("legiit.catalog.read", () => {
  it("missing credential: missing_credential with no call", async () => {
    expect(await failure(read({}, {}, "acct-none"))).toMatchObject({ class: "missing_credential" });
    expect(await failure(read({}, {}, null))).toMatchObject({ class: "missing_credential" });
    expect(router.ledger).toHaveLength(0);
  });

  it("a token Legiit refuses is auth_expired; a token without catalog:read is setup_required", async () => {
    creds["acct-catalog"] = "revoked-token";
    expect(await failure(read())).toMatchObject({ class: "auth_expired", status: 401 });
    creds["acct-catalog"] = "no-scope-token";
    expect(await failure(read())).toMatchObject({ class: "setup_required", status: 403 });
  });

  it("429 with Retry-After: rate_limited with the server's reset", async () => {
    router.inject({ host: API, path: "/services", kind: "status", status: 429, headers: { "retry-after": "30" }, body: { error: { code: "rate_limited", message: "slow down" } } });
    expect(await failure(read())).toMatchObject({ class: "rate_limited", retryAfterSeconds: 30 });
  });

  it("first read: the programme item, then the first page of services, with no invented page size", async () => {
    const r = await read();
    expect(kinds(r)).toEqual(["programme", "service:svc-1", "service:svc-2"]);
    expect(CATALOG_MAX_PAGE_SIZE).toBe(2);
    const at = now.toISOString();
    expect(r.items[0]).toEqual({
      externalId: "programme:2026-12-01", observedAt: at, url: `${L}/affiliates`, text: site.programme.terms.summary, kind: "programme", author: null,
      meta: { version: "2026-12-01", updatedAt: site.programme.updatedAt, linkParam: "ref", termsUrl: `${L}/affiliates` },
    });
    const updatedAt = site.catalogServices.get("svc-1")!.updatedAt;
    expect(r.items[1]).toEqual({
      externalId: `service:svc-1@${updatedAt}`, observedAt: at, url: `${L}/seo-pro/technical-seo-audit`, text: "Technical SEO audit", kind: "service", author: "seo-pro",
      meta: {
        serviceId: "svc-1", title: "Technical SEO audit", category: "SEO", active: true, updatedAt, sellerId: "usr-1", sellerUsername: "seo-pro", verifiedSeller: true, refCode: "seo-pro",
        contact: "owner@example.com", consent: true, audiences: [{ url: "https://www.youtube.com/@seo-pro", platform: "youtube", followers: 12000 }], linkParam: "ref",
      },
    });
    expect(r.items[2]!.meta).toMatchObject({ serviceId: "svc-2", sellerId: "usr-1", contact: "owner@example.com", consent: true, linkParam: "ref" });
    expect(r.cursor).toMatchObject({ updatedSince: null, page: expect.any(String), programmeVersion: "2026-12-01", done: false });
    expect(router.ledger.map((e) => `${e.method} ${e.path} ${JSON.stringify(e.query)}`)).toEqual(["GET /programme {}", "GET /services {}"]);
    expect(r.usage.reads).toBe(2);
  });

  it("pages across calls until done, then starts the next pass from serverTime", async () => {
    const a = await read();
    const b = await read(a.cursor);
    expect(kinds(b)).toEqual(["service:svc-3"]);
    expect(b.items[0]!.meta).toMatchObject({ sellerUsername: "writer", category: null, refCode: null, contact: null, consent: false, audiences: [], linkParam: "ref" });
    expect(b.cursor).toMatchObject({ updatedSince: now.toISOString(), page: null, programmeVersion: "2026-12-01", done: true });
    expect(servicesCalls()[1]!.query).toEqual({ cursor: a.cursor.page });
    const c = await read(b.cursor);
    expect(c.items).toEqual([]);
    expect(c.cursor).toMatchObject({ updatedSince: now.toISOString(), page: null, done: true });
    expect(servicesCalls()[2]!.query).toEqual({ updatedSince: now.toISOString() });
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
  });

  it("incremental read returns only changed services, removals included (deactivated service, seller who lost verification)", async () => {
    const pass = await readPass();
    expect(pass.items.filter((i) => i.kind === "service")).toHaveLength(3);
    const before = new Set(pass.items.map((i) => i.externalId));
    // Same clock as the last serverTime: the emulator still stamps the changes later than it, as the contract requires.
    site.deactivateService("svc-2");
    site.unverifySeller("usr-2");
    const r = await read(pass.cursor);
    expect(kinds(r)).toEqual(["service:svc-2", "service:svc-3"]);
    expect(r.items[0]!.meta).toMatchObject({ active: false, verifiedSeller: true });
    expect(r.items[1]!.meta).toMatchObject({ active: true, verifiedSeller: false });
    for (const i of r.items) expect(before.has(i.externalId), i.externalId).toBe(false);
    expect(servicesCalls().at(-1)!.query).toEqual({ updatedSince: pass.cursor.updatedSince });
    // The deactivated service's public page is gone from the site; the others remain.
    expect((await router.fetch(`https://${SITE}/seo-pro/local-seo-citations`, { redirect: "manual" })).status).toBe(302);
    expect((await router.fetch(`https://${SITE}/seo-pro/technical-seo-audit`)).status).toBe(200);
  });

  it("a programme version change emits a new programme item and its link parameter; the same version emits none", async () => {
    const pass = await readPass();
    expect(pass.items.filter((i) => i.kind === "programme")).toHaveLength(1);
    expect((await read(pass.cursor)).items).toEqual([]);
    site.setProgramme({ version: "2027-01-01", link: null, terms: { summary: "New terms.", url: `${L}/affiliates/terms` } });
    site.updateService("svc-1", { title: "Technical SEO audit (2027)" });
    const r = await read(pass.cursor);
    expect(kinds(r)).toEqual(["programme", "service:svc-1"]);
    expect(r.items[0]).toMatchObject({ externalId: "programme:2027-01-01", url: `${L}/affiliates/terms`, text: "New terms.", meta: { version: "2027-01-01", linkParam: null, termsUrl: `${L}/affiliates/terms` } });
    expect(r.items[1]!.meta).toMatchObject({ title: "Technical SEO audit (2027)", linkParam: null });
    expect(r.cursor.programmeVersion).toBe("2027-01-01");
  });

  it("skips malformed records one by one and keeps the rest of the page", async () => {
    const good = { id: "svc-9", url: `${L}/seo-pro/audit`, title: "Audit", category: "SEO", active: true, updatedAt: "2026-12-18T10:00:00.000Z", seller: { id: "usr-1", username: "seo-pro", verifiedSeller: true, refCode: null, contact: { email: "not-an-email", consent: "seller_updates" }, audiences: [{ url: "http://example.org/blog", platform: "blog", followers: -3 }, { url: "ftp://example.org", platform: "ftp", followers: 1 }, "x"] } };
    const bad = [
      { ...good, id: "svc-http", url: "http://legiit.com/seo-pro/audit" },
      { ...good, id: "svc-offsite", url: "https://evil.example/seo-pro/audit" },
      { ...good, id: "svc-lookalike", url: "https://legiit.com.evil.example/x" },
      { ...good, id: undefined },
      { ...good, id: "svc-active", active: "yes" },
      { ...good, id: "svc-date", updatedAt: "yesterday" },
      { ...good, id: "svc-title", title: "  " },
      { ...good, id: "svc-verified", seller: { ...good.seller, verifiedSeller: "true" } },
      { ...good, id: "svc-noseller", seller: null },
      "svc-string",
      null,
    ];
    router.inject({ host: API, path: "/services", kind: "status", status: 200, body: { services: [bad[0], good, ...bad.slice(1)], nextCursor: null, serverTime: now.toISOString() } });
    const r = await read();
    expect(kinds(r)).toEqual(["programme", "service:svc-9"]);
    expect(r.items[1]!.meta).toMatchObject({ contact: null, consent: false, audiences: [{ url: "http://example.org/blog", platform: "blog", followers: null }] });
    expect(r.cursor).toMatchObject({ done: true, skipped: bad.length, updatedSince: now.toISOString() });
  });

  it("a response that breaks the contract as a whole is a content_defect, not a silent empty read", async () => {
    router.inject({ host: API, path: "/programme", kind: "status", status: 200, body: { programme: { version: "", terms: { summary: "x", url: `${L}/t` } } } });
    expect(await failure(read())).toMatchObject({ class: "content_defect" });
    router.inject({ host: API, path: "/services", kind: "status", status: 200, body: { services: [], nextCursor: null } });
    expect(await failure(read())).toMatchObject({ class: "content_defect" });
  });

  it("a page cursor the server no longer accepts restarts the pass from updatedSince in the same call", async () => {
    const r = await read({ updatedSince: null, page: "expired-cursor", programmeVersion: "2026-12-01", done: false });
    expect(kinds(r)).toEqual(["service:svc-1", "service:svc-2"]);
    expect(servicesCalls().map((e) => [e.status, e.query])).toEqual([[400, { cursor: "expired-cursor" }], [200, {}]]);
    expect(r.usage.reads).toBe(3);
  });

  it("sends a page size only when one is configured on the source; the server's maximum still applies", async () => {
    const a = await read({}, { limit: 1 });
    expect(kinds(a)).toEqual(["programme", "service:svc-1"]);
    expect(servicesCalls()[0]!.query).toEqual({ limit: "1" });
    const b = await read({}, { maxItems: 50 });
    expect(b.items.filter((i) => i.kind === "service")).toHaveLength(CATALOG_MAX_PAGE_SIZE);
    expect(servicesCalls()[1]!.query).toEqual({ limit: "50" });
  });
});

describe("probe", () => {
  it("ok with a catalog:read token, read-only", async () => {
    expect(await probe()).toMatchObject({ ok: true, detail: expect.stringMatching(/programme version 2026-12-01/) });
    expect(router.ledger.map((e) => `${e.method} ${e.path}`)).toEqual(["GET /programme"]);
  });

  it("not ok without a credential, with a refused token or without the scope (each waits for a connection)", async () => {
    expect(await probe("acct-none")).toMatchObject({ ok: false, status: "needs_connection", detail: expect.stringMatching(/no credential/) });
    creds["acct-catalog"] = "revoked-token";
    expect(await probe()).toMatchObject({ ok: false, status: "needs_connection", detail: expect.stringMatching(/bad token/) });
    creds["acct-catalog"] = "no-scope-token";
    expect(await probe()).toMatchObject({ ok: false, status: "needs_connection", detail: expect.stringMatching(/insufficient scope/) });
    router.inject({ host: API, path: "/programme", kind: "status", status: 503 });
    creds["acct-catalog"] = "catalog-token";
    const down = await probe();
    expect(down.ok).toBe(false);
    expect(down.status).toBeUndefined();
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
  });
});
