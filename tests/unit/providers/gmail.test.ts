/**
 * Contract tests: the real Gmail adapter against the Gmail emulator through the fetch router. The router's ledger is
 * the judge of what reached the provider. Addresses are example.test; tokens are made up.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createGmailEmulator, type GmailEmulator } from "../../../packages/emulators/src/gmail";
import { gmailAdapter, GMAIL_OPERATIONS, HOSTS } from "@/providers/gmail";
import type { DiscoveryItem, ProviderContext } from "@/providers/types";

const HOST = "gmail.emulator.local";
const ME = "outreach@legiit.example.test";
const SEND = "gmail.messages.send";

let now: Date;
let router: Router;
let gm: GmailEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2027-01-04T12:00:00Z");
  router = createRouter();
  gm = createGmailEmulator({ now: () => now });
  router.register(HOST, gm.handle);
  gm.addMailbox(ME);
  gm.tokens.set("test-access-token-1", ME);
  creds = { "acct-gm": "test-access-token-1" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const COLD = (extra: Record<string, unknown> = {}) => ({ text: "Hi Sam,\n\nYour guide to local SEO links three services. Legiit lists more: https://legiit.com/categories/seo?ov_c=1\n\nBest,\nAlex", subject: "Your local SEO guide", recipients: [{ id: "c1", address: "sam@site.example.test", name: "Sam" }], form: "email", ...extra });
const exec = (payload: Record<string, unknown>, actionKey = "act-1") => gmailAdapter.execute(ctx, { operation: SEND, accountId: "acct-gm", externalAccountId: ME, actionKey, payload });
const reconcile = (externalId: string | null, payload: Record<string, unknown> = COLD(), actionKey = "act-1") => gmailAdapter.reconcile(ctx, { operation: SEND, accountId: "acct-gm", externalAccountId: ME, actionKey, externalId, contentHash: "h", publicUrl: null, payload });
const read = (operation: string, cursor: Record<string, unknown> = {}, params: Record<string, unknown> = {}) => gmailAdapter.read!(ctx, { operation, accountId: "acct-gm", externalAccountId: ME, cursor, params });
const items = (r: { items: unknown[] }) => r.items as DiscoveryItem[];
const sends = () => router.effects(HOST, "POST", "/gmail/v1/users/me/messages/send");
const decodeRaw = (raw: string) => Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
function parsed(raw: string) {
  const text = decodeRaw(raw);
  const [head, body] = [text.slice(0, text.indexOf("\r\n\r\n")), text.slice(text.indexOf("\r\n\r\n") + 4)];
  const headers = Object.fromEntries(head.replace(/\r\n[ \t]+/g, " ").split("\r\n").map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 2)]));
  return { text, headers, body: Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8") };
}
const ok = <T extends { outcome: string }>(r: T) => {
  expect(r.outcome).toBe("submitted");
  return (r as unknown as { externalId: string }).externalId;
};

describe("Gmail adapter: operation declarations", () => {
  it("tags every operation with channel, spend effect, action kinds, verification, read kind and sources", () => {
    expect(GMAIL_OPERATIONS.map((o) => o.id)).toEqual(["gmail.messages.send", "gmail.inbox.read", "gmail.threads.read"]);
    for (const op of GMAIL_OPERATIONS) {
      expect(op.provider).toBe("gmail");
      expect(op.channel).toBe("outreach");
      expect(op.spendEffect).toBe("none");
      expect(op.restriction.automated).toBe("allowed_with_conditions");
      expect(op.restriction.sources.length).toBeGreaterThan(0);
      for (const s of op.restriction.sources) expect(s.readAt).toBe("2026-12-19");
      expect(op.endpoint.url).toMatch(/^https:\/\/gmail\.googleapis\.com\/gmail\/v1\/users\/\{userId\}\//);
      expect(op.endpoint.docs).toMatch(/^https:\/\/developers\.google\.com\/workspace\/gmail\/api\//);
      expect(op.limits?.source.readAt).toBe("2026-12-19");
    }
    const [send, inbox, threads] = GMAIL_OPERATIONS as [any, any, any];
    expect(send).toMatchObject({ actionKinds: ["cold_outreach", "follow_up", "reply", "requested_item"], verification: "private_evidence", isRead: false });
    expect(inbox).toMatchObject({ isRead: true, readKind: "inbound", actionKinds: [], verification: "none" });
    expect(threads).toMatchObject({ isRead: true, readKind: "discovery", actionKinds: [], verification: "none" });
    expect(HOSTS.gmail).toBe("https://gmail.googleapis.com");
    expect(gmailAdapter.hostKeys).toEqual(["gmail"]);
  });
});

describe("Gmail adapter: sending", () => {
  it("sends one RFC 2822 text message with a deterministic Message-ID, then verifies it from the SENT copy", async () => {
    const id = ok(await exec(COLD()));
    expect(router.ledger.map((e) => `${e.method} ${e.path}`)).toEqual(["GET /gmail/v1/users/me/profile", "GET /gmail/v1/users/me/messages", "POST /gmail/v1/users/me/messages/send"]);
    expect(router.ledger[1]!.query).toMatchObject({ q: expect.stringMatching(/^rfc822msgid:[0-9a-f]{40}@legiit\.example\.test$/), maxResults: "1", includeSpamTrash: "true" });
    expect(sends()).toHaveLength(1);
    const body = sends()[0]!.body;
    expect(Object.keys(body)).toEqual(["raw"]);
    expect(body.raw).not.toMatch(/[+/=]/);
    const m = parsed(body.raw);
    expect(m.headers).toMatchObject({
      From: ME,
      To: '"Sam" <sam@site.example.test>',
      Subject: "Your local SEO guide",
      Date: "Mon, 04 Jan 2027 12:00:00 +0000",
      "MIME-Version": "1.0",
      "Content-Type": 'text/plain; charset="UTF-8"',
      "Content-Transfer-Encoding": "base64",
      "List-Unsubscribe": `<mailto:${ME}?subject=unsubscribe>`,
    });
    expect(m.headers["Message-ID"]).toMatch(/^<[0-9a-f]{40}@legiit\.example\.test>$/);
    expect(m.headers["In-Reply-To"]).toBeUndefined();
    expect(m.body).toBe(COLD().text.replace(/\n/g, "\r\n"));
    expect(m.text).not.toContain("test-access-token-1");

    const v = await reconcile(id);
    expect(v.state).toBe("verified");
    expect(v).toMatchObject({ externalId: id, evidence: { threadId: id, messageId: m.headers["Message-ID"], sentRecord: { id, labelIds: ["SENT"], to: ["sam@site.example.test"] } } });
    expect(router.ledger.every((e) => e.method === "GET" || e.path.endsWith("/messages/send"))).toBe(true);
  });

  it("encodes non-ASCII subjects and names as RFC 2047 words and the body as UTF-8", async () => {
    await exec(COLD({ subject: "Guía de SEO local para tu negocio — servicios", recipients: [{ id: "c", address: "ana@site.example.test", name: "Ana Núñez" }], text: "Hola Ana, ¿qué tal?" }));
    const m = parsed(sends()[0]!.body.raw);
    expect(m.text).toMatch(/^Subject: =\?UTF-8\?B\?/m);
    expect(m.headers.To).toMatch(/^=\?UTF-8\?B\?.+\?= <ana@site\.example\.test>$/);
    const decoded = m.headers.Subject!.split(" ").map((w: string) => Buffer.from(/=\?UTF-8\?B\?(.*)\?=/.exec(w)![1]!, "base64").toString("utf8")).join("");
    expect(decoded).toBe("Guía de SEO local para tu negocio — servicios");
    expect(m.body).toBe("Hola Ana, ¿qué tal?");
    for (const line of m.text.split("\r\n")) expect(line.length).toBeLessThanOrEqual(998);
  });

  it("a lost send response is unknown; reconciliation finds the one message by Message-ID and a retry never sends twice", async () => {
    router.inject({ host: HOST, method: "POST", path: "/gmail/v1/users/me/messages/send", kind: "timeout_after_success" });
    expect((await exec(COLD())).outcome).toBe("unknown");
    expect(sends()).toHaveLength(1);
    const v = await reconcile(null);
    expect(v.state).toBe("verified");
    expect(v.evidence.method).toMatch(/rfc822msgid search/);
    const again = await exec(COLD());
    expect(again).toMatchObject({ outcome: "submitted", externalId: v.state === "verified" ? v.externalId : "?" });
    expect(sends()).toHaveLength(1);
  });

  it("finds a sent message by its text when Gmail did not keep the Message-ID", async () => {
    gm.preserveMessageId = false;
    router.inject({ host: HOST, method: "POST", path: "/gmail/v1/users/me/messages/send", kind: "timeout_after_success" });
    expect((await exec(COLD())).outcome).toBe("unknown");
    const v = await reconcile(null);
    expect(v.state).toBe("verified");
    expect(v.evidence.method).toMatch(/identical text/);
    const q = router.ledger.filter((e) => e.path === "/gmail/v1/users/me/messages").map((e) => e.query.q);
    expect(q).toContain("in:sent to:sam@site.example.test newer_than:30d");
    expect(sends()).toHaveLength(1);
  });

  it("a 5xx on send is unknown; when nothing was sent reconciliation reports not_found and never sends", async () => {
    router.inject({ host: HOST, method: "POST", path: "/gmail/v1/users/me/messages/send", kind: "status", status: 503, body: { error: { code: 503, message: "Backend Error", errors: [{ reason: "backendError" }] } } });
    expect((await exec(COLD())).outcome).toBe("unknown");
    const v = await reconcile(null);
    expect(v.state).toBe("not_found");
    expect(sends()).toHaveLength(0);
  });

  it("a bounce in the thread makes the send failed, with the bounce as evidence", async () => {
    gm.bouncing.add("sam@site.example.test");
    const id = ok(await exec(COLD()));
    const v = await reconcile(id);
    expect(v.state).toBe("failed");
    expect(v.evidence).toMatchObject({ externalId: id, bounce: { from: "mailer-daemon@googlemail.com", subject: "Delivery Status Notification (Failure)" } });
  });

  it("answers an inbound reply in its thread with In-Reply-To, References and the original subject", async () => {
    const first = ok(await exec(COLD()));
    const ourMid = parsed(sends()[0]!.body.raw).headers["Message-ID"];
    now = new Date("2027-01-05T09:00:00Z");
    const theirs = gm.deliver(ME, { from: "sam@site.example.test", subject: "Re: Your local SEO guide", text: "Thanks, what would a link cost?", inReplyTo: ourMid, references: ourMid });
    expect(theirs.threadId).toBe(first);
    const theirMid = theirs.payload.headers.find((h) => h.name === "Message-ID")!.value;

    const id = ok(await exec({ text: "Hi Sam, there is no fee. Thanks!", subject: "ignored for threads", recipients: [{ id: "c1", address: "sam@site.example.test" }], threadId: first, inReplyTo: theirs.id, form: "reply" }, "act-reply"));
    const get = router.ledger.find((e) => e.path === `/gmail/v1/users/me/messages/${theirs.id}`)!;
    expect(get.query.format).toBe("metadata");
    const body = sends()[1]!.body;
    expect(body.threadId).toBe(first);
    const m = parsed(body.raw);
    expect(m.headers).toMatchObject({ Subject: "Re: Your local SEO guide", "In-Reply-To": theirMid, References: `${ourMid} ${theirMid}` });
    expect(m.headers["List-Unsubscribe"]).toBeUndefined();
    expect(gm.mailboxes.get(ME)!.messages.get(id)!.threadId).toBe(first);
    expect((await reconcile(id, {}, "act-reply")).state).toBe("verified");
  });

  it("sends a follow-up to its own earlier message in the same thread", async () => {
    const first = ok(await exec(COLD()));
    now = new Date("2027-01-08T12:00:00Z");
    const id = ok(await exec({ ...COLD({ text: "Hi Sam, just checking you saw this.", subject: null }), inReplyTo: first, threadId: first, form: "follow_up" }, "act-fu"));
    const m = parsed(sends()[1]!.body.raw);
    expect(m.headers.Subject).toBe("Re: Your local SEO guide");
    expect(m.headers["List-Unsubscribe"]).toBe(`<mailto:${ME}?subject=unsubscribe>`);
    expect(gm.mailboxes.get(ME)!.messages.get(id)!.threadId).toBe(first);
  });

  it("refuses before any call when recipients or text are unusable", async () => {
    const cases: Array<Record<string, unknown>> = [
      COLD({ recipients: [{ id: "a", address: "a@site.example.test" }, { id: "b", address: "b@site.example.test" }] }),
      COLD({ recipients: [{ id: "a", address: "a@site.example.test\r\nBcc: x@site.example.test" }] }),
      COLD({ recipients: [] }),
      COLD({ text: "   " }),
    ];
    for (const p of cases) expect(await exec(p)).toMatchObject({ outcome: "failed", failure: { class: "content_defect" } });
    expect(router.ledger).toHaveLength(0);
    expect((await exec(COLD({ subject: "", title: null }))).outcome).toBe("failed");
    expect(sends()).toHaveLength(0);
  });

  it("a reply may go to several conversation participants", async () => {
    const first = ok(await exec(COLD()));
    const r = await exec({ text: "Thanks both.", recipients: [{ id: "a", address: "sam@site.example.test" }, { id: "b", address: "kim@site.example.test" }], threadId: first, inReplyTo: first, form: "reply" }, "act-r2");
    expect(r.outcome).toBe("submitted");
    expect(parsed(sends()[1]!.body.raw).headers.To).toBe("sam@site.example.test, kim@site.example.test");
  });
});

describe("Gmail adapter: failures", () => {
  it("a missing credential fails without any call", async () => {
    creds["acct-gm"] = null;
    expect(await exec(COLD())).toMatchObject({ outcome: "failed", failure: { class: "missing_credential" } });
    await expect(read("gmail.inbox.read")).rejects.toMatchObject({ failure: { class: "missing_credential" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("an invalid token is auth_expired", async () => {
    creds["acct-gm"] = "not-a-real-token";
    expect(await exec(COLD())).toMatchObject({ outcome: "failed", failure: { class: "auth_expired", status: 401 } });
  });

  it("the daily sending limit (429 with a retry time) is rate_limited with the retry delay", async () => {
    gm.dailySendLimit = 1;
    ok(await exec(COLD()));
    const r = await exec(COLD(), "act-2");
    expect(r).toMatchObject({ outcome: "failed", failure: { class: "rate_limited", status: 429, retryAfterSeconds: 12 * 3600 } });
    expect(sends()).toHaveLength(1);
  });

  it("the per-user quota (403 userRateLimitExceeded) is rate_limited and domainPolicy is setup_required", async () => {
    gm.quota.perUserPerMinute = 50;
    expect(await exec(COLD())).toMatchObject({ outcome: "failed", failure: { class: "rate_limited", status: 403 } });
    expect(sends()).toHaveLength(0);
    gm.quota.perUserPerMinute = 6000;
    now = new Date(now.getTime() + 60_000);
    router.inject({ host: HOST, kind: "status", status: 403, body: { error: { code: 403, message: "The domain administrators have disabled Gmail apps.", errors: [{ domain: "global", reason: "domainPolicy", message: "The domain administrators have disabled Gmail apps." }] } } });
    expect(await exec(COLD())).toMatchObject({ outcome: "failed", failure: { class: "setup_required" } });
  });

  it("an answer to a message that no longer exists is not_found, with nothing sent", async () => {
    const r = await exec({ text: "Thanks", recipients: [{ id: "a", address: "sam@site.example.test" }], inReplyTo: "18f0dead", threadId: "18f0dead", form: "reply" });
    expect(r).toMatchObject({ outcome: "failed", failure: { class: "not_found" } });
    expect(sends()).toHaveLength(0);
  });
});

describe("Gmail adapter: inbound read", () => {
  it("starts at the mailbox's current history, then returns only new replies from others with reply metadata", async () => {
    const first = await read("gmail.inbox.read");
    expect(first.items).toEqual([]);
    expect(first.cursor).toMatchObject({ historyId: expect.any(String) });
    const sent = ok(await exec(COLD()));
    const ourMid = parsed(sends()[0]!.body.raw).headers["Message-ID"];
    now = new Date("2027-01-05T09:00:00Z");
    const reply = gm.deliver(ME, { from: "sam@site.example.test", fromName: "Sam", subject: "Re: Your local SEO guide", inReplyTo: ourMid, text: `Sounds good, send details.\n\nOn Mon, Jan 4, 2027 at 12:00 PM <${ME}> wrote:\n> Hi Sam,\n> Your guide` });
    gm.deliver(ME, { from: "spam@bulk.example.test", subject: "Win", text: "x", labels: ["SPAM"] });
    const r = await read("gmail.inbox.read", first.cursor);
    const its = items(r);
    expect(its).toHaveLength(1);
    expect(its[0]).toMatchObject({
      externalId: reply.id,
      kind: "message",
      text: "Sounds good, send details.",
      author: "sam@site.example.test",
      url: `gmail:message/${reply.id}`,
      observedAt: "2027-01-05T09:00:00.000Z",
      meta: { from: "sam@site.example.test", threadId: sent, inReplyTo: ourMid, subject: "Re: Your local SEO guide", messageId: expect.stringMatching(/^<.+>$/) },
    });
    expect(its[0]!.meta!.signal).toBeUndefined();
    const historyCall = router.ledger.find((e) => e.path === "/gmail/v1/users/me/history")!;
    expect(historyCall.query).toMatchObject({ startHistoryId: String(first.cursor.historyId), historyTypes: "messageAdded" });
    const again = await read("gmail.inbox.read", r.cursor);
    expect(again.items).toEqual([]);
  });

  it("returns a bounce with signal and the failed recipient, and an unsubscribe answer with its signal", async () => {
    const c0 = (await read("gmail.inbox.read")).cursor;
    gm.bouncing.add("gone@site.example.test");
    ok(await exec(COLD({ recipients: [{ id: "g", address: "gone@site.example.test" }] })));
    gm.deliver(ME, { from: "kim@site.example.test", subject: "unsubscribe", text: "" });
    const its = items(await read("gmail.inbox.read", c0));
    expect(its).toHaveLength(2);
    expect(its[0]!.meta).toMatchObject({ signal: "bounce", from: "gone@site.example.test", sender: "mailer-daemon@googlemail.com", failedRecipients: ["gone@site.example.test"] });
    expect(its[1]!.meta).toMatchObject({ signal: "unsubscribe_request", from: "kim@site.example.test" });
  });

  it("falls back to a full sync by time when the history id has expired (404)", async () => {
    const c0 = (await read("gmail.inbox.read")).cursor;
    now = new Date("2027-01-04T13:00:00Z");
    const m = gm.deliver(ME, { from: "lee@site.example.test", subject: "Question", text: "Do you list video editors?" });
    gm.expireHistory(ME);
    const r = await read("gmail.inbox.read", c0);
    expect(items(r).map((i) => i.externalId)).toEqual([m.id]);
    const list = router.ledger.filter((e) => e.path === "/gmail/v1/users/me/messages").at(-1)!;
    expect(list.query.q).toBe(`after:${Math.floor(Date.parse("2027-01-04T12:00:00Z") / 1000)} -in:sent -in:drafts -in:chats`);
    expect(r.cursor).toMatchObject({ historyId: String(gm.mailboxes.get(ME)!.historyId) });
  });

  it("caps one read at 50 messages and continues from the cursor without gaps or repeats", async () => {
    const c0 = (await read("gmail.inbox.read")).cursor;
    for (let i = 0; i < 60; i++) gm.deliver(ME, { from: `p${i}@site.example.test`, subject: `Hello ${i}`, text: `msg ${i}`, at: new Date(now.getTime() + i * 1000) });
    const r1 = await read("gmail.inbox.read", c0);
    expect(r1.items).toHaveLength(50);
    now = new Date(now.getTime() + 120_000);
    const r2 = await read("gmail.inbox.read", r1.cursor);
    expect(r2.items).toHaveLength(10);
    const all = [...items(r1), ...items(r2)].map((i) => i.text);
    expect(new Set(all).size).toBe(60);
    expect(all[0]).toBe("msg 0");
    expect(all[59]).toBe("msg 59");
  });

  it("uses the HTML part as text when there is no plain part", async () => {
    const c0 = (await read("gmail.inbox.read")).cursor;
    gm.deliver(ME, { from: "html@site.example.test", subject: "Hi", html: "<p>Hello <b>there</b></p><p>Two&amp;three</p>" });
    expect(items(await read("gmail.inbox.read", c0))[0]!.text).toBe("Hello there\nTwo&three");
  });
});

describe("Gmail adapter: label threads (discovery)", () => {
  it("reads threads under a label by name, then only newer threads from the cursor", async () => {
    const label = gm.addLabel(ME, "Press requests");
    const t1 = gm.deliver(ME, { from: "desk@press.example.test", subject: "Request: SEO experts", text: "Looking for SEO experts to quote.", labels: ["INBOX", label] });
    gm.deliver(ME, { from: "other@site.example.test", subject: "Unrelated", text: "nope" });
    const r1 = await read("gmail.threads.read", {}, { label: "press requests" });
    expect(items(r1)).toEqual([
      { externalId: t1.threadId, observedAt: "2027-01-04T12:00:00.000Z", url: `gmail:thread/${t1.threadId}`, text: "Looking for SEO experts to quote.", kind: "message", author: "desk@press.example.test", meta: { threadId: t1.threadId, subject: "Request: SEO experts", from: "desk@press.example.test", label: "Press requests", labelId: label, messageCount: 1, messageIds: [t1.id] } },
    ]);
    expect(r1.cursor).toEqual({ after: Math.floor(Date.parse("2027-01-04T12:00:00Z") / 1000) });
    const list = router.ledger.find((e) => e.path === "/gmail/v1/users/me/threads")!;
    expect(list.query.labelIds).toBe(label);
    now = new Date("2027-01-04T15:00:00Z");
    const t2 = gm.deliver(ME, { from: "desk@press.example.test", subject: "Request: logo designers", text: "Need designers.", labels: [label] });
    const r2 = await read("gmail.threads.read", r1.cursor, { label: "Press requests" });
    expect(items(r2).map((i) => i.externalId)).toEqual([t2.threadId]);
    expect(router.ledger.filter((e) => e.path === "/gmail/v1/users/me/threads").at(-1)!.query.q).toBe(`after:${r1.cursor.after}`);
  });

  it("an unknown or missing label is setup_required", async () => {
    await expect(read("gmail.threads.read", {}, { label: "Nope" })).rejects.toMatchObject({ failure: { class: "setup_required" } });
    await expect(read("gmail.threads.read", {}, {})).rejects.toMatchObject({ failure: { class: "setup_required" } });
  });

  it("a read failure throws with its failure class", async () => {
    router.inject({ host: HOST, path: "/gmail/v1/users/me/profile", kind: "status", status: 500, body: { error: { code: 500, message: "Backend Error", errors: [{ reason: "backendError" }] } } });
    await expect(read("gmail.inbox.read")).rejects.toMatchObject({ failure: { class: "transient" } });
  });
});

describe("Gmail adapter: metrics and probe", () => {
  it("counts sent, replies and bounces from the thread; Gmail-unreported metrics and unknown ids are null", async () => {
    const id = ok(await exec(COLD()));
    const ourMid = parsed(sends()[0]!.body.raw).headers["Message-ID"];
    now = new Date("2027-01-05T09:00:00Z");
    gm.deliver(ME, { from: "sam@site.example.test", subject: "Re: Your local SEO guide", text: "Interested.", inReplyTo: ourMid });
    const m = await gmailAdapter.metrics!(ctx, { operation: SEND, accountId: "acct-gm", externalAccountId: ME, externalIds: [id, "18f0dead"] });
    const of = (x: string) => Object.fromEntries(m.items.filter((i) => i.externalId === x).map((i) => [i.metric, i.value]));
    expect(of(id)).toEqual({ sent: 1, delivered: null, opens: null, unique_clicks: null, replies: 1, bounces: 0, complaints: null, unsubscribes: 0 });
    expect(Object.values(of("18f0dead")).every((v) => v === null)).toBe(true);
  });

  it("probes with reads only", async () => {
    expect(await gmailAdapter.probe!(ctx, { operation: SEND, accountId: "acct-gm", externalAccountId: ME })).toMatchObject({ ok: true });
    expect(await gmailAdapter.probe!(ctx, { operation: "gmail.threads.read", accountId: "acct-gm", externalAccountId: ME })).toMatchObject({ ok: true });
    creds["acct-gm"] = "not-a-real-token";
    expect((await gmailAdapter.probe!(ctx, { operation: SEND, accountId: "acct-gm", externalAccountId: ME })).ok).toBe(false);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
  });
});
