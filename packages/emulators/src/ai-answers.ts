/**
 * Answer-engine emulators for the AI answer panel, built from the documented response shapes (see
 * src/providers/ai-answers/adapter.ts SOURCES, read 2026-12-19):
 * - OpenAI Responses: POST /v1/responses -> { output: [ {type: "web_search_call", action: {type: "search",
 *   sources: [{type: "url", url}]}}, {type: "message", role: "assistant", content: [{type: "output_text", text,
 *   annotations: [{type: "url_citation", start_index, end_index, url, title}]}]} ] }.
 * - Anthropic Messages: POST /v1/messages -> { content: [ {type: "server_tool_use"}, {type:
 *   "web_search_tool_result", content: [{type: "web_search_result", url, title, page_age, encrypted_content}]},
 *   {type: "text", text, citations: [{type: "web_search_result_location", url, title, cited_text}]} ] }; a search
 *   error arrives inside a 200 as content {type: "web_search_tool_result_error", error_code}.
 * - Perplexity Agent API: POST /v1/agent -> { output: [ {type: "search_results", results: [{id, title, url}]},
 *   {type: "message", content: [{type: "output_text", text}]} ] } with [n] markers citing result n.
 * Every request needs the configured key; a wrong key answers 401.
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface EmulatedAnswer {
  text: string;
  cited: Array<{ url: string; title: string }>;
  consulted?: string[];
  /** Anthropic only: the search failed inside a 200 with this error code. */
  toolError?: string;
}

export interface AnswerEngineEmulator {
  hosts: { openai: string; anthropic: string; perplexity: string };
  handlers: Record<"openai" | "anthropic" | "perplexity", (req: EmulatedRequest) => EmulatedResponse>;
  /** Answer for a question on a surface (default: a generic answer citing nothing). */
  answer: (surface: string, question: string) => EmulatedAnswer;
  keys: Record<string, string>;
  calls: Array<{ surface: string; model: string; question: string; body: any }>;
}

export function createAnswerEngineEmulator(opts: { keys: Record<string, string>; answer?: (surface: string, question: string) => EmulatedAnswer }): AnswerEngineEmulator {
  const calls: AnswerEngineEmulator["calls"] = [];
  const answer: (surface: string, question: string) => EmulatedAnswer = opts.answer ?? (() => ({ text: "There are several marketplaces for this.", cited: [] }));
  const emu: AnswerEngineEmulator = {
    hosts: { openai: "openai.emulator.local", anthropic: "anthropic.emulator.local", perplexity: "perplexity.emulator.local" },
    keys: opts.keys,
    answer,
    calls,
    handlers: {
      openai(req) {
        if (req.method !== "POST" || req.url.pathname !== "/v1/responses") return json(404, { error: { message: "not found" } });
        if (bearer(req) !== opts.keys.openai) return json(401, { error: { message: "Incorrect API key provided", type: "invalid_request_error" } });
        const b = req.body ?? {};
        if (!Array.isArray(b.tools) || !b.tools.some((t: any) => t?.type === "web_search")) return json(400, { error: { message: "web_search tool expected by this emulator" } });
        calls.push({ surface: "openai", model: b.model, question: String(b.input), body: b });
        const a = answer("openai", String(b.input));
        const include = Array.isArray(b.include) && b.include.includes("web_search_call.action.sources");
        return json(200, {
          id: `resp_${calls.length}`, object: "response", model: b.model,
          output: [
            { type: "web_search_call", id: `ws_${calls.length}`, status: "completed", action: { type: "search", query: String(b.input), ...(include ? { sources: (a.consulted ?? a.cited.map((c) => c.url)).map((url) => ({ type: "url", url })) } : {}) } },
            { type: "message", role: "assistant", content: [{ type: "output_text", text: a.text, annotations: a.cited.map((c, i) => ({ type: "url_citation", start_index: i, end_index: i + 1, url: c.url, title: c.title })) }] },
          ],
        });
      },
      anthropic(req) {
        if (req.method !== "POST" || req.url.pathname !== "/v1/messages") return json(404, { type: "error", error: { type: "not_found_error" } });
        if (req.headers.get("x-api-key") !== opts.keys.anthropic) return json(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } });
        if (!req.headers.get("anthropic-version")) return json(400, { type: "error", error: { type: "invalid_request_error", message: "anthropic-version header is required" } });
        const b = req.body ?? {};
        const q = String(b.messages?.[0]?.content ?? "");
        calls.push({ surface: "anthropic", model: b.model, question: q, body: b });
        const a = answer("anthropic", q);
        const result = a.toolError
          ? { type: "web_search_tool_result", tool_use_id: "srvtoolu_1", content: { type: "web_search_tool_result_error", error_code: a.toolError } }
          : { type: "web_search_tool_result", tool_use_id: "srvtoolu_1", content: (a.consulted ?? a.cited.map((c) => c.url)).map((url) => ({ type: "web_search_result", url, title: url, encrypted_content: "x", page_age: null })) };
        return json(200, {
          id: `msg_${calls.length}`, type: "message", role: "assistant", model: b.model,
          content: [
            { type: "text", text: "I'll search for that." },
            { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: q } },
            result,
            ...(a.toolError ? [{ type: "text", text: a.text }] : [{ type: "text", text: a.text, citations: a.cited.map((c) => ({ type: "web_search_result_location", url: c.url, title: c.title, cited_text: a.text.slice(0, 150), encrypted_index: "x" })) }]),
          ],
          usage: { input_tokens: 10, output_tokens: 20, server_tool_use: { web_search_requests: a.toolError ? 0 : 1 } },
        });
      },
      perplexity(req) {
        if (req.method !== "POST" || req.url.pathname !== "/v1/agent") return json(404, { error: { message: "not found" } });
        if (bearer(req) !== opts.keys.perplexity) return json(401, { error: { message: "Invalid API key", type: "invalid_api_key", code: 401 } });
        const b = req.body ?? {};
        if (b.model === "sonar") return json(400, { error: { message: "model sonar is not available on the Agent API", type: "invalid_request", code: 400 } });
        calls.push({ surface: "perplexity", model: b.model, question: String(b.input), body: b });
        const a = answer("perplexity", String(b.input));
        const all = a.consulted ?? a.cited.map((c) => c.url);
        const results = all.map((url, i) => ({ id: i + 1, title: url, url, snippet: "", date: null, last_updated: null, source: "web" }));
        const markers = a.cited.map((c) => `[${all.indexOf(c.url) + 1}]`).join("");
        return json(200, { id: `agent_${calls.length}`, output: [{ type: "search_results", results }, { type: "message", content: [{ type: "output_text", text: `${a.text}${markers ? ` ${markers}` : ""}` }] }] });
      },
    },
  };
  return emu;
}
