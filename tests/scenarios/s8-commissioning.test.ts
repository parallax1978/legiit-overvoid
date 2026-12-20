/**
 * Scenario 8, commissioning (plan sections 5, 13 and 14). `deploy()` from `pnpm overvoid:deploy` runs against an empty
 * database and a host double that serves the app's own pulse and recovery routes with the settings each deployment was
 * given, so the activation proof calls the real routes.
 * - A fresh install activates; a second run changes nothing; a redeploy changes only the app and keeps its tokens.
 * - An interrupted run (a failed deployment, a pulse that answered an error) is finished by running the command again,
 *   without deploying twice.
 * - Anything but the authorized isolated target is refused before a single change: no record, another environment,
 *   another project or account, a foreign domain, settings the deploy owns, a database holding another product's
 *   objects or installed for another environment. A pulse with no recorded interval, or one the plan cannot run, is
 *   refused and nothing is registered.
 * - Credentials, reachability and deployment publish nothing. A grant on the dashboard queues the per-operation checks
 *   at once; eligible original work then starts by itself while a reply waits for review A, and an operation that fails
 *   its check stays out of use with its fix while the rest runs.
 * - The monitor: a stopped pulse is recovered at most once per late window; a failing recovery route leads to one
 *   incident with one alert, closed when the pulse returns; a deliberate pause raises nothing. An unreachable database
 *   makes the pulse answer 503 and raise one direct alert however often it is called.
 * The durable runtime's `start` is replaced by a ledger (its documented behaviour: a start whose hook token is held by an
 * open run is refused with HookConflictError). The real runtime is exercised in tests/browser/durable-recovery.spec.ts.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { deploy, type DeployInput } from "../../src/deploy/deploy";
import { parseCostRates } from "../../src/core/cost-rates";
import type { AuthorizedTarget, DeployReport } from "../../src/deploy/types";
import { systemClock } from "../../src/core/types";
import { FakeClock, harness, type Harness } from "../support/harness";
import { emptyDb, hostDouble, installVaultDouble, withProcessEnv, type EmptyDb, type HostDouble } from "../support/commissioning";
import { simAdapters, simWorld, type SimWorld } from "../support/sim-adapters";
import { coreHandlers } from "../../src/engine/handlers";
import { createModelDouble } from "../../packages/emulators/src/model-double";
import { resolveSession, type WebSession } from "../../src/web/session";
import * as write from "../../src/web/dashboard/write";
import type { ProviderAdapter } from "../../src/providers/types";
import { GET as pulseRoute } from "../../src/app/api/tick/route";
import { POST as recoverRoute } from "../../src/app/api/recover/route";

// The durable runtime's start, as a ledger.
const durable = vi.hoisted(() => ({ runs: [] as Array<{ id: string; fn: string; args: unknown[]; token: string | null; open: boolean }> }));
vi.mock("workflow/api", async (importOriginal) => {
  const { HookConflictError } = await import("workflow/errors");
  return {
    ...(await importOriginal<object>()),
    start: async (fn: { name?: string }, args: unknown[], opts?: { hook?: { token?: string } }) => {
      const token = opts?.hook?.token ?? null;
      const held = token ? durable.runs.find((r) => r.token === token && r.open) : undefined;
      if (held) throw new HookConflictError(token!, held.id, { kind: "start" });
      const run = { id: `run-${durable.runs.length + 1}`, fn: fn?.name ?? "anonymous", args, token, open: true };
      durable.runs.push(run);
      return { runId: run.id };
    },
  };
});

const HOUR = 3600;
const clock = new FakeClock(Date.now());
const realNow = systemClock.now;
beforeAll(() => {
  // One clock for the command, the routes it calls and the database monitor.
  systemClock.now = () => clock.now();
});
afterAll(() => {
  systemClock.now = realNow;
});

let h: Harness | undefined;
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  await h?.close().catch(() => undefined);
  h = undefined;
  for (const f of cleanup.splice(0).toReversed()) await f().catch(() => undefined);
  durable.runs.length = 0;
});

const APP = "https://overvoid-staging.example.test";
const ALERT = "https://alerts.example.test/hooks/overvoid-test-only";
const project = (o: Partial<{ id: string; name: string; accountId: string; domains: string[] }> = {}) => ({ id: "prj_staging1", name: "legiit-overvoid-staging", accountId: "team_overvoid", domains: ["overvoid-staging.example.test", "legiit-overvoid-staging.vercel.app"], ...o });

function target(db: EmptyDb, o: Partial<AuthorizedTarget> = {}): AuthorizedTarget {
  return { env: "staging", host: "vercel", project: { id: "prj_staging1", name: "legiit-overvoid-staging", accountId: "team_overvoid" }, plan: "pro", databaseRef: db.name, appUrl: APP, domains: ["legiit-overvoid-staging.vercel.app"], ...o };
}

/** The app's routes, run with the settings the live deployment holds, as the host's function runtime runs them. */
const routes = {
  "GET /api/tick": (req: Request, env: Record<string, string>) => withProcessEnv(env, () => pulseRoute(req)),
  "POST /api/recover": (req: Request, env: Record<string, string>) => withProcessEnv(env, () => recoverRoute(req)),
};

interface Setup {
  db: EmptyDb;
  host: HostDouble;
  logs: string[];
  /** A password in the app's database URL, to prove it is never printed (local trust authentication ignores it). */
  dbPassword: string;
  run(o?: Partial<DeployInput>): Promise<DeployReport>;
}

async function setup(o: { vault?: boolean; project?: ReturnType<typeof project> } = {}): Promise<Setup> {
  const db = await emptyDb();
  cleanup.push(() => db.drop());
  if (o.vault !== false) await installVaultDouble(db);
  const host = hostDouble({ project: o.project ?? project(), appUrl: APP, routes });
  const logs: string[] = [];
  const dbPassword = `pw-${randomBytes(8).toString("hex")}`;
  const runtime = new URL(db.url);
  runtime.password = dbPassword;
  return {
    db, host, logs, dbPassword,
    run: (x = {}) =>
      deploy(
        {
          env: "staging", authorized: target(db), adminDatabaseUrl: db.url, runtimeDatabaseUrl: runtime.toString(), runtimeEnv: { OV_DB_POOL_MAX: "2" },
          cronSecret: null, recoveryToken: null, alertUrl: ALERT, ownerEmail: "owner@example.test", modelCandidates: null, costRates: RATES, revision: "rev-1", ...x,
        },
        { host, now: () => clock.now(), fetch: host.fetch, log: (l) => logs.push(l) },
      ),
  };
}

/** The committed provider rates, as the deploy command reads them. */
const RATES = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../../config/cost-rates.json"), "utf8")) as unknown;

const outcomes = (r: DeployReport) => Object.fromEntries(r.steps.map((s) => [s.step, s.outcome]));
const vaultValue = async (db: EmptyDb, name: string) => (await db.q(`select decrypted_secret from vault.decrypted_secrets where name = $1`, [name]))[0]?.decrypted_secret as string | undefined;
const untouched = async (db: EmptyDb) => Number((await db.q(`select count(*)::int n from pg_namespace where nspname in ('ov', 'ov_contacts')`))[0].n) === 0;
const hostChanged = (host: HostDouble) => host.calls.some((c) => c.call !== "project");

describe("scenario 8: commissioning", () => {
  it("a fresh install activates; a second run changes nothing; a redeploy changes only the app and keeps its tokens", async () => {
    const s = await setup();
    const r1 = await s.run();
    expect(r1.ok, JSON.stringify(r1, null, 2)).toBe(true);
    expect(outcomes(r1)).toEqual({ preflight: "done", migrations: "done", install: "done", pulse: "done", secrets: "done", app: "done", monitor: "pending", activation: "done" });
    // The host received the settings once, the sensitive ones write-only, and one deployment with the pulse every
    // minute (the plan's minimum), on the pulse route.
    const sets = s.host.calls.filter((c) => c.call === "setEnv");
    expect(sets).toHaveLength(1);
    expect(sets[0]!.sensitive).toEqual(["CRON_SECRET", "OV_ALERT_URL", "OV_DATABASE_URL", "OV_RECOVERY_TOKEN"]);
    expect(s.host.deployments.map((d) => [d.pulseCron, d.pulsePath])).toEqual([["* * * * *", "/api/tick"]]);
    // Tokens were generated once into the vault and handed to the host; none of them, the alert address or the
    // database password appears in anything the command printed or reported.
    const cron = await vaultValue(s.db, "overvoid_cron_secret");
    const recovery = await vaultValue(s.db, "overvoid_recovery_token");
    expect(cron).toMatch(/^[0-9a-f]{64}$/);
    expect(recovery).toMatch(/^[0-9a-f]{64}$/);
    expect(s.host.env.CRON_SECRET).toBe(cron);
    expect(s.host.env.OV_RECOVERY_TOKEN).toBe(recovery);
    expect(await vaultValue(s.db, "overvoid_alert_url")).toBe(ALERT);
    const printed = JSON.stringify([s.logs, r1]);
    for (const secret of [cron!, recovery!, ALERT, s.dbPassword]) expect(printed).not.toContain(secret);
    // Installed as staging against emulators, every seeded choice labelled as sandbox evidence, the pulse registered at
    // the host's minimum and the recorded interval kept with its basis.
    expect(await s.db.q(`select name, target_kind, project_ref from ov.env_identity`)).toEqual([{ name: "staging", target_kind: "emulator", project_ref: s.db.name }]);
    expect(await s.db.q(`select distinct evidence_class from ov.operating_choices`)).toEqual([{ evidence_class: "sandbox" }]);
    expect((await s.db.q(`select value from ov.settings where key = 'scheduler.registered_pulse_seconds'`))[0].value).toBe(60);
    expect((await s.db.q(`select value from ov.settings where key = 'recovery_url'`))[0].value).toBe(`${APP}/api/recover`);
    const interval = (await s.db.q(`select value, basis from ov.operating_choices where key = 'scheduler.pulse_interval_seconds' and superseded_at is null`))[0];
    expect(Number(interval.value)).toBeGreaterThanOrEqual(60);
    expect(interval.basis.providerRequirements[0].url).toMatch(/vercel\.com\/docs\/cron-jobs/);
    // Activation: the pulse ran with its token (and refused a caller without it), and the monitor checked in. Nothing
    // was alerted, no incident is open, and no marketing started: no grant, no account, no action.
    expect((await s.db.q(`select name from ov.heartbeats order by name`)).map((r) => r.name)).toEqual(["monitor", "tick"]);
    expect(durable.runs.filter((r) => r.token?.startsWith("ov-alert:"))).toEqual([]);
    expect(await s.db.q(`select kind from ov.incidents where closed_at is null`)).toEqual([]);
    expect(await s.db.q(`select (select count(*)::int from ov.grants) g, (select count(*)::int from ov.accounts) a, (select count(*)::int from ov.actions) x`)).toEqual([{ g: 0, a: 0, x: 0 }]);
    expect(r1.pending.join("\n")).toMatch(/no account is granted/);
    expect(r1.pending.join("\n")).toMatch(/no database timer/);
    // The owner is recorded once, so the first person can sign in; a deploy never changes the owner afterwards.
    expect(r1.pending.join("\n")).not.toMatch(/owner/i);
    expect(await s.db.q(`select u.email, array_agg(r.role) roles from ov.users u join ov.user_roles r on r.user_id = u.id where u.is_owner group by u.email`)).toEqual([{ email: "owner@example.test", roles: ["owner"] }]);
    // The committed provider rates are installed with their sources, so the cost report can price usage (OD-26).
    const installedRates = (await s.db.q(`select value from ov.settings where key = 'cost.rates'`))[0].value;
    expect(installedRates).toEqual(parseCostRates(RATES));
    expect(installedRates.workflowPerThousandEventsMinor.source).toMatch(/vercel\.com\/docs\/workflows\/pricing/);
    expect(r1.pending.join("\n")).not.toMatch(/provider rates/);

    // The same command again: nothing changes, and activation is proven again.
    clock.advance(30);
    const r2 = await s.run();
    expect(r2.ok).toBe(true);
    expect(outcomes(r2)).toEqual({ preflight: "done", migrations: "unchanged", install: "unchanged", pulse: "unchanged", secrets: "unchanged", app: "unchanged", monitor: "pending", activation: "done" });
    expect(s.host.calls.filter((c) => c.call !== "project")).toHaveLength(2);

    // A new revision: only the app is deployed again, with the same tokens.
    clock.advance(600);
    const r3 = await s.run({ revision: "rev-2" });
    expect(r3.ok).toBe(true);
    expect(outcomes(r3)).toMatchObject({ migrations: "unchanged", install: "unchanged", pulse: "unchanged", secrets: "unchanged", app: "done", activation: "done" });
    expect(s.host.deployments).toHaveLength(2);
    expect(s.host.deployments[1]!.env.CRON_SECRET).toBe(cron);
    expect(s.host.deployments[1]!.env.OV_RECOVERY_TOKEN).toBe(recovery);
    expect(await vaultValue(s.db, "overvoid_cron_secret")).toBe(cron);
  }, 120_000);

  it("an interrupted run is finished by running the command again, without deploying twice", async () => {
    const s = await setup();
    // The deployment fails: everything before it is in place, nothing claims activation.
    s.host.failDeploys = 1;
    const r1 = await s.run();
    expect(r1.ok).toBe(false);
    expect(outcomes(r1)).toMatchObject({ migrations: "done", install: "done", pulse: "done", secrets: "done", stopped: "pending" });
    expect(r1.pending.join("\n")).toMatch(/running the command again resumes it/);
    expect(s.host.deployments).toHaveLength(0);
    // Deployed, but the pulse answers an error on the first call (a cold start that failed).
    let failures = 1;
    s.host.override.set("/api/tick", async (req, env) => (failures-- > 0 ? new Response("internal error", { status: 500 }) : routes["GET /api/tick"](req, env)));
    clock.advance(60);
    const r2 = await s.run();
    expect(r2.ok).toBe(false);
    expect(outcomes(r2)).toMatchObject({ migrations: "unchanged", install: "unchanged", app: "done", stopped: "pending" });
    expect(r2.steps.at(-1)!.detail).toMatch(/pulse answered 500/);
    expect(s.host.deployments).toHaveLength(1);
    // Run again: the deployment that already went out is not repeated; activation is proven.
    clock.advance(60);
    const r3 = await s.run();
    expect(r3.ok).toBe(true);
    expect(outcomes(r3)).toMatchObject({ migrations: "unchanged", install: "unchanged", pulse: "unchanged", secrets: "unchanged", app: "unchanged", activation: "done" });
    expect(s.host.deployments).toHaveLength(1);
  }, 120_000);

  it("anything but the authorized isolated target is refused before a single change", async () => {
    const s = await setup();
    const refusedUntouched = async (r: DeployReport, why: RegExp) => {
      expect(r.ok).toBe(false);
      expect(r.steps.map((x) => [x.step, x.outcome])).toEqual([["preflight", "refused"]]);
      expect(r.steps[0]!.detail).toMatch(why);
      expect(await untouched(s.db)).toBe(true);
      expect(hostChanged(s.host)).toBe(false);
    };
    await refusedUntouched(await s.run({ authorized: null }), /no authorized target for staging/);
    await refusedUntouched(await s.run({ authorized: { ...target(s.db), env: "production" } }), /authorized target is for production, not staging/);
    await refusedUntouched(await s.run({ authorized: { ...target(s.db), project: { id: "prj_other", name: "legiit-overvoid-staging", accountId: "team_overvoid" } } }), /not the authorized/);
    await refusedUntouched(await s.run({ authorized: { ...target(s.db), project: { id: "prj_staging1", name: "legiit-overvoid-staging", accountId: "team_someone_else" } } }), /not the authorized/);
    await refusedUntouched(await s.run({ authorized: { ...target(s.db), domains: [] } }), /domains outside the authorized record: legiit-overvoid-staging\.vercel\.app/);
    await refusedUntouched(await s.run({ runtimeEnv: { CRON_SECRET: "x".repeat(40) } }), /set by the deploy itself.*CRON_SECRET/);
    // A rate with no source is never installed: the whole command is refused before any change.
    await refusedUntouched(await s.run({ costRates: { renderPerCpuHourMinor: { value: 12.8, readAt: "2026-12-20" } } }), /renderPerCpuHourMinor has no source/);
    // Another product's table in the database: not an isolated target.
    await s.db.q(`create table public.orders (id int primary key)`);
    const r = await s.run();
    expect(r.steps[0]!.outcome).toBe("refused");
    expect(r.steps[0]!.detail).toMatch(/not Overvoid's \(public\.orders\)/);
    expect(await untouched(s.db)).toBe(true);
    expect(hostChanged(s.host)).toBe(false);
    await s.db.q(`drop table public.orders`);
    // Installed for this environment, then aimed at with another database reference: refused, identity unchanged.
    expect((await s.run()).ok).toBe(true);
    const before = s.host.calls.length;
    const other = await s.run({ authorized: { ...target(s.db), databaseRef: "another-project-ref" } });
    expect(other.steps.map((x) => x.outcome)).toEqual(["refused"]);
    expect(other.steps[0]!.detail).toMatch(/belongs to staging\/ov_e_/);
    expect(s.host.calls.slice(before).every((c) => c.call === "project")).toBe(true);
    expect((await s.db.q(`select project_ref from ov.env_identity`))[0].project_ref).toBe(s.db.name);
  }, 120_000);

  it("the pulse needs a recorded interval the plan can run; otherwise nothing is registered", async () => {
    const s = await setup();
    expect((await s.run()).ok).toBe(true);
    // On a plan whose scheduler runs once a day, the recorded interval cannot be honoured: refused, nothing registered.
    clock.advance(600);
    const hobby = await s.run({ authorized: { ...target(s.db), plan: "hobby" } });
    expect(hobby.ok).toBe(false);
    expect(hobby.steps.at(-1)).toMatchObject({ step: "stopped", outcome: "refused" });
    expect(hobby.steps.at(-1)!.detail).toMatch(/shorter than the host's minimum \(86400 s\)/);
    expect((await s.db.q(`select value from ov.settings where key = 'scheduler.registered_pulse_seconds'`))[0].value).toBe(60);
    expect(s.host.deployments).toHaveLength(1);
    // With no current record of the interval (superseded and not replaced), the pulse is refused the same way.
    await s.db.q(`update ov.operating_choices set superseded_at = now() where key = 'scheduler.pulse_interval_seconds' and superseded_at is null`);
    clock.advance(600);
    const none = await s.run({ revision: "rev-2" });
    expect(none.ok).toBe(false);
    expect(none.steps.at(-1)!.detail).toMatch(/no operating-choice record with its basis; nothing was registered/);
    expect(s.host.deployments).toHaveLength(1);
  }, 120_000);

  it("credentials publish nothing; a grant starts eligible work by itself after its checks, a reply waits, and a failed check holds only its operation", async () => {
    const s = await setup();
    expect((await s.run()).ok).toBe(true);
    // The account owner connects X and the outreach mailbox (credentials present, no grant), as the connect flow
    // records them. Each adapter has a read-only check per operation; the mailbox's send scope is missing.
    const w: SimWorld = simWorld();
    const probes: Array<{ op: string; account: string }> = [];
    const failing = new Map([["gmail.messages.send", "the connected mailbox did not grant the send scope: reconnect it with send access"]]);
    const adapters: ProviderAdapter[] = simAdapters(w).map((a) => ({
      ...a,
      probe: async (_ctx, i) => {
        probes.push({ op: i.operation, account: i.accountId });
        const fix = failing.get(i.operation);
        return fix ? { ok: false, detail: fix, status: "needs_connection" as const } : { ok: true, detail: "read-only check passed" };
      },
    }));
    h = await harness({ adapters, handlers: coreHandlers, model: createModelDouble(), certify: true, env: "staging", db: s.db, start: clock.now().toISOString() });
    for (const [acct, channel, provider] of [["x-legiit", "x", "simx"], ["mail-legiit", "outreach", "simmail"]] as const) {
      const conn = (await h.su(`insert into ov.connections (provider, identity, status, auth_kind, products, external_user, display_name) values ($1, 'legiit', 'connected', 'oauth2', '{}', $2, $2) returning id`, [provider, `u-${acct}`]))[0].id;
      await h.su(`insert into ov.accounts (id, identity, channel, provider, external_id, display_name, connection_id) values ($1, 'legiit', $2, $3, $4, $1, $5)`, [acct, channel, provider, `ext-${acct}`, conn]);
    }
    // The destination the work links to, as the destination verifier recorded it (family 08 covers the verifier).
    await h.su(`insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, last_rendered_at) values ('https://legiit.com/categories/seo', 'https://legiit.com/categories/seo', 'buyer', 'legiit_com', 'marketplace', 'healthy', 'Hire SEO freelancers', 'SEO services you can order today', $1)`, [h.clock.now()]);
    const editor = await person("instruction_editor");
    await write.setStaffList(h.t.db, editor, "listening_queries", "hire seo freelancer");
    const buyer = (n: number) => w.xSearch.push({ externalId: `q${n}`, observedAt: h!.clock.now().toISOString(), url: `https://simx/p/q${n}`, text: `Need to hire an SEO freelancer for backlinks, any good recommendations? (${n})`, kind: "post", author: `@buyer${n}`, metrics: { likes: 3, replies: 1 } });
    let n = 0;
    const hours = async (k: number) => {
      for (let i = 0; i < k; i++) {
        if (i % 2 === 0) buyer(++n);
        await h!.tick();
        h!.clock.advance(HOUR);
      }
    };
    await hours(8);
    // Connected, deployed and pulsing: nothing reached the network, nothing was checked, no source listens.
    expect(w.writes).toEqual([]);
    expect(probes).toEqual([]);
    expect(await h.su(`select count(*)::int n from ov.sources where account_id is not null`)).toEqual([{ n: 0 }]);
    expect(await h.su(`select count(*)::int n from ov.decision_items`)).toEqual([{ n: 0 }]);

    // An operator grants both accounts on the dashboard. The checks run at the next pulse, not hours later.
    const operator = await person("operator");
    await write.grantAccount(h.t.db, operator, { accountId: "x-legiit", operations: ["x.search.recent", "x.users.posts", "x.mentions.read", "x.posts.create", "x.posts.reply"] }, h.clock.now());
    await write.grantAccount(h.t.db, operator, { accountId: "mail-legiit", operations: ["gmail.messages.send", "gmail.inbox.read"] }, h.clock.now());
    await h.tick();
    expect(probes.map((p) => p.op).sort()).toEqual(["gmail.inbox.read", "gmail.messages.send", "x.mentions.read", "x.posts.create", "x.posts.reply", "x.search.recent", "x.users.posts"]);
    expect(w.writes).toEqual([]); // the checks are read-only
    const caps = Object.fromEntries((await h.su(`select operation, status, fix from ov.capability_status where account_id in ('x-legiit', 'mail-legiit')`)).map((r) => [r.operation, r]));
    expect(caps["x.posts.create"].status).toBe("implemented_unverified");
    expect(caps["gmail.inbox.read"].status).toBe("implemented_unverified");
    expect(caps["gmail.messages.send"]).toMatchObject({ status: "needs_connection", fix: failing.get("gmail.messages.send") });
    h.clock.advance(HOUR);
    await hours(36);
    // Eligible original work went out by itself, each post once, with no decision asked of anyone.
    const posts = w.writes.filter((x) => x.op === "x.posts.create");
    expect(posts.length).toBeGreaterThan(0);
    expect(new Set(posts.map((p) => p.key)).size).toBe(posts.length);
    expect(await h.su(`select count(*)::int n from ov.decision_items`)).toEqual([{ n: 0 }]);
    expect(await h.su(`select count(*)::int n from ov.actions where account_id = 'x-legiit' and kind = 'original' and state in ('verified', 'measured')`)).not.toEqual([{ n: 0 }]);
    // The operation that failed its check stayed out of use, with its fix; nothing was sent through it.
    expect(w.writes.filter((x) => x.op === "gmail.messages.send")).toEqual([]);
    expect((await h.su(`select status from ov.capability_status where operation = 'gmail.messages.send' and account_id = 'mail-legiit'`))[0].status).toBe("needs_connection");

    // A reply asking for an item waits for review A, once; original work keeps going.
    w.xInbound.push({ externalId: "m1", observedAt: h.clock.now().toISOString(), url: "https://simx/p/m1", text: "Great thread. Could you send the article on vetting SEO freelancers?", kind: "reply", author: "@agencyowner", meta: { threadId: "t-1", from: "@agencyowner" } });
    const before = posts.length;
    await hours(24);
    expect(await h.su(`select state from ov.actions where account_id = 'x-legiit' and kind in ('reply', 'requested_item')`)).toEqual([{ state: "pending_review" }]);
    expect(w.writes.filter((x) => x.op === "x.posts.reply")).toEqual([]);
    expect(await h.su(`select count(*)::int n from ov.decision_items where state = 'waiting'`)).toEqual([{ n: 1 }]);
    expect(w.writes.filter((x) => x.op === "x.posts.create").length).toBeGreaterThan(before);
  }, 600_000);

  it("the monitor recovers a stopped pulse once per late window; a failing recovery route means one incident and one alert; a pause raises nothing", async () => {
    const s = await setup();
    expect((await s.run()).ok).toBe(true);
    const recoveryToken = (await vaultValue(s.db, "overvoid_recovery_token"))!;
    const late = Number((await s.db.q(`select value from ov.operating_choices where key = 'monitor.pulse_late_after_seconds' and superseded_at is null`))[0].value);
    const incidentAfter = Number((await s.db.q(`select value from ov.operating_choices where key = 'monitor.incident_after_seconds' and superseded_at is null`))[0].value);
    const timer = 60; // monitor.timer_cron "* * * * *"
    const routeCalls: number[] = [];
    let routeUp = false;
    s.host.override.set("/api/recover", async (req, env) => {
      routeCalls.push(clock.now().getTime());
      return routeUp ? routes["POST /api/recover"](req, env) : new Response("internal error", { status: 500 });
    });
    // One run of the database timer: the monitor check, then the dispatcher, which posts each open recovery request to
    // the recovery route with the vault's token and marks it handled when posted (migration 0016's dispatch).
    const timerRun = async () => {
      const c = await s.db.su.connect();
      try {
        await c.query("begin");
        await c.query("set local role ov_monitor");
        await c.query(`select ov.monitor_check($1)`, [clock.now()]);
        await c.query("commit");
      } finally {
        c.release();
      }
      const open = await s.db.q(`select id from ov.recovery_requests where handled_at is null order by id`);
      for (const r of open) {
        await s.db.q(`update ov.recovery_requests set handled_at = $2 where id = $1`, [r.id, clock.now()]);
        await s.host.fetch(`${APP}/api/recover`, { method: "POST", headers: { authorization: `Bearer ${recoveryToken}`, "content-type": "application/json" }, body: JSON.stringify({ request: r.id }) });
      }
    };
    // The host scheduler stops calling the pulse. The timer keeps running for three incident thresholds.
    const stopAt = clock.now().getTime();
    for (let t = 0; t < incidentAfter * 3; t += timer) {
      clock.advance(timer);
      await timerRun();
    }
    // Recovery was asked for at most once per late window, and the failing route was called that often, no more.
    const requests = await s.db.q(`select requested_at from ov.recovery_requests order by requested_at`);
    expect(requests.length).toBeGreaterThan(0);
    const gaps = requests.slice(1).map((r, i) => (new Date(r.requested_at).getTime() - new Date(requests[i]!.requested_at).getTime()) / 1000);
    expect(gaps.every((g) => g >= late)).toBe(true);
    expect(routeCalls).toHaveLength(requests.length);
    expect((new Date(requests[0]!.requested_at).getTime() - stopAt) / 1000).toBeGreaterThan(late);
    // One incident, however many timer runs saw it, and one alert to the destination Chris chose.
    const incidents = await s.db.q(`select id, repeats, closed_at from ov.incidents where kind = 'pulse_missing'`);
    expect(incidents).toHaveLength(1);
    expect(incidents[0].closed_at).toBeNull();
    expect(await s.db.q(`select destination, payload->>'kind' kind from ov.alert_outbox where incident_id = $1`, [incidents[0].id])).toEqual([{ destination: "owner", kind: "pulse_missing" }]);

    // The recovery route works again: the next recovery runs the pulse's claim logic, and the incident closes.
    routeUp = true;
    for (let t = 0; t < late * 2; t += timer) {
      clock.advance(timer);
      await timerRun();
    }
    expect((await s.db.q(`select closed_at from ov.incidents where kind = 'pulse_missing'`))[0].closed_at).not.toBeNull();
    expect(await s.db.q(`select count(*)::int n from ov.alert_outbox`)).toEqual([{ n: 1 }]);

    // A deliberate pause: the pulse stays away and nothing is asked for or alerted.
    await s.db.q(`insert into ov.pause_controls (scope_kind, scope_id, paused) values ('org', 'org', true) on conflict (scope_kind, scope_id) do update set paused = true`);
    const asked = (await s.db.q(`select count(*)::int n from ov.recovery_requests`))[0].n;
    for (let t = 0; t < incidentAfter * 2; t += timer) {
      clock.advance(timer);
      await timerRun();
    }
    expect((await s.db.q(`select count(*)::int n from ov.recovery_requests`))[0].n).toBe(asked);
    expect(await s.db.q(`select count(*)::int n from ov.incidents where closed_at is null`)).toEqual([{ n: 0 }]);
  }, 180_000);

  it("with the database unreachable the pulse answers 503 and raises one direct alert, however often it is called", async () => {
    const s = await setup();
    expect((await s.run()).ok).toBe(true);
    const cron = s.host.env.CRON_SECRET!;
    // The live deployment's database stops answering (a connection that is refused).
    const live = s.host.deployments.at(-1)!;
    live.env = { ...live.env, OV_DATABASE_URL: "postgres://postgres@127.0.0.1:1/unreachable", OV_PROJECT_REF: `${s.db.name}-unreachable` };
    const pulse = () => s.host.fetch(`${APP}/api/tick`, { headers: { authorization: `Bearer ${cron}` } });
    const answers = [];
    for (let i = 0; i < 3; i++) {
      const r = await pulse();
      answers.push([r.status, (await r.json()).reason]);
      clock.advance(60);
    }
    expect(answers).toEqual([[503, "database_unreachable"], [503, "database_unreachable"], [503, "database_unreachable"]]);
    expect(durable.runs.filter((r) => r.token === "ov-alert:database_unreachable")).toHaveLength(1);
    // A caller without the token learns nothing and raises nothing.
    expect((await s.host.fetch(`${APP}/api/tick`)).status).toBe(401);
    expect(durable.runs.filter((r) => r.token?.startsWith("ov-alert:"))).toHaveLength(1);
  }, 60_000);
});

/** A person invited with one role, and their signed-in dashboard session. */
async function person(role: "operator" | "instruction_editor"): Promise<WebSession> {
  const email = `${role}@example.test`;
  const id = (await h!.su(`insert into ov.users (email, display_name, is_owner) values ($1, $2, false) on conflict (email) do update set display_name = excluded.display_name returning id`, [email, role]))[0].id;
  await h!.su(`insert into ov.user_roles (user_id, role) values ($1, $2) on conflict do nothing`, [id, role]);
  return (await resolveSession(h!.t.db, { authUserId: role, email, aal: "aal1" }))!;
}
