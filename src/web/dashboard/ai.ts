/**
 * What the AI Providers and Models screen shows beside the 30-day model figures: for each kind of work, which
 * configured models are qualified, which one was used last and which can take over, and the recent failures. Read only.
 */
import type pg from "pg";
import { all } from "../../db/pool";
import { configuredFrom } from "../../roles/select";

/** The kinds of work a model does, in the order the pipeline does them. */
export const AI_TASKS: Array<{ id: string; title: string; what: string }> = [
  { id: "extract", title: "Reading", what: "Finds what people ask for in pages, messages and results." },
  { id: "classify", title: "Safety check", what: "Blocks anything that would recruit freelancers or sellers, and sorts replies." },
  { id: "strategy", title: "Strategy and campaigns", what: "Sets the marketing strategy, plans campaigns and writes the creative brief for each piece." },
  { id: "write", title: "Writing", what: "Writes posts, articles, emails and page copy." },
  { id: "review", title: "Final review", what: "Checks facts, rules and the seller ban with fresh eyes before anything can be used." },
  { id: "editorial", title: "Editorial judgement", what: "Reads each finished piece as an editor: is it interesting, credible and worth publishing? It can send work back or reject it. It cannot pass anything the final review or the safety check stopped." },
  { id: "analyse", title: "Learning from results", what: "Works out what the results mean." },
];

const FAILED: Record<string, string> = { rate_limited: "Rate limit reached", unavailable: "Model unavailable", timeout: "Took too long", error: "Request failed", schema_invalid: "Unusable answer", model_mismatch: "A different model answered" };

export interface AiTask {
  id: string;
  title: string;
  what: string;
  /** Configured and qualified, in the owner's order, with whether it also covers demanding work. */
  qualified: Array<{ modelId: string; demanding: boolean }>;
  /** Configured for this work but not qualified, so never used for it. */
  waiting: string[];
  last: { modelId: string; at: string; ok: boolean } | null;
  week: { calls: number; failed: number };
}

export async function aiTasks(c: pg.PoolClient, now: Date) {
  const since = new Date(now.getTime() - 7 * 86_400_000);
  const settings = new Map((await all<{ key: string; value: unknown }>(c, `select key, value from ov.settings where key = 'model.candidates' or key = 'model.aliases' or key like 'model.capability.%'`)).map((r) => [r.key, r.value]));
  const certs = await all<{ model_id: string; capability: string; demanding: boolean }>(c, `select model_id, capability, bool_or(tier = 'demanding') as demanding from ov.model_certificates where valid group by 1, 2`);
  const last = await all<{ capability: string; model_id: string; created_at: Date; status: string }>(c, `select distinct on (capability) capability, model_id, created_at, status from ov.role_runs where purpose = 'live' order by capability, created_at desc`);
  const week = await all<{ capability: string; n: number; failed: number }>(c, `select capability, count(*)::int as n, count(*) filter (where status not in ('ok', 'defects'))::int as failed from ov.role_runs where purpose = 'live' and created_at > $1 group by 1`, [since]);
  const failures = await all<{ model_id: string; status: string; n: number; at: Date }>(c, `select model_id, status, count(*)::int as n, max(created_at) as at from ov.role_runs where purpose = 'live' and created_at > $1 and status not in ('ok', 'defects') group by 1, 2 order by max(created_at) desc limit 20`, [since]);
  const latest = last.reduce<Date | null>((a, r) => (!a || new Date(r.created_at) > a ? new Date(r.created_at) : a), null);
  const tasks: AiTask[] = AI_TASKS.map((t) => {
    const configured = configuredFrom(settings, t.id);
    const cert = (m: string) => certs.find((r) => r.capability === t.id && r.model_id === m);
    const l = last.find((r) => r.capability === t.id);
    const w = week.find((r) => r.capability === t.id);
    return {
      ...t,
      qualified: configured.flatMap((m) => (cert(m) ? [{ modelId: m, demanding: cert(m)!.demanding }] : [])),
      waiting: configured.filter((m) => !cert(m)),
      last: l ? { modelId: l.model_id, at: new Date(l.created_at).toISOString(), ok: ["ok", "defects"].includes(l.status) } : null,
      week: { calls: w?.n ?? 0, failed: w?.failed ?? 0 },
    };
  });
  return {
    tasks,
    configured: [...new Set(AI_TASKS.flatMap((t) => configuredFrom(settings, t.id)))],
    candidates: settings.get("model.candidates") ?? null,
    aliases: (settings.get("model.aliases") ?? null) as Record<string, unknown> | null,
    failures: failures.map((r) => ({ modelId: r.model_id, what: FAILED[r.status] ?? r.status.replace(/_/g, " "), n: r.n, at: new Date(r.at).toISOString() })),
    lastAnswer: latest?.toISOString() ?? null,
  };
}

/** A model's id in the words its maker uses, for example "Claude Haiku 5.5". The exact id is always shown beside it. */
export function modelName(id: string): string {
  const name = id.split("/").pop()!.replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, "");
  return name
    .split("-")
    .map((w) => (/^gpt$/i.test(w) ? "GPT" : /^\d/.test(w) ? w : w.replace(/^./, (c) => c.toUpperCase())))
    .join(" ")
    .replace(/^GPT (\d)/, "GPT-$1");
}
