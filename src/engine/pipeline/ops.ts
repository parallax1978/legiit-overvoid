/**
 * Operations jobs: destination re-rendering, cost collection with the usage guard, and alert delivery.
 * None of these needs a person; each reports once through an exception when something needs one.
 */
import { savePrices } from "./price-facts";
import type pg from "pg";
import type { Handler, JobCtx } from "../runner";
import { envClass } from "../deps";
import { all, one } from "../../db/pool";
import { loadChoices, numOrNull } from "../choices";
import { checkDestination, type RenderedDestination } from "../../core/policy/seller-rule";
import { destinationGroup } from "../../core/measurement";
import { sha256 } from "../../core/policy/approvals";
import { canonicalJson } from "../../core/canonical";
import { openException, resolveException } from "../exceptions";
import { enqueue } from "../jobs";
import { readBalances, watchBalances } from "./balances";
import { backoffSeconds } from "../../core/recovery";
import { longContextStarts, modelUsageMinor, type CostRates } from "../../core/cost-rates";
export type { CostRates } from "../../core/cost-rates";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const RENDER_OPERATION = "legiit.pages.render";

// ---------------------------------------------------------------------------------------------
// Destinations: every linked destination is rendered (final URL after redirects, title, main offer, inventory).
// Status codes prove nothing on legiit.com, so health comes from the rendered page. A failing destination is
// never used by new work (familyContext reads healthy ones only) and dispatch rechecks before every linked send.
// ---------------------------------------------------------------------------------------------

export interface RenderedPage {
  url: string;
  finalUrl: string;
  redirectChain: string[];
  title: string;
  mainOffer: string;
  /** The beginning of what the page itself says (absent in older records). */
  mainText?: string;
  primaryCtas: Array<{ text: string; href: string }>;
  navLinks: Array<{ text: string; href: string }>;
  inventory: { count: number | null; empty: boolean | null };
  soft404: boolean;
  loginGated: boolean;
  appShellEmpty: boolean;
}

/** Query parameters of the requested URL that the final URL no longer carries with the same value. */
export function droppedParameters(requested: string, final: string): string[] {
  let a: URL, b: URL;
  try {
    a = new URL(requested);
    b = new URL(final);
  } catch {
    return [];
  }
  return [...new Set(a.searchParams.keys())].filter((k) => b.searchParams.getAll(k).join("\u0000") !== a.searchParams.getAll(k).join("\u0000"));
}

/** A Legiit category or subcategory page. */
const CATEGORY_PAGE = /^https?:\/\/(?:www\.)?legiit\.com\/categories\/[^/?#]+/i;

/** Health of a rendered destination (exported for tests). */
export function destinationHealth(p: RenderedPage, requestedGroup: string): { status: "healthy" | "failing"; failure: string | null } {
  if (p.soft404) return { status: "failing", failure: "soft 404: the page renders a not-found state" };
  if (p.loginGated) return { status: "failing", failure: "login-gated: signed-out visitors cannot see the offer" };
  if (p.appShellEmpty) return { status: "failing", failure: "the app shell rendered no main content" };
  if (p.inventory.empty === true || p.inventory.count === 0) return { status: "failing", failure: "empty inventory: no services listed" };
  // Legiit answers a category it cannot show with the whole marketplace and no heading of the category's own (seen on
  // 2026-12-22): a full page of services, none of them what the link promised.
  if (CATEGORY_PAGE.test(p.finalUrl) && !p.mainOffer.trim()) return { status: "failing", failure: "the category page lists the whole marketplace instead of its own services" };
  if (destinationGroup(p.finalUrl) !== requestedGroup) return { status: "failing", failure: `redirects out of its destination group to ${p.finalUrl}` };
  // A link's own parameters (a seller's referral code, Legiit's acquisition tracking) must reach the page: a redirect
  // that drops or changes one would lose the attribution the link exists for.
  const lost = droppedParameters(p.url, p.finalUrl);
  if (lost.length) return { status: "failing", failure: `a redirect drops the link's ${lost.join(", ")} parameter${lost.length > 1 ? "s" : ""} (attribution would be lost) at ${p.finalUrl}` };
  if (!p.title.trim() && !p.mainOffer.trim()) return { status: "failing", failure: "no title or main offer rendered" };
  if (!p.mainOffer.trim() && p.inventory.count === null && p.mainText !== undefined && !p.mainText.trim()) return { status: "failing", failure: "the page shows no offer: no heading, no services and no text of its own" };
  return { status: "healthy", failure: null };
}

export const destinationCheckHandler: Handler = async (ctx) => {
  if (!ctx.deps.providers.op(RENDER_OPERATION)?.adapter.read) return { kind: "done", result: { skipped: `${RENDER_OPERATION} not registered` } };
  const only = Array.isArray(ctx.job.payload.urls) ? (ctx.job.payload.urls as unknown[]).map(String) : null;
  return { kind: "done", result: await renderDestinations(ctx, only) };
};

/** Pages rendered per browser start, and how long one run goes on before it leaves the rest to a run of its own. */
const RENDER_BATCH = 4;
const RENDER_RUN_MS = 120_000;
/** A page that did not load is looked at again after a site's short hiccup would be over. */
const RENDER_RETRY_MS = 15 * 60_000;

/**
 * Render destinations as a signed-out visitor and record what each page is now: the six-hourly sweep renders every
 * destination (`only` null); a linked send renders its own destinations just before it goes out (dispatch preflight).
 */
export async function renderDestinations(ctx: JobCtx, only: string[] | null): Promise<{ checked: number; changed: number; failing: number }> {
  const { deps } = ctx;
  const now = deps.clock.now();
  const reg = deps.providers.op(RENDER_OPERATION)!;
  const found = await ctx.tx("ov_app", (c) => (only ? all(c, `select * from ov.destinations where url = any($1) order by last_rendered_at nulls first`, [only]) : all(c, `select * from ov.destinations order by last_rendered_at nulls first`)));
  if (!found.length) return { checked: 0, changed: 0, failing: 0 };
  // A few pages per browser, and only as many as fit in one run: the directory grows with the services being promoted,
  // and the host ends a function after a few minutes. What is left gets a run of its own.
  const byUrl = new Map<string, any>();
  const why = new Map<string, string>();
  const rows: typeof found = [];
  const started = performance.now();
  // A send renders its own few destinations and needs all of them now; only a check of its own may leave some for later.
  const sweep = ctx.job.class === "destination_check";
  for (let i = 0; i < found.length; i += RENDER_BATCH) {
    if (sweep && i > 0 && performance.now() - started > RENDER_RUN_MS) break;
    const batch = found.slice(i, i + RENDER_BATCH);
    ctx.usage.providerCalls++;
    let res;
    try {
      res = await reg.adapter.read!(deps.providerCtx, { operation: RENDER_OPERATION, accountId: null, externalAccountId: null, cursor: {}, params: { urls: batch.map((r) => r.url) } });
    } catch (e) {
      if (!sweep || !rows.length) throw e;
      break; // what was rendered is kept; the rest is tried again by its own run
    }
    for (const it of res.items as any[]) byUrl.set(String(it.url), it);
    const cur = (res.cursor ?? {}) as { failed?: Array<{ url: string; reason: string }>; skipped?: Array<{ url: string; reason: string }> };
    for (const f of [...(cur.failed ?? []), ...(cur.skipped ?? [])]) why.set(String(f.url), String(f.reason));
    rows.push(...batch);
  }
  const rest = found.slice(rows.length).map((r) => String(r.url));
  const tries = Number(ctx.job.payload.tries ?? 0);
  const again = rows.filter((d) => !byUrl.has(d.url)).map((d) => String(d.url));
  let changed = 0;
  let failing = 0;
  const healed = new Set<string>();
  const healedUrls = new Set<string>();
  await ctx.tx("ov_app", async (c) => {
    for (const d of rows) {
      const it: any = byUrl.get(d.url);
      if (!it) {
        await c.query(`update ov.destinations set status = 'stale', failure = $3, last_checked_at = $2 where id = $1`, [d.id, now, `not rendered in the last check${why.has(d.url) ? `: ${why.get(d.url)!.slice(0, 300)}` : ""}`]);
        continue;
      }
      const m = it.meta ?? {};
      const page: RenderedPage = {
        url: d.url,
        finalUrl: String(m.finalUrl ?? d.url),
        redirectChain: (m.redirectChain as string[]) ?? [],
        title: String(m.title ?? ""),
        mainOffer: String(m.mainOffer ?? ""),
        ...(typeof m.mainText === "string" ? { mainText: m.mainText } : {}),
        primaryCtas: (m.primaryCtas as RenderedPage["primaryCtas"]) ?? [],
        navLinks: (m.navLinks as RenderedPage["navLinks"]) ?? [],
        inventory: { count: typeof m.inventory?.count === "number" ? m.inventory.count : null, empty: typeof m.inventory?.empty === "boolean" ? m.inventory.empty : null },
        soft404: !!m.soft404,
        loginGated: !!m.loginGated,
        appShellEmpty: !!m.appShellEmpty,
      };
      const health = destinationHealth(page, d.destination_group);
      const rendered: RenderedDestination = { requestedUrl: d.url, redirectChain: page.redirectChain, finalUrl: page.finalUrl, title: page.title, mainOffer: page.mainOffer, mainText: page.mainText, listing: page.inventory.count !== null, primaryCtas: page.primaryCtas, navLinks: page.navLinks, directoryClass: d.destination_class };
      const recruits = checkDestination(rendered).length > 0;
      const hash = sha256(canonicalJson({ finalUrl: page.finalUrl, title: page.title, mainOffer: page.mainOffer, primaryCtas: page.primaryCtas, inventory: page.inventory }));
      if (hash !== d.render_hash || health.status !== d.status) changed++;
      if (health.status === "failing") failing++;
      if (health.status === "healthy" && d.status !== "healthy" && !recruits && (d.destination_class === "buyer" || d.destination_class === "neutral")) {
        if (d.product) healed.add(d.product);
        healedUrls.add(d.url);
      }
      await c.query(
        `update ov.destinations set final_url = $2, redirect_chain = $3, title = $4, main_offer = $5, primary_ctas = $6, inventory = $7, status = $8, failure = $9, last_rendered_at = $10, last_checked_at = $10, render_hash = $11,
           destination_class = case when $12 then 'seller_recruitment' else destination_class end where id = $1`,
        [d.id, page.finalUrl, page.redirectChain, page.title, page.mainOffer, JSON.stringify(page.primaryCtas), page.inventory, health.status, health.failure, now, hash, recruits],
      );
      if (health.status === "healthy" && d.product === "marketplace") await savePrices(c, d.url, m.inventory?.prices, now);
    }
    // Work that waits for a healthy page of a product is brought forward when one turns healthy (the time logic sits
    // in SET, so a concurrent update of the same row cannot skip it).
    // Work that names one exact page (meta.exactDestination) is brought forward when that page turns healthy.
    if (healed.size || healedUrls.size) {
      const r = await c.query(
        `update ov.opportunities set next_check_at = least(coalesce(next_check_at, $3), $3)
          where state in ('detected', 'scored') and meta ? 'awaitingDestination' and (meta->'awaitingDestination' ?| $1::text[] or meta->>'exactDestination' = any($2::text[]))`,
        [[...healed], [...healedUrls], now],
      );
      if (r.rowCount) await enqueue(c, { key: `select:healed:${now.toISOString()}`, class: "select", payload: { via: "destination_healthy" }, dueAt: now, fairnessKey: "select" });
    }
    // The rest of a long directory, and once more (twice at most) the pages that could not be rendered this time.
    if (rest.length) await enqueue(c, { key: `destination_check:rest:${ctx.job.id}`, class: "destination_check", payload: { via: "rest", urls: rest }, dueAt: now, fairnessKey: "destination_check" });
    if (again.length && tries < 2 && sweep) {
      await enqueue(c, { key: `destination_check:again:${ctx.job.id}`, class: "destination_check", payload: { via: "not_rendered", urls: again, tries: tries + 1 }, dueAt: new Date(now.getTime() + RENDER_RETRY_MS), fairnessKey: "destination_check" });
    }
    // The exception follows the whole directory, not only the pages this check rendered (a preflight renders a few).
    const failingNow = Number((await one(c, `select count(*)::int n from ov.destinations where status = 'failing'`))!.n);
    if (failingNow) {
      await openException(c, { kind: "destinations_failing", scope: "destinations", summary: `${failingNow} linked destination(s) failed their rendered check; new work routes to healthy pages with the same intent and URL-level tickets are open.`, tried: ["rendered every destination"], ifNoAnswer: "Work keeps using healthy destinations; link-free work is unaffected.", smallestFix: "Legiit developers fix the pages listed in the tickets." });
      for (const d of await all(c, `select url, failure from ov.destinations where status = 'failing'`)) {
        await c.query(`insert into ov.tickets (family, url, kind, detail, dedupe_key) values ('08-landing-measurement', $1, 'destination_failing', $2, $3) on conflict (dedupe_key) do nothing`, [d.url, { failure: d.failure, checkedAt: now.toISOString() }, `destination_failing:${d.url}`]);
      }
    } else {
      await resolveException(c, "destinations_failing", "destinations", now);
    }
  });
  return { checked: rows.length, changed, failing };
}

// ---------------------------------------------------------------------------------------------
// Costs: measured usage per job class and model, priced with provider rates recorded with source and date.
// Without a recorded rate the amount stays unknown (never zero). Usage far outside a job class's own measured
// range isolates that job class and sends one exception (no budget, no approval for routine metered use).
// ---------------------------------------------------------------------------------------------

/** Billed workflow events: counted ones, plus durable runs times the measured events per run; null when unknown. */
export function durableEvents(counted: number, durableRuns: number, rates: CostRates): number | null {
  if (durableRuns === 0) return counted;
  const per = rates.workflowEventsPerDurableRun;
  return per ? counted + durableRuns * per.value : null;
}

/** One row of the cost record: who billed, for what, how much (null where no price is known) and on whose word. */
export interface CostRow {
  provider: string;
  category: string;
  amount: number | null;
  usage: Record<string, unknown>;
  jobClass: string | null;
  basis?: "provider_report" | "estimate";
}

/**
 * What model, search and chat calls cost between two instants (after `start`, up to `end`), from each call's own
 * record. The daily collection writes these rows for its period. The screens read the same rows for the time since
 * the last collection, so a cost figure never waits a day for what the calls have already reported.
 */
export async function aiUsageRows(c: pg.PoolClient, start: Date, end: Date, rates: CostRates): Promise<CostRow[]> {
  const rows: CostRow[] = [];
  // Model usage by model and purpose: ordinary work apart from the private qualification runs. A call whose charge the
  // provider reported is recorded at that charge; only the others are estimated from tokens at the recorded rate.
  for (const m of await all(
    c,
    `select model_id, purpose, cost_usd is not null as reported, sum(cost_usd) as usd, coalesce(sum(input_tokens), 0)::bigint as inp, coalesce(sum(output_tokens), 0)::bigint as outp,
            coalesce(sum(input_tokens) filter (where input_tokens >= ($3::jsonb->>model_id)::bigint), 0)::bigint as long_inp, coalesce(sum(output_tokens) filter (where input_tokens >= ($3::jsonb->>model_id)::bigint), 0)::bigint as long_outp,
            count(*) filter (where input_tokens is null and output_tokens is null)::int as no_usage, count(*)::int as runs
       from ov.role_runs where created_at > $1 and created_at <= $2 and purpose in ('live', 'gate') group by 1, 2, 3 order by 1, 2, 3`,
    [start, end, JSON.stringify(longContextStarts(rates))],
  )) {
    const r = rates.models?.[m.model_id];
    const minor = m.reported ? Number(m.usd) * 100 : r ? modelUsageMinor(r, { inputTokens: Number(m.inp), outputTokens: Number(m.outp), longInputTokens: Number(m.long_inp), longOutputTokens: Number(m.long_outp) }) : null;
    rows.push({
      provider: `model:${m.model_id}`, category: "model", amount: minor === null ? null : Math.round(minor), basis: m.reported ? "provider_report" : "estimate", jobClass: null,
      usage: { purpose: m.purpose, inputTokens: Number(m.inp), outputTokens: Number(m.outp), runs: m.runs, ...(minor === null ? {} : { usd: minor / 100 }), ...(m.reported ? {} : { rate: r ?? null }), ...(m.no_usage && !m.reported ? { callsWithoutUsage: m.no_usage } : {}) },
    });
  }
  // Search and chat, from the charges the provider reported call by call. A call it priced nowhere reads unknown.
  for (const p of await all(c, `select provider, kind, purpose, coalesce(model_id, 'unnamed') as model_id, cost_usd is not null as reported, sum(cost_usd) as usd, count(*)::int as calls, count(*) filter (where not ok)::int as failed from ov.provider_charges where at > $1 and at <= $2 group by 1, 2, 3, 4, 5 order by 1, 2, 3, 4, 5`, [start, end])) {
    rows.push({
      provider: `${p.kind}:${p.model_id}`, category: p.kind === "search" ? "search" : p.kind === "chat" ? "model" : "other", amount: p.reported ? Math.round(Number(p.usd) * 100) : null, basis: p.reported ? "provider_report" : "estimate", jobClass: null,
      usage: { purpose: p.purpose, billedBy: p.provider, calls: p.calls, failed: p.failed, ...(p.reported ? { usd: Number(p.usd) } : {}) },
    });
  }
  return rows;
}

export const costCollectHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const env = envClass(deps);
  // Prepaid balances are read before the transaction (provider calls never hold a database transaction open).
  const balances = await readBalances(deps);
  return ctx.tx("ov_app", async (c) => {
    // One collection at a time: two that ran together would read the same last period and count the same calls twice.
    await c.query(`select pg_advisory_xact_lock(hashtext('ov.cost_collect'))`);
    const choices = await loadChoices(c);
    const runway = await watchBalances(c, deps, balances.readings, choices, now, env);
    if (balances.unreadable.length) deps.log("balance.unreadable", { providers: balances.unreadable.map((u) => u.provider) });
    // Usage is counted by when it happened (a send's submitted_at, a run's finish), and other jobs write those rows in
    // their own transactions, which can commit after this one reads. A period therefore closes one job lease ago:
    // every job that could still write into it has committed or lost its lease (writes are fenced by the lease), so a
    // send made as a period closed is counted in the next one instead of in neither.
    const lease = numOrNull(choices, "jobs.lease_seconds", [], now, env);
    const end = lease === null ? now : new Date(now.getTime() - lease * 1000);
    // Every row this collector writes names its period, whatever its basis; the first period starts with the first
    // billed call, so qualification that ran before the first collection is counted too.
    const last = await one(c, `select max(period_end) as at from ov.costs where category in ('model', 'search', 'workflow', 'render', 'api')`);
    const first = last?.at ? null : await one(c, `select least((select min(created_at) from ov.role_runs), (select min(at) from ov.provider_charges)) as at`);
    const start = last?.at ? new Date(last.at) : new Date(Math.min(end.getTime() - DAY, first?.at ? new Date(first.at).getTime() - 1 : Infinity));
    if (end.getTime() - start.getTime() < HOUR) return { kind: "done" as const, result: { skipped: "period too short", runway } };
    const rates = ((await one(c, `select value from ov.settings where key = 'cost.rates'`))?.value ?? {}) as CostRates;
    const rows: CostRow[] = [];
    rows.push(...(await aiUsageRows(c, start, end, rates)));
    // Durable job events and rendering, by job class.
    const usage = await all(c, `select j.class, coalesce(sum((r.usage->>'events')::numeric), 0) as events, coalesce(sum((r.usage->>'renderSeconds')::numeric), 0) as render, coalesce(sum((r.usage->>'providerCalls')::numeric), 0) as calls, count(*)::int as runs, count(*) filter (where r.executor = 'durable')::int as durable from ov.job_runs r join ov.jobs j on j.id = r.job_id where r.finished_at > $1 and r.finished_at <= $2 group by j.class`, [start, end]);
    for (const u of usage) {
      const ev = Number(u.events);
      const rs = Number(u.render);
      const wf = rates.workflowPerThousandEventsMinor;
      const rr = rates.renderPerCpuHourMinor;
      // A durable run's billed events are written by the workflow runtime around the step, partly after it returns, so
      // the job cannot count them itself. They come from the events per durable run measured in the host's own usage
      // report and recorded with its source; without that record the amount stays unknown, never zero. In-process runs
      // (tests, simulation) bill no events.
      const events = durableEvents(ev, u.durable, rates);
      rows.push({
        provider: "workflow", category: "workflow", amount: wf && events !== null ? Math.round((events / 1000) * wf.value) : null,
        usage: { events, runs: u.runs, durableRuns: u.durable, providerCalls: Number(u.calls), ...(events === null ? { note: "no measured events per durable run recorded (cost.rates.workflowEventsPerDurableRun)" } : {}) },
        jobClass: u.class,
      });
      if (rs > 0) rows.push({ provider: "render", category: "render", amount: rr ? Math.round((rs / 3600) * rr.value) : null, usage: { renderSeconds: rs }, jobClass: u.class });
    }
    // Provider calls priced per operation (sends counted from the outbox).
    for (const o of await all(c, `select operation, count(*)::int as n from ov.actions where submitted_at > $1 and submitted_at <= $2 group by operation`, [start, end])) {
      const r = rates.operations?.[o.operation];
      rows.push({ provider: o.operation.split(".")[0]!, category: "api", amount: r ? Math.round(r.perCallMinor * o.n) : null, usage: { operation: o.operation, calls: o.n }, jobClass: "dispatch" });
    }
    for (const r of rows) {
      await c.query(`insert into ov.costs (provider, category, amount_minor, usage, period_start, period_end, basis, job_class) values ($1, $2, $3, $4, $5, $6, $8, $7)`, [r.provider, r.category, r.amount, r.usage, start, end, r.jobClass, r.basis ?? "estimate"]);
    }
    // Usage guard: compare each job class's events and calls with its own prior daily range.
    const factor = numOrNull(choices, "alerts.usage_outlier_factor", [], now, env);
    const isolated: string[] = [];
    if (factor !== null) {
      for (const u of usage) {
        const hist = await all(c, `select coalesce((usage->>'events')::numeric, (usage->>'runs')::numeric, 0) + coalesce((usage->>'providerCalls')::numeric, 0) as v from ov.costs where category = 'workflow' and job_class = $1 and period_end <= $2 and period_end > $3 order by period_end`, [u.class, start, new Date(start.getTime() - 28 * DAY)]);
        if (hist.length < 7) continue; // no measured range yet
        const vals = hist.map((h) => Number(h.v)).sort((a, b) => a - b);
        const p99 = vals[Math.min(vals.length - 1, Math.floor(0.99 * vals.length))]!;
        // The same measure as the history: events where known, otherwise runs, plus provider calls.
        const ev2 = durableEvents(Number(u.events), u.durable, rates);
        const current = (ev2 ?? u.runs) + Number(u.calls);
        if (p99 > 0 && current > factor * p99) {
          const ins = await one(c, `insert into ov.job_class_isolation (job_class, isolated_at, reason) values ($1, $2, $3)
             on conflict (job_class) do update set isolated_at = excluded.isolated_at, reason = excluded.reason, released_at = null, released_by = null
             where ov.job_class_isolation.released_at is not null returning job_class`, [u.class, now, `usage ${current} > ${factor} × p99 ${p99}`]);
          if (ins) {
            isolated.push(u.class);
            await openException(c, { kind: "usage_outlier", scope: `job_class:${u.class}`, summary: `Job class ${u.class} used ${current} events and calls in the last period, more than ${factor} times its own measured p99 (${p99}). It is isolated; everything else continues.`, tried: ["compared with the trailing 28 days of its own usage"], ifNoAnswer: "The job class stays isolated; other work continues.", smallestFix: "An operator inspects the job class and releases it from the dashboard." });
          }
        }
      }
    }
    return { kind: "done" as const, result: { rows: rows.length, unknownAmounts: rows.filter((r) => r.amount === null).length, isolated, runway } };
  });
};

// ---------------------------------------------------------------------------------------------
// Alerts: the database monitor posts alerts directly; this job is the application-side delivery path for the
// same outbox. Each alert is retried until the destination confirms receipt. The destination URL comes from the
// vault and is never logged.
// ---------------------------------------------------------------------------------------------

export const alertDeliverHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const env = envClass(deps);
  const pending = await ctx.tx("ov_app", (c) => all(c, `select o.*, d.secret_ref from ov.alert_outbox o join ov.alert_destinations d on d.id = o.destination where o.state in ('pending', 'sent', 'failed') and o.next_attempt_at <= $1 and d.active order by o.created_at limit 50`, [now]));
  const choices = await ctx.tx("ov_app", (c) => loadChoices(c));
  const base = numOrNull(choices, "jobs.retry_base_seconds", ["job_class:alert_deliver"], now, env);
  const cap = numOrNull(choices, "jobs.retry_cap_seconds", ["job_class:alert_deliver"], now, env);
  let confirmed = 0;
  for (const a of pending) {
    const url = await deps.providerCtx.credential(`alert:${a.destination}`);
    let ok = false;
    let detail = "no destination URL in the vault";
    if (url) {
      ctx.usage.providerCalls++;
      // The shape this receiver accepts, from the same function the database's own post uses (0051).
      const body = (await ctx.tx("ov_app", (c) => one<{ body: unknown }>(c, `select ov.alert_body($1, $2, $3) as body`, [url, a.id, a.payload])))!.body;
      try {
        const res = await deps.providerCtx.fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        ok = res.status >= 200 && res.status < 300;
        detail = `HTTP ${res.status}`;
      } catch (e) {
        detail = (e as Error).name;
      }
    }
    await ctx.tx("ov_app", (c) =>
      ok
        ? c.query(`update ov.alert_outbox set state = 'confirmed', confirmed_at = $2, confirmation = $3, attempts = attempts + 1 where id = $1`, [a.id, now, detail])
        : c.query(`update ov.alert_outbox set state = 'failed', attempts = attempts + 1, confirmation = $3, next_attempt_at = $2 where id = $1`, [a.id, base === null || cap === null ? now : new Date(now.getTime() + backoffSeconds(a.attempts, base, cap, deps.random) * 1000), detail]),
    );
    if (ok) confirmed++;
  }
  return { kind: "done", result: { attempted: pending.length, confirmed } };
};

export type { pg };
