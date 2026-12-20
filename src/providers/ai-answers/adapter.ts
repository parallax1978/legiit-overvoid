/**
 * AI answer panel (family 05): a versioned set of buyer questions asked through answer engines' own APIs, recording
 * whether the answer mentions or cites Legiit, which domains it cites, and what it states about verified facts.
 * Results are API observations, never rankings: consumer AI products cannot be read by API, and an API answer is not
 * what a given person sees.
 *
 * One operation, one account per surface. The account's external id names the surface; its credential is that
 * provider's API key. The model asked is recorded per surface on the dashboard (Setup settings → Answer-panel models,
 * setting ai.panel.models, carried in the source config `models`); with none recorded the read is refused before any
 * provider call rather than a model assumed.
 *
 * Surfaces, from first-party documentation read 2026-12-19 (SOURCES):
 * - openai: Responses API, POST /v1/responses with tools [{type: "web_search"}], tool_choice "required" (search
 *   must run) and include ["web_search_call.action.sources"] (the complete list of URLs consulted). Answer text in
 *   output[type=message].content[type=output_text].text; citations are annotations of type url_citation.
 * - anthropic: Messages API, POST /v1/messages with the server web search tool (type web_search_20250305, name
 *   web_search). Answer in text blocks; citations of type web_search_result_location; consulted results in
 *   web_search_tool_result blocks; tool errors arrive inside a 200 as web_search_tool_result_error.
 * - perplexity: Agent API, POST /v1/agent with tools [{type: "web_search"}] (Sonar chat completions support ended
 *   on 27 September 2026). Sources in output[type=search_results].results (id, url, title); `[n]` markers in the
 *   answer text cite the result with id n.
 * - gemini: not used. The Gemini API terms for Grounding with Google Search forbid caching, analysing or learning
 *   from Grounded Results, which is what a panel does. A gemini account is refused with that reason.
 */
import type { FailureInfo } from "../../core/recovery";
import { ANSWER_SURFACES, SETUP_PATH } from "../../core/setup-settings";
import { failureOf, missingCredential, okResponse, request, sha256Hex, type HttpResult } from "../http";
import type { DiscoveryItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
export const SOURCES = {
  openaiWebSearch: "https://developers.openai.com/api/docs/guides/tools-web-search",
  openaiResponses: "https://developers.openai.com/api/reference/resources/responses/methods/create",
  anthropicWebSearch: "https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool",
  perplexityMigration: "https://docs.perplexity.ai/docs/agent-api/migrate-from-sonar/how-to.md",
  perplexityQuickstart: "https://docs.perplexity.ai/getting-started/quickstart",
  perplexityPricing: "https://docs.perplexity.ai/docs/getting-started/pricing.md",
  perplexityLimits: "https://docs.perplexity.ai/docs/admin/rate-limits-usage-tiers.md",
  geminiGrounding: "https://aistudio.google.com/docs/google-search",
  geminiTerms: "https://aistudio.google.com/docs/terms",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

export const OP_PANEL = "ai.answers.query";
export const SURFACES = ANSWER_SURFACES;
export type Surface = (typeof SURFACES)[number];
/** The anthropic-version value the web search tool documentation's examples send. */
const ANTHROPIC_VERSION = "2026-10-21";
/** Searches per answer: the documentation's own example value for max_uses. */
const ANTHROPIC_MAX_USES = 5;
/** Output bound for one answer to one buyer question. The panel compares mentions, citations and stated facts, not
 * length; the Messages API requires a bound. */
const ANTHROPIC_MAX_TOKENS = 2048;

const R_PANEL: Restriction = {
  summary: "Asking an answer engine's API a question with its documented web search tool, and recording its answer and citations as an API observation.",
  automated: "allowed_with_conditions",
  conditions: [
    "OpenAI and Anthropic: the API key of an account Chris configures; web search is billed per use by each provider (Anthropic: $10 per 1,000 searches plus tokens; a failed search is not billed).",
    "Anthropic: web search must be enabled in the organization's Console settings; when it is off the request fails with 400 invalid_request_error.",
    "Perplexity: the Agent API with the web_search tool ($0.0025 per standard invocation); request rate by usage tier (tier 0: 1 request per second).",
    "Results are labelled API observations, never rankings.",
    "Gemini grounding is not used: its terms forbid caching, analysing or learning from Grounded Results.",
  ],
  sources: [src(SOURCES.openaiWebSearch), src(SOURCES.anthropicWebSearch), src(SOURCES.perplexityMigration), src(SOURCES.perplexityPricing), src(SOURCES.perplexityLimits), src(SOURCES.geminiTerms)],
};

export const AI_ANSWERS_OPERATIONS: OperationSpec[] = [
  {
    id: OP_PANEL, provider: "ai_answers", channel: "ai_search", title: "Ask the question panel through an answer engine's API (API observation)", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery",
    restriction: R_PANEL,
    endpoint: { method: "POST", url: "https://api.openai.com/v1/responses | https://api.anthropic.com/v1/messages | https://api.perplexity.ai/v1/agent", docs: SOURCES.openaiWebSearch },
    limits: { note: "Perplexity Agent API: 1 request per second at usage tier 0, rising with tier. OpenAI web search uses the underlying model's tiered rate limits. Anthropic: the organization's rate limits in the Console.", source: src(SOURCES.perplexityLimits) },
  },
];

export const HOSTS: Record<Surface, string> = {
  openai: "https://api.openai.com",
  anthropic: "https://api.anthropic.com",
  perplexity: "https://api.perplexity.ai",
};

export interface PanelQuestion {
  id: string;
  text: string;
}

export interface PanelAnswer {
  text: string;
  cited: string[]; // URLs the answer cites
  consulted: string[]; // URLs the engine reports consulting (may be more than cited)
}

const LEGIIT_HOSTS = ["legiit.com", "legiitleads.com"];
export const domainOf = (u: string): string | null => {
  try {
    return new URL(u).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
};
const isLegiit = (d: string | null) => !!d && LEGIIT_HOSTS.some((h) => d === h || d.endsWith(`.${h}`));
const uniq = <T,>(xs: T[]) => [...new Set(xs)];

function fail(ctx: ProviderContext, surface: string, r: HttpResult): Error {
  const f = failureOf(ctx, r);
  return Object.assign(new Error(`${surface} answer failed: ${f.class}: ${f.message}`), { failure: f });
}

async function askOpenAI(ctx: ProviderContext, key: string, model: string, q: string): Promise<PanelAnswer | HttpResult> {
  const r = await request(ctx, { hostKey: "openai", path: "/v1/responses", method: "POST", token: key, json: { model, input: q, tools: [{ type: "web_search" }], tool_choice: "required", include: ["web_search_call.action.sources"] }, timeoutMs: 120_000 });
  const ok = okResponse(r);
  if (!ok) return r;
  const output: any[] = Array.isArray(ok.body?.output) ? ok.body.output : [];
  const texts: string[] = [];
  const cited: string[] = [];
  const consulted: string[] = [];
  for (const item of output) {
    if (item?.type === "message") {
      for (const c of item.content ?? []) {
        if (c?.type !== "output_text") continue;
        texts.push(String(c.text ?? ""));
        for (const a of c.annotations ?? []) if (a?.type === "url_citation" && a.url) cited.push(String(a.url));
      }
    } else if (item?.type === "web_search_call") {
      for (const s of item.action?.sources ?? []) if (s?.url) consulted.push(String(s.url));
    }
  }
  return { text: texts.join("\n").trim(), cited: uniq(cited), consulted: uniq(consulted) };
}

async function askAnthropic(ctx: ProviderContext, key: string, model: string, q: string): Promise<PanelAnswer | HttpResult | FailureInfo> {
  const r = await request(ctx, {
    hostKey: "anthropic", path: "/v1/messages", method: "POST", headers: { "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION },
    json: { model, max_tokens: ANTHROPIC_MAX_TOKENS, messages: [{ role: "user", content: q }], tools: [{ type: "web_search_20250305", name: "web_search", max_uses: ANTHROPIC_MAX_USES }] },
    timeoutMs: 120_000,
  });
  const ok = okResponse(r);
  if (!ok) return r;
  const blocks: any[] = Array.isArray(ok.body?.content) ? ok.body.content : [];
  const texts: string[] = [];
  const cited: string[] = [];
  const consulted: string[] = [];
  let toolError: string | null = null;
  for (const b of blocks) {
    if (b?.type === "text") {
      texts.push(String(b.text ?? ""));
      for (const c of Array.isArray(b.citations) ? b.citations : []) {
        if (c?.type === "web_search_result_location" && c.url) cited.push(String(c.url));
      }
    } else if (b?.type === "web_search_tool_result") {
      if (Array.isArray(b.content)) {
        for (const res of b.content) {
          if (res?.type === "web_search_result" && res.url) consulted.push(String(res.url));
        }
      } else if (b.content?.type === "web_search_tool_result_error") {
        toolError = String(b.content.error_code ?? "unavailable");
      }
    }
  }
  // A search that failed inside a 200 is not an answer from search: too_many_requests is a rate limit, the rest
  // are ordinary failures of that question.
  if (toolError && !cited.length) return toolError === "too_many_requests" ? { class: "rate_limited", message: "anthropic web search: too_many_requests" } : { class: "transient", message: `anthropic web search: ${toolError}` };
  return { text: texts.join("").trim(), cited: uniq(cited), consulted: uniq(consulted) };
}

async function askPerplexity(ctx: ProviderContext, key: string, model: string, q: string): Promise<PanelAnswer | HttpResult> {
  const r = await request(ctx, { hostKey: "perplexity", path: "/v1/agent", method: "POST", token: key, json: { model, input: q, tools: [{ type: "web_search" }] }, timeoutMs: 120_000 });
  const ok = okResponse(r);
  if (!ok) return r;
  const output: any[] = Array.isArray(ok.body?.output) ? ok.body.output : [];
  const results: Array<{ id: string; url: string }> = [];
  const texts: string[] = [];
  for (const item of output) {
    if (item?.type === "search_results") for (const res of item.results ?? []) if (res?.url) results.push({ id: String(res.id), url: String(res.url) });
    if (item?.type === "message") for (const c of item.content ?? []) if (typeof c?.text === "string") texts.push(c.text);
  }
  const text = (texts.join("\n") || String(ok.body?.output_text ?? "")).trim();
  const markers = new Set([...text.matchAll(/\[(\d+)\]/g)].map((m) => m[1]!));
  return { text, cited: uniq(results.filter((x) => markers.has(x.id)).map((x) => x.url)), consulted: uniq(results.map((x) => x.url)) };
}

/** Facts an answer states, from patterns recorded with the directory's verified facts (one capture group each). */
export function statedFacts(text: string, checks: Array<{ key: string; pattern: string }>): Array<{ key: string; value: string }> {
  const out: Array<{ key: string; value: string }> = [];
  for (const c of checks) {
    let re: RegExp;
    try {
      re = new RegExp(c.pattern, "i");
    } catch {
      continue;
    }
    const m = re.exec(text);
    if (m?.[1]) out.push({ key: c.key, value: m[1] });
  }
  return out;
}

export const aiAnswersAdapter: ProviderAdapter = {
  id: "ai_answers",
  hostKeys: [...SURFACES],
  operations: AI_ANSWERS_OPERATIONS,

  async execute() {
    return { outcome: "failed", failure: { class: "policy_denial", message: "the answer panel is read-only" } };
  },
  async reconcile() {
    return { state: "unknown", evidence: {} };
  },

  async read(ctx, input): Promise<ReadResult> {
    if (input.operation !== OP_PANEL) throw new Error(`ai_answers: unknown read operation ${input.operation}`);
    const surface = String(input.externalAccountId ?? "").toLowerCase();
    if (surface === "gemini") throw Object.assign(new Error("gemini: grounding terms forbid analysing grounded results"), { failure: { class: "policy_denial", message: `The Gemini API terms for Grounding with Google Search forbid caching, analysing or learning from Grounded Results (${SOURCES.geminiTerms}, read ${READ_AT}).` } satisfies FailureInfo });
    if (!(SURFACES as readonly string[]).includes(surface)) throw Object.assign(new Error(`ai_answers: unknown surface ${surface}`), { failure: { class: "setup_required", message: `unknown answer surface "${surface}"; expected one of ${SURFACES.join(", ")}` } satisfies FailureInfo });
    const models = (input.params.models ?? {}) as Record<string, string>;
    const model = typeof models[surface] === "string" ? models[surface]!.trim() : "";
    if (!model) throw Object.assign(new Error(`${surface}: no panel model recorded`), { failure: { class: "setup_required", message: `no model recorded for the ${surface} panel: record one under ${SETUP_PATH} → Answer-panel models (setting ai.panel.models)` } satisfies FailureInfo });
    const questions = ((input.params.questions ?? []) as PanelQuestion[]).filter((q) => q?.id && q?.text);
    const panelVersion = String(input.params.panelVersion ?? "");
    const checks = (input.params.checks ?? []) as Array<{ key: string; pattern: string }>;
    const cursor = input.cursor as { panelVersion?: string; next?: number };
    if (!questions.length) return { items: [], cursor, usage: { reads: 0 } };
    const key = await ctx.credential(input.accountId ?? `ai:${surface}`);
    if (!key) throw Object.assign(new Error(`${surface} panel: no credential`), { failure: missingCredential(input.accountId) });

    // Each run continues through the panel where the last one stopped; a new panel version starts again.
    const start = cursor.panelVersion === panelVersion && Number.isInteger(cursor.next) ? cursor.next! % questions.length : 0;
    const n = Math.min(questions.length, Math.max(1, Number(input.params.maxItems ?? questions.length)));
    const items: DiscoveryItem[] = [];
    let done = 0;
    for (let i = 0; i < n; i++) {
      const q = questions[(start + i) % questions.length]!;
      const ans = surface === "openai" ? await askOpenAI(ctx, key, model, q.text) : surface === "anthropic" ? await askAnthropic(ctx, key, model, q.text) : await askPerplexity(ctx, key, model, q.text);
      if ("kind" in ans) {
        // Keep what was already asked (each call is billed); stop at the first failure.
        if (!items.length) throw fail(ctx, surface, ans);
        break;
      }
      if ("class" in ans) {
        if (!items.length) throw Object.assign(new Error(`${surface}: ${ans.message}`), { failure: ans });
        break;
      }
      done++;
      const citedDomains = uniq(ans.cited.map(domainOf).filter((d): d is string => !!d));
      const observedAt = ctx.now().toISOString();
      items.push({
        externalId: `${panelVersion}:${surface}:${q.id}:${await sha256Hex(`${observedAt}:${ans.text}`).then((h) => h.slice(0, 16))}`,
        observedAt,
        url: ans.cited[0] ?? `urn:ai-panel:${surface}:${q.id}`,
        text: ans.text,
        kind: "answer",
        meta: {
          surface, model, question: q.text, questionId: q.id, panelVersion,
          observationClass: "api_observation",
          citedUrls: ans.cited, consultedUrls: ans.consulted,
          citedDomains: citedDomains.filter((d) => !isLegiit(d)),
          legiitCited: citedDomains.some(isLegiit),
          mentionsLegiit: /\blegiit\b/i.test(ans.text) || citedDomains.some(isLegiit),
          statedFacts: statedFacts(ans.text, checks),
        },
      });
    }
    return { items, cursor: { panelVersion, next: (start + done) % questions.length }, usage: { reads: done } };
  },
};
