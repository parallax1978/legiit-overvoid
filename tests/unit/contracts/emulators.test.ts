/**
 * Overvoid's emulators of the three proposed interfaces (packages/emulators/src/legiit.ts for the catalog feed and the
 * blog API, packages/emulators/src/placements.ts) answer in the shapes the OpenAPI documents define: every response
 * they give, success and error, validates against the document (status documented, required headers, body schema).
 * Driven through the emulator router the same way the provider contract tests drive them.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createLegiitEmulator, type LegiitEmulator } from "../../../packages/emulators/src/legiit";
import { createPlacementsEmulator, type PlacementsEmulator } from "../../../packages/emulators/src/placements";
import { createValidator, deref, validateResponse, type OpenApiDoc, type Validator } from "../../../scripts/contracts/openapi";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const load = (f: string) => JSON.parse(readFileSync(path.join(ROOT, "docs/contracts/openapi", f), "utf8")) as OpenApiDoc;

interface Seen {
  status: number;
  body: any;
  headers: Headers;
}

/** Send a request through the router and assert the answer conforms; returns it for further assertions. */
async function conform(v: Validator, router: Router, host: string, method: string, target: string, init: { token?: string | null; headers?: Record<string, string>; body?: unknown } = {}, component?: string): Promise<Seen> {
  const headers: Record<string, string> = { ...init.headers };
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  const res = await router.fetch(`https://${host}${target}`, { method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  const text = await res.text();
  const body = text ? JSON.parse(text) : undefined;
  const problems = component
    ? v.validate((deref(v.doc, { $ref: `#/components/responses/${component}` }) as any).content["application/json"].schema, body)
    : validateResponse(v, { method, path: target, status: res.status, headers: res.headers, body });
  expect(problems, `${method} ${target} -> ${res.status} ${text.slice(0, 200)}`).toEqual([]);
  return { status: res.status, body, headers: res.headers };
}

describe("catalog feed emulator conforms to catalog-feed.openapi.json", () => {
  const v = createValidator(load("catalog-feed.openapi.json"));
  const API = "catalog.emulator.local";
  let now: Date;
  let router: Router;
  let site: LegiitEmulator;
  const tok = "catalog-token";

  beforeEach(() => {
    now = new Date("2026-12-19T12:00:00Z");
    router = createRouter();
    site = createLegiitEmulator({ now: () => now });
    router.register(API, site.handle);
    site.catalogTokens.set(tok, ["catalog:read"]);
    site.catalogTokens.set("no-scope", ["blog.posts:read"]);
    site.seedService({ id: "svc-1", title: "Technical SEO audit", category: "SEO", seller: { id: "usr-1", username: "seo-pro", refCode: "seo-pro", contact: { email: "owner@example.com", consent: "seller_updates" }, audiences: [{ url: "https://www.youtube.com/@seo-pro", platform: "youtube", followers: 12000 }, { url: "https://example.org/blog", platform: "blog", followers: null }] } });
    site.seedService({ id: "svc-2", title: "Local SEO citations", category: "SEO", seller: { id: "usr-1", username: "seo-pro" } });
    site.seedService({ id: "svc-3", title: "Blog article writing", category: null, seller: { id: "usr-2", username: "writer" } });
  });

  it("programme, every page of a pass, incremental reads with removals, and a programme without a link format", async () => {
    expect((await conform(v, router, API, "GET", "/programme", { token: tok })).status).toBe(200);
    let target = "/services";
    let serverTime = "";
    for (let i = 0; i < 5; i++) {
      const r = await conform(v, router, API, "GET", target, { token: tok });
      expect(r.status).toBe(200);
      serverTime = r.body.serverTime;
      if (!r.body.nextCursor) break;
      target = `/services?cursor=${encodeURIComponent(r.body.nextCursor)}`;
    }
    site.deactivateService("svc-2");
    site.unverifySeller("usr-2");
    const inc = await conform(v, router, API, "GET", `/services?updatedSince=${encodeURIComponent(serverTime)}`, { token: tok });
    expect(inc.body.services.map((s: any) => [s.id, s.active, s.seller.verifiedSeller])).toEqual([["svc-2", false, true], ["svc-3", true, false]]);
    expect((await conform(v, router, API, "GET", "/services?limit=1", { token: tok })).body.services).toHaveLength(1);
    site.setProgramme({ version: "2027-01-01", link: null });
    expect((await conform(v, router, API, "GET", "/programme", { token: tok })).body.programme.link).toBeNull();
  });

  it("every error the prose defines: 400 invalid_request and invalid_cursor, 401 with the challenge, 403, 404 route, 405 write", async () => {
    expect((await conform(v, router, API, "GET", "/services?limit=0", { token: tok })).body.error.code).toBe("invalid_request");
    expect((await conform(v, router, API, "GET", "/services?updatedSince=yesterday", { token: tok })).body.error.code).toBe("invalid_request");
    expect((await conform(v, router, API, "GET", "/services?cursor=expired", { token: tok })).body.error.code).toBe("invalid_cursor");
    const unauth = await conform(v, router, API, "GET", "/programme");
    expect([unauth.status, unauth.headers.get("www-authenticate")]).toEqual([401, 'Bearer realm="legiit-catalog"']);
    expect((await conform(v, router, API, "GET", "/services", { token: "no-scope" })).status).toBe(403);
    expect((await conform(v, router, API, "GET", "/orders", { token: tok }, "NotFound")).body.error.code).toBe("not_found");
    expect((await conform(v, router, API, "POST", "/services", { token: tok, body: {} }, "MethodNotAllowed")).body.error.code).toBe("method_not_allowed");
  });
});

describe("blog API emulator conforms to blog-api.openapi.json", () => {
  const v = createValidator(load("blog-api.openapi.json"));
  const API = "blog.emulator.local";
  let now: Date;
  let router: Router;
  let site: LegiitEmulator;
  const tok = "blog-token";
  const key = (k: string) => ({ "idempotency-key": k });

  beforeEach(() => {
    now = new Date("2026-12-19T12:00:00Z");
    router = createRouter();
    site = createLegiitEmulator({ now: () => now });
    router.register(API, site.handle);
    site.blogTokens.set(tok, ["blog.posts:read", "blog.posts:write"]);
    site.blogTokens.set("read-only", ["blog.posts:read"]);
    site.seedPost({ slug: "best-seo-tools-2024", title: "Best SEO tools 2024", body: "<p>Compare tools.</p>", publishedAt: "2024-03-01T09:00:00Z", categories: ["SEO"] });
  });

  it("the whole write flow: create (and its replay), publish, find, change, revisions, roll back", async () => {
    const draft = { status: "draft", title: "How to brief an SEO freelancer", body: "## Start with the goal\n\nTell them which pages matter.", format: "markdown", excerpt: "A one-page brief.", categories: ["SEO"], externalRef: "ov-3f2a9c41d7e85b06a1c3f9e2d4b7a8c5e1f0d3b2" };
    const created = await conform(v, router, API, "POST", "/posts", { token: tok, headers: key("k-create"), body: draft });
    expect(created.status).toBe(201);
    expect(created.headers.get("etag")).toBe(`"${created.body.post.revision}"`);
    const replay = await conform(v, router, API, "POST", "/posts", { token: tok, headers: key("k-create"), body: draft });
    expect([replay.status, replay.headers.get("idempotency-replayed")]).toEqual([201, "true"]);
    const id = created.body.post.id as string;
    const rev = created.body.post.revision as string;
    const pub = await conform(v, router, API, "POST", `/posts/${id}/publish`, { token: tok, headers: key("k-publish"), body: { expectedRevision: rev } });
    expect(pub.body.post).toMatchObject({ status: "published", url: "https://legiit.com/blog/how-to-brief-an-seo-freelancer" });
    expect((await conform(v, router, API, "GET", `/posts?externalRef=${draft.externalRef}`, { token: tok })).body.posts).toHaveLength(1);
    expect((await conform(v, router, API, "GET", `/posts?url=${encodeURIComponent("https://legiit.com/blog/how-to-brief-an-seo-freelancer/?utm_source=x")}`, { token: tok })).body.posts).toHaveLength(1);
    expect((await conform(v, router, API, "GET", "/posts?externalRef=ov-none", { token: tok })).body.posts).toEqual([]);
    const got = await conform(v, router, API, "GET", `/posts/${id}`, { token: tok });
    expect(got.headers.get("etag")).toBe(`"${rev}"`);
    now = new Date("2026-12-20T09:00:00Z");
    const put = await conform(v, router, API, "PUT", `/posts/${id}`, { token: tok, headers: { ...key("k-put"), "if-match": `"${rev}"` }, body: { title: "How to brief an SEO freelancer in 2027" } });
    expect(put.body.post.revision).not.toBe(rev);
    const revs = await conform(v, router, API, "GET", `/posts/${id}/revisions`, { token: tok });
    expect(revs.body.revisions.map((r: any) => r.revision)).toEqual([put.body.post.revision, rev]);
    const rb = await conform(v, router, API, "POST", `/posts/${id}/rollback`, { token: tok, headers: { ...key("k-rb"), "if-match": `"${put.body.post.revision}"` }, body: { toRevision: rev } });
    expect(rb.body.post.title).toBe(draft.title);
  });

  it("every error the prose defines", async () => {
    const draft = { status: "draft", title: "A post", body: "Body", format: "html" };
    const code = async (method: string, target: string, init: Parameters<typeof conform>[5], status: number) => {
      const r = await conform(v, router, API, method, target, init);
      expect(r.status, `${method} ${target}`).toBe(status);
      return r.body.error.code as string;
    };
    expect(await code("POST", "/posts", { token: tok, headers: key("k1"), body: { ...draft, author: "x" } }, 400)).toBe("invalid_request");
    expect(await code("POST", "/posts", { token: tok, body: draft }, 400)).toBe("invalid_request");
    expect(await code("POST", "/posts", { token: tok, headers: key("k2"), body: { ...draft, status: "published" } }, 422)).toBe("validation_failed");
    expect(await code("POST", "/posts", { token: tok, headers: key("k3"), body: { ...draft, slug: "best-seo-tools-2024" } }, 409)).toBe("slug_taken");
    const c = await conform(v, router, API, "POST", "/posts", { token: tok, headers: key("k4"), body: draft });
    const id = c.body.post.id;
    expect(await code("POST", "/posts", { token: tok, headers: key("k4"), body: { ...draft, title: "Another" } }, 422)).toBe("idempotency_key_reused");
    expect(await code("POST", `/posts/${id}/publish`, { token: tok, headers: key("k5"), body: { expectedRevision: "rev-0" } }, 412)).toBe("revision_mismatch");
    expect(await code("PUT", `/posts/${id}`, { token: tok, headers: key("k6"), body: { title: "x" } }, 428)).toBe("precondition_required");
    expect(await code("PUT", `/posts/${id}`, { token: tok, headers: { ...key("k7"), "if-match": '"rev-0"' }, body: { title: "x" } }, 412)).toBe("revision_mismatch");
    expect(await code("PUT", `/posts/${id}`, { token: tok, headers: { ...key("k8"), "if-match": `"${c.body.post.revision}"` }, body: { title: "" } }, 422)).toBe("validation_failed");
    expect(await code("POST", `/posts/${id}/rollback`, { token: tok, headers: key("k9"), body: { toRevision: "rev-0" } }, 428)).toBe("precondition_required");
    expect(await code("POST", `/posts/${id}/rollback`, { token: tok, headers: { ...key("k10"), "if-match": `"${c.body.post.revision}"` }, body: { toRevision: "rev-0" } }, 404)).toBe("not_found");
    expect(await code("GET", "/posts/9999", { token: tok }, 404)).toBe("not_found");
    expect(await code("GET", "/posts/9999/revisions", { token: tok }, 404)).toBe("not_found");
    expect(await code("GET", "/posts", { token: tok }, 400)).toBe("invalid_request");
    expect(await code("POST", "/posts", { token: "read-only", headers: key("k11"), body: draft }, 403)).toBe("insufficient_scope");
    const unauth = await conform(v, router, API, "GET", `/posts/${id}`);
    expect([unauth.status, unauth.headers.get("www-authenticate")]).toEqual([401, 'Bearer realm="legiit-blog"']);
  });
});

describe("placements emulator conforms to placements-api.openapi.json", () => {
  const v = createValidator(load("placements-api.openapi.json"));
  const API = "placements.emulator.local";
  let now: Date;
  let router: Router;
  let emu: PlacementsEmulator;
  const tok = "push-token";
  const key = (k: string) => ({ "idempotency-key": k });
  const campaign = { externalRef: "ov-3f2a9c41d7e85b06a1c3f9e2d4b7a8c5e1f0d3b2", segmentId: "seg_buyers_web", title: "Hire a technical SEO auditor", body: "Fixed-price audits from vetted sellers.", url: "https://legiit.com/categories/seo?ov_c=wo-123" };
  const placement = { externalRef: "ov-77c1e4b9a20d6f835c1e7a94b3d2f6081c5a9e47", audience: { intents: ["buyers_of_services"] }, title: "Need links that move rankings?", body: "Compare vetted link-building services.", ctaLabel: "Browse link building", url: "https://legiit.com/categories/seo/link-building?ov_c=wo-456", startsAt: "2026-12-20T10:00:00Z", endsAt: "2026-12-27T10:00:00Z" };

  beforeEach(() => {
    now = new Date("2026-12-20T10:00:00Z");
    router = createRouter();
    emu = createPlacementsEmulator({ now: () => now });
    router.register(API, emu.handle);
    emu.tokens.set(tok, ["push:send", "push:read", "placements:write", "placements:read"]);
    emu.tokens.set("read-only", ["push:read", "placements:read"]);
    emu.segments.set("seg_buyers_web", { id: "seg_buyers_web", name: "Buyers who allowed web notifications", platform: "web", subscribers: 18240, intents: ["buyers_of_services"], sellerOnly: false, record: "first_party_customer_record", limits: { titleMaxChars: 50, bodyMaxChars: 120 } });
    emu.segments.set("seg_sellers_app", { id: "seg_sellers_app", name: "Verified sellers", platform: "app", subscribers: 2310, intents: ["existing_sellers"], sellerOnly: true, record: "first_party_seller_record", limits: { titleMaxChars: 40, bodyMaxChars: 100 } });
  });

  it("push: segments, send (and its idempotent repeat), lookups before and after sending", async () => {
    expect((await conform(v, router, API, "GET", "/push/segments", { token: tok })).body.segments).toHaveLength(2);
    const sent = await conform(v, router, API, "POST", "/push/campaigns", { token: tok, headers: key("k1"), body: campaign });
    expect(sent.status).toBe(201);
    expect((await conform(v, router, API, "POST", "/push/campaigns", { token: tok, headers: key("k1"), body: campaign })).status).toBe(200);
    const id = sent.body.campaign.id;
    expect((await conform(v, router, API, "GET", `/push/campaigns/${id}`, { token: tok })).body.campaign).toMatchObject({ status: "queued", sentAt: null });
    emu.deliver(id, { delivered: 17410, clicked: 233 });
    expect((await conform(v, router, API, "GET", `/push/campaigns/${id}`, { token: tok })).body.campaign.stats).toMatchObject({ sent: 18240, failed: null });
    expect((await conform(v, router, API, "GET", `/push/campaigns?externalRef=${campaign.externalRef}`, { token: tok })).body.campaigns).toHaveLength(1);
    expect((await conform(v, router, API, "GET", "/push/campaigns?externalRef=ov-none", { token: tok })).body.campaigns).toEqual([]);
  });

  it("placements: create (and its idempotent repeat), scheduled, live on a surface, rejected with a reason, lookups", async () => {
    const made = await conform(v, router, API, "POST", "/placements", { token: tok, headers: key("p1"), body: placement });
    expect(made.status).toBe(201);
    expect((await conform(v, router, API, "POST", "/placements", { token: tok, headers: key("p1"), body: placement })).status).toBe(200);
    const id = made.body.placement.id;
    emu.goLive(id, undefined, { impressions: 5120, clicks: 61 });
    expect((await conform(v, router, API, "GET", `/placements/${id}`, { token: tok })).body.placement.surfaces).toHaveLength(1);
    expect((await conform(v, router, API, "GET", `/placements?externalRef=${placement.externalRef}`, { token: tok })).body.placements).toHaveLength(1);
    const other = await conform(v, router, API, "POST", "/placements", { token: tok, headers: key("p2"), body: { ...placement, externalRef: "ov-other" } });
    emu.reject(other.body.placement.id, "outside Legiit's placement rules");
    expect((await conform(v, router, API, "GET", `/placements/${other.body.placement.id}`, { token: tok })).body.placement).toMatchObject({ status: "rejected", reason: "outside Legiit's placement rules" });
  });

  it("every error the prose defines", async () => {
    const code = async (method: string, target: string, init: Parameters<typeof conform>[5], status: number) => {
      const r = await conform(v, router, API, method, target, init);
      expect(r.status, `${method} ${target}`).toBe(status);
      return r.body.error;
    };
    expect((await code("POST", "/push/campaigns", { token: tok, headers: key("e1"), body: { ...campaign, segmentId: undefined } }, 400)).code).toBe("invalid_request");
    expect((await code("POST", "/push/campaigns", { token: tok, headers: key("e2"), body: { ...campaign, segmentId: "seg_gone" } }, 404)).code).toBe("segment_not_found");
    expect(await code("POST", "/push/campaigns", { token: tok, headers: key("e3"), body: { ...campaign, title: "x".repeat(51) } }, 422)).toMatchObject({ code: "invalid", fields: [{ field: "title" }] });
    expect((await code("POST", "/push/campaigns", { token: tok, headers: key("e4"), body: { ...campaign, url: "https://elsewhere.example/x" } }, 422)).code).toBe("destination_not_allowed");
    await conform(v, router, API, "POST", "/push/campaigns", { token: tok, headers: key("e5"), body: campaign });
    expect((await code("POST", "/push/campaigns", { token: tok, headers: key("e5"), body: { ...campaign, body: "Different." } }, 422)).code).toBe("idempotency_key_reused");
    expect(await code("POST", "/placements", { token: tok, headers: key("e6"), body: { ...placement, endsAt: "2026-12-19T10:00:00Z" } }, 422)).toMatchObject({ code: "invalid", fields: [{ field: "endsAt" }] });
    expect((await code("POST", "/placements", { token: tok, headers: key("e7"), body: { ...placement, endsAt: undefined } }, 400)).code).toBe("invalid_request");
    expect((await code("POST", "/placements", { token: tok, headers: key("e8"), body: { ...placement, url: "https://elsewhere.example/x" } }, 422)).code).toBe("destination_not_allowed");
    expect((await code("GET", "/push/campaigns/pc_404", { token: tok }, 404)).code).toBe("not_found");
    expect((await code("GET", "/placements/pl_404", { token: tok }, 404)).code).toBe("not_found");
    expect((await code("POST", "/push/campaigns", { token: "read-only", headers: key("e9"), body: campaign }, 403)).code).toBe("insufficient_scope");
    const unauth = await conform(v, router, API, "GET", "/push/segments");
    expect([unauth.status, unauth.headers.get("www-authenticate")]).toEqual([401, 'Bearer realm="legiit-placements"']);
  });
});
