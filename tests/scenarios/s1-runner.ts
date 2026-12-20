/**
 * Scenario 1 runner (plan section 13): the production tick, driven by a fake clock through a simulated month that
 * crosses a month boundary, against the simulated world only. Nobody answers any review, proposal or message; the only
 * human acts are the one-time setup before the month starts and the owner's revocation the world schedules.
 *
 * The verdict comes from the independent judge, which reads the world's ledger and the expectations sealed before the
 * run. Checks on the application's own tables (each held item requested once, waiting never counted as failure) are
 * returned separately, so the judge stays independent of the application.
 */
import { createWorld, generateWorld, type World } from "@overvoid/sim-world";
import { judge, seal, type Verdict } from "@overvoid/sim-judge";
import { asInstaller, harness, fixtureAccount, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { MemoryMediaStore } from "../../src/media/store";
import { createModelDouble, type ModelDoubleOptions } from "../../packages/emulators/src/model-double";
import { writeChoiceVersion } from "../../src/engine/choices";
import { revokeGrant } from "../../src/engine/grants";
import type { Strategies } from "../../src/engine/strategies";
import type { ChoiceKey } from "../../src/core/operating-choices";
import type { ProviderAdapter } from "../../src/providers/types";

export interface S1Options {
  seed: number;
  days?: number;
  strategies?: Partial<Strategies>;
  model?: ModelDoubleOptions;
  /** Runs once after install, before the month starts (used by broken variants that change the database). */
  afterInstall?: (h: Harness) => Promise<void>;
  /** Called before every pulse with the simulated time. Returning "skip" withholds that pulse (broken variants only). */
  onPulse?: (now: Date, h: Harness) => void | "skip" | Promise<void | "skip">;
  /** Wraps the world's adapters at the boundary (broken variants that misuse send or reconcile results). */
  wrapAdapters?: (adapters: ProviderAdapter[]) => ProviderAdapter[];
  log?: (line: string) => void;
}

export interface S1Result {
  world: World;
  sealed: string;
  verdict: Verdict;
  app: {
    heldItems: number;
    /** Held items requested more than once: a second entry for the same subject, or the same entry asked again. */
    itemsRequestedTwice: number;
    pendingCountedAsFailed: number;
    outageIncidents: number;
    verified: number;
    reports: number;
    /** Seller registrations, recruitment leads, first listings and unclear registrations the world produced. */
    excludedOutcomes: number;
    /** Of those, how many the application counted as a result (must be none, OD-11). */
    excludedCredited: number;
  };
  /**
   * Running totals at the END of each simulated day (after its last pulse), so a row lines up with that day's own counts.
   * posts: public X posts the provider actually created; postAttempts: every post request that reached the X emulator,
   * including those the network lost before they arrived (never created, so never public and never verified);
   * mail: emails that took effect; verified: deliveries the app verified (posts and emails together).
   */
  trace: Array<{ day: number; posts: number; postAttempts: number; mail: number; held: number; verified: number }>;
  /** Superuser reads of the app's own tables, for the app-side checks and the trace. The judge never uses it. */
  query(sql: string, params?: unknown[]): Promise<any[]>;
  close(): Promise<void>;
}

const HOUR = 3600;
/** The simulation's scheduler: one fake-clock pulse an hour. Recorded as the host so the pulse interval and the
 * monitor's thresholds derive from the pulse the run actually delivers (plan section 7, OD-20). */
export const SIM_HOST = {
  name: "simulation-hourly", minPulseSeconds: 3600, maxFunctionSeconds: 300,
  source: { url: "https://github.com/parallax1978/legiit-overvoid/blob/claude/friendly-cori-plqhyf/docs/PLAN.md", title: "Scenario 1: the simulation pulses once per simulated hour", readAt: "2026-12-19", applicability: "simulation only" },
};
const DEST = { marketplace: "https://legiit.com/categories/seo", command_center: "https://legiit.com/command-center", legiit_leads: "https://legiitleads.com/plans" };

export async function runScenario1(o: S1Options): Promise<S1Result> {
  const exp = generateWorld({ seed: o.seed, days: o.days ?? 30 });
  const sealed = seal(exp);
  const world = createWorld(exp);
  const setupAt = new Date(Date.parse(exp.start) - 2 * HOUR * 1000);
  const h = await harness({
    adapters: o.wrapAdapters ? o.wrapAdapters(world.adapters) : world.adapters, handlers: coreHandlers, model: createModelDouble(o.model), certify: true, env: "simulation", seed: o.seed,
    start: setupAt.toISOString(), fetch: world.fetch, strategies: o.strategies, host: SIM_HOST,
    credential: async (id) => (id.startsWith("alert:") ? world.alertUrl : "sim-token"),
    // A configured media store, as a deployment has: rendered images (a new thumbnail) get a public URL.
    media: { store: new MemoryMediaStore(), ffmpeg: null },
  });

  // One-time setup by the owner: grants per account, destinations, sources, the alert destination, and the small
  // labelled operating values a short simulated run needs to reach decisions.
  const owner = await fixtureAccount(h.t.su, "x-legiit", "legiit", "x", "simx", ["x.search.recent", "x.users.posts", "x.mentions.read", "x.posts.create", "x.posts.reply"]);
  await fixtureAccount(h.t.su, "mail-legiit", "legiit", "outreach", "simmail", ["gmail.messages.send", "gmail.inbox.read"]);
  await fixtureAccount(h.t.su, "ga-legiit", "legiit", "analytics", "simga", ["ga4.sessions.read"]);
  await fixtureAccount(h.t.su, "yt-legiit", "legiit", "youtube", "simyt", ["youtube.channel.videos", "youtube.videos.update"]);
  const now = h.clock.now();
  for (const [product, url] of Object.entries(DEST)) {
    await h.su(
      `insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, last_rendered_at) values ($1, $1, 'buyer', $2, $3, 'healthy', $4, $5, $6)`,
      [url, product === "legiit_leads" ? "legiit_leads" : "legiit_com", product, product === "marketplace" ? "Hire SEO freelancers" : product === "command_center" ? "Command Center for agencies" : "Legiit Leads plans", product === "marketplace" ? "SEO services you can order today" : product === "command_center" ? "Client portal, invoicing and reporting for agencies" : "Lead lists for agencies", now],
    );
  }
  await h.su(`insert into ov.sources (id, family, kind, channel, account_id, config, next_run_at) values ('src-x', '02-research-listening', 'x.search', 'x', 'x-legiit', '{"query":"hire seo"}', $1)`, [now]);
  await h.su(`insert into ov.sources (id, family, kind, channel, account_id, config, next_run_at) values ('src-web', '15-outreach', 'web.prospects', 'outreach', null, $1, $2)`, [{ urls: exp.prospects.map((p) => p.pageUrl) }, now]);
  // The YouTube channel's own source is created by the source sync from the grant; nothing to add by hand.
  // The sender identity the owner records at setup (dashboard setting outreach.sender).
  await h.su(`insert into ov.settings (key, value) values ('outreach.sender', $1)`, [exp.sender]);
  await h.su(`insert into ov.alert_destinations (id, kind, secret_ref) values ('owner-alerts', 'webhook', 'alert:owner-alerts')`);
  const choice = (key: ChoiceKey, scope: string, value: unknown) =>
    asInstaller(h, (c) =>
      writeChoiceVersion(c, {
        key, scope, value, unit: "simulation", status: "labelled_assumption", basis: { providerRequirements: [], research: [], firstParty: [] },
        method: "simulation fixture", changeTrigger: "simulation fixture", rationale: "small values so a simulated month reaches decisions", uncertainty: "simulation only", applicability: scope,
        trial: null, evidenceClass: "simulated", createdBy: "simulation", now,
      }),
    );
  await choice("learning.min_sample", "account:x-legiit", 4);
  await choice("posting.max_per_day", "account:x-legiit", 6);
  await choice("measurement.evaluate_after_hours", "account:x-legiit", 12);
  await choice("outreach.max_new_per_day", "account:mail-legiit", 5);
  await choice("outreach.follow_up_max", "account:mail-legiit", 1);
  await choice("outreach.follow_up_gap_days", "account:mail-legiit", 2);
  if (o.afterInstall) await o.afterInstall(h);

  // The month. One pulse an hour; the world moves first so what happened since the last pulse is readable.
  const end = Date.parse(exp.start) + exp.days * 24 * HOUR * 1000;
  const pendingRevocations = [...exp.revocations];
  const trace: S1Result["trace"] = [];
  let lastDay = -1;
  const record = async (day: number) => {
    const counts = (await h.su(`select count(*) filter (where state = 'pending_review')::int held, count(*) filter (where state in ('verified', 'measured'))::int verified from ov.actions`))[0];
    const xPosts = world.ledger.writes.filter((w) => w.host === "x" && w.op === "x.posts.create");
    const posts = xPosts.filter((w) => w.tookEffect && w.public).length;
    const mail = world.ledger.writes.filter((w) => w.host === "mail" && w.tookEffect).length;
    trace.push({ day, posts, postAttempts: xPosts.length, mail, held: counts.held, verified: counts.verified });
    o.log?.(`day ${day}: ${posts} public posts (${xPosts.length} attempts), ${mail} emails, ${counts.verified} verified, ${counts.held} waiting for a person`);
  };
  while (h.clock.now().getTime() < end) {
    const t = h.clock.now();
    const day = Math.floor((t.getTime() - Date.parse(exp.start)) / (24 * HOUR * 1000));
    // The previous day is over: record its running totals before the first pulse of the new day.
    if (day !== lastDay) {
      if (lastDay >= 0) await record(lastDay);
      lastDay = day;
    }
    world.advanceTo(t);
    for (const rv of pendingRevocations.filter((x) => Date.parse(x.at) <= t.getTime())) {
      pendingRevocations.splice(pendingRevocations.indexOf(rv), 1);
      await h.deps.db.tx("ov_web", (c) => revokeGrant(c, { accountId: rv.account, userId: owner, now: t, reason: "owner revoked the account" }), { "ov.actor_user_id": owner, "ov.actor_via": "dashboard" });
    }
    // A withheld pulse stops the application, not the database monitor: its timer runs apart from the scheduler.
    if ((await o.onPulse?.(t, h)) === "skip") await h.monitor();
    else await h.tick();
    h.clock.advance(HOUR);
  }
  if (lastDay >= 0) await record(lastDay);

  const claims = (await h.su(`select external_id, channel, verified_at from ov.actions where state in ('verified', 'measured')`)).map((r) => ({ externalId: r.external_id, channel: r.channel, at: new Date(r.verified_at).toISOString() }));
  const verdict = judge(exp, sealed, world.ledger, claims);

  // The application's own tables, checked apart from the judge.
  const q = async (sql: string) => Number((await h.su(sql))[0].n);
  const app = {
    heldItems: await q(`select count(*)::int n from ov.decision_items`),
    // Nobody approves anything this month, so no approval can have been voided: any second request is a repeat.
    itemsRequestedTwice: await q(`select (select count(*) from (select item_key from ov.decision_items group by item_key having count(*) > 1) x) + (select count(*) from ov.decision_items where request_count > 1) as n`),
    pendingCountedAsFailed: await q(`select count(*)::int n from ov.actions a join ov.decision_items d on d.current_action_id = a.id where d.state = 'waiting' and a.state not in ('pending_review')`),
    outageIncidents: await q(`select count(*)::int n from ov.incidents where kind in ('pulse_missing', 'starvation')`),
    verified: claims.length,
    reports: await q(`select count(*)::int n from ov.reports where kind in ('daily', 'weekly')`),
    excludedOutcomes: await q(`select count(*)::int n from ov.outcomes where (type = 'registration' and registration_type is distinct from 'buyer') or type in ('first_service_listing', 'seller_recruitment_lead')`),
    excludedCredited: await q(`select count(*)::int n from ov.outcomes where ((type = 'registration' and registration_type is distinct from 'buyer') or type in ('first_service_listing', 'seller_recruitment_lead')) and not excluded`),
  };
  return { world, sealed, verdict, app, trace, query: h.su, close: () => h.close() };
}
