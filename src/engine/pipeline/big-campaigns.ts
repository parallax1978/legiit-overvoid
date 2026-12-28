/**
 * One big campaign a week (the owner's second order of 28 December 2026, D-123): three are put to him, he picks one,
 * and everything that week pushes it. If he has not answered 24 hours after they were put to him, the one that could
 * reach the most people is built. The first three come from first-campaigns.ts; later ones are proposed by the app.
 */
import type pg from "pg";
import { all, one } from "../../db/pool";
import { FIRST_CAMPAIGNS, type BigCampaignSpec } from "./first-campaigns";

export const ANSWER_HOURS = 24;
const HOUR = 3600_000;

export interface BigCampaign extends BigCampaignSpec {
  state: "proposed" | "chosen" | "passed" | "done";
  proposedAt: Date;
}
interface Row {
  key: string;
  title: string;
  pitch: string;
  plan: Pick<BigCampaignSpec, "answers" | "groups" | "push" | "pieces">;
  reach_month: number;
  reach: number;
  state: BigCampaign["state"];
  proposed_at: Date;
}
const read = (r: Row): BigCampaign => ({ key: r.key, title: r.title, pitch: r.pitch, ...r.plan, reachMonth: r.reach_month, reach: r.reach, state: r.state, proposedAt: new Date(r.proposed_at) });

/** Puts campaigns to the owner as one set. The ones of an earlier set nobody picked are passed over. */
export async function propose(c: pg.PoolClient, list: readonly BigCampaignSpec[], now: Date): Promise<number> {
  await c.query(`update ov.big_campaigns set state = 'passed' where state = 'proposed'`);
  let n = 0;
  for (const k of list) {
    const r = await c.query(
      `insert into ov.big_campaigns (key, title, pitch, plan, reach_month, reach, state, proposed_at) values ($1, $2, $3, $4, $5, $6, 'proposed', $7) on conflict (key) do nothing`,
      [k.key, k.title, k.pitch, { answers: k.answers, groups: k.groups, push: k.push, pieces: k.pieces }, k.reachMonth, k.reach, now],
    );
    n += r.rowCount ?? 0;
  }
  return n;
}

/** Makes one campaign the week's. `by` is the person who picked it, or null when nobody answered in time. */
export async function choose(c: pg.PoolClient, key: string, by: string | null, now: Date): Promise<boolean> {
  const hit = await one(c, `select key from ov.big_campaigns where key = $1 and state in ('proposed', 'passed') for update`, [key]);
  if (!hit) return false;
  await c.query(`update ov.big_campaigns set state = 'done' where state = 'chosen'`);
  await c.query(`update ov.big_campaigns set state = 'passed' where state = 'proposed' and key <> $1`, [key]);
  await c.query(`update ov.big_campaigns set state = 'chosen', chosen_at = $2, chosen_by = $3 where key = $1`, [key, now, by]);
  return true;
}

/** The campaign everything pushes now, after the first three are put forward and after 24 hours without an answer. */
export async function currentCampaign(c: pg.PoolClient, now: Date): Promise<BigCampaign | null> {
  if (!(await one(c, `select 1 from ov.big_campaigns limit 1`))) await propose(c, FIRST_CAMPAIGNS, now);
  const late = await one(c, `select key from ov.big_campaigns where state = 'proposed' and proposed_at <= $1 order by reach desc, key limit 1`, [new Date(now.getTime() - ANSWER_HOURS * HOUR)]);
  if (late) await choose(c, late.key, null, now);
  const r = await one<Row>(c, `select * from ov.big_campaigns where state = 'chosen' order by chosen_at desc limit 1`);
  return r ? read(r) : null;
}

export const waitingCampaigns = async (c: pg.PoolClient): Promise<BigCampaign[]> => (await all<Row>(c, `select * from ov.big_campaigns where state = 'proposed' order by reach desc, key`)).map(read);
