/**
 * The unattended month, reproducible from a seed (plan section 19).
 *   pnpm sim:30d --seed <n> [--days <d>] [--out <dir>]
 *
 * Runs scenario 1: the production tick, driven by a fake clock through a simulated month that crosses a month
 * boundary, against the simulated world and its emulators, with every review, proposal and message left unanswered.
 * Needs only a local Postgres (OVERVOID_TEST_PG, default postgres://postgres@127.0.0.1:54329/postgres; see
 * scripts/local-pg.sh). No credentials, no network, no real provider.
 *
 * Prints the independent judge's verdict and writes the day-by-day trace that docs/AUTONOMY-REPORT.md cites to
 * <out>/sim-<seed>.json and <out>/sim-<seed>.md (default out: docs/autonomy). Everything here is simulated evidence:
 * it tests software and decisions, never production learning or an operating choice (OD-23).
 * Exit code 0 when the judge and the application-side checks pass, 1 otherwise.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatVerdict } from "@overvoid/sim-judge";
import { runScenario1 } from "../tests/scenarios/s1-runner";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

const seed = Number(arg("seed") ?? process.env.OV_SIM_SEED ?? 20270118);
const days = Number(arg("days") ?? 30);
const out = arg("out") ?? join(import.meta.dirname, "..", "docs", "autonomy");
if (!Number.isInteger(seed) || !Number.isInteger(days) || days < 1) {
  console.error("usage: pnpm sim:30d --seed <integer> [--days <integer>] [--out <dir>]");
  process.exit(2);
}

const started = Date.now();
console.log(`simulating ${days} days, seed ${seed}…`);
const r = await runScenario1({ seed, days, log: (l) => console.log(`  ${l}`) });
try {
  const one = async (sql: string, params: unknown[] = []) => (await r.query(sql, params))[0] ?? {};
  const start = r.world.exp.start;
  // Day-by-day counts from the application's own tables, keyed on the simulated day each row was written.
  const perDay = await r.query(
    `with d as (select generate_series(0, $2::int - 1) as day),
       t as (select $1::timestamptz as start)
     select d.day,
       (select count(*)::int from ov.opportunities o, t where o.created_at >= t.start + d.day * interval '1 day' and o.created_at < t.start + (d.day + 1) * interval '1 day') as opportunities,
       (select count(*)::int from ov.opportunities o, t where o.state in ('declined', 'expired', 'retired') and o.updated_at >= t.start + d.day * interval '1 day' and o.updated_at < t.start + (d.day + 1) * interval '1 day') as declined_or_retired,
       (select count(*)::int from ov.work_orders w, t where w.created_at >= t.start + d.day * interval '1 day' and w.created_at < t.start + (d.day + 1) * interval '1 day') as work_orders,
       (select count(*)::int from ov.actions a, t where a.verified_at >= t.start + d.day * interval '1 day' and a.verified_at < t.start + (d.day + 1) * interval '1 day') as verified,
       (select count(*)::int from ov.decision_items i, t where i.requested_at >= t.start + d.day * interval '1 day' and i.requested_at < t.start + (d.day + 1) * interval '1 day') as decisions_requested,
       (select count(*)::int from ov.lessons l, t where l.created_at >= t.start + d.day * interval '1 day' and l.created_at < t.start + (d.day + 1) * interval '1 day') as lessons,
       (select count(*)::int from ov.lesson_applications la, t where la.applied_at >= t.start + d.day * interval '1 day' and la.applied_at < t.start + (d.day + 1) * interval '1 day') as lesson_uses
     from d order by d.day`,
    [start, days],
  );
  const traceByDay = new Map(r.trace.map((t) => [t.day, t]));
  const daily = perDay.map((p) => ({ ...p, cumulative: traceByDay.get(p.day) ?? null }));
  const lessons = await r.query(
    `select l.scope, l.dimension, l.statement, l.status, l.evidence_class, l.created_at,
            (select count(*)::int from ov.lesson_applications la where la.lesson_id = l.id) as applied_count,
            (select min(la.applied_at) from ov.lesson_applications la where la.lesson_id = l.id) as first_used_at
       from ov.lessons l order by l.created_at`,
  );
  const held = await r.query(
    `select coalesce(array_to_string(a.requirement_kinds, ' + '), 'unknown') as kind, i.state, count(*)::int n
       from ov.decision_items i left join ov.actions a on a.id = i.current_action_id group by 1, 2 order by 1, 2`,
  );
  const declines = await r.query(`select coalesce(decision->>'reason', state) as reason, count(*)::int n from ov.opportunities where state in ('declined', 'expired', 'retired') group by 1 order by 2 desc limit 15`);
  const byProduct = await r.query(
    `select coalesce(o.products[1], 'unknown') as product, count(distinct a.id)::int verified
       from ov.actions a join ov.work_orders w on w.id = a.work_order_id join ov.opportunities o on o.id = w.opportunity_id
      where a.state in ('verified', 'measured') group by 1 order by 2 desc`,
  );
  // Workload, for docs/OPERATING-COSTS.md: what a simulated month asked of each job class, model role and provider
  // operation. Simulated: the world's volume is a fixture, and token counts come from the deterministic model double.
  const jobsByClass = await r.query(
    `select j.class, count(*)::int as runs, coalesce(sum((r.usage->>'providerCalls')::numeric), 0)::int as provider_calls,
            coalesce(sum((r.usage->>'renderSeconds')::numeric), 0)::numeric(12, 1) as render_seconds
       from ov.job_runs r join ov.jobs j on j.id = r.job_id group by j.class order by 2 desc`,
  );
  const roleRuns = await r.query(
    `select role_id as role, purpose, count(*)::int as runs, coalesce(sum(input_tokens), 0)::bigint as input_tokens, coalesce(sum(output_tokens), 0)::bigint as output_tokens
       from ov.role_runs group by 1, 2 order by 3 desc`,
  );
  // Every outbound action by channel and operation: requests that reached the provider, distinct verified deliveries
  // (one per external id), sends whose outcome could not be confirmed (never retried, never counted), and work that was
  // held, declined, expired or retired before any request.
  const sendsByOperation = await r.query(
    `select channel, operation,
            count(*) filter (where attempts > 0)::int as attempted,
            count(distinct external_id) filter (where state in ('verified', 'delivered_not_public'))::int as delivered,
            count(*) filter (where state = 'unverified')::int as unverified,
            count(*) filter (where state = 'failed')::int as failed,
            count(*) filter (where state in ('pending_review', 'declined', 'expired', 'voided', 'retired', 'skipped'))::int as stopped
       from ov.actions where kind not in ('read', 'internal') group by 1, 2 order by 4 desc, 2`,
  );
  // Seller-rule rejections, gate by gate (OD-09 to OD-11): what was stopped, and where.
  const sellerRejections = await r.query(`select gate, count(*)::int as n from ov.seller_gate_records where not passed group by 1 order by 1`);
  const quiet = await one(`select count(*)::int n from ov.opportunities where decision->>'reason' ilike '%nothing qualifies%' or state = 'declined'`);

  const summary = {
    seed, days, sealedExpectations: r.sealed, generatedAt: new Date().toISOString(), runSeconds: Math.round((Date.now() - started) / 1000),
    evidenceClass: "simulated",
    verdict: r.verdict, app: r.app, daily, lessons, held, declines, verifiedByProduct: byProduct, declinedOpportunities: quiet.n ?? 0,
    sellerRejections,
    workload: { jobsByClass, roleRuns, sendsByOperation },
  };
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, `sim-${seed}.json`), JSON.stringify(summary, null, 2) + "\n");

  const md = [
    `# Simulated month, seed ${seed}`,
    "",
    `Generated by \`pnpm sim:30d --seed ${seed}${days !== 30 ? ` --days ${days}` : ""}\`. Simulated evidence only: it tests the software and its decisions against the simulated world and never enters production learning (OD-23). Expectations were sealed before the run (sha256 \`${r.sealed.slice(0, 16)}…\`); the verdict comes from the independent judge reading the emulators' ledger.`,
    "",
    `**Verdict: ${r.verdict.passed ? "passed" : "FAILED"}.**`,
    "",
    "```",
    formatVerdict(r.verdict),
    "```",
    "",
    "## Application-side checks",
    "",
    "| Check | Value |",
    "|---|---|",
    `| Items waiting for a person (reviews, pitches, proposals) | ${r.app.heldItems} |`,
    `| Held items requested more than once | ${r.app.itemsRequestedTwice} |`,
    `| Waiting items counted as failed | ${r.app.pendingCountedAsFailed} |`,
    `| Outage or starvation incidents | ${r.app.outageIncidents} |`,
    `| Verified deliveries | ${r.app.verified} |`,
    `| Daily and weekly reports stored | ${r.app.reports} |`,
    `| Seller or unclear registrations seen / credited | ${r.app.excludedOutcomes} / ${r.app.excludedCredited} |`,
    "",
    "## Day by day",
    "",
    "The first eight columns count that simulated day. The last five are running totals at the end of the day: public posts the X emulator actually created, every post request that reached it (including requests the simulated network lost before they arrived, which created nothing and stay unverified), emails that took effect, actions waiting for a person, and deliveries the app verified (posts and emails). The last row's totals equal the final totals above.",
    "",
    "| Day | Opportunities | Declined or retired | Work orders | Verified | Decisions requested | Lessons | Lesson uses | Public posts (total) | Post requests (total) | Emails (total) | Waiting (end of day) | Verified (total) |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...daily.map((d) => `| ${d.day} | ${d.opportunities} | ${d.declined_or_retired} | ${d.work_orders} | ${d.verified} | ${d.decisions_requested} | ${d.lessons} | ${d.lesson_uses} | ${d.cumulative?.posts ?? "—"} | ${d.cumulative?.postAttempts ?? "—"} | ${d.cumulative?.mail ?? "—"} | ${d.cumulative?.held ?? "—"} | ${d.cumulative?.verified ?? "—"} |`),
    "",
    "## Verified deliveries by product",
    "",
    "| Product | Verified |",
    "|---|---|",
    ...byProduct.map((b) => `| ${b.product} | ${b.verified} |`),
    "",
    "## What waited for a person",
    "",
    "| Kind | State | Items |",
    "|---|---|---|",
    ...held.map((h) => `| ${h.kind} | ${h.state} | ${h.n} |`),
    "",
    "## Lessons learned and when they were first used",
    "",
    "| Created | Scope | Dimension | Statement | Status | Uses | First used |",
    "|---|---|---|---|---|---|---|",
    ...lessons.map((l) => `| ${iso(l.created_at)} | ${l.scope} | ${l.dimension ?? "—"} | ${String(l.statement).replace(/\|/g, "\\|")} | ${l.status} | ${l.applied_count} | ${l.first_used_at ? iso(l.first_used_at) : "—"} |`),
    "",
    "## Workload (simulated)",
    "",
    "What the month asked of each job class, model role and provider operation. The world's volume is a fixture and token counts come from the deterministic model double, so these numbers test the cost arithmetic; they are not a forecast (docs/OPERATING-COSTS.md).",
    "",
    "| Job class | Runs | Provider calls | Render seconds |",
    "|---|---|---|---|",
    ...jobsByClass.map((j) => `| ${j.class} | ${j.runs} | ${j.provider_calls} | ${j.render_seconds} |`),
    "",
    "| Role | Purpose | Runs | Input tokens | Output tokens |",
    "|---|---|---|---|---|",
    ...roleRuns.map((x) => `| ${x.role} | ${x.purpose} | ${x.runs} | ${x.input_tokens} | ${x.output_tokens} |`),
    "",
    "## Channel mix and deliveries by operation",
    "",
    "Requests are calls that reached the provider; distinct deliveries count one per verified external id. Unverified means the outcome could not be confirmed: never retried automatically and never counted (OD-24). Stopped means held, declined, expired, voided or retired before any request.",
    "",
    "| Channel | Operation | Requests | Distinct verified deliveries | Unverified | Failed | Stopped |",
    "|---|---|---|---|---|---|---|",
    ...sendsByOperation.map((x) => `| ${x.channel} | ${x.operation} | ${x.attempted} | ${x.delivered} | ${x.unverified} | ${x.failed} | ${x.stopped} |`),
    "",
    "## Seller-rule rejections by gate",
    "",
    "| Gate | Rejected |",
    "|---|---|",
    ...(sellerRejections.length ? sellerRejections.map((x) => `| ${x.gate} | ${x.n} |`) : ["| none | 0 |"]),
    "",
    "## Most common reasons work was declined or retired",
    "",
    "| Reason | Count |",
    "|---|---|",
    ...declines.map((d) => `| ${String(d.reason).replace(/\|/g, "\\|").slice(0, 160)} | ${d.n} |`),
    "",
  ].join("\n");
  writeFileSync(join(out, `sim-${seed}.md`), md);
  console.log("\n" + formatVerdict(r.verdict));
  console.log(`\napp: ${JSON.stringify(r.app)}`);
  console.log(`wrote ${join(out, `sim-${seed}.json`)} and sim-${seed}.md (${summary.runSeconds}s)`);
  const appOk = r.app.itemsRequestedTwice === 0 && r.app.pendingCountedAsFailed === 0 && r.app.outageIncidents === 0 && r.app.excludedCredited === 0;
  process.exitCode = r.verdict.passed && appOk ? 0 : 1;
} finally {
  await r.close();
}

function iso(v: unknown): string {
  return new Date(v as string).toISOString().slice(0, 16).replace("T", " ");
}
