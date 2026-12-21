/**
 * Frequency steps take each decision on its own evidence (OD-20, OD-22, OD-24). Learning lowers or raises a posting
 * ceiling, a sending account's daily new contacts and a segment's newsletter spacing one step at a time. Once a value
 * changes, the results that prompted the change cannot count again as evidence of how the new value performs: a further
 * step needs the recorded minimum sample of fresh, matured results from work created under the new value, compared with
 * the work just before it. A first step on a value in force for a whole window still takes effect at once.
 *
 * Every case runs the real learning job through the queue against stored settings, and reads the stored versions.
 */
import { afterEach, describe, expect, it } from "vitest";
import { fixtureAccount, harness, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { choiceHistory, currentChoice, DAY, fixtureAction, heldBack, HOUR, learnOnce, reading, recordChoice } from "../support/learning-fixtures";

let h: Harness | null = null;
const extra: Harness[] = [];
afterEach(async () => {
  for (const x of extra.splice(0)) await x.close();
  await h?.close();
  h = null;
});

const PRIOR = [7, 9, 8, 9, 7, 8, 8, 9, 7, 8, 9, 7, 8, 9];
const RECENT = [4, 3, 4, 5, 4, 3, 3, 5, 4, 5, 4, 5, 4];

async function start(accounts: Array<[id: string, channel: string, provider: string, ops: string[]]>, minSample = 10) {
  h = await harness({ adapters: [], handlers: coreHandlers, model: null, certify: false });
  for (const [id, channel, provider, ops] of accounts) {
    await fixtureAccount(h.t.su, id, "legiit", channel, provider, ops);
    await recordChoice(h, "learning.min_sample", `account:${id}`, minSample);
    await recordChoice(h, "measurement.evaluate_after_hours", `account:${id}`, 12);
  }
  // Each case runs learning itself; the recurring schedules are moved out of the test's time span.
  await h.su(`update ov.schedules set next_due_at = $1`, [new Date(h.clock.now().getTime() + 3650 * DAY)]);
  return h;
}
const ago = (hours: number) => new Date(h!.clock.now().getTime() - hours * HOUR);
const after = (base: Date, hours: number) => new Date(base.getTime() + hours * HOUR);

const X = { account: "x-legiit", channel: "x", operation: "x.posts.create", declared: ["engagements"] };
const XACC: [string, string, string, string[]] = ["x-legiit", "x", "double", ["x.posts.create"]];

/** The owner's case: fourteen posts in the week before last and thirteen last week, no fatigue signal. */
async function ownersPosts(base: Date) {
  // Prior: 13 to about 7.6 days before `base`; recent: 6 days to 13 hours before it, so one day later both are
  // still in their windows and the old rule would cut again on exactly these readings.
  for (let i = 0; i < PRIOR.length; i++) await fixtureAction(h!, { ...X, at: after(base, -13 * 24 + i * 10), readings: { engagements: PRIOR[i]! } });
  for (let i = 0; i < RECENT.length; i++) await fixtureAction(h!, { ...X, at: after(base, -6 * 24 + i * 10), readings: { engagements: RECENT[i]! } });
}

const ceiling = async () => (await currentChoice(h!, "posting.max_per_day", "account:x-legiit")).value;

/** Runs the learning schedule as the scheduler would, once its next run is due. */
async function scheduledLearn(): Promise<void> {
  const [s] = await h!.su(`select id, next_due_at from ov.schedules where job_class = 'learn'`);
  expect(s, "a learning schedule is installed").toBeTruthy();
  await h!.su(`update ov.schedules set next_due_at = $2 where id = $1`, [s.id, h!.clock.now()]);
  await h!.tick();
  const [j] = await h!.su(`select state, last_error from ov.jobs where class = 'learn' order by created_at desc limit 1`);
  expect(j.state, j.last_error ?? "").toBe("succeeded");
  await h!.su(`update ov.schedules set next_due_at = $1`, [new Date(h!.clock.now().getTime() + 3650 * DAY)]);
}

describe("frequency steps use each result for one decision", () => {
  it("posting: a first cut takes effect at once, and unchanged readings never cut again (8 → 6 → 6 → 6), across a repeated job, a restart and scheduled runs", async () => {
    await start([XACC]);
    await recordChoice(h!, "posting.max_per_day", "account:x-legiit", 8, ago(30 * 24));
    await ownersPosts(h!.clock.now());

    const first = await learnOnce(h!);
    expect(first.ceilings).toBe(1);
    expect(await ceiling()).toBe(6);
    const cut = await currentChoice(h!, "posting.max_per_day", "account:x-legiit");
    expect(cut).toMatchObject({ status: "trial", created_by: "learning" });
    expect(cut.rationale).toMatch(/results per post fell/);

    // The same pass delivered again (a retry after a lost acknowledgement): nothing new to judge.
    const [job] = await h!.su(`select key from ov.jobs where class = 'learn' order by created_at desc limit 1`);
    await h!.su(`update ov.jobs set state = 'queued', due_at = $2, lease_until = null where key = $1`, [job.key, h!.clock.now()]);
    await h!.tick();
    expect(await ceiling()).toBe(6);

    // An hour later, a second pass.
    h!.clock.advance(3600);
    await learnOnce(h!);
    expect(await ceiling()).toBe(6);

    // A restart: a new process on the same database, reading only what is stored.
    h!.clock.advance(3600);
    const restarted = await harness({ adapters: [], handlers: coreHandlers, model: null, db: { name: h!.t.name, url: h!.t.url }, start: h!.clock.now().toISOString() });
    extra.push(restarted);
    const r2 = await learnOnce(restarted);
    expect(r2.heldBack.join("\n")).toMatch(/posting\.max_per_day:x-legiit: waits for 10 results of work under the current value \(0 so far\)/);
    expect(await ceiling()).toBe(6);

    // The daily schedule, twice.
    for (const _ of [1, 2]) {
      h!.clock.advance(24 * 3600);
      await scheduledLearn();
      expect(await ceiling()).toBe(6);
    }
    expect((await choiceHistory(h!, "posting.max_per_day", "account:x-legiit")).map((v) => v.value)).toEqual([8, 6]);
  }, 240_000);

  it("posting: too few results under the new ceiling hold it while the old windows still overlap, and fresh results at the earlier level move nothing", async () => {
    await start([XACC]);
    await recordChoice(h!, "posting.max_per_day", "account:x-legiit", 8, ago(30 * 24));
    const t0 = h!.clock.now();
    await ownersPosts(t0);
    await learnOnce(h!);
    expect(await ceiling()).toBe(6);

    // Two new posts a day under 6, at last week's level. The posts that prompted the cut stay inside the comparison
    // windows all week; each pass counts only the matured posts made under 6.
    const SAME = [4, 3, 5, 4, 4, 5, 3, 4, 5, 4, 4, 3];
    for (let d = 1; d <= 6; d++) {
      for (const k of [0, 1]) await fixtureAction(h!, { ...X, at: after(t0, (d - 1) * 24 + 2 + k * 8), readings: { engagements: SAME[(d - 1) * 2 + k]! } });
      h!.clock.advance(24 * 3600);
      const r = await learnOnce(h!);
      const wait = r.heldBack.find((m: string) => m.startsWith("posting.max_per_day:x-legiit:"));
      if (2 * d < 10) expect(wait).toBe(`posting.max_per_day:x-legiit: waits for 10 results of work under the current value (${2 * d} so far)`);
      else expect(wait, "with the sample in, the ceiling is judged on it").toBeUndefined();
      expect(await ceiling()).toBe(6);
    }
    expect((await choiceHistory(h!, "posting.max_per_day", "account:x-legiit")).map((v) => v.value)).toEqual([8, 6]);
  }, 240_000);

  it("posting: an old post whose readings arrive after the cut is no evidence of the new ceiling", async () => {
    await start([XACC]);
    await recordChoice(h!, "posting.max_per_day", "account:x-legiit", 8, ago(30 * 24));
    const t0 = h!.clock.now();
    await ownersPosts(t0);
    // Eleven more posts made under 8 in the days before the cut, whose readings had not arrived at the first pass.
    const late: Array<{ id: string; at: Date }> = [];
    for (let i = 0; i < 11; i++) {
      const at = after(t0, -60 + i * 4);
      late.push({ id: await fixtureAction(h!, { ...X, at }), at });
    }
    await learnOnce(h!);
    expect(await ceiling()).toBe(6);

    // Their readings arrive late, far below anything before: under the old rule they joined the recent window and cut again.
    h!.clock.advance(6 * 3600);
    for (const p of late) await reading(h!, p.id, p.at, "engagements", 1);
    const r = await learnOnce(h!);
    expect(r.heldBack).toContain("posting.max_per_day:x-legiit: waits for 10 results of work under the current value (0 so far)");
    expect(await ceiling()).toBe(6);
    expect((await choiceHistory(h!, "posting.max_per_day", "account:x-legiit")).map((v) => v.value)).toEqual([8, 6]);
  }, 240_000);

  it("posting: genuinely worse results under the new ceiling cut once more (6 → 4), on those results alone and only once", async () => {
    await start([XACC]);
    await recordChoice(h!, "posting.max_per_day", "account:x-legiit", 8, ago(30 * 24));
    const t0 = h!.clock.now();
    await ownersPosts(t0);
    await learnOnce(h!);
    expect(await ceiling()).toBe(6);

    const WORSE = [1, 2, 1, 2, 1, 1, 2, 1, 2, 1, 1, 2];
    for (let i = 0; i < WORSE.length; i++) await fixtureAction(h!, { ...X, at: after(t0, 2 + i * 4), readings: { engagements: WORSE[i]! } });
    h!.clock.advance(3 * 24 * 3600);
    await learnOnce(h!);
    expect(await ceiling()).toBe(4);
    const cut = await currentChoice(h!, "posting.max_per_day", "account:x-legiit");
    expect(cut.rationale).toMatch(/results per post fell/);
    // The evidence: the twelve posts made under 6, against the thirteen made just before the change.
    expect(cut.basis.firstParty[0].window).toMatch(/^12 item\(s\) of work created under 6 from \S+ \(the value in force since \S+\), against 13 just before$/);
    expect(cut.basis.firstParty[0].n).toBe(25);

    // The same pass again, an hour later and a day later: the twelve posts are spent.
    const [job] = await h!.su(`select key from ov.jobs where class = 'learn' order by created_at desc limit 1`);
    await h!.su(`update ov.jobs set state = 'queued', due_at = $2, lease_until = null where key = $1`, [job.key, h!.clock.now()]);
    await h!.tick();
    expect(await ceiling()).toBe(4);
    for (const s of [3600, 24 * 3600]) {
      h!.clock.advance(s);
      await learnOnce(h!);
      expect(await ceiling()).toBe(4);
    }
    expect((await choiceHistory(h!, "posting.max_per_day", "account:x-legiit")).map((v) => v.value)).toEqual([8, 6, 4]);
  }, 240_000);

  it("posting: results that recover under the lower ceiling while work waits raise it once its trial is kept, and the raise is not repeated", async () => {
    await start([XACC]);
    await recordChoice(h!, "posting.max_per_day", "account:x-legiit", 8, ago(30 * 24));
    const t0 = h!.clock.now();
    await ownersPosts(t0);
    await learnOnce(h!);
    expect(await ceiling()).toBe(6);
    const trialEnds = new Date((await currentChoice(h!, "posting.max_per_day", "account:x-legiit")).trial.expiresAt);

    // Under 6: two posts a day back at the level before the fall, while qualifying work waited for a free slot.
    const GOOD = [8, 9, 7, 8, 9, 8, 7, 9];
    const day = async (d: number) => {
      for (const k of [0, 1]) await fixtureAction(h!, { ...X, at: after(t0, d * 24 + 2 + k * 8), readings: { engagements: GOOD[(2 * d + k) % GOOD.length]! } });
    };
    for (let d = 0; d < 8; d++) await day(d);
    h!.clock.advance(8 * 24 * 3600);
    await heldBack(h!, "post:x-legiit:x", [1, 3, 5]);
    const mid = await learnOnce(h!);
    expect(mid.heldBack).toContain("posting.max_per_day:x-legiit: raise waits for the running trial");
    expect(await ceiling()).toBe(6);

    // Near the end of the trial: the lower ceiling is kept on its own results, then raised one step on fresh evidence.
    for (let d = 8; d < 13; d++) await day(d);
    h!.clock.advance(Math.round((t0.getTime() + 13.5 * DAY - h!.clock.now().getTime()) / 1000));
    expect(h!.clock.now() < trialEnds).toBe(true);
    await heldBack(h!, "post:x-legiit:x", [1, 3]);
    const end = await learnOnce(h!);
    expect(end.trials).toContainEqual({ key: "posting.max_per_day", scope: "account:x-legiit", action: "keep" });
    const raised = await currentChoice(h!, "posting.max_per_day", "account:x-legiit");
    expect(raised).toMatchObject({ value: 8, status: "trial", created_by: "learning" });
    expect(raised.rationale).toMatch(/held back by the ceiling and results per post held up/);
    expect(raised.basis.firstParty[0].window).toMatch(/^12 item\(s\) of work created under 6 /);

    // The same evidence raises nothing further.
    for (const s of [3600, 24 * 3600]) {
      h!.clock.advance(s);
      await learnOnce(h!);
      expect(await ceiling()).toBe(8);
    }
    expect((await choiceHistory(h!, "posting.max_per_day", "account:x-legiit")).map((v) => [v.value, v.status])).toEqual([[8, "labelled_assumption"], [6, "trial"], [6, "verified"], [8, "trial"]]);
  }, 240_000);

  const MAIL = { account: "mail-legiit", channel: "outreach", operation: "gmail.messages.send", family: "15-outreach", kind: "cold_outreach", form: "email", declared: ["reply", "placement_found", "bounces", "complaints"] };
  const MACC: [string, string, string, string[]] = ["mail-legiit", "outreach", "double", ["gmail.messages.send"]];
  const volume = async () => (await currentChoice(h!, "outreach.max_new_per_day", "account:mail-legiit")).value;

  it("outreach: a bounce rise cuts new contacts at once (8 → 6); the same bounces never cut again, follow-ups stand in for no first pitch, and new bounces under 6 cut promptly once the sample exists", async () => {
    await start([MACC]);
    await recordChoice(h!, "outreach.max_new_per_day", "account:mail-legiit", 8, ago(30 * 24));
    const t0 = h!.clock.now();
    for (let i = 0; i < 10; i++) {
      await fixtureAction(h!, { ...MAIL, at: after(t0, -10 * 24 + i * 6), readings: { reply: i % 4 === 0 ? 1 : 0, complaints: 0 } });
      await fixtureAction(h!, { ...MAIL, at: after(t0, -3 * 24 + i * 6), readings: { reply: i % 4 === 0 ? 1 : 0, complaints: 0 }, bounced: i % 2 === 0 });
    }
    await learnOnce(h!);
    expect(await volume()).toBe(6);
    expect((await currentChoice(h!, "outreach.max_new_per_day", "account:mail-legiit")).rationale).toMatch(/bounces or complaints rose/);

    // The same job again, an hour later and a day later: those bounces are spent.
    const [job] = await h!.su(`select key from ov.jobs where class = 'learn' order by created_at desc limit 1`);
    await h!.su(`update ov.jobs set state = 'queued', due_at = $2, lease_until = null where key = $1`, [job.key, h!.clock.now()]);
    await h!.tick();
    expect(await volume()).toBe(6);
    for (const s of [3600, 24 * 3600]) {
      h!.clock.advance(s);
      const r = await learnOnce(h!);
      expect(r.heldBack).toContain("outreach.max_new_per_day:mail-legiit: waits for 10 first pitches sent under the current value (0 so far)");
      expect(await volume()).toBe(6);
    }

    // Follow-ups sent since the cut, to people pitched before it, bounce and get replies: none is a new contact.
    for (let i = 0; i < 12; i++) await fixtureAction(h!, { ...MAIL, kind: "follow_up", at: ago(20 - i), readings: { reply: i % 3 === 0 ? 1 : 0, complaints: 0 }, bounced: i % 3 === 1 });
    const f = await learnOnce(h!);
    expect(f.heldBack).toContain("outreach.max_new_per_day:mail-legiit: waits for 10 first pitches sent under the current value (0 so far)");
    expect(await volume()).toBe(6);

    // Ten first pitches sent under 6 in the last three hours all bounce: each counts as soon as it bounces, so the
    // volume falls again the same day, before any reply could mature.
    for (let i = 0; i < 10; i++) await fixtureAction(h!, { ...MAIL, at: ago(3 - i * 0.25), bounced: true });
    await learnOnce(h!);
    expect(await volume()).toBe(4);
    const cut = await currentChoice(h!, "outreach.max_new_per_day", "account:mail-legiit");
    expect(cut.rationale).toMatch(/bounces or complaints rose/);
    expect(cut.basis.firstParty[0].window).toMatch(/^10 item\(s\) of work created under 6 from \S+ \(the value in force since \S+\), against 10 just before$/);

    // And never again on those bounces.
    h!.clock.advance(3600);
    await learnOnce(h!);
    expect(await volume()).toBe(4);
    expect((await choiceHistory(h!, "outreach.max_new_per_day", "account:mail-legiit")).map((v) => v.value)).toEqual([8, 6, 4]);
  }, 240_000);

  const LIST: [string, string, string, string[]] = ["list-legiit", "email", "double", ["getresponse.newsletters.send"]];
  const ISSUE = (segment: string) => ({ account: "list-legiit", channel: "email", operation: "getresponse.newsletters.send", family: "14-email", kind: "newsletter", form: "newsletter", declared: ["clicks", "qualified_visits"], segment });
  const jitter = (i: number) => [0, 1, 2, 1, 0, 2][i % 6]!;
  const spacing = async (segment: string) => (await currentChoice(h!, "newsletter.min_days_between_issues", `segment:${segment}`)).value;

  it("newsletter spacing: each direction moves once on the same issues (buyers 7 → 9, agencies 7 → 5), waits for issues sent under the new spacing, and moves again only on them", async () => {
    // Issues are days apart, so the minimum sample here is five issues and results are kept for 90 days (both recorded).
    await start([LIST], 5);
    await recordChoice(h!, "learning.horizon_days", "global", 90);
    await recordChoice(h!, "newsletter.min_days_between_issues", "segment:buyers", 7, ago(60 * 24));
    await recordChoice(h!, "newsletter.min_days_between_issues", "segment:agencies", 7, ago(60 * 24));
    const t0 = h!.clock.now();
    for (let i = 0; i < 10; i++) {
      const recent = i >= 5;
      await fixtureAction(h!, { ...ISSUE("buyers"), at: after(t0, -(52 - i * 5) * 24), readings: { clicks: 120 + jitter(i) * 3, delivered: 2000, unsubscribes: recent ? 14 + jitter(i) : 3 + jitter(i), complaints: recent ? 3 : 0, bounces: 10 } });
      await fixtureAction(h!, { ...ISSUE("agencies"), at: after(t0, -(51 - i * 5) * 24), readings: { clicks: 80 + jitter(i) * 2, delivered: 900, unsubscribes: 3 + jitter(i), complaints: 0, bounces: 4 } });
    }
    await heldBack(h!, "newsletter:list-legiit:agencies", [2, 9, 16]);
    await learnOnce(h!);
    expect(await spacing("buyers")).toBe(9);
    expect(await spacing("agencies")).toBe(5);

    // The same job again, an hour later and a day later: in neither direction do the same issues move it again.
    const [job] = await h!.su(`select key from ov.jobs where class = 'learn' order by created_at desc limit 1`);
    await h!.su(`update ov.jobs set state = 'queued', due_at = $2, lease_until = null where key = $1`, [job.key, h!.clock.now()]);
    await h!.tick();
    for (const s of [3600, 24 * 3600]) {
      h!.clock.advance(s);
      const r = await learnOnce(h!);
      expect(r.heldBack).toContain("newsletter.min_days_between_issues:buyers: waits for 5 issues sent under the current spacing (0 so far)");
      expect(r.heldBack).toContain("newsletter.min_days_between_issues:agencies: waits for 5 issues sent under the current spacing (0 so far)");
      expect([await spacing("buyers"), await spacing("agencies")]).toEqual([9, 5]);
    }

    // Issues sent under the new spacings, fewer than the sample: nothing moves.
    const buyersIssue = (d: number, i: number) => fixtureAction(h!, { ...ISSUE("buyers"), at: after(t0, d * 24), readings: { clicks: 120 + jitter(i) * 3, delivered: 2000, unsubscribes: 30 + jitter(i), complaints: 6, bounces: 10 } });
    const agenciesIssue = (d: number, i: number) => fixtureAction(h!, { ...ISSUE("agencies"), at: after(t0, d * 24), readings: { clicks: 80 + jitter(i) * 2, delivered: 900, unsubscribes: 3 + jitter(i), complaints: 0, bounces: 4 } });
    for (const [i, d] of [2, 11, 20].entries()) await buyersIssue(d, i);
    for (const [i, d] of [2, 7, 12, 17].entries()) await agenciesIssue(d, i);
    h!.clock.advance(Math.round((t0.getTime() + 21 * DAY - h!.clock.now().getTime()) / 1000));
    const few = await learnOnce(h!);
    expect(few.heldBack).toContain("newsletter.min_days_between_issues:buyers: waits for 5 issues sent under the current spacing (3 so far)");
    expect(few.heldBack).toContain("newsletter.min_days_between_issues:agencies: waits for 5 issues sent under the current spacing (4 so far)");
    expect([await spacing("buyers"), await spacing("agencies")]).toEqual([9, 5]);

    // Five buyer issues under 9 drew even more unsubscribes and complaints than the five before the change: spaced one
    // step further (9 → 11), on those five issues. Agency issues under 5 held, with no material waiting: unchanged.
    for (const [i, d] of [29, 38].entries()) await buyersIssue(d, i + 3);
    for (const [i, d] of [22, 27, 32, 37].entries()) await agenciesIssue(d, i + 4);
    h!.clock.advance(Math.round((t0.getTime() + 39 * DAY - h!.clock.now().getTime()) / 1000));
    await learnOnce(h!);
    expect([await spacing("buyers"), await spacing("agencies")]).toEqual([11, 5]);
    const wider = await currentChoice(h!, "newsletter.min_days_between_issues", "segment:buyers");
    expect(wider.rationale).toMatch(/unsubscribes, complaints or bounces per delivered message rose/);
    expect(wider.basis.firstParty[0].window).toMatch(/^5 item\(s\) of work created under 9 from \S+ \(the value in force since \S+\), against 5 just before$/);
    h!.clock.advance(24 * 3600);
    await learnOnce(h!);
    expect([await spacing("buyers"), await spacing("agencies")]).toEqual([11, 5]);
    expect((await choiceHistory(h!, "newsletter.min_days_between_issues", "segment:buyers")).map((v) => v.value)).toEqual([7, 9, 11]);
    expect((await choiceHistory(h!, "newsletter.min_days_between_issues", "segment:agencies")).map((v) => v.value)).toEqual([7, 5]);
  }, 240_000);
});
