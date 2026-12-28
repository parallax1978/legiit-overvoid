/**
 * What the AI assistants buyers use answer to a question, asked through the AI provider the owner configured: ChatGPT's
 * and Gemini's models with their own web search, and Perplexity. An answer through the API is close to, and not the
 * same as, what somebody sees in the app, so it is recorded as what it is.
 */
import { createGateway } from "@ai-sdk/gateway";
import { generateText, jsonSchema, type LanguageModel, type ToolSet } from "ai";
import type { Deps } from "../engine/deps";
import { recordCharge } from "../runtime/production";
import { chargeOf } from "../roles/ai-sdk-model";
import type { AgentRun } from "./store";

const search = (name: string, id: `${string}.${string}`): ToolSet => ({ [name]: { type: "provider", isProviderExecuted: true, id, args: {}, inputSchema: jsonSchema({ type: "object", properties: {} }) } as never });
const ASSISTANTS = [
  { name: "ChatGPT", model: "openai/gpt-6.2-sol", tools: search("web_search", "openai.web_search") },
  { name: "Gemini", model: "google/gemini-3.8-flash", tools: search("google_search", "google.google_search") },
  { name: "Perplexity", model: "perplexity/sonar", tools: undefined },
];

export async function askAssistants(deps: Deps, run: AgentRun, question: string): Promise<unknown> {
  const env = deps.settings ?? process.env;
  const gateway = createGateway(env.AI_GATEWAY_API_KEY ? { apiKey: env.AI_GATEWAY_API_KEY } : {});
  return Promise.all(
    ASSISTANTS.map(async (a) => {
      try {
        const r = await generateText({ model: gateway(a.model) as LanguageModel, ...(a.tools ? { tools: a.tools } : {}), prompt: question, maxRetries: 2, abortSignal: AbortSignal.timeout(120_000) });
        const charge = chargeOf(r.providerMetadata);
        await recordCharge(deps.db, { provider: "ai_gateway", kind: "search", modelId: a.model, reference: charge.generationId, costUsd: charge.costUsd, ok: true, usage: { run: run.id, inputTokens: r.usage?.inputTokens ?? null, outputTokens: r.usage?.outputTokens ?? null }, detail: `agent:${run.channel ?? run.role}` });
        const cited = [...new Set(r.sources.flatMap((s) => ("url" in s && s.url ? [String(s.url)] : [])))].slice(0, 40);
        return { assistant: a.name, asked: a.model, answer: r.text.slice(0, 6000), cites: cited, namesLegiit: /\blegiit\b/i.test(r.text), citesLegiit: cited.some((u) => /(^|\.)legiit\.com$/i.test(new URL(u).hostname)) };
      } catch (e) {
        return { assistant: a.name, problem: `It could not be asked: ${String((e as Error)?.message ?? e).slice(0, 300)}` };
      }
    }),
  );
}
