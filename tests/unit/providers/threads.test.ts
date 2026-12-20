/**
 * Contract tests: the real Threads adapter against the Threads emulator through the fetch router.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createThreadsEmulator, type ThreadsEmulator } from "../../../packages/emulators/src/threads";
import { threadsAdapter, THREADS_OPERATIONS, THREADS_CONTAINER_POLL, threadsTextLength, threadsLinkCount, HOSTS } from "@/providers/threads";
import type { DiscoveryItem, ProviderContext } from "@/providers/types";

const ME = "26000000000000001";
const OTHER = "26000000000000002";
const HOST = "threads.emulator.local";

let now: Date;
let router: Router;
let th: ThreadsEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;
const poll = { ...THREADS_CONTAINER_POLL };

beforeEach(() => {
  now = new Date("2027-01-04T12:00:00Z");
  router = createRouter();
  th = createThreadsEmulator({ now: () => now });
  router.register(HOST, th.handle);
  th.addUser({ id: ME, username: "test_marketplace" });
  th.addUser({ id: OTHER, username: "a_buyer" });
  th.tokens.set("th-token", ME);
  creds = { "acct-th": "th-token" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
  THREADS_CONTAINER_POLL.intervalMs = 0;
});
afterEach(() => Object.assign(THREADS_CONTAINER_POLL, poll));

const exec = (operation: string, payload: Record<string, unknown>) => threadsAdapter.execute(ctx, { operation, accountId: "acct-th", externalAccountId: ME, actionKey: "act-1", payload });
const reconcile = (operation: string, externalId: string | null, payload: Record<string, unknown>) => threadsAdapter.reconcile(ctx, { operation, accountId: "acct-th", externalAccountId: ME, actionKey: "act-1", externalId, contentHash: "h", publicUrl: null, payload });
const read = async (input: Parameters<NonNullable<typeof threadsAdapter.read>>[1]) => {
  const r = await threadsAdapter.read!(ctx, input);
  return { ...r, items: r.items as DiscoveryItem[] };
};

describe("Threads adapter: operation declarations", () => {
  it("tags every operation with spend effect, action kinds, verification and documented limits", () => {
    expect(HOSTS.threads).toBe("https://graph.threads.com/v1.0");
    for (const op of THREADS_OPERATIONS) {
      expect(op.provider).toBe("threads");
      expect(op.channel).toBe("threads");
      expect(op.spendEffect).toBe("none");
      expect(op.restriction.sources.length).toBeGreaterThan(0);
      expect(op.restriction.sources.every((s) => s.readAt === "2026-12-19")).toBe(true);
      expect(op.endpoint.url).toMatch(/^https:\/\/graph\.threads\.com\/v1\.0\//);
      if (op.isRead) expect(op.verification).toBe("none");
      else expect(op.actionKinds.length).toBeGreaterThan(0);
    }
    const byId = Object.fromEntries(THREADS_OPERATIONS.map((o) => [o.id, o]));
    expect(byId["threads.posts.create"]!.actionKinds).toEqual(["original"]);
    expect(byId["threads.posts.create"]!.textLimit?.maxChars).toBe(500);
    expect(byId["threads.posts.create"]!.limits?.perDay).toBe(250);
    expect(byId["threads.replies.create"]!.actionKinds).toEqual(["reply", "requested_item"]);
    expect(byId["threads.replies.create"]!.restriction.conditions.join(" ")).toMatch(/threads_manage_replies/);
    expect(byId["threads.replies.read"]!.readKind).toBe("inbound");
  });

  it("counts characters and links as the Posts page describes", () => {
    expect(threadsTextLength("hello")).toBe(5);
    expect(threadsTextLength("hi 👋")).toBe(3 + 4);
    expect(threadsLinkCount("www.facebook.com", "www.facebook.com")).toBe(1);
    expect(threadsLinkCount("www.instagram.com and www.threads.com", "www.facebook.com")).toBe(3);
    expect(threadsLinkCount("www.example.com www.example.com www.test.com", "www.test.com")).toBe(2);
  });
});

describe("Threads adapter: publishing", () => {
  it("checks the quota, creates one TEXT container with exactly the text, publishes once, and verifies by public keyword search", async () => {
    const r = await exec("threads.posts.create", { text: "What to ask before hiring a copywriter", link: "https://legiit.com/categories/copywriting?ov_c=3" });
    expect(r.outcome).toBe("submitted");
    const writes = router.effects(HOST, "POST");
    expect(writes.map((w) => w.path)).toEqual([`/${ME}/threads`, `/${ME}/threads_publish`]);
    expect(writes[0]!.body).toEqual({ media_type: "TEXT", text: "What to ask before hiring a copywriter", link_attachment: "https://legiit.com/categories/copywriting?ov_c=3", is_made_with_ai: "false" });
    expect(writes[1]!.body).toEqual({ creation_id: [...th.containers.keys()][0] });
    expect(router.ledger[0]!.path).toBe(`/${ME}/threads_publishing_limit`);
    const v = await reconcile("threads.posts.create", r.outcome === "submitted" ? r.externalId : null, {});
    expect(v.state).toBe("verified");
    if (v.state === "verified") expect(v.publicUrl).toMatch(/^https:\/\/www\.threads\.com\/@test_marketplace\/post\//);
    const search = router.ledger.find((e) => e.path === "/keyword_search")!;
    expect(search.query).toMatchObject({ search_type: "RECENT", author_username: "test_marketplace" });
  });

  it("an image post waits for FINISHED before publishing", async () => {
    th.containerChecksBeforeFinished = 1;
    const r = await exec("threads.posts.create", { text: "Our checklist", media: [{ url: "https://cdn.example.com/a.jpg" }] });
    expect(r.outcome).toBe("submitted");
    expect(router.effects(HOST, "POST")[0]!.body).toMatchObject({ media_type: "IMAGE", image_url: "https://cdn.example.com/a.jpg", text: "Our checklist" });
    expect(router.ledger.filter((e) => e.query.fields === "status,error_message")).toHaveLength(2);
  });

  it("a container not FINISHED within the bound is never published (unknown); an ERROR container is a content defect", async () => {
    th.containerChecksBeforeFinished = 99;
    const a = await exec("threads.posts.create", { text: "slow video", media: [{ url: "https://cdn.example.com/v.mp4", type: "video" }] });
    expect(a.outcome).toBe("unknown");
    expect(router.effects(HOST, "POST", `/${ME}/threads_publish`)).toHaveLength(0);
    th.containerChecksBeforeFinished = 0;
    th.containerError = "FAILED_DOWNLOADING_VIDEO";
    const b = await exec("threads.posts.create", { text: "broken video", media: [{ url: "https://cdn.example.com/b.mp4", type: "video" }] });
    expect(b.outcome === "failed" && b.failure.class).toBe("content_defect");
    expect(b.outcome === "failed" && b.failure.message).toMatch(/FAILED_DOWNLOADING_VIDEO/);
    expect(router.effects(HOST, "POST", `/${ME}/threads_publish`)).toHaveLength(0);
  });

  it("a timeout after publish took effect is unknown, never resent, and reconciliation finds the one post by exact text", async () => {
    router.inject({ host: HOST, method: "POST", path: `/${ME}/threads_publish`, kind: "timeout_after_success" });
    const r = await exec("threads.posts.create", { text: "Three signs your site needs an SEO audit" });
    expect(r.outcome).toBe("unknown");
    const v = await reconcile("threads.posts.create", null, { text: "Three signs your site needs an SEO audit" });
    expect(v.state).toBe("verified");
    expect(router.effects(HOST, "POST", `/${ME}/threads_publish`)).toHaveLength(1);
    expect(th.media.size).toBe(1);
  });

  it("a 5xx on publish is unknown; when nothing landed, reconciliation reports not_found", async () => {
    router.inject({ host: HOST, method: "POST", path: `/${ME}/threads_publish`, kind: "status", status: 503 });
    expect((await exec("threads.posts.create", { text: "never landed" })).outcome).toBe("unknown");
    expect((await reconcile("threads.posts.create", null, { text: "never landed" })).state).toBe("not_found");
  });

  it("a post of a private profile is confirmed but not verified; without keyword search permission it stays submitted", async () => {
    th.users.get(ME)!.isPrivate = true;
    const a = await exec("threads.posts.create", { text: "private profile post" });
    expect((await reconcile("threads.posts.create", a.outcome === "submitted" ? a.externalId : null, {})).state).toBe("submitted");
    th.users.get(ME)!.isPrivate = false;
    th.tokensWithoutKeywordSearch.add("th-token");
    const b = await exec("threads.posts.create", { text: "no search permission" });
    expect((await reconcile("threads.posts.create", b.outcome === "submitted" ? b.externalId : null, {})).state).toBe("submitted");
  });

  it("refuses over-long text, more than 5 links and a link on a media post before any call; missing credential makes no call", async () => {
    const long = await exec("threads.posts.create", { text: "a".repeat(497) + "😀" });
    expect(long.outcome === "failed" && long.failure.class).toBe("content_defect");
    const links = await exec("threads.posts.create", { text: "https://a.example https://b.example https://c.example https://d.example https://e.example https://f.example" });
    expect(links.outcome === "failed" && links.failure.class).toBe("content_defect");
    const mixed = await exec("threads.posts.create", { text: "x", link: "https://legiit.com", media: [{ url: "https://cdn.example.com/a.jpg" }] });
    expect(mixed.outcome === "failed" && mixed.failure.class).toBe("content_defect");
    expect(router.ledger).toHaveLength(0);
    creds["acct-th"] = null;
    const r = await exec("threads.posts.create", { text: "x" });
    expect(r.outcome === "failed" && r.failure.class).toBe("missing_credential");
    expect(router.ledger).toHaveLength(0);
  });

  it("a used-up quota is rate_limited before any container; 190 is auth_expired; 429 carries retry-after; BUC headers set the wait", async () => {
    th.postQuota = 0;
    const a = await exec("threads.posts.create", { text: "over quota" });
    expect(a.outcome === "failed" && a.failure.class).toBe("rate_limited");
    expect(router.effects(HOST, "POST")).toHaveLength(0);
    th.postQuota = 250;

    creds["acct-th"] = "expired-token";
    const b = await exec("threads.posts.create", { text: "b" });
    expect(b.outcome === "failed" && b.failure.class).toBe("auth_expired");
    creds["acct-th"] = "th-token";

    router.inject({ host: HOST, method: "POST", path: `/${ME}/threads`, kind: "status", status: 429, headers: { "retry-after": "60" } });
    const c = await exec("threads.posts.create", { text: "c" });
    expect(c.outcome === "failed" && c.failure.class).toBe("rate_limited");
    expect(c.outcome === "failed" && c.failure.retryAfterSeconds).toBe(60);

    router.inject({ host: HOST, method: "POST", path: `/${ME}/threads`, kind: "status", status: 400, headers: { "x-business-use-case-usage": JSON.stringify({ [ME]: [{ type: "threads", call_count: 100, estimated_time_to_regain_access: 12 }] }) }, body: { error: { message: "(#4) Application request limit reached", type: "OAuthException", code: 4 } } });
    const d = await exec("threads.posts.create", { text: "d" });
    expect(d.outcome === "failed" && d.failure.class).toBe("rate_limited");
    expect(d.outcome === "failed" && d.failure.retryAfterSeconds).toBe(720);
    expect(router.effects(HOST, "POST")).toHaveLength(0);
  });
});

describe("Threads adapter: replies", () => {
  it("creates a reply container with reply_to_id, publishes it, and a hidden reply is delivered_not_public", async () => {
    const mine = th.seedMedia({ userId: ME, text: "Our post" });
    const theirs = th.seedMedia({ userId: OTHER, text: "Could you share the template?", repliedToId: mine.id });
    const r = await exec("threads.replies.create", { text: "Here it is: https://legiit.com/blog/template", inReplyTo: theirs.id });
    expect(r.outcome).toBe("submitted");
    const writes = router.effects(HOST, "POST");
    expect(writes[0]!.body).toEqual({ media_type: "TEXT", text: "Here it is: https://legiit.com/blog/template", reply_to_id: theirs.id, is_made_with_ai: "false" });
    expect(router.ledger.find((e) => e.path.endsWith("/threads_publishing_limit"))!.query.fields).toBe("reply_quota_usage,reply_config");
    const id = r.outcome === "submitted" ? r.externalId : "";
    expect((await reconcile("threads.replies.create", id, {})).state).toBe("verified");
    th.media.get(id)!.hideStatus = "HIDDEN";
    expect((await reconcile("threads.replies.create", id, {})).state).toBe("delivered_not_public");
  });

  it("a lost reply response is reconciled by exact text and target among own replies, with one effect", async () => {
    const mine = th.seedMedia({ userId: ME, text: "Our post" });
    const theirs = th.seedMedia({ userId: OTHER, text: "Question", repliedToId: mine.id });
    router.inject({ host: HOST, method: "POST", path: `/${ME}/threads_publish`, kind: "timeout_after_success" });
    expect((await exec("threads.replies.create", { text: "Answer", inReplyTo: theirs.id })).outcome).toBe("unknown");
    expect((await reconcile("threads.replies.create", null, { text: "Answer", inReplyTo: theirs.id })).state).toBe("verified");
    expect(router.effects(HOST, "POST", `/${ME}/threads_publish`)).toHaveLength(1);
  });

  it("without threads_manage_replies the provider refuses as setup_required; a reply without a target makes no call", async () => {
    const mine = th.seedMedia({ userId: ME, text: "Our post" });
    th.tokensWithoutReplies.add("th-token");
    const a = await exec("threads.replies.create", { text: "x", inReplyTo: mine.id });
    expect(a.outcome === "failed" && a.failure.class).toBe("setup_required");
    const before = router.ledger.length;
    const b = await exec("threads.replies.create", { text: "x" });
    expect(b.outcome === "failed" && b.failure.class).toBe("policy_denial");
    expect(router.ledger).toHaveLength(before);
  });
});

describe("Threads adapter: reads and metrics", () => {
  it("inbound read returns replies by others from the conversations of own posts, with thread ids and cursor", async () => {
    const mine = th.seedMedia({ userId: ME, text: "Our post", timestamp: "2027-01-01T10:00:00+0000" });
    const q = th.seedMedia({ userId: OTHER, text: "How long does it take?", repliedToId: mine.id, timestamp: "2027-01-02T10:00:00+0000" });
    th.seedMedia({ userId: ME, text: "About a week.", repliedToId: q.id, timestamp: "2027-01-02T10:05:00+0000" });
    const follow = th.seedMedia({ userId: OTHER, text: "Thanks!", repliedToId: q.id, timestamp: "2027-01-02T10:10:00+0000" });
    const r = await read({ operation: "threads.replies.read", accountId: "acct-th", externalAccountId: ME, cursor: {}, params: {} });
    expect(r.items.map((i) => i.text)).toEqual(["Thanks!", "How long does it take?"]);
    expect(r.items[0]!.meta).toMatchObject({ threadId: q.id, replyId: follow.id, rootPostId: mine.id });
    expect(r.items[1]!.meta).toMatchObject({ threadId: mine.id });
    expect(r.items[0]!.author).toBe("a_buyer");
    expect(r.cursor).toEqual({ since: "2027-01-02T10:10:00.000Z" });
    const again = await read({ operation: "threads.replies.read", accountId: "acct-th", externalAccountId: ME, cursor: r.cursor, params: {} });
    expect(again.items).toHaveLength(0);
  });

  it("a read failure throws with its failure class", async () => {
    creds["acct-th"] = "expired-token";
    await expect(read({ operation: "threads.replies.read", accountId: "acct-th", externalAccountId: ME, cursor: {}, params: {} })).rejects.toMatchObject({ failure: { class: "auth_expired" } });
  });

  it("maps media insights; unavailable metrics are null, never zero", async () => {
    const m = th.seedMedia({ userId: ME, text: "measured", insights: { views: 500, likes: 20, replies: 4, reposts: 2, quotes: 1 } });
    const out = await threadsAdapter.metrics!(ctx, { operation: "threads.posts.create", accountId: "acct-th", externalAccountId: ME, externalIds: [m.id, "999"] });
    const get = (id: string, metric: string) => out.items.find((i) => i.externalId === id && i.metric === metric)?.value;
    expect(get(m.id, "views")).toBe(500);
    expect(get(m.id, "impressions")).toBe(500);
    expect(get(m.id, "engagements")).toBe(27);
    expect(get(m.id, "shares")).toBeNull();
    expect(get(m.id, "clicks")).toBeNull();
    expect(get("999", "views")).toBeNull();
    // The read is the documented media insights operation.
    const spec = THREADS_OPERATIONS.find((o) => o.id === "threads.media.insights")!;
    expect(spec.readKind).toBe("metrics");
    expect(router.ledger.some((e) => e.method === spec.endpoint.method && e.path === `/${m.id}/insights`)).toBe(true);
  });

  it("probe is read-only", async () => {
    const r = await threadsAdapter.probe!(ctx, { operation: "threads.posts.create", accountId: "acct-th", externalAccountId: ME });
    expect(r.ok).toBe(true);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
  });
});
