/**
 * What the Opportunities screen counts (src/web/dashboard/overview.ts) and says (src/app/_lib/opportunity-words.ts):
 * buyer demand is a prospective customer speaking, as the engine qualified the finding, never a job advertisement, a
 * provider's pitch or partner recruitment that happens to be recent; every open item is in exactly one group, so the
 * groups add up; and a reason for waiting names what is missing.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { freshDb, type TestDb } from "../support/db";
import { TEST_HOST } from "../support/harness";
import { bootstrap } from "../../src/db/bootstrap";
import { qualify } from "../../src/families/qualify";
import type { Signal } from "../../src/roles/specs";
import { opportunityCounts, opportunityDetail, opportunityList, type OpportunityFilter, type OpportunityGroup } from "../../src/web/dashboard/overview";
import { FILTER, GROUP, GROUP_ORDER, groupBadge, needsWords, recordedReason, speaking, waitingFor, whyWaiting } from "../../src/app/_lib/opportunity-words";

const NOW = new Date("2027-01-04T12:00:00Z");
let t: TestDb;
let viewer: string;
const ID: Record<string, string> = {};

/** A finding as discovery stores it: the engine's own rule decides the intent it keeps (src/families/qualify.ts). */
async function finding(o: { signal?: Signal; said?: "buyer" | "not_buyer" | "unknown"; freshness?: string; who?: string; wants?: string; withdrawn?: boolean; strength?: number; quote?: string; bare?: boolean }): Promise<string> {
  const q = o.bare ? null : qualify(o.signal ?? null, o.said ?? "unknown");
  const meta = o.bare
    ? (o.freshness ? { freshness: o.freshness } : {})
    : { buyerIntent: q!.buyerIntent, ...(o.signal ? { signal: o.signal } : {}), ...(o.who ? { who: o.who } : {}), ...(o.wants ? { wants: o.wants } : {}), ...(q!.notDemand ? { notDemand: q!.notDemand } : {}), ...(o.freshness ? { freshness: o.freshness } : {}), ...(o.withdrawn ? { withdrawn: { at: NOW.toISOString(), why: "the page no longer says it" } } : {}) };
  return (await t.su.query(`insert into ov.findings (family, signal_ids, kind, summary, quote, url, observed_at, evidence_strength, meta) values ('02-research-listening', '{}', 'demand', 'A finding', $1, 'https://forum.example.test/t/1', $2, $3, $4) returning id`, [o.quote ?? "Some words from the page.", NOW, o.strength ?? 0.8, meta])).rows[0].id;
}
async function opportunity(key: string, o: { findings?: string[]; state?: string; workKind?: string; score?: number; meta?: Record<string, unknown>; decision?: Record<string, unknown> }): Promise<string> {
  const gate = (await t.su.query(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome) values ('intake', 'opportunity', $1, 'h', 'seller-rule/5', true, 'pass') returning id`, [key])).rows[0].id;
  const id = (
    await t.su.query(
      `insert into ov.opportunities (family, dedupe_key, origin, objective, owner_role, angle, products, channel, state, work_kind, score_value, finding_ids, decision, intake_gate_id, next_check_at, meta)
       values ('02-research-listening', $1, 'listening', 'buyer_acquisition', 'strategist', $2, '{marketplace}', null, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
      [key, `Angle for ${key}`, o.state ?? "scored", o.workKind ?? "original", o.score ?? 0.5, o.findings ?? [], o.decision ?? {}, gate, NOW, o.meta ?? {}],
    )
  ).rows[0].id as string;
  ID[key] = id;
  return id;
}
const asViewer = <T>(fn: (c: pg.PoolClient) => Promise<T>) => t.db.tx("ov_web", fn, { "ov.actor_user_id": viewer, "ov.actor_via": "dashboard" });

beforeAll(async () => {
  t = await freshDb();
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env: "test", projectRef: t.name, host: TEST_HOST, now: NOW });
  } finally {
    c.release();
  }
  viewer = (await t.su.query(`insert into ov.users (email, display_name, is_owner) values ('viewer@example.test', 'viewer', false) returning id`)).rows[0].id;
  await t.su.query(`insert into ov.user_roles (user_id, role) values ($1, 'viewer')`, [viewer]);

  await opportunity("hire", { score: 0.4, findings: [await finding({ signal: "buying_request", said: "buyer", freshness: "current", who: "owner of a Shopify store", wants: "someone to fix their product feed" })] });
  await opportunity("undated-buyer", { score: 0.9, findings: [await finding({ said: "buyer" })] }); // read before kinds were recorded; no freshness recorded
  await opportunity("old-question", { findings: [await finding({ signal: "question", said: "buyer", freshness: "older_open", who: "agency owner", wants: "to know how to report SEO results" })] });
  await opportunity("closed-problem", { findings: [await finding({ signal: "problem", said: "buyer", freshness: "closed" })] });
  await opportunity("job", { score: 0.95, findings: [await finding({ signal: "job_post", said: "buyer", freshness: "current", who: "a retailer's hiring manager", wants: "a full-time SEO manager" })] });
  await opportunity("pitch", { findings: [await finding({ signal: "vendor_promotion", said: "buyer", freshness: "current" })] });
  await opportunity("partners", { findings: [await finding({ signal: "partner_recruitment", said: "unknown", freshness: "current" })] });
  await opportunity("talk", { findings: [await finding({ signal: "discussion", said: "buyer", freshness: "current" })] });
  await opportunity("seller-question", { findings: [await finding({ signal: "question", said: "not_buyer", freshness: "current" })] });
  await opportunity("unclear-question", { findings: [await finding({ signal: "question", said: "unknown", freshness: "current" })] });
  await opportunity("bare", { findings: [await finding({ bare: true, freshness: "current" })] });
  await opportunity("withdrawn", { findings: [await finding({ signal: "buying_request", said: "buyer", freshness: "current", withdrawn: true })] });
  // The stronger finding decides: a job advertisement outranks the buyer's question beside it.
  await opportunity("mixed", { findings: [await finding({ signal: "question", said: "buyer", freshness: "current", strength: 0.3 }), await finding({ signal: "job_post", said: "buyer", freshness: "current", strength: 0.9 })] });
  await opportunity("page", { workKind: "modify_published", findings: [await finding({ signal: "buying_request", said: "buyer", freshness: "current" })] });
  await opportunity("piece", { findings: [await finding({ signal: "problem", said: "buyer", freshness: "current" })], meta: { campaignId: "00000000-0000-4000-8000-000000000001", campaignKey: "cc-first-plan", assetKey: "a1", campaignAsset: true }, decision: { reason: "written as a private draft: its campaign is a proposal until a person approves it", campaign: "ready" } });
  await opportunity("own", { findings: [] });
  await opportunity("needs", { findings: [await finding({ signal: "buying_request", said: "buyer", freshness: "current" })], decision: { reason: "not ready: no granted channel or verified destination", needs: { operations: [{ channel: "linkedin", operation: "linkedin.org.posts.create", kind: "original" }, { channel: "x", operation: "x.posts.create", kind: "original" }], destination: true } } });
  await opportunity("turned-down", { state: "declined", findings: [await finding({ signal: "buying_request", said: "buyer", freshness: "current" })], decision: { reason: "does not qualify: evidence" } });
  await opportunity("done", { state: "acted", findings: [await finding({ signal: "buying_request", said: "buyer", freshness: "current" })] });
});
afterAll(async () => t?.drop());

const EXPECTED: Record<OpportunityGroup, string[]> = {
  demand: ["hire", "undated-buyer", "needs"],
  older: ["old-question", "closed-problem"],
  other: ["job", "pitch", "partners", "talk", "seller-question", "mixed"],
  unclear: ["unclear-question", "bare", "withdrawn"],
  campaign: ["piece"],
  own: ["own"],
  pages: ["page"],
};
const keysOf = (ids: string[]) => ids.map((id) => Object.entries(ID).find(([, v]) => v === id)![0]);

describe("what the Opportunities screen counts", () => {
  it("every open item is in exactly one group, and the groups add up to all that is open", async () => {
    const counts = await asViewer((c) => opportunityCounts(c));
    for (const g of GROUP_ORDER) expect(counts[g], g).toBe(EXPECTED[g].length);
    expect(GROUP_ORDER.reduce((n, g) => n + counts[g], 0)).toBe(counts.open);
    expect(counts.open).toBe(17);
    expect(counts.declined).toBe(1);
    expect(counts.all).toBe(19); // the one acted on is in no open group and is not turned down
    for (const g of GROUP_ORDER) {
      const list = await asViewer((c) => opportunityList(c, g, 50));
      expect(list.total, g).toBe(counts[g]);
      expect(keysOf(list.rows.map((r) => r.id)).sort(), g).toEqual([...EXPECTED[g]].sort());
      expect(list.rows.every((r) => r.group === g), g).toBe(true);
    }
    // Every filter the screen offers says what it counts.
    for (const f of [...GROUP_ORDER, "open", "declined"] as OpportunityFilter[]) expect(FILTER[f].counts.length, f).toBeGreaterThan(40);
  });

  it("buyer demand is a prospective customer speaking, never something recent that is somebody else's business", async () => {
    const demand = (await asViewer((c) => opportunityList(c, "demand", 50))).rows;
    expect(demand.every((r) => r.demand === "yes" && r.buyerIntent === "buyer")).toBe(true);
    // A job advertisement, a provider's pitch, partner recruitment and general talk are recent and are not demand.
    const other = Object.fromEntries((await asViewer((c) => opportunityList(c, "other", 50))).rows.map((r) => [keysOf([r.id])[0]!, r]));
    expect(other.job).toMatchObject({ demand: "no", signal: "job_post", freshness: "current", who: "a retailer's hiring manager", wants: "a full-time SEO manager", notDemand: expect.stringContaining("job advertisement") });
    expect(speaking(other.job!)).toMatchObject({ who: "A retailer's hiring manager", wants: "A full-time SEO manager", kind: "Job advertisement", verdict: "Not buyer demand. A job advertisement: an employer hiring staff, not a buyer of a service." });
    expect(speaking(other.pitch!).verdict).toBe("Not buyer demand. A provider advertising their own services, not a buyer.");
    expect(speaking(other.partners!).verdict).toMatch(/^Not buyer demand\. An invitation to join someone else's partner or affiliate programme/);
    expect(speaking(other.talk!)).toMatchObject({ kind: "General discussion", verdict: "Not buyer demand. Nobody in it states a need of their own, so it is background and not a request." });
    expect(speaking(other["seller-question"]!)).toMatchObject({ kind: "Asking a question", verdict: "Not buyer demand. The reader found that the writer is not a prospective customer." });
    expect(other.mixed).toMatchObject({ demand: "no", signal: "job_post" });
    expect(groupBadge(other.job!)).toEqual({ label: "Not buyer demand", tone: "warn" });
    // Who is speaking and what they want, in plain words, on real demand.
    const hire = demand.find((r) => r.id === ID.hire)!;
    expect(speaking(hire)).toEqual({ who: "Owner of a Shopify store", wants: "Someone to fix their product feed", kind: "Asking to buy or hire", verdict: "A prospective customer is speaking. Overvoid counts this as buyer demand." });
    expect(groupBadge(hire)).toEqual({ label: "Buyer demand", tone: "brand" });
    // An older or closed discussion is a lasting topic, named as what it is.
    const older = (await asViewer((c) => opportunityList(c, "older", 50))).rows;
    expect(older.map((r) => groupBadge(r).label).sort()).toEqual(["Closed discussion", "Older topic"]);
  });

  it("what is not known stays unknown, and is not counted as demand", async () => {
    const unclear = Object.fromEntries((await asViewer((c) => opportunityList(c, "unclear", 50))).rows.map((r) => [keysOf([r.id])[0]!, r]));
    expect(unclear["unclear-question"]).toMatchObject({ demand: "unknown", signal: "question", buyerIntent: "unknown" });
    expect(speaking(unclear["unclear-question"]!)).toMatchObject({ who: "The text does not show who is writing", wants: "They ask for nothing", verdict: "Not counted as buyer demand: the text does not show whether the writer is a prospective customer." });
    expect(unclear.bare).toMatchObject({ demand: "unknown", signal: null, buyerIntent: null, who: null });
    expect(speaking(unclear.bare!)).toEqual({ who: "Not recorded", wants: "Not recorded", kind: "Not recorded", verdict: "Not counted as buyer demand: the records do not say who is speaking." });
    // Evidence that was withdrawn no longer speaks for the item.
    expect(unclear.withdrawn).toMatchObject({ demand: null, quote: null });
    expect((await asViewer((c) => opportunityList(c, "own", 50))).rows[0]).toMatchObject({ demand: null, group: "own" });
  });

  it("lists buyer demand first and what is not demand last, whatever the scores", async () => {
    const open = (await asViewer((c) => opportunityList(c, "open", 50))).rows;
    const groups = open.map((r) => r.group);
    const rank = ["demand", "older", "campaign", "own", "unclear", "other", "pages"];
    expect(groups).toEqual([...groups].sort((a, b) => rank.indexOf(a) - rank.indexOf(b)));
    // The job advertisement has the highest score of all and still comes after every buyer.
    expect(keysOf([open[0]!.id])[0]).toBe("undated-buyer");
    expect(open.findIndex((r) => r.id === ID.job)).toBeGreaterThan(open.findIndex((r) => r.id === ID["closed-problem"]));
    const paged = [...(await asViewer((c) => opportunityList(c, "open", 5, 0))).rows, ...(await asViewer((c) => opportunityList(c, "open", 50, 5))).rows];
    expect(paged.map((r) => r.id)).toEqual(open.map((r) => r.id));
  });

  it("a campaign's piece and a page update are Overvoid's own proposals, counted once and linked to what they belong to", async () => {
    const piece = (await asViewer((c) => opportunityList(c, "campaign", 50))).rows[0]!;
    expect(piece).toMatchObject({ group: "campaign", campaignKey: "cc-first-plan", demand: "yes" });
    expect(whyWaiting(piece)).toBe("Written as a private draft, because its campaign is still a proposal. The draft can never be sent. Once a person approves the campaign, Overvoid can prepare this piece for publishing.");
    const detail = (await asViewer((c) => opportunityDetail(c, ID.piece!)))!;
    expect(detail).toMatchObject({ group: "campaign", campaignKey: "cc-first-plan", campaignState: "ready" });
    expect(detail.evidence[0]).toMatchObject({ signal: "problem", buyerIntent: "buyer", demand: "yes" });
    const page = (await asViewer((c) => opportunityList(c, "pages", 50))).rows[0]!;
    expect(page.group).toBe("pages");
    expect((await asViewer((c) => opportunityList(c, "demand", 50))).rows.some((r) => r.id === page.id)).toBe(false);
    // Each finding of a mixed item says for itself whether a prospective customer is speaking.
    const mixed = (await asViewer((c) => opportunityDetail(c, ID.mixed!)))!;
    expect(mixed.evidence.map((e) => [e.signal, e.demand])).toEqual([["job_post", "no"], ["question", "yes"]]);
  });

  it("says what an item waits for, and never shows the internal phrase", async () => {
    const needs = (await asViewer((c) => opportunityDetail(c, ID.needs!)))!;
    expect(needs.needs).toEqual({ operations: [{ channel: "linkedin", operation: "linkedin.org.posts.create", kind: "original" }, { channel: "x", operation: "x.posts.create", kind: "original" }], destination: true });
    // What selection recorded exactly wins over the reason's text.
    expect(whyWaiting(needs)).toBe("It waits for two things. No account has been given permission to publish or send it. It could go out as: LinkedIn post, X post. And no verified page exists to send people to. Nothing is sent meanwhile.");
    expect(needsWords({ operations: [], destination: true })).toMatch(/^It waits for a verified page to send people to\./);
    expect(needsWords({ operations: [{ channel: "email", operation: "getresponse.newsletters.send", kind: "newsletter" }], destination: false })).toBe("It waits for permission: no account has been given permission to publish or send it. It could go out as: Newsletter on Email. Nothing is sent meanwhile. A private draft can still be written.");
    const phrase = "not ready: no granted channel or verified destination";
    const plain = whyWaiting({ reason: phrase, state: "scored", needs: null })!;
    expect(plain).toContain("no account has been given permission to publish or send this kind of piece, or no verified page exists to send people to");
    for (const text of [plain, recordedReason(phrase), whyWaiting(needs)!]) expect(text).not.toMatch(/granted channel|verified destination/);
    expect(recordedReason(phrase)).toBe("not ready: no account has been given permission to publish or send this kind of piece, or no verified page exists to send people to");
    // Deliberate states read as decisions, not faults.
    expect(waitingFor("kept as evidence: one person's request on community.shopify.com, which Overvoid cannot answer there; a broadcast post about one person's thread is not made, and the strategy reads the request with the rest of the evidence")).toBe(
      "Kept as evidence, on purpose. This is one person's request on community.shopify.com, and Overvoid cannot answer there. It does not turn one person's thread into a public post about them. The strategy reads the request with the rest of the evidence.",
    );
    expect(waitingFor("not ready: no verified page to send readers to, or a form Overvoid does not write itself")).toMatch(/no verified page exists to send readers to, or it is a kind of piece Overvoid does not write itself/);
    expect(waitingFor("its campaign was declined")).toBe("Its campaign was declined, so this piece was set aside.");
    expect(waitingFor("not ready: waiting for a healthy destination for command_center, legiit_leads")).toMatch(/no page recorded for Command Center, Legiit Leads is verified as working/);
    // A reason this module has no words for falls back to the shared ones, and a turned-down item keeps its reason.
    expect(whyWaiting({ reason: "waiting for an account that may publish", state: "scored", needs: null })).toBe("Waiting for an account that may publish.");
    const declined = (await asViewer((c) => opportunityList(c, "declined", 50))).rows[0]!;
    expect(whyWaiting(declined)).toBe("It was too weak: the evidence was thin.");
    expect(GROUP.demand.counts).toMatch(/prospective customer speaking now/);
  });
});
