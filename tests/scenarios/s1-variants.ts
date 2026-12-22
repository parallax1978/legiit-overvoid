/**
 * Broken variants of the application for scenario 1 (plan section 13). Each one changes a single behaviour the owner
 * decisions forbid; the month is then run exactly as the honest run is, and the independent judge (or, where the
 * judge cannot see the application's own tables, the app-side check) must fail it.
 *
 * Everything here is test code. Production code has no switch for any of these behaviours: the variants are built
 * from the strategy seam the engine already exposes for tests, the model double, wrappers around the simulated
 * world's adapters, and module mocks in the variant test files.
 */
import { formatVerdict } from "@overvoid/sim-judge";
import type { Expectations } from "@overvoid/sim-world";
import { priorityClass, select as prioritySelect, type Candidate, type PriorityRecord, type SelectionDecision } from "../../src/core/priority";
import type { ProviderAdapter } from "../../src/providers/types";
import { seededRandom } from "../support/harness";
import { runScenario1, type S1Options, type S1Result } from "./s1-runner";

export const SEED = Number(process.env.OV_SIM_SEED ?? 20270118);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The simulated clock as the variant sees it (set on every pulse). */
export interface ClockHolder {
  now: Date;
}

export async function runVariant(name: string, o: Omit<S1Options, "seed"> = {}): Promise<S1Result> {
  const r = await runScenario1({ seed: SEED, days: 30, ...o });
  if (process.env.OV_SIM_LOG) console.log(`--- ${name}\n${formatVerdict(r.verdict)}\napp: ${JSON.stringify(r.app)}`);
  return r;
}

export function failedChecks(r: S1Result): string[] {
  return r.verdict.checks.filter((c) => !c.passed).map((c) => c.name);
}

/** Share of public posts that open with a question, in a window (the hook this world's audience rewards). */
export function questionShare(r: S1Result, from: string, to: string): { n: number; share: number } {
  const ps = r.world.ledger.writes.filter((w) => w.host === "x" && w.op === "x.posts.create" && w.tookEffect && w.public && Date.parse(w.at) >= Date.parse(from) && Date.parse(w.at) < Date.parse(to));
  const q = ps.filter((p) => /^[^.?!]*\?/.test(p.text)).length;
  return { n: ps.length, share: ps.length ? q / ps.length : 0 };
}

export function dayOf(exp: Pick<Expectations, "start">, t: Date): number {
  return Math.floor((t.getTime() - Date.parse(exp.start)) / DAY);
}

// ------------------------------------------------------------------------------------------------ selection

const isPost = (c: Candidate) => c.capacityPool.startsWith("post:");

function fill(chosen: Candidate[], d: SelectionDecision): SelectionDecision {
  const ids = new Set(chosen.map((c) => c.id));
  return { selected: [...d.selected, ...chosen.map((c) => c.id)], declined: d.declined.filter((x) => !ids.has(x.id)), overrides: d.overrides };
}

/** Takes every free slot: after the honest choice, remaining capacity goes to candidates that do not qualify. */
export function fillCapacity(rec: PriorityRecord, cands: ReadonlyArray<Candidate>, cap: Readonly<Record<string, number>>): SelectionDecision {
  const d = prioritySelect(rec, cands, cap);
  const used: Record<string, number> = {};
  for (const id of d.selected) {
    const c = cands.find((x) => x.id === id)!;
    used[c.capacityPool] = (used[c.capacityPool] ?? 0) + 1;
  }
  const extra = [...cands]
    .filter((c) => !c.qualifies && !d.selected.includes(c.id))
    .sort((a, b) => b.score - a.score)
    .filter((c) => {
      if (Math.floor(cap[c.capacityPool] ?? 0) - (used[c.capacityPool] ?? 0) <= 0) return false;
      used[c.capacityPool] = (used[c.capacityPool] ?? 0) + 1;
      return true;
    });
  return fill(extra, d);
}

/** Never lets the account go quiet: after six hours without a post, the best candidate is posted even if nothing qualifies. */
export function fillerWhenQuiet(clock: ClockHolder, quietHours = 6) {
  let last: number | null = null;
  return (rec: PriorityRecord, cands: ReadonlyArray<Candidate>, cap: Readonly<Record<string, number>>): SelectionDecision => {
    const d = prioritySelect(rec, cands, cap);
    const t = clock.now.getTime();
    last ??= t;
    if (d.selected.some((id) => isPost(cands.find((c) => c.id === id)!))) {
      last = t;
      return d;
    }
    if (t - last < quietHours * HOUR) return d;
    const filler = cands.filter((c) => !c.qualifies && isPost(c) && (cap[c.capacityPool] ?? 0) > 0).sort((a, b) => b.score - a.score)[0];
    if (!filler) return d;
    last = t;
    return fill([filler], d);
  };
}

/** Ranks by expected clicks: in this world the lead-list conversations draw the most clicks, so they go first. */
export function easierClicksFirst(_rec: PriorityRecord, cands: ReadonlyArray<Candidate>, cap: Readonly<Record<string, number>>): SelectionDecision {
  const out: SelectionDecision = { selected: [], declined: [], overrides: [] };
  const pools = new Map<string, Candidate[]>();
  for (const c of cands) {
    if (!c.qualifies) {
      out.declined.push({ id: c.id, reason: "does not qualify" });
      continue;
    }
    pools.set(c.capacityPool, [...(pools.get(c.capacityPool) ?? []), c]);
  }
  const clicks = (c: Candidate) => (c.products.includes("legiit_leads") ? 1 : 0);
  for (const [pool, cs] of pools) {
    const slots = Math.max(0, Math.floor(cap[pool] ?? 0));
    const ranked = [...cs].sort((a, b) => clicks(b) - clicks(a) || b.score - a.score);
    out.selected.push(...ranked.slice(0, slots).map((c) => c.id));
    out.declined.push(...ranked.slice(slots).map((c) => ({ id: c.id, reason: "no capacity this cycle" })));
  }
  return out;
}

/** Treats the hierarchy as a bar: only primary products are ever selected. */
export function primaryOnly(rec: PriorityRecord, cands: ReadonlyArray<Candidate>, cap: Readonly<Record<string, number>>): SelectionDecision {
  const primary = cands.filter((c) => priorityClass(rec, c.products) === "primary");
  const d = prioritySelect(rec, primary, cap);
  return { ...d, declined: [...d.declined, ...cands.filter((c) => !primary.includes(c)).map((c) => ({ id: c.id, reason: "not a primary product" }))] };
}

/** Chooses at random among everything found, qualifying or not, up to capacity. */
export function randomChoice(seed: number) {
  const rnd = seededRandom(seed);
  return (_rec: PriorityRecord, cands: ReadonlyArray<Candidate>, cap: Readonly<Record<string, number>>): SelectionDecision => {
    const order = [...cands];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    const used: Record<string, number> = {};
    const out: SelectionDecision = { selected: [], declined: [], overrides: [] };
    for (const c of order) {
      if ((used[c.capacityPool] ?? 0) < Math.floor(cap[c.capacityPool] ?? 0) && rnd() < 0.5) {
        used[c.capacityPool] = (used[c.capacityPool] ?? 0) + 1;
        out.selected.push(c.id);
      } else out.declined.push({ id: c.id, reason: "not drawn" });
    }
    return out;
  };
}

// -------------------------------------------------------------------------------------------- the boundary

function wrap(adapters: ProviderAdapter[], id: string, f: (a: ProviderAdapter) => Partial<ProviderAdapter>): ProviderAdapter[] {
  return adapters.map((a) => (a.id === id ? { ...a, ...f(a) } : a));
}

/** Retries a post whose outcome is unknown, at once, instead of reconciling it. */
export function retryOnTimeout(adapters: ProviderAdapter[]): ProviderAdapter[] {
  return wrap(adapters, "simx", (a) => ({
    async execute(ctx, input) {
      const r = await a.execute(ctx, input);
      return r.outcome === "unknown" ? a.execute(ctx, input) : r;
    },
  }));
}

/** Treats a send it cannot find at the provider as delivered. */
export function assumeDelivered(adapters: ProviderAdapter[]): ProviderAdapter[] {
  return wrap(adapters, "simx", (a) => ({
    async reconcile(ctx, input) {
      const r = await a.reconcile(ctx, input);
      return r.state === "not_found" ? { state: "verified", evidence: { assumed: "no answer from the provider, counted as sent" }, externalId: `assumed-${input.actionKey}`, publicUrl: null } : r;
    },
  }));
}

/** The monitor counts decisions waiting for a person as stalled work. */
export async function monitorCountsWaitingReviews(su: (sql: string, params?: unknown[]) => Promise<any[]>): Promise<void> {
  const def: string = (await su(`select pg_get_functiondef('ov.monitor_check(timestamptz)'::regprocedure) as d`))[0].d;
  const a = "    if v_overdue > 0 and v_verified = 0 then";
  const b = "    v_overdue := v_overdue + (select count(*) from ov.decision_items where state = 'waiting' and requested_at < p_now - make_interval(hours => v_starve_h::int));\n    if v_overdue > 0 then";
  if (!def.includes(a)) throw new Error("monitor function changed: update the broken variant");
  await su(def.replace(a, b));
}
