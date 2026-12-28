/**
 * The owner's daily report (28 December 2026): what every channel published or drafted, the biggest first, with how
 * many people each piece could reach, and what each channel still needs from him. Counted from the records.
 */
import type pg from "pg";
import { all, one } from "../../db/pool";
import { AGENT_CHANNELS } from "../../agents/roles";

export interface DayNumbers {
  lines: Array<{ channel: string; name: string; published: number; drafted: number; stopped: number; links: string[]; items: Array<{ what: string; reach: number }> }>;
  strategy: { version: number; summary: string } | null;
  asks: string[];
  problems: string[];
}

export async function dailyNumbers(c: pg.PoolClient, from: Date, end: Date): Promise<DayNumbers> {
  const rows = await all(
    c,
    `select w.meta->'agent'->>'channel' as channel, w.meta->'agent'->>'title' as what, coalesce((w.meta->'agent'->>'reach')::float, 0) as reach, w.state, a.state as action, a.public_url
       from ov.work_orders w left join lateral (select state, public_url from ov.actions where work_order_id = w.id order by created_at desc limit 1) a on true
      where w.meta ? 'agent' and w.created_at >= $1 and w.created_at < $2 order by reach desc`,
    [from, end],
  );
  const out = (r: any) => ["verified", "delivered_not_public", "submitted", "uncertain"].includes(r.action);
  const st = await one(c, `select version, summary from ov.agent_strategies order by version desc limit 1`);
  return {
    lines: AGENT_CHANNELS.map((ch) => {
      const mine = rows.filter((r) => r.channel === ch.key);
      const stopped = mine.filter((r) => ["blocked", "retired"].includes(r.state));
      const good = mine.filter((r) => !stopped.includes(r));
      return { channel: ch.key, name: ch.name, published: good.filter(out).length, drafted: good.filter((r) => !out(r)).length, stopped: stopped.length, links: good.flatMap((r) => (r.public_url ? [String(r.public_url)] : [])), items: good.map((r) => ({ what: String(r.what ?? "Untitled").slice(0, 120), reach: Number(r.reach) })) };
    }),
    strategy: st ? { version: Number(st.version), summary: String(st.summary) } : null,
    asks: (await all(c, `select what from ov.agent_asks where closed_at is null order by created_at`)).map((r) => String(r.what)),
    problems: (await all(c, `select coalesce(channel, 'marketing') || ': ' || coalesce(error, 'stopped') as what from ov.agent_runs where state = 'failed' and finished_at >= $1 and finished_at < $2 limit 10`, [from, end])).map((r) => String(r.what)),
  };
}

const people = (n: number) => Math.round(n).toLocaleString("en-US");

export function dailyText(d: DayNumbers, base: string | null): string[] {
  const at = (p: string) => (base ? ` ${base.replace(/\/$/, "")}${p}` : "");
  return [
    d.strategy ? `Strategy, version ${d.strategy.version}:${at("/strategy")}` : "The first strategy is being made.",
    ...d.lines.flatMap((l) => [
      `${l.name}: ${l.published} published, ${l.drafted} drafted${l.stopped ? `, ${l.stopped} stopped by the checks` : ""}.${l.links.length ? ` ${l.links.slice(0, 20).join(" ")}` : ""}`,
      ...l.items.slice(0, 5).map((i) => `  ${i.what}: could reach ${people(i.reach)} people`),
    ]),
    ...(d.asks.length ? [`Needed from you:${at("/strategy#asks")}`, ...d.asks.map((a) => `  ${a}`)] : []),
    ...(d.problems.length ? ["Blocked, and tried again by itself:", ...d.problems.map((p) => `  ${p}`)] : []),
    `Drafts to use:${at("/content")}${base ? "" : " open Content."}`,
  ];
}
