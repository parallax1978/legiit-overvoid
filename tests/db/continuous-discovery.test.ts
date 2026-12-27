/**
 * Discovery keeps running with nobody assigning work (OD-13, OD-24; D-053): public and computed sources are scheduled
 * without any account, a source left off for want of an interval comes back with its cursor, an intentional pause does
 * not, a change of access is acted on the same day, a signal saved while nothing could read it is processed exactly
 * once, and every read leaves an honest record.
 */
import { afterEach, describe, expect, it } from "vitest";
import { asInstaller, fixtureAccount, harness, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { createModelDouble, MODEL_DOUBLE_ID } from "../../packages/emulators/src/model-double";
import { capabilities, issueCertificates } from "../../src/roles/harness";
import { ModelUnavailable, type ModelPort } from "../../src/roles/model";
import { NO_CADENCE, requestSchedules } from "../../src/engine/pipeline/sources-sync";
import { queuePending } from "../../src/engine/pipeline/signals";
import type { DiscoveryItem, ProviderAdapter } from "../../src/providers/types";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const RESTRICTION = { summary: "test double", automated: "allowed" as const, conditions: [], sources: [{ url: "https://emulator.local/docs", readAt: "2026-12-22" }] };
type Read = { cursor: Record<string, unknown>; at: string };

/** One read operation answering from `items`, with a log of the reads it served. */
function reader(id: string, provider: string, channel: "x" | "legiit_blog" | "web", items: () => DiscoveryItem[]) {
  const reads: Read[] = [];
  const adapter: ProviderAdapter = {
    provider: `${provider}-${id}`,
    operations: [{ id, provider, channel: channel as never, title: id, spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery", restriction: RESTRICTION, endpoint: { method: "GET", url: `https://${provider}.emulator.local`, docs: "test double" } }],
    async read(ctx: { now(): Date }, r: { cursor: Record<string, unknown> }) {
      reads.push({ cursor: r.cursor, at: ctx.now().toISOString() });
      return { items: items(), cursor: { reads: reads.length } };
    },
    async probe() {
      return { ok: true, detail: "ok" };
    },
  } as unknown as ProviderAdapter;
  return { adapter, reads };
}

const pulses = async (n: number, seconds = 300) => {
  for (let i = 0; i < n; i++) {
    await h!.tick();
    h!.clock.advance(seconds);
  }
};
const source = async (id: string) => (await h!.su(`select * from ov.sources where id = $1`, [id]))[0];
const BLOG = "04-seo:blog.inventory";
const post = (n: number, at: string): DiscoveryItem => ({ externalId: `post-${n}`, observedAt: at, url: `https://legiit.com/blog/post-${n}`, text: `Post ${n}`, author: null, kind: "post", metrics: {}, meta: {} }) as unknown as DiscoveryItem;

describe("public and computed sources run without an account", () => {
  it("a fresh install schedules every one of them and reads a public source again by itself", async () => {
    const feed = reader("blog.feed.read", "blog", "legiit_blog", () => [post(1, "2027-01-04T11:00:00Z")]);
    const pages = reader("legiit.pages.render", "legiit", "web", () => []);
    const podcasts = reader("rss.feed.read", "rss", "web", () => []);
    h = await harness({ adapters: [feed.adapter, pages.adapter, podcasts.adapter], handlers: coreHandlers, model: null });
    await pulses(4);
    expect(await h.su(`select count(*)::int n from ov.accounts`)).toEqual([{ n: 0 }]);
    const off = await h.su(`select id, last_error from ov.sources where not active`);
    expect(off).toEqual([]);
    const without = await h.su(`select s.id from ov.sources s where not exists (select 1 from ov.operating_choices o where o.key = 'schedule.cadence_seconds' and o.superseded_at is null and o.scope in ('source:' || s.id, 'source_kind:' || s.kind))`);
    expect(without).toEqual([]);
    // Each value carries its basis: an hourly starting value is labelled as the assumption it is.
    const cadence = await h.su(`select value, status, rationale, created_by from ov.operating_choices where key = 'schedule.cadence_seconds' and scope = 'source:${BLOG}' and superseded_at is null`);
    expect(cadence[0]).toMatchObject({ value: 3600, status: "labelled_assumption", created_by: "calibration" });

    // The first read is not repeated by the calibration; the next ones follow the interval, from the kept cursor.
    expect(feed.reads.length).toBe(1);
    await pulses(26);
    expect(feed.reads.length).toBeGreaterThanOrEqual(3);
    expect(feed.reads[1]!.cursor).toEqual({ reads: 1 });
    const log = await h.su(`select outcome, new_items, next_run_at from ov.source_reads where source_id = $1 order by id`, [BLOG]);
    expect(log[0]).toMatchObject({ outcome: "read", new_items: 1 });
    expect(log[1]).toMatchObject({ outcome: "unchanged", new_items: 0 });
    expect(log.slice(1).every((r) => r.next_run_at !== null)).toBe(true);
    // A source with nothing to read says so; it is not a successful empty read.
    for (const id of ["04-seo:legiit.render", "10-video-podcasts:podcast.feed"]) expect(await source(id)).toMatchObject({ active: true, last_outcome: "held", last_outcome_detail: expect.stringMatching(/^no (?:page|podcast feed)/) });
    expect(pages.reads.length + podcasts.reads.length).toBe(0);
    const waiting = await source("15-outreach:web.prospects");
    expect(waiting).toMatchObject({ active: true, last_outcome: "failed" }); // no web reader is installed in this harness
  });

  it("restores the sources an earlier version left off, with their cursors, and leaves an intentional pause alone", async () => {
    const feed = reader("blog.feed.read", "blog", "legiit_blog", () => []);
    h = await harness({ adapters: [feed.adapter], handlers: coreHandlers, model: null });
    await pulses(3);
    await h.su(`update ov.jobs set state = 'cancelled' where class in ('discover', 'calibrate') and state in ('queued', 'deferred')`);
    h.clock.advance(3600);
    await h.su(`delete from ov.operating_choices where key in ('schedule.cadence_seconds', 'listening.max_reads_per_cycle') and scope like 'source:%'`);
    // The state found in production on 2026-12-22: off after one run, for want of an interval.
    await h.su(`update ov.sources set active = false, last_error = $1, cursor = '{"mark": 7}', last_success_at = null`, [NO_CADENCE]);
    await h.su(`update ov.sources set last_error = null where id = '08-landing-measurement:ops.health'`); // paused by a person
    await h.su(`update ov.sources set last_error = 'grant: read operation no longer granted or usable' where id = '13-paid:paid.angles'`);
    const before = feed.reads.length;
    await pulses(3);
    const rows = await h.su(`select id, active, cursor from ov.sources order by id`);
    expect(rows.filter((r) => !r.active).map((r) => r.id)).toEqual(["08-landing-measurement:ops.health", "13-paid:paid.angles"]);
    expect(feed.reads.length).toBe(before + 1);
    expect(feed.reads.at(-1)!.cursor).toEqual({ mark: 7 });
    expect((await source("14-email:return.due")).cursor).toEqual({ mark: 7 });
    // Asking again for schedules that exist queues nothing.
    expect(await h.deps.db.tx("ov_app", (c) => requestSchedules(c, h!.clock.now()))).toBe(0);
  });

  it("a source whose due time already had its job is read again at the next pulse, not left on it for good", async () => {
    const feed = reader("blog.feed.read", "blog", "legiit_blog", () => []);
    h = await harness({ adapters: [feed.adapter], handlers: coreHandlers, model: null });
    await pulses(2);
    const before = feed.reads.length;
    // What the first read leaves when its interval is recorded at that very instant: on, due then, that job finished.
    const at = h.clock.now();
    await h.su(`update ov.jobs set state = 'cancelled' where class = 'discover' and payload->>'sourceId' = $1 and state in ('queued', 'deferred')`, [BLOG]);
    await h.su(`insert into ov.jobs (key, class, payload, due_at, state) values ($1, 'discover', $2, $3, 'succeeded')`, [`discover:${BLOG}:${at.toISOString()}`, { sourceId: BLOG }, at]);
    await h.su(`update ov.sources set active = true, next_run_at = $2 where id = $1`, [BLOG, at]);
    h.clock.advance(300);
    await pulses(3);
    // Read once, back on its interval, and not once per pulse.
    expect(feed.reads.length).toBe(before + 1);
    expect(new Date((await source(BLOG)).next_run_at).getTime()).toBeGreaterThan(h.clock.now().getTime());
  });

  it("a page reader that had nothing to read runs as soon as search finds a page for it, once, and not again an hour later", async () => {
    const pages = reader("web.page.fetch", "web", "web", () => []);
    h = await harness({ adapters: [pages.adapter], handlers: coreHandlers, model: null });
    await pulses(4);
    const READER = "02-research-listening:web.demand";
    const before = await source(READER);
    expect(before).toMatchObject({ active: true, last_outcome: "held" });
    expect(new Date(before.next_run_at).getTime()).toBeGreaterThan(h.clock.now().getTime() + 900_000);
    expect(pages.reads).toHaveLength(0);
    await h.su(`insert into ov.found_pages (source_id, url, via, context, found_at, evidence_class) values ($1, 'https://community.example/t/need/1', 'web_search', 'looking for a logo designer', $2, 'simulated')`, [READER, h.clock.now()]);
    await pulses(3);
    expect(pages.reads).toHaveLength(1);
    const after = await source(READER);
    expect(new Date(after.last_run_at).getTime()).toBeGreaterThan(new Date(before.last_run_at).getTime());
    // One run is queued for its next turn, and the hour it had been waiting for passes without another.
    const queued = await h.su(`select due_at from ov.jobs where class = 'discover' and state = 'queued' and payload->>'sourceId' = $1`, [READER]);
    expect(queued.map((r: any) => new Date(r.due_at).toISOString())).toEqual([new Date(after.next_run_at).toISOString()]);
  });

  it("discussions that ask for something are read first, newest first, and sellers' offers last", async () => {
    const pages = reader("web.page.fetch", "web", "web", () => []);
    const asked: string[] = [];
    const real = pages.adapter.read!.bind(pages.adapter);
    pages.adapter.read = async (ctx, r) => {
      asked.push(...(((r.params as { urls?: string[] }).urls ?? []) as string[]));
      return real(ctx, r);
    };
    h = await harness({ adapters: [pages.adapter], handlers: coreHandlers, model: null });
    await pulses(4);
    const add = (slug: string, title: string | null, published: string | null) =>
      h!.su(`insert into ov.found_pages (source_id, url, via, context, found_at, evidence_class, title, published_at) values ('02-research-listening:web.demand', $1, 'web_search', 'q', $2, 'simulated', $3, $4)`, [`https://community.example/t/${slug}/1`, h!.clock.now(), title, published]);
    await add("offer", "[Offer] Free AI buyer test: see why ChatGPT skips your product", "2027-01-04T00:00:00Z");
    await add("tip", "Workflow tip: drafting product descriptions", "2027-01-03T00:00:00Z");
    await add("old-need", "Looking for a Shopify SEO freelancer, any good suggestions?", "2026-06-01T00:00:00Z");
    await add("new-need", "Who can help redesign my store?", "2027-01-02T00:00:00Z");
    for (let i = 0; i < 6 && asked.length < 4; i++) {
      await pulses(1);
      h.clock.advance(3600);
    }
    expect(asked.map((u) => u.split("/")[4])).toEqual(["new-need", "old-need", "tip", "offer"]);
    // The searches take turns: three new hiring threads do not keep the older Command Center question waiting.
    asked.length = 0;
    for (const [slug, context, day] of [["hire-1", "hire", 3], ["hire-2", "hire", 4], ["hire-3", "hire", 5], ["first", "what to work on first", 1]] as const) {
      await h.su(`insert into ov.found_pages (source_id, url, via, context, found_at, evidence_class, title, published_at) values ('02-research-listening:web.demand', $1, 'web_search', $2, $3, 'simulated', 'Who can help?', $4)`, [`https://community.example/t/${slug}/1`, context, h.clock.now(), `2027-01-0${day}T00:00:00Z`]);
    }
    await h.su(`update ov.found_pages set read_at = $1 where url like '%/hire-3/%'`, [h.clock.now()]);
    for (let i = 0; i < 6 && asked.length < 3; i++) {
      await pulses(1);
      h.clock.advance(3600);
    }
    expect(asked.map((u) => u.split("/")[4])).toEqual(["first", "hire-2", "hire-1"]);
  });

  it("a run that dies is a failed read: the source goes on to its next one and repeated failures are raised once", async () => {
    const feed = reader("blog.feed.read", "blog", "legiit_blog", () => { throw new Error("feed host unreachable"); });
    h = await harness({ adapters: [feed.adapter], handlers: coreHandlers, model: null });
    await pulses(80);
    const s = await source(BLOG);
    expect(s).toMatchObject({ active: true, last_outcome: "failed" });
    expect(new Date(s.next_run_at).getTime()).toBeGreaterThan(h.clock.now().getTime() - 300_000);
    expect(s.consecutive_failures).toBeGreaterThanOrEqual(3);
    const open = await h.su(`select summary from ov.exceptions where kind = 'source_failing' and scope = $1 and state = 'open'`, [`source:${BLOG}`]);
    expect(open.length).toBe(1);
    expect(open[0].summary).toContain("feed host unreachable");
  });
});

describe("saved signals are processed exactly once", () => {
  const ask = (n: number): DiscoveryItem => ({ externalId: `ask-${n}`, observedAt: "2027-01-04T11:30:00Z", url: `https://x.example/ask/${n}`, text: `Looking to hire an SEO freelancer for our agency, project ${n}`, author: `buyer${n}`, kind: "post", metrics: { replies: 3 }, meta: {} }) as unknown as DiscoveryItem;

  async function world(model: ModelPort | null, count = 3) {
    const search = reader("x.search.recent", "x", "x", () => Array.from({ length: count }, (_, i) => ask(i)));
    h = await harness({ adapters: [search.adapter], handlers: coreHandlers, model });
    await fixtureAccount(h.t.su, "x-legiit", "legiit", "x", "x", ["x.search.recent"]);
    await h.su(`insert into ov.sources (id, family, kind, channel, account_id, config, next_run_at) values ('listen', '02-research-listening', 'x.search', 'x', 'x-legiit', '{"query": "hire seo"}', $1)`, [h.clock.now()]);
    return search;
  }
  const certify = () => h!.t.db.tx("ov_gate", async (c) => {
    for (const cap of capabilities()) {
      await c.query(`insert into ov.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value`, [`model.capability.${cap}`, { modelId: MODEL_DOUBLE_ID }]);
      await issueCertificates(c, { capability: cap, modelId: MODEL_DOUBLE_ID, report: { fixture: "test" }, at: h!.clock.now() });
    }
  });
  const states = async () => (await h!.su(`select extraction, count(*)::int n from ov.signals where source_id = 'listen' group by 1 order by 1`)).map((r) => [r.extraction, r.n]);
  const extractions = async () => (await h!.su(`select count(*)::int n from ov.role_runs where role_id = 'extractor'`))[0].n;

  it("signals read before a model qualified are extracted once it is, and never again", async () => {
    await world(createModelDouble());
    // Before the private model check has passed anything (the harness has certified nothing here).
    await h!.su(`delete from ov.settings where key like 'model.capability.%'`);
    await pulses(3);
    expect(await states()).toEqual([["pending", 3]]);
    expect((await h!.su(`select count(*)::int n from ov.exceptions where kind = 'capability' and scope = 'capability:extract' and state = 'open'`))[0].n).toBe(1);
    expect((await source("listen")).last_outcome_detail).toMatch(/no qualified model/);

    await certify();
    // What the model check does when extraction passes; the same event asked twice queues one run.
    expect(await h!.deps.db.tx("ov_app", (c) => queuePending(c, h!.clock.now(), "qualified:a1"))).toBe(1);
    expect(await h!.deps.db.tx("ov_app", (c) => queuePending(c, h!.clock.now(), "qualified:a1"))).toBe(0);
    await pulses(1);
    expect(await states()).toEqual([["done", 3]]);
    expect(await extractions()).toBe(3);
    expect((await h!.su(`select count(*)::int n from ov.findings where source_id = 'listen'`))[0].n).toBe(3);
    expect((await h!.su(`select count(*)::int n from ov.exceptions where kind = 'capability' and scope = 'capability:extract' and state = 'open'`))[0].n).toBe(0);
    await pulses(30);
    expect(await extractions()).toBe(3);
    expect((await h!.su(`select count(*)::int n from ov.findings where source_id = 'listen'`))[0].n).toBe(3);
  });

  it("a provider outage loses nothing, a long backlog is worked off in bounded runs, and one bad item is set aside", async () => {
    const double = createModelDouble();
    let down = true;
    const seen = new Map<string, number>();
    const port: ModelPort = {
      ...double,
      async generate(req) {
        const key = /project (\d+)/.exec(JSON.stringify(req))?.[1] ?? "other";
        if (down) throw new ModelUnavailable("network", "provider down");
        if (key === "7") throw new Error("this one item always fails");
        // Extraction only: a finding that becomes a private preview is written and reviewed afterwards, by other roles.
        if (req.roleId === "extractor") seen.set(key, (seen.get(key) ?? 0) + 1);
        return double.generate(req);
      },
    };
    await world(port, 60);
    await certify();
    // A recorded limit of 25 items a run: a backlog larger than that is spread over runs.
    await asInstaller(h!, async (c) => {
      for (const [key, value, unit] of [["listening.max_reads_per_cycle", 25, "items"], ["schedule.cadence_seconds", 3600, "seconds"]] as const) await c.query(`insert into ov.operating_choices (key, scope, version, value, unit, status, basis, method, change_trigger, rationale, uncertainty, applicability, evidence_class, created_by) values ($1, 'source:listen', 1, $2, $3, 'labelled_assumption', '{}', 'test', 'test', 'test', 'high', 'source:listen', 'simulated', 'test')`, [key, JSON.stringify(value), unit]);
    });
    await pulses(6);
    expect((await h!.su(`select count(*)::int n from ov.findings where source_id = 'listen'`))[0].n).toBe(0);
    expect((await h!.su(`select count(*)::int n from ov.signals where source_id = 'listen' and extraction = 'failed'`))[0].n).toBe(0);
    down = false;
    await pulses(80);
    expect(await states()).toEqual([["done", 59], ["failed", 1]]);
    expect(seen.size).toBe(59);
    expect([...seen.values()].every((n) => n === 1)).toBe(true);
    expect((await h!.su(`select count(*)::int n from ov.findings where source_id = 'listen'`))[0].n).toBe(59);
  });
});

describe("a change of access is acted on the same day", () => {
  it("a second grant, a corrected credential and an expired grant each take effect without waiting for the next day", async () => {
    const search = reader("x.search.recent", "x", "x", () => []);
    h = await harness({ adapters: [search.adapter], handlers: coreHandlers, model: null });
    await h.su(`insert into ov.facts (key, value, status, verified_at) values ('category:seo', '{"name":"SEO"}', 'verified', $1)`, [h.clock.now()]);
    await fixtureAccount(h.t.su, "x-legiit", "legiit", "x", "x", []);
    await h.su(`insert into ov.jobs (key, class, payload, due_at) values ('probe-1', 'health_probe', $1, $2)`, [{ accountId: "x-legiit" }, h.clock.now()]);
    await pulses(3);
    expect(search.reads.length).toBe(0);
    // The owner grants the read later the same day.
    const g = (await h.su(`update ov.grants set operations = '{x.search.recent}' where account_id = 'x-legiit' returning id`))[0].id;
    await h.su(`insert into ov.jobs (key, class, payload, due_at) values ('health_probe:grant:' || $1::text, 'health_probe', $2, $3)`, [g, { grantId: g, accountId: "x-legiit" }, h.clock.now()]);
    await pulses(4);
    expect(search.reads.length).toBeGreaterThanOrEqual(1);
    // Expired: the very next run is held, with the reason, and reads nothing.
    await h.su(`update ov.grants set expires_at = $1 where account_id = 'x-legiit'`, [new Date(h.clock.now().getTime() - 1000)]);
    const before = search.reads.length;
    await h.su(`update ov.sources set next_run_at = $1 where account_id = 'x-legiit'`, [h.clock.now()]); // X is searched once a day
    await pulses(26);
    expect(search.reads.length).toBe(before);
    const s = (await h.su(`select last_outcome, last_outcome_detail from ov.sources where account_id = 'x-legiit'`))[0];
    expect(s.last_outcome).toBe("held");
    expect(s.last_outcome_detail).toMatch(/not granted/);
  });
});
