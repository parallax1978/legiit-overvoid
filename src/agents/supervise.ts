/**
 * The background job that keeps the agents working (D-125). Every pulse it starts what is due: the marketing lead when
 * there is no strategy, once a day, and as soon as Chris says something new; every channel's lead when the strategy
 * changes and once a day; and every worker a lead asked for. The AI service answers only a few requests at once, so
 * that many sessions are open at a time and the rest wait their turn; nothing is dropped. A run that went quiet is told
 * to go on, and one that cannot is recorded as failed so the next can start.
 */
import type { Handler } from "../engine/runner";
import type { Deps } from "../engine/deps";
import { all, one } from "../db/pool";
import { evidenceClassOfEnv } from "../core/types";
import { AGENT_CHANNELS } from "./roles";
import { directions, latestStrategy, queueRun, type AgentRun } from "./store";
import { RUN_HEADER, runKey } from "./access";
import { loadBrandKit } from "../media/brand";
import { publishWaitingPages } from "./save";
import { saveEmailDrafts } from "../engine/pipeline/email-drafts";

/**
 * Sessions open at once. Pacing, not a limit on work: a session spends much of its time reading and searching, so more
 * can be open than the AI service answers at the same moment. Eight at once had no refusal in 107 calls (2026-12-28).
 */
const AT_ONCE = 16;
const DAILY_MS = 24 * 3_600_000 - 5 * 60_000;
const QUIET_MS = 9 * 60_000;
const NUDGES = 6;

export type Send = (run: AgentRun, message: string) => Promise<{ sessionId: string } | { problem: string }>;

/** Asks the agent service for a session, or adds a message to the run's own. */
export function sender(deps: Deps): Send {
  const env = { ...process.env, ...deps.settings } as Record<string, string | undefined>;
  return async (run, message) => {
    const base = env.OV_PUBLIC_URL?.replace(/\/$/, "");
    const secret = process.env.CRON_SECRET;
    if (!base || !secret) return { problem: "The app has no public address or scheduler key." };
    const res = await fetch(`${base}/eve/v1/session${run.session_id ? `/${encodeURIComponent(run.session_id)}` : ""}`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${runKey(run.id, secret)}`, [RUN_HEADER]: run.id }, body: JSON.stringify({ message }), signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    if (!res.ok) return { problem: `The agent service answered ${res.status}: ${text.slice(0, 300)}` };
    try {
      return { sessionId: String((JSON.parse(text) as { sessionId?: string }).sessionId ?? run.session_id ?? "") };
    } catch {
      return { sessionId: run.session_id ?? "" };
    }
  };
}

const opening = (run: AgentRun, now: Date, look = ""): string => `Today is ${now.toISOString().slice(0, 10)} (${now.toISOString().slice(11, 16)} UTC).\n\n${run.goal}${run.why ? `\n\nWhy this matters: ${run.why}` : ""}${look}`;

/** Legiit's recorded colours, for every page and picture an agent makes. */
async function brandLook(deps: Deps): Promise<string> {
  const r = await deps.db.tx("ov_app", (c) => loadBrandKit(c, "legiit"));
  if (!r.ok || r.kit.neutralDefault) return "";
  const k = r.kit.colors;
  return `\n\nLegiit's colours, for anything you design: main colour ${k.accent} with ${k.onAccent} on it, text ${k.text}, quieter text ${k.mutedText}, background ${k.background}, panels ${k.surface}.`;
}

export async function queueDue(deps: Deps, now: Date): Promise<string[]> {
  const ec = evidenceClassOfEnv(deps.env.name);
  return deps.db.tx("ov_app", async (c) => {
    const queued: string[] = [];
    const last = await one<{ created_at: string; state: string }>(c, `select created_at, state from ov.agent_runs where role = 'marketing_lead' order by created_at desc limit 1`);
    const strategy = await latestStrategy(c);
    const said = (await directions(c))[0];
    const age = last ? now.getTime() - new Date(last.created_at).getTime() : Infinity;
    const newWord = !!said && !!last && new Date(said.created_at) > new Date(last.created_at);
    const failed = last?.state === "failed" && age > 30 * 60_000 && !strategy;
    if (!last || newWord || failed || age > DAILY_MS) {
      const goal = !strategy
        ? "There is no strategy yet. Research, decide and record the first one. Every channel is waiting for it."
        : newWord
          ? "Chris has given a new direction. Read it, change the strategy to follow it, and record the new version."
          : "Check the strategy against the results since the last run. Keep what works, change what does not, and record a new version only if something should change.";
      if (await queueRun(c, { role: "marketing_lead", goal, strategyVersion: strategy?.version ?? null }, now, ec)) queued.push("marketing");
    }
    // The leads start once the marketing lead is done, so a changed strategy never makes them work the same day twice.
    const deciding = queued.length > 0 || ["queued", "running"].includes(last?.state ?? "");
    if (strategy && !deciding) {
      const runs = new Map((await all(c, `select distinct on (channel) channel, created_at, strategy_version, state from ov.agent_runs where role = 'channel_lead' order by channel, created_at desc`)).map((r) => [String(r.channel), r]));
      for (const ch of AGENT_CHANNELS) {
        const r = runs.get(ch.key);
        const since = r ? now.getTime() - new Date(r.created_at).getTime() : Infinity;
        const fresh = r && Number(r.strategy_version) === strategy.version;
        if (fresh && since < DAILY_MS && !(r.state === "failed" && since > 60 * 60_000)) continue;
        const goal = !r
          ? "This is your channel's first run. Read the strategy, research, decide your plan and make the work."
          : !fresh
            ? `The strategy is now version ${strategy.version}. Read it, compare it with what you have made, change your plan where it says to, and make the work.`
            : "A new day for your channel. Read what became of your earlier work and what your workers made, improve the drafts that are not good enough, decide what is biggest now, and make it.";
        if (await queueRun(c, { role: "channel_lead", channel: ch.key, goal, strategyVersion: strategy.version }, now, ec)) queued.push(ch.key);
      }
    }
    return queued;
  });
}

export async function superviseAgents(deps: Deps, send: Send = sender(deps)): Promise<Record<string, unknown>> {
  const now = deps.clock.now();
  const queued = await queueDue(deps, now);
  const paused = await deps.db.tx("ov_app", (c) => one(c, `select 1 from ov.pause_controls where scope_kind = 'org' and scope_id = 'org' and paused`));
  const running = await deps.db.tx("ov_app", (c) => all<AgentRun & { last_seen_at: string; doing: string | null }>(c, `select * from ov.agent_runs where state = 'running'`));
  let nudged = 0;
  let ended = 0;
  for (const r of running) {
    if (now.getTime() - new Date(r.last_seen_at).getTime() < QUIET_MS) continue;
    if (r.nudges >= NUDGES) {
      await deps.db.tx("ov_app", (c) => c.query(`update ov.agent_runs set state = 'failed', finished_at = $2, error = coalesce(error, 'It stopped answering.') where id = $1 and state = 'running'`, [r.id, now]));
      ended++;
      continue;
    }
    const s = await send(r, "Go on with your work from where you stopped. If everything you set out to do is saved, call finish.").catch((e) => ({ problem: (e as Error).message }));
    await deps.db.tx("ov_app", (c) => c.query(`update ov.agent_runs set nudges = nudges + 1, last_seen_at = $2, error = $3 where id = $1`, [r.id, now, "problem" in s ? s.problem.slice(0, 500) : null]));
    nudged++;
  }
  let started = 0;
  const free = AT_ONCE - (running.length - ended);
  if (!paused && free > 0) {
    // A lead's plan comes before a worker's piece, so every channel is thought about before any one is filled.
    const next = await deps.db.tx("ov_app", (c) => all<AgentRun>(c, `select * from ov.agent_runs where state = 'queued' order by case role when 'marketing_lead' then 0 when 'channel_lead' then 1 else 2 end, created_at limit $1`, [free]));
    const look = next.length ? await brandLook(deps) : "";
    const results = await Promise.all(
      next.map(async (r) => {
        const s = await send(r, opening(r, now, look)).catch((e) => ({ problem: (e as Error).message }));
        await deps.db.tx("ov_app", (c) =>
          "problem" in s
            ? c.query(`update ov.agent_runs set error = $2, nudges = nudges + 1, state = case when nudges >= $3 then 'failed' else state end where id = $1`, [r.id, s.problem.slice(0, 500), NUDGES])
            : c.query(`update ov.agent_runs set state = 'running', session_id = $2, started_at = $3, last_seen_at = $3, nudges = 0, error = null where id = $1 and state in ('queued', 'running')`, [r.id, s.sessionId, now]),
        );
        return "problem" in s ? 0 : 1;
      }),
    );
    started = results.reduce<number>((a, b) => a + b, 0);
  }
  return { queued, started, nudged, ended, running: running.length - ended + started };
}

export const agentsHandler: Handler = async (ctx) => {
  const result = await superviseAgents(ctx.deps);
  // Finished emails are kept in GetResponse as drafts for a person to check and send, where that is allowed (D-113).
  const emails = await ctx.tx("ov_app", (c) => saveEmailDrafts(c, ctx.deps.clock.now(), evidenceClassOfEnv(ctx.deps.env.name)));
  const pages = await publishWaitingPages(ctx.deps, ctx.deps.clock.now());
  return { kind: "done", result: { ...result, emails, pages } };
};
