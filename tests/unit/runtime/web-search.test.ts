/**
 * The gateway search client (src/runtime/web-search.ts) against the gateway's own wire format: the real SDK client
 * with only the network replaced. Operation "web.search.query".
 */
import { describe, expect, it } from "vitest";
import { createGateway } from "@ai-sdk/gateway";
import { createGatewaySearch, WebSearchFailed, type ProviderCharge } from "../../../src/runtime/web-search";

const RESULT = { id: "s1", results: [{ title: "Need SEO help", url: "https://community.shopify.com/t/need-seo/101", snippet: "We need to hire", date: "2026-12-16", lastUpdated: "2026-12-18" }, { title: "No link", url: "javascript:alert(1)", snippet: "x" }] };
const answer = (q: string, result: unknown = RESULT) => ({
  content: [
    { type: "tool-call", toolCallId: "c1", toolName: "web_search", input: JSON.stringify({ query: q }), providerExecuted: true },
    { type: "tool-result", toolCallId: "c1", toolName: "web_search", result, providerExecuted: true },
  ],
  finishReason: { unified: "tool-calls", raw: "tool_use" },
  usage: { inputTokens: { total: 600 }, outputTokens: { total: 60 } },
  providerMetadata: { gateway: { cost: "0.00606", generationId: "gen_abc" } },
  warnings: [],
});

function client(respond: (model: string, body: any) => Response) {
  const calls: Array<{ url: string; model: string; body: any }> = [];
  const charges: ProviderCharge[] = [];
  const gateway = createGateway({
    apiKey: "test",
    fetch: (async (u: string | URL | Request, init?: RequestInit) => {
      const model = String(new Headers(init?.headers).get("ai-language-model-id"));
      const body = JSON.parse(String(init?.body));
      calls.push({ url: String(u), model, body });
      return respond(model, body);
    }) as typeof fetch,
  });
  return { calls, charges, port: createGatewaySearch(gateway, { models: async () => ["a/cheap", "b/other"], onCharge: async (c) => void charges.push(c) }) };
}
const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { "content-type": "application/json" } });

describe("web search through the model gateway", () => {
  it("asks exactly the query with the search tool, returns the tool's own results and records what it cost", async () => {
    const { port, calls, charges } = client((_m, b) => json(answer(JSON.stringify(b).match(/Query: ([^"\\]+)/)?.[1] ?? "?")));
    const r = await port.search({ query: "looking to hire someone for seo", maxResults: 10, recency: "month", includeDomains: ["community.shopify.com"] });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toMatch(/^https:\/\/ai-gateway\.vercel\.sh\//);
    expect(calls[0]!.model).toBe("a/cheap");
    expect(JSON.stringify(calls[0]!.body)).toContain("perplexity_search");
    expect(JSON.stringify(calls[0]!.body)).toContain("community.shopify.com");
    expect(r.askedAs).toBe("looking to hire someone for seo");
    expect(r.hits).toEqual([{ url: "https://community.shopify.com/t/need-seo/101", title: "Need SEO help", snippet: "We need to hire", publishedAt: "2026-12-16T00:00:00.000Z" }]);
    expect(r).toMatchObject({ costUsd: 0.00606, reference: "gen_abc", modelId: "a/cheap" });
    expect(charges).toEqual([expect.objectContaining({ kind: "search", costUsd: 0.00606, reference: "gen_abc", ok: true })]);
  });
  it("hands over to the next approved model when one fails, and stops at once when the account has no credit", async () => {
    const down = client((m, _b) => (m === "a/cheap" ? json({ error: { message: "overloaded", type: "internal_server_error" } }, 503) : json(answer("q"))));
    expect((await down.port.search({ query: "q", maxResults: 5 })).modelId).toBe("b/other");
    const broke = client(() => json({ error: { message: "Insufficient credits", type: "insufficient_credits" } }, 402));
    const e = await broke.port.search({ query: "q", maxResults: 5 }).catch((x) => x);
    expect(e).toBeInstanceOf(WebSearchFailed);
    expect(e.failure.class).toBe("credits_exhausted");
    expect(broke.calls).toHaveLength(1);
  });
  it("a search that errors is a failure, never an empty result, and is still recorded", async () => {
    const x = client(() => json(answer("q", { error: "rate_limit", statusCode: 429, message: "slow down" })));
    await expect(x.port.search({ query: "q", maxResults: 5 })).rejects.toThrow(/rate_limit/);
    expect(x.charges.every((c) => !c.ok)).toBe(true);
    expect(x.charges.length).toBe(2);
  });
});
