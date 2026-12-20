/**
 * Scenario 4, recovery (plan section 13; brief verification 4): the thirteen injected faults, each with a reply held
 * for review A present and unrelated work running on another account. The provider double's call log is the ledger:
 * every side effect reaches the provider exactly once, an outcome that cannot be confirmed is never counted as
 * delivered, a hard refusal is never retried or rerouted, a transient failure that outlasts three attempts recovers
 * under the recorded policy, and a pause during recovery holds every later dispatch and retry. The same handlers run
 * as real durable runs in tests/browser/durable-recovery.spec.ts.
 */
import { describe, expect, it } from "vitest";
import { familyWorld, launchPaid, sentWith, type FamilyWorld, HOUR } from "../families/kit";
import { RESPONDERS } from "../../packages/emulators/src/model-double";
import { holdForReview } from "../../src/engine/decisions";
import { tick } from "../../src/engine/tick";
import * as read from "../../src/web/dashboard/read";
import { replayJob } from "../../src/web/dashboard/write";

const SEO = "https://legiit.com/categories/seo";

/** Two granted accounts (X carries the fault, Threads is the unrelated work) and a reply waiting for review A. */
async function base(opts: Parameters<typeof familyWorld>[0] = {}): Promise<{ w: FamilyWorld; held: string }> {
  const w = await familyWorld(opts);
  await w.account("x-legiit", "x", ["x.posts.create", "x.posts.reply", "x.mentions.read", "x.search.recent"]);
  await w.account("threads-legiit", "threads", ["threads.posts.create"]);
  for (const id of ["x-legiit", "threads-legiit"]) await w.choice("posting.max_per_day", `account:${id}`, 8);
  await w.destination({ url: SEO, product: "marketplace" });
  const now = w.h.clock.now();
  const conv = (await w.q(`insert into ov.conversations (channel, account_id, handle, state) values ('x', 'x-legiit', '@agencyowner', 'open') returning id`))[0].id;
  const a = (
    await w.q(
      `insert into ov.actions (action_key, channel, operation, account_id, kind, content_hash, state, wake_at, payload, recipients, conversation_id, evidence_class)
       values ('held-reply-s4', 'x', 'x.posts.reply', 'x-legiit', 'reply', 'held-reply-s4', 'eligible', $1, $2, $3, $4, 'simulated') returning *`,
      [now, { text: "HELD-FOUR Thanks, here is how buyers compare SEO providers.", seller: { objective: "buyer_acquisition", products: ["marketplace"] } }, JSON.stringify([{ id: "agencyowner", address: "@agencyowner" }]), conv],
    )
  )[0];
  const held = await w.h.deps.db.tx("ov_app", (c) => holdForReview(c, a, ["review_a"], now, null));
  return { w, held: held.itemId };
}

const post = (marker: string) => ({ kind: "question", summary: `${marker} Who can recommend an SEO agency for a dentist?`, products: ["marketplace"], meta: { buyerIntent: "buyer" } });
const actionOn = async (w: FamilyWorld, account: string, marker: string) => (await w.q(`select * from ov.actions where account_id = $1 and payload::text like $2 order by created_at`, [account, `%${marker}%`]))[0];
const callsFor = (w: FamilyWorld, key: string) => w.calls.filter((c) => c.key === key);

/** The reply waiting for review A is still waiting, was requested once and never reached the provider. */
async function expectHeldUntouched(w: FamilyWorld, item: string) {
  expect(await w.q(`select d.state, d.request_count, a.state as action_state from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.id = $1`, [item])).toEqual([{ state: "waiting", request_count: 1, action_state: "pending_review" }]);
  expect(sentWith(w, "HELD-FOUR")).toEqual([]);
  // Waiting is never counted as a failure or an outage.
  expect(await w.q(`select count(*)::int n from ov.incidents where kind = 'starvation'`)).toEqual([{ n: 0 }]);
}

/** Work on the unrelated account was delivered and verified while the fault was active. */
async function expectUnrelatedDelivered(w: FamilyWorld, marker: string) {
  const t = await actionOn(w, "threads-legiit", marker);
  expect(t?.state).toBe("verified");
  expect(sentWith(w, marker).filter((x) => x.accountId === "threads-legiit")).toHaveLength(1);
}

describe("scenario 4: recovery from injected faults", () => {
  it("a worker that dies after the provider accepted the post: the lease returns the job, the post is reconciled and never resent", async () => {
    const { w, held } = await base();
    w.inject({ op: "x.posts.create", kind: "crash_after_write" });
    await w.ingest("02-research-listening", [post("CRASH-FOUR")]);
    await w.run(12);
    const x = await actionOn(w, "x-legiit", "CRASH-FOUR");
    expect(x.state).toBe("verified");
    expect(callsFor(w, x.action_key).map((c) => c.answer)).toEqual(["worker died after the write took effect"]);
    expect(sentWith(w, "CRASH-FOUR").filter((s) => s.accountId === "x-legiit")).toHaveLength(1);
    // The dead run left its job running; the reaper returned it and the next run reconciled instead of sending.
    expect((await w.q(`select kind from ov.receipts where action_id = $1 order by observed_at`, [x.id])).map((r) => r.kind)).toContain("public_verified");
    await expectUnrelatedDelivered(w, "CRASH-FOUR");
    await expectHeldUntouched(w, held);
  });

  it("a timeout after the provider accepted the post: uncertain, reconciled, one call", async () => {
    const { w, held } = await base();
    w.inject({ op: "x.posts.create", kind: "timeout_after_success" });
    await w.ingest("02-research-listening", [post("TIMEOUT-FOUR")]);
    await w.run(12);
    const x = await actionOn(w, "x-legiit", "TIMEOUT-FOUR");
    expect(x.state).toBe("verified");
    expect(callsFor(w, x.action_key)).toHaveLength(1);
    await expectUnrelatedDelivered(w, "TIMEOUT-FOUR");
    await expectHeldUntouched(w, held);
  });

  it("a rate limit that outlasts three attempts recovers after the provider's reset; a pause during recovery holds every retry", async () => {
    const { w, held } = await base();
    w.inject({ op: "x.posts.create", kind: "rate_limited", times: 4, retryAfterSeconds: 2 * HOUR });
    await w.ingest("02-research-listening", [post("RATE-FOUR")]);
    for (let i = 0; i < 24 && w.calls.filter((c) => c.answer === "rate_limited").length < 2; i++) await w.run(1);
    expect(w.calls.filter((c) => c.answer === "rate_limited")).toHaveLength(2);
    // Each retry waited at least the provider's reset.
    const limited = w.calls.filter((c) => c.answer === "rate_limited").map((c) => Date.parse(c.at));
    expect(limited[1]! - limited[0]!).toBeGreaterThanOrEqual(2 * HOUR * 1000);

    await w.q(`insert into ov.pause_controls (scope_kind, scope_id, paused, reason) values ('org', 'org', true, 'pause during recovery')`);
    const before = w.calls.length;
    await w.run(12);
    expect(w.calls.length).toBe(before);
    await w.q(`update ov.pause_controls set paused = false where scope_kind = 'org'`);

    for (let i = 0; i < 36 && (await actionOn(w, "x-legiit", "RATE-FOUR")).state !== "verified"; i++) await w.run(1);
    const x = await actionOn(w, "x-legiit", "RATE-FOUR");
    expect(x.state).toBe("verified");
    expect(callsFor(w, x.action_key).map((c) => c.answer)).toEqual(["rate_limited", "rate_limited", "rate_limited", "rate_limited", "submitted"]);
    expect(sentWith(w, "RATE-FOUR").filter((s) => s.accountId === "x-legiit")).toHaveLength(1);
    await expectUnrelatedDelivered(w, "RATE-FOUR");
    await expectHeldUntouched(w, held);
  });

  it("a hard refusal is never retried, rerouted or substituted", async () => {
    const { w, held } = await base();
    w.inject({ op: "x.posts.create", kind: "hard_refusal" });
    await w.ingest("02-research-listening", [post("REFUSED-FOUR")]);
    await w.run(48);
    const x = await actionOn(w, "x-legiit", "REFUSED-FOUR");
    expect(x.state).toBe("retired");
    expect(callsFor(w, x.action_key)).toHaveLength(1);
    // No second action for the same work order, and nothing else carrying its text on any account.
    expect(await w.q(`select count(*)::int n from ov.actions where work_order_id = $1`, [x.work_order_id])).toEqual([{ n: 1 }]);
    expect(sentWith(w, "REFUSED-FOUR").filter((s) => s.accountId === "x-legiit")).toEqual([]);
    expect(sentWith(w, "REFUSED-FOUR").map((s) => s.accountId)).toEqual(["threads-legiit"]);
    await expectUnrelatedDelivered(w, "REFUSED-FOUR");
    await expectHeldUntouched(w, held);
  });

  for (const kind of ["auth_expired", "missing_credential"] as const) {
    it(`${kind === "auth_expired" ? "an expired grant at the provider" : "a missing credential"}: the account waits with one exception, other accounts run, and reconnecting sends once`, async () => {
      const { w, held } = await base();
      w.inject({ op: "x.posts.create", kind, times: 1 });
      await w.ingest("02-research-listening", [post(`CRED-${kind}`)]);
      await w.run(24);
      const x = await actionOn(w, "x-legiit", `CRED-${kind}`);
      expect(x.state).toBe("deferred");
      expect(callsFor(w, x.action_key)).toHaveLength(1);
      expect(await w.q(`select status from ov.capability_status where operation = 'x.posts.create' and account_id = 'x-legiit'`)).toEqual([{ status: "degraded" }]);
      expect(await w.q(`select count(*)::int n from ov.exceptions where kind = 'connection' and scope = 'account:x-legiit'`)).toEqual([{ n: 1 }]);
      await expectUnrelatedDelivered(w, `CRED-${kind}`);
      await expectHeldUntouched(w, held);
      // The person reconnects; the account's work resumes and the deferred post goes once.
      await w.q(`update ov.capability_status set status = 'tested_in_sandbox', fix = null where operation = 'x.posts.create' and account_id = 'x-legiit'`);
      await w.q(`update ov.exceptions set state = 'resolved', resolved_at = $1 where kind = 'connection' and scope = 'account:x-legiit'`, [w.h.clock.now()]);
      await w.run(6);
      const after = await actionOn(w, "x-legiit", `CRED-${kind}`);
      expect(after.state).toBe("verified");
      expect(callsFor(w, x.action_key).map((c) => c.answer)).toEqual([kind, "submitted"]);
    });
  }

  it("an expired standing grant holds that account's work, opens one exception and leaves other accounts running", async () => {
    const { w, held } = await base();
    await w.q(`update ov.grants set expires_at = $1 where account_id = 'x-legiit'`, [new Date(w.h.clock.now().getTime() - 1000)]);
    await w.ingest("02-research-listening", [post("GRANT-FOUR")]);
    await w.run(24);
    expect(sentWith(w, "GRANT-FOUR").filter((s) => s.accountId === "x-legiit")).toEqual([]);
    expect(w.calls.filter((c) => c.op.startsWith("x."))).toEqual([]);
    await expectUnrelatedDelivered(w, "GRANT-FOUR");
    await expectHeldUntouched(w, held);
  });

  it("a lost scheduler pulse: the monitor asks for recovery, raises one incident and one alert, and recovery sends queued work once", async () => {
    const { w, held } = await base();
    await w.q(`insert into ov.alert_destinations (id, kind, secret_ref) values ('owner-alerts', 'webhook', 'alert:owner-alerts')`);
    // This world's pulse is hourly (the kit ticks once an hour), so the monitor's thresholds are recorded for that
    // host: two missed pulses request recovery, four open an incident.
    await w.choice("monitor.pulse_late_after_seconds", "global", 2 * HOUR);
    await w.choice("monitor.incident_after_seconds", "global", 4 * HOUR);
    await w.ingest("02-research-listening", [post("PULSE-FOUR")]);
    await w.run(1); // plans and produces; the posts are queued for their send time
    const late = Number((await w.q(`select ov.choice_seconds('monitor.incident_after_seconds') s`))[0].s);
    const step = Math.max(60, Math.floor(late / 4));
    for (let t = 0; t <= late * 3; t += step) {
      w.h.clock.advance(step);
      await w.h.monitor();
    }
    expect(await w.q(`select kind from ov.incidents where closed_at is null`)).toEqual([{ kind: "pulse_missing" }]);
    // Reports and exceptions use the same outbox; the outage itself raises exactly one alert.
    const outageAlerts = async () => (await w.q(`select count(*)::int n from ov.alert_outbox where incident_id is not null`))[0].n;
    expect(await outageAlerts()).toBe(1);
    expect((await w.q(`select count(*)::int n from ov.recovery_requests where handled_at is null`))[0].n).toBeGreaterThan(0);
    // The recovery route runs the same claim logic as the pulse.
    await tick(w.h.deps, "recovery");
    await w.h.executor.drain();
    await w.run(6);
    expect(await w.q(`select kind from ov.incidents where closed_at is null`)).toEqual([]);
    const x = await actionOn(w, "x-legiit", "PULSE-FOUR");
    expect(x.state).toBe("verified");
    expect(callsFor(w, x.action_key)).toHaveLength(1);
    expect(await outageAlerts()).toBe(1);
    await expectUnrelatedDelivered(w, "PULSE-FOUR");
    await expectHeldUntouched(w, held);
  });

  it("a duplicate inbound event and a replayed delivery create one conversation and one request", async () => {
    const { w, held } = await base();
    await w.ingest("02-research-listening", [post("DUP-FOUR")]);
    await w.run(6);
    const xPost = sentWith(w, "DUP-FOUR").find((s) => s.accountId === "x-legiit")!;
    const mention = { externalId: "mention-dup", observedAt: w.h.clock.now().toISOString(), url: "https://x.com/dentalgroup/status/mention-dup", text: "DUPQ-FOUR Which of these providers handle local SEO for dental clinics?", kind: "mention" as const, author: "dentalgroup", meta: { threadId: xPost.externalId, inReplyTo: xPost.externalId, from: "dentalgroup" } };
    w.pushInbound("x.mentions.read", mention);
    w.pushInbound("x.mentions.read", mention); // the same event twice in one delivery
    await w.run(2);
    w.pushInbound("x.mentions.read", { ...mention, observedAt: w.h.clock.now().toISOString() }); // replayed later
    await w.run(4);
    expect(await w.q(`select count(*)::int n from ov.conversations where handle = 'dentalgroup' or handle = '@dentalgroup'`)).toEqual([{ n: 1 }]);
    const items = await w.q(`select d.request_count from ov.decision_items d join ov.actions a on a.id = d.current_action_id where a.payload::text like '%dentalgroup%' or a.recipients::text like '%dentalgroup%'`);
    expect(items).toEqual([{ request_count: 1 }]);
    expect(w.calls.filter((c) => c.op === "x.posts.reply")).toEqual([]);
    await expectUnrelatedDelivered(w, "DUP-FOUR");
    await expectHeldUntouched(w, held);
  });

  it("a corrupt feed is quarantined: the read job survives, nothing is made from the bad items, the good ones flow", async () => {
    const { w, held } = await base();
    await w.q(`insert into ov.sources (id, family, kind, channel, account_id, config, next_run_at) values ('src-x-s4', '02-research-listening', 'x.search', 'x', 'x-legiit', '{"query":"hire seo"}', $1)`, [w.h.clock.now()]);
    w.inject({ op: "x.search.recent", kind: "corrupt_read", items: [null, 42, { externalId: 7 }, { externalId: "bad-1", text: null, kind: "post", observedAt: "not a date" }, { nonsense: true }] });
    await w.run(2);
    const runs = await w.q(`select j.state, j.last_error from ov.jobs j where j.class = 'discover' and j.payload->>'sourceId' = 'src-x-s4' order by j.created_at`);
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.every((r) => r.state !== "dead")).toBe(true);
    expect(await w.q(`select count(*)::int n from ov.signals where source_id = 'src-x-s4' and external_id in ('bad-1', '7')`)).toEqual([{ n: 0 }]);
    // The source keeps its schedule and the next good item is read.
    w.pushInbound("x.search.recent", { externalId: "good-1", observedAt: w.h.clock.now().toISOString(), url: "https://x.com/u/status/good-1", text: "GOOD-FOUR Anyone know a reliable SEO freelancer for a plumbing company?", kind: "post", author: "plumbco" });
    for (let i = 0; i < 48 && (await w.q(`select count(*)::int n from ov.signals where external_id = 'good-1'`))[0].n === 0; i++) await w.run(1);
    expect(await w.q(`select count(*)::int n from ov.signals where external_id = 'good-1'`)).toEqual([{ n: 1 }]);
    await w.ingest("02-research-listening", [post("FEED-FOUR")]);
    for (let i = 0; i < 24 && (await actionOn(w, "threads-legiit", "FEED-FOUR"))?.state !== "verified"; i++) await w.run(1);
    await expectUnrelatedDelivered(w, "FEED-FOUR");
    await expectHeldUntouched(w, held);
  });

  it("a failed media upload is retried before anything is sent; the post goes once with its image", async () => {
    const { w, held } = await base({ media: true });
    await w.account("instagram-legiit", "instagram", ["instagram.media.publish"]);
    await w.choice("posting.max_per_day", "account:instagram-legiit", 8);
    const put = w.media.put.bind(w.media);
    let failures = 0;
    w.media.put = async (body, type) => {
      if (failures < 2) {
        failures++;
        throw new Error("injected upload failure: storage returned 503");
      }
      return put(body, type);
    };
    await w.ingest("02-research-listening", [post("UPLOAD-FOUR")]);
    for (let i = 0; i < 24 && sentWith(w, "UPLOAD-FOUR").filter((s) => s.accountId === "instagram-legiit").length === 0; i++) await w.run(1);
    expect(failures).toBe(2);
    const ig = sentWith(w, "UPLOAD-FOUR").filter((s) => s.accountId === "instagram-legiit");
    expect(ig).toHaveLength(1);
    expect((ig[0]!.payload as { media: unknown[] }).media).toHaveLength(1);
    await w.run(6);
    await expectUnrelatedDelivered(w, "UPLOAD-FOUR");
    await expectHeldUntouched(w, held);
  });

  it("production that runs out of attempts waits in the dead-letter list; a replay resumes it and the post goes once", async () => {
    const { w, held } = await base({ media: true });
    await w.account("instagram-legiit", "instagram", ["instagram.media.publish"]);
    await w.choice("posting.max_per_day", "account:instagram-legiit", 8);
    const put = w.media.put.bind(w.media);
    let storageDown = true;
    w.media.put = async (body, type) => {
      if (storageDown) throw new Error("injected upload failure: storage returned 503");
      return put(body, type);
    };
    await w.ingest("02-research-listening", [post("DEAD-FOUR")]);
    const deadProduce = async () => (await w.q(`select j.id, j.payload->>'workOrderId' as wo from ov.jobs j join ov.work_orders o on o.id::text = j.payload->>'workOrderId' where j.class = 'produce' and j.state = 'dead' and o.channel = 'instagram'`))[0];
    for (let i = 0; i < 48 && !(await deadProduce()); i++) await w.run(1);
    const dead = await deadProduce();
    expect(dead).toBeTruthy();
    // Out of attempts: the work order says why and holds nothing else; nothing reached Instagram.
    const wo = (await w.q(`select state, meta->'blocked' as blocked from ov.work_orders where id = $1`, [dead.wo]))[0];
    expect(wo.state).toBe("blocked");
    expect(wo.blocked).toMatchObject({ reason: "production failed", job: dead.id });
    expect(sentWith(w, "DEAD-FOUR").filter((s) => s.accountId === "instagram-legiit")).toHaveLength(0);
    const owner = await w.session("owner");
    const listed = await w.h.t.db.tx("ov_web", (c) => read.deadJobs(c), { "ov.actor_user_id": owner.userId, "ov.actor_via": "dashboard" });
    expect(listed.jobs.map((j) => j.id)).toContain(dead.id);
    // Storage is back; an operator (here the owner) replays that one job. It resumes the same work order.
    storageDown = false;
    await replayJob(w.h.t.db, owner, dead.id, w.h.clock.now());
    for (let i = 0; i < 24 && sentWith(w, "DEAD-FOUR").filter((s) => s.accountId === "instagram-legiit").length === 0; i++) await w.run(1);
    const ig = sentWith(w, "DEAD-FOUR").filter((s) => s.accountId === "instagram-legiit");
    expect(ig).toHaveLength(1);
    expect((ig[0]!.payload as { media: unknown[] }).media).toHaveLength(1);
    expect((await w.q(`select count(*)::int n from ov.work_orders where channel = 'instagram' and opportunity_id = (select opportunity_id from ov.work_orders where id = $1)`, [dead.wo]))[0].n).toBe(1);
    await w.run(6);
    expect(sentWith(w, "DEAD-FOUR").filter((s) => s.accountId === "instagram-legiit")).toHaveLength(1);
    await expectUnrelatedDelivered(w, "DEAD-FOUR");
    await expectHeldUntouched(w, held);
  });

  it("a changed destination is caught before the linked send: no post points at the broken page", async () => {
    const { w, held } = await base();
    await w.ingest("02-research-listening", [post("DEST-FOUR")]);
    await w.run(1);
    // Between planning and sending, the page starts redirecting to the seller sign-up path.
    w.rerender(SEO, { finalUrl: "https://legiit.com/register?as=seller", redirectChain: [SEO, "https://legiit.com/register?as=seller"], mainOffer: "Start selling your services" });
    await w.run(12);
    for (const s of w.writes) expect(JSON.stringify(s.payload)).not.toContain(SEO);
    // The send-time render saw the redirect: the page is now a seller-recruitment destination for good, and each
    // planned post linking it was retired at the send gate (never rerouted with the same copy). A link-free post of
    // the same finding is unaffected.
    expect(await w.q(`select destination_class from ov.destinations where url = $1`, [SEO])).toEqual([{ destination_class: "seller_recruitment" }]);
    const linked = await w.q(`select state, state_reason from ov.actions where payload::text like '%DEST-FOUR%' and payload->'destinations' ? $1`, [SEO]);
    expect(linked.length).toBeGreaterThan(0);
    for (const a of linked) expect(a.state).toBe("retired");
    await expectHeldUntouched(w, held);
  });

  it("a QA rejection is repaired and the repaired version goes once", async () => {
    let drafts = 0;
    const { w, held } = await base({
      model: {
        overrides: {
          copywriter: (i: any) => {
            const r = RESPONDERS.copywriter!(i) as { text: string };
            if (!/QA-FOUR/.test(String(i.brief?.angle ?? ""))) return r;
            drafts++;
            return i.repair?.length ? r : { ...r, text: `${r.text} TODO add a client quote` };
          },
        },
      },
    });
    await w.ingest("02-research-listening", [post("QA-FOUR")]);
    await w.run(8);
    const sent = sentWith(w, "QA-FOUR");
    expect(sent.length).toBeGreaterThan(0);
    for (const s of sent) expect(JSON.stringify(s.payload)).not.toMatch(/TODO/);
    // Each channel's first draft was rejected in review and written again from the review's defect.
    expect(drafts).toBe(2 * sent.length);
    expect(sent.filter((s) => s.accountId === "x-legiit")).toHaveLength(1);
    const versions = await w.q(`select av.quality->'repaired' as repaired, av.quality_passed from ov.asset_versions av join ov.assets s on s.id = av.asset_id join ov.work_orders wo on wo.id = s.work_order_id where wo.angle like '%QA-FOUR%'`);
    expect(versions.length).toBe(sent.length);
    for (const v of versions) {
      expect(v.quality_passed).toBe(true);
      expect(v.repaired).toEqual([{ code: "placeholder", detail: "review: placeholder text" }]);
    }
    await expectHeldUntouched(w, held);
  });

  it("a stale spend report never replaces a newer one, and a replayed analytics reading counts each visit once", async () => {
    const { w, held } = await base();
    await w.account("ga-legiit", "analytics", ["ga4.sessions.read"]);
    const mc = await launchPaid(w, "SPEND-FOUR", SEO, { destination: false });
    const spend = async () => (await w.q(`select spend_minor, spend_reported_at, last_check from ov.managed_campaigns where id = $1`, [mc.id]))[0];
    // The platform reports $300 spent as of now.
    w.metrics.set(mc.external_campaign_id, { spend_minor: 30_000, clicks: 90 });
    for (let i = 0; i < 6 && (await spend()).spend_minor === null; i++) await w.run(1);
    const first = await spend();
    expect(Number(first.spend_minor)).toBe(30_000);
    // A delayed report of an earlier moment ($120 as of three hours before) arrives later: it is kept as history but
    // never replaces the newer figure, so it can neither lower the recorded spend nor hide a cap breach.
    w.metrics.set(mc.external_campaign_id, { spend_minor: 12_000, clicks: 40 });
    w.metricsAt.set(mc.external_campaign_id, new Date(new Date(first.spend_reported_at).getTime() - 3 * HOUR * 1000).toISOString());
    const reads = async () => (await w.q(`select count(*)::int n from ov.action_metrics where action_id = $1 and metric = 'spend_minor'`, [mc.launch_action_id]))[0].n;
    const before = await reads();
    await w.q(`insert into ov.jobs (key, class, payload, due_at) values ('paid_monitor:s4-stale', 'paid_monitor', '{}', $1)`, [w.h.clock.now()]);
    await w.run(1);
    const stale = await spend();
    expect(Number(stale.spend_minor)).toBe(30_000);
    expect(stale.spend_reported_at).toEqual(first.spend_reported_at);
    expect(stale.last_check.staleSpendReport).toMatchObject({ value: 12_000 });
    expect(await reads()).toBe(before + 1);
    const latest = await w.q(`select value from ov.action_metrics where action_id = $1 and metric = 'spend_minor' order by observed_at desc limit 1`, [mc.launch_action_id]);
    expect(Number(latest[0].value)).toBe(30_000);
    // The same report replayed changes nothing.
    await w.q(`insert into ov.jobs (key, class, payload, due_at) values ('paid_monitor:s4-replay', 'paid_monitor', '{}', $1)`, [w.h.clock.now()]);
    await w.run(1);
    expect(await reads()).toBe(before + 1);
    // A newer report that is lower is the platform's own correction and is taken as it stands.
    w.metricsAt.delete(mc.external_campaign_id);
    w.metrics.set(mc.external_campaign_id, { spend_minor: 29_400, clicks: 92 });
    await w.q(`insert into ov.jobs (key, class, payload, due_at) values ('paid_monitor:s4-correction', 'paid_monitor', '{}', $1)`, [w.h.clock.now()]);
    await w.run(1);
    expect(Number((await spend()).spend_minor)).toBe(29_400);
    expect(w.writes.filter((x) => x.op === "googleads.campaigns.create")).toHaveLength(1);

    // The analytics read delivers three sessions, the same three again in one delivery, and replays them later.
    const landing = `${SEO}?ov_c=${mc.work_order_id}`;
    const at = w.h.clock.now().toISOString();
    const sessions = [1, 2, 3].map((n) => ({ externalId: `ga4:s4:${n}`, observedAt: at, url: landing, text: "", kind: "session" as const, meta: { eventId: `ga4:s4:${n}`, landingUrl: landing, source: "ga4", engagementSeconds: 45, pageViews: 3 } }));
    const collect = async () => {
      await w.q(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'visits_collect', '{}', $2)`, [`visits:s4:${w.h.clock.now().toISOString()}`, w.h.clock.now()]);
      await w.run(1);
    };
    for (const x of [...sessions, ...sessions]) w.pushInbound("ga4.sessions.read", x);
    await collect();
    for (const x of sessions) w.pushInbound("ga4.sessions.read", { ...x });
    await collect();
    expect(await w.q(`select count(*)::int n, count(distinct event_id)::int ids from ov.visits where action_id = $1`, [mc.launch_action_id])).toEqual([{ n: 3, ids: 3 }]);

    await w.ingest("02-research-listening", [post("SPENDX-FOUR")]);
    for (let i = 0; i < 24 && (await actionOn(w, "threads-legiit", "SPENDX-FOUR"))?.state !== "verified"; i++) await w.run(1);
    await expectUnrelatedDelivered(w, "SPENDX-FOUR");
    await expectHeldUntouched(w, held);
  });
});
