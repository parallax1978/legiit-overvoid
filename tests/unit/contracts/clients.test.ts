/**
 * Overvoid's own connectors (src/providers/{catalog,blog,placements}/adapter.ts) accept the responses the OpenAPI
 * documents give as examples. A scripted fake fetch answers each request with a generated fixture
 * (docs/contracts/fixtures/<interface>/) and checks the request the connector sent against the document: the
 * operation is the fixture's own (or, for a shared error response, any documented operation), the URL is under the
 * document's server URL, the bearer token is sent, query and header parameters are documented and valid, required
 * header parameters are present, and the JSON body validates against the request schema. No network.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createValidator, deref, findOperation, parametersOf, validateRequestBody, type OpenApiDoc } from "../../../scripts/contracts/openapi";
import { catalogAdapter } from "@/providers/catalog";
import { blogAdapter, externalRefFor as blogRef } from "@/providers/blog/adapter";
import { placementsAdapter, externalRefFor as placementsRef } from "@/providers/placements/adapter";
import type { DiscoveryItem, ProviderContext, ReadResult } from "@/providers/types";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const DOCS = { catalog: "catalog-feed.openapi.json", blog: "blog-api.openapi.json", placements: "placements-api.openapi.json" } as const;
type Iface = keyof typeof DOCS;
const docOf = (iface: Iface) => JSON.parse(readFileSync(path.join(ROOT, "docs/contracts/openapi", DOCS[iface]), "utf8")) as OpenApiDoc;
const fixture = (iface: Iface, name: string) => JSON.parse(readFileSync(path.join(ROOT, "docs/contracts/fixtures", iface, `${name}.json`), "utf8")) as any;
const TOKEN = "contract-test-token";

/** A step: the fixture to answer with; "exact" also requires the request's path and query to equal the fixture's. */
type Step = string | [string, "exact"];

interface Sent {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: unknown;
}

/**
 * The connectors turn an exception from fetch into a transport failure, which would hide a failed check inside the
 * fake server; every such failure is recorded here and asserted after each test, with every script used up.
 */
const serverProblems: string[] = [];
const scripts: Array<{ iface: Iface; remaining: () => number }> = [];
afterEach(() => {
  const unused = scripts.filter((s) => s.remaining() > 0).map((s) => `${s.iface}: ${s.remaining()} scripted response(s) not requested`);
  const problems = [...serverProblems, ...unused];
  serverProblems.length = 0;
  scripts.length = 0;
  expect(problems).toEqual([]);
});

function scripted(iface: Iface, steps: Step[], now = new Date("2026-12-20T10:00:00Z")) {
  const doc = docOf(iface);
  const v = createValidator(doc);
  const server = String(doc.servers![0]!.url);
  const queue = [...steps];
  const sent: Sent[] = [];
  const fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    try {
      return await serve(input, init);
    } catch (e) {
      serverProblems.push(String((e as Error)?.message ?? e));
      throw e;
    }
  };
  const serve = async (input: string | URL | Request, init: RequestInit): Promise<Response> => {
    const step = queue.shift();
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    if (!step) throw new Error(`unexpected request ${method} ${url}`);
    const [name, exact] = typeof step === "string" ? [step, false] : [step[0], true];
    const fx = fixture(iface, name);
    expect(`${url.origin}${url.pathname}`.startsWith(server), `${url} is under ${server}`).toBe(true);
    const reqPath = url.pathname.slice(new URL(server).pathname.length) || "/";
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    const query = Object.fromEntries(url.searchParams);
    sent.push({ method, path: reqPath, query, headers, body });

    // The request is a documented operation, and the fixture's own operation unless the fixture is a shared response.
    const op = findOperation(doc, method, reqPath);
    expect(op, `${method} ${reqPath} is documented`).not.toBeNull();
    if (!String(fx.source).startsWith("#/components/")) {
      const want = findOperation(doc, fx.request.method, fx.request.path)!;
      expect(`${method} ${op!.template}`, name).toBe(`${want.method} ${want.template}`);
    }
    if (exact) expect({ path: reqPath, query }, name).toEqual({ path: fx.request.path, query: fx.request.query });
    expect(headers.authorization).toBe(`Bearer ${TOKEN}`);
    const params = parametersOf(doc, op!);
    for (const [k, val] of Object.entries(query)) {
      const p = params.find((x) => x.in === "query" && x.name === k);
      expect(p, `query parameter ${k} is documented for ${method} ${op!.template}`).toBeTruthy();
      expect(v.validate(p!.schema, p!.schema?.type === "integer" ? Number(val) : val), `query ${k}=${val}`).toEqual([]);
    }
    for (const p of params.filter((x) => x.in === "header")) {
      const val = headers[String(p.name).toLowerCase()];
      if (val === undefined) {
        expect(p.required, `header ${p.name} is required by ${method} ${op!.template}`).not.toBe(true);
        continue;
      }
      expect(v.validate(p.schema, val), `header ${p.name}: ${val}`).toEqual([]);
    }
    expect(validateRequestBody(v, method, reqPath, body), `${method} ${reqPath} body`).toEqual([]);
    if (body !== undefined) expect(headers["content-type"]).toMatch(/^application\/json/);

    const resBody = fx.response.body === undefined || fx.response.body === null ? null : JSON.stringify(fx.response.body);
    return new Response(resBody, { status: fx.response.status, headers: fx.response.headers });
  };
  const ctx: ProviderContext = { fetch: fetch as ProviderContext["fetch"], baseUrl: () => server, credential: async () => TOKEN, now: () => now };
  scripts.push({ iface, remaining: () => queue.length });
  return { ctx, sent, remaining: () => queue.length, fx: (name: string) => fixture(iface, name), doc };
}

const failureOf = (p: Promise<unknown>) => p.then(() => null, (e) => (e as { failure?: any }).failure ?? e);

// ------------------------------------------------------------------------------------------------

describe("catalog connector reads the documented examples", () => {
  const OP = "legiit.catalog.read";
  const read = (ctx: ProviderContext, cursor: Record<string, unknown>, params: Record<string, unknown> = {}) =>
    catalogAdapter.read!(ctx, { operation: OP, accountId: "acct", externalAccountId: "catalog", cursor, params }) as Promise<ReadResult<DiscoveryItem>>;

  it("a full pass over two pages, an incremental pass with a removal and an unverified seller, then no changes", async () => {
    const s = scripted("catalog", [
      ["getProgramme.200.default", "exact"], ["listServices.200.firstPage", "exact"],
      ["getProgramme.200.default", "exact"], ["listServices.200.lastPage", "exact"],
      ["getProgramme.200.noLinkFormat", "exact"], ["listServices.200.incrementalRemovals", "exact"],
      ["getProgramme.200.noLinkFormat", "exact"], ["listServices.200.noChanges", "exact"],
    ]);
    const first = await read(s.ctx, {});
    expect(first.items.map((i) => [i.kind, i.meta])).toEqual([
      ["programme", { version: "2026-12-01", updatedAt: "2026-12-01T00:00:00Z", linkParam: "ref", termsUrl: "https://legiit.com/affiliate-terms" }],
      ["service", expect.objectContaining({ serviceId: "svc-1042", verifiedSeller: true, refCode: "seo-pro", contact: "owner@example.com", consent: true, linkParam: "ref", audiences: [{ url: "https://www.youtube.com/@seo-pro", platform: "youtube", followers: 12000 }] })],
    ]);
    expect(first.cursor).toMatchObject({ page: s.fx("listServices.200.firstPage").response.body.nextCursor, updatedSince: null, done: false, skipped: 0 });
    const second = await read(s.ctx, first.cursor);
    expect(second.items.map((i) => [i.kind, i.meta!.serviceId, i.meta!.category, i.meta!.contact])).toEqual([["service", "svc-1043", null, null]]);
    expect(second.cursor).toMatchObject({ page: null, updatedSince: "2026-12-19T12:00:01.000Z", done: true });
    const third = await read(s.ctx, second.cursor);
    expect(third.items.map((i) => (i.kind === "programme" ? ["programme", i.meta!.linkParam] : [i.meta!.serviceId, i.meta!.active, i.meta!.verifiedSeller]))).toEqual([["programme", null], ["svc-1042", false, true], ["svc-1043", true, false]]);
    expect(third.cursor).toMatchObject({ updatedSince: "2026-12-20T10:00:00.000Z", done: true, skipped: 0 });
    const fourth = await read(s.ctx, third.cursor);
    expect(fourth.items).toEqual([]);
    expect(fourth.cursor).toMatchObject({ updatedSince: "2026-12-20T11:00:00.000Z", done: true });
    expect(s.remaining()).toBe(0);
    expect(s.sent.every((x) => x.method === "GET")).toBe(true);
  });

  it("an expired cursor (400 invalid_cursor) restarts the pass within the same read", async () => {
    const s = scripted("catalog", ["getProgramme.200.default", "listServices.400.invalidCursor", ["listServices.200.firstPage", "exact"]]);
    const r = await read(s.ctx, { page: "expired", updatedSince: null, programmeVersion: "2026-12-01" });
    expect(s.sent.map((x) => x.query.cursor ?? null)).toEqual([null, "expired", null]);
    expect(r.items.map((i) => i.meta!.serviceId)).toEqual(["svc-1042"]);
    expect(r.usage).toEqual({ reads: 3 });
  });

  it("documented errors become the right failures; the probe accepts the programme example", async () => {
    expect(await failureOf(read(scripted("catalog", ["Unauthorized.401.default"]).ctx, {}))).toMatchObject({ class: "auth_expired" });
    expect(await failureOf(read(scripted("catalog", ["InsufficientScope.403.default"]).ctx, {}))).toMatchObject({ class: "setup_required" });
    expect(await failureOf(read(scripted("catalog", ["getProgramme.200.default", "RateLimited.429.default"]).ctx, {}))).toMatchObject({ class: "rate_limited", retryAfterSeconds: 30 });
    expect(await failureOf(read(scripted("catalog", ["getProgramme.200.default", "ServerError.503.default"]).ctx, {}))).toMatchObject({ class: "transient", status: 503 });
    expect(await failureOf(read(scripted("catalog", ["getProgramme.200.default", "listServices.400.invalidLimit"]).ctx, {}, { limit: 1 }))).toMatchObject({ status: 400 });
    const probe = (step: string) => catalogAdapter.probe!(scripted("catalog", [step]).ctx, { operation: OP, accountId: "acct", externalAccountId: "catalog" });
    expect(await probe("getProgramme.200.default")).toEqual({ ok: true, detail: "catalog feed reachable; programme version 2026-12-01" });
    expect(await probe("getProgramme.200.noLinkFormat")).toMatchObject({ ok: true });
    expect(await probe("Unauthorized.401.default")).toMatchObject({ ok: false, status: "needs_connection" });
  });
});

// ------------------------------------------------------------------------------------------------

describe("blog connector writes and reads against the documented examples", () => {
  const exec = (ctx: ProviderContext, operation: string, payload: Record<string, any>, actionKey = "action-1") => blogAdapter.execute(ctx, { operation, accountId: "acct", externalAccountId: "blog", actionKey, payload });
  const draft = { title: "How to brief an SEO freelancer", text: "## Start with the goal\n\nTell them which pages matter.", format: "markdown", excerpt: "A one-page brief that gets better audits.", categories: ["SEO"] };
  const change = { postId: "1042", liveTarget: { stateHash: "rev-118" }, title: "How to brief an SEO freelancer in 2027" };

  it("create: a draft, then publish at the revision the create returned (also from a replayed create)", async () => {
    for (const created of ["createDraft.201.created", "createDraft.201.replayed"]) {
      const s = scripted("blog", [created, "publishPost.200.published"]);
      const r = await exec(s.ctx, "blog.posts.create", draft);
      expect(r, created).toMatchObject({ outcome: "submitted", externalId: "1042", publicUrl: "https://legiit.com/blog/how-to-brief-an-seo-freelancer" });
      const ref = await blogRef("action-1");
      expect(s.sent[0]).toMatchObject({ method: "POST", path: "/posts", headers: { "idempotency-key": `${ref}:create` }, body: { status: "draft", externalRef: ref } });
      expect(s.sent[1]).toMatchObject({ method: "POST", path: "/posts/1042/publish", headers: { "idempotency-key": `${ref}:publish` }, body: s.fx("publishPost.200.published").request.body });
    }
  });

  it("create: documented refusals become the right failures", async () => {
    const one = async (steps: string[]) => exec(scripted("blog", steps).ctx, "blog.posts.create", draft);
    expect(await one(["createDraft.409.slugTaken"])).toMatchObject({ outcome: "failed", failure: { class: "content_defect" } });
    expect(await one(["createDraft.422.idempotencyKeyReused"])).toMatchObject({ outcome: "failed", failure: { class: "hard_refusal" } });
    expect(await one(["createDraft.422.validationFailed"])).toMatchObject({ outcome: "failed", failure: { status: 422 } });
    expect(await one(["createDraft.400.unknownField"])).toMatchObject({ outcome: "failed", failure: { status: 400 } });
    expect(await one(["Unauthorized.401.default"])).toMatchObject({ outcome: "failed", failure: { status: 401 } });
    expect(await one(["InsufficientScope.403.default"])).toMatchObject({ outcome: "failed", failure: { class: "setup_required" } });
    expect(await one(["RateLimited.429.default"])).toMatchObject({ outcome: "failed", failure: { class: "rate_limited", retryAfterSeconds: 30 } });
    expect(await one(["ServerError.503.default"])).toMatchObject({ outcome: "unknown" });
    const stale = await one(["createDraft.201.created", "publishPost.412.revisionMismatch"]);
    expect(stale).toMatchObject({ outcome: "failed", failure: { class: "policy_denial" } });
    expect((stale as { failure: { message: string } }).failure.message).toMatch(/draft 1042 exists and is not public/);
    expect(await one(["createDraft.201.created", "publishPost.404.notFound"])).toMatchObject({ outcome: "failed" });
  });

  it("update (after review B): read the live post, PUT with If-Match at the approved revision; by id or by URL", async () => {
    const s = scripted("blog", ["getPost.200.published", "updatePost.200.updated"]);
    expect(await exec(s.ctx, "blog.posts.update", change)).toMatchObject({ outcome: "submitted", externalId: "1042", publicUrl: "https://legiit.com/blog/how-to-brief-an-seo-freelancer" });
    expect(s.sent[1]).toMatchObject({ method: "PUT", path: "/posts/1042", headers: { "if-match": s.fx("updatePost.200.updated").request.headers["If-Match"] }, body: s.fx("updatePost.200.updated").request.body });
    const byUrl = scripted("blog", ["findPosts.200.byUrl", "getPost.200.published", "updatePost.200.updated"]);
    const { postId: _id, ...rest } = change;
    expect(await exec(byUrl.ctx, "blog.posts.update", { ...rest, liveTarget: { ...change.liveTarget, url: "https://legiit.com/blog/how-to-brief-an-seo-freelancer" } })).toMatchObject({ outcome: "submitted", externalId: "1042" });
    expect(byUrl.sent[0]!.query).toEqual({ url: "https://legiit.com/blog/how-to-brief-an-seo-freelancer" });
  });

  it("update: a post changed after approval is refused with the live revision, and documented errors map", async () => {
    const stale = await exec(scripted("blog", ["getPost.200.published", "updatePost.412.revisionMismatch"]).ctx, "blog.posts.update", change);
    expect(stale).toMatchObject({ outcome: "failed", failure: { class: "policy_denial", liveStateHash: "rev-120" } });
    const one = async (steps: string[]) => exec(scripted("blog", steps).ctx, "blog.posts.update", change);
    expect(await one(["getPost.200.published", "updatePost.422.validationFailed"])).toMatchObject({ outcome: "failed", failure: { status: 422 } });
    expect(await one(["getPost.200.published", "updatePost.422.idempotencyKeyReused"])).toMatchObject({ outcome: "failed", failure: { class: "hard_refusal" } });
    expect(await one(["getPost.200.published", "updatePost.428.preconditionRequired"])).toMatchObject({ outcome: "failed", failure: { class: "hard_refusal" } });
    expect(await one(["getPost.200.published", "updatePost.404.notFound"])).toMatchObject({ outcome: "failed", failure: { status: 404 } });
    expect(await one(["getPost.404.notFound"])).toMatchObject({ outcome: "failed", failure: { status: 404 } });
  });

  it("reconcile and probe read the lookup examples", async () => {
    const rec = (steps: string[], externalId: string | null) =>
      blogAdapter.reconcile(scripted("blog", steps).ctx, { operation: "blog.posts.create", accountId: "acct", externalAccountId: "blog", actionKey: "action-1", externalId, contentHash: "h", publicUrl: null, payload: draft });
    expect(await rec(["getPost.200.draft"], "1042")).toMatchObject({ state: "delivered_not_public", evidence: { postId: "1042", status: "draft" } });
    expect(await rec(["findPosts.200.none"], null)).toMatchObject({ state: "not_found" });
    expect(await rec(["getPost.404.notFound"], "1042")).toMatchObject({ state: "not_found" });
    const s = scripted("blog", ["findPosts.200.none"]);
    expect(await blogAdapter.probe!(s.ctx, { operation: "blog.posts.create", accountId: "acct", externalAccountId: "blog" })).toMatchObject({ ok: true });
    expect(s.sent[0]).toMatchObject({ method: "GET", path: "/posts" });
    expect(await blogAdapter.probe!(scripted("blog", ["findPosts.400.missingLookup"]).ctx, { operation: "blog.posts.create", accountId: "acct", externalAccountId: "blog" })).toMatchObject({ ok: false });
  });
});

// ------------------------------------------------------------------------------------------------

describe("placements connector writes, reconciles and reads metrics against the documented examples", () => {
  const exec = (ctx: ProviderContext, operation: string, payload: Record<string, any>) => placementsAdapter.execute(ctx, { operation, accountId: "acct", externalAccountId: "legiit", actionKey: "action-1", payload });
  const push = { segmentIds: ["seg_buyers_web"], title: "Hire a technical SEO auditor", text: "Fixed-price audits from vetted sellers.", link: "https://legiit.com/categories/seo?ov_c=wo-123" };
  const placement = { title: "Need links that move rankings?", text: "Compare vetted link-building services.", ctaLabel: "Browse link building", link: "https://legiit.com/categories/seo/link-building?ov_c=wo-456", intents: ["buyers_of_services"], endsAt: "2026-12-27T10:00:00Z" };
  const rec = (operation: string, steps: string[], externalId: string | null) =>
    placementsAdapter.reconcile(scripted("placements", steps).ctx, { operation, accountId: "acct", externalAccountId: "legiit", actionKey: "action-1", externalId, contentHash: "h", publicUrl: null, payload: {} });

  it("push: send (created or repeated) and the documented refusals", async () => {
    for (const step of ["sendPushCampaign.201.queued", "sendPushCampaign.200.repeated"]) {
      const s = scripted("placements", [step]);
      expect(await exec(s.ctx, "push.campaigns.send", push), step).toMatchObject({ outcome: "submitted", externalId: "pc_901" });
      const ref = await placementsRef("action-1");
      expect(s.sent[0]).toMatchObject({ method: "POST", path: "/push/campaigns", headers: { "idempotency-key": `${ref}:push` }, body: { externalRef: ref, segmentId: "seg_buyers_web", url: push.link } });
    }
    const one = async (step: string) => exec(scripted("placements", [step]).ctx, "push.campaigns.send", push);
    expect(await one("sendPushCampaign.404.segmentNotFound")).toMatchObject({ outcome: "failed", failure: { class: "setup_required" } });
    expect(await one("sendPushCampaign.422.invalid")).toMatchObject({ outcome: "failed", failure: { class: "content_defect" } });
    expect(await one("sendPushCampaign.422.destinationNotAllowed")).toMatchObject({ outcome: "failed", failure: { class: "policy_denial" } });
    expect(await one("sendPushCampaign.422.idempotencyKeyReused")).toMatchObject({ outcome: "failed", failure: { class: "hard_refusal" } });
    expect(await one("sendPushCampaign.400.missingField")).toMatchObject({ outcome: "failed", failure: { status: 400 } });
    expect(await one("InsufficientScope.403.default")).toMatchObject({ outcome: "failed", failure: { class: "setup_required" } });
    expect(await one("RateLimited.429.default")).toMatchObject({ outcome: "failed", failure: { class: "rate_limited", retryAfterSeconds: 30 } });
    expect(await one("ServerError.503.default")).toMatchObject({ outcome: "unknown" });
  });

  it("push: reconcile by id or by externalRef; metrics keep unreported statistics null", async () => {
    expect(await rec("push.campaigns.send", ["getPushCampaign.200.sent"], "pc_901")).toMatchObject({ state: "verified", externalId: "pc_901" });
    expect(await rec("push.campaigns.send", ["getPushCampaign.200.notReported"], "pc_901")).toMatchObject({ state: "verified" });
    expect(await rec("push.campaigns.send", ["findPushCampaigns.200.found"], null)).toMatchObject({ state: "verified", externalId: "pc_901" });
    expect(await rec("push.campaigns.send", ["findPushCampaigns.200.none"], null)).toMatchObject({ state: "not_found" });
    expect(await rec("push.campaigns.send", ["getPushCampaign.404.notFound"], "pc_404")).toMatchObject({ state: "not_found" });
    const m = await placementsAdapter.metrics!(scripted("placements", ["getPushCampaign.200.notReported"]).ctx, { operation: "push.campaigns.read", accountId: "acct", externalAccountId: "legiit", externalIds: ["pc_901"] });
    expect(m.items.map((i) => [i.metric, i.value, i.observedAt])).toEqual([["sent", 18102, "2026-12-20T16:00:00Z"], ["delivered", null, "2026-12-20T16:00:00Z"], ["clicks", null, "2026-12-20T16:00:00Z"], ["failed", 138, "2026-12-20T16:00:00Z"]]);
  });

  it("placements: create, the documented refusals, reconcile live or rejected, metrics", async () => {
    const s = scripted("placements", ["createPlacement.201.scheduled"]);
    expect(await exec(s.ctx, "placements.create", placement)).toMatchObject({ outcome: "submitted", externalId: "pl_55" });
    expect(s.sent[0]!.body).toMatchObject({ audience: { intents: ["buyers_of_services"] }, startsAt: "2026-12-20T10:00:00.000Z", endsAt: "2026-12-27T10:00:00.000Z" });
    expect(await exec(scripted("placements", ["createPlacement.200.repeated"]).ctx, "placements.create", placement)).toMatchObject({ outcome: "submitted", externalId: "pl_55" });
    expect(await exec(scripted("placements", ["createPlacement.422.invalid"]).ctx, "placements.create", placement)).toMatchObject({ outcome: "failed", failure: { class: "content_defect" } });
    expect(await exec(scripted("placements", ["createPlacement.422.destinationNotAllowed"]).ctx, "placements.create", placement)).toMatchObject({ outcome: "failed", failure: { class: "policy_denial" } });
    expect(await exec(scripted("placements", ["createPlacement.422.idempotencyKeyReused"]).ctx, "placements.create", placement)).toMatchObject({ outcome: "failed", failure: { class: "hard_refusal" } });
    expect(await rec("placements.create", ["getPlacement.200.live"], "pl_55")).toMatchObject({ state: "verified", externalId: "pl_55" });
    expect(await rec("placements.create", ["getPlacement.200.rejected"], "pl_55")).toMatchObject({ state: "failed", evidence: { reason: "outside Legiit's placement rules" } });
    expect(await rec("placements.create", ["findPlacements.200.found"], null)).toMatchObject({ state: "verified" });
    expect(await rec("placements.create", ["findPlacements.200.none"], null)).toMatchObject({ state: "not_found" });
    expect(await rec("placements.create", ["getPlacement.404.notFound"], "pl_404")).toMatchObject({ state: "not_found" });
    const m = await placementsAdapter.metrics!(scripted("placements", ["getPlacement.200.rejected"]).ctx, { operation: "placements.read", accountId: "acct", externalAccountId: "legiit", externalIds: ["pl_55"] });
    expect(m.items.map((i) => [i.metric, i.value])).toEqual([["impressions", null], ["clicks", null]]);
  });

  it("probes read the segments list and an empty placements lookup", async () => {
    const probe = (operation: string, step: string) => placementsAdapter.probe!(scripted("placements", [step]).ctx, { operation, accountId: "acct", externalAccountId: "legiit" });
    expect(await probe("push.campaigns.send", "listPushSegments.200.segments")).toMatchObject({ ok: true, detail: expect.stringMatching(/segment\(s\)/) });
    expect(await probe("placements.create", "findPlacements.200.none")).toEqual({ ok: true, detail: "placements interface reachable" });
    expect(await probe("placements.create", "Unauthorized.401.default")).toMatchObject({ ok: false, status: "needs_connection" });
  });
});

describe("the fake server itself refuses what the documents do not define", () => {
  it("a request to an undocumented route fails the check", async () => {
    const s = scripted("catalog", ["getProgramme.200.default"]);
    await expect(s.ctx.fetch(`${String(s.doc.servers![0]!.url)}/orders`, { headers: { authorization: `Bearer ${TOKEN}` } })).rejects.toThrow(/is documented/);
    expect(serverProblems).toHaveLength(1);
    serverProblems.length = 0;
    // A shared component's example is still a documented example.
    expect(deref(s.doc, { $ref: "#/components/responses/Unauthorized" })).toHaveProperty("content");
  });
});
