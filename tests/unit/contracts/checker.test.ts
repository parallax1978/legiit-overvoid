/**
 * The contract checker (scripts/contract-check.ts, bundled as docs/contracts/tools/overvoid-contract-check.mjs)
 * passes against Overvoid's emulators of the three interfaces and against the real /api/events route handler, fails
 * on deliberately broken responses, sends only GET requests to Legiit's interfaces, and never prints the token.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createLegiitEmulator, type LegiitEmulator } from "../../../packages/emulators/src/legiit";
import { createPlacementsEmulator, type PlacementsEmulator } from "../../../packages/emulators/src/placements";
import { main } from "../../../scripts/contract-check";
import { USER_AGENT } from "../../../scripts/contracts/checker";
import { memoryEventsDb } from "../../../scripts/contracts/build";
import { provideMeasurementPort, readMeasurementConfig } from "../../../src/measurement/port";
import { OPTIONS, POST } from "../../../src/app/api/events/route";

const TOKEN = "s3cret-contract-token-value";
const CATALOG = "catalog.emulator.local";
const BLOG = "blog.emulator.local";
const PLACEMENTS = "placements.emulator.local";

let now: Date;
let router: Router;
let site: LegiitEmulator;
let push: PlacementsEmulator;

beforeEach(() => {
  now = new Date("2026-12-20T10:00:00Z");
  router = createRouter();
  site = createLegiitEmulator({ now: () => now });
  push = createPlacementsEmulator({ now: () => now });
  router.register(CATALOG, site.handle);
  router.register(BLOG, site.handle);
  router.register(PLACEMENTS, push.handle);
  site.catalogTokens.set(TOKEN, ["catalog:read"]);
  site.blogTokens.set(TOKEN, ["blog.posts:read"]);
  site.blogTokens.set("writer", ["blog.posts:read", "blog.posts:write"]);
  push.tokens.set(TOKEN, ["push:read", "placements:read"]);
  push.tokens.set("writer", ["push:send", "placements:write"]);
  site.seedService({ id: "svc-1", title: "Technical SEO audit", category: "SEO", seller: { id: "usr-1", username: "seo-pro", refCode: "seo-pro", contact: { email: "owner@example.com", consent: "seller_updates" }, audiences: [{ url: "https://www.youtube.com/@seo-pro", platform: "youtube", followers: 12000 }] } });
  site.seedService({ id: "svc-2", title: "Local SEO citations", category: "SEO", seller: { id: "usr-1", username: "seo-pro" } });
  site.seedService({ id: "svc-3", title: "Blog article writing", category: null, seller: { id: "usr-2", username: "writer" } });
  push.segments.set("seg_buyers_web", { id: "seg_buyers_web", name: "Buyers who allowed web notifications", platform: "web", subscribers: 18240, intents: ["buyers_of_services"], sellerOnly: false, record: "first_party_customer_record", limits: { titleMaxChars: 50, bodyMaxChars: 120 } });
});

interface Ran {
  code: number;
  out: string[];
  err: string[];
  sleeps: number[];
}

async function check(argv: string[], opts: { fetch?: typeof fetch; env?: Record<string, string> } = {}): Promise<Ran> {
  const out: string[] = [];
  const err: string[] = [];
  const sleeps: number[] = [];
  const code = await main(argv, { env: opts.env ?? { OV_CONTRACT_TOKEN: TOKEN }, out: (l) => out.push(l), err: (l) => err.push(l), fetch: opts.fetch ?? (router.fetch as typeof fetch), sleep: async (ms) => void sleeps.push(ms) });
  return { code, out, err, sleeps };
}

const lines = (r: Ran) => r.out.filter((l) => /^(PASS|FAIL) {2}/.test(l));
const fails = (r: Ran) => lines(r).filter((l) => l.startsWith("FAIL"));
const tokenAbsent = (r: Ran) => expect([...r.out, ...r.err].join("\n")).not.toContain(TOKEN);
const onlyGets = () => expect(router.ledger.filter((e) => e.method !== "GET").map((e) => `${e.method} ${e.path}`)).toEqual([]);

/** A fetch that alters selected responses of the emulator. */
const breaking = (alter: (url: URL, init: RequestInit, res: Response) => Promise<Response | null>): typeof fetch =>
  (async (input: string | URL, init: RequestInit = {}) => {
    const res = await router.fetch(input, init);
    return (await alter(new URL(String(input)), init, res.clone())) ?? res;
  }) as typeof fetch;

describe("catalog", () => {
  it("passes against the emulator, follows every page, reads only, and never prints the token", async () => {
    const r = await check(["--interface", "catalog", "--base", `https://${CATALOG}`]);
    expect(fails(r)).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.out[0]).toBe(`Overvoid contract check: catalog at https://${CATALOG} (docs/contracts/openapi/catalog-feed.openapi.json; read-only: GET requests only)`);
    expect(r.out.at(-1)).toMatch(/^OK: \d+ checks, \d+ passed, 0 failed$/);
    expect(lines(r).join("\n")).toMatch(/page 2 of the pass, 1 record\(s\), ordered by updatedAt; nextCursor null: the pass is complete/);
    expect(lines(r).length).toBeGreaterThanOrEqual(10);
    onlyGets();
    tokenAbsent(r);
    expect(new Set(router.ledger.map((e) => e.host))).toEqual(new Set([CATALOG]));
  });

  it("fails on a broken page (no serverTime), with exit code 1", async () => {
    router.inject({ host: CATALOG, path: "/services", kind: "status", status: 200, body: { services: [], nextCursor: null } });
    const r = await check(["--interface", "catalog", "--base", `https://${CATALOG}`]);
    expect(r.code).toBe(1);
    expect(fails(r)).toEqual([expect.stringMatching(/^FAIL {2}GET \/services {2}.*serverTime/)]);
    expect(r.out.at(-1)).toMatch(/^FAILED: \d+ checks, \d+ passed, 1 failed$/);
  });

  it("fails when an unauthenticated request is answered without the Bearer challenge", async () => {
    router.inject({ host: CATALOG, path: "/programme", kind: "status", status: 401, body: { error: { code: "unauthorized", message: "no token" } } });
    const r = await check(["--interface", "catalog", "--base", `https://${CATALOG}`]);
    expect(r.code).toBe(1);
    expect(fails(r)).toEqual([expect.stringMatching(/header WWW-Authenticate is required/)]);
  });

  it("waits out a 429 once, exactly as long as Retry-After asks, then continues", async () => {
    router.inject({ host: CATALOG, path: "/programme", kind: "status", status: 429, headers: { "retry-after": "2" }, body: { error: { code: "rate_limited", message: "slow down" } } });
    const r = await check(["--interface", "catalog", "--base", `https://${CATALOG}`]);
    expect(r.code).toBe(0);
    expect(r.sleeps).toEqual([2000]);
  });
});

describe("blog", () => {
  async function publishedPost() {
    const post = async (path: string, key: string, body: unknown, ifMatch?: string) =>
      (await (await router.fetch(`https://${BLOG}${path}`, { method: "POST", headers: { authorization: "Bearer writer", "idempotency-key": key, "content-type": "application/json", ...(ifMatch ? { "if-match": ifMatch } : {}) }, body: JSON.stringify(body) })).json()) as any;
    const created = await post("/posts", "k1", { status: "draft", title: "How to brief an SEO freelancer", body: "Tell them which pages matter.", format: "markdown", externalRef: "ov-3f2a9c41d7e85b06a1c3f9e2d4b7a8c5e1f0d3b2" });
    const published = await post(`/posts/${created.post.id}/publish`, "k2", { expectedRevision: created.post.revision });
    router.ledger.length = 0;
    return published.post as { id: string; url: string };
  }

  it("passes without a post (the post checks are reported as skipped)", async () => {
    const r = await check(["--interface", "blog", "--base", `https://${BLOG}`]);
    expect(fails(r)).toEqual([]);
    expect(r.code).toBe(0);
    expect(lines(r).at(-1)).toMatch(/^PASS {2}GET \/posts\/\{id\} {2}skipped: pass --post-id or --post-url/);
    onlyGets();
    tokenAbsent(r);
  });

  it("passes with an existing post given by URL: post, ETag, revisions and every lookup", async () => {
    const p = await publishedPost();
    const r = await check(["--interface", "blog", "--base", `https://${BLOG}`, "--post-url", p.url]);
    expect(fails(r)).toEqual([]);
    expect(r.code).toBe(0);
    const text = lines(r).join("\n");
    expect(text).toMatch(/ETag equals its revision/);
    expect(text).toMatch(/ignores a trailing slash, a query string and a fragment/);
    expect(text).toMatch(/lookup by the post's externalRef finds it/);
    onlyGets();
  });

  it("fails when the ETag is not the post's revision", async () => {
    const p = await publishedPost();
    const wrongEtag = breaking(async (url, _init, res) => {
      if (!/^\/posts\/[^/]+$/.test(url.pathname) || res.status !== 200) return null;
      const headers = new Headers(res.headers);
      headers.set("etag", '"rev-0"');
      return new Response(await res.text(), { status: 200, headers });
    });
    const r = await check(["--interface", "blog", "--base", `https://${BLOG}`, "--post-id", p.id], { fetch: wrongEtag });
    expect(r.code).toBe(1);
    expect(fails(r)).toEqual([expect.stringMatching(/ETag is "rev-0", expected "rev-\d+"/)]);
  });
});

describe("placements", () => {
  it("passes with and without existing objects", async () => {
    const plain = await check(["--interface", "placements", "--base", `https://${PLACEMENTS}`]);
    expect(fails(plain)).toEqual([]);
    expect(plain.code).toBe(0);
    tokenAbsent(plain);

    const send = async (path: string, body: unknown) => (await (await router.fetch(`https://${PLACEMENTS}${path}`, { method: "POST", headers: { authorization: "Bearer writer", "idempotency-key": path, "content-type": "application/json" }, body: JSON.stringify(body) })).json()) as any;
    const c = await send("/push/campaigns", { externalRef: "ov-3f2a9c41d7e85b06a1c3f9e2d4b7a8c5e1f0d3b2", segmentId: "seg_buyers_web", title: "Hire a technical SEO auditor", body: "Fixed-price audits.", url: "https://legiit.com/categories/seo" });
    const p = await send("/placements", { externalRef: "ov-77c1e4b9a20d6f835c1e7a94b3d2f6081c5a9e47", audience: { intents: ["buyers_of_services"] }, title: "Need links?", body: "Compare link building.", ctaLabel: "Browse", url: "https://legiit.com/categories/seo", startsAt: "2026-12-20T10:00:00Z", endsAt: "2026-12-27T10:00:00Z" });
    push.deliver(c.campaign.id, { delivered: 17410 });
    push.goLive(p.placement.id);
    router.ledger.length = 0;
    const full = await check(["--interface", "placements", "--base", `https://${PLACEMENTS}`, "--campaign-id", c.campaign.id, "--placement-id", p.placement.id]);
    expect(fails(full)).toEqual([]);
    expect(full.code).toBe(0);
    expect(lines(full).join("\n")).toMatch(/lookup by the placement's externalRef finds it/);
    onlyGets();
  });

  it("fails when a segment breaks the schema (a seller-only segment without the seller record)", async () => {
    push.segments.set("seg_sellers", { id: "seg_sellers", name: "Sellers", platform: "app", subscribers: 10, intents: ["existing_sellers"], sellerOnly: true, record: "first_party_customer_record", limits: { titleMaxChars: 40, bodyMaxChars: 100 } });
    const r = await check(["--interface", "placements", "--base", `https://${PLACEMENTS}`]);
    expect(r.code).toBe(1);
    expect(fails(r)).toEqual([expect.stringMatching(/^FAIL {2}GET \/push\/segments {2}.*record/)]);
  });
});

describe("events (an Overvoid deployment's /api/events)", () => {
  const ORIGIN = "https://legiit.com";
  let mem: ReturnType<typeof memoryEventsDb>;
  beforeEach(() => {
    mem = memoryEventsDb();
    provideMeasurementPort(async () => ({ db: mem.db, now: () => now, config: readMeasurementConfig({ OV_EVENT_ORIGINS: ORIGIN }) }));
  });
  afterEach(() => provideMeasurementPort(null));
  const route = (async (input: string | URL, init: RequestInit = {}) => {
    const req = new Request(input, init);
    expect(new URL(req.url).pathname).toBe("/api/events");
    return req.method === "OPTIONS" ? OPTIONS(req) : POST(req);
  }) as typeof fetch;

  it("passes against the route handler; the test events are stored as robot traffic, without identifiers when consent is denied", async () => {
    const r = await check(["--interface", "events", "--base", "https://overvoid.example", "--origin", ORIGIN], { fetch: route, env: {} });
    expect(fails(r)).toEqual([]);
    expect(r.code).toBe(0);
    expect(lines(r)).toHaveLength(1 + 13 + 1 + 2);
    expect(lines(r).join("\n")).toMatch(/X-Overvoid-Receipt duplicate/);
    expect(mem.raw.size).toBe(3);
    for (const stored of mem.raw.values()) expect(stored.ingest.filter).toBe("bot");
    const denied = [...mem.raw.values()].find((e) => e.consent === "denied")!;
    expect(denied).not.toHaveProperty("session_key");
    expect(denied.ingest.stripped).toEqual(["session_key", "visitor"]);
    expect(mem.quarantine.length).toBe(11);
  });

  it("fails when a stored event gets no receipt", async () => {
    const noReceipt = (async (input: string | URL, init: RequestInit = {}) => {
      const res = await route(input, init);
      if (res.status !== 204 || init.method === "OPTIONS") return res;
      const headers = new Headers(res.headers);
      headers.delete("x-overvoid-receipt");
      return new Response(null, { status: 204, headers });
    }) as typeof fetch;
    const r = await check(["--interface", "events", "--base", "https://overvoid.example/api/events", "--origin", ORIGIN], { fetch: noReceipt, env: {} });
    expect(r.code).toBe(1);
    expect(fails(r).length).toBe(4);
    expect(fails(r).join("\n")).toMatch(/X-Overvoid-Receipt is missing/);
  });

  it("reports an origin the deployment does not list", async () => {
    const r = await check(["--interface", "events", "--base", "https://overvoid.example", "--origin", "https://example.org"], { fetch: route, env: {} });
    expect(r.code).toBe(1);
    expect(fails(r).join("\n")).toMatch(/is https:\/\/example.org in OV_EVENT_ORIGINS\?/);
  });
});

describe("usage", () => {
  it("help exits 0; usage errors exit 2 without a request", async () => {
    expect((await check(["--help"])).code).toBe(0);
    expect((await check([])).code).toBe(2);
    expect((await check(["--interface", "orders", "--base", `https://${CATALOG}`])).code).toBe(2);
    const noToken = await check(["--interface", "catalog", "--base", `https://${CATALOG}`], { env: {} });
    expect([noToken.code, noToken.err.join("")]).toEqual([2, expect.stringMatching(/OV_CONTRACT_TOKEN/)]);
    expect((await check(["--interface", "catalog", "--base", "http://legiit.com/api"])).code).toBe(2);
    expect((await check(["--interface", "catalog", "--base", `https://${CATALOG}?token=x`])).code).toBe(2);
    expect((await check(["--interface", "events", "--base", "https://overvoid.example"])).code).toBe(2);
    expect((await check(["--print", "orders"])).code).toBe(2);
    expect(router.ledger).toEqual([]);
  });

  it("prints the embedded documents", async () => {
    const r = await check(["--print", "catalog"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out.join("\n"))).toMatchObject({ openapi: "3.1.1", paths: { "/programme": { "x-status": "proposed" } } });
    expect(JSON.parse((await check(["--print", "tag-event"])).out.join("\n")).$id).toBe("urn:overvoid:contract:tag-event:v1");
  });

  it("identifies itself as a bot", () => {
    expect(USER_AGENT).toMatch(/\bbot\b/);
  });
});
