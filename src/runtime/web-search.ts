/**
 * General web search through Vercel AI Gateway, with ordinary Gateway usage and the deployment's own identity: no
 * separate search key. The gateway has no search endpoint of its own; a model request carries the search tool, the
 * gateway runs the search and returns its results as the tool's result
 * (https://vercel.com/docs/ai-gateway/models-and-providers/web-search, read 2026-12-22: Perplexity search,
 * $5 per 1,000 requests, results of up to 20 pages with title, URL, snippet and date).
 *
 * The model only passes the query on. Its own text is discarded: the results used are the search tool's, so nothing
 * here depends on what a model says about them. The query it actually sent is returned beside the one asked for.
 * Models are tried cheapest first from those the owner approved (setting model.candidates); one that does not answer
 * hands over to the next, and an account refusal (no credit, no access) stops at once with its reason.
 */
import { generateText, isStepCount, type LanguageModel } from "ai";
import type { createGateway } from "@ai-sdk/gateway";
import { chargeOf, classifyProviderError } from "../roles/ai-sdk-model";
import { ModelUnavailable } from "../roles/model";
import type { FailureInfo } from "../core/recovery";
import type { WebSearchHit, WebSearchPort, WebSearchQuery } from "../providers/types";

const TIMEOUT_MS = 30_000;

export interface ProviderCharge {
  provider: string;
  kind: "search" | "chat" | "media" | "other";
  modelId: string | null;
  reference: string | null;
  costUsd: number | null;
  usage: Record<string, unknown>;
  ok: boolean;
  detail?: string | null;
}

export class WebSearchFailed extends Error {
  constructor(readonly failure: FailureInfo) {
    super(`web search failed: ${failure.class}: ${failure.message}`);
  }
}

const str = (x: unknown, max: number): string => (typeof x === "string" ? x.slice(0, max) : "");
/** A date the engine reports (a day, or a timestamp), or null when it is absent or unreadable. */
const dateOf = (...xs: unknown[]): string | null => {
  for (const x of xs) {
    const t = typeof x === "string" && x ? Date.parse(x) : NaN;
    if (Number.isFinite(t)) return new Date(t).toISOString();
  }
  return null;
};

export function createGatewaySearch(gateway: ReturnType<typeof createGateway>, opts: { models: () => Promise<string[]>; onCharge?: (c: ProviderCharge) => Promise<void> }): WebSearchPort {
  return {
    async search(q: WebSearchQuery) {
      const models = await opts.models();
      if (!models.length) throw new WebSearchFailed({ class: "setup_required", message: "no approved model is recorded to carry web searches (setting model.candidates)" });
      const tool = gateway.tools.perplexitySearch({
        maxResults: q.maxResults,
        maxTokensPerPage: 256,
        ...(q.recency ? { searchRecencyFilter: q.recency } : {}),
        ...(q.country ? { country: q.country } : {}),
        // The engine takes either an allowlist or a denylist of at most 20 domains, a denied one written "-domain".
        ...(q.includeDomains?.length ? { searchDomainFilter: q.includeDomains.slice(0, 20) } : q.excludeDomains?.length ? { searchDomainFilter: q.excludeDomains.slice(0, 20).map((d) => `-${d}`) } : {}),
      });
      let last: ModelUnavailable | null = null;
      for (const modelId of models) {
        let res;
        try {
          res = await generateText({
            model: gateway(modelId) as LanguageModel,
            tools: { web_search: tool },
            toolChoice: "required",
            stopWhen: isStepCount(1),
            maxRetries: 0,
            abortSignal: AbortSignal.timeout(TIMEOUT_MS),
            prompt: `Call the search tool once with exactly this query and nothing else.\nQuery: ${q.query}`,
          });
        } catch (e) {
          const c = classifyProviderError(e);
          if (!(c instanceof ModelUnavailable)) throw new WebSearchFailed({ class: "hard_refusal", message: `${modelId}: ${String((e as Error)?.message ?? e).slice(0, 300)}` });
          if (c.reason === "provider_refused") {
            const status = (e as { statusCode?: number }).statusCode;
            throw new WebSearchFailed(status === 402 ? { class: "credits_exhausted", message: "AI Gateway has no credit left for web searches", status } : { class: "auth_expired", message: `AI Gateway refused the search: ${c.message}`, status });
          }
          last = c;
          continue;
        }
        const parts = res.steps.flatMap((s) => s.content as Array<{ type: string; input?: any; output?: any }>);
        const call = parts.find((p) => p.type === "tool-call");
        const result = parts.find((p) => p.type === "tool-result");
        const { costUsd, generationId } = chargeOf(res.providerMetadata);
        const error = !result ? "the model made no search call" : result.output?.error ? `${String(result.output.error)}: ${str(result.output.message, 200)}` : !Array.isArray(result.output?.results) ? "the search returned no result list" : null;
        await opts.onCharge?.({
          provider: "ai_gateway", kind: "search", modelId, reference: generationId, costUsd, ok: !error, detail: error,
          usage: { query: q.query.slice(0, 300), results: error ? 0 : result!.output.results.length, inputTokens: res.usage?.inputTokens ?? null, outputTokens: res.usage?.outputTokens ?? null },
        });
        if (error) {
          last = new ModelUnavailable("server", `${modelId}: ${error}`);
          continue;
        }
        const asked = call?.input?.query;
        const hits: WebSearchHit[] = result!.output.results
          .map((r: any) => ({ url: str(r?.url, 2000), title: str(r?.title, 300), snippet: str(r?.snippet, 1200), publishedAt: dateOf(r?.date, r?.lastUpdated) }))
          .filter((h: WebSearchHit) => /^https?:\/\//i.test(h.url));
        return { askedAs: Array.isArray(asked) ? asked.join(" | ") : typeof asked === "string" ? asked : q.query, engine: "perplexity search (AI Gateway)", modelId, reference: generationId, costUsd, hits };
      }
      throw new WebSearchFailed({ class: last?.reason === "rate_limit" ? "rate_limited" : "transient", message: last?.message ?? "no model answered" });
    },
  };
}
