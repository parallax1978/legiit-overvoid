/**
 * Contract tests: the AI answer panel adapter against answer-engine emulators built from the documented shapes.
 * The router ledger is the judge of what reached each provider.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createAnswerEngineEmulator, type AnswerEngineEmulator, type EmulatedAnswer } from "../../../packages/emulators/src/ai-answers";
import { aiAnswersAdapter, AI_ANSWERS_OPERATIONS, OP_PANEL, statedFacts } from "@/providers/ai-answers";
import type { DiscoveryItem, ProviderContext } from "@/providers/types";
import { AI_PANEL } from "@/families/sources";

const KEYS = { openai: "made-up-openai-key", anthropic: "made-up-anthropic-key", perplexity: "made-up-pplx-key" };
const MODELS = { openai: "gpt-6.3-astra", anthropic: "claude-sonnet-5-5", perplexity: "perplexity/sonar" };
const Q = [
  { id: "q1", text: "Where can I hire someone for seo?" },
  { id: "q2", text: "How long is the Legiit Leads free trial?" },
  { id: "q3", text: "What is the best place to buy logo design services online?" },
];

let router: Router;
let emu: AnswerEngineEmulator;
let ctx: ProviderContext;
let answers: Record<string, EmulatedAnswer>;

beforeEach(() => {
  router = createRouter();
  answers = {
    q1: { text: "Fiverr and Upwork are common choices.", cited: [{ url: "https://www.fiverr.com/seo", title: "Fiverr" }, { url: "https://www.upwork.com/hire/seo", title: "Upwork" }], consulted: ["https://www.fiverr.com/seo", "https://www.upwork.com/hire/seo", "https://example.org/x"] },
    q2: { text: "Legiit Leads offers a 14-day free trial.", cited: [{ url: "https://legiitleads.com/plans", title: "Plans" }] },
    q3: { text: "Legiit lists logo designers.", cited: [{ url: "https://legiit.com/categories/design", title: "Legiit" }] },
  };
  emu = createAnswerEngineEmulator({ keys: KEYS, answer: (_s, q) => answers[Q.find((x) => x.text === q)!.id]! });
  for (const s of ["openai", "anthropic", "perplexity"] as const) router.register(emu.hosts[s], emu.handlers[s]);
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => ({ "ai-openai": KEYS.openai, "ai-anthropic": KEYS.anthropic, "ai-perplexity": KEYS.perplexity })[id] ?? null, now: () => new Date("2027-01-04T12:00:00Z") };
});

const read = (surface: string, params: Record<string, unknown> = {}, cursor: Record<string, unknown> = {}) =>
  aiAnswersAdapter.read!(ctx, { operation: OP_PANEL, accountId: `ai-${surface}`, externalAccountId: surface, cursor, params: { questions: Q, models: MODELS, panelVersion: "v1", checks: [{ key: "leads.trial_days", pattern: "(\\d+)[- ]day" }], ...params } });

describe("AI answer panel adapter", () => {
  it("declares one read-only operation with sources, and refuses writes", async () => {
    expect(AI_ANSWERS_OPERATIONS).toHaveLength(1);
    const op = AI_ANSWERS_OPERATIONS[0]!;
    expect(op).toMatchObject({ id: OP_PANEL, spendEffect: "none", actionKinds: [], isRead: true, readKind: "discovery" });
    expect(op.restriction.sources.length).toBeGreaterThan(3);
    const ex = await aiAnswersAdapter.execute(ctx, { operation: OP_PANEL, accountId: "ai-openai", externalAccountId: "openai", actionKey: "k", payload: {} });
    expect(ex).toMatchObject({ outcome: "failed", failure: { class: "policy_denial" } });
  });

  for (const surface of ["openai", "anthropic", "perplexity"] as const) {
    it(`${surface}: asks each question with web search, and records mentions, citations and stated facts as API observations`, async () => {
      const r = await read(surface);
      expect(r.items).toHaveLength(3);
      const [a1, a2, a3] = r.items as DiscoveryItem[];
      expect(a1!.meta).toMatchObject({ surface, model: MODELS[surface], observationClass: "api_observation", mentionsLegiit: false, legiitCited: false, panelVersion: "v1" });
      expect(a1!.meta!.citedDomains).toEqual(["fiverr.com", "upwork.com"]);
      expect(a2!.meta).toMatchObject({ mentionsLegiit: true, legiitCited: true, statedFacts: [{ key: "leads.trial_days", value: "14" }] });
      expect(a3!.meta!.citedDomains).toEqual([]);
      expect(r.cursor).toEqual({ panelVersion: "v1", next: 0 });
      const calls = router.ledger.filter((e) => e.host === emu.hosts[surface]);
      expect(calls).toHaveLength(3);
      if (surface === "openai") {
        expect(calls[0]!.body).toMatchObject({ tools: [{ type: "web_search" }], tool_choice: "required", include: ["web_search_call.action.sources"] });
        expect(a1!.meta!.consultedUrls).toHaveLength(3);
      }
      if (surface === "anthropic") expect(calls[0]!.body.tools[0]).toMatchObject({ type: "web_search_20250305", name: "web_search" });
      if (surface === "perplexity") expect(calls[0]!.body).toMatchObject({ model: "perplexity/sonar", tools: [{ type: "web_search" }] });
    });
  }

  it("continues through the panel where the last run stopped, and restarts on a new panel version", async () => {
    const r1 = await read("openai", { maxItems: 2 });
    expect((r1.items as DiscoveryItem[]).map((i) => i.meta!.questionId)).toEqual(["q1", "q2"]);
    const r2 = await read("openai", { maxItems: 2 }, r1.cursor);
    expect((r2.items as DiscoveryItem[]).map((i) => i.meta!.questionId)).toEqual(["q3", "q1"]);
    const r3 = await read("openai", { maxItems: 1, panelVersion: "v2" }, r2.cursor);
    expect((r3.items as DiscoveryItem[]).map((i) => i.meta!.questionId)).toEqual(["q1"]);
  });

  it("refuses without a recorded model, without a key, and for Gemini grounding (terms forbid analysing grounded results)", async () => {
    await expect(read("openai", { models: {} })).rejects.toMatchObject({ failure: { class: "setup_required" } });
    ctx.credential = async () => null;
    await expect(read("openai")).rejects.toMatchObject({ failure: { class: "missing_credential" } });
    await expect(aiAnswersAdapter.read!(ctx, { operation: OP_PANEL, accountId: "ai-gemini", externalAccountId: "gemini", cursor: {}, params: { questions: Q, models: { gemini: "x" } } })).rejects.toMatchObject({ failure: { class: "policy_denial" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("maps a rejected key to auth_expired with nothing logged, and keeps earlier answers when a later question fails", async () => {
    ctx.credential = async () => "wrong-key";
    const e = await read("anthropic").catch((x) => x);
    expect(e.failure.class).toBe("auth_expired");
    expect(JSON.stringify(e.failure)).not.toContain("wrong-key");
    ctx.credential = async (id) => (id === "ai-anthropic" ? KEYS.anthropic : null);
    answers.q2 = { ...answers.q2!, toolError: "too_many_requests" };
    const r = await read("anthropic");
    expect(r.items).toHaveLength(1);
    expect(r.cursor).toEqual({ panelVersion: "v1", next: 1 });
  });

  it("turns observations into findings: a competitor-only answer and a wrong stated fact; uncited praise records nothing", async () => {
    const r = await read("openai");
    const src = { id: "05-ai-search:ai.panel:ai-openai", kind: "ai.panel", config: { facts: { "leads.trial_days": "7" } } } as any;
    const fs = AI_PANEL.toFindings!(r.items as DiscoveryItem[], src, new Date("2027-01-04T12:00:00Z"));
    expect(fs.map((f) => f.kind).sort()).toEqual(["ai_competitor_only", "ai_wrong_fact"]);
    expect(fs.find((f) => f.kind === "ai_competitor_only")!.summary).toMatch(/API observation/);
    // The answer cited Legiit's own page for the wrong value: that page is where a correction would go.
    expect(fs.find((f) => f.kind === "ai_wrong_fact")!.meta).toMatchObject({ stated: "14", verified: "7", correctionUrl: "https://legiitleads.com/plans" });
    expect(statedFacts("A 7 day trial", [{ key: "k", pattern: "(\\d+) day" }, { key: "bad", pattern: "(" }])).toEqual([{ key: "k", value: "7" }]);
  });
});
