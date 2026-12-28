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

export const SCHEDULES = ["report_daily", "report_weekly", "calendar_roll", "learn", "missed_window_scan", "destination_check", "cost_collect", "health_probe", "alert_deliver", "inbound_poll", "sequence_step", "visits_collect", "paid_monitor", "tag_visits", "connection_watch", "contacts_sync", "scheduler_tune", "model_gate", "retention", "strategy", "team_tasks"] as const;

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
  if (input.env === "production" || input.env === "staging") {
    await seedDirectory(c);
    await seedClaims(c, input.now);
    await seedDailyOutput(c, evidence, input.now);
  }
  await seedRoles(c);
  // Qualified visit v1: an engaged session in Google Analytics' published definition, at the destination group the
  // campaign intended. Legiit has no documented qualified-visit rule yet; a new version replaces this one when it does.
  await c.query(`insert into ov.metric_definitions (metric, version, definition) values ('qualified_visit', 1, $1) on conflict do nothing`, [QUALIFIED_VISIT_V1]);
  for (const s of SCHEDULES) await c.query(`insert into ov.schedules (id, job_class, choice_key, next_due_at) values ($1, $1, 'schedule.cadence_seconds', $2) on conflict (id) do nothing`, [s, input.now]);
}

/**
 * The owner's daily numbers and each channel's own capacity (D-123), for a new installation. A running one got the
 * same numbers from migration 0069. Tests and simulations set their own.
 */
async function seedDailyOutput(c: pg.PoolClient | pg.Client, evidence: EvidenceClass, now: Date): Promise<void> {
  const min: Record<string, number> = { outreach: 50, overvoid_site: 20, legiit_blog: 10, x: 10 };
  const rows: Array<[string, string, number, string]> = Object.entries(min).flatMap(([ch, n]): Array<[string, string, number, string]> => [["output.daily_min", `channel:${ch}`, n, "finished pieces a day"], ["preview.max_per_day", `channel:${ch}`, n * 2, "items"]]);
  for (const [key, scope, value, unit] of rows) {
    await c.query(
      `insert into ov.operating_choices (key, scope, version, value, unit, status, basis, method, change_trigger, rationale, uncertainty, applicability, trial, evidence_class, created_at, created_by)
       select $1,$2,1,$3,$4,'labelled_assumption','{"providerRequirements": [], "research": [], "firstParty": []}'::jsonb,'The owner set it on 2026-12-28.','The owner changes it.','The daily minimum the owner ordered, and room for twice as much.','Set by the owner before results; results decide what is done more often.','Legiit',null,$5,$6,'owner-instruction'
        where not exists (select 1 from ov.operating_choices where key = $1 and scope = $2)`,
      [key, scope, JSON.stringify(value), unit, evidence, now],
    );
  }
}

/**
 * A release that has gone live over a running system rebuilds what its sources read from, once per release: the
 * questions a search asks are written by code (families/search-plan.ts), so a release that changes them is not in
 * force until the plan is built again, and without this that waited for the nightly calendar roll. Called by the
 * deploy once the host serves the release (src/deploy/deploy.ts), never before: queued earlier, the job could be
 * taken by the release that is being replaced and would rebuild the old plan. A database with no search source yet (a
 * first installation) queues nothing: its sources are created when its accounts and facts are. Returns whether a
 * rebuild was queued.
 *
 * A release asks for no strategy (D-100). It used to retry one whose last attempt stored nothing (D-087); on
 * 26 December 2026 that retry was cut off again and charged again, out of the credit the first posts needed. A new
 * strategy is asked for by the owner, on the Strategy page.
 */
export async function resyncAfterRelease(c: pg.PoolClient | pg.Client, revision: string, now: Date): Promise<boolean> {
  const r = await c.query(
    `insert into ov.jobs (key, class, payload, due_at, fairness_key) select 'sources_sync:release:' || $1::text, 'sources_sync', '{"reason":"release"}', $2::timestamptz, 'sources_sync'
      where exists (select 1 from ov.sources where kind = 'web.search') on conflict (key) do nothing`,
    [revision, now.toISOString()],
  );
  return (r.rowCount ?? 0) > 0;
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

/**
 * What Legiit's own pages say its products are, so work can name them from the first day (plan section 2: today's facts
 * are seed hints the app re-verifies, never hard-coded truth). Each is installed UNVERIFIED with the page and the exact
 * words on it, as a claim staff record would be: the fact_verify job reads the page, nothing uses the claim before the
 * page shows those words, and the daily re-read withdraws it when the page stops showing them. Staff may record any of
 * them again with other words. Read signed out on 2026-12-22.
 *
 * Command Center's own page (cc.legiit.com, read signed out on 2026-12-25) says what the product does today: an
 * owner's tool for deciding what to do next, being found in search and in AI answers, making content, and handing
 * work to a freelancer. Legiit's About page still describes it by one older example. Each statement below keeps to
 * what its one excerpt says, so the strategy, the campaign plans and the copy can name what the product really does
 * and nothing else (D-084).
 *
 * Left out until reconciled, because Legiit's own pages disagree or give no source: the Legiit Leads trial (first 7
 * days free on /about, 14 days on legiitleads.com/plans), "100K+ businesses", "55-point vetting", revenue, response
 * times and testimonials.
 */
export const CLAIMS_SEED: ReadonlyArray<{ key: string; statement: string; url: string; excerpt: string }> = [
  {
    key: "claim.marketplace",
    statement: "The Legiit marketplace is where business owners and agencies buy SEO, content, design, development, video, and automation work from vetted freelancers, one service at a time.",
    url: "https://legiit.com/about",
    excerpt: "Legiit is a curated freelance marketplace where business owners and agencies buy SEO, content, design, development, video, and automation work from vetted freelancers, one service at a time.",
  },
  {
    key: "claim.marketplace-ordering",
    statement: "On the Legiit marketplace buyers see the price and the delivery time before they order. There is no retainer and no contract.",
    url: "https://legiit.com/about",
    excerpt: "You see the price and the delivery time before you order, and you get the deliverable. No retainer. No contract.",
  },
  {
    key: "claim.command-center",
    statement: "Command Center is the business operating system inside Legiit. It can flag a problem in a business, like weak SEO, and show which freelancers other businesses like it have used. It is also where the work bought on Legiit is managed.",
    url: "https://legiit.com/about",
    excerpt: "Command Center is the business operating system inside Legiit. It is where you manage the work you buy on the platform, without an account manager in the middle. It can flag a problem in your business, like weak SEO, and show you which freelancers other businesses like yours have used.",
  },
  {
    key: "claim.command-center-trial",
    statement: "Command Center is free to try for 7 days on the Business plan.",
    url: "https://legiit.com/pricing",
    excerpt: "Try Command Center Free For 7 Days",
  },
  {
    key: "claim.command-center-about",
    statement: "Command Center gives a business AI tools and expert freelancers to help it plan, create, delegate, and grow.",
    url: "https://cc.legiit.com/",
    excerpt: "AI tools and expert freelancers to help you plan, create, delegate, and grow.",
  },
  {
    key: "claim.command-center-next-step",
    statement: "Command Center helps a business owner decide what comes next, create what they need, and get the work done.",
    url: "https://cc.legiit.com/",
    excerpt: "Get help deciding what comes next, creating what you need, and getting the work done.",
  },
  {
    key: "claim.command-center-business-context",
    statement: "Command Center builds its picture of a business from the business's website: its details, offers, customer profiles, and brand voice. The owner can review and refine it.",
    url: "https://cc.legiit.com/",
    excerpt: "Build from your business details, offers, customer profiles, and brand voice. Command Center creates that context from your website, so you can review and refine it as you get started.",
  },
  {
    key: "claim.command-center-lara",
    statement: "In Command Center a business owner works through next steps with Lara, explores ideas with AI advisors, and develops direction with strategy tools.",
    url: "https://cc.legiit.com/",
    excerpt: "Work through your next steps with Lara, explore ideas with AI advisors, and develop your direction with strategy tools.",
  },
  {
    key: "claim.command-center-do-this-next",
    statement: "Command Center includes Lara assistance and “Do This Next” recommendations.",
    url: "https://cc.legiit.com/",
    excerpt: "Lara assistance and “Do This Next” recommendations",
  },
  {
    key: "claim.command-center-strategy-tools",
    statement: "Command Center includes strategy tools, experiments, AI advisors, and AI focus groups.",
    url: "https://cc.legiit.com/",
    excerpt: "Strategy, experiments, AI advisors, and AI focus groups",
  },
  {
    key: "claim.command-center-found",
    statement: "Command Center's search tools are there to give potential customers more ways to find a business when they search for what it sells.",
    url: "https://cc.legiit.com/",
    excerpt: "Give potential customers more ways to find your business when they search for what you sell.",
  },
  {
    key: "claim.command-center-search-tools",
    statement: "Command Center has built-in SEO, GEO, and AEO tools to research relevant searches, generate answers, and create content around those opportunities.",
    url: "https://cc.legiit.com/",
    excerpt: "Use built-in SEO, GEO, and AEO tools to research relevant searches, generate answers, and create content around those opportunities.",
  },
  {
    key: "claim.command-center-coverage",
    statement: "Command Center finds articles and “best-of” lists a business can approach for coverage, with contact routes where available.",
    url: "https://cc.legiit.com/",
    excerpt: "Find articles and “best-of” lists to approach for coverage, with contact routes where available.",
  },
  {
    key: "claim.command-center-content",
    statement: "In Command Center a business can turn a topic into an article draft, build a brief for a writer, or create social captions and images.",
    url: "https://cc.legiit.com/",
    excerpt: "Turn a topic into an article draft, build a brief for a writer, or create social captions and images.",
  },
  {
    key: "claim.command-center-creates",
    statement: "In Command Center a business can build article drafts, briefs, landing-page starters, customer answers, social captions, brand guides, and images, all informed by its business context.",
    url: "https://cc.legiit.com/",
    excerpt: "You can build article drafts, briefs, landing-page starters, customer answers, social captions, brand guides, and images—all informed by your business context.",
  },
  {
    key: "claim.command-center-freelancers",
    statement: "In Command Center a business owner can use the tools themselves or choose a Legiit freelancer to help carry out the work.",
    url: "https://cc.legiit.com/",
    excerpt: "Use the tools yourself or choose a Legiit freelancer to help carry out the work.",
  },
  {
    key: "claim.command-center-services-separate",
    statement: "Freelance services are purchased separately from Command Center.",
    url: "https://cc.legiit.com/",
    excerpt: "Freelance services are purchased separately.",
  },
  {
    key: "claim.command-center-tracking",
    statement: "Command Center keeps tasks and orders connected to the business, with reports and analytics available to review progress.",
    url: "https://cc.legiit.com/",
    excerpt: "Keep tasks and orders connected to your business, with reports and analytics available to review progress.",
  },
  {
    key: "claim.command-center-control",
    statement: "Command Center does not publish or run everything automatically. It helps a business owner plan, create, and make decisions, while keeping them in control of reviewing and putting the work into action.",
    url: "https://cc.legiit.com/",
    excerpt: "Does Command Center publish or run everything automatically? No. It helps you plan, create, and make decisions, while keeping you in control of reviewing and putting the work into action.",
  },
  {
    key: "claim.command-center-price",
    statement: "Command Center is free for 7 days, then $49 a month for one business.",
    url: "https://cc.legiit.com/",
    excerpt: "7 days free. Then $49/month for one business.",
  },
  {
    key: "claim.command-center-credits",
    statement: "The Command Center plan includes 50,000 AI credits each month.",
    url: "https://cc.legiit.com/",
    excerpt: "50,000 AI credits each month",
  },
  {
    key: "claim.command-center-more-businesses",
    statement: "One business is included in Command Center, and additional businesses can be added for $10 per month each.",
    url: "https://cc.legiit.com/",
    excerpt: "One business is included, and additional businesses can be added for $10 per month each.",
  },
  {
    key: "claim.legiit-leads",
    statement: "Legiit Leads is a lead generation tool for freelancers and agencies that sell SEO and related services to local businesses. You search by keyword, location, and service category.",
    url: "https://legiit.com/about",
    excerpt: "Legiit Leads is a lead generation tool for freelancers and agencies that sell SEO and related services to local businesses. You search by keyword, location, and service category.",
  },
];

export async function seedClaims(c: pg.PoolClient | pg.Client, now: Date): Promise<void> {
  const at = now.toISOString();
  for (const x of CLAIMS_SEED) {
    const source = { url: x.url, excerpt: x.excerpt, recordedBy: "install", recordedAt: at, valueSince: at };
    await c.query(
      `insert into ov.facts (key, value, status, sources, verified_at, note) values ($1, $2, 'unverified', $3, null, 'Installed; its source page has not been read yet. Nothing uses it until the page shows the excerpt.') on conflict (key) do nothing`,
      [x.key, JSON.stringify({ statement: x.statement, excerpt: x.excerpt, source: x.url }), JSON.stringify([source])],
    );
  }
  // One reading of the pages for the claims this installation added; an installation that added none queues nothing.
  await c.query(
    `insert into ov.jobs (key, class, payload, due_at, fairness_key) select 'fact_verify:install:' || $1::text, 'fact_verify', '{"via":"install"}', $1::timestamptz, 'fact_verify'
      where exists (select 1 from ov.facts where status = 'unverified' and sources->0->>'recordedBy' = 'install' and not (sources->0 ? 'readAt')) on conflict (key) do nothing`,
    [at],
  );
}

export const QUALIFIED_VISIT_V1 = {
  rule: { engagedSecondsOver: 10, minPageViews: 2, keyEventCounts: true, requireIntendedGroup: true },
  status: "labelled_assumption",
  basis: [{ url: "https://support.google.com/analytics/answer/12195621", title: "[GA4] Engagement rate and bounce rate", readAt: "2026-12-19", quote: "An engaged session is a session that meets any of the following criteria: Lasts longer than 10 seconds; Has a key event; Has 2 or more screen or page views" }],
  rationale: "Relevant people over volume (OD-03): a visit counts as qualified only when the visitor engaged by the analytics source's published definition and landed on the destination group the campaign intended. Filtered traffic (bots, staff, previews, link scanners, prefetches) never qualifies.",
  changeTrigger: "Legiit documents its own qualified-visit rule, or the analytics source changes its engaged-session definition.",
};
