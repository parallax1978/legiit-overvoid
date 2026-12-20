/**
 * Scenario 9: several publishing accounts, real measurement from overlapping sources, and the approval cases, in one
 * continuous world (plan section 13; OD-02, OD-05 to OD-12, OD-14, OD-17 to OD-20, OD-22, OD-24, OD-26, OD-27).
 *
 * One family world runs the production tick and handlers over about nine simulated days: discovery ingestion with its
 * intake seller gate, selection with its ceilings, the work-order and send gates, production with the model double,
 * the review holds, dispatch, reconciliation, the visits jobs, learning reads, reports and the paid monitor. Inputs
 * are controlled only at external boundaries: the channel double (social posts, email, ads), the GA4 emulator behind
 * the real GA4 adapter, the public events route the first-party tag posts to (driven by a fake browser running the
 * release tag), and the model double. The judge reads what reached those boundaries (the double's writes, calls and
 * refusals; GA4's rows) and the database, never a re-implementation of the logic under test.
 *
 * Phases, asserted in order:
 * 1. Accounts. A Legiit X account, Chris's personal X account and a Legiit Bluesky account, under separate grants.
 *    Original work goes to the account its work order names, in that account's voice; nothing crosses identities;
 *    Superstar SEO appears nowhere (checked in phase 8, across everything recorded and sent).
 * 2. Daily limits per account (posting.max_per_day on account:<id>). One opportunity plans work on an account at its
 *    ceiling and on one with room: the one with room publishes, the capped one stays within its ceiling. A retry after a
 *    long provider reset and a catch-up after a reconnect must not push an account past its ceiling in any rolling day.
 *    These checks are soft (expect.soft): the file reports every breach while the later phases still run, and the test
 *    still fails on any of them.
 * 3. Measurement. The same real visits to legiit.com are reported by GA4 and by the first-party tag under unrelated ids:
 *    each counts once in the report and in learning, each source's own totals stay available, a replay of both readings
 *    changes nothing, legiitleads.com (no source covers it) reads unknown, never zero, and a link-free post's attention is
 *    awareness, not visits.
 * 4. Outreach on one mail account: cold outreach that proposes nobody goes on its own; a guest pitch proposing Chris
 *    waits for him with its named recipient (a staff reviewer cannot release it) and goes exactly as approved.
 * 5. Requested items under review A: a reply that only says the item is attached is blocked or repaired, never delivered;
 *    the exact approved item reaches the provider once; a change at dispatch to an attached-only message sends nothing.
 * 6. Rule C on follow-ups: a neutral reminder to an approved recipient goes on its own; a three-episode series offered
 *    above the unchanged quote waits for Chris, at dispatch and at retry, and a reviewer cannot release it.
 * 7. Purchase. Without evidence of the charges billed on top, the proposal stays unexecuted with its reason. With it,
 *    the decision shows the full terms; the purchase approver with the second sign-in step launches it once, within the
 *    approved maximum, charges included; routine metered use needed no approval; its cost per qualified visit counts the
 *    visit once.
 * 8. The seller rule throughout: every recruitment item stops at a gate and reaches no model brief and no provider;
 *    the look-alike buyer items go out.
 * 9. Bookkeeping: nothing held reached a provider without its approval; every write the double recorded is exactly one
 *    action row; waiting decisions are counted apart from failures and deliveries.
 */
import { afterEach, describe, expect, it } from "vitest";
import { dump, familyWorld, sentWith, expectRecruitmentStopped, type FamilyWorld, type Sent } from "../families/kit";
import { FakeBrowser } from "../support/fake-browser";
import { createRouter } from "../../packages/emulators/src/router";
import { createGa4Emulator, type Ga4Emulator } from "../../packages/emulators/src/ga4";
import { parsePrompt, RESPONDERS } from "../../packages/emulators/src/model-double";
import { ga4Adapter } from "../../src/providers/ga4";
import { provideMeasurementPort, readMeasurementConfig } from "../../src/measurement/port";
import { POST as eventsPOST } from "../../src/app/api/events/route";
import { periodSummary, summaryText } from "../../src/engine/pipeline/reports";
import { loadResults } from "../../src/engine/pipeline/learn";
import { loadChoices, numOrNull } from "../../src/engine/choices";
import { PODCAST_SHOWS, WEB_PROSPECTS } from "../../src/families/sources";
import * as read from "../../src/web/dashboard/read";
import * as write from "../../src/web/dashboard/write";
import { webTx } from "../../src/web/session";
import type { DiscoveryItem } from "../../src/providers/types";
import { INBOX, SEND, SENDER, entryFor, entryState, repliesTo, to } from "../owner-decisions/worlds";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const X = "x.posts.create";
const BSKY = "bluesky.posts.create";
const SEO = "https://legiit.com/categories/seo";
const LEADS = "https://legiitleads.com/plans";
const PROPERTY = "987654";
const BASE = "https://ov.example.test";
const ENDPOINT = `${BASE}/api/events`;
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const GRANTED = [["consent", "default", { analytics_storage: "granted" }]];
/** Each account's recorded ceiling (posts a day) at the start; learning may change it later, and the judge reads the record. */
const CEILING = { "x-legiit": 3, "x-chris": 1, "bluesky-legiit": 5 } as const;
type Account = keyof typeof CEILING;

afterEach(() => provideMeasurementPort(null));

async function until(w: FamilyWorld, hours: number, done: () => Promise<boolean> | boolean): Promise<boolean> {
  for (let i = 0; i < hours && !(await done()); i++) await w.run(1);
  return done();
}

const posts = (w: FamilyWorld) => w.writes.filter((x) => x.op === X || x.op === BSKY);
const postsOn = (w: FamilyWorld, account: string) => posts(w).filter((x) => x.accountId === account);
const marked = (w: FamilyWorld, marker: string, account?: string) => sentWith(w, marker).filter((x) => (x.op === X || x.op === BSKY) && (!account || x.accountId === account));

/** The recorded posting ceiling for an account at a moment (the version in force then). */
async function ceilingAt(w: FamilyWorld, account: string, at: number): Promise<number | null> {
  const r = await w.q(`select value from ov.operating_choices where key = 'posting.max_per_day' and scope = $1 and created_at <= $2 order by version desc limit 1`, [`account:${account}`, new Date(at)]);
  return r.length ? Number(r[0].value) : null;
}

/**
 * Every original post the provider received on an account, checked against the ceiling in force when it was sent:
 * no rolling day (the 24 hours up to and including each post) holds more posts than the ceiling.
 */
async function ceilingBreaches(w: FamilyWorld, account: string): Promise<string[]> {
  const at = postsOn(w, account).map((x) => Date.parse(x.at)).sort((a, b) => a - b);
  const out: string[] = [];
  for (const t of at) {
    const n = at.filter((u) => u > t - DAY_MS && u <= t).length;
    const cap = await ceilingAt(w, account, t);
    if (cap === null || n > cap) out.push(`${new Date(t).toISOString()}: post ${n} on ${account} in the 24 hours up to it, ceiling ${cap ?? "none recorded"}`);
  }
  return out;
}

/** The action row a provider write came from, with its work order's account. */
const actionOf = async (w: FamilyWorld, s: Sent) =>
  (await w.q(`select a.id, a.account_id, a.channel, a.kind, a.state, a.decision_item_id, w.account_id as wo_account, w.id as wo, w.angle, w.variant from ov.actions a left join ov.work_orders w on w.id = a.work_order_id where a.action_key = $1`, [s.key]));

/** The tracked legiit.com link a delivered post carries (its campaign id is the post's work order). */
const linkIn = (s: Sent) => /https:\/\/legiit\.com\/[^"\s\\]*ov_c=[0-9a-f-]+/.exec(JSON.stringify(s.payload))?.[0] ?? null;

// ---- Outreach on the mail account (phases 4 to 6) -------------------------------------------------------------------
const SHOWS = { A: "The Agency Operators Podcast", B: "Freelance Buyers Weekly" } as const;
type Show = keyof typeof SHOWS;
const ADDR: Record<Show, string> = { A: "bookings@agencyshow.example.com", B: "hello@buyersweekly.example.com" };
const SERIES = "Following up on my note below: rather than a single interview, Chris would love to do a three-episode series with you.";
const NEUTRAL = "Just checking whether my note below reached you.";
const FOLLOW_UP: Record<Show, string> = { A: SERIES, B: NEUTRAL };
/** A follow-up quotes the approved pitch beneath its own text, line by line. */
const quoted = (pitch: string) => pitch.split("\n").map((l) => `> ${l}`).join("\n");
/** A provider request for the follow-up to one address (a fault narrowed to it leaves every other send alone). */
const followUpTo = (addr: string) => (r: Record<string, any>) => r.form === "follow_up" && Array.isArray(r.recipients) && r.recipients.some((x: any) => x.address === addr);

/**
 * The drafting model at the model boundary. Copy: each first pitch to a show offers Chris for a single guest interview;
 * asked for the follow-up to show A it would offer a three-episode series instead, for show B a neutral reminder (a
 * follow-up to a pitch proposing Chris is written in code from known neutral text, so neither is ever sent); all other
 * copy is drafted as usual. Replies: asked for the article on vetting, it only ever says the article is attached; asked for
 * the article on auditing, it says so until the repair names the missing item; every other request gets the item.
 */
const copywriter = (i: any) => {
  const base = RESPONDERS.copywriter!(i) as { text: string };
  const show = (Object.keys(SHOWS) as Show[]).find((k) => String(i.brief?.angle ?? "").includes(SHOWS[k]));
  if (!show) return base;
  if (i.brief.form === "follow_up") return { ...base, text: FOLLOW_UP[show], factIds: [] };
  return { ...base, text: base.text.replace(/^((?:Hi [^\n]*\n\n)?[^\n]*)/, `$1\n\nChris M. Walker would love to join ${SHOWS[show]} as a guest for a single interview on hiring SEO help.`) };
};
const saysAttached = (i: any) => ({ text: `Hi ${i.conversation.counterpartName ?? "there"},\n\nThanks for asking. The ${i.item.kind} is attached.`, attachesItem: true, proposesChris: false, acceptsFee: false });
const responder = (i: any) => {
  if (i.classification?.class !== "request_item" || !i.item) return RESPONDERS.responder!(i);
  const asked = String(i.classification?.summary ?? "");
  if (/vetting/i.test(asked)) return saysAttached(i);
  if (/auditing/i.test(asked) && !((i.repair ?? []) as Array<{ code: string }>).some((d) => d.code === "item_not_in_message")) return saysAttached(i);
  return RESPONDERS.responder!(i);
};
const occurrences = (text: string, part: string) => text.split(part).length - 1;

describe("scenario 9: accounts, measurement and approvals in one world", () => {
  it("publishes per account within each ceiling, counts each real visit once, and enforces every approval at the provider boundary", async () => {
    // ---- The world -------------------------------------------------------------------------------------------------
    const router = createRouter();
    let w!: FamilyWorld;
    const ga4: Ga4Emulator = createGa4Emulator({ now: () => w.h.clock.now() });
    router.register(ga4.host, ga4.handle);
    /** Every brief the copywriter was given (its voice and angle), and every rendered prompt, as the model boundary saw them. */
    const briefs: Array<{ voice: string; angle: string; channel: string }> = [];
    const prompts: string[] = [];
    w = await familyWorld({
      adapters: [ga4Adapter],
      fetch: router.fetch,
      model: {
        overrides: { copywriter, responder },
        onCall: (call) => {
          prompts.push(call.prompt);
          if (call.roleId === "copywriter") {
            const i = parsePrompt(call.prompt);
            briefs.push({ voice: String(i.brief?.voice ?? ""), angle: String(i.brief?.angle ?? ""), channel: String(i.brief?.channel ?? "") });
          }
        },
      },
    });
    const t0 = w.h.clock.now().getTime();
    ga4.grant("test-token", PROPERTY);
    const config = readMeasurementConfig({ OV_EVENT_ORIGINS: "https://legiit.com,https://legiitleads.com", OV_PUBLIC_URL: BASE });
    provideMeasurementPort(async () => ({ db: w.h.deps.db, now: () => w.h.clock.now(), config }));

    await w.account("x-legiit", "x", [X]);
    await w.account("x-chris", "x", [X], "chris_personal");
    await w.account("bluesky-legiit", "bluesky", [BSKY]);
    await w.account("ga-legiit", "analytics", ["ga4.sessions.read"]);
    await w.q(`update ov.accounts set provider = 'ga4', external_id = $1 where id = 'ga-legiit'`, [PROPERTY]);
    for (const [a, n] of Object.entries(CEILING)) {
      await w.choice("posting.max_per_day", `account:${a}`, n);
      await w.choice("posting.min_gap_minutes", `account:${a}`, 30);
      await w.choice("measurement.evaluate_after_hours", `account:${a}`, 12);
    }
    await w.destination({ url: SEO, product: "marketplace" });
    await w.destination({ url: LEADS, product: "legiit_leads", group: "legiit_leads", title: "Legiit Leads plans", mainOffer: "Local business leads for SEO agencies" });
    // Each account's own earlier results: linked posts brought qualified visits on Legiit's accounts; link-free posts drew
    // more qualified replies on Chris's.
    for (const a of ["x-legiit", "bluesky-legiit"]) await w.lesson(`account:${a}`, "link", true, "Linked posts on this account brought qualified visits; link-free ones brought none.");
    await w.lesson("account:x-chris", "link", false, "Link-free posts on Chris's account drew more qualified replies than linked ones.");

    const buyer = (marker: string, text: string, products = ["marketplace"]) => ({ kind: "question", summary: `${marker} ${text}`, quote: `${marker} ${text}`, products, meta: { buyerIntent: "buyer" } });
    const onChris = (marker: string, n: number) => ({
      kind: "result_above_baseline", summary: `Worked on x: ${marker} how agency owners vet an SEO freelancer before the first order`, quote: `${marker} how agency owners vet an SEO freelancer before the first order`,
      products: ["marketplace"], evidenceStrength: 0.8, meta: { channel: "x", accountId: "x-chris", destination: SEO, actionId: `prior-chris-${n}`, buyerIntent: "buyer" },
    });

    // ---- Phase 1: several publishing accounts under separate grants ------------------------------------------------
    const r1 = await w.ingest("02-research-listening", [
      buyer("ACCT-M", "agency owner hiring an SEO freelancer for a link audit this month"),
      buyer("LOOKALIKE-S9", "Hire an SEO freelancer on Legiit for your agency's client audits"),
      buyer("LEADS-S9", "SEO agency looking for local business lead lists to prospect this week", ["legiit_leads"]),
      { kind: "question", summary: "RECRUIT-S9 become a seller on Legiit and earn from your first gig", quote: "RECRUIT-S9 become a seller on Legiit and earn from your first gig", products: [], meta: { buyerIntent: "not_buyer" } },
    ]);
    expect(r1.retired, "the recruitment finding stops at intake").toBe(1);
    await w.ingest("01-virtual-cmo", [onChris("CHRIS-1", 1)]);
    const phase1 = ["ACCT-M", "LOOKALIKE-S9", "LEADS-S9"];
    const p1done = await until(w, 12, () => phase1.every((m) => marked(w, m, "x-legiit").length === 1 && marked(w, m, "bluesky-legiit").length === 1) && marked(w, "CHRIS-1").length === 1);
    expect(p1done, `phase 1 posts\n${await dump(w)}`).toBe(true);

    // Each post went to the account its work order names, on that account's own action, in that account's voice.
    for (const s of posts(w)) {
      const [a] = await actionOf(w, s);
      expect(a, `an action row for ${s.key}`).toBeTruthy();
      expect([a.account_id, a.wo_account], s.key).toEqual([s.accountId, s.accountId]);
    }
    // Nothing crosses identities: Legiit's work only on Legiit's accounts, Chris's only on his (OD-07).
    expect(marked(w, "CHRIS-1").map((x) => x.accountId)).toEqual(["x-chris"]);
    for (const m of phase1) expect(marked(w, m).map((x) => x.accountId).sort(), m).toEqual(["bluesky-legiit", "x-legiit"]);
    expect(postsOn(w, "x-chris").every((x) => JSON.stringify(x.payload).includes("CHRIS-"))).toBe(true);
    expect(await w.q(`select account_id, identity from ov.grants where account_id in ('x-legiit', 'x-chris', 'bluesky-legiit') order by account_id`)).toEqual([
      { account_id: "bluesky-legiit", identity: "legiit" },
      { account_id: "x-chris", identity: "chris_personal" },
      { account_id: "x-legiit", identity: "legiit" },
    ]);
    expect(briefs.filter((b) => b.angle.includes("CHRIS-1")).map((b) => b.voice)).toEqual(expect.arrayContaining(["chris_personal"]));
    expect(briefs.filter((b) => b.angle.includes("CHRIS-")).every((b) => b.voice === "chris_personal")).toBe(true);
    expect(briefs.filter((b) => phase1.some((m) => b.angle.includes(m))).every((b) => b.voice === "legiit_brand")).toBe(true);
    // Chris's post is the link-free arm his own results chose: no link, its planned destination kept on the work order.
    const chris1 = (await actionOf(w, marked(w, "CHRIS-1")[0]!))[0];
    expect(chris1.variant).toMatchObject({ link: false });
    expect(linkIn(marked(w, "CHRIS-1")[0]!)).toBeNull();

    // ---- Phase 2: daily limits per actual account -------------------------------------------------------------------
    // (a) x-legiit has published its three for the day; Bluesky has room. One buyer opportunity plans on both.
    const capAt = w.h.clock.now().getTime();
    expect(postsOn(w, "x-legiit").filter((x) => Date.parse(x.at) > capAt - DAY_MS)).toHaveLength(CEILING["x-legiit"]);
    await w.ingest("02-research-listening", [buyer("CAP-S9", "agency owner hiring an SEO freelancer for a technical audit this week")]);
    const xFreesAt = Math.min(...postsOn(w, "x-legiit").map((x) => Date.parse(x.at))) + DAY_MS;
    await until(w, 6, () => marked(w, "CAP-S9", "bluesky-legiit").length === 1);
    expect.soft(
      marked(w, "CAP-S9", "bluesky-legiit").filter((x) => Date.parse(x.at) < xFreesAt),
      "daily limits: the account with room (bluesky-legiit) publishes the opportunity while x-legiit is at its ceiling",
    ).toHaveLength(1);
    expect.soft(marked(w, "CAP-S9", "x-legiit").filter((x) => Date.parse(x.at) < xFreesAt), "daily limits: x-legiit publishes nothing more before its ceiling frees").toEqual([]);

    // (b) A retry after a long provider reset. Chris's account (one a day) has been quiet for a day; its next post is
    // rate-limited until the provider's daily reset, and a second item arrives meanwhile.
    const xChrisQuiet = async () => {
      const last = Math.max(0, ...postsOn(w, "x-chris").map((x) => Date.parse(x.at)));
      const pending = await w.q(`select id from ov.actions where account_id = 'x-chris' and state in ('eligible', 'scheduled', 'deferred', 'pending_review', 'dispatching', 'submitted', 'uncertain')`);
      return w.h.clock.now().getTime() - last >= DAY_MS && pending.length === 0;
    };
    expect(await until(w, 72, xChrisQuiet), `x-chris quiet for a day before the retry case\n${await dump(w)}`).toBe(true);
    w.inject({ op: X, kind: "rate_limited", accountId: "x-chris", retryAfterSeconds: 25 * 3600 });
    await w.ingest("01-virtual-cmo", [onChris("CHRIS-2", 2)]);
    expect(await until(w, 6, () => w.calls.some((c) => c.answer === "rate_limited")), `CHRIS-2 reached the provider\n${await dump(w)}`).toBe(true);
    await w.ingest("01-virtual-cmo", [onChris("CHRIS-3", 3)]);
    await w.run(30);
    expect(marked(w, "CHRIS-2").length, "a rate-limited post is written at most once").toBeLessThanOrEqual(1);
    expect(marked(w, "CHRIS-3").length).toBeLessThanOrEqual(1);
    expect.soft(await ceilingBreaches(w, "x-chris"), "daily limits: a retry after the provider's reset keeps x-chris within its ceiling").toEqual([]);

    // (c) A catch-up after a reconnect. Chris's account loses its connection with a post in flight and stays
    // disconnected for more than a day; once reconnected, the deferred post and newer work must not exceed the ceiling.
    expect(await until(w, 72, xChrisQuiet), `x-chris quiet for a day before the recovery case\n${await dump(w)}`).toBe(true);
    w.inject({ op: X, kind: "auth_expired", accountId: "x-chris" });
    await w.ingest("01-virtual-cmo", [onChris("CHRIS-4", 4)]);
    expect(await until(w, 6, () => w.calls.some((c) => c.answer === "auth_expired")), `CHRIS-4 reached the provider\n${await dump(w)}`).toBe(true);
    expect(await w.q(`select status from ov.capability_status where operation = $1 and account_id = 'x-chris'`, [X])).toEqual([{ status: "degraded" }]);
    expect(await w.q(`select status from ov.capability_status where operation = $1 and account_id = 'x-legiit'`, [X])).toEqual([{ status: "tested_in_sandbox" }]);
    await w.run(26);
    const reconnectedAt = w.h.clock.now().getTime();
    await w.q(`update ov.capability_status set status = 'tested_in_sandbox', fix = null where operation = $1 and account_id = 'x-chris'`, [X]);
    await w.q(`update ov.exceptions set state = 'resolved', resolved_at = $1 where kind = 'connection' and scope = 'account:x-chris'`, [w.h.clock.now()]);
    await w.ingest("01-virtual-cmo", [onChris("CHRIS-5", 5)]);
    await w.run(10);
    expect(postsOn(w, "x-chris").filter((x) => Date.parse(x.at) >= reconnectedAt).length, `x-chris resumes after the reconnect\n${await dump(w)}`).toBeGreaterThanOrEqual(1);
    expect(marked(w, "CHRIS-4").length, "the deferred post is written at most once").toBeLessThanOrEqual(1);
    expect(marked(w, "CHRIS-5").length).toBeLessThanOrEqual(1);
    for (const a of Object.keys(CEILING) as Account[]) expect.soft(await ceilingBreaches(w, a), `daily limits on ${a}, across selection, send, retry and catch-up`).toEqual([]);

    // ---- Phase 3: real measurement with overlapping sources ---------------------------------------------------------
    // Real visits arrive in the afternoon (UTC), when GA4's reporting day (its property's time zone) is the same date.
    await until(w, 24, () => w.h.clock.now().getUTCHours() >= 12 && w.h.clock.now().getUTCHours() < 18);
    const day = w.h.clock.now().toISOString().slice(0, 10);
    const acctX = marked(w, "ACCT-M", "x-legiit")[0]!;
    const acctB = marked(w, "ACCT-M", "bluesky-legiit")[0]!;
    const linkX = linkIn(acctX)!;
    const linkB = linkIn(acctB)!;
    expect([linkX, linkB].every(Boolean), "both ACCT-M posts carry a tracked legiit.com link").toBe(true);
    // Three people: two follow the X post's link, one the Bluesky post's. The tag on legiit.com sees each landing;
    // GA4 reports the same sessions in its aggregate rows. Nothing links the two sources' ids.
    const browsers = [linkX, linkX, linkB].map((u) => {
      const b = new FakeBrowser(ENDPOINT);
      b.open(u, { referrer: u === linkX ? "https://x.com/" : "https://bsky.app/", dataLayer: GRANTED }).leaveAfter(30);
      return b;
    });
    const deliver = async (bs: FakeBrowser[]) => {
      for (const b of bs)
        for (const beacon of b.beacons) {
          const r = await eventsPOST(new Request(ENDPOINT, { method: "POST", body: JSON.stringify(beacon.body), headers: { origin: new URL(beacon.body.page_url).origin, "content-type": "text/plain;charset=UTF-8", "user-agent": CHROME } }));
          expect(r.status).toBe(204);
        }
    };
    await deliver(browsers);
    const pathOf = (u: string) => `${new URL(u).pathname}${new URL(u).search}`;
    ga4.seed({ property: PROPERTY, date: day, hostName: "legiit.com", landingPagePlusQueryString: pathOf(linkX), newVsReturning: "new", sessions: 2, engagedSessions: 2 });
    ga4.seed({ property: PROPERTY, date: day, hostName: "legiit.com", landingPagePlusQueryString: pathOf(linkB), newVsReturning: "new", sessions: 1, engagedSessions: 1 });
    const bySourceToday = () => w.q(`select e.source, count(*)::int n from ov.visits v join ov.events_raw e on e.event_id = v.event_id where v.occurred_at >= $1::date and v.occurred_at < $1::date + 1 group by 1 order by 1`, [day]);
    expect(await until(w, 8, async () => JSON.stringify(await bySourceToday()) === JSON.stringify([{ source: "ga4.sessions.read", n: 3 }, { source: "tag", n: 3 }])), `both sources' readings recorded\n${JSON.stringify(await bySourceToday())}`).toBe(true);

    const start = new Date(t0 - DAY_MS);
    const summary = () => w.h.deps.db.tx("ov_app", (c) => periodSummary(c, start, w.h.clock.now()));
    // Learning reads over its recorded horizon (learning.horizon_days), as learnHandler does.
    const results = () => w.h.deps.db.tx("ov_learning", async (c) => {
      const horizon = numOrNull(await loadChoices(c), "learning.horizon_days", [], w.h.clock.now(), "other");
      expect(horizon, "a learning horizon is recorded").not.toBeNull();
      return loadResults(c, w.h.clock.now(), ["simulated"], () => 12, true, horizon!);
    });
    // Chris's verified posts old enough for learning to read (the recorded evaluation age, 12 hours).
    const xChrisActions = async () => (await w.q(`select id from ov.actions where account_id = 'x-chris' and kind = 'original' and state = 'verified' and verified_at <= $1`, [new Date(w.h.clock.now().getTime() - 12 * HOUR_MS)])).map((r) => r.id as string);
    const [lookX] = await actionOf(w, marked(w, "LOOKALIKE-S9", "x-legiit")[0]!);
    const [leadsX] = await actionOf(w, marked(w, "LEADS-S9", "x-legiit")[0]!);
    const [aX] = await actionOf(w, acctX);
    const [aB] = await actionOf(w, acctB);
    const measured = async () => {
      const b = await summary();
      const v = b.visits as any;
      // Each real visit counts once, from the counted source's own evidence.
      expect(v.byDestination.legiit_com).toEqual({ new: 3, returning: 0, unknown: 0, qualified: 3, filtered: 0 });
      expect(v.funnel.overall).toMatchObject({ total: 3, qualified: 3 });
      // Each source's own totals stay available for diagnosis.
      expect(v.bySource).toEqual([
        { site: "legiit.com", source: "ga4.sessions.read", visits: 3, qualified: 3, counted: 0, countedQualified: 0 },
        { site: "legiit.com", source: "tag", visits: 3, qualified: 3, counted: 3, countedQualified: 3 },
      ]);
      // Legiit Leads has no source: unknown, never zero.
      expect(v.byDestination.legiit_leads).toEqual({ unmeasured: expect.stringMatching(/no analytics source has reported a visit/) });
      const text = summaryText("daily", b);
      expect(text).toContain("legiit_com: 3 new / 0 returning / 0 unknown (3 qualified)");
      expect(text).toMatch(/legiit_leads: unknown \(no analytics source has reported a visit/);
      // Link-free attention is awareness, kept apart from visits.
      expect(b.awareness.byKind.own_post ?? 0).toBeGreaterThanOrEqual(1);
      const rs = await results();
      const of = (id: string) => rs.find((r) => r.actionId === id)?.metrics;
      expect(of(aX.id)).toMatchObject({ qualified_visits: 2, visits: 2, qualified_visits_new: 2 });
      expect(of(aB.id)).toMatchObject({ qualified_visits: 1, visits: 1, qualified_visits_new: 1 });
      // A linked post on a measured site that brought nobody is a real zero; one on an unmeasured site is unknown.
      expect(of(lookX.id)?.qualified_visits).toBe(0);
      expect(of(leadsX.id)).toBeDefined();
      expect(of(leadsX.id)!.qualified_visits).toBeUndefined();
      expect(of(leadsX.id)!.visits).toBeUndefined();
      // Chris's link-free posts: no visit result (not zero), their awareness recorded, no visit attributed.
      const chrisPosts = await xChrisActions();
      expect(chrisPosts).toContain(chris1.id);
      for (const id of chrisPosts) {
        expect(of(id), id).toBeDefined();
        expect(of(id)!.qualified_visits, id).toBeUndefined();
        expect(await w.q(`select kind from ov.awareness where action_id = $1`, [id]), id).toEqual([{ kind: "own_post" }]);
        expect(await w.q(`select count(*)::int n from ov.visits where action_id = $1`, [id]), id).toEqual([{ n: 0 }]);
      }
    };
    await measured();
    // A replay of both readings: the browsers' beacons arrive again and GA4's trailing window is read again.
    await deliver(browsers);
    await w.run(7);
    expect(await bySourceToday()).toEqual([{ source: "ga4.sessions.read", n: 3 }, { source: "tag", n: 3 }]);
    await measured();

    // ---- Phase 4: outreach on one mail account -----------------------------------------------------------------------
    await w.account("mail-legiit", "outreach", [SEND, INBOX]);
    await w.choice("outreach.max_new_per_day", "account:mail-legiit", 8);
    await w.choice("outreach.follow_up_max", "account:mail-legiit", 1);
    await w.choice("outreach.follow_up_gap_days", "account:mail-legiit", 1);
    await w.q(`insert into ov.settings (key, value) values ('outreach.sender', $1)`, [SENDER]);
    await w.fact("legiit.founded", "Chris M. Walker founded Legiit, a marketplace for freelance digital marketing services.");
    await w.fact("orders.total", "Over one million orders on Legiit since two thousand eighteen.");
    const nowIso = () => w.h.clock.now().toISOString();
    // Two shows that book guests (each pitch proposes Chris) and four publishers whose resource pages omit Legiit (each
    // pitch proposes nobody), plus a page about finding freelance work, which no pitch may answer.
    const showPage = (k: Show): DiscoveryItem => {
      const url = `https://${ADDR[k].split("@")[1]}/guests`;
      return {
        externalId: url, observedAt: nowIso(), url, kind: "page",
        text: `Be a guest on ${SHOWS[k]}. We are now booking guests who hire and manage freelancers for agency clients. ${SHOWS[k]}, 200 Example Street, Springfield, IL 62701, USA.`,
        meta: { title: SHOWS[k], finalUrl: url, contact: ADDR[k], contactType: "email", links: ["https://other.example/"], acceptsGuests: true, guestInvitationExcerpt: "We are now booking guests who hire and manage freelancers for agency clients." },
      };
    };
    const shows = PODCAST_SHOWS.toFindings!((["A", "B"] as Show[]).map(showPage), { id: "podcast.shows", config: {} }, w.h.clock.now());
    expect(shows.map((f) => f.kind)).toEqual(["podcast_guest_invitation", "podcast_guest_invitation"]);
    await w.ingest("10-video-podcasts", shows);
    const cities = ["Austin, TX 78701", "Denver, CO 80202", "Boise, ID 83702", "Salem, OR 97301", "Reno, NV 89501"];
    const pubPage = (i: number, title: string, contact: string): DiscoveryItem => {
      const url = `https://publisher${i}.example/seo-resources`;
      return { externalId: url, observedAt: nowIso(), url, text: `${title}. The best places to hire SEO help for your agency. 1200 Main Street, ${cities[i - 1]}`, kind: "page", meta: { title, finalUrl: url, isResourceList: true, listExcerpt: title, links: ["https://example.com/other"], contact, contactType: "email" } };
    };
    const editors = [1, 2, 3, 4].map((i) => `editor${i}@example.test`) as [string, string, string, string];
    const pubs = [
      ...editors.map((e, i) => pubPage(i + 1, `Places to hire SEO freelancers for agency work (${i + 1})`, e)),
      pubPage(5, "RECRUITMAIL-S9 Start selling on Legiit: find freelance work and create your first gig", "jobs@example.test"),
    ];
    for (const p of pubs) w.webPage(p.url, { text: p.text, links: p.meta!.links as string[], title: String(p.meta!.title) });
    const r4 = await w.ingest("15-outreach", WEB_PROSPECTS.toFindings!(pubs, { id: "web.prospects", config: {} }, w.h.clock.now()));
    expect(r4.retired, "the recruitment page stops at intake").toBe(1);
    const pitchWaiting = async () => (await w.waiting("outreach")).filter((x) => x.kind === "cold_outreach");
    expect(await until(w, 12, async () => (await pitchWaiting()).length === 2 && editors.every((e) => to(w, e).length === 1)), `pitches\n${await dump(w)}`).toBe(true);
    // Cold outreach that proposes nobody went on its own: no entry, no requirement.
    for (const e of editors) {
      const [a] = await actionOf(w, to(w, e)[0]!);
      expect([a.kind, a.decision_item_id], e).toEqual(["cold_outreach", null]);
      expect(await w.q(`select kind from ov.action_requirements where action_id = $1`, [a.id]), e).toEqual([]);
    }
    // Each guest pitch waits for Chris (rule C) with its exact text and its named recipient; nothing went to a show.
    const pitches = await pitchWaiting();
    expect(pitches.map((x) => x.requirements)).toEqual([["rule_c"], ["rule_c"]]);
    for (const k of ["A", "B"] as Show[]) {
      expect(to(w, ADDR[k]), k).toEqual([]);
      const e = (await entryFor(w, ADDR[k]))!;
      const preview = (await w.q(`select preview from ov.decision_items where id = $1`, [e.id]))[0].preview;
      expect(preview.recipients.map((r: any) => r.address), k).toEqual([ADDR[k]]);
      expect(preview.text, k).toContain(`join ${SHOWS[k]} as a guest for a single interview`);
    }
    await expect(w.decide(pitches.map((x) => x.id), "approve", "reviewer")).rejects.toThrow(/no authority/);

    // ---- Phase 5: requested items under review A ---------------------------------------------------------------------
    // The editors answer in their pitch's thread, each asking for an item.
    const threadOf = (addr: string) => {
      const first = to(w, addr)[0]!;
      return String((first.payload as any).request?.threadId ?? (first.payload as any).threadId ?? first.externalId);
    };
    const asks = ["the article on vetting SEO freelancers", "the article on auditing link building vendors", "the partner kit", "the article on hiring local SEO help"];
    editors.forEach((e, i) =>
      w.pushInbound(INBOX, { externalId: `s9-r${i + 1}`, observedAt: nowIso(), url: `gmail:message/s9-r${i + 1}`, text: `Thanks for the note. Could you send ${asks[i]}?`, kind: "message", author: e, meta: { from: e, threadId: threadOf(e), subject: "Re: your note" } }),
    );
    // Chris approves both guest pitches at once; each goes once, exactly as approved, to its named recipient only. The
    // first attempt of the follow-up to show A (phase 6) will meet a transient provider error.
    w.inject({ op: SEND, kind: "transient", times: 1, retryAfterSeconds: 1800, match: followUpTo(ADDR.A) });
    await w.decide(pitches.map((x) => x.id), "approve", "owner");
    expect(await until(w, 4, () => (["A", "B"] as Show[]).every((k) => to(w, ADDR[k]).length === 1))).toBe(true);
    for (const k of ["A", "B"] as Show[]) {
      const sent = to(w, ADDR[k])[0]!.payload as any;
      expect(sent.text, k).toContain(`join ${SHOWS[k]} as a guest for a single interview`);
      expect(sent.recipients.map((r: any) => r.address), k).toEqual([ADDR[k]]);
    }
    const [e1, e2, e3, e4] = editors;
    const held: Record<string, NonNullable<Awaited<ReturnType<typeof entryFor>>>> = {};
    await until(w, 8, async () => {
      for (const e of [e2, e3, e4]) held[e] ??= (await entryFor(w, e))!;
      return [e2, e3, e4].every((e) => held[e]);
    });
    for (const e of [e2, e3, e4]) expect([held[e]?.kind, held[e]?.open], e).toEqual(["requested_item", ["review_a"]]);
    for (const e of editors) expect(repliesTo(w, e), `nothing is sent to ${e} while the reply waits`).toEqual([]);
    // e1: the drafted reply only ever says the article is attached. It cannot deliver the article: blocked with that
    // defect, nothing waits as if it could go, nothing is sent.
    expect(await entryFor(w, e1)).toBeUndefined();
    const blocked = await w.q(`select w.state, d.detail from ov.work_orders w join ov.defects d on d.subject = w.id::text and d.kind = 'quality' where w.action_kind = 'requested_item' and w.meta->'recipients' @> $1::jsonb`, [JSON.stringify([{ address: e1 }])]);
    expect(blocked.map((b) => b.state)).toEqual(["blocked"]);
    expect(blocked[0]!.detail.defects.map((d: { code: string }) => d.code)).toContain("item_not_in_message");
    // e2: repaired to carry the article. The reviewer sees the final article whole, once in the message; approved, that
    // exact article reaches the provider once and the delivery is verified.
    const recorded = async (actionId: string) => ((await w.q(`select v.inputs from ov.asset_versions v join ov.actions a on a.asset_version_id = v.id where a.id = $1`, [actionId]))[0].inputs.attachments as Array<{ kind: string; title: string; body: string }>);
    const reviewer = await w.session("reviewer");
    const view = (await webTx(w.h.t.db, reviewer, (c) => read.decisionsWaiting(c, reviewer))).find((d) => d.id === held[e2]!.id)!;
    const [article] = await recorded(held[e2]!.action_id);
    expect(article!.kind).toBe("article");
    expect(view.preview.items).toEqual([expect.objectContaining({ kind: "article", title: article!.title, body: article!.body, inMessage: 1 })]);
    expect(view.preview.text).not.toMatch(/is attached\./);
    await w.decide([held[e2]!.id], "approve", "reviewer");
    expect(await until(w, 4, () => repliesTo(w, e2).length === 1)).toBe(true);
    expect(occurrences(String((repliesTo(w, e2)[0]!.payload as any).text), article!.body)).toBe(1);
    const deliveredItems = (addr: string) => w.q(`select id from ov.actions where kind = 'requested_item' and recipients @> $1::jsonb and state = 'verified'`, [JSON.stringify([{ address: addr }])]);
    expect(await until(w, 4, async () => (await deliveredItems(e2)).length === 1)).toBe(true);
    // e3: the partner kit is approved as shown, then the message to be sent changes to one that only says it is attached.
    // Dispatch reads that message: the kit is not in it, so nothing goes and nothing counts as delivered.
    const [kit] = await recorded(held[e3]!.action_id);
    expect(kit!.kind).toBe("partner_kit");
    await w.decide([held[e3]!.id], "approve", "reviewer");
    await w.q(`update ov.actions set payload = jsonb_set(payload, '{request,text}', to_jsonb($2::text)) where id = $1`, [held[e3]!.action_id, "Hi there,\n\nThanks for asking. The partner_kit is attached."]);
    await w.run(4);
    expect(repliesTo(w, e3)).toEqual([]);
    const retired3 = (await w.q(`select state, state_reason from ov.actions where id = $1`, [held[e3]!.action_id]))[0];
    expect(retired3.state).toBe("retired");
    expect(retired3.state_reason).toMatch(/requested_item_not_in_message/);
    // e4 is left waiting for its reviewer.
    for (const e of editors) expect(repliesTo(w, e).filter((x) => /is attached\./.test(String((x.payload as any).text))), e).toEqual([]);
    for (const e of [e1, e3, e4]) expect(await deliveredItems(e), e).toEqual([]);

    // ---- Phase 6: rule C on follow-ups that quote an approved pitch --------------------------------------------------
    const actionTo = async (addr: string, kind: string) => (await w.q(`select id, action_key, state, payload from ov.actions where kind = $2 and recipients @> $1::jsonb order by created_at desc`, [JSON.stringify([{ address: addr }]), kind]))[0];
    const approvedA = (await actionTo(ADDR.A, "cold_outreach")).payload;
    const approvedB = (await actionTo(ADDR.B, "cold_outreach")).payload;
    const transientsFor = (key: string) => w.calls.filter((c) => c.key === key && c.answer === "transient").length;
    // The follow-up to A is written from known neutral text, not from the drafting model's series offer: it quotes the
    // approved pitch unchanged, and its first attempt meets the transient provider error.
    const followAMet = async () => { const f = await actionTo(ADDR.A, "follow_up"); return !!f && transientsFor(f.action_key) === 1; };
    expect(await until(w, 40, followAMet), `A's follow-up\n${await dump(w)}`).toBe(true);
    const followA = await actionTo(ADDR.A, "follow_up");
    expect(transientsFor(followA.action_key)).toBe(1);
    expect(followA.payload.pitch).toBe(approvedA.pitch);
    expect(followA.payload.text).toContain(`${NEUTRAL}\n\n${quoted(approvedA.pitch)}`);
    expect(followA.payload.text).not.toContain(SERIES);
    expect(to(w, ADDR.A)).toHaveLength(1);
    // Before its retry, the series offer is put above the unchanged quote in A's outgoing message (recipient, subject,
    // quote and footer untouched).
    const offer = String(followA.payload.text).replace(NEUTRAL, SERIES);
    expect(offer).toContain(`${SERIES}\n\n${quoted(approvedA.pitch)}`);
    await w.q(`update ov.actions set payload = jsonb_set(jsonb_set(payload, '{text}', to_jsonb($2::text)), '{request,text}', to_jsonb($2::text)) where id = $1`, [followA.id, offer]);
    // The neutral reminder to B, above the unchanged quote, is covered by Chris's approval of that pitch: it goes alone,
    // with exactly one provider call.
    expect(await until(w, 40, () => to(w, ADDR.B).length === 2), `B's reminder\n${await dump(w)}`).toBe(true);
    expect((to(w, ADDR.B)[1]!.payload as any).text).toContain(`${NEUTRAL}\n\n${quoted(approvedB.pitch)}`);
    expect(await entryFor(w, ADDR.B)).toBeUndefined();
    const followB = await actionTo(ADDR.B, "follow_up");
    expect(w.calls.filter((c) => c.key === followB.action_key).map((c) => c.answer)).toEqual(["submitted"]);
    // The drafting model's series offer is in no body and no subject the provider was sent.
    for (const sent of w.writes.filter((x) => x.op === SEND)) {
      expect(String((sent.payload as any).text), sent.key).not.toContain("three-episode");
      expect(String((sent.payload as any).subject ?? ""), sent.key).not.toContain("three-episode");
    }
    // The series offer quotes the same pitch but proposes something Chris never approved: it waits for him alone.
    await w.run(4);
    expect(to(w, ADDR.A)).toHaveLength(1);
    const heldA = (await w.waiting("outreach")).filter((x) => x.kind === "follow_up");
    expect(heldA.map((x) => [x.action_id, x.requirements])).toEqual([[followA.id, ["rule_c"]]]);
    const shownA = (await w.q(`select preview from ov.decision_items where id = $1`, [heldA[0]!.id]))[0].preview;
    expect(shownA.text).toBe(offer);
    expect(shownA.recipients.map((r: any) => r.address)).toEqual([ADDR.A]);
    expect(shownA.ruleCChanges).toEqual([{ part: "body", before: null, after: SERIES }]);
    await expect(w.decide([heldA[0]!.id], "approve", "reviewer")).rejects.toThrow(/no authority/);
    await w.run(6);
    expect(to(w, ADDR.A)).toHaveLength(1);
    // Chris approves; the next attempt fails on a transient provider error and, before the retry, the offer becomes a
    // five-episode series above the same quote. The retry rechecks rule C on the actual text: nothing goes, the entry
    // returns once, and a reviewer still cannot release it.
    w.inject({ op: SEND, kind: "transient", times: 1, retryAfterSeconds: 1800, key: followA.action_key });
    await w.decide([heldA[0]!.id], "approve", "owner");
    expect(await until(w, 3, () => transientsFor(followA.action_key) === 2)).toBe(true);
    expect(to(w, ADDR.A)).toHaveLength(1);
    const five = offer.replace("three-episode", "five-episode");
    await w.q(`update ov.actions set payload = jsonb_set(jsonb_set(payload, '{text}', to_jsonb($2::text)), '{request,text}', to_jsonb($2::text)) where id = $1`, [followA.id, five]);
    await w.run(4);
    expect(to(w, ADDR.A)).toHaveLength(1);
    expect(await entryState(w, heldA[0]!.id)).toEqual({ state: "waiting", request_count: 2 });
    expect((await w.waiting("outreach")).filter((x) => x.kind === "follow_up").map((x) => [x.id, x.requirements])).toEqual([[heldA[0]!.id, ["rule_c"]]]);
    await expect(w.decide([heldA[0]!.id], "approve", "reviewer")).rejects.toThrow(/no authority/);
    await w.run(2);
    expect(to(w, ADDR.A)).toHaveLength(1);
    // Approved as it now stands, it goes once, exactly as approved.
    await w.decide([heldA[0]!.id], "approve", "owner");
    expect(await until(w, 4, () => to(w, ADDR.A).length === 2)).toBe(true);
    expect((to(w, ADDR.A)[1]!.payload as any).text).toBe(five);
    await w.run(6);
    expect(to(w, ADDR.A)).toHaveLength(2);
    expect(to(w, ADDR.B)).toHaveLength(2);

    // ---- Phase 7: a purchase ------------------------------------------------------------------------------------------
    await w.account("gads-legiit", "google_ads", ["googleads.campaigns.create", "googleads.campaigns.pause", "googleads.reporting.read"]);
    await w.q(`update ov.accounts set meta = '{"currency":"USD","googleAds":{"loginCustomerId":"1234567890"}}' where id = 'gads-legiit'`);
    await w.choice("learning.min_sample", "account:gads-legiit", 100);
    await w.choice("measurement.evaluate_after_hours", "account:gads-legiit", 12);
    const angle = (text: string, keywords: string[]) => ({ kind: "proven_angle", summary: text, products: ["marketplace"], meta: { destination: SEO, keywords, country: "US", organicChannel: "x", value: 14, actionId: `organic-${keywords[0]}` } });
    const r7 = await w.ingest("13-paid", [
      angle("Proven on x: LOOKALIKE-PAID-S9 hire an SEO freelancer who audits your agency's client sites", ["hire seo freelancer"]),
      angle("Proven on x: RECRUIT-PAID-S9 start selling your SEO services on Legiit and find freelance work", ["sell seo services"]),
    ]);
    expect(r7.retired, "the recruitment angle stops at intake").toBe(1);
    expect(await until(w, 12, async () => (await w.q(`select id from ov.paid_proposals`)).length > 0)).toBe(true);
    const approver = await w.session("purchase_approver", true);
    const proposal = (await w.q(`select id from ov.paid_proposals where kind = 'campaign'`))[0].id as string;
    await write.setPaidValues(w.h.t.db, approver, proposal, { amountMinor: 50_000 }, w.h.clock.now());
    await until(w, 12, async () => (await w.q(`select id from ov.jobs where class = 'paid_version' and state <> 'succeeded'`)).length === 0);
    await w.run(3);
    // No evidence of what Google bills on top of ad spend for this account: "at most 500.00" cannot be guaranteed, so no
    // version is built, nothing is offered for approval, nothing launches, and the reason is shown.
    const noCharges = (await w.q(`select needs, state_reason, current_version_id from ov.paid_proposals where id = $1`, [proposal]))[0];
    expect(noCharges.needs).toEqual(["charges"]);
    expect(noCharges.current_version_id).toBeNull();
    expect(noCharges.state_reason).toMatch(/cannot be guaranteed/);
    expect(noCharges.state_reason).toMatch(/billed on top/);
    expect((await w.h.deps.db.tx("ov_app", (c) => read.proposalsNeedingValues(c))).find((x) => x.id === proposal)?.reason).toMatch(/cannot be guaranteed/);
    expect(await w.q(`select id from ov.actions where kind = 'paid_launch'`)).toEqual([]);
    expect(w.writes.filter((x) => x.op === "googleads.campaigns.create")).toEqual([]);
    // The account's billing evidence is recorded (20% billed on top, in USD): the version is built and waits for its own
    // purchase approval, showing the full terms.
    await w.charges("gads-legiit", 0.2);
    expect(await until(w, 12, async () => (await w.waiting("google_ads")).length === 1), `launch waits\n${await dump(w)}`).toBe(true);
    const [launchItem] = await w.waiting("google_ads");
    expect(launchItem!.requirements).toEqual(["purchase"]);
    const onScreen = (await webTx(w.h.t.db, approver, (c) => read.decisionsWaiting(c, approver))).find((d) => d.id === launchItem!.id)!;
    expect(onScreen.purchase).toMatchObject({ platform: "google_ads", account: { id: "gads-legiit" }, currency: "USD", maxTotalMinor: 50_000, capMinor: 41_666, reserveMinor: 8_334, charges: { share: 0.2, maxChargesMinor: 8_334 }, problems: [], guaranteeNow: { ok: true } });
    expect(onScreen.purchase!.targeting.keywords).toContain("hire seo freelancer");
    expect(onScreen.purchase!.destination).toContain(SEO);
    expect(onScreen.requirements.map((x) => [x.kind, x.needsStepUp])).toEqual([["purchase", true]]);
    // A staff reviewer has no purchase authority; the purchase approver without the second sign-in step is refused.
    await expect(w.decide([launchItem!.id], "approve", "reviewer")).rejects.toThrow(/no authority/);
    const noStepUp = await w.session("purchase_approver", false);
    await expect(write.decide(w.h.t.db, noStepUp, { itemIds: [launchItem!.id], verdict: "approve", shown: { [launchItem!.id]: launchItem!.action_id }, purchase: { [launchItem!.id]: onScreen.purchase!.fingerprint } }, w.h.clock.now())).rejects.toThrow(/second sign-in step/);
    await w.run(2);
    expect(w.writes.filter((x) => x.op === "googleads.campaigns.create")).toEqual([]);
    // With the second sign-in step it launches exactly once, inside the approved maximum with the charges on top.
    await w.decide([launchItem!.id], "approve", "purchase_approver");
    expect(await until(w, 6, async () => (await w.q(`select id from ov.managed_campaigns`)).length === 1)).toBe(true);
    await w.run(6);
    const created = w.writes.filter((x) => x.op === "googleads.campaigns.create");
    expect(created).toHaveLength(1);
    const approved = (created[0]!.payload as any).approved;
    expect(approved).toMatchObject({ totalBudgetMinor: 41_666, maxTotalMinor: 50_000, reserveMinor: 8_334 });
    expect(approved.totalBudgetMinor + Math.ceil(approved.totalBudgetMinor * 0.2)).toBeLessThanOrEqual(50_000);
    const mc = (await w.q(`select m.id, m.external_campaign_id, m.launch_action_id, w.angle from ov.managed_campaigns m join ov.actions a on a.id = m.launch_action_id join ov.work_orders w on w.id = a.work_order_id`))[0];
    expect(mc.angle).toContain("LOOKALIKE-PAID-S9");
    // Routine metered use (posts, cold outreach, model calls, analytics reads) needed no approval of any kind.
    for (const s of w.writes.filter((x) => x.op === X || x.op === BSKY)) expect(await w.q(`select r.kind from ov.action_requirements r join ov.actions a on a.id = r.action_id where a.action_key = $1`, [s.key]), s.key).toEqual([]);
    expect(prompts.length).toBeGreaterThan(0);
    expect((await w.q(`select distinct kind, platform from ov.paid_proposals`)).map((x) => `${x.kind}:${x.platform}`)).toEqual(["campaign:google_ads"]);
    // Its cost per qualified visit: spend reported by the platform over the real visit that the tag and GA4 both saw.
    const paidLink = linkIn(created[0]!);
    expect(paidLink, `the launch's tracked landing page\n${JSON.stringify(created[0]!.payload)}`).toBeTruthy();
    w.metrics.set(mc.external_campaign_id, { spend_minor: 2_000, clicks: 2, impressions: 150 });
    await until(w, 24, () => w.h.clock.now().getUTCHours() >= 12 && w.h.clock.now().getUTCHours() < 18);
    const paidDay = w.h.clock.now().toISOString().slice(0, 10);
    const paidVisitor = new FakeBrowser(ENDPOINT);
    paidVisitor.open(paidLink!, { referrer: "https://www.google.com/", dataLayer: GRANTED }).leaveAfter(30);
    await deliver([paidVisitor]);
    ga4.seed({ property: PROPERTY, date: paidDay, hostName: "legiit.com", landingPagePlusQueryString: pathOf(paidLink!), newVsReturning: "new", sessions: 1, engagedSessions: 1 });
    const paidSeen = async () => {
      const v = await w.q(`select e.source, count(*)::int n from ov.visits v join ov.events_raw e on e.event_id = v.event_id where v.action_id = $1 group by 1 order by 1`, [mc.launch_action_id]);
      const spend = (await w.q(`select spend_minor from ov.managed_campaigns where id = $1`, [mc.id]))[0].spend_minor;
      return JSON.stringify(v) === JSON.stringify([{ source: "ga4.sessions.read", n: 1 }, { source: "tag", n: 1 }]) && Number(spend) === 2_000;
    };
    expect(await until(w, 8, paidSeen), `the paid visit and spend recorded\n${await dump(w)}`).toBe(true);
    const paid = (await summary()).paid.campaigns.find((x) => x.managedCampaignId === mc.id)!;
    expect(paid.sessions).toEqual({ total: 1, eligible: 1, measurable: 1, qualified: 1 });
    expect(paid.costPerQualifiedVisit).toEqual({ kind: "value", value: 20 });
    expect(w.writes.filter((x) => x.op === "googleads.campaigns.create")).toHaveLength(1);

    // ---- Phase 8: the seller rule throughout -------------------------------------------------------------------------
    for (const m of ["RECRUIT-S9", "RECRUITMAIL-S9", "RECRUIT-PAID-S9"]) await expectRecruitmentStopped(w, m);
    expect(sentWith(w, /RECRUIT/), "no recruitment item reached a provider").toEqual([]);
    expect(prompts.filter((p) => p.includes("RECRUIT")), "no recruitment item reached a model brief").toEqual([]);
    expect(to(w, "jobs@example.test")).toEqual([]);
    // The look-alike buyer items went out: on both Legiit accounts, to the publishers, and as the launched campaign.
    for (const a of ["x-legiit", "bluesky-legiit"]) expect(marked(w, "LOOKALIKE-S9", a), a).toHaveLength(1);
    expect(editors.every((e) => to(w, e).length >= 1)).toBe(true);
    // Superstar SEO appears nowhere: no account, grant, destination, brief or anything sent.
    const everything = JSON.stringify([await w.q(`select * from ov.accounts`), await w.q(`select * from ov.grants`), await w.q(`select * from ov.destinations`), w.writes, prompts]);
    expect(everything).not.toMatch(/superstar/i);

    // ---- Phase 9: bookkeeping ----------------------------------------------------------------------------------------
    // Every write the provider boundary recorded is exactly one action row, on the account and operation it names, and
    // every action recorded as sent has exactly one write.
    expect(new Set(w.writes.map((x) => x.key)).size).toBe(w.writes.length);
    for (const s of w.writes) {
      const rows = await w.q(`select account_id, operation from ov.actions where action_key = $1`, [s.key]);
      expect(rows, s.key).toEqual([{ account_id: s.accountId, operation: s.op }]);
    }
    const sentRows = await w.q(`select action_key from ov.actions where submitted_at is not null or state in ('submitted', 'uncertain', 'verified', 'delivered_not_public')`);
    for (const r of sentRows) expect(w.writes.filter((x) => x.key === r.action_key), r.action_key).toHaveLength(1);
    // Nothing held reached a provider without its approval: every requirement on a written action was satisfied by an
    // approval covering it, given before the write, by someone with that authority (rule C by Chris, a purchase with
    // the second sign-in step).
    let heldWrites = 0;
    for (const s of w.writes) {
      const reqs = await w.q(
        `select r.kind, r.state, d.verdict, d.covers, d.decided_at, d.step_up, u.is_owner, coalesce(array(select role from ov.user_roles x where x.user_id = d.decider_user_id), '{}') as roles
           from ov.action_requirements r join ov.actions a on a.id = r.action_id left join ov.approval_decisions d on d.id = r.decision_id left join ov.users u on u.id = d.decider_user_id
          where a.action_key = $1`,
        [s.key],
      );
      if (reqs.length) heldWrites++;
      for (const r of reqs) {
        expect([r.state, r.verdict], `${s.key} ${r.kind}`).toEqual(["satisfied", "approve"]);
        expect((r.covers as Array<{ kind: string }>).map((x) => x.kind), `${s.key} ${r.kind}`).toContain(r.kind);
        expect(Date.parse(r.decided_at), `${s.key} ${r.kind} approved before it was sent`).toBeLessThanOrEqual(Date.parse(s.at));
        if (r.kind === "rule_c") expect(r.is_owner, `${s.key} rule C by Chris`).toBe(true);
        if (r.kind === "purchase") expect([r.step_up, r.roles.includes("purchase_approver")], `${s.key} purchase`).toEqual([true, true]);
      }
    }
    // The held writes: the two guest pitches, the approved series follow-up, the delivered requested item and the launch.
    expect(heldWrites).toBe(5);
    // Waiting decisions are counted apart from failures and deliveries.
    const waitingNow = await w.q(`select d.id, a.id as action_id, a.action_key, a.state from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.state = 'waiting'`);
    expect(waitingNow.map((x) => x.action_id)).toContain(held[e4]!.action_id);
    const end = await summary();
    expect(end.decisionsWaiting.count).toBe(waitingNow.length);
    const act = await w.h.deps.db.tx("ov_app", (c) => read.activity(c, w.h.clock.now()));
    const listed = new Set([...act.delivered, ...act.pendingChecks, ...act.notDelivered].map((x) => x.id));
    for (const x of waitingNow) {
      expect(x.state, x.id).toBe("pending_review");
      expect(listed.has(x.action_id), `${x.id} is not listed as delivered, pending a check or not delivered`).toBe(false);
      expect(w.writes.some((s) => s.key === x.action_key), `${x.id} reached no provider`).toBe(false);
      expect(await w.q(`select id from ov.jobs where state in ('failed', 'dead') and payload->>'actionId' = $1`, [x.action_id]), x.id).toEqual([]);
    }
    // Deliveries are the writes the provider confirmed, and only those.
    const confirmed = (await w.q(`select count(*)::int n from ov.actions where action_key = any($1) and state in ('verified', 'delivered_not_public')`, [w.writes.map((s) => s.key)]))[0].n;
    expect(end.delivered.count).toBe(confirmed);
    expect(end.delivered.count).toBeLessThanOrEqual(w.writes.length);
  }, 900_000);
});
