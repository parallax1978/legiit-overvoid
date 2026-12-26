/**
 * The marketing plan (the strategy) and its campaigns, for the Strategy screen, the Overview briefing and Ask Overvoid.
 * Read-only: the strategy job writes these records; a person decides a plan and its campaigns (strategy-write.ts).
 *
 * A plan waits for the owner (D-103). The plan in use is the newest version he approved; a newer version that waits
 * changes nothing until he approves it.
 */
import type pg from "pg";
import { all, one } from "../../db/pool";
import type { CampaignProposal, StrategyBody } from "../../roles/specs";
import type { CampaignInputs, StrategyInputs } from "../../engine/pipeline/strategy-types";
import { campaignWording, citedText, type CitedItem, type CitedRefs } from "./cited";
import { creditRefused, pieceWait, type ModelWait } from "./work-blockers";

export interface ModelUse {
  /** The model that was asked, and the one that answered when the provider reported it. */
  modelId: string;
  servedModelId: string | null;
  /** Reasoning effort asked for, when one was. */
  effort: string | null;
  /** Another model was preferred for this work and this one stood in: the preferred model and why. */
  fallbackFor: string | null;
  fallbackWhy: string | null;
  costUsd: number | null;
  at: string;
}

export type PlanState = "waiting" | "approved" | "rejected" | "replaced";

export interface StrategyView {
  id: string;
  version: number;
  body: StrategyBody;
  inputs: StrategyInputs;
  reason: string;
  createdAt: string;
  model: ModelUse | null;
  state: PlanState;
  /** The plan Overvoid works from: the newest approved version. */
  inUse: boolean;
  /** Who decided it and when. A plan written before plans waited is approved with no name: nobody was asked. */
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  /** Keys of the campaigns it proposes that the owner left out. */
  leftOut: string[];
  /** Set when a person changed its wording. */
  edited: { by: string | null; at: string } | null;
}

export interface CampaignAsset {
  assetKey: string;
  opportunityId: string;
  opportunityState: string;
  /** Why the piece was not written, when it was not. */
  held: string | null;
  workOrderId: string | null;
  workOrderState: string | null;
  channel: string | null;
  form: string | null;
  title: string | null;
  text: string | null;
  /** The editor's verdict on the latest version, as produce records it. */
  editor: Record<string, unknown> | null;
  versions: number;
}

export interface CampaignView {
  id: string;
  key: string;
  product: string;
  title: string;
  state: "proposed" | "ready" | "approved" | "declined" | "closed";
  /** The plan (strategy) it came from. */
  strategyId: string | null;
  seed: { key: string; product: string; themeId: string; title: string; whyNow: string };
  proposal: CampaignProposal | null;
  inputs: CampaignInputs | null;
  /**
   * The campaign as a reader is shown it, under one numbering: the plan in words, what it cites, and why the strategy
   * proposed it. A plan numbers what it cites on its own, so the strategy's reason is read in the plan's numbering here
   * ("statement 1"), while `seed.whyNow` keeps the strategy's ("statement 7") for the Strategy screen.
   */
  wording: { plan: CampaignProposal | null; cited: CitedItem[]; reason: string };
  strategyVersion: number | null;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
  updatedAt: string;
  model: ModelUse | null;
  /**
   * For a campaign whose plan is not written: what its planning job waits for, when it waits. `credit` when the
   * provider refuses for want of credit (the credit blocker has the whole answer); otherwise `reason` is the job's
   * own clause, read after "It is waiting:". Null while the plan is being written, and once it is.
   */
  planWait: { credit: boolean; reason: string; nextTryAt: string | null } | null;
  /**
   * For a campaign whose plan is written and which is not yet up for a decision, because its pieces are not all
   * written: `wait` is why they are not being written now, when a model's test stands in the way, and null while they
   * are being written. Null for every other campaign.
   */
  pieces: { wait: ModelWait["why"] | null } | null;
}

const iso = (v: unknown) => new Date(v as string).toISOString();

async function modelUse(c: pg.PoolClient, runId: string | null): Promise<ModelUse | null> {
  if (!runId) return null;
  const r = await one(c, `select model_id, served_model_id, selection, cost_usd, created_at from ov.role_runs where id = $1`, [runId]);
  if (!r) return null;
  const sel = (r.selection ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  return { modelId: String(r.model_id), servedModelId: str(r.served_model_id), effort: str(sel.effort), fallbackFor: str(sel.fallbackFor), fallbackWhy: str(sel.fallbackWhy), costUsd: r.cost_usd === null ? null : Number(r.cost_usd), at: iso(r.created_at) };
}

const strategyOf = async (c: pg.PoolClient, r: Record<string, any>): Promise<StrategyView> => ({
  id: String(r.id), version: Number(r.version), body: r.body as StrategyBody, inputs: (r.inputs ?? {}) as StrategyInputs, reason: String(r.reason ?? ""), createdAt: iso(r.created_at), model: await modelUse(c, r.role_run_id),
  state: r.state as PlanState, inUse: r.in_use === true, decidedBy: r.decided_by_name ?? null, decidedAt: r.decided_at ? iso(r.decided_at) : null, decisionNote: r.decision_note ?? null,
  leftOut: Array.isArray(r.left_out) ? r.left_out.map(String) : [], edited: r.edited_at ? { by: r.edited_by_name ?? null, at: iso(r.edited_at) } : null,
});
const STRATEGY_SQL = `select s.*, (select display_name from ov.users u where u.id = s.decided_by) as decided_by_name, (select display_name from ov.users u where u.id = s.edited_by) as edited_by_name,
       s.id = (select id from ov.strategies where state = 'approved' order by version desc limit 1) as in_use
  from ov.strategies s`;

/** The plan in use (the newest approved version), or null when none is. */
export async function currentStrategy(c: pg.PoolClient): Promise<StrategyView | null> {
  const r = await one(c, `${STRATEGY_SQL} where s.state = 'approved' order by s.version desc limit 1`);
  return r ? strategyOf(c, r) : null;
}

/** The newest version when it still waits for the owner, or null. */
export async function waitingStrategy(c: pg.PoolClient): Promise<StrategyView | null> {
  const r = await one(c, `${STRATEGY_SQL} order by s.version desc limit 1`);
  return r && r.state === "waiting" ? strategyOf(c, r) : null;
}

/** One version, or the newest written when no version is named. */
export async function strategyVersion(c: pg.PoolClient, version?: number | null): Promise<StrategyView | null> {
  const r = version ? await one(c, `${STRATEGY_SQL} where s.version = $1`, [version]) : await one(c, `${STRATEGY_SQL} order by s.version desc limit 1`);
  return r ? strategyOf(c, r) : null;
}

/** Earlier versions, newest first: what changed and when. */
export async function strategyHistory(c: pg.PoolClient, limit = 12): Promise<Array<{ version: number; createdAt: string; reason: string; changed: string; summary: string; state: PlanState }>> {
  const rows = await all(
    c,
    `select version, state, created_at, reason, body->>'changed' as changed, body->>'summary' as summary, inputs->'evidence' as evidence, inputs->'search' as search, inputs->'facts' as facts from ov.strategies order by version desc limit $1`,
    [limit],
  );
  // Each version cites what that version was given: its sentences are put into a reader's words from its own record.
  return rows.map((r) => {
    const refs: CitedRefs = { evidence: r.evidence ?? [], search: r.search ?? [], facts: r.facts ?? [] };
    return { version: Number(r.version), state: r.state as PlanState, createdAt: iso(r.created_at), reason: String(r.reason ?? ""), changed: citedText(String(r.changed ?? ""), refs), summary: citedText(String(r.summary ?? ""), refs) };
  });
}

/** What each of these strategies was given to cite, by the strategy's id: the statements, search figures and facts stored beside it. */
export async function strategyRefs(c: pg.PoolClient, ids: ReadonlyArray<string | null | undefined>): Promise<Map<string, CitedRefs>> {
  const wanted = [...new Set(ids.filter((x): x is string => typeof x === "string" && x !== ""))];
  if (!wanted.length) return new Map();
  const rows = await all(c, `select id, inputs->'evidence' as evidence, inputs->'search' as search, inputs->'facts' as facts from ov.strategies where id = any($1::uuid[])`, [wanted]);
  return new Map(rows.map((r) => [String(r.id), { evidence: r.evidence ?? [], search: r.search ?? [], facts: r.facts ?? [] } as CitedRefs]));
}

/**
 * A campaign as stored. Why the strategy proposed it is the strategy's own sentence and cites by the strategy's ids:
 * it is given in a reader's words ("statement 7"), from what was stored beside that strategy.
 */
/** A plan that can be shown: the same test the campaign's page makes. */
const planned = (r: Record<string, any>): boolean => Boolean(r.proposal && typeof r.proposal === "object" && r.proposal.research && r.proposal.opportunity);
/** Planned and still proposed: its pieces are being written, or wait to be. */
const preparing = (r: Record<string, any>): boolean => r.state === "proposed" && planned(r);

const campaignOf = async (c: pg.PoolClient, r: Record<string, any>, refs: Map<string, CitedRefs>, waits: Map<string, CampaignView["planWait"]> = new Map(), pieces: ModelWait | null = null): Promise<CampaignView> => ({
  planWait: waits.get(String(r.id)) ?? null,
  pieces: preparing(r) ? { wait: pieces?.why ?? null } : null,
  id: String(r.id), key: String(r.key), product: String(r.product), title: String(r.title), state: r.state, strategyId: r.strategy_id ? String(r.strategy_id) : null,
  seed: r.seed && typeof r.seed.whyNow === "string" ? { ...r.seed, whyNow: citedText(r.seed.whyNow, refs.get(String(r.strategy_id)) ?? {}) } : r.seed,
  wording: campaignWording(
    planned(r) ? (r.proposal as CampaignProposal) : null,
    { evidence: r.inputs?.evidence ?? [], search: r.inputs?.search ?? [], facts: r.inputs?.facts ?? [] },
    { given: typeof r.inputs?.reason === "string" ? r.inputs.reason : null, raw: typeof r.seed?.whyNow === "string" ? r.seed.whyNow : null, refs: refs.get(String(r.strategy_id)) ?? null },
  ),
  proposal: (r.proposal ?? null) as CampaignProposal | null,
  inputs: (r.inputs ?? null) as CampaignInputs | null, strategyVersion: r.strategy_version === null || r.strategy_version === undefined ? null : Number(r.strategy_version),
  decidedBy: r.decided_by_name ?? null, decidedAt: r.decided_at ? iso(r.decided_at) : null, decisionNote: r.decision_note ?? null, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), model: await modelUse(c, r.role_run_id),
});
const CAMPAIGN_SQL = `select k.*, (select version from ov.strategies s where s.id = k.strategy_id) as strategy_version, (select display_name from ov.users u where u.id = k.decided_by) as decided_by_name from ov.campaigns k`;

/** Every campaign, the ones still open first, newest first. */
export async function campaignList(c: pg.PoolClient): Promise<CampaignView[]> {
  const rows = await all(c, `${CAMPAIGN_SQL} order by (k.state in ('proposed', 'ready')) desc, k.created_at desc limit 50`);
  const refs = await strategyRefs(c, rows.map((r) => r.strategy_id as string | null));
  const waits = await planWaits(c, rows);
  const pieces = rows.some(preparing) ? await pieceWait(c) : null;
  return Promise.all(rows.map((r) => campaignOf(c, r, refs, waits, pieces)));
}

/**
 * What the planning of each not yet planned campaign waits for, by campaign id, from its planning job. A job that is
 * queued or running is not waiting: the plan is being written.
 */
async function planWaits(c: pg.PoolClient, rows: ReadonlyArray<Record<string, any>>): Promise<Map<string, CampaignView["planWait"]>> {
  const planless = rows.filter((r) => r.state === "proposed" && !r.proposal?.research).map((r) => String(r.id));
  if (!planless.length) return new Map();
  const jobs = await all<{ id: string; wake_condition: string | null; defer_reason: string | null; due_at: Date }>(
    c,
    `select payload->>'campaignId' as id, wake_condition, defer_reason, due_at from ov.jobs
      where class = 'campaign_plan' and state = 'deferred' and payload->>'campaignId' = any($1) and not (payload ? 'check') and not (payload ? 'closed')
      order by due_at`,
    [planless],
  );
  if (!jobs.length) return new Map();
  const credit = (await creditRefused(c)).includes("campaign plans");
  return new Map(jobs.map((j) => [String(j.id), { credit: credit && j.wake_condition === "provider", reason: String(j.defer_reason ?? ""), nextTryAt: j.due_at ? iso(j.due_at) : null }]));
}

/** One campaign with the pieces written for it, in the order its proposal lists them. */
/**
 * One campaign with its pieces. `writingWaits` says why a piece that waits to be written (its work order is queued and
 * nothing is written) is not being written now, when that is so: a kind of model work on its way has no tested model
 * (its test is under way, stopped for credit, or ended in a problem). Null when nothing stands in the way, or no piece
 * is waiting: a piece a writing job has taken up is being written, and one that is written or set aside waits for
 * nothing.
 */
export async function campaignDetail(c: pg.PoolClient, key: string): Promise<{ campaign: CampaignView; assets: CampaignAsset[]; writingWaits: ModelWait | null } | null> {
  const r = await one(c, `${CAMPAIGN_SQL} where k.key = $1`, [key]);
  if (!r) return null;
  // Why a piece cannot be written now, when a model's test stands in the way: read once, for the campaign's own state
  // line and for each piece that waits.
  const wait = await pieceWait(c);
  const campaign = await campaignOf(c, r, await strategyRefs(c, [r.strategy_id as string | null]), await planWaits(c, [r]), wait);
  const rows = await all(
    c,
    `select o.id as opportunity_id, o.state as opportunity_state, o.meta->>'assetKey' as asset_key, o.decision->>'reason' as held,
            w.id as work_order_id, w.state as work_order_state, w.channel, w.form, w.meta->>'retired' as retired,
            v.content, v.quality, (select count(*)::int from ov.asset_versions x where x.asset_id = v.asset_id) as versions
       from ov.opportunities o
       left join lateral (select * from ov.work_orders w where w.opportunity_id = o.id order by w.created_at desc limit 1) w on true
       left join lateral (select av.* from ov.assets a join ov.asset_versions av on av.asset_id = a.id where a.work_order_id = w.id order by av.version desc limit 1) v on true
      where o.meta->>'campaignId' = $1
      order by o.created_at`,
    [campaign.id],
  );
  const order = new Map((campaign.proposal?.assets ?? []).map((a, i) => [a.key, i]));
  const assets: CampaignAsset[] = rows
    .map((x) => ({
      assetKey: String(x.asset_key ?? ""), opportunityId: String(x.opportunity_id), opportunityState: String(x.opportunity_state), held: (x.retired as string | null) ?? (x.work_order_id ? null : ((x.held as string | null) ?? null)),
      workOrderId: x.work_order_id ?? null, workOrderState: x.work_order_state ?? null, channel: x.channel ?? null, form: x.form ?? null,
      title: (x.content?.title as string | null) ?? null, text: (x.content?.text as string | null) ?? null, editor: (x.quality?.editor as Record<string, unknown> | null) ?? null, versions: Number(x.versions ?? 0),
    }))
    .sort((a, b) => (order.get(a.assetKey) ?? 99) - (order.get(b.assetKey) ?? 99));
  const waiting = assets.some((a) => a.workOrderState === "queued" && !a.held && !a.text?.trim());
  return { campaign, assets, writingWaits: waiting ? wait : null };
}
