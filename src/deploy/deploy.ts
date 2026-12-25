/**
 * `pnpm overvoid:deploy --env staging|production` (plan section 14): preflight against the authorized target → migrations
 * → installation → the pulse interval and its registration → secrets into the database vault and the host's settings →
 * the app deployed with its pulse → the database monitor's timer → installation proof → the operating stages → report.
 *
 * Every step is idempotent, so an interrupted run is finished by running the command again, and a second run over a
 * finished one changes nothing. Preflight refuses, before any change, a host project or database that is not the one
 * Chris authorized for the environment (the migration connection and the app's runtime connection must both reach that
 * one database, checked from what each server reports, even when it is empty), a database that holds another product's
 * tables or functions, and a project that carries a domain outside the record. Deployment starts no marketing: no grant
 * is recorded here, so a successful installation reports activation as pending until a person grants an account, its
 * operation passes its check and the models the work needs are certified (plan section 19). The command's own pulse is
 * a manual call: it proves the route answers, never a scheduled cycle.
 *
 * Database access (D-052). With a direct connection (OV_DEPLOY_DATABASE_URL) the command works as above. Without one, it
 * uses the Supabase Management API of the authorized project (management-sql.ts): each transaction is one atomic
 * request, every request after the preflight is refused unless it reaches the verified database, and secrets travel
 * only as bind parameters. The app's own connection is then a least-privilege login role the command provisions
 * (RUNTIME_ROLE, password in the database vault and in the host's sensitive settings, never printed), through the
 * project's transaction pooler; since that connection cannot be opened from where the command runs, it is proven after
 * deployment instead: the app's authorized pulse must record a fresh heartbeat in the verified database.
 */
import { createHash, randomBytes } from "node:crypto";
import pg from "pg";
import { bootstrap, databaseFingerprint, resyncAfterRelease, sameDatabase, type DatabaseFingerprint } from "../db/bootstrap";
import { migrate } from "../db/migrate";
import { DB_ROLES } from "../db/pool";
import { loadChoices, writeChoiceVersion } from "../engine/choices";
import { evidenceClassOfEnv } from "../core/types";
import { parseCandidates } from "../gate/candidates";
import { parseAliases } from "../roles/identity";
import { redact } from "../core/redact";
import { canonicalJson } from "../core/canonical";
import { hostIssues } from "../providers/registry";
import type { OperatingChoice } from "../core/operating-choices";
import { parseCostRates, type CostRates } from "../core/cost-rates";
import { MANUAL_PULSE_HEADER } from "../engine/operating-proof";
import { stages as readStages } from "../web/dashboard/read";
import { DeployRefused, type AuthorizedTarget, type DeployEnv, type DeployReport, type HostPort, type StepResult } from "./types";
import type { SupabaseSql } from "./management-sql";
import { SENSITIVE_RUNTIME } from "./runtime-env";
import { scramVerifier } from "./scram";
import { draftBucketOf } from "../media/store";

/** Schemas that belong to Postgres or the database platform (Supabase's managed schemas) or to Overvoid itself. */
const PLATFORM_SCHEMAS = new Set(["information_schema", "auth", "storage", "realtime", "_realtime", "_analytics", "extensions", "graphql", "graphql_public", "vault", "pgbouncer", "pgsodium", "pgsodium_masks", "supabase_functions", "supabase_migrations", "net", "cron"]);
const OURS = new Set(["ov", "ov_contacts"]);
export const PULSE_PATH = "/api/tick";
const VAULT = { recovery: "overvoid_recovery_token", cron: "overvoid_cron_secret", alert: "overvoid_alert_url", runtime: "overvoid_runtime_db_password" } as const;
/**
 * The app's login role on a database the command reaches through the Management API: it can log in and switch into the
 * runtime roles (SET without INHERIT), and holds no right of its own, so every transaction runs as the role it names.
 */
export const RUNTIME_ROLE = "ov_runtime";
/** Settings the deploy sets on the host itself; a value for one of these in the forwarded settings is refused. */
const OWN_KEYS = new Set(["OV_DATABASE_URL", "OV_ENV", "OV_PROJECT_REF", "CRON_SECRET", "OV_RECOVERY_TOKEN", "OV_PULSE_SECONDS", "OV_ALERT_URL"]);
const SENSITIVE = new Set(["OV_DATABASE_URL", "CRON_SECRET", "OV_RECOVERY_TOKEN", "OV_ALERT_URL"]);

/** The Supabase Management API of the authorized project, in place of a direct connection (D-052). */
export interface ManagementAccess {
  /** The project the API addresses; must be the authorized database. */
  ref: string;
  /** A new client for the project's database (one per step, like a connection). */
  open(): SupabaseSql;
  /** The project's transaction pooler, as the API reports it, for the app's connection. */
  pooler(): Promise<{ host: string; port: number; database: string }>;
}

export interface DeployInput {
  env: DeployEnv;
  authorized: AuthorizedTarget | null;
  /** Direct database connection for migrations and installation (Supabase recommends it for migrations). */
  adminDatabaseUrl?: string;
  /** The connection the app uses (for serverless functions, the transaction pooler). Absent with `management`. */
  runtimeDatabaseUrl?: string;
  /** Install through the Supabase Management API; the app then connects as RUNTIME_ROLE (D-052). */
  management?: ManagementAccess;
  /** Other runtime settings forwarded to the host as they are (provider keys, OAuth clients, OV_* options). */
  runtimeEnv: Record<string, string>;
  /** Supplied tokens; when absent they are taken from the database vault, or generated once and kept there. */
  cronSecret: string | null;
  recoveryToken: string | null;
  alertUrl: string | null;
  /** The owner's sign-in address (OV_OWNER_EMAIL). The owner is one person, recorded once and never changed by a deploy. */
  ownerEmail?: string | null;
  modelCandidates: string | null;
  /** OV_MODEL_ALIASES: served model ids the provider documents for a requested id, each with its source (identity.ts). */
  modelAliases?: string | null;
  /** Provider rates as read from their pricing pages, each with its source and date (config/cost-rates.json). The
   *  deploy validates and installs them as the cost.rates setting; without them every cost estimate stays unknown. */
  costRates?: unknown;
  /** The source revision being deployed; part of what makes a second run a no-op. */
  revision: string;
}

export interface DeployDeps {
  host: HostPort;
  now(): Date;
  fetch: typeof fetch;
  log(line: string): void;
}

/**
 * Record the owner once: a person with is_owner and the owner role. An existing owner is kept whatever the setting says
 * (the owner is Chris's alone and changing it is not a deploy's business); the address itself is never logged.
 */
export async function provisionOwner(c: pg.Client, email: string | null): Promise<"added" | "present" | "different" | "missing"> {
  const current = (await c.query(`select email from ov.users where is_owner`)).rows[0]?.email as string | undefined;
  if (current) return email && current.toLowerCase() !== email.trim().toLowerCase() ? "different" : "present";
  if (!email?.trim()) return "missing";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) throw new DeployRefused("OV_OWNER_EMAIL is not an email address");
  // One statement, so the person and the owner role are recorded together on any client (D-052).
  await c.query(
    `with u as (insert into ov.users (email, display_name, is_owner) values ($1, 'Owner', true) on conflict (email) do update set is_owner = true, active = true returning id)
     insert into ov.user_roles (user_id, role) select id, 'owner' from u on conflict do nothing`,
    [email.trim()],
  );
  return "added";
}

/** A cron expression for a registered period, exactly (Vercel accepts five-field expressions in UTC, no seconds). */
export function cronFor(seconds: number): string {
  if (seconds === 60) return "* * * * *";
  if (seconds % 60 === 0 && seconds < 3600 && 3600 % seconds === 0) return `*/${seconds / 60} * * * *`;
  if (seconds === 3600) return "0 * * * *";
  if (seconds % 3600 === 0 && seconds < 86_400 && 86_400 % seconds === 0) return `0 */${seconds / 3600} * * *`;
  if (seconds === 86_400) return "0 0 * * *";
  throw new DeployRefused(`a pulse period of ${seconds} s has no exact cron expression`);
}

export function parseAuthorizedTarget(raw: string | undefined | null): AuthorizedTarget | null {
  if (!raw?.trim()) return null;
  const v = JSON.parse(raw);
  const str = (x: unknown, name: string) => {
    if (typeof x !== "string" || !x.trim()) throw new DeployRefused(`OV_AUTHORIZED_TARGET: ${name} is missing`);
    return x.trim();
  };
  if (v.env !== "staging" && v.env !== "production") throw new DeployRefused("OV_AUTHORIZED_TARGET: env must be staging or production");
  if (v.host !== "vercel") throw new DeployRefused("OV_AUTHORIZED_TARGET: host must be vercel (the only host adapter so far)");
  const appUrl = new URL(str(v.appUrl, "appUrl"));
  if (appUrl.protocol !== "https:") throw new DeployRefused("OV_AUTHORIZED_TARGET: appUrl must be https");
  return {
    env: v.env, host: v.host, plan: str(v.plan, "plan"), databaseRef: str(v.databaseRef, "databaseRef"), appUrl: appUrl.origin,
    project: { id: str(v.project?.id, "project.id"), name: str(v.project?.name, "project.name"), accountId: str(v.project?.accountId, "project.accountId") },
    domains: Array.isArray(v.domains) ? v.domains.map((d: unknown) => str(d, "domains[]").toLowerCase()) : [],
  };
}

/**
 * The database a connection reaches, named as the authorized record names it. Supabase's documented connection strings
 * carry the project reference in the host (direct, db.<ref>.supabase.co, and the dedicated pooler on the same host) or
 * in the user (the shared pooler, <role>.<ref> on *.pooler.supabase.com), while the database itself is always called
 * postgres there. Elsewhere it is the name the server reports for the database, never what the URL says.
 */
export function databaseRefOf(url: string, currentDatabase: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return currentDatabase;
  }
  const host = u.hostname.toLowerCase();
  const direct = /^db\.([a-z0-9]+)\.supabase\.co$/.exec(host);
  if (direct) return direct[1]!;
  const pooled = /^[a-z_][a-z0-9_]*\.([a-z0-9]+)$/.exec(decodeURIComponent(u.username).toLowerCase());
  if (pooled && host.endsWith(".pooler.supabase.com")) return pooled[1]!;
  return currentDatabase;
}

/** What one connection reaches: the authorized record's name for it and the server's own fingerprint. */
async function reachedDatabase(url: string, which: string): Promise<{ ref: string; fingerprint: DatabaseFingerprint }> {
  return reachedThrough(() => withClient(url, databaseFingerprint), which, (name) => databaseRefOf(url, name));
}

async function reachedThrough(read: () => Promise<DatabaseFingerprint>, which: string, refOf: (name: string) => string): Promise<{ ref: string; fingerprint: DatabaseFingerprint }> {
  let fingerprint: DatabaseFingerprint;
  try {
    fingerprint = await read();
  } catch (e) {
    throw new DeployRefused(`the ${which} cannot be checked against the authorized database (${e instanceof Error ? e.message : String(e)}); nothing was changed`);
  }
  return { ref: refOf(fingerprint.name), fingerprint };
}

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

async function tx<T>(c: pg.Client, fn: () => Promise<T>): Promise<T> {
  await c.query("begin");
  try {
    const r = await fn();
    await c.query("commit");
    return r;
  } catch (e) {
    await c.query("rollback").catch(() => undefined);
    throw e;
  }
}

/** Tables, views and functions outside Postgres, the platform and Overvoid (extension members excluded). */
export async function foreignObjects(c: pg.Client): Promise<string[]> {
  const rels = await c.query(
    `select n.nspname || '.' || r.relname as name from pg_class r join pg_namespace n on n.oid = r.relnamespace
      where r.relkind in ('r', 'p', 'v', 'm', 'f') and n.nspname not like 'pg\\_%'
        and not exists (select 1 from pg_depend d where d.objid = r.oid and d.deptype = 'e')
      order by 1`,
  );
  const fns = await c.query(
    `select n.nspname || '.' || p.proname || '()' as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname not like 'pg\\_%' and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
      order by 1`,
  );
  return [...rels.rows, ...fns.rows]
    .map((r) => r.name as string)
    .filter((n) => {
      const schema = n.split(".")[0]!;
      return !PLATFORM_SCHEMAS.has(schema) && !OURS.has(schema) && n !== "public.overvoid_migrations";
    });
}

/** The public bucket's name; the private one beside it follows from it. */
const MEDIA_BUCKET = "overvoid-media";

/**
 * Make the two storage buckets once (https://supabase.com/docs/guides/storage/buckets/creating-buckets shows the same
 * insert). A bucket of that name with the other visibility is never changed: drafts in a public one would be exposed.
 */
async function ensureMediaStorage(c: pg.Client, bucket: string): Promise<"absent" | "done" | "unchanged"> {
  if (!(await c.query(`select to_regclass('storage.buckets') is not null as ok`)).rows[0].ok) return "absent";
  let made = 0;
  for (const [name, open] of [[draftBucketOf(bucket), false], [bucket, true]] as const) {
    made += (await c.query(`insert into storage.buckets (id, name, public, allowed_mime_types) values ($1, $1, $2, array['image/png', 'image/jpeg', 'video/mp4', 'audio/mpeg', 'audio/mp4']) on conflict (id) do nothing returning id`, [name, open])).rows.length;
    const now = (await c.query(`select public from storage.buckets where id = $1`, [name])).rows[0];
    if (now?.public !== open) throw new DeployRefused(`the storage bucket ${name} is ${now?.public ? "public" : "private"} and must be ${open ? "public" : "private"}; nothing more was changed`);
  }
  return made ? "done" : "unchanged";
}

async function hasVault(c: pg.Client): Promise<boolean> {
  return !!(await c.query(`select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'vault' and p.proname = 'create_secret'`)).rowCount;
}

async function vaultGet(c: pg.Client, name: string): Promise<{ id: string; value: string } | null> {
  const r = (await c.query(`select id, decrypted_secret from vault.decrypted_secrets where name = $1`, [name])).rows[0];
  return r ? { id: String(r.id), value: String(r.decrypted_secret) } : null;
}

/** Create or update a named vault secret; returns whether anything changed. */
async function vaultPut(c: pg.Client, name: string, value: string, description: string): Promise<boolean> {
  const cur = await vaultGet(c, name);
  if (cur?.value === value) return false;
  if (cur) await c.query(`select vault.update_secret($1::uuid, $2, $3, $4)`, [cur.id, value, name, description]);
  else await c.query(`select vault.create_secret($1, $2, $3)`, [value, name, description]);
  return true;
}

async function setting(c: pg.Client, key: string): Promise<unknown> {
  return (await c.query(`select value from ov.settings where key = $1`, [key])).rows[0]?.value ?? null;
}

async function putSetting(c: pg.Client, key: string, value: unknown): Promise<boolean> {
  // Compared canonically: jsonb stores object keys in its own order, so a plain string comparison would see a change.
  if (canonicalJson(await setting(c, key)) === canonicalJson(value)) return false;
  await c.query(`insert into ov.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value`, [key, JSON.stringify(value)]);
  return true;
}

const fingerprintOf = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/**
 * The app's login role (Management API installs only): created once with a random password stored in the database
 * vault, so a later run reuses it and changes nothing. The role's password is set from a SCRAM verifier computed here,
 * so the password itself never reaches the database server's statements or logs; the vault receives it as a bind
 * parameter. The role is set before the vault records the password, so a recorded password is always the role's: a run
 * interrupted between the two finds no recorded password and sets a new one. Returns the password and whether it changed.
 */
async function ensureRuntimeRole(c: pg.Client): Promise<{ password: string; changed: boolean }> {
  const exists = !!(await c.query(`select 1 from pg_roles where rolname = $1`, [RUNTIME_ROLE])).rowCount;
  const stored = await vaultGet(c, VAULT.runtime);
  let changed = false;
  let password = stored?.value ?? null;
  if (!exists || !password) {
    password = randomBytes(32).toString("hex");
    const verifier = pg.escapeLiteral(scramVerifier(password));
    await c.query(`do $ov_runtime$ begin
      if exists (select 1 from pg_roles where rolname = '${RUNTIME_ROLE}') then
        alter role ${RUNTIME_ROLE} with login noinherit nocreatedb nocreaterole nobypassrls password ${verifier};
      else
        create role ${RUNTIME_ROLE} with login noinherit nocreatedb nocreaterole nobypassrls password ${verifier};
      end if;
    end $ov_runtime$`);
    await vaultPut(c, VAULT.runtime, password, "Overvoid: the app's database password (login role ov_runtime)");
    changed = true;
  }
  // What the role may do: switch into each runtime role, never hold one's rights implicitly (as grantRuntimeRoles).
  for (const role of DB_ROLES) {
    const ok = (await c.query(`select pg_has_role($1, $2, 'SET') ok`, [RUNTIME_ROLE, role])).rows[0]?.ok;
    if (!ok) {
      await c.query(`grant ${role} to ${RUNTIME_ROLE} with inherit false, set true`);
      changed = true;
    }
  }
  return { password, changed };
}

export async function deploy(input: DeployInput, deps: DeployDeps): Promise<DeployReport> {
  const steps: StepResult[] = [];
  const pending: string[] = [];
  const step = (s: StepResult) => {
    steps.push(s);
    deps.log(`${s.step.padEnd(12)} ${s.outcome}: ${s.detail}`);
  };
  let stages: DeployReport["stages"] = [];
  const report = (ok: boolean, appUrl: string | null): DeployReport => ({ env: input.env, ok, steps, pending, appUrl, stages });
  try {
    // ---- Preflight: nothing changes before every check passes.
    const t = input.authorized;
    if (!t) throw new DeployRefused(`no authorized target for ${input.env}: Chris names the isolated host project and database in OV_AUTHORIZED_TARGET`);
    if (t.env !== input.env) throw new DeployRefused(`the authorized target is for ${t.env}, not ${input.env}`);
    if (t.host !== deps.host.kind) throw new DeployRefused(`the authorized target is on ${t.host}, not ${deps.host.kind}`);
    const proj = await deps.host.project();
    if (proj.id !== t.project.id || proj.name !== t.project.name || proj.accountId !== t.project.accountId) {
      throw new DeployRefused(`the host credentials reach project ${proj.name} (${proj.id}, account ${proj.accountId}), not the authorized ${t.project.name} (${t.project.id}, account ${t.project.accountId})`);
    }
    const allowed = new Set([...t.domains, new URL(t.appUrl).hostname]);
    const strange = proj.domains.map((d) => d.toLowerCase()).filter((d) => !allowed.has(d));
    if (strange.length) throw new DeployRefused(`the host project carries domains outside the authorized record: ${strange.join(", ")}`);
    const facts = deps.host.facts(t.plan);
    const ownKeys = Object.keys(input.runtimeEnv).filter((k) => OWN_KEYS.has(k));
    if (ownKeys.length) throw new DeployRefused(`these settings are set by the deploy itself and may not be forwarded: ${ownKeys.join(", ")}`);
    let rates: CostRates | null = null;
    if (input.costRates != null) {
      try {
        rates = parseCostRates(input.costRates);
      } catch (e) {
        throw new DeployRefused(e instanceof Error ? e.message : String(e));
      }
    }
    // Both connections must reach the authorized database, read from what each server reports (an empty database
    // included): the migrations and installation go through the first, the app runs on the second. Neither is written
    // to unless both pass. Through the Management API the first is the API's own (it addresses the project by its
    // reference); the second is provisioned below and proven by the app's pulse once deployed.
    const mgmt = input.management ?? null;
    if (!mgmt && (!input.adminDatabaseUrl || !input.runtimeDatabaseUrl)) throw new DeployRefused("no database access: give OV_DEPLOY_DATABASE_URL and OV_DATABASE_URL, or install through the Supabase Management API");
    let verified: DatabaseFingerprint | null = null;
    const withAdmin = async <T>(fn: (c: pg.Client) => Promise<T>): Promise<T> => {
      if (!mgmt) return withClient(input.adminDatabaseUrl!, fn);
      const sql = mgmt.open();
      if (verified) sql.verify(verified);
      try {
        return await fn(sql as unknown as pg.Client);
      } finally {
        await sql.end();
      }
    };
    const adminWhich = mgmt ? `Supabase Management API (project ${mgmt.ref})` : "migration connection (OV_DEPLOY_DATABASE_URL)";
    const admin = mgmt
      ? await reachedThrough(() => withAdmin(databaseFingerprint), adminWhich, () => mgmt.ref)
      : await reachedDatabase(input.adminDatabaseUrl!, adminWhich);
    const db = await withAdmin(async (c) => {
      const installed = !!(await c.query(`select 1 from pg_class r join pg_namespace n on n.oid = r.relnamespace where n.nspname = 'ov' and r.relname = 'env_identity'`)).rowCount;
      if (installed) {
        const row = (await c.query(`select name, project_ref from ov.env_identity where id = 1`)).rows[0];
        if (row && (row.name !== input.env || row.project_ref !== t.databaseRef)) throw new DeployRefused(`the database belongs to ${row.name}/${row.project_ref}, not ${input.env}/${t.databaseRef}`);
      }
      if (admin.ref !== t.databaseRef) throw new DeployRefused(`the ${adminWhich} reaches ${admin.ref}, not the authorized database ${t.databaseRef}`);
      return { installed };
    });
    if (!mgmt) {
      const runtimeDb = await reachedDatabase(input.runtimeDatabaseUrl!, "runtime connection (OV_DATABASE_URL)");
      if (runtimeDb.ref !== t.databaseRef) throw new DeployRefused(`the runtime connection (OV_DATABASE_URL) reaches ${runtimeDb.ref}, not the authorized database ${t.databaseRef}`);
      if (!sameDatabase(admin.fingerprint, runtimeDb.fingerprint)) throw new DeployRefused(`the migration connection and the runtime connection (OV_DATABASE_URL) reach different databases, though both are named ${t.databaseRef}: the app would not run on the database the migrations install`);
    }
    verified = admin.fingerprint;
    const vault = await withAdmin(async (c) => {
      // The same connection, checked again: nothing is assumed about what a second connection to one URL reaches.
      if (!sameDatabase(await databaseFingerprint(c), admin.fingerprint)) throw new DeployRefused("the migration connection reached another database on a second connection");
      const foreign = await foreignObjects(c);
      if (foreign.length) throw new DeployRefused(`the database holds objects that are not Overvoid's (${foreign.slice(0, 5).join(", ")}${foreign.length > 5 ? `, and ${foreign.length - 5} more` : ""}): it is not an isolated target`);
      return hasVault(c);
    });
    step({ step: "preflight", outcome: "done", detail: `${t.project.name} (${t.project.id}) on ${t.host} ${t.plan}, database ${t.databaseRef}${db.installed ? " (installed before)" : " (empty)"}; ${mgmt ? "the Management API reaches it; the app's connection is proven by its pulse after deployment" : "the migration and runtime connections both reach it"}` });
    // Provider hosts the app cannot reach yet: only their operations wait (each reports needs_connection with this fix).
    const hosts = hostIssues(input.runtimeEnv, input.env === "production" ? "real" : "emulator");
    if (hosts.length) pending.push(`provider hosts not set for this environment (${hosts.length}): ${hosts.map((h) => h.hostKey).join(", ")}. ${input.env === "production" ? "Each has no documented default; set OV_HOST_<KEY> when its interface exists." : "Outside production every provider host must be an emulator named in OV_HOST_<KEY>; real provider and Legiit hosts are refused."}`);

    // ---- Migrations.
    const sameAsVerified = async (c: pg.Client) => {
      if (!sameDatabase(await databaseFingerprint(c), admin.fingerprint)) throw new DeployRefused("the migration connection reached another database than the one the preflight verified; nothing was migrated");
    };
    const applied = mgmt ? await withAdmin((c) => migrate(c, { before: sameAsVerified })) : await migrate(input.adminDatabaseUrl!, { before: sameAsVerified });
    step({ step: "migrations", outcome: applied.length ? "done" : "unchanged", detail: applied.length ? `applied ${applied.length}: ${applied[0]} … ${applied.at(-1)}` : "nothing to apply" });

    return await withAdmin(async (c) => {
      if (!sameDatabase(await databaseFingerprint(c), admin.fingerprint)) throw new DeployRefused("the migration connection reached another database after the preflight; nothing more was changed");
      const now = deps.now();
      // ---- Installation: environment identity, operating choices with their basis, schedules. Starts no marketing.
      const count = async () => (await c.query(`select (select count(*) from ov.operating_choices) + (select count(*) from ov.schedules) + (select count(*) from ov.products) + (select count(*) from ov.role_versions) as n`)).rows[0].n;
      const before = await count();
      await tx(c, async () => {
        await bootstrap(c, { env: input.env, projectRef: t.databaseRef, host: facts, now, database: admin.fingerprint });
        // A plan or host change moves the host's minimum: recorded as a new version from the host's documentation.
        const reader = await loadChoices(c as unknown as pg.PoolClient);
        const rec = reader.get<number>("scheduler.host_min_interval_seconds", "global");
        if (rec && Number(rec.value) !== facts.minPulseSeconds) {
          const w = await writeChoiceVersion(c as unknown as pg.PoolClient, {
            ...(rec as OperatingChoice), value: facts.minPulseSeconds, basis: { providerRequirements: [facts.source], research: [], firstParty: [] },
            rationale: `Host ${facts.name}: the pulse can never be shorter than this.`, applicability: `host ${facts.name}`, evidenceClass: evidenceClassOfEnv(input.env), createdBy: "deploy", now,
          });
          if (w.errors.length) throw new DeployRefused(`the host minimum could not be recorded: ${w.errors.join("; ")}`);
        }
      });
      const after = await count();
      // ---- The owner: the only person who can sign in before anyone is invited, and the only one who can invite staff,
      // lift or restore reviews A and B, or decide rule C (OD-16, OD-17). Recorded once; a deploy never changes it.
      const owner = await provisionOwner(c, input.ownerEmail ?? null);
      if (owner === "missing") pending.push("no owner (OV_OWNER_EMAIL): nobody can sign in to the dashboard until the owner's address is set and the command is run again");
      if (owner === "different") pending.push("OV_OWNER_EMAIL differs from the owner already recorded; the deploy never changes the owner, so the recorded owner stays");
      // ---- Provider rates, with their sources: the cost report prices usage with them (OD-26). The committed file is the
      // record, so a rate is changed by editing it and running the command again; a rate with no source was refused above.
      const ratesChanged = rates ? await putSetting(c, "cost.rates", rates) : false;
      if (!rates && (await setting(c, "cost.rates")) === null) pending.push("no provider rates (config/cost-rates.json): cost estimates read unknown until rates are recorded with their sources");
      step({ step: "install", outcome: after === before && owner !== "added" && !ratesChanged ? "unchanged" : "done", detail: `${input.env} for database ${t.databaseRef}; ${after - before} records added${owner === "added" ? "; owner recorded" : ""}${ratesChanged ? "; provider rates recorded" : ""}` });

      // ---- Pulse: the interval must have a recorded basis; the host scheduler runs at the host's minimum (D-024).
      const reader = await loadChoices(c as unknown as pg.PoolClient);
      const interval = reader.get<number>("scheduler.pulse_interval_seconds", "global");
      const hostMin = reader.get<number>("scheduler.host_min_interval_seconds", "global");
      if (!interval || !hostMin || !interval.basis || !interval.rationale) throw new DeployRefused("the pulse interval has no operating-choice record with its basis; nothing was registered");
      const registered = Number(hostMin.value);
      if (Number(interval.value) < registered) throw new DeployRefused(`the recorded pulse interval (${interval.value} s) is shorter than the host's minimum (${registered} s)`);
      const pulseCron = cronFor(registered);
      const regChanged = await putSetting(c, "scheduler.registered_pulse_seconds", registered);
      step({ step: "pulse", outcome: regChanged ? "done" : "unchanged", detail: `host scheduler every ${registered} s (${pulseCron}); recorded interval ${interval.value} s (version ${interval.version}, ${interval.status})` });

      // ---- The app's connection. Through the Management API: the least-privilege login role, through the project's
      // transaction pooler (Supabase's shared pooler names the project in the user, <role>.<ref>).
      let runtimeUrl = input.runtimeDatabaseUrl ?? "";
      if (mgmt) {
        if (!vault) throw new DeployRefused("this database has no vault, so the app's database password cannot be kept; nothing more was changed");
        const role = await ensureRuntimeRole(c);
        const pool = await mgmt.pooler();
        const u = new URL("postgresql://placeholder");
        u.hostname = pool.host;
        u.port = String(pool.port);
        u.pathname = `/${pool.database}`;
        u.username = `${RUNTIME_ROLE}.${mgmt.ref}`;
        u.password = role.password;
        u.search = "sslmode=require&uselibpqcompat=true";
        runtimeUrl = u.toString();
        if (databaseRefOf(runtimeUrl, "") !== t.databaseRef) throw new DeployRefused(`the pooler the API names (${pool.host}) does not carry the authorized database ${t.databaseRef}`);
        step({ step: "runtime", outcome: role.changed ? "done" : "unchanged", detail: `the app connects as ${RUNTIME_ROLE} (login, no rights of its own, may switch into ${DB_ROLES.length} runtime roles) through ${pool.host}:${pool.port}; password in the vault and the host's sensitive settings` });
      }

      // ---- File storage for rendered images and videos (src/media/store.ts): drafts are private, a file becomes public
      // when its message is sent. Without storage only the work that needs a rendered file waits.
      const mediaBucket = input.runtimeEnv.OV_MEDIA_BUCKET ?? MEDIA_BUCKET;
      const storage = await ensureMediaStorage(c, mediaBucket);
      if (storage === "absent") pending.push("this database has no file storage: posts that need an image or a video wait, all others run");
      step({ step: "storage", outcome: storage === "absent" ? "pending" : storage, detail: storage === "absent" ? "no file storage on this database" : `${draftBucketOf(mediaBucket)} is private, ${mediaBucket} is public` });

      // ---- Secrets: the database vault keeps what the monitor needs; the host keeps what the app needs.
      let cronSecret = input.cronSecret;
      let recoveryToken = input.recoveryToken;
      let secretsChanged = false;
      if (vault) {
        cronSecret ??= (await vaultGet(c, VAULT.cron))?.value ?? randomBytes(32).toString("hex");
        recoveryToken ??= (await vaultGet(c, VAULT.recovery))?.value ?? randomBytes(32).toString("hex");
        secretsChanged = (await vaultPut(c, VAULT.cron, cronSecret, "Overvoid: the host scheduler's bearer token for the pulse")) || secretsChanged;
        secretsChanged = (await vaultPut(c, VAULT.recovery, recoveryToken, "Overvoid: the database monitor's bearer token for the recovery route")) || secretsChanged;
        // The dashboard's own entry (or its removal) stands: a deploy never writes the host's address over it (D-069).
        if (input.alertUrl && !(await c.query(`select 1 from ov.integration_settings where name = 'OV_ALERT_URL'`)).rowCount) {
          secretsChanged = (await vaultPut(c, VAULT.alert, input.alertUrl, "Overvoid: the alert destination Chris chose")) || secretsChanged;
          const r = await c.query(`insert into ov.alert_destinations (id, kind, secret_ref) values ('owner', 'webhook', $1) on conflict (id) do update set secret_ref = excluded.secret_ref where ov.alert_destinations.secret_ref is distinct from excluded.secret_ref`, [VAULT.alert]);
          secretsChanged = !!r.rowCount || secretsChanged;
        }
      } else {
        if (!cronSecret || !recoveryToken) throw new DeployRefused("this database has no vault: supply CRON_SECRET and OV_RECOVERY_TOKEN to the deploy");
        pending.push("the database has no vault, so the independent monitor cannot call the recovery route or post alerts from the database; the host scheduler's own alert path still works");
      }
      if (cronSecret.length < 32 || recoveryToken.length < 32) throw new DeployRefused("CRON_SECRET and OV_RECOVERY_TOKEN must be at least 32 characters");
      if (!input.alertUrl && !(await c.query(`select 1 from ov.alert_destinations where active`)).rowCount) pending.push("no alert destination: an outage would raise no alert until the owner sets one on the dashboard (Accounts, Alerts)");
      secretsChanged = (await putSetting(c, "recovery_url", `${t.appUrl}/api/recover`)) || secretsChanged;
      if ((await setting(c, "model.candidates.managed_on")) !== null) {
        // The owner manages the model list on the dashboard; the deploy's own list no longer applies (D-069).
      } else if (input.modelCandidates?.trim()) {
        const value = parseCandidates(input.modelCandidates);
        await tx(c, async () => {
          await c.query("set local role ov_gate");
          secretsChanged = (await putSetting(c, "model.candidates", value)) || secretsChanged;
        });
      } else if ((await setting(c, "model.candidates")) === null) {
        pending.push("no model candidates (choose them on the dashboard under AI providers and models, or give OV_MODEL_CANDIDATES): the private model gate cannot certify a model, so capabilities that need one stay out of live use");
      }
      // Documented aliases are optional: without them a served id must equal the requested one (a served id the
      // provider did not name is recorded as unverified; a different one is a mismatch and never used).
      if (input.modelAliases?.trim() && (await setting(c, "model.aliases.managed_on")) === null) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(input.modelAliases);
          parseAliases(parsed);
        } catch (e) {
          throw new DeployRefused(`OV_MODEL_ALIASES: ${(e as Error).message}`);
        }
        await tx(c, async () => {
          await c.query("set local role ov_gate");
          secretsChanged = (await putSetting(c, "model.aliases", parsed)) || secretsChanged;
        });
      }
      step({ step: "secrets", outcome: secretsChanged ? "done" : "unchanged", detail: `${vault ? "vault holds the pulse and recovery tokens" : "tokens supplied to the deploy"}${input.alertUrl ? " and the alert destination" : ""}; recovery route ${t.appUrl}/api/recover` });

      // ---- Host settings and the app, with the pulse. Skipped when this exact revision and settings are already live.
      const hostEnv: Record<string, string> = {
        ...input.runtimeEnv, ...(storage === "absent" ? {} : { OV_MEDIA_BUCKET: mediaBucket }), OV_DATABASE_URL: runtimeUrl, OV_ENV: input.env, OV_PROJECT_REF: t.databaseRef,
        CRON_SECRET: cronSecret, OV_RECOVERY_TOKEN: recoveryToken, OV_PULSE_SECONDS: String(registered), ...(input.alertUrl ? { OV_ALERT_URL: input.alertUrl } : {}),
      };
      const fingerprint = fingerprintOf([input.revision, Object.entries(hostEnv).sort(([a], [b]) => a.localeCompare(b)), pulseCron, t.project.id]);
      const last = (await setting(c, `deploy.last.${input.env}`)) as { fingerprint?: string; reference?: string } | null;
      let reference = last?.reference ?? null;
      if (last?.fingerprint === fingerprint) {
        step({ step: "app", outcome: "unchanged", detail: `revision ${input.revision} with these settings is already deployed (${reference})` });
      } else {
        await deps.host.setEnv(hostEnv, new Set([...SENSITIVE, ...SENSITIVE_RUNTIME]));
        reference = (await deps.host.deploy({ pulseCron, pulsePath: PULSE_PATH })).reference;
        // Recorded as soon as the host accepted it, so a run interrupted after this point does not deploy again.
        await putSetting(c, `deploy.last.${input.env}`, { fingerprint, reference, revision: input.revision, at: deps.now().toISOString() });
        step({ step: "app", outcome: "done", detail: `revision ${input.revision} deployed (${reference}); ${Object.keys(hostEnv).length} settings on the host (names only: ${Object.keys(hostEnv).sort().join(", ")})` });
      }
      // The host serves this release now: what its sources read from is rebuilt by it, once per release (bootstrap.ts).
      await resyncAfterRelease(c, input.revision, deps.now());

      // ---- The independent monitor's timer (Supabase pg_cron); absent elsewhere.
      const timer = !!(await c.query(`select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'ov' and p.proname = 'install_monitor_timer'`)).rowCount;
      if (timer) {
        const want = reader.get<string>("monitor.timer_cron", "global")?.value;
        const has = (await c.query(`select schedule from cron.job where jobname = 'overvoid-monitor'`)).rows[0]?.schedule ?? null;
        if (has === want) step({ step: "monitor", outcome: "unchanged", detail: `database timer ${has}` });
        else step({ step: "monitor", outcome: "done", detail: `database timer ${(await c.query(`select ov.install_monitor_timer() as s`)).rows[0].s}` });
      } else {
        pending.push("no database timer (pg_cron and pg_net are absent): the independent monitor does not run on this database");
        step({ step: "monitor", outcome: "pending", detail: "no database timer on this database" });
      }

      // ---- Installation proof: the pulse refuses a caller without its token and runs, called by hand, with it; the
      // monitor checks in. This proves the installation answers. The call is marked manual, so it is never one of the
      // scheduler's cycles, and it claims no activation: the stages below are read from the database's own evidence.
      const started = deps.now();
      const anon = await deps.fetch(`${t.appUrl}${PULSE_PATH}`, { redirect: "manual" });
      await anon.body?.cancel().catch(() => undefined);
      if (anon.status !== 401) throw new Error(`the pulse answered ${anon.status} to a caller without its token; expected 401`);
      const res = await deps.fetch(`${t.appUrl}${PULSE_PATH}`, { headers: { authorization: `Bearer ${cronSecret}`, [MANUAL_PULSE_HEADER]: "deploy" }, redirect: "manual" });
      const body = res.headers.get("content-type")?.includes("json") ? await res.json().catch(() => null) : (await res.text(), null);
      if (res.status !== 200 || !body?.ok) throw new Error(`the pulse answered ${res.status}${body?.reason ? ` (${body.reason})` : ""}`);
      const beat = (await c.query(`select at from ov.heartbeats where name = 'tick'`)).rows[0]?.at as Date | undefined;
      const fresh = beat && (body.skipped ? started.getTime() - beat.getTime() <= Number(interval.value) * 1000 + 60_000 : beat.getTime() >= started.getTime() - 5_000);
      if (!fresh) throw new Error(mgmt ? "the pulse answered but recorded no fresh heartbeat in the verified database: the app's connection does not reach it" : "the pulse answered but recorded no fresh heartbeat");
      const mon = await tx(c, async () => {
        await c.query("set local role ov_monitor");
        return (await c.query(`select ov.monitor_check() as r`)).rows[0].r as Record<string, unknown>;
      });
      if (mon?.status === "unconfigured") throw new Error("the monitor has no recorded thresholds");
      const grants = Number((await c.query(`select count(*)::int n from ov.grants where revoked_at is null`)).rows[0].n);
      const connected = Number((await c.query(`select count(*)::int n from ov.connections where status = 'connected'`)).rows[0].n);
      if (!grants) pending.push("publishing: no account is granted; nothing is published until a person grants an account on the dashboard and its operations pass their read-only checks");
      await putSetting(c, `deploy.installed.${input.env}`, { reference, revision: input.revision, at: deps.now().toISOString() });
      stages = await readStages(c as unknown as pg.PoolClient, deps.now());
      const activated = stages.find((x) => x.key === "activated");
      step({
        step: "proof", outcome: "done",
        detail: `pulse ${body.skipped ? "answered (not yet due)" : "ran"} at ${beat!.toISOString()} on a manual call (not a scheduled cycle); monitor checked in; ${connected} connections, ${grants} account grants; ${activated?.state === "done" ? `activated: ${activated.evidence}` : `activation pending, waiting on ${activated?.waitingOn ?? "its evidence"}`}`,
      });
      return report(true, t.appUrl);
    });
  } catch (e) {
    const refused = e instanceof DeployRefused;
    step({ step: steps.length ? "stopped" : "preflight", outcome: refused ? "refused" : "pending", detail: redact(e instanceof Error ? e.message : String(e)) });
    if (!refused) pending.push("the deploy stopped before the installation was proven; running the command again resumes it");
    return report(false, null);
  }
}

/**
 * What the command prints (scripts/deploy.ts). Installed and deployed is reported as that, with activation named done
 * only when its stage is, and every stage with its evidence and evidence class or what it waits for.
 */
export function reportLines(r: DeployReport): string[] {
  if (!r.ok) return [`Deploy (${r.env}): installation not proven; nothing is claimed.`, ...r.pending.map((p) => `Pending: ${p}`)];
  const activated = r.stages.find((x) => x.key === "activated");
  const head = activated?.state === "done" ? `Activated: ${activated.evidence}.` : `Activation pending, waiting on ${activated?.waitingOn ?? "its evidence"}.`;
  return [
    `Deploy (${r.env}): installed and deployed at ${r.appUrl}. ${head}`,
    ...r.stages.map((x) => (x.state === "done" ? `Stage ${x.label}: done${x.evidenceClass ? ` (${x.evidenceClass} evidence)` : ""}: ${x.evidence}` : `Stage ${x.label}: pending, waiting on ${x.waitingOn}`)),
    ...r.pending.map((p) => `Pending: ${p}`),
  ];
}
