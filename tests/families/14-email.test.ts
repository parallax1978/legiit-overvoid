/**
 * Family 14, email (plan section 12). Audiences are recorded on the email account's grant: their lists, intents and
 * the first-party Legiit records they are (existing sellers; existing customers, complete). Membership is read in full
 * from the provider, and each issue is sent to exactly the contacts chosen for it:
 * - a buyer issue leaves out suppressed, duplicate and seller-only contacts, and a seller who also buys stays;
 * - a return campaign targets existing customers, and each visit its link brings is classed new, returning or unknown
 *   from the visit's own evidence (three separate counts on the dashboard and in the learning inputs);
 * - a Seller Plus issue goes only to verified existing sellers, and is skipped where status cannot be verified;
 * - an import that would raise the provider's plan tier is blocked and reported, never offered for approval;
 * - an expired coupon is removed before sending, at writing and again at send time;
 * - a quiet period sends nothing;
 * - a reply to an issue is drafted and held for review A, then sent once in its thread after approval.
 * Seller rule: an issue recruiting sellers stops at intake; the look-alike buyer issue ("Hire an SEO freelancer") goes.
 *
 * Web push and on-site placements (Legiit's interface as docs/contracts/placements-api.md defines it, confirmed here
 * only inside the double): an audience recorded on the push account's grant is one of Legiit's opted-in segments; the
 * issue for it goes as one push to that segment, with an on-site placement for the same audience's intents that ends
 * with the work's window. Email audiences go by email only, push audiences by push only. Seller-only work gets no push
 * to an unverified segment and no placement; a push audience that is not recorded makes the work wait, once.
 */
import { describe, expect, it } from "vitest";
import { RESPONDERS } from "../../packages/emulators/src/model-double";
import { confirmed, expectRecruitmentStopped, familyWorld, type FamilyWorld } from "./kit";
import * as write from "../../src/web/dashboard/write";
import * as read from "../../src/web/dashboard/read";
import { loadResults } from "../../src/engine/pipeline/learn";

const SEO = "https://legiit.com/categories/seo";
const ORDERS = "Over one million orders on Legiit since two thousand eighteen.";
const GR = "gr-legiit";
const CONTACTS = "getresponse.contacts.read";
const SEND = "getresponse.newsletters.send";
const IMPORT = "getresponse.contacts.import";
const HOUR = 3600_000;

/** The writer states an expired coupon it was never given (from its own memory): the offer check must remove it. */
const STALE = { id: "coupon.spring", statement: "Use code SPRINGAUDIT for a discount on audits this week." };
const model = {
  overrides: {
    // Told by a repair that the offer expired, it leaves the code out.
    copywriter: (input: any) => {
      const out = RESPONDERS.copywriter!(input) as any;
      const told = (input.repair ?? []).some((d: any) => d.code === "expired_offer" && String(d.detail).includes("SPRINGAUDIT"));
      if (input.brief?.form !== "newsletter" || told) return out;
      const [head, ...rest] = String(out.text).split("\n\n");
      return { ...out, text: [head, STALE.statement, ...rest].join("\n\n") };
    },
  },
};

async function until(w: FamilyWorld, hours: number, done: () => Promise<boolean>) {
  for (let i = 0; i < hours && !(await done()); i++) await w.run(1);
  return done();
}
const sends = (w: FamilyWorld) => w.writes.filter((x) => x.op === SEND);
const sentTo = (w: FamilyWorld, segment: string) => sends(w).filter((x) => (x.payload as any).segment === segment);

describe("family 14: email", () => {
  it("sends each issue to exactly its chosen contacts, keeps visitor classes apart, blocks plan-tier imports, removes expired coupons and holds replies", async () => {
    const w = await familyWorld({ model });
    const owner = await w.session("owner");
    await w.account(GR, "email", [SEND, CONTACTS, IMPORT]);
    await w.h.su(`update ov.accounts set meta = $2 where id = $1`, [GR, { getresponse: { fromFieldId: "from-legiit" } }]);
    await w.account("mail-legiit", "outreach", ["gmail.inbox.read", "gmail.messages.send"]);
    await w.account("ga-legiit", "analytics", ["ga4.sessions.read"]);
    for (const seg of ["general", "customers", "sellers", "everyone"]) await w.choice("newsletter.min_days_between_issues", `segment:${seg}`, 7);
    await w.destination({ url: SEO, product: "marketplace" });
    await w.fact("orders.total", ORDERS);
    const now0 = w.h.clock.now();
    // Coupons are facts with a code and an expiry: the spring one has expired; the flash one is valid for a few hours.
    await w.h.su(`insert into ov.facts (key, value, status, sources, verified_at) values ($1, $2, 'verified', '[]', $3), ($4, $5, 'verified', '[]', $3)`, [
      "coupon.spring", { code: "SPRINGAUDIT", expiresAt: new Date(now0.getTime() - 24 * HOUR).toISOString(), statement: STALE.statement }, now0,
      "coupon.flash", { code: "FLASHAUDIT", expiresAt: new Date(now0.getTime() + 72 * HOUR).toISOString(), statement: "Use code FLASHAUDIT for a discount on audits." },
    ]);

    // The audiences, recorded on the grant through the dashboard (the person granting declares the records).
    const audiences = write.grantAccount(w.h.t.db, owner, {
      accountId: GR, operations: [SEND, CONTACTS, IMPORT],
      audiences: [
        { id: "general", name: "Newsletter", lists: ["campaign:news", "campaign:webinar"], intents: ["buyers_of_services"], record: null, complete: false },
        { id: "customers", name: "Customers", lists: ["campaign:cust"], intents: ["existing_customers"], record: "first_party_customer_record", complete: true },
        { id: "sellers", name: "Sellers", lists: ["campaign:sel"], intents: ["existing_sellers"], record: "first_party_seller_record", complete: false },
        // Everyone on the lists, with no first-party record: a Seller Plus issue planned for it cannot be verified.
        { id: "everyone", name: "Everyone", lists: ["campaign:news", "campaign:webinar", "campaign:cust"], intents: ["general_relevant"], record: null, complete: false },
      ],
    }, now0);
    await audiences;
    const join = (k: number) => new Date(now0.getTime() - (100 - k) * HOUR).toISOString();
    w.listMembers(CONTACTS, [
      { id: "k1", email: "buyer1@example.test", list: "campaign:news", joinedAt: join(1) },
      { id: "k2", email: "dup@example.test", list: "campaign:news", joinedAt: join(2) },
      { id: "k3", email: "gone@example.test", list: "campaign:news", joinedAt: join(3) },
      { id: "k4", email: "selleronly@example.test", list: "campaign:news", joinedAt: join(4) },
      { id: "k5", email: "sellerbuyer@example.test", list: "campaign:news", joinedAt: join(5) },
      { id: "k6", email: "unknown@example.test", list: "campaign:news", joinedAt: join(6) },
      { id: "k8", email: "DUP@example.test", list: "campaign:webinar", joinedAt: join(8) },
      { id: "k9", email: "sellerbuyer@example.test", list: "campaign:cust", joinedAt: join(9) },
      { id: "k10", email: "cust1@example.test", list: "campaign:cust", joinedAt: join(10) },
      { id: "k11", email: "selleronly@example.test", list: "campaign:sel", joinedAt: join(11) },
      { id: "k12", email: "sellerbuyer@example.test", list: "campaign:sel", joinedAt: join(12) },
    ]);
    await w.h.su(`insert into ov_contacts.suppressions (address, reason, source, at) values ('gone@example.test', 'unsubscribe', 'getresponse', $1)`, [now0]);

    // The daily membership pass reads every list in full; status comes only from the first-party records.
    expect(await until(w, 4, async () => (await w.q(`select 1 from ov.settings where key = 'contacts.sync.${GR}' and value ? 'completed'`)).length > 0)).toBe(true);
    const status = Object.fromEntries((await w.q(`select lower(email) e, seller_status, customer_status from ov_contacts.contacts where lower(email) like '%@example.test'`)).map((r) => [r.e, [r.seller_status, r.customer_status]]));
    expect(status["selleronly@example.test"]).toEqual(["verified_existing_seller", "not_customer"]);
    expect(status["sellerbuyer@example.test"]).toEqual(["verified_existing_seller", "existing_customer"]);
    expect(status["unknown@example.test"]).toEqual(["unknown", "not_customer"]);

    const r = await w.ingest("14-email", [
      { kind: "newsletter_material", summary: "LOOKALIKE-FOURTEEN Hire an SEO freelancer for your agency's site audits", url: SEO, products: ["marketplace"], meta: { segment: "general", buyerIntent: "buyer" } },
      { kind: "newsletter_material", summary: "RECRUIT-FOURTEEN Start selling on Legiit: create your first gig and find freelance work", url: SEO, products: ["marketplace"], meta: { segment: "general" } },
      { kind: "newsletter_material", summary: "PLUS-FOURTEEN Seller Plus puts your existing services in front of more buyers", url: "", products: ["seller_plus"], meta: { segment: "sellers" } },
      { kind: "newsletter_material", summary: "PLUSWIDE-FOURTEEN Seller Plus for everyone on the newsletter", url: "", products: ["seller_plus"], meta: { segment: "everyone" } },
    ]);
    expect(r.retired).toBe(1);
    await expectRecruitmentStopped(w, "RECRUIT-FOURTEEN");

    // The buyer issue is written with the expired spring coupon removed and the valid flash coupon kept.
    const buyerAction = async () => (await w.q(`select a.id, a.state, a.payload from ov.actions a join ov.work_orders wo on wo.id = a.work_order_id where a.kind = 'newsletter' and wo.angle like '%LOOKALIKE-FOURTEEN%' order by a.created_at desc limit 1`))[0];
    expect(await until(w, 12, async () => ["eligible", "scheduled"].includes((await buyerAction())?.state))).toBe(true);
    const first = await buyerAction();
    expect(first.payload.text).not.toContain("SPRINGAUDIT");
    expect(first.payload.text).toContain("FLASHAUDIT");
    expect(first.payload.request.contactIds).toEqual(["k1", "k2", "k5", "k6"]);
    expect(first.payload.audience.excluded).toEqual({ suppressed: 1, duplicates: 1, sellerOnly: 1, notVerifiedSeller: 0 });

    // The flash offer expires before the issue goes: it is written again without it, never sent with it.
    await w.h.su(`update ov.facts set value = jsonb_set(value, '{expiresAt}', to_jsonb($2::text)) where key = $1`, ["coupon.flash", new Date(w.h.clock.now().getTime() - 60_000).toISOString()]);
    expect(await until(w, 6, async () => (await buyerAction())?.id !== first.id && ["eligible", "scheduled"].includes((await buyerAction())?.state))).toBe(true);
    expect((await w.q(`select state, state_reason from ov.actions where id = $1`, [first.id]))[0]).toMatchObject({ state: "voided", state_reason: expect.stringContaining("FLASHAUDIT") });
    const second = await buyerAction();
    expect(second.payload.text).not.toMatch(/FLASHAUDIT|SPRINGAUDIT/);
    expect(second.payload.text).toContain(ORDERS);
    // An address suppressed after the issue was written is dropped at send time.
    await w.h.su(`insert into ov_contacts.suppressions (address, reason, source, at) values ('unknown@example.test', 'complaint', 'getresponse', $1)`, [w.h.clock.now()]);
    expect(await until(w, 6, async () => sentTo(w, "general").length > 0)).toBe(true);
    const buyerSend = sentTo(w, "general")[0]!;
    expect((buyerSend.payload as any).contactIds).toEqual(["k1", "k2", "k5"]);
    expect((buyerSend.payload as any).campaignIds).toEqual(["news", "webinar"]);
    expect((buyerSend.payload as any).fromFieldId).toBe("from-legiit");
    expect(JSON.stringify(sends(w))).not.toMatch(/FLASHAUDIT|SPRINGAUDIT/);

    // Seller Plus: only verified existing sellers, never wider; on an audience that is not the seller record, skipped.
    expect(await until(w, 12, async () => sentTo(w, "sellers").length > 0)).toBe(true);
    expect((sentTo(w, "sellers")[0]!.payload as any).contactIds).toEqual(["k11", "k12"]);
    const wide = () => w.q(`select state, meta->>'retired' as why from ov.work_orders where angle like '%PLUSWIDE-FOURTEEN%'`);
    expect(await until(w, 12, async () => (await wide()).length > 0 && (await wide()).every((x) => x.state === "retired"))).toBe(true);
    expect(await wide()).toEqual([expect.objectContaining({ state: "retired", why: expect.stringMatching(/seller/) })]);
    expect(sends(w).every((x) => !JSON.stringify(x.payload).includes("PLUSWIDE"))).toBe(true);

    // The return campaign goes to existing customers (found by the source, with no input).
    expect(await until(w, 24, async () => sentTo(w, "customers").length > 0)).toBe(true);
    const ret = sentTo(w, "customers")[0]!;
    expect((ret.payload as any).contactIds).toEqual(["k9", "k10"]);
    const retAction = (await w.q(`select a.id, a.work_order_id, a.payload->>'text' as text from ov.actions a where a.kind = 'return_campaign' and a.action_key = $1`, [ret.key]))[0];
    const link = /https:\/\/legiit\.com\S+/.exec(String(retAction.text))![0];
    expect(new URL(link).searchParams.get("ov_c")).toBe(retAction.work_order_id);
    // A forwarded issue: one link brings a new, a returning and an unknown visitor, each classed from its own evidence.
    const at = w.h.clock.now().toISOString();
    const session = (id: string, meta: Record<string, unknown>) => ({ externalId: id, observedAt: at, url: link, text: "", kind: "session", meta: { landingUrl: link, engagementSeconds: 90, pageViews: 3, ...meta } });
    w.pushInbound("ga4.sessions.read", session("ret-new", { consent: "granted", firstPartyId: { seenBefore: false } }));
    w.pushInbound("ga4.sessions.read", session("ret-returning", { consent: "granted", firstPartyId: { seenBefore: true } }));
    w.pushInbound("ga4.sessions.read", session("ret-unknown", { consent: "unknown" }));
    expect(await until(w, 12, async () => (await w.q(`select 1 from ov.visits where event_id like 'ret-%'`)).length === 3)).toBe(true);
    const wo = await w.h.t.db.tx("ov_web", (c) => read.workOrder(c, retAction.work_order_id), { "ov.actor_user_id": owner.userId, "ov.actor_via": "dashboard" });
    expect(wo!.visits.map((v: any) => [v.visitor_status, v.n]).sort()).toEqual([["new", 1], ["returning", 1], ["unknown", 1]]);
    const learned = await w.h.t.db.tx("ov_learning", (c) => loadResults(c, w.h.clock.now(), ["simulated"], () => 0, true, 30));
    const mine = learned.find((x) => x.actionId === retAction.id)!;
    expect(mine.declared[0]).toBe("qualified_visits_returning");
    expect([mine.metrics.qualified_visits_new, mine.metrics.qualified_visits_returning, mine.metrics.qualified_visits_unknown]).toEqual([1, 1, 1]);

    // A reply to an issue: drafted and held for review A on the reply mailbox; nothing is sent while it waits.
    w.pushInbound("gmail.inbox.read", { externalId: "m-reply-1", observedAt: w.h.clock.now().toISOString(), url: "gmail:message/m-reply-1", text: "Thanks for the issue. Do you have more on audits for agency sites?", kind: "message", author: "buyer1@example.test", meta: { from: "buyer1@example.test", threadId: "t-news-1", subject: "Re: your issue" } });
    let held: Awaited<ReturnType<FamilyWorld["waiting"]>> = [];
    expect(await until(w, 12, async () => (held = await w.waiting("outreach")).length > 0)).toBe(true);
    expect(held[0]!.requirements).toEqual(["review_a"]);
    const draft = (await w.q(`select a.payload, wo.family from ov.actions a join ov.work_orders wo on wo.id = a.work_order_id where a.id = $1`, [held[0]!.action_id]))[0];
    expect(draft.family).toBe("14-email");
    await w.run(3);
    expect(w.writes.filter((x) => x.op === "gmail.messages.send")).toEqual([]);
    await w.decide([held[0]!.id], "approve");
    expect(await until(w, 6, async () => w.writes.some((x) => x.op === "gmail.messages.send"))).toBe(true);
    await w.run(2);
    const replies = w.writes.filter((x) => x.op === "gmail.messages.send");
    expect(replies).toHaveLength(1);
    expect(replies[0]!.payload).toEqual(draft.payload.request);
    expect((replies[0]!.payload as any).threadId).toBe("t-news-1");

    // An import that would cross the plan's contact tier is blocked before it runs, reported once, never offered for approval.
    w.planTier(IMPORT, { listSize: 12, contacts: 11 });
    await write.requestContactsImport(w.h.t.db, owner, { accountId: GR, listRef: "campaign:news", contacts: [{ email: "new1@example.test" }, { email: "new2@example.test", name: "New Two" }, { email: "buyer1@example.test" }, { email: "gone@example.test" }, { email: "not-an-address" }], consent: "signed up at the January webinar" }, w.h.clock.now());
    const importAction = async () => (await w.q(`select id, state, state_reason, payload from ov.actions where operation = $1 order by created_at`, [IMPORT]));
    expect(await until(w, 6, async () => (await importAction())[0]?.state === "retired")).toBe(true);
    const blocked = (await importAction())[0];
    expect(blocked.payload.contacts.map((c: any) => c.email)).toEqual(["new1@example.test", "new2@example.test"]);
    expect(blocked.payload.dropped).toEqual({ invalid: 1, duplicates: 0, suppressed: 1, alreadyOnList: 1 });
    expect(blocked.state_reason).toMatch(/^plan_limit/);
    expect(w.writes.filter((x) => x.op === IMPORT)).toEqual([]);
    expect(await w.q(`select kind from ov.exceptions where kind = 'plan_limit' and state = 'open'`)).toHaveLength(1);
    expect(await w.q(`select 1 from ov.decision_items d join ov.actions a on a.id = d.current_action_id where a.operation = $1`, [IMPORT])).toEqual([]);
    // Within the tier, the same import goes once with exactly the new addresses.
    w.planTier(IMPORT, { listSize: 100, contacts: 11 });
    await write.requestContactsImport(w.h.t.db, owner, { accountId: GR, listRef: "campaign:news", contacts: [{ email: "new1@example.test" }], consent: "signed up at the January webinar" }, new Date(w.h.clock.now().getTime() + 1));
    expect(await until(w, 6, async () => w.writes.some((x) => x.op === IMPORT))).toBe(true);
    expect(w.writes.filter((x) => x.op === IMPORT).map((x) => (x.payload as any).contacts)).toEqual([[{ email: "new1@example.test", name: null }]]);

    // A quiet period: no new verified material, so no further issue for the general segment, and no filler.
    const before = sentTo(w, "general").length;
    const quiet0 = w.h.clock.now();
    await w.run(48);
    expect(sentTo(w, "general")).toHaveLength(before);
    const found = await w.q(`select id, summary, quote, meta, created_at from ov.findings where kind = 'newsletter_material' and meta->>'segment' = 'general' and created_at > $1`, [quiet0]);
    expect(found, JSON.stringify(found)).toEqual([]);
  });

  it("sends an issue for a push audience as one push to its segment with an on-site placement, keeps email and push audiences apart, and waits on an unrecorded segment", async () => {
    const PUSH = "push.campaigns.send";
    const PLACE = "placements.create";
    const PA = "push-legiit";
    const w = await familyWorld({ specs: [confirmed(PUSH), confirmed(PLACE)] });
    const owner = await w.session("owner");
    await w.account(GR, "email", [SEND, CONTACTS]);
    await w.h.su(`update ov.accounts set meta = $2 where id = $1`, [GR, { getresponse: { fromFieldId: "from-legiit" } }]);
    await w.account(PA, "push", [PUSH, PLACE, "push.campaigns.read", "placements.read"]);
    await w.choice("posting.max_per_day", `account:${PA}`, 4);
    for (const seg of ["general", "push-buyers", "push-customers", "push-unknown"]) await w.choice("newsletter.min_days_between_issues", `segment:${seg}`, 7);
    await w.destination({ url: SEO, product: "marketplace" });
    await w.fact("orders.total", ORDERS);
    const now0 = w.h.clock.now();

    // An audience's lists are of a kind its account has: lists or segments (D-115) on the email account, segments on push.
    await expect(write.grantAccount(w.h.t.db, owner, { accountId: PA, operations: [PUSH, PLACE], audiences: [{ id: "push-wrong", name: "Wrong", lists: ["campaign:news"], intents: ["buyers_of_services"], record: null, complete: false }] }, now0)).rejects.toThrow(/segment:<id>/);
    await expect(write.grantAccount(w.h.t.db, owner, { accountId: GR, operations: [SEND, CONTACTS], audiences: [{ id: "mail-wrong", name: "Wrong", lists: ["list:news"], intents: ["buyers_of_services"], record: null, complete: false }] }, now0)).rejects.toThrow(/a list is written/);
    await write.grantAccount(w.h.t.db, owner, { accountId: GR, operations: [SEND, CONTACTS], audiences: [{ id: "general", name: "Newsletter", lists: ["campaign:news"], intents: ["buyers_of_services"], record: null, complete: false }] }, now0);
    await write.grantAccount(w.h.t.db, owner, {
      accountId: PA, operations: [PUSH, PLACE, "push.campaigns.read", "placements.read"],
      audiences: [
        { id: "push-buyers", name: "Opted-in buyers (web push)", lists: ["segment:seg-buyers"], intents: ["buyers_of_services"], record: null, complete: false },
        { id: "push-customers", name: "Opted-in past customers (web push)", lists: ["segment:seg-cust"], intents: ["existing_customers"], record: "first_party_customer_record", complete: false },
      ],
    }, now0);
    w.listMembers(CONTACTS, [{ id: "k1", email: "buyer1@example.test", list: "campaign:news", joinedAt: new Date(now0.getTime() - 50 * HOUR).toISOString() }]);
    expect(await until(w, 4, async () => (await w.q(`select 1 from ov.settings where key = 'contacts.sync.${GR}' and value ? 'completed'`)).length > 0)).toBe(true);

    const r = await w.ingest("14-email", [
      { kind: "newsletter_material", summary: "PUSHBUY-FOURTEEN Hire an SEO freelancer for your agency's site audits", url: SEO, products: ["marketplace"], meta: { segment: "push-buyers", audienceAccount: PA, buyerIntent: "buyer" } },
      { kind: "newsletter_material", summary: "MAILBUY-FOURTEEN Compare SEO audits by delivered orders", url: SEO, products: ["marketplace"], meta: { segment: "general", audienceAccount: GR, buyerIntent: "buyer" } },
      { kind: "newsletter_material", summary: "PUSHPLUS-FOURTEEN Seller Plus puts your existing services in front of more buyers", url: SEO, products: ["seller_plus"], meta: { segment: "push-buyers", audienceAccount: PA } },
      { kind: "newsletter_material", summary: "PUSHRECRUIT-FOURTEEN Start selling on Legiit: create your first gig and find freelance work", url: SEO, products: ["marketplace"], meta: { segment: "push-buyers", audienceAccount: PA } },
      { kind: "newsletter_material", summary: "PUSHNONE-FOURTEEN Compare SEO audits for local businesses", url: SEO, products: ["marketplace"], meta: { segment: "push-unknown", audienceAccount: PA, buyerIntent: "buyer" } },
    ]);
    expect(r.retired).toBe(1);
    await expectRecruitmentStopped(w, "PUSHRECRUIT-FOURTEEN");

    const of = (op: string, marker: string) => w.writes.filter((x) => x.op === op && JSON.stringify(x.payload).includes(marker));
    expect(await until(w, 24, async () => of(PUSH, "PUSHBUY").length > 0 && of(PLACE, "PUSHBUY").length > 0 && of(SEND, "MAILBUY").length > 0)).toBe(true);
    // One push to the audience's one segment, from the push account; nothing chosen per person.
    const push = of(PUSH, "PUSHBUY");
    expect(push).toHaveLength(1);
    expect(push[0]).toMatchObject({ accountId: PA, channel: "push" });
    expect((push[0]!.payload as any).segmentIds).toEqual(["seg-buyers"]);
    expect((push[0]!.payload as any).contactIds).toBeUndefined();
    expect(String((push[0]!.payload as any).link)).toMatch(/^https:\/\/legiit\.com\/categories\/seo\?/);
    // The placement is for the same audience's intents and ends when the work's own window closes.
    const place = of(PLACE, "PUSHBUY");
    expect(place).toHaveLength(1);
    const placed = place[0]!.payload as any;
    expect(placed).toMatchObject({ intents: ["buyers_of_services"], sellerOnly: false });
    const window = (await w.q(`select o.deadline from ov.opportunities o where o.angle like '%PUSHBUY-FOURTEEN%'`))[0];
    expect(placed.endsAt).toBe(new Date(window.deadline).toISOString());
    // The email audience goes by email only; the push audience never by email.
    expect(of(SEND, "PUSHBUY")).toEqual([]);
    expect([...of(PUSH, "MAILBUY"), ...of(PLACE, "MAILBUY")]).toEqual([]);
    expect((of(SEND, "MAILBUY")[0]!.payload as any).contactIds).toEqual(["k1"]);
    // Both are verified from Legiit's own record (the double answers as the contract's reconcile would).
    expect(await until(w, 6, async () => (await w.q(`select state from ov.actions where action_key = any($1)`, [[push[0]!.key, place[0]!.key]])).every((a) => a.state === "verified"))).toBe(true);
    expect((await w.q(`select kind, channel from ov.actions where action_key = any($1) order by kind`, [[push[0]!.key, place[0]!.key]]))).toEqual([{ kind: "newsletter", channel: "push" }, { kind: "original", channel: "push" }]);

    // Seller Plus: the push segment is not the first-party seller record, so the push is skipped and no placement is planned.
    const plus = () => w.q(`select operation, state, meta->>'retired' as why from ov.work_orders where angle like '%PUSHPLUS-FOURTEEN%'`);
    expect(await until(w, 12, async () => (await plus()).length > 0 && (await plus()).every((x) => x.state === "retired"))).toBe(true);
    expect(await plus()).toEqual([expect.objectContaining({ operation: PUSH, state: "retired", why: expect.stringMatching(/seller/) })]);
    expect(w.writes.some((x) => JSON.stringify(x.payload).includes("PUSHPLUS"))).toBe(false);

    // A segment the push grant does not record: the work waits with one exception, and nothing goes.
    expect(await until(w, 12, async () => (await w.q(`select 1 from ov.exceptions where kind = 'push_audience' and scope = 'audience:push-unknown' and state = 'open'`)).length === 1)).toBe(true);
    await w.run(6);
    expect(await w.q(`select 1 from ov.exceptions where kind = 'push_audience'`)).toHaveLength(1);
    expect(w.writes.some((x) => JSON.stringify(x.payload).includes("PUSHNONE"))).toBe(false);

    // Existing customers on the push grant are due a return campaign (found by the source, with no input): one push to
    // their segment and a placement for existing customers.
    const retPush = () => w.writes.filter((x) => x.op === PUSH && (x.payload as any).segmentIds?.[0] === "seg-cust");
    expect(await until(w, 24, async () => retPush().length > 0)).toBe(true);
    const retAction = (await w.q(`select kind, payload->>'segment' as segment from ov.actions where action_key = $1`, [retPush()[0]!.key]))[0];
    expect(retAction).toEqual({ kind: "return_campaign", segment: "push-customers" });
    expect(await until(w, 6, async () => w.writes.some((x) => x.op === PLACE && (x.payload as any).intents?.includes("existing_customers")))).toBe(true);
    expect(w.writes.filter((x) => x.op === SEND && JSON.stringify(x.payload).includes("push-customers"))).toEqual([]);
  });
});
