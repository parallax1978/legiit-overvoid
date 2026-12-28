/** The agents' records (migration 0072): runs, the strategy, each channel's plan, what was learned, messages and asks. */
import type pg from "pg";
import { all, one } from "../db/pool";
import { AGENT_CHANNELS, agentChannel, type AgentRole } from "./roles";

export interface AgentRun {
  id: string;
  role: AgentRole;
  channel: string | null;
  goal: string;
  why: string;
  parent_id: string | null;
  strategy_version: number | null;
  state: "queued" | "running" | "done" | "failed" | "stopped";
  session_id: string | null;
  nudges: number;
  evidence_class: string;
}

export const agentRun = (c: pg.PoolClient, id: string) => one<AgentRun>(c, `select * from ov.agent_runs where id = $1`, [id]);

export interface NewRun {
  role: AgentRole;
  channel?: string | null;
  goal: string;
  why?: string;
  parentId?: string | null;
  strategyVersion?: number | null;
}

/** Queues a run. A lead that is already queued or at work is not queued twice; a worker always is. */
export async function queueRun(c: pg.PoolClient, r: NewRun, now: Date, evidenceClass: string): Promise<string | null> {
  const row = await one<{ id: string }>(
    c,
    `insert into ov.agent_runs (role, channel, goal, why, parent_id, strategy_version, created_at, evidence_class) values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (role, coalesce(channel, '')) where role <> 'worker' and state in ('queued', 'running') do nothing returning id`,
    [r.role, r.channel ?? null, r.goal, r.why ?? "", r.parentId ?? null, r.strategyVersion ?? null, now, evidenceClass],
  );
  return row?.id ?? null;
}

export interface Bet {
  key: string;
  name: string;
  who: string;
  reach: string;
  whyCare: string;
  whyLegiit: string;
  spreads: string;
  lasts: string;
  channels: Array<{ channel: string; job: string }>;
  measure: string;
}
export interface TurnedDown {
  idea: string;
  why: string;
}
export interface Strategy {
  version: number;
  created_at: string;
  summary: string;
  why: string;
  bets: Bet[];
  stop: string[];
  turned_down: TurnedDown[];
  changed: string;
}

export const latestStrategy = (c: pg.PoolClient) => one<Strategy>(c, `select * from ov.agent_strategies order by version desc limit 1`);

export interface PlanItem {
  what: string;
  why: string;
  reach: string;
  bet?: string | null;
}
export interface ChannelPlan {
  channel: string;
  created_at: string;
  strategy_version: number | null;
  summary: string;
  chosen: PlanItem[];
  turned_down: TurnedDown[];
}
export const latestPlans = (c: pg.PoolClient) => all<ChannelPlan>(c, `select distinct on (channel) * from ov.channel_plans order by channel, created_at desc`);

/** What Chris told Overvoid that is still in force, newest first. */
export const directions = (c: pg.PoolClient) =>
  all<{ text: string; created_at: string }>(c, `select text, created_at from ov.cmo_directions where status = 'active' order by created_at desc limit 30`);

/** The pieces agents saved, with what became of each. */
export async function piecesOf(c: pg.PoolClient, f: { channel?: string | null; run?: string | null; contains?: string | null; limit: number }) {
  return all(
    c,
    `select w.id, w.meta->'agent'->>'channel' as lead, w.meta->'agent'->>'form' as form, coalesce(v.content->>'title', w.meta->'agent'->>'title') as title, w.state, w.preview, w.created_at,
            w.meta->'agent'->>'reach' as reach, w.meta->'agent'->>'bet' as bet, o.meta->>'contact' as contact, x.public_url, x.state as action_state, x.verified_at,
            (select count(*)::int from ov.visits i where i.campaign_id = w.id::text and i.filter_reason is null) as visits,
            (select jsonb_object_agg(m.metric, m.value) from (select distinct on (metric) metric, value from ov.action_metrics where action_id = x.id order by metric, observed_at desc) m) as metrics
       from ov.work_orders w
       left join ov.opportunities o on o.id = w.opportunity_id
       left join lateral (select v.content from ov.asset_versions v join ov.assets a on a.id = v.asset_id where a.work_order_id = w.id order by v.created_at desc limit 1) v on true
       left join lateral (select id, public_url, state, verified_at from ov.actions where work_order_id = w.id order by created_at desc limit 1) x on true
      where w.meta ? 'agent' and ($1::text is null or w.meta->'agent'->>'channel' = $1) and ($2::text is null or w.meta->'agent'->>'run' = $2)
        and ($3::text is null or v.content->>'text' ilike '%' || $3 || '%' or w.meta->'agent'->>'title' ilike '%' || $3 || '%')
      order by w.created_at desc limit $4`,
    [f.channel ?? null, f.run ?? null, f.contains ?? null, f.limit],
  );
}

export const channelNames = () => AGENT_CHANNELS.map((c) => c.key);
export const isChannel = (k: string) => !!agentChannel(k);
