/**
 * Contract tests: the real ActiveCampaign adapter against the ActiveCampaign emulator through the fetch router. The
 * router's ledger is the judge of what reached the provider. The clock advances 250 ms per request (network latency),
 * which keeps an ordinary send under the documented 5 requests per second.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createActiveCampaignEmulator, type ActiveCampaignEmulator } from "../../../packages/emulators/src/activecampaign";
import { activecampaignAdapter, ACTIVECAMPAIGN_OPERATIONS, HOSTS } from "@/providers/activecampaign";
import type { ProviderContext } from "@/providers/types";

const HOST = "activecampaign.emulator.local";
const OP = "activecampaign.campaigns.send";

let now: Date;
let tickMs: number;
let router: Router;
let ac: ActiveCampaignEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;
let listId: string;

beforeEach(() => {
  now = new Date("2027-01-04T12:00:00Z");
  tickMs = 250;
  router = createRouter();
  ac = createActiveCampaignEmulator({ now: () => now });
  router.register(HOST, ac.handle);
  ac.tokens.add("test-token-1");
  listId = ac.addList("Legiit buyers", 3);
  creds = { "acct-ac": "test-token-1" };
  ctx = {
    fetch: (input, init) => {
      now = new Date(now.getTime() + tickMs);
      return router.fetch(input, init);
    },
    baseUrl: (k) => `https://${k}.emulator.local`,
    credential: async (id) => creds[id] ?? null,
    now: () => now,
  };
});

const PAYLOAD = (extra: Record<string, unknown> = {}) => ({ subject: "Five services buyers booked this week", text: "Hello,\n\nHere are five services: https://legiit.com/categories/seo?ov_c=1.\n\nThanks", segment: "Legiit buyers", fromName: "Legiit", fromEmail: "news@example.test", ...extra });
const exec = (payload: Record<string, unknown>, actionKey = "act-1") => activecampaignAdapter.execute(ctx, { operation: OP, accountId: "acct-ac", externalAccountId: "1", actionKey, payload });
const reconcile = (externalId: string | null, actionKey = "act-1") => activecampaignAdapter.reconcile(ctx, { operation: OP, accountId: "acct-ac", externalAccountId: "1", actionKey, externalId, contentHash: "h", publicUrl: null, payload: PAYLOAD() });
const writes = () => router.ledger.filter((e) => e.method !== "GET");

describe("ActiveCampaign adapter: operation declarations", () => {
  it("tags the send operation with spend effect, action kinds, verification, restriction sources and the documented endpoint", () => {
    expect(ACTIVECAMPAIGN_OPERATIONS.map((o) => o.id)).toEqual([OP]);
    const op = ACTIVECAMPAIGN_OPERATIONS[0]!;
    expect(op).toMatchObject({ provider: "activecampaign", channel: "email", spendEffect: "none", actionKinds: ["newsletter", "return_campaign"], verification: "private_evidence", isRead: false });
    expect(op.restriction.automated).toBe("allowed_with_conditions");
    expect(op.restriction.sources.length).toBeGreaterThan(0);
    for (const s of op.restriction.sources) expect(s.readAt).toBe("2026-12-19");
    expect(op.endpoint.url).toBe("https://{youraccountname}.api-us1.com/api/3/campaign");
    expect(op.endpoint.docs).toMatch(/^https:\/\/developers\.activecampaign\.com\/reference\//);
    expect(op.limits?.source.url).toMatch(/rate-limits$/);
    expect(HOSTS.activecampaign).toBe("https://{youraccountname}.api-us1.com");
    expect(activecampaignAdapter.hostKeys).toEqual(["activecampaign"]);
  });
});

describe("ActiveCampaign adapter: campaigns", () => {
  it("creates, fills, targets and schedules exactly one campaign with the documented requests, then verifies it", async () => {
    const r = await exec(PAYLOAD());
    expect(r.outcome).toBe("submitted");
    const id = (r as { externalId: string }).externalId;
    expect(router.ledger.map((e) => `${e.method} ${e.path}`)).toEqual([
      "GET /api/3/lists",
      "GET /api/3/campaigns",
      "POST /api/3/campaign",
      `GET /api/3/campaigns/${id}/campaignMessages`,
      "POST /api/3/messages",
      "POST /api/3/campaignMessages",
      `PUT /api/3/campaigns/${id}/edit`,
      `PUT /api/3/campaigns/${id}/enable`,
    ]);
    expect(router.ledger.every((e) => e.status >= 200 && e.status < 300)).toBe(true);
    const create = router.effects(HOST, "POST", "/api/3/campaign")[0]!.body;
    expect(create).toEqual({ name: expect.stringMatching(/^ov-[0-9a-f]{40}$/), type: "single", canSplitContent: false });
    expect(router.effects(HOST, "POST", "/api/3/campaign").filter((e) => e.path === "/api/3/campaign")).toHaveLength(1);
    const msg = router.effects(HOST, "POST", "/api/3/messages")[0]!.body.message;
    expect(msg).toMatchObject({ name: create.name, fromname: "Legiit", fromemail: "news@example.test", reply2: "news@example.test", subject: "Five services buyers booked this week", format: "mime", charset: "utf-8" });
    expect(msg.html).toContain('<a href="https://legiit.com/categories/seo?ov_c=1">https://legiit.com/categories/seo?ov_c=1</a>.');
    expect(msg.html).toContain("%UNSUBSCRIBELINK%");
    expect(msg.text).toBe(`${PAYLOAD().text}\n\nUnsubscribe: %UNSUBSCRIBELINK%`);
    const edit = router.effects(HOST, "PUT", `/api/3/campaigns/${id}/edit`)[0]!.body;
    expect(edit).toEqual({
      listIds: [Number(listId)],
      readTrackingEnabled: true,
      linkTrackingEnabled: true,
      replyTrackingEnabled: false,
      googleAnalyticsLinkTrackingEnabled: false,
      publicCampaignArchive: false,
      canSplitContent: false,
      scheduledDate: expect.stringMatching(/^2027-01-04T12:00:0\d\+00:00$/),
    });
    expect(router.ledger.find((e) => e.path === `/api/3/campaigns/${id}/enable`)!.body).toBeNull();
    // A send is private: verification rests on the campaign's own send counters.
    const v = await reconcile(id);
    expect(v.state).toBe("verified");
    expect(v.evidence).toMatchObject({ campaignId: id, status: "5", sendAmt: 3, totalAmt: 3 });
    expect(JSON.stringify(router.ledger)).not.toContain("test-token-1");
  });

  it("keeps HTML the work order supplies and does not add a second unsubscribe link", async () => {
    await exec(PAYLOAD({ html: '<html><body><p>Hi</p><a href="%UNSUBSCRIBELINK%">Leave</a></body></html>', text: "Hi\n\nLeave: %UNSUBSCRIBELINK%" }));
    const msg = router.effects(HOST, "POST", "/api/3/messages")[0]!.body.message;
    expect(msg.html).toBe('<html><body><p>Hi</p><a href="%UNSUBSCRIBELINK%">Leave</a></body></html>');
    expect(msg.text).toBe("Hi\n\nLeave: %UNSUBSCRIBELINK%");
  });

  it("escapes text that becomes HTML", async () => {
    await exec(PAYLOAD({ text: "<script>alert(1)</script> & more" }));
    const msg = router.effects(HOST, "POST", "/api/3/messages")[0]!.body.message;
    expect(msg.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; more");
    expect(msg.html).not.toContain("<script>");
  });

  it("a lost enable response is unknown; reconciliation finds the one campaign by name and never sends again", async () => {
    router.inject({ host: HOST, method: "PUT", path: /\/enable$/, kind: "timeout_after_success" });
    const r = await exec(PAYLOAD());
    expect(r.outcome).toBe("unknown");
    const v = await reconcile(null);
    expect(v.state).toBe("verified");
    expect(router.effects(HOST, "PUT").filter((e) => e.path.endsWith("/enable"))).toHaveLength(1);
    expect(ac.campaigns.size).toBe(1);
    // A retried execute finds the campaign already sent and stops.
    const again = await exec(PAYLOAD());
    expect(again).toMatchObject({ outcome: "submitted", externalId: v.state === "verified" ? v.externalId : "?" });
    expect(router.effects(HOST, "POST").filter((e) => e.path === "/api/3/campaign")).toHaveLength(1);
    expect(router.effects(HOST, "PUT").filter((e) => e.path.endsWith("/enable"))).toHaveLength(1);
  });

  it("a lost create response leaves a draft: reconciliation reports nothing sent and a retry resumes that draft", async () => {
    router.inject({ host: HOST, method: "POST", path: "/api/3/campaign", kind: "timeout_after_success" });
    const r = await exec(PAYLOAD());
    expect(r.outcome).toBe("unknown");
    expect(ac.campaigns.size).toBe(1);
    const nf = await reconcile(null);
    expect(nf.state).toBe("not_found");
    const again = await exec(PAYLOAD());
    expect(again.outcome).toBe("submitted");
    expect(ac.campaigns.size).toBe(1);
    expect(router.effects(HOST, "POST").filter((e) => e.path === "/api/3/campaign")).toHaveLength(1);
    expect(router.effects(HOST, "POST", "/api/3/messages")).toHaveLength(1);
    expect((await reconcile(null)).state).toBe("verified");
  });

  it("a 5xx on a write step is unknown, not failed", async () => {
    router.inject({ host: HOST, method: "POST", path: "/api/3/messages", kind: "status", status: 503 });
    const r = await exec(PAYLOAD());
    expect(r.outcome).toBe("unknown");
    expect(router.effects(HOST, "PUT")).toHaveLength(0);
  });

  it("a campaign held for ActiveCampaign's review is submitted, not verified", async () => {
    ac.sendMode = "review";
    const r = await exec(PAYLOAD());
    expect(r.outcome).toBe("submitted");
    const v = await reconcile((r as { externalId: string }).externalId);
    expect(v.state).toBe("submitted");
    expect(v.evidence).toMatchObject({ status: "7", note: expect.stringContaining("review") });
  });

  it("a scheduled campaign that has not sent yet stays submitted; once sent it is verified", async () => {
    ac.sendMode = "queued";
    const r = await exec(PAYLOAD());
    const id = (r as { externalId: string }).externalId;
    expect((await reconcile(id)).state).toBe("submitted");
    const c = ac.campaigns.get(id)!;
    c.status = "5";
    c.totals.sendAmt = 3;
    c.totals.totalAmt = 2;
    const v = await reconcile(id);
    expect(v).toMatchObject({ state: "verified", externalId: id });
  });

  it("a campaign that ended without sending is failed", async () => {
    ac.sendMode = "queued";
    const r = await exec(PAYLOAD());
    const id = (r as { externalId: string }).externalId;
    ac.campaigns.get(id)!.status = "4";
    expect((await reconcile(id)).state).toBe("failed");
    expect((await reconcile("999999")).state).toBe("not_found");
  });

  it("enable answering succeeded 0 is a refusal", async () => {
    router.inject({ host: HOST, method: "PUT", path: /\/enable$/, kind: "status", status: 200, body: { succeeded: 0, message: "Campaign is neither a draft nor disabled." } });
    const r = await exec(PAYLOAD());
    expect(r).toMatchObject({ outcome: "failed", failure: { class: "hard_refusal" } });
  });

  it("maps audiences only to configured lists", async () => {
    const other = ac.addList("Returning buyers", 2);
    const a = await exec(PAYLOAD({ segment: `list:${other}` }), "k-a");
    expect(a.outcome).toBe("submitted");
    expect(router.effects(HOST, "PUT").find((e) => e.path.endsWith("/edit"))!.body.listIds).toEqual([Number(other)]);

    const b = await exec(PAYLOAD({ segment: "anything", listIds: [Number(listId)], segmentId: 7 }), "k-b");
    expect(b.outcome).toBe("submitted");
    const edits = router.effects(HOST, "PUT").filter((e) => e.path.endsWith("/edit"));
    expect(edits[1]!.body).toMatchObject({ listIds: [Number(listId)], segmentId: "7" });

    const before = writes().length;
    for (const segment of ["segment:7", "No such list", "", "all"]) {
      const r = await exec(PAYLOAD({ segment }), `k-${segment}`);
      expect(r).toMatchObject({ outcome: "failed", failure: { class: "setup_required" } });
    }
    expect(writes().length).toBe(before);
  });

  it("refuses before any call when the sender, subject or text is missing", async () => {
    expect(await exec(PAYLOAD({ fromEmail: "" }))).toMatchObject({ outcome: "failed", failure: { class: "setup_required" } });
    expect(await exec(PAYLOAD({ fromName: "" }))).toMatchObject({ outcome: "failed", failure: { class: "setup_required" } });
    expect(await exec(PAYLOAD({ subject: " ", title: "" }))).toMatchObject({ outcome: "failed", failure: { class: "content_defect" } });
    expect(await exec(PAYLOAD({ text: "  " }))).toMatchObject({ outcome: "failed", failure: { class: "content_defect" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("uses a separate reply-to address when one is configured", async () => {
    await exec(PAYLOAD({ replyTo: "replies@example.test" }));
    expect(router.effects(HOST, "POST", "/api/3/messages")[0]!.body.message.reply2).toBe("replies@example.test");
  });
});

describe("ActiveCampaign adapter: failures", () => {
  it("a missing credential fails without any call", async () => {
    creds["acct-ac"] = null;
    expect(await exec(PAYLOAD())).toMatchObject({ outcome: "failed", failure: { class: "missing_credential" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("the emulator's 5 requests per second answer 429 with Retry-After, which becomes rate_limited", async () => {
    tickMs = 0;
    ac.rateLimit.perSecond = 1;
    const r = await exec(PAYLOAD());
    expect(r).toMatchObject({ outcome: "failed", failure: { class: "rate_limited", retryAfterSeconds: 1 } });
    expect(router.ledger.at(-1)!.status).toBe(429);
    expect(writes()).toHaveLength(0);
  });

  it("an unknown token (403) and a 401 are auth_expired", async () => {
    creds["acct-ac"] = "not-a-real-token";
    expect(await exec(PAYLOAD())).toMatchObject({ outcome: "failed", failure: { class: "auth_expired", status: 403 } });
    creds["acct-ac"] = "test-token-1";
    router.inject({ host: HOST, kind: "status", status: 401, body: { message: "Unauthorized" } });
    expect(await exec(PAYLOAD())).toMatchObject({ outcome: "failed", failure: { class: "auth_expired" } });
  });

  it("a 402 payment issue is credits_exhausted and a 403 without campaign entitlement is setup_required", async () => {
    router.inject({ host: HOST, kind: "status", status: 402, body: { message: "Payment Required" } });
    expect(await exec(PAYLOAD())).toMatchObject({ outcome: "failed", failure: { class: "credits_exhausted" } });
    router.inject({ host: HOST, method: "GET", path: "/api/3/campaigns", kind: "status", status: 403, body: { message: "You are not entitled to this feature" } });
    expect(await exec(PAYLOAD())).toMatchObject({ outcome: "failed", failure: { class: "setup_required" } });
    expect(writes()).toHaveLength(0);
  });

  it("refuses an unknown write operation", async () => {
    const r = await activecampaignAdapter.execute(ctx, { operation: "activecampaign.contacts.import", accountId: "acct-ac", externalAccountId: "1", actionKey: "k", payload: {} });
    expect(r).toMatchObject({ outcome: "failed", failure: { class: "policy_denial" } });
    expect(router.ledger).toHaveLength(0);
  });
});

describe("ActiveCampaign adapter: metrics and probe", () => {
  it("reports campaign totals, with complaints and unknown campaigns as null", async () => {
    const r = await exec(PAYLOAD());
    const id = (r as { externalId: string }).externalId;
    ac.setTotals(id, { uniqueOpens: 2, subscriberClicks: 1, uniqueLinkClicks: 4, totalBounces: 0, unsubscribes: 1, totalAmt: 3 });
    const m = await activecampaignAdapter.metrics!(ctx, { operation: OP, accountId: "acct-ac", externalAccountId: "1", externalIds: [id, "424242"] });
    const of = (eid: string) => Object.fromEntries(m.items.filter((i) => i.externalId === eid).map((i) => [i.metric, i.value]));
    expect(of(id)).toEqual({ sent: 3, delivered: 3, opens: 2, unique_clicks: 1, bounces: 0, complaints: null, unsubscribes: 1 });
    expect(of("424242")).toEqual({ sent: null, delivered: null, opens: null, unique_clicks: null, bounces: null, complaints: null, unsubscribes: null });
  });

  it("probes with one read and never writes", async () => {
    expect(await activecampaignAdapter.probe!(ctx, { operation: OP, accountId: "acct-ac", externalAccountId: "1" })).toMatchObject({ ok: true });
    creds["acct-ac"] = "not-a-real-token";
    expect((await activecampaignAdapter.probe!(ctx, { operation: OP, accountId: "acct-ac", externalAccountId: "1" })).ok).toBe(false);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
    expect(router.ledger.map((e) => e.path)).toEqual(["/api/3/users/me", "/api/3/users/me"]);
  });
});
