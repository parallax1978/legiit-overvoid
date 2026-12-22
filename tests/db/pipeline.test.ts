/**
 * The first complete path (plan section 17, step 7): discovery → selection → production → dispatch → reconcile →
 * measure → learn → later work that applies the lesson, with replies held for review A, cold outreach with a
 * follow-up only to a non-responder, and a daily report. Everything runs through the production tick and handlers
 * under a fake clock, against deterministic doubles at the external boundary only.
 */
import { afterEach, describe, expect, it } from "vitest";
import { asInstaller, harness, fixtureAccount, type Harness } from "../support/harness";
import { simAdapters, simWorld, type SimWorld } from "../support/sim-adapters";
import { coreHandlers, SCHEDULED_CLASSES_HANDLED } from "../../src/engine/handlers";
import { createModelDouble } from "../../packages/emulators/src/model-double";
import { writeChoiceVersion } from "../../src/engine/choices";
import { SCHEDULES } from "../../src/db/bootstrap";
import type { ChoiceKey } from "../../src/core/operating-choices";
import type { DiscoveryItem } from "../../src/providers/types";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const HOUR = 3600;
const DEST = "https://legiit.com/categories/seo";

async function fixtureChoice(key: ChoiceKey, scope: string, value: unknown) {
  const now = h!.clock.now();
  await asInstaller(h!, (c) =>
    writeChoiceVersion(c, {
      key, scope, value, unit: "test", status: "labelled_assumption", basis: { providerRequirements: [], research: [], firstParty: [] },
      method: "test fixture", changeTrigger: "test fixture", rationale: "small values so a short simulated run reaches decisions", uncertainty: "fixture", applicability: scope,
      trial: null, evidenceClass: "simulated", createdBy: "test", now,
    }),
  );
}

const BUSINESSES = ["bakery", "dental practice", "law firm", "gym", "florist", "roofing company", "bike shop", "hotel", "music school", "brewery", "vet clinic", "garden centre", "car wash", "tailor", "bookshop", "travel agency", "yoga studio"];

let serial = 0;
function buyerPost(w: SimWorld, at: Date, text: string): void {
  serial++;
  w.xSearch.push({ externalId: `q${serial}`, observedAt: at.toISOString(), url: `https://simx/p/q${serial}`, text, kind: "post", author: `@buyer${serial}`, metrics: { likes: 3, replies: 1 } });
}

/** Account ids: the fixtures' short names by default; an account bound through a sign-in is `<provider>:<external id>`. */
async function setup(ids: { x: string; mail: string } = { x: "x-legiit", mail: "mail-legiit" }): Promise<SimWorld> {
  const w = simWorld();
  h = await harness({ adapters: simAdapters(w), handlers: coreHandlers, model: createModelDouble(), certify: true });
  await fixtureAccount(h.t.su, ids.x, "legiit", "x", "simx", ["x.search.recent", "x.users.posts", "x.mentions.read", "x.posts.create", "x.posts.reply"]);
  await fixtureAccount(h.t.su, ids.mail, "legiit", "outreach", "simmail", ["gmail.messages.send", "gmail.inbox.read"]);
  const now = h.clock.now();
  await h.su(
    `insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, last_rendered_at) values ($1, $1, 'buyer', 'legiit_com', 'marketplace', 'healthy', 'Hire SEO freelancers', 'SEO services you can order today', $2)`,
    [DEST, now],
  );
  await h.su(`insert into ov.sources (id, family, kind, channel, account_id, config, next_run_at) values ('src-x', '02-research-listening', 'x.search', 'x', $2, '{"query":"hire seo"}', $1)`, [now, ids.x]);
  // Small, labelled values so a few simulated days reach measurement and learning decisions.
  await fixtureChoice("learning.min_sample", `account:${ids.x}`, 4);
  await fixtureChoice("posting.max_per_day", `account:${ids.x}`, 6);
  await fixtureChoice("measurement.evaluate_after_hours", `account:${ids.x}`, 12);
  return w;
}

const count = async (sql: string, params: unknown[] = []) => Number((await h!.su(sql, params))[0].n);

/** Fixture sender identity (test data only). */
const SENDER = { name: "Legiit", postalAddress: "100 Example Avenue, Springfield, IL 62701, USA", replyAddress: null };

/** Two US resource pages (postal address in the footer) and one German page, each publishing an email address. */
function prospectPages(w: SimWorld): string[] {
  const pages = [
    { url: "https://blog.example/seo-resources", contact: "editor1@example.test", text: "The best places to hire SEO help and buy backlinks for your agency. 1200 Main Street, Austin, TX 78701" },
    { url: "https://site.example/marketing-tools", contact: "editor2@example.test", text: "The best places to hire SEO help and buy backlinks for your agency. 1200 Main Street, Denver, CO 80202" },
    { url: "https://redaktion.example.de/ressourcen", contact: "redaktion@redaktion.example.de", text: "The best places to hire SEO help and buy backlinks for your agency. Hauptstrasse 1, 10115 Berlin." },
  ];
  for (const [i, p] of pages.entries()) {
    w.pages.set(p.url, { externalId: p.url, observedAt: h!.clock.now().toISOString(), url: p.url, text: p.text, kind: "page", meta: { title: `Resource list ${i + 1}`, isResourceList: true, listExcerpt: "Places to hire SEO help", links: ["https://example.com/other"], contact: p.contact, contactType: "email", finalUrl: p.url } });
  }
  return pages.map((p) => p.url);
}

describe("pipeline (plan sections 5, 6, 10 and 17)", () => {
  it("every scheduled job class has a handler", () => {
    expect(SCHEDULED_CLASSES_HANDLED(SCHEDULES)).toEqual([]);
  });

  it("discovers, selects, produces, sends, verifies, measures, learns and applies the lesson to later work", async () => {
    const w = await setup();
    const topics = [(b: string) => `Need to hire an SEO freelancer for backlinks to my ${b}, any good recommendations?`, (b: string) => `Can anyone recommend someone to outsource an SEO audit of a ${b} to?`, (b: string) => `Any good freelancer to hire this week for local SEO of a ${b}?`];
    for (let hour = 0; hour < 24 * 5; hour++) {
      // Each buyer's question is its own conversation about their own business, as in the simulated world (the same
      // question asked again is a repeat topic, and an account never posts the same words twice).
      if (hour % 3 === 0) buyerPost(w, h!.clock.now(), topics[(hour / 3) % topics.length]!(BUSINESSES[(hour / 3) % BUSINESSES.length]!));
      await h!.tick();
      h!.clock.advance(HOUR);
    }

    expect(await count(`select count(*)::int n from ov.findings where family = '02-research-listening'`)).toBeGreaterThan(10);
    expect(await count(`select count(*)::int n from ov.opportunities where family = '02-research-listening' and state in ('selected', 'acted')`)).toBeGreaterThan(5);
    const verified = await h!.su(`select id, payload from ov.actions where account_id = 'x-legiit' and kind = 'original' and state in ('verified', 'measured')`);
    expect(verified.length).toBeGreaterThan(8);
    // Every write that reached the network was ordinary original content on the granted account, each sent once.
    const posts = w.writes.filter((x) => x.op === "x.posts.create");
    expect(new Set(posts.map((p) => p.key)).size).toBe(posts.length);
    // Link use is chosen per item (decision 21): a linked post carries only the verified destination, and a
    // link-free post carries no other URL.
    const linked = posts.filter((p) => String(p.payload.text).includes("legiit.com/categories/seo"));
    expect(linked.length).toBeGreaterThan(0);
    expect(posts.filter((p) => !linked.includes(p)).every((p) => !/https?:\/\/|www\.|\.com\//.test(String(p.payload.text)))).toBe(true);
    // Delivery counts only after reconciliation.
    expect(await count(`select count(*)::int n from ov.receipts r join ov.actions a on a.id = r.action_id where r.kind = 'public_verified' and a.account_id = 'x-legiit'`)).toBe(verified.length);
    // No posting quota, and the ceiling in force was never exceeded in any rolling 24 hours. Learning may raise it
    // only as a bounded, labelled trial with a recorded basis.
    const windows = await h!.su(
      `select a.id,
              (select count(*)::int from ov.actions b where b.account_id = a.account_id and b.kind = 'original' and b.created_at > a.created_at - interval '24 hours' and b.created_at <= a.created_at and b.state not in ('voided', 'retired', 'declined', 'skipped', 'expired')) n,
              (select max((oc.value #>> '{}')::numeric)::int from ov.operating_choices oc where oc.key = 'posting.max_per_day' and oc.scope = 'account:x-legiit' and oc.created_at <= a.created_at and coalesce(oc.superseded_at, 'infinity') > a.created_at - interval '24 hours') ceiling
         from ov.actions a where a.account_id = 'x-legiit' and a.kind = 'original' and a.state not in ('voided', 'retired', 'declined', 'skipped', 'expired')`);
    expect(windows.length).toBeGreaterThan(0);
    expect(windows.filter((r) => r.n > r.ceiling)).toEqual([]);
    const ceilings = await h!.su(`select value, status, trial from ov.operating_choices where key = 'posting.max_per_day' and scope = 'account:x-legiit' order by version`);
    expect(ceilings.slice(1).every((r) => r.status !== "trial" || (r.trial?.expiresAt && r.trial?.bound))).toBe(true);
    // Measured, then learned: the question hook earns more in this world, and the lesson says so.
    expect(await count(`select count(*)::int n from ov.action_metrics where metric = 'engagements'`)).toBeGreaterThan(8);
    const lessons = await h!.su(`select id, dimension, prefer from ov.lessons where scope = 'account:x-legiit' and status = 'active'`);
    const hook = lessons.find((l) => l.dimension === "hook");
    expect(hook?.prefer?.arm).toBe("question");
    // Applied learning: a later work order records that it applied the lesson, and its post uses the question hook.
    const applied = await h!.su(`select la.work_order_id, a.payload from ov.lesson_applications la join ov.actions a on a.work_order_id = la.work_order_id where la.lesson_id = $1`, [hook!.id]);
    expect(applied.length).toBeGreaterThan(0);
    expect(applied.every((r) => r.payload.variant.hook === "question")).toBe(true);
    // A daily report was stored.
    expect(await count(`select count(*)::int n from ov.reports where kind = 'daily'`)).toBeGreaterThan(0);
  }, 300_000);

  it("a reply asking for an item stops nothing else and waits for review A; nothing is sent until approved", async () => {
    const w = await setup();
    for (let i = 0; i < 3; i++) {
      buyerPost(w, h!.clock.now(), "Need to hire an SEO freelancer for backlinks, any good recommendations?");
      await h!.tick();
      h!.clock.advance(HOUR);
    }
    const reply: DiscoveryItem = { externalId: "m1", observedAt: h!.clock.now().toISOString(), url: "https://simx/p/m1", text: "Great thread. Could you send the article on vetting SEO freelancers?", kind: "reply", author: "@agencyowner", meta: { threadId: "t-1", from: "@agencyowner" } };
    w.xInbound.push(reply);
    for (let i = 0; i < 6; i++) {
      await h!.tick();
      h!.clock.advance(HOUR);
    }
    const held = await h!.su(`select id, state, kind from ov.actions where account_id = 'x-legiit' and kind in ('reply', 'requested_item')`);
    expect(held).toHaveLength(1);
    expect(held[0].state).toBe("pending_review");
    expect(w.writes.filter((x) => x.op === "x.posts.reply")).toHaveLength(0);
    const items = await h!.su(`select count(*)::int n from ov.decision_items where state = 'waiting'`);
    expect(items[0].n).toBe(1);
    // Original work kept running while the reply waited.
    expect(w.writes.filter((x) => x.op === "x.posts.create").length).toBeGreaterThan(0);
  }, 120_000);

  it("cold outreach sends the first pitch and a follow-up only to a non-responder; a reply stops the sequence", async () => {
    const w = await setup();
    const pages = prospectPages(w);
    await h!.su(`insert into ov.settings (key, value) values ('outreach.sender', $1)`, [SENDER]);
    await h!.su(`insert into ov.sources (id, family, kind, channel, account_id, config, next_run_at) values ('src-web', '15-outreach', 'web.prospects', 'outreach', null, $1, $2)`, [{ urls: pages }, h!.clock.now()]);
    await fixtureChoice("outreach.max_new_per_day", "account:mail-legiit", 5);
    await fixtureChoice("outreach.follow_up_max", "account:mail-legiit", 1);
    await fixtureChoice("outreach.follow_up_gap_days", "account:mail-legiit", 2);
    for (let i = 0; i < 12; i++) {
      await h!.tick();
      h!.clock.advance(HOUR);
    }
    const firsts = w.writes.filter((x) => x.op === "gmail.messages.send");
    // The German page's address is never contacted: the EU rules were not read from official text.
    expect(firsts).toHaveLength(2);
    expect(firsts.map((x) => String(x.payload.recipients?.[0]?.address)).sort()).toEqual(["editor1@example.test", "editor2@example.test"]);
    // The lines the recipient's rules require are written in code: identification, postal address, opt-out.
    for (const x of firsts) {
      expect(String(x.payload.text)).toContain("This is a business solicitation from Legiit.");
      expect(String(x.payload.text)).toContain(SENDER.postalAddress);
      expect(String(x.payload.text)).toMatch(/reply "unsubscribe"/);
    }
    const de = await h!.su(`select meta->'eligibility'->>'status' as status from ov.findings where url = 'https://redaktion.example.de/ressourcen'`);
    expect(de.map((r) => r.status)).toEqual(["unknown"]);
    // Editor 1 replies; editor 2 does not.
    w.mailInbound.push({ externalId: "r1", observedAt: h!.clock.now().toISOString(), url: "", text: "Thanks, interested. Happy to take a look.", kind: "message", meta: { from: "editor1@example.test", threadId: "th-editor1" } });
    // Long enough for the follow-up gap, the follow-up itself and one more gap, after which the sequence closes.
    for (let i = 0; i < 24 * 5; i++) {
      await h!.tick();
      h!.clock.advance(HOUR);
    }
    const sends = w.writes.filter((x) => x.op === "gmail.messages.send");
    const to = (s: (typeof sends)[number]) => String(s.payload.recipients?.[0]?.address);
    expect(sends.filter((s) => to(s) === "editor2@example.test")).toHaveLength(2); // pitch + one follow-up
    expect(sends.filter((s) => to(s) === "editor1@example.test")).toHaveLength(1); // the reply stopped the sequence
    const seqs = await h!.su(`select s.state, c.email from ov.sequences s join ov_contacts.contacts c on c.id = s.contact_id order by c.email`);
    expect(seqs.map((s) => s.state)).toEqual(["stopped", "completed"]);
    // The interested reply is drafted and held for review A.
    expect(await count(`select count(*)::int n from ov.actions where account_id = 'mail-legiit' and kind = 'reply' and state = 'pending_review'`)).toBe(1);
  }, 180_000);

  it("accounts bound through a sign-in (ids <provider>:<external id>) get their own recorded posting and outreach limits", async () => {
    // The connect flow names every bound account `<provider>:<external id>` (connections/service.ts bindAsset).
    const ids = { x: "x:1500000000000000001", mail: "gmail:outreach@legiit.example" };
    const w = await setup(ids);
    const pages = prospectPages(w);
    await h!.su(`insert into ov.settings (key, value) values ('outreach.sender', $1)`, [SENDER]);
    await h!.su(`insert into ov.sources (id, family, kind, channel, account_id, config, next_run_at) values ('src-web', '15-outreach', 'web.prospects', 'outreach', null, $1, $2)`, [{ urls: pages }, h!.clock.now()]);
    await fixtureChoice("outreach.max_new_per_day", `account:${ids.mail}`, 5);
    for (let hour = 0; hour < 12; hour++) {
      if (hour % 3 === 0) buyerPost(w, h!.clock.now(), `Need to hire an SEO freelancer for a site audit, any good recommendations (${hour})?`);
      await h!.tick();
      h!.clock.advance(HOUR);
    }
    const reasons = (await h!.su(`select distinct decision->>'reason' as r from ov.opportunities where decision ? 'reason'`)).map((r) => String(r.r));
    expect(reasons.filter((r) => /no recorded (outreach volume|posting ceiling)/.test(r))).toEqual([]);
    const sends = w.writes.filter((x) => x.op === "gmail.messages.send");
    expect(sends.map((x) => String(x.payload.recipients?.[0]?.address)).sort()).toEqual(["editor1@example.test", "editor2@example.test"]);
    expect(await count(`select count(*)::int n from ov.actions where account_id = $1 and kind = 'cold_outreach'`, [ids.mail])).toBe(2);
    expect(w.writes.filter((x) => x.op === "x.posts.create").length).toBeGreaterThan(0);
    expect(await count(`select count(*)::int n from ov.actions where account_id = $1 and kind = 'original'`, [ids.x])).toBeGreaterThan(0);
  }, 180_000);

  it("cold outreach waits for the sender identity its recipients' rules require, and says so once", async () => {
    const w = await setup();
    const pages = prospectPages(w);
    await h!.su(`insert into ov.sources (id, family, kind, channel, account_id, config, next_run_at) values ('src-web', '15-outreach', 'web.prospects', 'outreach', null, $1, $2)`, [{ urls: pages }, h!.clock.now()]);
    await fixtureChoice("outreach.max_new_per_day", "account:mail-legiit", 5);
    for (let i = 0; i < 12; i++) {
      await h!.tick();
      h!.clock.advance(HOUR);
    }
    expect(w.writes.filter((x) => x.op === "gmail.messages.send")).toHaveLength(0);
    const ex = await h!.su(`select summary, smallest_fix from ov.exceptions where kind = 'outreach_sender_identity' and state = 'open'`);
    expect(ex).toHaveLength(1);
    expect(ex[0].summary).toMatch(/sender's name/);
    expect(await count(`select count(*)::int n from ov.work_orders where action_kind = 'cold_outreach' and state = 'queued'`)).toBeGreaterThan(0);
  }, 120_000);

  it("classes each visit from its own evidence: one campaign link brings new, returning and unknown visitors", async () => {
    const w = await setup();
    await fixtureAccount(h!.t.su, "ga-legiit", "legiit", "analytics", "simga", ["ga4.sessions.read"]);
    // Until a verified post links Legiit: whether a post carries a link is an explored variant (a seeded draw), so a
    // fresh buyer question arrives every few hours until the link arm has been drawn and the post verified.
    const linked = async () => (await h!.su(`select id, work_order_id, payload->>'text' as text from ov.actions where account_id = 'x-legiit' and kind = 'original' and state = 'verified' and payload->>'text' like '%https://legiit.com%' order by created_at limit 1`))[0];
    const asks = ["Need to hire an SEO freelancer for backlinks, any good recommendations?", "Who can recommend a local SEO freelancer for a bakery site?", "Looking for someone to fix our site's technical SEO, any good freelancer?", "Need help with link building for an agency client, who do you hire?"];
    for (let i = 0; i < 36 && !(await linked()); i++) {
      if (i % 6 === 0) buyerPost(w, h!.clock.now(), asks[(i / 6) % asks.length]!);
      await h!.tick();
      h!.clock.advance(HOUR);
    }
    const post = await linked();
    expect(post).toBeTruthy();
    const link = /https:\/\/legiit\.com\S+/.exec(post.text)![0];
    expect(new URL(link).searchParams.get("ov_c")).toBe(post.work_order_id);
    const at = h!.clock.now().toISOString();
    const session = (id: string, meta: Record<string, unknown>) => ({ externalId: id, observedAt: at, url: link, text: "", kind: "session", meta: { landingUrl: link, engagementSeconds: 45, pageViews: 3, ...meta } });
    w.sessions.push(
      session("s-new", { consent: "granted", firstPartyId: { seenBefore: false } }),
      session("s-ret", { consent: "granted", firstPartyId: { seenBefore: true } }),
      session("s-unk", { consent: "denied" }),
      session("s-bot", { filter: "bot" }),
      { externalId: "s-leads", observedAt: at, url: "https://legiitleads.com/plans", text: "", kind: "session", meta: { landingUrl: "https://legiitleads.com/plans", engagementSeconds: 30, consent: "granted", firstPartyId: { seenBefore: false } } },
    );
    for (let i = 0; i < 7; i++) {
      await h!.tick();
      h!.clock.advance(HOUR);
    }
    const v = await h!.su(`select event_id, visitor_status, destination_group, filter_reason, qualified, campaign_id, action_id from ov.visits order by event_id`);
    const by = Object.fromEntries(v.map((r) => [r.event_id, r]));
    expect(by["s-new"].visitor_status).toBe("new");
    expect(by["s-ret"].visitor_status).toBe("returning");
    expect(by["s-unk"].visitor_status).toBe("unknown");
    expect(by["s-bot"].filter_reason).toBe("bot");
    expect(by["s-bot"].qualified).toBe(false);
    // Attribution only: the campaign is recorded on each visit and never decides its class.
    for (const k of ["s-new", "s-ret", "s-unk"]) {
      expect(by[k].campaign_id).toBe(post.work_order_id);
      expect(by[k].action_id).toBe(post.id);
      expect(by[k].destination_group).toBe("legiit_com");
    }
    expect(by["s-leads"].destination_group).toBe("legiit_leads");
  }, 120_000);
});
