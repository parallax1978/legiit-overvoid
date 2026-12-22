/**
 * Contract tests: the blog connector against the Legiit emulator, which serves both the public site
 * (legiit.emulator.local) and Overvoid's blog API contract (blog.emulator.local, docs/contracts/blog-api.md).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createLegiitEmulator, type LegiitBlogPost, type LegiitEmulator } from "../../../packages/emulators/src/legiit";
import { blogAdapter, BLOG_OPERATIONS, blogExternalRefFor, HOSTS } from "@/providers/blog";
import type { DiscoveryItem, ProviderContext, ReadResult } from "@/providers/types";

const SITE = "legiit.emulator.local";
const API = "blog.emulator.local";
const L = "https://legiit.com";

let now: Date;
let router: Router;
let site: LegiitEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;
let legacy: LegiitBlogPost;
let bare: LegiitBlogPost;

beforeEach(() => {
  now = new Date("2026-12-19T12:00:00Z");
  router = createRouter();
  site = createLegiitEmulator({ now: () => now });
  router.register(SITE, site.handle);
  router.register(API, site.handle);
  site.blogTokens.set("blog-token", ["blog.posts:read", "blog.posts:write"]);
  site.blogTokens.set("read-only-token", ["blog.posts:read"]);
  legacy = site.seedPost({ slug: "best-seo-tools-2024", title: "Best SEO tools 2024", body: "<p>Compare tools and <a href=\"https://legiit.com/categories/seo\">hire an expert</a>.</p>", publishedAt: "2024-03-01T09:00:00Z", categories: ["SEO"] });
  bare = site.seedPost({ slug: "what-is-local-seo", title: "What is local SEO", body: "<p>Local SEO helps nearby buyers find you.</p><p>See <a href=\"https://example.org/guide\">this guide</a>.</p>", publishedAt: "2025-06-10T09:00:00Z" });
  creds = { "acct-blog": "blog-token" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const POST = { title: "How to brief an SEO freelancer", text: "## Start with the goal\n\nTell them which pages matter and **why**. Then [browse audits](https://legiit.com/categories/seo/seo-audits) to compare offers.", format: "markdown" };
const exec = (operation: string, payload: Record<string, unknown>, actionKey = "act-1", accountId = "acct-blog") => blogAdapter.execute(ctx, { operation, accountId, externalAccountId: "blog", actionKey, payload });
const reconcile = (operation: string, externalId: string | null, payload: Record<string, unknown>, actionKey = "act-1") => blogAdapter.reconcile(ctx, { operation, accountId: "acct-blog", externalAccountId: "blog", actionKey, externalId, contentHash: "h", publicUrl: null, payload });
const read = (params: Record<string, unknown> = {}, cursor: Record<string, unknown> = {}, accountId: string | null = null) => blogAdapter.read!(ctx, { operation: "blog.feed.read", accountId, externalAccountId: null, cursor, params }) as Promise<ReadResult<DiscoveryItem>>;
const creates = () => router.effects(API, "POST").filter((e) => e.path === "/posts");

describe("blog connector: declarations", () => {
  it("tags every operation; writes are unverified with the assisted alternative until Legiit implements the contract", () => {
    expect(BLOG_OPERATIONS.map((o) => o.id).sort()).toEqual(["blog.feed.read", "blog.posts.create", "blog.posts.read", "blog.posts.update"]);
    const byId = Object.fromEntries(BLOG_OPERATIONS.map((o) => [o.id, o]));
    expect(byId["blog.posts.create"]).toMatchObject({ spendEffect: "none", actionKinds: ["original"], verification: "public_fetch", isRead: false, channel: "legiit_blog" });
    expect(byId["blog.posts.update"]).toMatchObject({ spendEffect: "none", actionKinds: ["modify_published"], verification: "public_fetch", isRead: false });
    expect(byId["blog.feed.read"]).toMatchObject({ spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery" });
    for (const id of ["blog.posts.create", "blog.posts.update"]) {
      expect(byId[id]!.restriction.automated).toBe("unverified");
      expect(byId[id]!.restriction.alternative).toBe("CMS-ready export, recorded as assisted");
      expect(byId[id]!.restriction.summary).toMatch(/awaiting Legiit implementation/);
    }
    for (const op of BLOG_OPERATIONS) for (const s of op.restriction.sources) expect(s.readAt).toBe("2026-12-19");
    expect(Object.keys(HOSTS).sort()).toEqual(["blog", "legiit"]);
  });
});

describe("blog.posts.create", () => {
  it("creates a draft, publishes it at the returned revision, and verifies the public page", async () => {
    const r = await exec("blog.posts.create", POST);
    expect(r).toMatchObject({ outcome: "submitted", publicUrl: `${L}/blog/how-to-brief-an-seo-freelancer` });
    const writes = router.ledger.filter((e) => e.host === API);
    expect(writes.map((e) => `${e.method} ${e.path}`)).toEqual(["POST /posts", `POST /posts/${(r as any).externalId}/publish`]);
    const ref = await blogExternalRefFor("act-1");
    expect(writes[0]!.body).toEqual({ status: "draft", title: POST.title, body: POST.text, format: "markdown", externalRef: ref });
    expect(writes[1]!.body).toEqual({ expectedRevision: expect.stringMatching(/^rev-/) });
    expect(creates()).toHaveLength(1);
    const v = await reconcile("blog.posts.create", (r as any).externalId, POST);
    expect(v.state).toBe("verified");
    expect((v as any).evidence).toMatchObject({ canonicalOk: true, bodyMatched: true, finalUrl: `${L}/blog/how-to-brief-an-seo-freelancer` });
    // The public check is a signed-out GET on the public site.
    expect(router.ledger.filter((e) => e.host === SITE).every((e) => e.method === "GET")).toBe(true);
  });

  it("publish response lost: unknown, then reconcile finds exactly one published post by externalRef", async () => {
    router.inject({ host: API, method: "POST", path: /\/publish$/, kind: "timeout_after_success" });
    const r = await exec("blog.posts.create", POST);
    expect(r.outcome).toBe("unknown");
    const v = await reconcile("blog.posts.create", null, POST);
    expect(v.state).toBe("verified");
    expect(creates()).toHaveLength(1);
    expect([...site.posts.values()].filter((p) => p.title === POST.title)).toHaveLength(1);
    // Even a retry under the same action key is replayed by the idempotency key, not executed again.
    await exec("blog.posts.create", POST);
    expect([...site.posts.values()].filter((p) => p.title === POST.title)).toHaveLength(1);
  });

  it("create response lost: reconcile finds the draft and reports it as not public", async () => {
    router.inject({ host: API, method: "POST", path: "/posts", kind: "timeout_after_success" });
    expect((await exec("blog.posts.create", POST)).outcome).toBe("unknown");
    const v = await reconcile("blog.posts.create", null, POST);
    expect(v.state).toBe("delivered_not_public");
    expect((v as any).evidence.status).toBe("draft");
    expect(creates()).toHaveLength(1);
  });

  it("a 5xx on the create is unknown, never a failure to retry blind", async () => {
    router.inject({ host: API, method: "POST", path: "/posts", kind: "status", status: 503 });
    expect((await exec("blog.posts.create", POST)).outcome).toBe("unknown");
  });

  it("accepted but not public: delivered_not_public", async () => {
    const r = await exec("blog.posts.create", POST);
    site.hiddenPosts.add((r as any).externalId);
    const v = await reconcile("blog.posts.create", (r as any).externalId, POST);
    expect(v.state).toBe("delivered_not_public");
    expect((v as any).evidence.finalUrl).toBe(`${L}/404`);
  });

  it("missing credential: missing_credential with no call", async () => {
    const r = await exec("blog.posts.create", POST, "act-1", "acct-none");
    expect(r).toMatchObject({ outcome: "failed", failure: { class: "missing_credential" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("429 with Retry-After: rate_limited with the provider's reset", async () => {
    router.inject({ host: API, method: "POST", path: "/posts", kind: "status", status: 429, headers: { "retry-after": "30" }, body: { error: { code: "rate_limited", message: "slow down" } } });
    const r = await exec("blog.posts.create", POST);
    expect(r).toMatchObject({ outcome: "failed", failure: { class: "rate_limited", retryAfterSeconds: 30 } });
  });

  it("401: auth_expired; a token without the write scope: setup_required", async () => {
    creds["acct-blog"] = "revoked-token";
    expect(await exec("blog.posts.create", POST)).toMatchObject({ outcome: "failed", failure: { class: "auth_expired" } });
    creds["acct-blog"] = "read-only-token";
    expect(await exec("blog.posts.create", POST)).toMatchObject({ outcome: "failed", failure: { class: "setup_required" } });
    expect(site.posts.size).toBe(2);
  });

  it("refuses a post without a title or body, with no call", async () => {
    expect(await exec("blog.posts.create", { title: "", text: "x" })).toMatchObject({ outcome: "failed", failure: { class: "content_defect" } });
    expect(router.ledger).toHaveLength(0);
  });
});

describe("blog.posts.update (modify_published)", () => {
  const change = (stateHash: string | null) => ({ title: "Best SEO tools", text: "<p>Compare current tools and <a href=\"https://legiit.com/categories/seo\">hire an expert</a> on Legiit.</p>", liveTarget: { assetId: `${L}/blog/best-seo-tools-2024`, url: `${L}/blog/best-seo-tools-2024`, stateHash } });

  it("sends the approved revision as If-Match, changes the post once, and verifies the public page", async () => {
    const r = await exec("blog.posts.update", change(legacy.revision), "act-up");
    expect(r).toMatchObject({ outcome: "submitted", externalId: legacy.id, publicUrl: `${L}/blog/best-seo-tools-2024` });
    const put = router.ledger.find((e) => e.method === "PUT")!;
    expect(put.path).toBe(`/posts/${legacy.id}`);
    expect(put.body).toEqual({ title: "Best SEO tools", body: change(null).text, format: "html" });
    expect(router.effects(API, "PUT")).toHaveLength(1);
    expect(site.posts.get(legacy.id)!.title).toBe("Best SEO tools");
    const v = await reconcile("blog.posts.update", legacy.id, change(legacy.revisions[0]!.revision), "act-up");
    expect(v.state).toBe("verified");
  });

  it("refuses without writing when the live post changed since approval", async () => {
    const r = await exec("blog.posts.update", change("rev-stale"), "act-up");
    expect(r).toMatchObject({ outcome: "failed", failure: { class: "policy_denial" } });
    expect(router.ledger.some((e) => e.method === "PUT")).toBe(false);
    expect(router.effects(API)).toHaveLength(0);
  });

  it("a change that lands between the read and the write is refused by If-Match (412 -> policy_denial)", async () => {
    router.inject({ host: API, method: "PUT", kind: "status", status: 412, body: { error: { code: "revision_mismatch", message: "changed", currentRevision: "rev-99" } } });
    const r = await exec("blog.posts.update", change(legacy.revision), "act-up");
    expect(r).toMatchObject({ outcome: "failed", failure: { class: "policy_denial" } });
    expect(site.posts.get(legacy.id)!.title).toBe("Best SEO tools 2024");
  });

  it("refuses without any call when no approved revision is given", async () => {
    const r = await exec("blog.posts.update", change(null), "act-up");
    expect(r).toMatchObject({ outcome: "failed", failure: { class: "policy_denial" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("response lost: unknown, then reconcile finds the single change without resending", async () => {
    const approved = legacy.revision;
    router.inject({ host: API, method: "PUT", kind: "timeout_after_success" });
    expect((await exec("blog.posts.update", change(approved), "act-up")).outcome).toBe("unknown");
    const v = await reconcile("blog.posts.update", null, change(approved), "act-up");
    expect(v.state).toBe("verified");
    expect(router.effects(API, "PUT")).toHaveLength(1);
  });

  it("reconcile reports not_found when the post is still at the approved revision", async () => {
    const v = await reconcile("blog.posts.update", legacy.id, change(legacy.revision), "act-up");
    expect(v.state).toBe("not_found");
  });
});

describe("blog.posts.read", () => {
  const posts = (urls: string[], cursor: Record<string, unknown> = {}, accountId: string | null = "acct-blog") => blogAdapter.read!(ctx, { operation: "blog.posts.read", accountId, externalAccountId: null, cursor, params: { urls } });

  const page = () => `${L}/blog/${legacy.slug}`;

  it("returns the current revision, title and body of the pages asked for, and remembers those the API does not know", async () => {
    const missing = `${L}/blog/not-a-post`;
    const r = await posts([page(), missing, "https://example.org/blog/other"]);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ url: page(), text: "Best SEO tools 2024", meta: { stateHash: legacy.revision, body: legacy.body, internalLinks: 1 } });
    expect((r.items[0] as DiscoveryItem).externalId).toBe(`${page()}#${legacy.revision}`);
    expect(Object.keys(r.cursor.checked as object)).toEqual([missing]);
    // Asked again with nothing changed: the same revision, noted as checked.
    const again = await posts([page()], r.cursor);
    expect(Object.keys(again.cursor.checked as object).sort()).toEqual([page(), missing].sort());
    expect(router.effects(API, "POST")).toEqual([]);
  });

  it("fails with the reason when the token is missing or refused, and never reports an empty success", async () => {
    await expect(posts([page()], {}, "acct-none")).rejects.toThrow(/missing_credential/);
    creds["acct-blog"] = "wrong-token";
    await expect(posts([page()])).rejects.toThrow(/blog\.posts\.read failed/);
    creds["acct-blog"] = "read-only-token";
    expect((await posts([page()])).items).toHaveLength(1);
  });
});

describe("blog.feed.read", () => {
  it("reads Legiit's feed shape into posts with body, internal link counts and a cursor of seen versions", async () => {
    const all = await read({ maxItems: 10 });
    const r = { ...all, items: all.items.filter((i) => i.kind === "post") };
    expect(r.items.map((i) => i.url)).toEqual([`${L}/blog/what-is-local-seo`, `${L}/blog/best-seo-tools-2024`]);
    const [b, a] = r.items;
    expect(a).toMatchObject({ kind: "post", text: "Best SEO tools 2024", author: "Legiit" });
    expect(a!.meta).toMatchObject({ internalLinks: 1, categories: ["SEO"], published: "2024-03-01T09:00:00.000Z", publishedZoneStated: false, postId: null, stateHash: null });
    expect(String(a!.meta!.body)).toContain("hire an expert");
    expect(b!.meta!.internalLinks).toBe(0);
    expect(r.cursor.seen).toEqual(expect.any(String));
    expect(router.ledger.map((e) => `${e.host} ${e.method} ${e.path}`)).toEqual([`${SITE} GET /robots.txt`, `${SITE} GET /blogs.xml`]);

    expect((await read({ maxItems: 10 }, r.cursor)).items).toEqual([]);
    site.posts.get(bare.id)!.body = "<p>Local SEO helps nearby buyers find you. <a href=\"https://legiit.com/categories/seo\">Find help</a>.</p>";
    const changed = await read({ maxItems: 10 }, r.cursor);
    // The feed's own defects were reported once with the first read and are not repeated while unchanged.
    expect(changed.items.map((i) => [i.url, i.meta?.internalLinks, i.meta?.change])).toEqual([[`${L}/blog/what-is-local-seo`, 1, "new_or_changed"]]);
  });

  it("returns at most maxItems; the rest come on the next call", async () => {
    const a = await read({ maxItems: 1 });
    expect(a.items.filter((i) => i.kind === "post")).toHaveLength(1);
    expect(a.cursor.pending).toBe(1);
    const b = await read({ maxItems: 1 }, a.cursor);
    expect(b.items.map((i) => i.url)).toEqual([`${L}/blog/best-seo-tools-2024`]);
  });

  it("reports the feed's own defects once per change, as a feed_issue item", async () => {
    const a = await read({ maxItems: 10 });
    const defects = a.items.filter((i) => i.kind === "feed_issue");
    expect(defects).toHaveLength(1);
    expect(defects[0]!.url).toBe(`${L}/blogs.xml`);
    expect((defects[0]!.meta!.issues as string[]).join(" ")).toMatch(/not <rss>|time zone/);
    expect((await read({ maxItems: 10 }, a.cursor)).items.filter((i) => i.kind === "feed_issue")).toEqual([]);
  });

  it("with a blog API token, carries each post's id and revision for a later update", async () => {
    const r = await read({}, {}, "acct-blog");
    const a = r.items.find((i) => i.url.endsWith("best-seo-tools-2024"))!;
    expect(a.meta).toMatchObject({ postId: legacy.id, stateHash: legacy.revision });
  });

  it("maps a feed failure to a read failure", async () => {
    router.inject({ host: SITE, path: "/blogs.xml", kind: "status", status: 429, headers: { "retry-after": "60" } });
    const err = await read().catch((e) => e);
    expect(err.failure).toMatchObject({ class: "rate_limited", retryAfterSeconds: 60 });
  });

  it("probe makes only GET calls", async () => {
    expect((await blogAdapter.probe!(ctx, { operation: "blog.feed.read", accountId: "", externalAccountId: "" })).ok).toBe(true);
    expect((await blogAdapter.probe!(ctx, { operation: "blog.posts.create", accountId: "acct-blog", externalAccountId: "blog" })).ok).toBe(true);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
    expect(router.effects(API)).toHaveLength(0);
  });
});
