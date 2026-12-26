/**
 * A small world for the strategy and campaign tests: verified facts and healthy buyer pages for three products, and
 * buyer statements as discovery stores them. Fixtures only (the emulators' world): nothing here is a statement about
 * the real products.
 */
import type { Harness } from "./harness";
import { coreHandlers } from "../../src/engine/handlers";
import { EVIDENCE_RULE } from "../../src/families/evidence";
import { runJob } from "../../src/engine/runner";

export const FACTS: ReadonlyArray<{ key: string; statement: string; url: string; product?: string }> = [
  { key: "claim.marketplace", statement: "The Legiit marketplace is where business owners buy SEO, content and design work from vetted freelancers, one service at a time.", url: "https://legiit.com/about" },
  { key: "claim.marketplace-ordering", statement: "Buyers see the price and the delivery time before they order. There is no retainer and no contract.", url: "https://legiit.com/about" },
  { key: "claim.command-center", statement: "Command Center reads a business's website and recommends what to do next.", url: "https://cc.legiit.com/" },
  { key: "claim.command-center-trial", statement: "Command Center is free to try for 7 days.", url: "https://cc.legiit.com/" },
  { key: "claim.legiit-leads", statement: "Legiit Leads is a lead generation tool for agencies that sell SEO services to local businesses.", url: "https://legiit.com/about" },
];

export const PAGES: ReadonlyArray<{ url: string; product: string; group: string }> = [
  { url: "https://legiit.com/marketplace", product: "marketplace", group: "legiit_com" },
  { url: "https://legiit.com/command-center/start", product: "command_center", group: "legiit_com" },
  { url: "https://legiitleads.com", product: "legiit_leads", group: "legiit_leads" },
];

/** Verified facts and healthy buyer pages, as the fact check and the destination directory leave them. */
export async function seedKnowledge(h: Harness, facts: typeof FACTS = FACTS): Promise<void> {
  const at = h.clock.now();
  for (const f of facts) {
    await h.su(`insert into ov.facts (key, value, status, sources, verified_at) values ($1, $2, 'verified', $3, $4) on conflict (key) do update set value = excluded.value, status = 'verified'`, [
      f.key, JSON.stringify({ statement: f.statement, excerpt: f.statement, source: f.url, ...(f.product ? { product: f.product } : {}) }), JSON.stringify([{ url: f.url, excerpt: f.statement, readAt: at.toISOString() }]), at,
    ]);
  }
  for (const p of PAGES) {
    await h.su(`insert into ov.destinations (url, destination_class, destination_group, product, status, last_rendered_at) values ($1, 'buyer', $2, $3, 'healthy', $4) on conflict (url) do update set status = 'healthy'`, [p.url, p.group, p.product, at]);
  }
}

let serial = 0;

/**
 * One buyer statement on record, read from a public page at the harness clock's time under the current evidence rule
 * (pass `meta.evidenceRule` to make one that still waits to be read again). Returns the finding's id.
 */
export async function buyerSays(h: Harness, product: string | null, quote: string, x: { signal?: string | null; who?: string; wants?: string; at?: Date; intent?: string; meta?: Record<string, unknown> } = {}): Promise<string> {
  const n = ++serial;
  const at = x.at ?? h.clock.now();
  await h.su(`insert into ov.sources (id, family, kind, config, active) values ('02-research-listening:web.demand', '02-research-listening', 'web.demand', '{}', false) on conflict (id) do nothing`);
  const meta = { buyerIntent: x.intent ?? "buyer", signal: x.signal === undefined ? "buying_request" : x.signal, who: x.who ?? "a shop owner", wants: x.wants ?? null, evidenceRule: EVIDENCE_RULE, ...x.meta };
  const rows = await h.su<{ id: string }>(
    `insert into ov.findings (signal_ids, source_id, family, kind, summary, quote, url, observed_at, products, evidence_strength, fresh_until, meta, dedupe_key, created_at)
     values ('{}', '02-research-listening:web.demand', '02-research-listening', 'demand', $1, $2, $3, $4, $5, 0.8, $6, $7, $8, $4) returning id`,
    [`A buyer asks: ${quote.slice(0, 80)}`, quote, `https://community.example/t/thread-${n}/${n}`, at, product ? [product] : [], new Date(at.getTime() + 14 * 86400_000), meta, `strategy-world-${n}`],
  );
  return rows[0]!.id;
}

/** Four marketplace buyers and two for Command Center, as discovery stores them. Returns the finding ids by product. */
export async function seedBuyers(h: Harness): Promise<Record<"marketplace" | "command_center", string[]>> {
  const ids = { marketplace: [] as string[], command_center: [] as string[] };
  for (const q of ["We need to hire someone to write product pages for our shop.", "Can anyone recommend a logo designer for a bakery?", "Looking to hire an SEO person for a dental practice.", "Who builds Shopify themes for small stores?"]) {
    ids.marketplace.push(await buyerSays(h, "marketplace", q, { wants: "someone to do the work for a fixed price" }));
  }
  for (const q of ["I run the business alone and have no idea what marketing to do next.", "I want a plan for my marketing without paying an agency a retainer."]) {
    ids.command_center.push(await buyerSays(h, "command_center", q, { signal: "problem", who: "a business owner doing everything alone", wants: "to be told the next step" }));
  }
  return ids;
}

export interface Ran {
  state: string;
  result: Record<string, any> | null;
  defer_reason: string | null;
  last_error: string | null;
  id: string;
}

/**
 * Put the newest plan to work as the engine did before a plan waited for the owner (D-103): in use with nobody's
 * approval on it, so its campaigns are prepared and still wait for a person. Returns what the plan set in motion.
 * The owner's own approval is `decidePlan` (tests/db/plan-approval.test.ts).
 */
export async function putToWork(h: Harness): Promise<Record<string, any>> {
  const [p] = await h.su<{ id: string; state: string }>(`select id, state from ov.strategies order by version desc limit 1`);
  if (!p || p.state !== "waiting") return {};
  await h.su(`update ov.strategies set state = 'approved' where id = $1`, [p.id]);
  const now = h.clock.now();
  const id = (
    await h.su<{ id: string }>(
      `insert into ov.jobs (key, class, payload, state, due_at, lease_no, lease_until, attempts, fairness_key, created_at, updated_at) values ($1, 'strategy', $2, 'running', $3, 1, $4, 1, 'strategy', $3, $3) returning id`,
      [`test:strategy:apply:${++serial}`, JSON.stringify({ apply: p.id }), now, new Date(now.getTime() + 600_000)],
    )
  )[0]!.id;
  await runJob(h.deps, coreHandlers, id, 1);
  const r = (await h.su<Ran>(`select id, state, result, defer_reason, last_error from ov.jobs where id = $1`, [id]))[0]!;
  if (r.state !== "succeeded" || !r.result?.applied) throw new Error(`the plan was not put to work: ${JSON.stringify(r)}`);
  const { applied: _applied, version: _version, ...set } = r.result;
  return set;
}

/**
 * Run one job of a class now, as the runner runs a claimed job, and return how it ended. A strategy job that stores a
 * version is followed by `putToWork`, and what that set in motion is added to its result, unless `waiting` is asked
 * for: most tests here are about what a plan in use does, not about its approval.
 */
export async function runNow(h: Harness, cls: string, payload: Record<string, unknown> = {}, opts: { waiting?: boolean } = {}): Promise<Ran> {
  const now = h.clock.now();
  const id = (
    await h.su<{ id: string }>(
      `insert into ov.jobs (key, class, payload, state, due_at, lease_no, lease_until, attempts, fairness_key, created_at, updated_at) values ($1, $2, $3, 'running', $4, 1, $5, 1, $2, $4, $4) returning id`,
      [`test:${cls}:${++serial}`, cls, JSON.stringify(payload), now, new Date(now.getTime() + 600_000)],
    )
  )[0]!.id;
  await runJob(h.deps, coreHandlers, id, 1);
  const r = (await h.su<Ran>(`select id, state, result, defer_reason, last_error from ov.jobs where id = $1`, [id]))[0]!;
  if (cls === "strategy" && !opts.waiting && r.state === "succeeded" && r.result?.waiting === true) r.result = { ...r.result, ...(await putToWork(h)) };
  return r;
}

/** Run the jobs of a class that are waiting and due, oldest first, and return how each ended. */
export async function runQueued(h: Harness, cls: string): Promise<Array<Ran & { payload: Record<string, any> }>> {
  const now = h.clock.now();
  const due = await h.su<{ id: string }>(`select id from ov.jobs where class = $1 and state in ('queued', 'deferred') and due_at <= $2 order by created_at, key`, [cls, now]);
  const out: Array<Ran & { payload: Record<string, any> }> = [];
  for (const j of due) {
    const lease = (await h.su<{ lease_no: number }>(`update ov.jobs set state = 'running', lease_no = lease_no + 1, lease_until = $2, attempts = attempts + 1 where id = $1 returning lease_no`, [j.id, new Date(now.getTime() + 600_000)]))[0]!.lease_no;
    await runJob(h.deps, coreHandlers, j.id, lease);
    const r = (await h.su<Ran & { payload: Record<string, any> }>(`select id, state, result, defer_reason, last_error, payload from ov.jobs where id = $1`, [j.id]))[0]!;
    if (cls === "strategy" && r.state === "succeeded" && r.result?.waiting === true) r.result = { ...r.result, ...(await putToWork(h)) };
    out.push(r);
  }
  return out;
}
