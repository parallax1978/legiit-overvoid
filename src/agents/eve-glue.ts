/** What the agent service (agent/) needs to run Overvoid's own agents beside the chat: who is asking, the model, the tools, the record. */
import type { AuthFn } from "eve/channels/auth";
import { defineDynamic, defineTool } from "eve/tools";
import { createGateway } from "@ai-sdk/gateway";
import { wrapLanguageModel, type LanguageModelMiddleware } from "ai";
import { runtime } from "../runtime/wiring";
import { jsonLog, recordCharge } from "../runtime/production";
import { RUN_AUTHENTICATOR, RUN_HEADER, runKeyMatches, runOf } from "./access";
import { agentRun } from "./store";
import { callTool, toolsFor } from "./tools";
import { instructionsFor } from "./roles";

export function agentRunAuth(): AuthFn<Request> {
  return async (req) => {
    const id = req.headers.get(RUN_HEADER);
    if (!id || !/^[0-9a-f-]{36}$/.test(id) || !runKeyMatches(req.headers.get("authorization"), id, process.env.CRON_SECRET)) return null;
    const run = await (await runtime()).db.tx("ov_app", (c) => agentRun(c, id));
    if (!run || !["queued", "running"].includes(run.state)) return null;
    return { authenticator: RUN_AUTHENTICATOR, principalId: `agent-run:${id}`, principalType: "service", attributes: { run: id, role: run.role, ...(run.channel ? { channel: run.channel } : {}) } };
  };
}

const busy = (e: unknown): boolean => {
  const x = e as { statusCode?: number; message?: string; cause?: unknown };
  return x?.statusCode === 429 || /too many requests|in progress|concurren|overloaded|rate.?limit/i.test(String(x?.message ?? "")) || (!!x?.cause && x.cause !== e && busy(x.cause));
};
/** The AI service takes a few requests at a time: a call it turns away waits its turn instead of ending the work. */
const waitTurn: LanguageModelMiddleware = {
  specificationVersion: "v4",
  // Without a length of its own an answer is cut at 32,768 tokens: it is lost, and by then the kept history has expired
  // and is paid for again. Eight such answers cost about $35 on 28 December 2026. Both models can write 128,000.
  transformParams: async ({ params }) => ({ ...params, maxOutputTokens: Math.max(params.maxOutputTokens ?? 0, 128_000) }),
  async wrapStream({ doStream }) {
    for (let waited = 0; ; ) {
      try {
        return await doStream();
      } catch (e) {
        if (!busy(e) || waited > 420_000) throw e;
        const ms = 5_000 + Math.round(Math.random() * 10_000);
        waited += ms;
        await new Promise((r) => setTimeout(r, ms));
      }
    }
  },
};

/** The channel leads' and workers' model, chosen by the owner on 28 December 2026 for its price (D-129). */
const TEAM_MODEL = "anthropic/claude-sonnet-5.6";
/** The marketing lead and the chat with a person use the model set as OV_CMO_MODEL. */
const modelFor = (run: { role: string } | null, configured: string | undefined) => (run && run.role !== "marketing_lead" ? TEAM_MODEL : configured);

/**
 * The model for a session: the one the owner chose. An agent's calls wait their turn. Its history is summarized only
 * past half a million tokens: a summary rereads everything at full price, while keeping it costs a fortieth.
 * It thinks at medium depth: on the first day only about an eighth of what the agents wrote became saved work (D-128).
 */
export async function sessionModel(principal: unknown) {
  const run = runOf(principal as never);
  const env = (await runtime()).settings ?? process.env;
  const id = modelFor(run, env.OV_CMO_MODEL);
  if (!id) throw new Error("There is no model. Choose one on the dashboard under Accounts, AI providers and models.");
  if (!run) return id;
  const gateway = createGateway(env.AI_GATEWAY_API_KEY ? { apiKey: env.AI_GATEWAY_API_KEY } : {});
  return { model: wrapLanguageModel({ model: gateway(id), middleware: waitTurn }), modelContextWindowTokens: 500_000, reasoning: "medium" as const };
}

/** A tool of the chat, offered only to a person. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const forPeople = (tool: any) => defineDynamic((ctx) => (runOf(ctx.session.auth.current as never) ? null : (tool as ReturnType<typeof defineTool>)));

/** The tools of a run, by its role. */
export function runTools(principal: unknown) {
  const run = runOf(principal as never);
  if (!run) return null;
  return Object.fromEntries(
    Object.entries(toolsFor(run)).map(([name, t]) => [
      name,
      defineTool({
        description: t.description,
        inputSchema: t.input,
        async execute(input: unknown) {
          return JSON.parse(JSON.stringify((await callTool(await runtime(), run.id, name, input)) ?? null));
        },
      }),
    ]),
  );
}
export const runInstructions = (principal: unknown): string | null => {
  const run = runOf(principal as never);
  return run ? instructionsFor(run) : null;
};

/** One model call of a run: its cost, and that the run is alive. */
export async function recordRunCall(e: { principal: unknown; usage: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; costUsd?: number }; reference: string }): Promise<boolean> {
  const run = runOf(e.principal as never);
  if (!run) return false;
  try {
    const deps = await runtime();
    await recordCharge(deps.db, {
      provider: "ai_gateway", kind: "chat", modelId: modelFor(run, (deps.settings ?? process.env).OV_CMO_MODEL) ?? "unnamed", reference: e.reference, costUsd: e.usage.costUsd ?? null, ok: true, detail: `agent:${run.channel ?? run.role}`,
      usage: { inputTokens: e.usage.inputTokens ?? null, outputTokens: e.usage.outputTokens ?? null, cacheReadTokens: e.usage.cacheReadTokens ?? null, run: run.id },
    });
    await deps.db.tx("ov_app", (c) => c.query(`update ov.agent_runs set last_seen_at = ov.now(), model_calls = model_calls + 1, cost_usd = cost_usd + $2 where id = $1`, [run.id, e.usage.costUsd ?? 0]));
  } catch (err) {
    jsonLog("agent_call_not_recorded", { error: (err as Error).name });
  }
  return true;
}
