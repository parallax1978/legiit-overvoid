/**
 * Contract tests: the real GetResponse adapter against the GetResponse emulator through the fetch router. The
 * router's ledger is the judge of what reached the provider.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createGetResponseEmulator, type GetResponseEmulator } from "../../../packages/emulators/src/getresponse";
import { getresponseAdapter, GETRESPONSE_OPERATIONS, HOSTS, PLAN_CHANGE_MESSAGE } from "@/providers/getresponse";
import { emailLists } from "@/providers/getresponse/adapter";
import type { DiscoveryItem, ProviderContext } from "@/providers/types";

const HOST = "getresponse.emulator.local";

let now: Date;
let router: Router;
let gr: GetResponseEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;
let listId: string;
let fromId: string;

beforeEach(() => {
  now = new Date("2027-01-04T12:00:00Z");
  router = createRouter();
  gr = createGetResponseEmulator({ now: () => now });
  router.register(HOST, gr.handle);
  gr.apiKeys.set("test-key-1", "acct-1");
  listId = gr.addCampaign("Legiit buyers");
  fromId = gr.addFromField("news@example.test", "Legiit");
  gr.addContacts(listId, ["a@example.test", "b@example.test", "c@example.test"]);
  creds = { "acct-gr": "test-key-1" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const PAYLOAD = () => ({ subject: "Five services buyers booked this week", text: "Hello,\n\nHere are five services: https://legiit.com/categories/seo?ov_c=1.\n\nThanks", segment: "Legiit buyers", fromFieldId: fromId });
const exec = (operation: string, payload: Record<string, unknown>, actionKey = "act-1") => getresponseAdapter.execute(ctx, { operation, accountId: "acct-gr", externalAccountId: "acct-1", actionKey, payload });
const reconcile = (operation: string, externalId: string | null, payload: Record<string, unknown>, actionKey = "act-1") => getresponseAdapter.reconcile(ctx, { operation, accountId: "acct-gr", externalAccountId: "acct-1", actionKey, externalId, contentHash: "h", publicUrl: null, payload });

describe("GetResponse adapter: operation declarations", () => {
  it("tags every operation with spend effect, action kinds, restriction sources and documented endpoint", () => {
    expect(GETRESPONSE_OPERATIONS.map((o) => o.id).sort()).toEqual(["getresponse.contacts.import", "getresponse.contacts.read", "getresponse.drafts.save", "getresponse.newsletters.send", "getresponse.segments.read"]);
    for (const op of GETRESPONSE_OPERATIONS) {
      expect(op.spendEffect).toBe("none");
      expect(op.channel).toBe("email");
      expect(op.restriction.sources.length).toBeGreaterThan(0);
      for (const s of op.restriction.sources) expect(s.readAt).toBe(op.id === "getresponse.drafts.save" ? "2026-12-27" : "2026-12-19");
      expect(op.endpoint.docs).toMatch(/^https:\/\/(apireference|apidocs)\.getresponse\.com\//);
      expect(op.endpoint.url).toMatch(/^https:\/\/api\.getresponse\.com\/v3\//);
      if (op.isRead) expect(op.readKind).toBe(op.id === "getresponse.contacts.read" ? "contacts" : "history");
      else expect(op.actionKinds.length).toBeGreaterThan(0);
    }
    const send = GETRESPONSE_OPERATIONS.find((o) => o.id === "getresponse.newsletters.send")!;
    expect(send.actionKinds).toEqual(["newsletter", "return_campaign"]);
    expect(send.verification).toBe("private_evidence");
    expect(send.limits?.perDay).toBe(256);
    expect(GETRESPONSE_OPERATIONS.find((o) => o.id === "getresponse.contacts.import")!.actionKinds).toEqual(["internal"]);
    expect(HOSTS.getresponse).toBe("https://api.getresponse.com/v3");
  });
});

describe("GetResponse adapter: drafts for a person to send (D-113)", () => {
  const DRAFT = () => ({ subject: "What should you order next?", text: "Hello,\n\nhttps://legiit.com/command-center/start?ov_c=1", campaignIds: [listId], segment: { name: "Overvoid: Legiit buyers, no click since 2026-11-04", lastClickTo: "2026-11-04" } });
  it("makes the segment, saves the email as a draft on it and sends nothing", async () => {
    // Whatever the payload claims, the request says draft.
    const r = await exec("getresponse.drafts.save", { ...DRAFT(), type: "broadcast", sendOn: "2027-01-04T13:00:00Z" });
    expect(r.outcome).toBe("submitted");
    const seg = router.effects(HOST, "POST", "/search-contacts");
    expect(seg).toHaveLength(1);
    expect(seg[0]!.body).toMatchObject({ name: "Overvoid: Legiit buyers, no click since 2026-11-04", subscribersType: ["subscribed"], section: [{ campaignIdsList: [listId], conditions: [{ conditionType: "last_click_date", operatorType: "date_operator", operator: "date_to", value: "2026-11-04" }] }] });
    const posts = router.effects(HOST, "POST", "/newsletters");
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toMatchObject({ type: "draft", subject: "What should you order next?", campaign: { campaignId: listId }, fromField: { fromFieldId: fromId } });
    expect(posts[0]!.body.name).toMatch(/^Overvoid: What should you order next\? \([0-9a-f]{10}\)$/);
    expect(posts[0]!.body.sendSettings).toEqual({ timeTravel: "false", perfectTiming: "false", selectedSegments: [[...gr.segments.keys()][0]] });
    const n = [...gr.newsletters.values()][0]!;
    expect([n.type, n.stats.sent, n.sendMetrics.sent]).toEqual(["draft", 0, "0"]);
    expect(await reconcile("getresponse.drafts.save", r.outcome === "submitted" ? r.externalId : null, DRAFT())).toMatchObject({ state: "verified", evidence: { type: "draft" } });
  });
  it("never makes the same draft or segment twice, and finds a draft whose answer was lost", async () => {
    await exec("getresponse.drafts.save", DRAFT());
    await exec("getresponse.drafts.save", DRAFT());
    await exec("getresponse.drafts.save", { ...DRAFT(), subject: "Another email" }, "act-2");
    expect(router.effects(HOST, "POST", "/search-contacts")).toHaveLength(1);
    expect(router.effects(HOST, "POST", "/newsletters")).toHaveLength(2);
    expect((await reconcile("getresponse.drafts.save", null, DRAFT())).state).toBe("verified");
    expect((await reconcile("getresponse.drafts.save", null, DRAFT(), "act-9")).state).toBe("not_found");
  });
  it("saves the draft on the segment the person chose, as it is, and makes no other (D-115)", async () => {
    const own = gr.addSegment("Lapsed customers", ["a@example.test"], "LAPSED", [listId]);
    const mine = { subject: "What should you order next?", text: "Hello", segmentId: own };
    const r = await exec("getresponse.drafts.save", mine);
    expect(r.outcome).toBe("submitted");
    expect(router.effects(HOST, "POST", "/search-contacts")).toHaveLength(0);
    const body = router.effects(HOST, "POST", "/newsletters")[0]!.body;
    expect(body).toMatchObject({ type: "draft", campaign: { campaignId: listId } });
    expect(body.sendSettings).toEqual({ timeTravel: "false", perfectTiming: "false", selectedSegments: ["LAPSED"] });
    expect([...gr.newsletters.values()][0]!.stats.sent).toBe(0);
    expect(await exec("getresponse.drafts.save", { ...mine, segmentId: "GONE" }, "act-4")).toMatchObject({ outcome: "failed", failure: { class: "setup_required", message: expect.stringContaining("choose another") } });
  });
  it("saves the draft with nobody chosen where the person has not said who gets it (D-116)", async () => {
    const r = await exec("getresponse.drafts.save", { subject: "What should you order next?", text: "Hello", choose: true });
    expect(r.outcome).toBe("submitted");
    const body = router.effects(HOST, "POST", "/newsletters")[0]!.body;
    expect(body).toMatchObject({ type: "draft", name: expect.stringMatching(/^Overvoid \(choose who gets it\): What should you order next\?/), campaign: { campaignId: listId } });
    expect(body.sendSettings).toEqual({ timeTravel: "false", perfectTiming: "false" });
    const n = [...gr.newsletters.values()][0]!;
    expect([n.type, n.stats.sent, n.sendMetrics.total]).toEqual(["draft", 0, "0"]);
    expect(await reconcile("getresponse.drafts.save", null, { subject: "What should you order next?", text: "Hello", choose: true })).toMatchObject({ state: "verified" });
    // With several lists, only the one GetResponse marks as the default may hold it; none is guessed.
    gr.addCampaign("Another list");
    const again = { subject: "Second email", text: "Hello", choose: true };
    expect(await exec("getresponse.drafts.save", again, "act-5")).toMatchObject({ outcome: "failed", failure: { class: "setup_required", message: expect.stringContaining("no default list") } });
    const main = gr.addCampaign("Main list", { isDefault: true });
    expect((await exec("getresponse.drafts.save", again, "act-6")).outcome).toBe("submitted");
    expect(router.effects(HOST, "POST", "/newsletters").at(-1)!.body.campaign).toEqual({ campaignId: main });
  });
  it("uses the lists where no segment is asked for, and saves nothing without a list", async () => {
    const { segment: _s, ...plain } = DRAFT();
    await exec("getresponse.drafts.save", plain);
    expect(router.effects(HOST, "POST", "/newsletters")[0]!.body.sendSettings).toMatchObject({ selectedCampaigns: [listId] });
    expect(await exec("getresponse.drafts.save", { ...plain, campaignIds: [] }, "act-3")).toMatchObject({ outcome: "failed", failure: { class: "setup_required" } });
  });
});

describe("GetResponse adapter: newsletters", () => {
  it("creates one newsletter with the exact documented body and verifies it from send records", async () => {
    const r = await exec("getresponse.newsletters.send", PAYLOAD());
    expect(r.outcome).toBe("submitted");
    const posts = router.effects(HOST, "POST", "/newsletters");
    expect(posts).toHaveLength(1);
    const body = posts[0]!.body;
    expect(body.name).toMatch(/^ov-[0-9a-f]{40}$/);
    expect(body).toMatchObject({
      type: "broadcast",
      subject: "Five services buyers booked this week",
      fromField: { fromFieldId: fromId },
      campaign: { campaignId: listId },
      flags: ["clicktrack"],
      trackOpens: "true",
      sendSettings: { selectedCampaigns: [listId], timeTravel: "false", perfectTiming: "false" },
    });
    expect(body.sendSettings.sendOn).toBeUndefined();
    expect(body.content.plain).toBe(PAYLOAD().text);
    expect(body.content.html).toContain('<a href="https://legiit.com/categories/seo?ov_c=1">https://legiit.com/categories/seo?ov_c=1</a>.');
    expect(router.ledger.find((e) => e.method === "POST")!.query).toEqual({});
    const id = r.outcome === "submitted" ? r.externalId : "";
    const v = await reconcile("getresponse.newsletters.send", id, {});
    expect(v.state).toBe("verified");
    if (v.state === "verified") expect(v.evidence).toMatchObject({ sent: 3, delivered: 3, total: 3 });
  });

  it("escapes plain text when building HTML", async () => {
    await exec("getresponse.newsletters.send", { ...PAYLOAD(), text: 'Price <b>"cheap"</b> & fast' });
    const html = router.effects(HOST, "POST", "/newsletters")[0]!.body.content.html as string;
    expect(html).toContain("Price &lt;b&gt;&quot;cheap&quot;&lt;/b&gt; &amp; fast");
    expect(html).not.toContain("<b>");
  });

  it("a timeout after the create took effect is unknown; reconcile finds the one newsletter by its embedded name", async () => {
    router.inject({ host: HOST, method: "POST", path: "/newsletters", kind: "timeout_after_success" });
    const r = await exec("getresponse.newsletters.send", PAYLOAD());
    expect(r.outcome).toBe("unknown");
    const v = await reconcile("getresponse.newsletters.send", null, PAYLOAD());
    expect(v.state).toBe("verified");
    expect(router.effects(HOST, "POST", "/newsletters")).toHaveLength(1);
  });

  it("never creates twice: a second execute with the same action key finds the earlier newsletter", async () => {
    router.inject({ host: HOST, method: "POST", path: "/newsletters", kind: "timeout_after_success" });
    await exec("getresponse.newsletters.send", PAYLOAD(), "dup");
    const again = await exec("getresponse.newsletters.send", PAYLOAD(), "dup");
    expect(again.outcome).toBe("submitted");
    expect(router.effects(HOST, "POST", "/newsletters")).toHaveLength(1);
    expect(gr.newsletters.size).toBe(1);
  });

  it("a 5xx on create is unknown; when nothing was created reconcile reports not_found", async () => {
    router.inject({ host: HOST, method: "POST", path: "/newsletters", kind: "status", status: 503, body: { httpStatus: 503, code: 1019, message: "maintenance" } });
    const r = await exec("getresponse.newsletters.send", PAYLOAD());
    expect(r.outcome).toBe("unknown");
    const v = await reconcile("getresponse.newsletters.send", null, PAYLOAD());
    expect(v.state).toBe("not_found");
  });

  it("a queued newsletter is submitted (provider confirmed), then verified once it has sent", async () => {
    gr.sendMode = "queued";
    const r = await exec("getresponse.newsletters.send", PAYLOAD());
    const id = r.outcome === "submitted" ? r.externalId : "";
    const v1 = await reconcile("getresponse.newsletters.send", id, {});
    expect(v1.state).toBe("submitted");
    expect((v1.evidence as any).externalId).toBe(id);
    gr.finishSending(id);
    expect((await reconcile("getresponse.newsletters.send", id, {})).state).toBe("verified");
  });

  it("a newsletter that finished with no recipients is failed, never verified", async () => {
    const empty = gr.addCampaign("Empty list");
    const r = await exec("getresponse.newsletters.send", { ...PAYLOAD(), segment: `list:${empty}` });
    const v = await reconcile("getresponse.newsletters.send", r.outcome === "submitted" ? r.externalId : null, {});
    expect(v.state).toBe("failed");
  });

  it("maps segments to documented ids: list name, segment:<id>, and refuses an unmapped segment before any write", async () => {
    const seg = gr.addSegment("Returning buyers", ["a@example.test"]);
    await exec("getresponse.newsletters.send", { ...PAYLOAD(), segment: `segment:${seg}`, campaignId: listId }, "k-seg");
    expect(router.effects(HOST, "POST", "/newsletters")[0]!.body.sendSettings).toMatchObject({ selectedSegments: [seg] });
    expect(router.effects(HOST, "POST", "/newsletters")[0]!.body.sendSettings.selectedCampaigns).toBeUndefined();

    const byName = await exec("getresponse.newsletters.send", { ...PAYLOAD(), segment: "Returning buyers", campaignId: listId }, "k-name");
    expect(byName.outcome).toBe("submitted");
    expect(router.effects(HOST, "POST", "/newsletters")[1]!.body.sendSettings).toMatchObject({ selectedSegments: [seg] });

    const before = router.effects(HOST, "POST").length;
    const r = await exec("getresponse.newsletters.send", { ...PAYLOAD(), segment: "all" }, "k-all");
    expect(r.outcome === "failed" && r.failure.class).toBe("setup_required");
    const segOnly = await exec("getresponse.newsletters.send", { ...PAYLOAD(), segment: `segment:${seg}` }, "k-seg-only");
    expect(segOnly.outcome === "failed" && segOnly.failure.class).toBe("setup_required");
    expect(router.effects(HOST, "POST")).toHaveLength(before);
  });

  it("sends from the account's default From address where none is recorded (D-108)", async () => {
    gr.addFromField("other@example.test", "Other");
    const r = await exec("getresponse.newsletters.send", { ...PAYLOAD(), fromFieldId: undefined });
    expect(r.outcome).toBe("submitted");
    expect(router.effects(HOST, "POST", "/newsletters")[0]!.body.fromField).toEqual({ fromFieldId: fromId });
  });

  it("refuses without any From address, a valid subject or text, and creates nothing", async () => {
    gr.fromFields.clear();
    const a = await exec("getresponse.newsletters.send", { ...PAYLOAD(), fromFieldId: undefined });
    expect(a.outcome === "failed" && a.failure.class).toBe("setup_required");
    const b = await exec("getresponse.newsletters.send", { ...PAYLOAD(), subject: "x" });
    expect(b.outcome === "failed" && b.failure.class).toBe("content_defect");
    const c = await exec("getresponse.newsletters.send", { ...PAYLOAD(), text: "  " });
    expect(c.outcome === "failed" && c.failure.class).toBe("content_defect");
    expect(router.ledger.filter((e) => e.method !== "GET")).toEqual([]);
  });

  it("a missing credential fails before any call", async () => {
    creds["acct-gr"] = null;
    const r = await exec("getresponse.newsletters.send", PAYLOAD());
    expect(r.outcome === "failed" && r.failure.class).toBe("missing_credential");
    expect(router.ledger).toHaveLength(0);
  });

  it("maps 429 (code 1015, timeToReset), 401 (code 1014, expired key) and a missing resource (code 1001)", async () => {
    router.inject({ host: HOST, method: "POST", path: "/newsletters", kind: "status", status: 429, headers: { "x-ratelimit-reset": "100 seconds" }, body: { httpStatus: 429, code: 1015, codeDescription: "Too many request to API, quota reached", message: "You have reached your requests limit", context: { currentLimit: 30000, timeToReset: "100 seconds" }, uuid: "u" } });
    const a = await exec("getresponse.newsletters.send", PAYLOAD(), "k1");
    expect(a.outcome === "failed" && a.failure.class).toBe("rate_limited");
    expect(a.outcome === "failed" && a.failure.retryAfterSeconds).toBe(100);

    const b = await exec("getresponse.newsletters.send", { ...PAYLOAD(), fromFieldId: "F-missing" }, "k2");
    expect(b.outcome === "failed" && b.failure.class).toBe("setup_required");

    creds["acct-gr"] = "expired-key";
    const c = await exec("getresponse.newsletters.send", PAYLOAD(), "k3");
    expect(c.outcome === "failed" && c.failure.class).toBe("auth_expired");
    expect(c.outcome === "failed" && c.failure.message).toMatch(/90 days/);
    expect(router.effects(HOST, "POST")).toHaveLength(0);
  });

  it("the emulator's own throttling is read from the documented header and body", async () => {
    gr.rateLimit.perWindow = 2;
    const r = await exec("getresponse.newsletters.send", PAYLOAD());
    expect(r.outcome === "failed" && r.failure.class).toBe("rate_limited");
    expect(r.outcome === "failed" && (r.failure.retryAfterSeconds ?? 0) > 0).toBe(true);
  });

  it("sends the X-Domain header for a GetResponse MAX account", async () => {
    creds["acct-gr:x-domain"] = "https://example.test/";
    // The router ledger keeps no headers, so check through a recording fetch.
    const seen: string[] = [];
    const rec: ProviderContext = { ...ctx, fetch: async (u, init) => (seen.push(new Headers(init?.headers).get("x-domain") ?? ""), router.fetch(u, init)) };
    await getresponseAdapter.probe!(rec, { operation: "getresponse.newsletters.send", accountId: "acct-gr", externalAccountId: "acct-1" });
    expect(seen).toEqual(["example.test"]);
  });
});

describe("GetResponse adapter: list membership and per-contact selection", () => {
  const readAll = async () => {
    const items: DiscoveryItem[] = [];
    let cursor: Record<string, unknown> = {};
    for (let i = 0; i < 10 && !cursor.done; i++) {
      const r = await getresponseAdapter.read!(ctx, { operation: "getresponse.contacts.read", accountId: "acct-gr", externalAccountId: "acct-1", cursor, params: {} });
      items.push(...(r.items as DiscoveryItem[]));
      cursor = r.cursor;
    }
    return { items, cursor };
  };

  it("reads every contact on every list with its list and join date, oldest first, until done", async () => {
    const other = gr.addCampaign("Legiit customers");
    gr.addContacts(other, ["A@Example.test", "d@example.test"]);
    const { items, cursor } = await readAll();
    expect(cursor).toEqual({ done: true });
    expect(items.map((i) => `${i.meta?.email}@${i.meta?.listRef}`)).toEqual([...["a", "b", "c"].map((x) => `${x}@example.test@campaign:${listId}`), `a@example.test@campaign:${other}`, `d@example.test@campaign:${other}`]);
    expect(items.every((i) => i.kind === "contact" && typeof i.meta?.joinedAt === "string")).toBe(true);
    const q = router.ledger.find((e) => e.method === "GET" && e.path.endsWith("/contacts"))!.query;
    expect(q).toMatchObject({ "sort[createdOn]": "ASC", perPage: "1000", page: "1" });
    expect(router.ledger.some((e) => e.method !== "GET")).toBe(false);
  });

  it("sends only to the chosen contacts, narrowed together with the list (AND logic)", async () => {
    const r0 = await readAll();
    const chosen = r0.items.filter((i) => i.meta?.email !== "b@example.test").map((i) => i.externalId);
    const r = await exec("getresponse.newsletters.send", { ...PAYLOAD(), campaignIds: [listId], contactIds: chosen });
    expect(r.outcome).toBe("submitted");
    const body = router.effects(HOST, "POST", "/newsletters")[0]!.body;
    expect(body.sendSettings).toMatchObject({ selectedCampaigns: [listId], selectedContacts: chosen });
    const v = await reconcile("getresponse.newsletters.send", r.outcome === "submitted" ? r.externalId : "", {});
    if (v.state === "verified") expect(v.evidence).toMatchObject({ sent: 2, total: 2 });
    else throw new Error(`expected verified, got ${v.state}`);
  });

  it("refuses an issue with no chosen recipient before any write", async () => {
    const r = await exec("getresponse.newsletters.send", { ...PAYLOAD(), campaignIds: [listId], contactIds: [] });
    expect(r).toMatchObject({ outcome: "failed", failure: { class: "content_defect" } });
    expect(router.effects(HOST, "POST", "/newsletters")).toHaveLength(0);
  });
});

describe("GetResponse adapter: contact imports never change the plan", () => {
  const contacts = (n: number) => Array.from({ length: n }, (_, i) => ({ email: `new${i}@example.test`, name: `New ${i}` }));

  it("imports within the plan's list size with the documented body", async () => {
    gr.billing.listSize = "10";
    const r = await exec("getresponse.contacts.import", { campaignId: listId, contacts: contacts(2) });
    expect(r.outcome).toBe("submitted");
    const posts = router.effects(HOST, "POST", "/imports");
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toEqual({ campaignId: listId, fieldMapping: ["email", "name"], contacts: [["new0@example.test", "New 0"], ["new1@example.test", "New 1"]] });
    const reads = router.ledger.filter((e) => e.method === "GET").map((e) => e.path);
    expect(reads).toEqual(["/accounts/billing", "/contacts"]);
    const v = await reconcile("getresponse.contacts.import", r.outcome === "submitted" ? r.externalId : null, {});
    expect(v.state).toBe("verified");
  });

  it("refuses an import that would cross the plan's list size, without calling the import", async () => {
    gr.billing.listSize = "4";
    const r = await exec("getresponse.contacts.import", { campaignId: listId, contacts: contacts(2) });
    expect(r.outcome).toBe("failed");
    if (r.outcome === "failed") {
      expect(r.failure.class).toBe("plan_limit");
      expect(r.failure.message).toBe(PLAN_CHANGE_MESSAGE);
      expect(r.failure.message).toBe("would change the provider plan; plan changes are the owner's, outside Overvoid");
    }
    expect(router.ledger.filter((e) => e.path === "/imports")).toHaveLength(0);
    expect(gr.billingEvents).toHaveLength(0);
    expect(gr.contacts).toHaveLength(3);
  });

  it("refuses when the plan's list size cannot be read", async () => {
    gr.billing.listSize = "";
    const r = await exec("getresponse.contacts.import", { campaignId: listId, contacts: contacts(1) });
    expect(r.outcome === "failed" && r.failure.class).toBe("plan_limit");
    expect(router.ledger.filter((e) => e.path === "/imports")).toHaveLength(0);
  });

  it("maps the provider's contact-limit error (code 1027) to plan_limit", async () => {
    router.inject({ host: HOST, method: "POST", path: "/imports", kind: "status", status: 400, body: { httpStatus: 400, code: 1027, codeDescription: "Failed to add contacts; limit reached", message: "limit reached", context: {}, uuid: "u" } });
    const r = await exec("getresponse.contacts.import", { campaignId: listId, contacts: contacts(1) });
    expect(r.outcome === "failed" && r.failure.class).toBe("plan_limit");
  });

  it("a lost import response is unknown; reconcile finds the single matching import", async () => {
    router.inject({ host: HOST, method: "POST", path: "/imports", kind: "timeout_after_success" });
    const payload = { campaignId: listId, contacts: contacts(3) };
    const r = await exec("getresponse.contacts.import", payload);
    expect(r.outcome).toBe("unknown");
    const v = await reconcile("getresponse.contacts.import", null, payload);
    expect(v.state).toBe("verified");
    expect(router.effects(HOST, "POST", "/imports")).toHaveLength(1);
  });
});

describe("GetResponse adapter: history read and metrics", () => {
  it("reads newsletter history with per-issue statistics, newest first, within the requested window", async () => {
    for (let i = 0; i < 3; i++) {
      now = new Date(Date.UTC(2026, 11, 1 + i * 10, 9));
      const r = await exec("getresponse.newsletters.send", { ...PAYLOAD(), subject: `Issue ${i}` }, `h${i}`);
      if (r.outcome === "submitted") gr.setStats(r.externalId, { uniqueOpened: 2, uniqueClicked: 1 + i, totalClicked: 4, bounced: 0, complaints: 0, unsubscribed: i });
    }
    now = new Date("2027-01-04T12:00:00Z");
    const r = await getresponseAdapter.read!(ctx, { operation: "getresponse.segments.read", accountId: "acct-gr", externalAccountId: "acct-1", cursor: {}, params: { since: "2026-12-05T00:00:00Z" } });
    const items = r.items as DiscoveryItem[];
    expect(items.map((i) => i.text)).toEqual(["Issue 2", "Issue 1"]);
    const first = items[0]!;
    expect(first.kind).toBe("campaign");
    expect(first.url).toBe(`getresponse:newsletter/${first.externalId}`);
    expect(first.observedAt).toBe("2026-12-21T09:00:00.000Z");
    expect(first.metrics).toMatchObject({ sent: 3, delivered: 3, opens: 2, unique_clicks: 3, unsubscribes: 2 });
    const list = router.ledger.find((e) => e.path === "/newsletters" && e.method === "GET" && e.query["query[type]"] !== undefined)!;
    expect(list.query).toMatchObject({ "query[type]": "broadcast", "query[sendOn][from]": "2026-12-05", "sort[sendOn]": "DESC" });
  });

  it("a history read failure throws with its failure class", async () => {
    router.inject({ host: HOST, path: "/newsletters", kind: "status", status: 503 });
    await expect(getresponseAdapter.read!(ctx, { operation: "getresponse.segments.read", accountId: "acct-gr", externalAccountId: "acct-1", cursor: {}, params: {} })).rejects.toMatchObject({ failure: { class: "transient" } });
  });

  it("reports per-newsletter metrics; an unknown newsletter is null, never zero", async () => {
    const r = await exec("getresponse.newsletters.send", PAYLOAD());
    const id = r.outcome === "submitted" ? r.externalId : "";
    gr.setStats(id, { uniqueOpened: 2, uniqueClicked: 1, totalClicked: 3, bounced: 1, complaints: 0, unsubscribed: 1 });
    gr.finishSending(id, { delivered: 2 });
    const m = await getresponseAdapter.metrics!(ctx, { operation: "getresponse.newsletters.send", accountId: "acct-gr", externalAccountId: "acct-1", externalIds: [id, "N-missing"] });
    const get = (x: string, metric: string) => m.items.find((i) => i.externalId === x && i.metric === metric)?.value;
    expect(get(id, "sent")).toBe(3);
    expect(get(id, "delivered")).toBe(2);
    expect(get(id, "opens")).toBe(2);
    expect(get(id, "unique_clicks")).toBe(1);
    expect(get(id, "bounces")).toBe(1);
    expect(get(id, "complaints")).toBe(0);
    expect(get(id, "unsubscribes")).toBe(1);
    expect(get("N-missing", "sent")).toBeNull();
    expect(get("N-missing", "opens")).toBeNull();
  });

  it("statistics not yet reported stay null", async () => {
    gr.sendMode = "queued";
    const r = await exec("getresponse.newsletters.send", PAYLOAD());
    const id = r.outcome === "submitted" ? r.externalId : "";
    const m = await getresponseAdapter.metrics!(ctx, { operation: "getresponse.newsletters.send", accountId: "acct-gr", externalAccountId: "acct-1", externalIds: [id] });
    expect(m.items.find((i) => i.metric === "opens")!.value).toBeNull();
    expect(m.items.find((i) => i.metric === "sent")!.value).toBe(0);
  });
});

describe("GetResponse adapter: probe", () => {
  it("is read-only", async () => {
    const a = await getresponseAdapter.probe!(ctx, { operation: "getresponse.newsletters.send", accountId: "acct-gr", externalAccountId: "acct-1" });
    const b = await getresponseAdapter.probe!(ctx, { operation: "getresponse.contacts.import", accountId: "acct-gr", externalAccountId: "acct-1" });
    expect(a.ok && b.ok).toBe(true);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
  });
});

describe("GetResponse adapter: the account's lists", () => {
  it("gives each list's id and name, reads no contact and says when the key is missing", async () => {
    gr.addCampaign("Agencies");
    expect((await emailLists(ctx, "acct-gr")).map((l) => l.name).filter((n) => ["Agencies", "Legiit buyers"].includes(n))).toEqual(["Agencies", "Legiit buyers"]);
    expect(router.ledger.every((e) => e.method === "GET" && !e.path.includes("contacts"))).toBe(true);
    await expect(emailLists(ctx, "nobody")).rejects.toThrow(/no credential/);
  });
});
