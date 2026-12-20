/**
 * First-party measurement against an installed database through the real route handlers: event ingestion (CORS
 * allowlist, preflight, size cap, quarantine, de-duplication, prefetch and crawler classification with raw and
 * filtered counts), tag events becoming visits split by destination group and visitor status (OD-05: one campaign
 * link brings new, returning and unknown visitors, each counted as what it is), late readings reopening a visit,
 * immutable short links, and the redirect recording clicks that never become visits.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { harness, type Harness } from "../support/harness";
import { FakeBrowser } from "../support/fake-browser";
import { coreHandlers } from "../../src/engine/handlers";
import { provideMeasurementPort, readMeasurementConfig } from "../../src/measurement/port";
import { createLinkForWorkOrder, LinkRefused } from "../../src/measurement/links";
import { POST, OPTIONS } from "../../src/app/api/events/route";
import { GET as redirectGET, HEAD as redirectHEAD } from "../../src/app/r/[code]/route";

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ORIGINS = "https://legiit.com,https://legiitleads.com";
const BASE = "https://overvoid.example";
const ENDPOINT = `${BASE}/api/events`;

let h: Harness;

beforeAll(async () => {
  h = await harness({ adapters: [], handlers: coreHandlers, model: null });
  const config = readMeasurementConfig({ OV_EVENT_ORIGINS: ORIGINS, OV_PUBLIC_URL: BASE });
  provideMeasurementPort(async () => ({ db: h.deps.db, now: () => h.clock.now(), config }));
});

afterAll(async () => {
  provideMeasurementPort(null);
  await h?.close();
});

function post(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return POST(new Request(ENDPOINT, { method: "POST", body: text, headers: { origin: "https://legiit.com", "content-type": "text/plain;charset=UTF-8", "user-agent": CHROME, ...headers } }));
}

/** Deliver everything a fake browser sent, as the browser would (its page's origin, a normal user agent). */
async function deliver(b: FakeBrowser, from = 0, headers: Record<string, string> = {}): Promise<number> {
  for (const beacon of b.beacons.slice(from)) {
    const origin = new URL(beacon.body.page_url).origin;
    const r = await post(beacon.body, { origin, ...headers });
    expect(r.status).toBe(204);
  }
  return b.beacons.length;
}

/** Run the tag_visits job (the schedule's own run may join it on the first pulse); totals over the runs. */
async function convert(): Promise<{ events: number; inserted: number; updated: number }> {
  const before = (await h.su(`select id from ov.jobs where class = 'tag_visits'`)).map((r) => r.id);
  await h.deps.db.tx("ov_app", (c) => c.query(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'tag_visits', '{}', $2)`, [`tag_visits:test:${randomUUID()}`, h.clock.now()]));
  // The schedule's own run can land on the same pulse and fall outside that pulse's claim batch: pulse until every
  // new run has finished (a few pulses at most).
  const pending = async () => (await h.su(`select 1 from ov.jobs where class = 'tag_visits' and state in ('queued', 'running') and not (id = any($1::uuid[]))`, [before])).length > 0;
  for (let i = 0; i < 5 && (i === 0 || (await pending())); i++) {
    await h.tick();
    h.clock.advance(60);
  }
  const runs = await h.su(`select state, result from ov.jobs where class = 'tag_visits' and not (id = any($1::uuid[]))`, [before]);
  expect(runs.every((r) => r.state === "succeeded"), JSON.stringify(runs)).toBe(true);
  const sum = (k: string) => runs.reduce((a, r) => a + Number(r.result?.[k] ?? 0), 0);
  return { events: sum("events"), inserted: sum("inserted"), updated: sum("updated") };
}

function pageView(over: Record<string, unknown> = {}) {
  return { v: 1, event_id: randomUUID(), source: "tag", type: "page_view", occurred_at: new Date().toISOString(), consent: "unknown", page_url: "https://legiit.com/?ov_c=wo-test", referrer: null, campaign: { ov_c: "wo-test" }, tag_version: "1.0.0", landing: true, ...over };
}

async function workOrder(destination: string | null, state = "producing"): Promise<string> {
  const gate = (await h.su(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome) values ('work_order', 'work_order', 'fixture', 'h', 'seller-rule/1', true, 'pass') returning id`))[0].id;
  return (
    await h.su(
      `insert into ov.work_orders (family, channel, kind, audience, evidence, angle, destination_url, measurement, role, next_decision_at, state, work_order_gate_id)
       values ('03', 'x', 'original', '{}', '{}', 'angle', $1, '{}', 'strategist', now(), $2, $3) returning id`,
      [destination, state, gate],
    )
  )[0].id;
}

describe("event ingestion", () => {
  it("answers preflight only for allowlisted origins and refuses events from any other origin", async () => {
    const ok = await OPTIONS(new Request(ENDPOINT, { method: "OPTIONS", headers: { origin: "https://legiit.com", "access-control-request-method": "POST", "access-control-request-headers": "content-type" } }));
    expect(ok.status).toBe(204);
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://legiit.com");
    expect(ok.headers.get("access-control-allow-methods")).toContain("POST");
    expect(ok.headers.get("vary")).toBe("Origin");
    const bad = await OPTIONS(new Request(ENDPOINT, { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "POST" } }));
    expect(bad.status).toBe(403);
    expect(bad.headers.get("access-control-allow-origin")).toBeNull();

    const before = (await h.su(`select count(*)::int n from ov.events_raw`))[0].n;
    expect((await post(pageView(), { origin: "https://evil.example" })).status).toBe(403);
    expect((await post(pageView(), { origin: "https://legiit.com.evil.example" })).status).toBe(403);
    const noOrigin = await POST(new Request(ENDPOINT, { method: "POST", body: JSON.stringify(pageView()), headers: { "user-agent": CHROME } }));
    expect(noOrigin.status).toBe(403);
    expect((await h.su(`select count(*)::int n from ov.events_raw`))[0].n).toBe(before);
    expect((await h.su(`select count(*)::int n from ov.events_quarantine`))[0].n).toBe(0);

    const accepted = await post(pageView());
    expect(accepted.status).toBe(204);
    expect(accepted.headers.get("access-control-allow-origin")).toBe("https://legiit.com");
    expect(accepted.headers.get("x-overvoid-receipt")).toBe("stored");
  });

  it("quarantines malformed and oversized bodies with their reason and stores nothing as an event", async () => {
    const before = (await h.su(`select count(*)::int n from ov.events_raw`))[0].n;
    const bad = await post(pageView({ v: 2 }));
    expect(bad.status).toBe(400);
    expect((await bad.json()).reason).toMatch(/^v:/);
    expect((await post("{not json")).status).toBe(400);
    expect((await post(pageView({ page_url: "https://legiit.com/?q=" + "x".repeat(40_000) }))).status).toBe(413);
    expect((await post(pageView({ page_url: "https://legiitleads.com/" }))).status).toBe(400); // sent from legiit.com
    const q = await h.su(`select reason, body is null as no_body, origin from ov.events_quarantine order by received_at, reason`);
    expect(q.map((r) => r.origin)).toEqual(["https://legiit.com", "https://legiit.com", "https://legiit.com", "https://legiit.com"]);
    expect(q.some((r) => r.reason === "page_url is not on the sending origin")).toBe(true);
    expect(q.some((r) => r.reason.startsWith("v:"))).toBe(true);
    expect(q.some((r) => r.reason === "body is not JSON")).toBe(true);
    expect(q.find((r) => /over 32768 bytes/.test(r.reason))?.no_body).toBe(true);
    expect((await h.su(`select count(*)::int n from ov.events_raw`))[0].n).toBe(before);
  });

  it("stores a replayed event once", async () => {
    const ev = pageView();
    expect((await post(ev)).headers.get("x-overvoid-receipt")).toBe("stored");
    const again = await post(ev);
    expect(again.status).toBe(204);
    expect(again.headers.get("x-overvoid-receipt")).toBe("duplicate");
    expect((await h.su(`select count(*)::int n from ov.events_raw where event_id = $1`, [ev.event_id]))[0].n).toBe(1);
  });

  it("keeps prefetched, crawler and preview events with their reason: raw and filtered counts both countable", async () => {
    const tag = randomUUID();
    const send = (headers: Record<string, string>) => post(pageView({ page_url: `https://legiit.com/?t=${tag}` }), headers);
    await send({});
    await send({ "sec-purpose": "prefetch;prerender" });
    await send({ "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" });
    await send({ "user-agent": "facebookexternalhit/1.1" });
    const rows = await h.su(`select payload->'ingest'->>'filter' as filter, payload->'ingest'->>'reason' as reason from ov.events_raw where payload->>'page_url' like $1`, [`%${tag}`]);
    expect(rows).toHaveLength(4); // raw
    const filtered = rows.filter((r) => r.filter);
    expect(filtered.map((r) => r.filter).sort()).toEqual(["bot", "prefetch", "preview"]);
    expect(filtered.every((r) => r.reason && r.reason.length > 0)).toBe(true);
    expect(rows.filter((r) => !r.filter)).toHaveLength(1);
  });

  it("stores no identifier for an event without granted consent", async () => {
    const ev = pageView({ consent: "denied", session_key: randomUUID(), visitor: { seen_before: true } });
    expect((await post(ev)).status).toBe(204);
    const [row] = await h.su(`select payload from ov.events_raw where event_id = $1`, [ev.event_id]);
    expect(row.payload.session_key).toBeUndefined();
    expect(row.payload.visitor).toBeUndefined();
    expect(row.payload.ingest.stripped).toEqual(["session_key", "visitor"]);
  });

  it("runs the public routes under a role that can only add events and read links", async () => {
    const c = await h.t.db.pool.connect();
    try {
      await c.query("begin");
      await c.query("set local role ov_ingest");
      await expect(c.query("select * from ov.visits limit 1")).rejects.toThrow(/permission denied/);
    } finally {
      await c.query("rollback");
    }
    try {
      await c.query("begin");
      await c.query("set local role ov_ingest");
      await expect(c.query("select payload from ov.events_raw limit 1")).rejects.toThrow(/permission denied/);
    } finally {
      await c.query("rollback");
      c.release();
    }
    const d = await h.t.db.pool.connect();
    try {
      await d.query("begin");
      await d.query("set local role ov_ingest");
      await expect(d.query(`insert into ov.events_raw (event_id, source, payload) values ('x', 'ga4.sessions.read', '{}')`)).rejects.toThrow(/row-level security/);
    } finally {
      await d.query("rollback");
      d.release();
    }
  });
});

describe("tag events become visits", () => {
  it("splits one campaign link's visitors into new, returning and unknown, Legiit Leads apart, crawlers filtered", async () => {
    await h.su(`update ov.events_raw set processed_at = now() where source = 'tag'`); // earlier tests' events are not part of this case
    const link = "https://legiit.com/categories/seo?utm_source=overvoid&utm_medium=youtube&utm_campaign=05&ov_c=wo-camp";
    const GRANTED = [["consent", "default", { analytics_storage: "granted" }]];

    // A consented first-time visitor: new.
    const fresh = new FakeBrowser(ENDPOINT);
    fresh.open(link, { referrer: "https://www.youtube.com/", dataLayer: GRANTED }).leaveAfter(25);
    // A consented visitor who came before: returning.
    const regular = new FakeBrowser(ENDPOINT);
    regular.open("https://legiit.com/", { referrer: "https://www.google.com/", dataLayer: GRANTED }).leaveAfter(5);
    regular.advance(3 * 86_400);
    const regularFrom = regular.beacons.length;
    regular.open(link, { referrer: "https://www.youtube.com/", dataLayer: GRANTED }).leaveAfter(4);
    regular.open("https://legiit.com/services/seo-audit", { referrer: "https://legiit.com/categories/seo", dataLayer: GRANTED }).leaveAfter(2);
    // No consent signal: unknown.
    const anon = new FakeBrowser(ENDPOINT);
    anon.open(link, { referrer: "https://www.youtube.com/" }).leaveAfter(40);
    // Legiit Leads, separately.
    const leads = new FakeBrowser(ENDPOINT);
    leads.open("https://legiitleads.com/?ov_c=wo-leads", { referrer: "https://www.linkedin.com/" }).leaveAfter(12);
    // A headless crawler running the tag.
    const crawler = new FakeBrowser(ENDPOINT);
    crawler.open(link, { referrer: "" }).leaveAfter(30);

    await deliver(fresh);
    await deliver(regular); // the earlier, unattributed visit too
    await deliver(anon);
    await deliver(leads);
    await deliver(crawler, 0, { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36" });
    expect(regularFrom).toBeGreaterThan(0);

    const result = await convert();
    expect(result.inserted).toBe(6);

    const camp = await h.su(`select visitor_status, count(*)::int n from ov.visits where campaign_id = 'wo-camp' and filter_reason is null group by 1 order by 1`);
    expect(camp).toEqual([{ visitor_status: "new", n: 1 }, { visitor_status: "returning", n: 1 }, { visitor_status: "unknown", n: 1 }]);
    const groups = await h.su(`select destination_group, count(*)::int n from ov.visits where filter_reason is null group by 1 order by 1`);
    expect(groups).toEqual([{ destination_group: "legiit_com", n: 4 }, { destination_group: "legiit_leads", n: 1 }]);
    const filtered = await h.su(`select filter_reason, visitor_status, qualified from ov.visits where filter_reason is not null`);
    expect(filtered).toEqual([{ filter_reason: "bot", visitor_status: "unknown", qualified: false }]);

    // Engagement: the returning visitor's session spans two pages (6 s, 2 page views) and qualifies; the anonymous
    // visitor's landing page alone was read for 40 s.
    const q = await h.su(`select visitor_status, qualified, measurable, session_key is not null as keyed from ov.visits where campaign_id = 'wo-camp' and filter_reason is null order by visitor_status`);
    expect(q).toEqual([
      { visitor_status: "new", qualified: true, measurable: true, keyed: true },
      { visitor_status: "returning", qualified: true, measurable: true, keyed: true },
      { visitor_status: "unknown", qualified: true, measurable: true, keyed: false },
    ]);
    // Every tag event was read once; the tag counts as a measured visit source from now on.
    expect((await h.su(`select count(*)::int n from ov.events_raw where source = 'tag' and processed_at is null`))[0].n).toBe(0);
    expect(await h.su(`select status from ov.capability_status where operation = 'tag.events'`)).toEqual([{ status: "tested_in_sandbox" }]);
    // Converting again changes nothing.
    const again = await convert();
    expect(again.inserted + again.updated).toBe(0);
    expect((await h.su(`select count(*)::int n from ov.visits`))[0].n).toBe(6);
  });

  it("reopens a visit when a late reading arrives and when consent is given after the landing", async () => {
    const b = new FakeBrowser(ENDPOINT);
    const page = b.open("https://legiit.com/?ov_c=wo-late", { referrer: "https://news.example/", dataLayer: [["consent", "default", { analytics_storage: "denied" }]] });
    let sent = await deliver(b);
    await convert();
    let [v] = await h.su(`select visitor_status, measurable, qualified, session_key from ov.visits where campaign_id = 'wo-late'`);
    expect(v).toEqual({ visitor_status: "unknown", measurable: false, qualified: false, session_key: null });

    // The visitor accepts analytics on the banner and reads for 30 seconds; the reading arrives after the first run.
    page.consentUpdate("granted");
    page.leaveAfter(30);
    sent = await deliver(b, sent);
    const r = await convert();
    expect(r.updated).toBe(1);
    [v] = await h.su(`select visitor_status, measurable, qualified, session_key from ov.visits where campaign_id = 'wo-late'`);
    expect(v.visitor_status).toBe("new");
    expect(v.qualified).toBe(true);
    expect(typeof v.session_key).toBe("string");

    // A replay of the same readings changes nothing.
    for (const beacon of b.beacons) await post(beacon.body);
    const r2 = await convert();
    expect(r2.events).toBe(0);
    expect(sent).toBe(b.beacons.length);
  });
});

describe("short links", () => {
  it("creates one link per work order, asset and variant, and refuses to change a target", async () => {
    const wo = await workOrder("https://legiit.com/categories/seo");
    const link = await h.deps.db.tx("ov_app", (c) => createLinkForWorkOrder(c, { workOrderId: wo, variantId: "v1" }, { base: BASE }));
    expect(link.created).toBe(true);
    expect(link.url).toBe(`${BASE}/r/${link.code}`);
    expect(link.targetUrl).toBe(`https://legiit.com/categories/seo?utm_source=overvoid&utm_medium=x&utm_campaign=03&ov_c=${wo}`);
    const again = await h.deps.db.tx("ov_app", (c) => createLinkForWorkOrder(c, { workOrderId: wo, variantId: "v1" }, { base: BASE }));
    expect(again).toMatchObject({ code: link.code, created: false });
    const other = await h.deps.db.tx("ov_app", (c) => createLinkForWorkOrder(c, { workOrderId: wo, variantId: "v2" }, { base: BASE }));
    expect(other.code).not.toBe(link.code);
    const [row] = await h.su(`select campaign_id, variant_id, active from ov.links where code = $1`, [link.code]);
    expect(row).toEqual({ campaign_id: wo, variant_id: "v1", active: true });

    // A changed destination is a new link: no role may update a link, and even the owner cannot change its target.
    await expect(h.deps.db.tx("ov_app", (c) => c.query(`update ov.links set target_url = 'https://legiit.com/other' where code = $1`, [link.code]))).rejects.toThrow(/permission denied/);
    await expect(h.su(`update ov.links set target_url = 'https://legiit.com/other' where code = $1`, [link.code])).rejects.toThrow(/immutable/);
    await expect(h.su(`update ov.links set campaign_id = 'x' where code = $1`, [link.code])).rejects.toThrow(/immutable/);
    expect((await h.su(`select target_url from ov.links where code = $1`, [link.code]))[0].target_url).toBe(link.targetUrl);
  });

  it("refuses links for a work order without a destination, one blocked by the seller rule, or a recruitment target", async () => {
    const none = await workOrder(null);
    await expect(h.deps.db.tx("ov_app", (c) => createLinkForWorkOrder(c, { workOrderId: none }, { base: BASE }))).rejects.toThrow(LinkRefused);
    const blocked = await workOrder("https://legiit.com/categories/seo", "blocked");
    await expect(h.deps.db.tx("ov_app", (c) => createLinkForWorkOrder(c, { workOrderId: blocked }, { base: BASE }))).rejects.toThrow(/seller gate/);
    const recruit = await workOrder("https://legiit.com/register?type=seller");
    await expect(h.deps.db.tx("ov_app", (c) => createLinkForWorkOrder(c, { workOrderId: recruit }, { base: BASE }))).rejects.toThrow(/seller rule/);
  });

  it("redirects to the stored target, records every click with its filter reason, and never creates a visit", async () => {
    const wo = await workOrder("https://legiit.com/services/logo-design");
    const link = await h.deps.db.tx("ov_app", (c) => createLinkForWorkOrder(c, { workOrderId: wo, placementId: "bio" }, { base: BASE }));
    const visitsBefore = (await h.su(`select count(*)::int n from ov.visits`))[0].n;
    const req = (method: string, headers: Record<string, string> = {}, code = link.code) => new Request(`${BASE}/r/${code}`, { method, headers: { "user-agent": CHROME, ...headers } });
    const ctx = (code = link.code) => ({ params: Promise.resolve({ code }) });

    const r = await redirectGET(req("GET", { referer: "https://www.youtube.com/watch?v=abc" }), ctx());
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe(link.targetUrl);
    expect(r.headers.get("cache-control")).toContain("no-store");
    expect((await redirectGET(req("GET"), ctx(link.code.toUpperCase()))).status).toBe(302); // typed in capitals
    expect((await redirectHEAD(req("HEAD"), ctx())).status).toBe(302);
    expect((await redirectGET(req("GET", { "sec-purpose": "prefetch" }), ctx())).status).toBe(302);
    expect((await redirectGET(req("GET", { "user-agent": "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)" }), ctx())).status).toBe(302);

    const clicks = await h.su(`select payload from ov.events_raw where source = 'redirect' and payload->>'code' = $1 order by received_at, id`, [link.code]);
    expect(clicks).toHaveLength(5); // raw
    expect(clicks.map((c) => c.payload.ingest.filter).sort()).toEqual(["link_scanner", "prefetch", "preview", null, null].sort());
    expect(clicks.filter((c) => !c.payload.ingest.filter)).toHaveLength(2); // filtered count
    expect(clicks.find((c) => c.payload.referrer)?.payload).toMatchObject({ type: "click", outcome: "redirected", referrer: "https://www.youtube.com", campaign_id: wo, placement_id: "bio", work_order_id: wo, method: "GET" });

    expect((await redirectGET(req("GET", {}, "zzzzzzzz"), ctx("zzzzzzzz"))).status).toBe(404);
    expect((await redirectGET(req("GET", {}, "../admin"), ctx("../admin"))).status).toBe(404);

    // A retired link answers 410 and still records the click.
    await h.su(`update ov.links set active = false where code = $1`, [link.code]);
    const gone = await redirectGET(req("GET"), ctx());
    expect(gone.status).toBe(410);
    expect(gone.headers.get("location")).toBeNull();
    expect((await h.su(`select count(*)::int n from ov.events_raw where source = 'redirect' and payload->>'outcome' = 'gone'`))[0].n).toBe(1);

    // Clicks never become visits.
    await convert();
    expect((await h.su(`select count(*)::int n from ov.visits`))[0].n).toBe(visitsBefore);
    expect((await h.su(`select count(*)::int n from ov.events_raw where source = 'redirect' and processed_at is not null`))[0].n).toBe(0);
  });
});
