/**
 * The deploy command through the Supabase Management API (D-052), against a stand-in for the API that answers as the
 * production project was observed to on 2026-12-22: each request is one transaction (a request whose last statement
 * fails leaves nothing), a request of several statements answers with the last one's rows, a single statement may
 * carry bind parameters, timestamps come back in Postgres's text form, and more than 120 requests a minute are throttled. The app's routes run as the host runs them, connected as the least-privilege login role the
 * command provisions (here through the local database in place of the project's pooler).
 * - A fresh installation is installed, deployed and proven exactly as with a direct connection: the same migrations,
 *   installed records and stages; the app runs as ov_runtime, which can log in and switch into the runtime roles but
 *   holds no right of its own; its password is in the vault and the host's sensitive settings, never in SQL text.
 * - A second run changes nothing and deploys nothing.
 * - A request that reaches another database after the preflight is refused before it writes anything.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { deploy, RUNTIME_ROLE, type DeployInput } from "../../src/deploy/deploy";
import { SupabaseSql } from "../../src/deploy/management-sql";
import type { AuthorizedTarget, DeployReport } from "../../src/deploy/types";
import { DB_ROLES } from "../../src/db/pool";
import { MIGRATIONS_DIR } from "../../src/db/migrate";
import { systemClock } from "../../src/core/types";
import { FakeClock } from "../support/harness";
import { emptyDb, hostDouble, installStorageDouble, installVaultDouble, withProcessEnv, type EmptyDb, type HostDouble } from "../support/commissioning";
import { GET as pulseRoute } from "../../src/app/api/tick/route";
import { POST as recoverRoute } from "../../src/app/api/recover/route";

vi.mock("workflow/api", async (importOriginal) => ({ ...(await importOriginal<object>()), start: async () => ({ runId: "run-ledger" }) }));

const clock = new FakeClock(Date.now());
const realNow = systemClock.now;
beforeAll(() => {
  systemClock.now = () => clock.now();
});
afterAll(() => {
  systemClock.now = realNow;
});
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).toReversed()) await f().catch(() => undefined);
});

const APP = "https://overvoid.example.test";
const REF = "testprojectref";
const TOKEN = "management-test-token";
const POOLER = { host: "aws-0-test-1.pooler.supabase.com", port: 6543, database: "postgres" };
const RATES = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../../config/cost-rates.json"), "utf8")) as unknown;
const project = { id: "prj_prod1", name: "legiit-overvoid", accountId: "team_overvoid", domains: ["overvoid.example.test"] };
const target = (databaseRef: string): AuthorizedTarget => ({ env: "staging", host: "vercel", project: { id: project.id, name: project.name, accountId: project.accountId }, plan: "pro", databaseRef, appUrl: APP, domains: project.domains });

interface Api {
  fetch: typeof fetch;
  requests: Array<{ query: string; parameters?: unknown[] }>;
  /** Where requests go; switched to show the guard. */
  db: EmptyDb;
}

/** The Management API's database query endpoint over a local database, with the semantics observed in production. */
function managementApi(db: EmptyDb, ref: string): Api {
  const api: Api = {
    db,
    requests: [],
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const u = new URL(req.url);
      if (req.method !== "POST" || u.pathname !== `/v1/projects/${ref}/database/query`) return Response.json({ message: "not found" }, { status: 404 });
      if (req.headers.get("authorization") !== `Bearer ${TOKEN}`) return Response.json({ message: "Unauthorized" }, { status: 401 });
      const body = (await req.json()) as { query: string; parameters?: unknown[] };
      api.requests.push(body);
      // Timestamps answer in Postgres's text form, as the API does ("2026-12-22 09:18:40.137+00"), not as Dates.
      const c = new pg.Client({ connectionString: api.db.url, types: { getTypeParser: ((oid: number, format?: "text" | "binary") => (oid === 1184 || oid === 1114 ? (v: string) => v : pg.types.getTypeParser(oid, format))) as typeof pg.types.getTypeParser } });
      await c.connect();
      try {
        // Without parameters node-postgres uses the simple query protocol: several statements, one implicit transaction.
        const r = body.parameters?.length ? await c.query(body.query, body.parameters) : await c.query(body.query);
        const last = Array.isArray(r) ? r.at(-1) : r;
        return Response.json(last?.rows ?? []);
      } catch (e) {
        return Response.json({ message: `Failed to run sql query: ERROR: ${(e as Error).message}` }, { status: 400 });
      } finally {
        await c.end();
      }
    }) as typeof fetch,
  };
  return api;
}

/** The app, as the host runs it: connected as the login role the command provisioned (the pooler stands for local). */
function routesFor(db: EmptyDb) {
  const local = (env: Record<string, string>) => {
    const given = new URL(env.OV_DATABASE_URL!);
    const u = new URL(db.url);
    u.username = decodeURIComponent(given.username).split(".")[0]!;
    u.password = given.password;
    return { ...env, OV_DATABASE_URL: u.toString() };
  };
  return {
    "GET /api/tick": (req: Request, env: Record<string, string>) => withProcessEnv(local(env), () => pulseRoute(req)),
    "POST /api/recover": (req: Request, env: Record<string, string>) => withProcessEnv(local(env), () => recoverRoute(req)),
  };
}

interface Setup {
  db: EmptyDb;
  api: Api;
  host: HostDouble;
  logs: string[];
  run(o?: Partial<DeployInput>): Promise<DeployReport>;
}

/** `ref`: the app keeps its connection per project, so tests that both run the pulse use different ones. */
async function setup(ref = REF): Promise<Setup> {
  const db = await emptyDb();
  cleanup.push(() => db.drop());
  await installVaultDouble(db);
  const api = managementApi(db, ref);
  const host = hostDouble({ project, appUrl: APP, routes: routesFor(db) });
  const logs: string[] = [];
  return {
    db, api, host, logs,
    run: (x = {}) =>
      deploy(
        {
          env: "staging", authorized: target(ref), runtimeEnv: { OV_DB_POOL_MAX: "2" },
          management: { ref, open: () => new SupabaseSql({ ref, token: TOKEN, fetch: api.fetch, api: "https://api.supabase.test" }), pooler: async () => POOLER },
          cronSecret: null, recoveryToken: null, alertUrl: null, ownerEmail: "owner@example.test", modelCandidates: null, costRates: RATES, revision: "rev-1", ...x,
        },
        { host, now: () => clock.now(), fetch: host.fetch, log: (l) => logs.push(l) },
      ),
  };
}

const outcomes = (r: DeployReport) => Object.fromEntries(r.steps.map((s) => [s.step, s.outcome]));
const vaultValue = async (db: EmptyDb, name: string) => (await db.q(`select decrypted_secret from vault.decrypted_secrets where name = $1`, [name]))[0]?.decrypted_secret as string | undefined;
const COUNTED = ["ov.operating_choices", "ov.schedules", "ov.products", "ov.roles", "ov.role_versions", "ov.destinations", "ov.metric_definitions", "ov.priorities", "ov.scoring_models", "ov.users", "ov.user_roles", "ov.settings"];
const counts = async (db: EmptyDb) => Object.fromEntries(await Promise.all(COUNTED.map(async (t) => [t, Number((await db.q(`select count(*)::int n from ${t}`))[0].n)])));

describe("deploy through the Supabase Management API (D-052)", () => {
  it("installs, deploys and proves a fresh installation with the app on its own least-privilege role", async () => {
    const s = await setup();
    const r = await s.run();
    expect(r.ok, s.logs.join("\n")).toBe(true);
    expect(outcomes(r)).toMatchObject({ preflight: "done", migrations: "done", install: "done", runtime: "done", secrets: "done", app: "done", proof: "done" });

    // This database has no file storage: only media waits, and the app is not told of a bucket.
    expect(outcomes(r).storage).toBe("pending");
    expect(s.host.env.OV_MEDIA_BUCKET).toBeUndefined();

    // Every migration, each recorded with its file.
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
    expect((await s.db.q(`select name from public.overvoid_migrations order by name`)).map((x) => x.name)).toEqual(files);

    // The app's connection: the login role through the project's pooler, named for the authorized project.
    const url = new URL(s.host.env.OV_DATABASE_URL!);
    expect([decodeURIComponent(url.username), url.hostname, url.port, url.searchParams.get("sslmode")]).toEqual([`${RUNTIME_ROLE}.${REF}`, POOLER.host, "6543", "require"]);
    expect(url.password).toBe(await vaultValue(s.db, "overvoid_runtime_db_password"));
    const role = (await s.db.q(`select rolcanlogin, rolinherit, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls from pg_roles where rolname = $1`, [RUNTIME_ROLE]))[0];
    expect(role).toEqual({ rolcanlogin: true, rolinherit: false, rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolbypassrls: false });
    for (const x of DB_ROLES) {
      const p = (await s.db.q(`select pg_has_role($1, $2, 'SET') s, pg_has_role($1, $2, 'USAGE') u`, [RUNTIME_ROLE, x]))[0];
      expect([x, p.s, p.u]).toEqual([x, true, false]);
    }
    // No table is readable by the role itself: only through a runtime role it switches into.
    expect(Number((await s.db.q(`select count(*)::int n from information_schema.role_table_grants where grantee = $1`, [RUNTIME_ROLE]))[0].n)).toBe(0);

    // The proof ran on the app's own connection: the pulse's heartbeat is in this database.
    expect((await s.db.q(`select count(*)::int n from ov.heartbeats where name = 'tick'`))[0].n).toBe(1);

    // Credentials are stored write-only on the host, and never travel in SQL text.
    const setEnv = s.host.calls.find((c) => c.call === "setEnv")!;
    expect(setEnv.sensitive).toEqual(expect.arrayContaining(["OV_DATABASE_URL", "CRON_SECRET", "OV_RECOVERY_TOKEN"]));
    const secrets = [url.password, s.host.env.CRON_SECRET!, s.host.env.OV_RECOVERY_TOKEN!];
    for (const req of s.api.requests) for (const secret of secrets) expect(req.query.includes(secret)).toBe(false);
    for (const line of s.logs) for (const secret of secrets) expect(line.includes(secret)).toBe(false);
    // Every request after the preflight is guarded to the verified database.
    const firstGuarded = s.api.requests.findIndex((q) => q.query.includes("ov_guard"));
    expect(firstGuarded).toBeGreaterThan(0);
    for (const req of s.api.requests.slice(firstGuarded)) if (!req.parameters?.length) expect(req.query.startsWith("do $ov_guard$")).toBe(true);

    // The same installation a direct connection gives (scenario 8's path).
    const direct = await emptyDb();
    cleanup.push(() => direct.drop());
    await installVaultDouble(direct);
    const dhost = hostDouble({ project, appUrl: APP, routes: { "GET /api/tick": (req: Request, env: Record<string, string>) => withProcessEnv(env, () => pulseRoute(req)) } });
    const d = await deploy(
      {
        env: "staging", authorized: target(direct.name), adminDatabaseUrl: direct.url, runtimeDatabaseUrl: direct.url, runtimeEnv: { OV_DB_POOL_MAX: "2" },
        cronSecret: null, recoveryToken: null, alertUrl: null, ownerEmail: "owner@example.test", modelCandidates: null, costRates: RATES, revision: "rev-1",
      },
      { host: dhost, now: () => clock.now(), fetch: dhost.fetch, log: () => undefined },
    );
    expect(d.ok).toBe(true);
    const viaApi = await counts(s.db);
    const viaDirect = await counts(direct);
    // The deploy's own records differ only by the runtime role's vault entry (not a setting) and nothing else.
    expect(viaApi).toEqual(viaDirect);
    expect(r.stages.map((x) => [x.key, x.state])).toEqual(d.stages.map((x) => [x.key, x.state]));
  });

  it("changes nothing on a second run", async () => {
    const s = await setup();
    expect((await s.run()).ok).toBe(true);
    const deployments = s.host.deployments.length;
    const before = await counts(s.db);
    const again = await s.run();
    expect(again.ok, s.logs.join("\n")).toBe(true);
    expect(outcomes(again)).toMatchObject({ migrations: "unchanged", install: "unchanged", runtime: "unchanged", pulse: "unchanged", secrets: "unchanged", app: "unchanged" });
    expect(s.host.deployments.length).toBe(deployments);
    const after = await counts(s.db);
    expect({ ...after, "ov.settings": before["ov.settings"] }).toEqual(before);
  });

  it("makes the media storage once, drafts private, and refuses to use an exposed one (D-063)", async () => {
    const s = await setup("testprojectmedia");
    await installStorageDouble(s.db);
    const r = await s.run();
    expect(r.ok, s.logs.join("\n")).toBe(true);
    expect(outcomes(r).storage).toBe("done");
    expect(await s.db.q(`select id, public from storage.buckets order by id`)).toEqual([{ id: "overvoid-media", public: true }, { id: "overvoid-media-drafts", public: false }]);
    expect(s.host.env.OV_MEDIA_BUCKET).toBe("overvoid-media");
    const again = await s.run();
    expect(outcomes(again)).toMatchObject({ storage: "unchanged", app: "unchanged" });

    await s.db.su.query(`update storage.buckets set public = true where id = 'overvoid-media-drafts'`);
    const exposed = await s.run({ revision: "rev-2" });
    expect(exposed.ok).toBe(false);
    expect(exposed.steps.at(-1)).toMatchObject({ outcome: "refused" });
    expect(exposed.steps.at(-1)!.detail).toMatch(/must be private/);
    expect(s.host.deployments).toHaveLength(1);
    expect((await s.db.q(`select public from storage.buckets where id = 'overvoid-media-drafts'`))[0].public).toBe(true); // reported, not changed
  });

  it("refuses a request that reaches another database after the preflight, before it writes anything", async () => {
    const s = await setup();
    const other = await emptyDb();
    cleanup.push(() => other.drop());
    // After the preflight's reads, every request goes to another database.
    const inner = s.api.fetch;
    let n = 0;
    s.api.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      n++;
      if (n === 6) s.api.db = other;
      return inner(input, init);
    }) as typeof fetch;
    const r = await s.run({ management: { ref: REF, open: () => new SupabaseSql({ ref: REF, token: TOKEN, fetch: s.api.fetch, api: "https://api.supabase.test" }), pooler: async () => POOLER } });
    expect(r.ok).toBe(false);
    expect(s.logs.join("\n")).toMatch(/another database than the one the deploy verified|another database/);
    expect((await other.q(`select count(*)::int n from pg_namespace where nspname in ('ov', 'ov_contacts')`))[0].n).toBe(0);
    expect((await other.q(`select to_regclass('public.overvoid_migrations') is null as none`))[0].none).toBe(true);
    expect(s.host.deployments.length).toBe(0);
  });
});
