/**
 * The day's work (the owner's orders of 28 December 2026, D-123; OD-02, OD-03, OD-20, OD-22): the week's big campaign
 * and everything that pushes it, pages and articles for what buyers search, the biggest first, pitches to the biggest
 * audiences first, nothing sent that needs a person, unread drafts holding nothing back, and the daily report.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { harness, fixtureAccount, type Harness } from "../support/harness";
import { simAdapters, simWorld } from "../support/sim-adapters";
import { coreHandlers } from "../../src/engine/handlers";
import { createModelDouble } from "../../packages/emulators/src/model-double";
import { dailyNumbers, dailyText, fillDay, type LineReport } from "../../src/engine/pipeline/daily-output";
import { choose, currentCampaign, waitingCampaigns } from "../../src/engine/pipeline/big-campaigns";
import { LAPSED_EMAILS } from "../../src/engine/pipeline/first-campaigns";
import { insertOpportunity } from "../../src/engine/pipeline/discover";
import { loadChoices } from "../../src/engine/choices";
import { EVIDENCE_RULE } from "../../src/families/evidence";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});
const MIN = { x: 4, legiit_blog: 3, overvoid_site: 2, outreach: 3 };
const PAGES = ["seo", "seo/link-building", "graphics-design/logo-design", "writing/article-writing"];

async function start(o: { min?: Partial<typeof MIN>; at?: string } = {}) {
  h = await harness({ adapters: simAdapters(simWorld()), handlers: coreHandlers, model: createModelDouble(), certify: true });
  for (const p of PAGES) await h.su(`insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, last_rendered_at) values ($1, $1, 'buyer', 'legiit_com', 'marketplace', 'healthy', $2, 'Hire freelancers', ov.now()) on conflict do nothing`, [`https://legiit.com/categories/${p}`, `Hire ${p}`]);
  await h.su(`insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, last_rendered_at) values ('https://legiit.com/command-center/start', 'https://legiit.com/command-center/start', 'buyer', 'legiit_com', 'command_center', 'healthy', 'Command Center', 'Run your projects', ov.now()) on conflict do nothing`);
  await h.su(`insert into ov.sources (id, family, kind, config, active) values ('15-outreach:web.prospects', '15-outreach', 'web.prospects', '{}', false) on conflict (id) do nothing`);
  for (const [ch, n] of Object.entries(o.min ?? MIN)) await choice("output.daily_min", `channel:${ch}`, n!);
  return h;
}
const choice = async (key: string, scope: string, value: number, at = h!.clock.now(), by = "owner-instruction") => {
  await h!.su(`update ov.operating_choices set superseded_at = ov.now() where key = $1 and scope = $2 and superseded_at is null`, [key, scope]);
  await h!.su(
    `insert into ov.operating_choices (key, scope, version, value, unit, status, basis, method, change_trigger, rationale, uncertainty, applicability, evidence_class, created_at, created_by)
     select $1, $2, coalesce(max(version), 0) + 1, $3, 'pieces', 'labelled_assumption', '{"providerRequirements": [], "research": [], "firstParty": []}', 'owner', 'owner', 'owner', 'owner', 'Legiit', 'simulated', $4, $5 from ov.operating_choices where key = $1 and scope = $2`,
    [key, scope, JSON.stringify(value), at, by],
  );
};
let n = 0;
const prospect = async (kind: string, meta: Record<string, unknown> = {}) => {
  n++;
  const url = `https://site-${n}.example/write-for-us`;
  await h!.su(
    `insert into ov.findings (signal_ids, source_id, family, kind, summary, quote, url, observed_at, products, evidence_strength, fresh_until, meta, dedupe_key)
     values ('{}', '15-outreach:web.prospects', '15-outreach', $1, 'A site that takes articles', 'We welcome guest articles about hiring marketers', $2, ov.now(), '{marketplace}', 0.8, ov.now() + interval '30 days', $3, $4)`,
    [kind, url, { evidenceRule: EVIDENCE_RULE, itemKind: "page", freshness: "current", ...meta }, `prospect-${n}`],
  );
  return url;
};
const run = async (cls = "select") => h!.su(`insert into ov.jobs (key, class, payload, due_at) values ($1, $2, '{}', $3)`, [`now:${cls}:${h!.clock.now().toISOString()}`, cls, h!.clock.now()]);
const pulses = async (k: number, step = 60) => {
  for (let i = 0; i < k; i++) {
    await h!.tick();
    h!.clock.advance(step);
  }
};
const byChannel = async () => Object.fromEntries((await h!.su(`select channel, count(*)::int as n from ov.work_orders where preview and state = 'preview' group by 1`)).map((r) => [r.channel, r.n]));
const tx = async <T,>(fn: (c: any) => Promise<T>): Promise<T> => {
  const c = await h!.t.su.connect();
  try {
    return await fn(c);
  } finally {
    c.release();
  }
};

describe("the daily minimum of every channel", () => {
  it("is written in full the same day, with nobody assigning anything, and sends nothing itself", async () => {
    await start();
    for (let i = 0; i < 5; i++) await prospect("contribution_invitation", i < 2 ? { contact: `editor${i}@site-${i}.example` } : {});
    await run();
    await pulses(40);
    expect(await byChannel()).toMatchObject({ x: 4, legiit_blog: 3, overvoid_site: 2, outreach: 3, email: LAPSED_EMAILS.length });
    // The biggest searches first: nothing under a thousand people, and the largest group has its page.
    const pages = await h!.su(`select o.meta from ov.opportunities o where o.channel = 'overvoid_site' order by (o.meta->>'reach')::int desc`);
    expect(pages[0].meta.reach).toBeGreaterThan(100_000);
    expect(pages.every((p) => p.meta.reach >= 1000)).toBe(true);
    expect((await h!.su(`select count(*)::int as n from ov.actions`))[0].n).toBe(0);
    // Each pitch says who it is for and how to reach them.
    const pitches = await h!.su(`select o.meta, o.mention_target from ov.work_orders w join ov.opportunities o on o.id = w.opportunity_id where w.channel = 'outreach'`);
    for (const p of pitches) expect([p.meta.contact, p.meta.contactName, p.mention_target].every(Boolean)).toBe(true);
    // The brief is made in code: the day's pieces ask no strategist, so each costs one writing.
    expect((await h!.su(`select count(*)::int as n from ov.role_runs r join ov.jobs j on j.id = r.job_id join ov.work_orders w on w.id::text = j.payload->>'workOrderId' where r.role_id = 'strategist' and w.meta ? 'daily'`))[0].n).toBe(0);
    // Looking again the same day makes nothing more.
    await run();
    await pulses(6);
    expect(await byChannel()).toMatchObject({ x: 4, legiit_blog: 3 });
  }, 120_000);

  it("starts by itself within the hour, with nothing found and nobody asking", async () => {
    await start({ min: { x: 2 } });
    await pulses(12);
    expect((await byChannel()).x).toBe(2);
    expect((await h!.su(`select count(*)::int as n from ov.jobs where key like 'select:day:%'`))[0].n).toBeLessThanOrEqual(2);
  }, 60_000);

  it("starts again the next day although nothing of the day before was read, on different subjects", async () => {
    await start({ min: { x: 3, legiit_blog: 2 } });
    await run();
    await pulses(20);
    h!.clock.advance(86400);
    await run();
    await pulses(20);
    // The day's numbers again; by then nobody had picked a campaign for a day, so the biggest one's own articles came too.
    const got = await byChannel();
    expect(got.x).toBe(6);
    expect(got.legiit_blog).toBeGreaterThanOrEqual(4);
    const angles = (await h!.su(`select angle from ov.work_orders where channel = 'legiit_blog'`)).map((r) => r.angle);
    expect(new Set(angles).size).toBe(angles.length);
  }, 120_000);

  it("writes to the biggest audience first, and to nobody who opted out, was already written to, may not be written to or reaches too few", async () => {
    await start({ min: { outreach: 10 } });
    await h!.su(`delete from ov.site_audiences`);
    await h!.su(`insert into ov.site_audiences (host, monthly, page, about, source, read_on) values ('big.example', 90000, 'https://big.example/best', 'SEO agencies', 'test', '2026-12-28'), ('small.example', 300, 'https://small.example/best', 'SEO agencies', 'test', '2026-12-28')`);
    await prospect("contribution_invitation", { contact: "Gone@site.example" });
    await h!.su(`insert into ov_contacts.suppressions (address, reason, source, at) values ('gone@site.example', 'opt_out', 'test', ov.now())`);
    await prospect("contribution_invitation", { contact: "no@site.example", eligibility: { status: "ineligible" } });
    await prospect("creator_candidate", { components: { audienceRelevance: 0.1 } });
    const good = await prospect("partner_candidate", { contact: "team@partner.example" });
    const made = await tx(async (c) => fillDay(c, { choices: await loadChoices(c), now: h!.clock.now(), env: "other", evidenceClass: "simulated" }));
    expect(made.made.outreach).toBe(2);
    const wrote = await h!.su(`select mention_target, meta from ov.opportunities where dedupe_key like 'daily:outreach:%' order by (meta->>'reach')::int desc nulls last`);
    expect(wrote.map((r) => r.mention_target)).toEqual(["https://big.example/best", good]);
    expect(wrote.map((r) => r.meta.reach)).toEqual([90000, null]);
  });

  it("a pitch that offers Chris stays a draft and is marked as his to approve", async () => {
    await start({ min: { outreach: 1 } });
    await h!.su(`delete from ov.site_audiences`);
    await prospect("podcast_guest_invitation", { contact: "host@show.example" });
    await tx(async (c) => fillDay(c, { choices: await loadChoices(c), now: h!.clock.now(), env: "other", evidenceClass: "simulated" }));
    const [w] = await h!.su(`select preview, account_id, meta from ov.work_orders where channel = 'outreach'`);
    expect(w).toMatchObject({ preview: true, account_id: null, meta: { proposesChris: true } });
  });

  it("uses the account that may post, and that post waits for the owner while his approval switch is on", async () => {
    await start({ min: { x: 2 } });
    await fixtureAccount(h!.t.su, "x-legiit", "legiit", "x", "simx", ["x.posts.create", "x.users.posts"]);
    await run("calibrate");
    // The owner's switch, set the way the other database tests set it: no test signs in as the owner.
    await h!.su(`alter table ov.review_controls disable trigger user`);
    await h!.su(`update ov.review_controls set enabled = true where control = 'review_o'`);
    await h!.su(`alter table ov.review_controls enable trigger user`);
    await run();
    await pulses(20);
    const w = await h!.su(`select preview, account_id from ov.work_orders where channel = 'x'`);
    expect(w).toHaveLength(2);
    expect(w.every((r) => !r.preview && r.account_id === "x-legiit")).toBe(true);
    expect((await h!.su(`select distinct state from ov.actions`)).map((r) => r.state)).toEqual(["pending_review"]);
  }, 60_000);
});

describe("one big campaign a week", () => {
  const go = () => tx(async (c) => fillDay(c, { choices: await loadChoices(c), now: h!.clock.now(), env: "other", evidenceClass: "simulated" }));

  it("puts three to the owner, builds the one he picks, and everything that day pushes it", async () => {
    await start();
    expect(await tx((c) => currentCampaign(c, h!.clock.now()))).toBeNull();
    expect((await tx(waitingCampaigns)).map((k) => k.key)).toEqual(["real-price-list", "who-does-ai-recommend", "second-opinion"]);
    expect(await tx((c) => choose(c, "second-opinion", null, h!.clock.now()))).toBe(true);
    await go();
    const own = await h!.su(`select o.channel, o.meta from ov.opportunities o where o.meta->>'bigCampaign' = 'second-opinion'`);
    // Its own pieces across the channels, and pages and articles for its own searches before any other.
    expect(own.map((r) => r.channel)).toEqual(expect.arrayContaining(["overvoid_site", "legiit_blog", "email", "linkedin", null]));
    const [first] = await h!.su(`select meta from ov.opportunities where dedupe_key like 'search:%' order by created_at, dedupe_key limit 1`);
    if (first) expect(first.meta.bigCampaign).toBe("second-opinion");
    expect((await tx(waitingCampaigns))).toEqual([]);
    expect(await tx((c) => choose(c, "second-opinion", null, h!.clock.now()))).toBe(false);
  }, 60_000);

  it("builds the biggest when nobody answered in a day, and not before", async () => {
    await start({ min: { x: 1 } });
    const at = h!.clock.now().getTime();
    const after = (hours: number) => tx((c) => currentCampaign(c, new Date(at + hours * 3600_000)));
    expect(await after(0)).toBeNull();
    expect(await after(23)).toBeNull();
    expect((await after(25))?.key).toBe("real-price-list");
  });

  it("turns no single find into a single piece while the day's work is in force", async () => {
    await start({ min: { x: 1 } });
    await tx((c) =>
      insertOpportunity(
        c,
        { family: "09-organic-social", origin: "calendar_roll", findingIds: [], products: ["marketplace"], objective: "awareness", audienceIntents: ["buyer"], angle: "A small remark about choosing a logo designer", workKind: "original", channel: "x", accountId: null, destinationUrl: null, mentionTarget: null, locale: null, deadline: null, nextCheckAt: h!.clock.now(), ownerRole: "copywriter", dedupeKey: "one-off", components: { evidenceStrength: 1, audienceRelevance: 1 }, meta: {} },
        "simulated",
        h!.clock.now(),
      ),
    );
    await run();
    await pulses(4);
    const [o] = await h!.su(`select state, decision, (select count(*)::int from ov.work_orders w where w.opportunity_id = o.id) as n from ov.opportunities o where dedupe_key = 'one-off'`);
    expect(o).toMatchObject({ state: "scored", n: 0 });
    expect(o.decision.reason).toContain("campaign");
  }, 60_000);
});

describe("the daily report", () => {
  it("gives what was finished on each channel, how many people it could reach, and what waits for the owner", async () => {
    await start({ min: { legiit_blog: 2, x: 1 } });
    await run();
    await pulses(20);
    const now = h!.clock.now();
    const d = await tx(async (c) => dailyNumbers(c, new Date(now.getTime() - 86400_000), now, await loadChoices(c), "other"));
    const blog = d.lines.find((l: LineReport) => l.line === "legiit_blog")!;
    expect(blog).toMatchObject({ minimum: 2, published: 0, drafted: 2 });
    const text = dailyText(d, "https://overvoid.example").join("\n");
    expect(text).toContain("Blog: 2 of 2 articles (0 published, 2 drafted).");
    expect(text).toMatch(/could reach [\d,]{5,} people/);
    expect(text).toContain("Pick this week's campaign");
    expect(text).toContain("https://overvoid.example/content");
  }, 60_000);
});

describe("migration 0069 on an installation that is already running", () => {
  it("replaces the old numbers, keeps the old ones on record, reads the ranking pages, and changes nothing when run again", async () => {
    await start({ min: {} });
    await h!.su(`insert into ov.accounts (id, identity, channel, provider, external_id, display_name) values ('acct-x', 'legiit', 'x', 'x', 'X1', 'Legiit')`);
    await choice("posting.max_per_day", "account:acct-x", 2, h!.clock.now(), "install");
    const old = await h!.su(`select key, scope, value from ov.operating_choices where superseded_at is null and key in ('preview.max_per_day', 'cooldown.repeat_topic_days')`);
    await h!.su(`delete from ov.scoring_models`);
    await h!.su(`insert into ov.scoring_models (version, model) values (1, '{"weights": {"evidence": 0.2}, "qualify": {"minEvidence": 0.4, "minRelevance": 0.5, "minReadiness": 1, "maxRisk": 0.6}}')`);
    await h!.su(`insert into ov.sources (id, family, kind, config, active) values ('15-outreach:web.prospects', '15-outreach', 'web.prospects', '{}', true) on conflict (id) do nothing`);
    const sql = readFileSync("supabase/migrations/0069_daily_output.sql", "utf8");
    const now = async () => (await h!.su(`select key, scope, value, version, created_by from ov.operating_choices where superseded_at is null order by key, scope`)).map((r) => `${r.key} ${r.scope} ${JSON.stringify(r.value)} v${r.version} ${r.created_by}`);
    await h!.su(sql);
    const first = await now();
    const has = (line: string) => expect(first.some((r) => r.startsWith(line)), line).toBe(true);
    for (const l of ["output.daily_min channel:outreach 50", "output.daily_min channel:overvoid_site 20", "output.daily_min channel:legiit_blog 10", "output.daily_min channel:x 10", "cooldown.repeat_topic_days global 0", "preview.max_per_day channel:x 20"]) has(l);
    expect(first.some((r) => /posting\.max_per_day account:\S+ 20 /.test(r))).toBe(true);
    for (const o of old) expect((await h!.su(`select 1 from ov.operating_choices where key = $1 and scope = $2 and superseded_at is not null and value = $3::jsonb`, [o.key, o.scope, JSON.stringify(o.value)])).length + (first.some((r) => r.startsWith(`${o.key} ${o.scope} ${JSON.stringify(o.value)} `)) ? 1 : 0)).toBeGreaterThan(0);
    const [model] = await h!.su(`select version, model from ov.scoring_models order by version desc limit 1`);
    expect(model).toMatchObject({ version: 2, model: { weights: { reach: 0.4 }, qualify: { minReach: 1000, minEvidence: 0, minRelevance: 0.5 } } });
    expect((await h!.su(`select count(*)::int as n from ov.found_pages where via = 'buyer_search'`))[0].n).toBe(8);
    await h!.su(sql);
    expect(await now()).toEqual(first);
    expect((await h!.su(`select max(version) as v from ov.scoring_models`))[0].v).toBe(2);
  }, 60_000);
});
