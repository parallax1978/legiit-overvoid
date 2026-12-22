/**
 * Installation: environment identity, initial operating choices, Chris's priority record, scoring model,
 * products and schedules. Idempotent: running twice changes nothing. Starts no marketing: grants do that.
 */
import pg from "pg";
import { seedChoices, type HostFacts } from "../core/choice-seed";
import { INITIAL_PRIORITIES } from "../core/priority";
import { INITIAL_SCORING } from "../core/scoring";
import { evidenceClassOfEnv, type EvidenceClass } from "../core/types";
import type { EnvironmentName } from "../core/policy/engine";
import { seedRoles } from "../roles/harness";
import { destinationGroup } from "../core/measurement";

export const SCHEDULES = ["report_daily", "report_weekly", "calendar_roll", "learn", "missed_window_scan", "destination_check", "cost_collect", "health_probe", "alert_deliver", "inbound_poll", "sequence_step", "visits_collect", "paid_monitor", "tag_visits", "connection_watch", "contacts_sync", "scheduler_tune", "model_gate", "retention"] as const;

/**
 * Which database a connection reaches, as the server itself reports it: the cluster's system identifier, the
 * database's oid and its name. Two connections that report the same fingerprint reach the same database, whatever
 * their URLs say. Fails when the server will not report its system identifier, so nothing is assumed.
 */
export interface DatabaseFingerprint {
  systemId: string;
  oid: number;
  name: string;
}

export async function databaseFingerprint(c: pg.PoolClient | pg.Client): Promise<DatabaseFingerprint> {
  const r = (await c.query(`select (select system_identifier::text from pg_control_system()) as system_id, d.oid::bigint::text as oid, d.datname as name from pg_database d where d.datname = current_database()`)).rows[0];
  if (!r?.system_id) throw new Error("the database did not report its system identifier");
  return { systemId: String(r.system_id), oid: Number(r.oid), name: String(r.name) };
}

export const sameDatabase = (a: DatabaseFingerprint, b: DatabaseFingerprint) => a.systemId === b.systemId && a.oid === b.oid && a.name === b.name;

const lit = (v: string) => pg.escapeLiteral(v);

/**
 * `database`, when given, is the database the caller verified as the authorized one: installation writes nothing
 * through a connection that reaches any other. An installed database for another environment or project is refused
 * the same way, before any write.
 */
export async function bootstrap(c: pg.PoolClient | pg.Client, input: { env: EnvironmentName; projectRef: string; host: HostFacts; now: Date; database?: DatabaseFingerprint }): Promise<void> {
  if (input.database) {
    const here = await databaseFingerprint(c);
    if (!sameDatabase(here, input.database)) throw new Error(`the installation connection reaches database ${here.name}, not the verified ${input.database.name}`);
  }
  const targetKind = input.env === "production" ? "real" : "emulator";
  const identity = async () => {
    const row = (await c.query(`select name, project_ref from ov.env_identity where id = 1`)).rows[0];
    if (row && (row.name !== input.env || row.project_ref !== input.projectRef)) throw new Error(`database belongs to ${row.name}/${row.project_ref}, not ${input.env}/${input.projectRef}`);
    return row;
  };
  if (!(await identity())) {
    // Installation time on the installer's clock, the one every later pulse and monitor check is measured against.
    await c.query(`insert into ov.env_identity (id, name, target_kind, project_ref, created_at) values (1, $1, $2, $3, $4) on conflict (id) do nothing`, [input.env, targetKind, input.projectRef, input.now]);
    await identity(); // an installation that raced this one for another environment is refused all the same
  }
  // The same check as a statement of the transaction itself, so it sees the transaction's own insert and holds at
  // commit whatever the client: a direct connection runs it here, the deploy's Management API client runs it in the
  // commit request after the insert (D-052). An identity another installation committed meanwhile fails the whole
  // installation, which then writes nothing.
  await c.query(`do $ov_identity$ begin
    if not exists (select 1 from ov.env_identity where id = 1 and name = ${lit(input.env)} and project_ref = ${lit(input.projectRef)}) then
      raise exception 'the database belongs to another environment or project than %/%', ${lit(input.env)}, ${lit(input.projectRef)};
    end if;
  end $ov_identity$`);
  const evidence: EvidenceClass = evidenceClassOfEnv(input.env);
  for (const ch of seedChoices(input.host, evidence, "install", input.now)) {
    await c.query(
      `insert into ov.operating_choices (key, scope, version, value, unit, status, basis, method, change_trigger, rationale, uncertainty, applicability, trial, evidence_class, created_at, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) on conflict (key, scope, version) do nothing`,
      [ch.key, ch.scope, ch.version, JSON.stringify(ch.value), ch.unit, ch.status, ch.basis, ch.method, ch.changeTrigger, ch.rationale, ch.uncertainty, ch.applicability, ch.trial ?? null, ch.evidenceClass, ch.createdAt, ch.createdBy],
    );
  }
  await c.query(`insert into ov.priorities (version, record) select 1, $1 where not exists (select 1 from ov.priorities)`, [INITIAL_PRIORITIES]);
  await c.query(`insert into ov.scoring_models (version, model) values (1, $1) on conflict do nothing`, [INITIAL_SCORING]);
  const products: Array<[string, string, boolean, string]> = [
    ["marketplace", "Legiit marketplace", false, "https://legiit.com/marketplace"],
    ["command_center", "Legiit Command Center", false, "https://legiit.com/command-center/start"],
    ["legiit_leads", "Legiit Leads", false, "https://legiitleads.com"],
    ["courses", "Legiit courses", false, "https://legiit.com/courses"],
    ["seller_plus", "Seller Plus", true, "https://legiit.com/sellerplus/subscription"],
    ["seller_advertising", "Seller advertising", true, "https://legiit.com"],
    ["other_verified", "Other verified product", false, "https://legiit.com"],
  ];
  for (const [id, name, sellerOnly, url] of products) await c.query(`insert into ov.products (id, name, seller_only, url) values ($1, $2, $3, $4) on conflict (id) do nothing`, [id, name, sellerOnly, url]);
  // A deployment's directory starts from each product's own page; tests and simulations build their own worlds.
  if (input.env === "production" || input.env === "staging") await seedDirectory(c);
  await seedRoles(c);
  // Qualified visit v1: an engaged session in Google Analytics' published definition, at the destination group the
  // campaign intended. Legiit has no documented qualified-visit rule yet; a new version replaces this one when it does.
  await c.query(`insert into ov.metric_definitions (metric, version, definition) values ('qualified_visit', 1, $1) on conflict do nothing`, [QUALIFIED_VISIT_V1]);
  for (const s of SCHEDULES) await c.query(`insert into ov.schedules (id, job_class, choice_key, next_due_at) values ($1, $1, 'schedule.cadence_seconds', $2) on conflict (id) do nothing`, [s, input.now]);
}

/**
 * The directory's first pages: each product's own page, unrendered (status unknown). The first destination check
 * renders them (final URL after redirects, offer, inventory, recruitment wording) before any work can link to them; a
 * page that fails is ticketed and linked work waits for a healthy page with the same intent. A seller-only product's
 * page is a seller-only destination, usable only by work aimed at verified existing sellers. Products without a page
 * of their own (seller advertising, other verified products) add none. Later pages come from the work that needs
 * them (an exact service page a family registers).
 *
 * Each page is the one Legiit itself names for the product in https://legiit.com/llms.txt (last updated 2026-09-24),
 * read and rendered signed out on 2026-12-22. The earlier paths /command-center and /seller-plus now redirect to
 * Legiit's not-found page (final URL /404, "has been deleted or never even existed"), which the destination check
 * correctly refuses; seeded there, Command Center work had no healthy page to link to. The marketplace was seeded at
 * the home page, whose main content now carries two seller calls to action ("Become a Freelancer" to /sell and "I Want
 * to Sell My Services" to /seller/onboarding) beside its buyer ones: the destination check marks it a seller
 * recruitment page (OD-10), permanently, so marketplace work had no seeded page either. /marketplace carries none (D-048).
 */
export const DIRECTORY_SEED: ReadonlyArray<{ url: string; product: string; destinationClass: "buyer" | "seller_only" }> = [
  { url: "https://legiit.com/marketplace", product: "marketplace", destinationClass: "buyer" },
  { url: "https://legiit.com/command-center/start", product: "command_center", destinationClass: "buyer" },
  { url: "https://legiitleads.com", product: "legiit_leads", destinationClass: "buyer" },
  { url: "https://legiit.com/courses", product: "courses", destinationClass: "buyer" },
  { url: "https://legiit.com/sellerplus/subscription", product: "seller_plus", destinationClass: "seller_only" },
];

export async function seedDirectory(c: pg.PoolClient | pg.Client): Promise<void> {
  for (const d of DIRECTORY_SEED) {
    await c.query(`insert into ov.destinations (url, destination_class, destination_group, product, status) values ($1, $2, $3, $4, 'unknown') on conflict (url) do nothing`, [d.url, d.destinationClass, destinationGroup(d.url), d.product]);
  }
}

export const QUALIFIED_VISIT_V1 = {
  rule: { engagedSecondsOver: 10, minPageViews: 2, keyEventCounts: true, requireIntendedGroup: true },
  status: "labelled_assumption",
  basis: [{ url: "https://support.google.com/analytics/answer/12195621", title: "[GA4] Engagement rate and bounce rate", readAt: "2026-12-19", quote: "An engaged session is a session that meets any of the following criteria: Lasts longer than 10 seconds; Has a key event; Has 2 or more screen or page views" }],
  rationale: "Relevant people over volume (OD-03): a visit counts as qualified only when the visitor engaged by the analytics source's published definition and landed on the destination group the campaign intended. Filtered traffic (bots, staff, previews, link scanners, prefetches) never qualifies.",
  changeTrigger: "Legiit documents its own qualified-visit rule, or the analytics source changes its engaged-session definition.",
};
