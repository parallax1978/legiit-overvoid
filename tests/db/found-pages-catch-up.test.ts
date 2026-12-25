/**
 * Pages found for a reader do not wait for the reader's own schedule (found-pages.ts continueFoundPages). The reader
 * starts on them at the next pulse and goes on, one run of the recorded size after another, until none is left; those
 * runs read nothing else and leave the source's schedule alone. Production on 2026-12-25 read four found pages an
 * hour while 175 were found in a day: 260 waited, and research found three days earlier had not been read.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createModelDouble } from "@overvoid/emulators";
import { discourseTopic, serving } from "../support/forum-pages";
import { asInstaller, harness, type Harness } from "../support/harness";
import { runNow, runQueued } from "../support/strategy-world";
import { coreHandlers } from "../../src/engine/handlers";
import { runJob } from "../../src/engine/runner";
import { startFoundReaders } from "../../src/engine/pipeline/found-pages";
import { researchBeingRead, WAKE_RESEARCH } from "../../src/engine/pipeline/strategy-wake";
import { webAdapter } from "../../src/providers/web";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const READER = "02-research-listening:web.demand";
const START = "2026-12-23T03:00:00Z";
const ago = (days: number) => new Date(Date.parse(START) - days * 86_400_000).toISOString();
const topics = Array.from({ length: 10 }, (_, i) =>
  discourseTopic({ id: 940001 + i, title: `Who can help with product photos, shop ${i + 1}`, board: "Ask & Offer", question: true, posts: [{ author: `Owner_${i + 1}`, at: ago(3), says: ["Hi all.", `I run shop ${i + 1} and I am looking for someone to take product photos for our new range.`] }] }),
);
const PAGES = Object.fromEntries(topics.map((t) => [t.url, t.html]));

const waiting = async () => Number((await h!.su<{ n: number }>(`select count(*)::int as n from ov.found_pages where source_id = $1 and read_at is null`, [READER]))[0]!.n);
const chain = () => h!.su<{ id: string; state: string; key: string }>(`select id, state, key from ov.jobs where class = 'discover' and payload->>'foundOnly' = 'true' order by created_at, key`);
const nextRun = async () => (await h!.su<{ next_run_at: Date }>(`select next_run_at from ov.sources where id = $1`, [READER]))[0]!.next_run_at;

let fetched: string[] = [];
/** `down`: addresses whose site answers 503 for now (a page that cannot be loaded, as distinct from one that is gone). */
async function boot(pages = topics.length, down: Set<string> = new Set()) {
  const served = serving(PAGES);
  fetched = served.asked;
  const fetch = async (u: string | URL) => (down.has(String(u)) ? (served.asked.push(String(u)), new Response("try later", { status: 503 })) : served.fetch(u));
  h = await harness({ adapters: [webAdapter], handlers: coreHandlers, model: createModelDouble(), certify: true, fetch: fetch as never });
  const now = h.clock.now();
  await h.su(`insert into ov.sources (id, family, kind, config, active, next_run_at) values ($1, '02-research-listening', 'web.demand', '{}', true, $2) on conflict (id) do update set active = true, next_run_at = excluded.next_run_at, config = '{}'`, [READER, now]);
  // The reader's own interval is on record, as an installation records it: it looks at its own list once an hour.
  await asInstaller(h, (c) =>
    c.query(
      `insert into ov.operating_choices (key, scope, version, value, unit, status, basis, method, change_trigger, rationale, uncertainty, applicability, evidence_class, created_by)
       values ('schedule.cadence_seconds', $1, 1, '3600', 'seconds', 'labelled_assumption', '{}', 'test', 'test', 'test', 'high', $1, 'simulated', 'test') on conflict do nothing`,
      [`source:${READER}`],
    ),
  );
  for (const [i, t] of topics.slice(0, pages).entries()) {
    await h.su(`insert into ov.found_pages (source_id, url, via, context, found_at, evidence_class, title) values ($1, $2, 'web_search_demand', $3, $4, 'sandbox', $5)`, [READER, t.url, `question ${i % 3}`, now, `Who can help with product photos, shop ${i + 1}`]);
  }
  return h;
}

describe("a reader catches up on the pages found for it", () => {
  it("reads on at the next pulse, the recorded number of pages a run, until none is left, and leaves its schedule alone", async () => {
    await boot();
    const perRun = Number((await h!.su<{ v: string }>(`select value::text as v from ov.operating_choices where key = 'discovery.max_new_pages_per_run' and scope = 'global'`))[0]!.v);
    expect(perRun).toBeGreaterThan(0);
    expect(perRun).toBeLessThan(topics.length);

    // The reader's own scheduled run reads the first pages and, with more waiting, queues one run that goes on.
    const first = await runNow(h!, "discover", { sourceId: READER, family: "02-research-listening" });
    expect(first.state).toBe("succeeded");
    expect(await waiting()).toBe(topics.length - perRun);
    const scheduled = await nextRun();
    expect(scheduled.getTime()).toBe(h!.clock.now().getTime() + 3600_000);
    expect((await chain()).map((j) => j.state)).toEqual(["queued"]);

    // Each such run reads the same bounded number, queues its successor while pages are left, and never moves the
    // source's next scheduled look. No clock moves here: the runs do not depend on it to follow one another.
    let runs = 0;
    for (;;) {
      const ran = await runQueued(h!, "discover");
      const found = ran.filter((r) => r.payload.foundOnly === true);
      if (!found.length) break;
      expect(found).toHaveLength(1);
      expect(found[0]!.state).toBe("succeeded");
      expect(found[0]!.result!.foundRead).toBeLessThanOrEqual(perRun);
      runs++;
      expect(runs).toBeLessThan(10);
    }
    expect(runs).toBe(Math.ceil((topics.length - perRun) / perRun));
    expect(await waiting()).toBe(0);
    expect(await nextRun()).toEqual(scheduled);
    // The last run found nothing left and queued nothing.
    expect((await chain()).every((j) => j.state === "succeeded")).toBe(true);
    // Every page was fetched once and stored as one reading.
    expect(Number((await h!.su<{ n: number }>(`select count(*)::int as n from ov.signals where source_id = $1`, [READER]))[0]!.n)).toBe(topics.length);
    // Each run said what it did, in words a person can read.
    const reads = await h!.su<{ detail: string | null }>(`select detail from ov.source_reads where source_id = $1 order by at, id`, [READER]);
    expect(reads.some((r) => /^read \d+ of the pages found earlier; \d+ still to read$/.test(r.detail ?? ""))).toBe(true);
    expect(reads.some((r) => /^read \d+ of the pages found earlier$/.test(r.detail ?? ""))).toBe(true);
  });

  it("one such run at a time for a reader: pages found meanwhile join the one that is going", async () => {
    await boot(6);
    const max = 3;
    // A search has just queued pages: the reader is started on them at once, not at its next scheduled look.
    expect(await h!.deps.db.tx("ov_app", (c) => startFoundReaders(c, max, h!.clock.now()))).toBe(1);
    expect(await chain()).toHaveLength(1);
    // More pages found a moment later start no second run.
    h!.clock.advance(60);
    await h!.su(`insert into ov.found_pages (source_id, url, via, context, found_at, evidence_class) values ($1, $2, 'web_search_demand', 'question 9', $3, 'sandbox')`, [READER, topics[7]!.url, h!.clock.now()]);
    expect(await h!.deps.db.tx("ov_app", (c) => startFoundReaders(c, max, h!.clock.now()))).toBe(1);
    expect(await chain()).toHaveLength(1);
    // While that run is going, the buyers' reader counts as reading its research; a strategy run that waits for it is
    // made due when the last page has been read.
    expect(await h!.deps.db.tx("ov_app", (c) => researchBeingRead(c, h!.clock.now()))).toBe(7);
    const due = new Date(h!.clock.now().getTime() + 1_200_000);
    const strategy = (await h!.su<{ id: string }>(`insert into ov.jobs (key, class, payload, state, due_at, wake_condition, defer_reason, fairness_key) values ('test:strategy:waits', 'strategy', '{}', 'deferred', $1, $2, 'reading', 'strategy') returning id`, [due, WAKE_RESEARCH]))[0]!.id;
    for (let i = 0; i < 6 && (await waiting()) > 0; i++) await runQueued(h!, "discover");
    expect(await waiting()).toBe(0);
    expect(await h!.deps.db.tx("ov_app", (c) => researchBeingRead(c, h!.clock.now()))).toBe(0);
    expect((await h!.su<{ due_at: Date }>(`select due_at from ov.jobs where id = $1`, [strategy]))[0]!.due_at).toEqual(h!.clock.now());
  });

  it("two runs of one reader at the same moment read different pages: none is fetched twice, and a dead run's pages come free when its lease ends", async () => {
    await boot();
    const perRun = Number((await h!.su<{ v: string }>(`select value::text as v from ov.operating_choices where key = 'discovery.max_new_pages_per_run' and scope = 'global'`))[0]!.v);
    const now = h!.clock.now();
    const lease = new Date(now.getTime() + 600_000);
    const job = async (key: string, payload: Record<string, unknown>) =>
      (await h!.su<{ id: string }>(`insert into ov.jobs (key, class, payload, state, due_at, lease_no, lease_until, attempts, fairness_key, created_at, updated_at) values ($1, 'discover', $2, 'running', $3, 1, $4, 1, 'discover', $3, $3) returning id`, [key, JSON.stringify(payload), now, lease]))[0]!.id;
    // The reader's scheduled run and a run that goes through the found pages, under way together.
    const a = await job("test:together:scheduled", { sourceId: READER, family: "02-research-listening" });
    const b = await job("test:together:found", { sourceId: READER, family: "02-research-listening", foundOnly: true });
    await Promise.all([runJob(h!.deps, coreHandlers, a, 1), runJob(h!.deps, coreHandlers, b, 1)]);
    expect((await h!.su(`select state from ov.jobs where id = any($1)`, [[a, b]])).map((r) => r.state)).toEqual(["succeeded", "succeeded"]);
    expect(fetched).toHaveLength(2 * perRun);
    expect(new Set(fetched).size).toBe(fetched.length);
    expect(await waiting()).toBe(topics.length - 2 * perRun);
    expect((await h!.su(`select 1 from ov.found_pages where claimed_until is not null`)).length).toBe(0);

    // A run that died after taking its pages: nobody else reads them while its lease lasts, and they are read after.
    const dead = (await h!.su<{ id: string }>(`update ov.found_pages set claimed_until = $2 where id in (select id from ov.found_pages where source_id = $1 and read_at is null order by id limit 2) returning id`, [READER, lease])).map((r) => String(r.id)).sort();
    for (let i = 0; i < 4 && (await waiting()) > dead.length; i++) await runQueued(h!, "discover");
    expect((await h!.su<{ id: string }>(`select id from ov.found_pages where source_id = $1 and read_at is null`, [READER])).map((r) => String(r.id)).sort()).toEqual(dead);
    h!.clock.advance(601);
    await runNow(h!, "discover", { sourceId: READER, family: "02-research-listening", foundOnly: true });
    expect(await waiting()).toBe(0);
    expect(new Set(fetched).size).toBe(fetched.length);
  });

  it("a page that cannot be loaded is tried the recorded number of times and then no longer waited for; a reader that can fetch nothing starts nothing", async () => {
    await boot(2);
    const gone = "https://community.shopify.com/t/gone/940099";
    await h!.su(`insert into ov.found_pages (source_id, url, via, context, found_at, evidence_class) values ($1, $2, 'web_search_demand', 'question 1', $3, 'sandbox')`, [READER, gone, h!.clock.now()]);
    const max = Number((await h!.su<{ v: string }>(`select value::text as v from ov.operating_choices where key = 'jobs.max_attempts' and scope = 'job_class:discover'`))[0]?.v ?? 1);
    await runNow(h!, "discover", { sourceId: READER, family: "02-research-listening" });
    for (let i = 0; i < max + 2; i++) await runQueued(h!, "discover");
    const row = (await h!.su<{ read_at: Date | null; attempts: number; outcome: string }>(`select read_at, attempts, outcome from ov.found_pages where url = $1`, [gone]))[0]!;
    // Either the reader recorded that the page is not there, or it ran out of tries: in both cases nothing waits.
    expect(row.read_at !== null || row.attempts >= max).toBe(true);
    expect((await chain()).filter((j) => j.state !== "succeeded")).toEqual([]);
    expect(await h!.deps.db.tx("ov_app", (c) => researchBeingRead(c, h!.clock.now()))).toBe(0);

    // With no recorded number of pages a run, nothing is fetched and no run is queued to go on.
    await h!.su(`insert into ov.found_pages (source_id, url, via, context, found_at, evidence_class) values ($1, $2, 'web_search_demand', 'question 2', $3, 'sandbox')`, [READER, topics[5]!.url, h!.clock.now()]);
    await h!.su(`delete from ov.operating_choices where key = 'discovery.max_new_pages_per_run'`);
    const before = (await chain()).length;
    await runNow(h!, "discover", { sourceId: READER, family: "02-research-listening" });
    expect((await chain()).length).toBe(before);
    expect(await waiting()).toBe(1);
  });

  it("a page that could not be loaded is tried again at the reader's own look, not pulse after pulse; a run that loads nothing does not go on", async () => {
    const down = new Set<string>(topics.map((t) => t.url));
    await boot(topics.length, down);
    const perRun = Number((await h!.su<{ v: string }>(`select value::text as v from ov.operating_choices where key = 'discovery.max_new_pages_per_run' and scope = 'global'`))[0]!.v);
    const max = 5;
    const tries = async () => (await h!.su<{ attempts: number; n: number }>(`select attempts, count(*)::int as n from ov.found_pages where source_id = $1 and read_at is null group by 1 order by 1`, [READER])).map((r) => [r.attempts, r.n]);
    const look = () => runNow(h!, "discover", { sourceId: READER, family: "02-research-listening" });

    // Every site is down. The reader's own look tries the first pages once; with nothing loaded, no run goes on, and
    // a strategy run does not wait for pages nobody is reading.
    await look();
    expect(await tries()).toEqual([[0, topics.length - perRun], [1, perRun]]);
    expect(await chain()).toEqual([]);
    expect(await h!.deps.db.tx("ov_app", (c) => researchBeingRead(c, h!.clock.now()))).toBe(0);

    // The sites answer again, except those of the pages already tried. A search that finds more starts the reader:
    // the runs that go on read every page not tried yet and leave the tried ones alone, however many pulses pass.
    const tried = (await h!.su<{ url: string }>(`select url from ov.found_pages where source_id = $1 and attempts > 0`, [READER])).map((r) => r.url);
    down.clear();
    for (const u of tried) down.add(u);
    expect(await h!.deps.db.tx("ov_app", (c) => startFoundReaders(c, max, h!.clock.now()))).toBe(1);
    for (let i = 0; i < 8; i++) await runQueued(h!, "discover");
    expect(await tries()).toEqual([[1, perRun]]);
    expect((await chain()).filter((j) => j.state !== "succeeded")).toEqual([]);
    const asked = fetched.length;
    for (let i = 0; i < 3; i++) await runQueued(h!, "discover");
    expect(fetched.length).toBe(asked);

    // At the reader's own next look the tried pages get their second try: still down, so they keep waiting, a try
    // fewer. Once the sites answer, the following look reads them.
    h!.clock.advance(3600);
    await look();
    expect(await tries()).toEqual([[2, perRun]]);
    expect((await chain()).filter((j) => j.state !== "succeeded")).toEqual([]);
    down.clear();
    h!.clock.advance(3600);
    await look();
    expect(await waiting()).toBe(0);
  });
});
