/**
 * Contract tests: the Discourse adapter against the Discourse emulator through the fetch router.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createDiscourseEmulator, type DiscourseEmulator } from "../../../packages/emulators/src/discourse";
import { discourseAdapter, DISCOURSE_OPERATIONS, discourseExternalIdFor, HOSTS } from "@/providers/discourse";
import type { DiscoveryItem, ProviderContext, ReadResult } from "@/providers/types";

const HOST = "discourse.emulator.local";
const BASE = `https://${HOST}`;
const ME = "forumteam";

let now: Date;
let router: Router;
let forum: DiscourseEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;
let general: number;
let marketplace: number;
let staffOnly: number;

beforeEach(() => {
  now = new Date("2026-12-19T12:00:00Z");
  router = createRouter();
  forum = createDiscourseEmulator({ now: () => now });
  router.register(HOST, forum.handle);
  general = forum.addCategory({ name: "General", description: "Talk about anything related to online business." }).id;
  marketplace = forum.addCategory({ name: "Marketplace", description: "Questions about buying on the marketplace. Self-promotion is not allowed in this category." }).id;
  staffOnly = forum.addCategory({ name: "Staff", description: "Private.", read_restricted: true }).id;
  forum.users.add(ME);
  forum.apiKeys.set("key-forumteam", { username: ME, readOnly: false });
  forum.apiKeys.set("key-readonly", { username: ME, readOnly: true });
  creds = { "acct-forum": "key-forumteam" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const exec = (operation: string, payload: Record<string, unknown>, actionKey = "act-1", accountId = "acct-forum") => discourseAdapter.execute(ctx, { operation, accountId, externalAccountId: ME, actionKey, payload });
const reconcile = (operation: string, externalId: string | null, payload: Record<string, unknown>, actionKey = "act-1") => discourseAdapter.reconcile(ctx, { operation, accountId: "acct-forum", externalAccountId: ME, actionKey, externalId, contentHash: "h", publicUrl: null, payload });
const read = (operation: string, cursor: Record<string, unknown> = {}, params: Record<string, unknown> = {}, accountId: string | null = "acct-forum") => discourseAdapter.read!(ctx, { operation, accountId, externalAccountId: ME, cursor, params }) as Promise<ReadResult<DiscoveryItem>>;
const TOPIC = { title: "How do you scope a technical SEO audit?", text: "We list every template, then crawl each one. What do you include?", categoryId: 1 };

describe("Discourse adapter: declarations", () => {
  it("tags every operation", () => {
    const byId = Object.fromEntries(DISCOURSE_OPERATIONS.map((o) => [o.id, o]));
    expect(Object.keys(byId).sort()).toEqual(["discourse.latest.read", "discourse.notifications.read", "discourse.posts.reply", "discourse.topics.create"]);
    expect(byId["discourse.topics.create"]).toMatchObject({ channel: "forum", spendEffect: "none", actionKinds: ["original"], verification: "public_fetch", isRead: false });
    expect(byId["discourse.posts.reply"]).toMatchObject({ spendEffect: "none", actionKinds: ["reply", "requested_item"], verification: "public_fetch", isRead: false });
    expect(byId["discourse.latest.read"]).toMatchObject({ spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery" });
    expect(byId["discourse.notifications.read"]).toMatchObject({ isRead: true, readKind: "inbound" });
    for (const op of DISCOURSE_OPERATIONS) {
      expect(op.restriction.sources.length).toBeGreaterThan(0);
      for (const s of op.restriction.sources) expect(s.readAt).toBe("2026-12-19");
      expect(op.endpoint.docs).toMatch(/^https:\/\/docs\.discourse\.org\//);
      expect(op.limits?.source.url).toMatch(/meta\.discourse\.org/);
    }
    expect(HOSTS).toEqual({ discourse: "https://forum.legiit.com" });
  });
});

describe("discourse.topics.create", () => {
  it("sends the documented body with the key headers, creates one topic and verifies it anonymously", async () => {
    const r = await exec("discourse.topics.create", TOPIC);
    expect(r.outcome).toBe("submitted");
    const post = router.ledger.find((e) => e.method === "POST")!;
    expect(post.path).toBe("/posts.json");
    expect(post.body).toEqual({ title: TOPIC.title, raw: TOPIC.text, category: 1, external_id: await discourseExternalIdFor("act-1") });
    expect(router.effects(HOST, "POST")).toHaveLength(1);
    const topic = [...forum.topics.values()].find((t) => t.title === TOPIC.title)!;
    expect((r as any).publicUrl).toBe(`${BASE}/t/${topic.slug}/${topic.id}/1`);
    const v = await reconcile("discourse.topics.create", (r as any).externalId, TOPIC);
    expect(v.state).toBe("verified");
    expect((v as any).evidence.note).toMatch(/moderation time/);
  });

  it("timeout after success: unknown, then reconcile finds exactly one topic by its external id", async () => {
    router.inject({ host: HOST, method: "POST", path: "/posts.json", kind: "timeout_after_success" });
    expect((await exec("discourse.topics.create", TOPIC)).outcome).toBe("unknown");
    const v = await reconcile("discourse.topics.create", null, TOPIC);
    expect(v.state).toBe("verified");
    expect(router.effects(HOST, "POST")).toHaveLength(1);
    expect(router.ledger.some((e) => e.path.startsWith("/t/external_id/"))).toBe(true);
  });

  it("a topic in a category signed-out visitors cannot see is delivered_not_public", async () => {
    const r = await exec("discourse.topics.create", { ...TOPIC, categoryId: staffOnly });
    const v = await reconcile("discourse.topics.create", (r as any).externalId, TOPIC);
    expect(v.state).toBe("delivered_not_public");
  });

  it("a hidden post is delivered_not_public; a post queued for approval is never reported as public", async () => {
    const r = await exec("discourse.topics.create", TOPIC);
    forum.posts.get(Number((r as any).externalId))!.hidden = true;
    expect((await reconcile("discourse.topics.create", (r as any).externalId, TOPIC)).state).toBe("delivered_not_public");

    forum.requireApproval.add(ME);
    const q = await exec("discourse.topics.create", { ...TOPIC, title: "Queued topic" }, "act-2");
    expect(q).toMatchObject({ outcome: "submitted", externalId: expect.stringMatching(/^pending:/) });
    expect((await reconcile("discourse.topics.create", (q as any).externalId, TOPIC, "act-2")).state).toBe("delivered_not_public");
  });

  it("missing credential: missing_credential with no call", async () => {
    expect(await exec("discourse.topics.create", TOPIC, "act-1", "acct-none")).toMatchObject({ outcome: "failed", failure: { class: "missing_credential" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("429 with a reset: rate_limited with retryAfterSeconds", async () => {
    router.inject({ host: HOST, method: "POST", path: "/posts.json", kind: "status", status: 429, headers: { "retry-after": "42" }, body: { errors: ["You've performed this action too many times."], error_type: "rate_limit", extras: { wait_seconds: 42 } } });
    expect(await exec("discourse.topics.create", TOPIC)).toMatchObject({ outcome: "failed", failure: { class: "rate_limited", retryAfterSeconds: 42 } });
  });

  it("401, and the forum's 403 for an invalid key: auth_expired", async () => {
    router.inject({ host: HOST, method: "POST", path: "/posts.json", kind: "status", status: 401 });
    expect(await exec("discourse.topics.create", TOPIC)).toMatchObject({ outcome: "failed", failure: { class: "auth_expired" } });
    creds["acct-forum"] = "key-unknown";
    expect(await exec("discourse.topics.create", TOPIC)).toMatchObject({ outcome: "failed", failure: { class: "auth_expired" } });
    expect(forum.topics.size).toBe(0);
  });

  it("a 5xx on the write is unknown", async () => {
    router.inject({ host: HOST, method: "POST", path: "/posts.json", kind: "status", status: 502 });
    expect((await exec("discourse.topics.create", TOPIC)).outcome).toBe("unknown");
  });
});

describe("discourse.posts.reply", () => {
  it("replies to the topic and post named by the inbound thread, once", async () => {
    const { topic } = forum.addTopic({ title: "Best way to find a link builder?", categoryId: general, by: "asker", raw: "Looking for advice." });
    forum.addReply(topic.id, "helper", "Check their samples first.");
    const r = await exec("discourse.posts.reply", { text: "Ask for three live examples and their outreach process.", threadId: String(topic.id), inReplyTo: `${topic.id}/2` });
    expect(r.outcome).toBe("submitted");
    expect(router.ledger.filter((e) => e.method === "POST").map((e) => e.body)).toEqual([{ topic_id: topic.id, raw: "Ask for three live examples and their outreach process.", reply_to_post_number: 2 }]);
    expect(router.effects(HOST, "POST")).toHaveLength(1);
    expect((await reconcile("discourse.posts.reply", (r as any).externalId, { threadId: String(topic.id) })).state).toBe("verified");
  });

  it("refuses to reply in a closed topic without posting", async () => {
    const { topic } = forum.addTopic({ title: "Old thread", categoryId: general, by: "asker", raw: "Closed now.", closed: true });
    const r = await exec("discourse.posts.reply", { text: "Late answer", threadId: String(topic.id) });
    expect(r).toMatchObject({ outcome: "failed", failure: { class: "policy_denial" } });
    expect(router.ledger.some((e) => e.method === "POST")).toBe(false);
  });

  it("timeout after success: reconcile finds the reply by username and exact text without resending", async () => {
    const { topic } = forum.addTopic({ title: "Need a logo", categoryId: general, by: "asker", raw: "Any tips?" });
    for (let i = 0; i < 25; i++) forum.addReply(topic.id, `user${i}`, `Answer ${i}`);
    router.inject({ host: HOST, method: "POST", path: "/posts.json", kind: "timeout_after_success" });
    const payload = { text: "Share two references and your brand colours.", threadId: String(topic.id) };
    expect((await exec("discourse.posts.reply", payload)).outcome).toBe("unknown");
    const v = await reconcile("discourse.posts.reply", null, payload);
    expect(v.state).toBe("verified");
    expect((v as any).externalId).toBe(String([...forum.posts.values()].find((p) => p.raw === payload.text)!.id));
    expect(router.effects(HOST, "POST")).toHaveLength(1);
  });
});

describe("reads", () => {
  it("latest topics: unanswered flag, category, noPromotion from the description, first post text, cursor", async () => {
    const a = forum.addTopic({ title: "Where to hire a VA?", categoryId: marketplace, by: "buyer1", raw: "I need help with my inbox.", views: 12, at: "2026-12-19T09:00:00Z" });
    const b = forum.addTopic({ title: "Weekly wins", categoryId: general, by: "member", raw: "Share yours.", at: "2026-12-19T10:00:00Z" });
    now = new Date("2026-12-19T11:00:00Z");
    forum.addReply(b.topic.id, "other", "Shipped a site.");
    now = new Date("2026-12-19T12:00:00Z");
    const r = await read("discourse.latest.read", {}, { maxItems: 10 });
    expect(r.items.map((i) => i.meta?.topicId)).toEqual([a.topic.id, b.topic.id]);
    const va = r.items[0]!;
    expect(va).toMatchObject({ kind: "topic", url: `${BASE}/t/${a.topic.slug}/${a.topic.id}`, author: "buyer1", metrics: { views: 12, replies: 0, likes: 0 } });
    expect(va.text).toBe("Where to hire a VA?\n\nI need help with my inbox.");
    expect(va.meta).toMatchObject({ unanswered: true, threadId: String(a.topic.id), category: { id: marketplace, name: "Marketplace" }, noPromotion: true });
    expect(String(va.meta!.noPromotionBasis)).toMatch(/Self-promotion is not allowed/);
    expect(r.items[1]!.meta).toMatchObject({ unanswered: false, noPromotion: false });
    expect(r.cursor.lastBumpedAt).toBe(b.topic.bumped_at);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);

    expect((await read("discourse.latest.read", r.cursor)).items).toEqual([]);
    const configured = await read("discourse.latest.read", {}, { noPromotionCategories: ["general"] });
    expect(configured.items.find((i) => i.meta?.topicId === b.topic.id)!.meta).toMatchObject({ noPromotion: true, noPromotionBasis: "configured list" });
  });

  it("notifications: replies and mentions of the account, mapped for the inbound pipeline", async () => {
    const { topic } = forum.addTopic({ title: "Ask the team", categoryId: general, by: ME, raw: "Questions welcome." });
    const p2 = forum.addReply(topic.id, "visitor", "Do you offer refunds?", 1);
    forum.notify({ username: ME, type: "replied", topicId: topic.id, postNumber: 2, from: "visitor" });
    forum.notify({ username: ME, type: "liked", topicId: topic.id, postNumber: 1, from: "visitor" });
    const p3 = forum.addReply(topic.id, "another", "@forumteam can you help?");
    forum.notify({ username: ME, type: "mentioned", topicId: topic.id, postNumber: 3, from: "another" });
    const r = await read("discourse.notifications.read");
    expect(r.items.map((i) => [i.externalId, i.kind, i.author, i.text])).toEqual([
      [`${topic.id}/2`, "reply", "visitor", "Do you offer refunds?"],
      [`${topic.id}/3`, "mention", "another", "@forumteam can you help?"],
    ]);
    expect(r.items[0]!.meta).toMatchObject({ threadId: String(topic.id), from: "visitor", postId: p2.id, notificationType: "replied" });
    expect(r.items[1]!.meta!.postId).toBe(p3.id);
    expect((await read("discourse.notifications.read", r.cursor)).items).toEqual([]);
  });

  it("a read without a credential is a missing_credential read failure with no call", async () => {
    const err = await read("discourse.latest.read", {}, {}, "acct-none").catch((e) => e);
    expect(err.failure.class).toBe("missing_credential");
    expect(router.ledger).toHaveLength(0);
  });

  it("a read failure carries the failure class", async () => {
    router.inject({ host: HOST, path: "/latest.json", kind: "status", status: 429, headers: { "retry-after": "10" } });
    const err = await read("discourse.latest.read").catch((e) => e);
    expect(err.failure).toMatchObject({ class: "rate_limited", retryAfterSeconds: 10 });
  });
});

describe("metrics and probe", () => {
  it("reports likes, replies, reads and views; unknown stays null", async () => {
    const r = await exec("discourse.topics.create", TOPIC);
    const id = (r as any).externalId as string;
    forum.like(Number(id), 3);
    const t = [...forum.topics.values()][0]!;
    forum.addReply(t.id, "fan", "Great question", 1);
    const m = await discourseAdapter.metrics!(ctx, { operation: "discourse.topics.create", accountId: "acct-forum", externalAccountId: ME, externalIds: [id, "pending:9"] });
    const v = Object.fromEntries(m.items.filter((i) => i.externalId === id).map((i) => [i.metric, i.value]));
    expect(v).toMatchObject({ likes: 3, replies: 1, engagements: 4 });
    expect(typeof v.views).toBe("number");
    expect(m.items.filter((i) => i.externalId === "pending:9").every((i) => i.value === null)).toBe(true);
  });

  it("probe makes only GET calls", async () => {
    expect((await discourseAdapter.probe!(ctx, { operation: "discourse.topics.create", accountId: "acct-forum", externalAccountId: ME })).ok).toBe(true);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
  });
});
