import { describe, expect, it } from "vitest";
import { ANSWER_SURFACES, SETUP_SETTINGS, parsePanelModelLines, parseSetupSetting, recordedPanelModels } from "./setup-settings";
import { SURFACES } from "../providers/ai-answers";

describe("setup settings", () => {
  it("covers exactly the two settings the engine reads, and the panel's surfaces are the adapter's", () => {
    expect(SETUP_SETTINGS.map((d) => d.key)).toEqual(["outreach.sender", "ai.panel.models"]);
    expect([...SURFACES]).toEqual([...ANSWER_SURFACES]);
  });

  it("a sender needs a name; the postal and reply addresses are optional, and a reply address is an email", () => {
    expect(parseSetupSetting("outreach.sender", { name: " Legiit ", postalAddress: "100 Example Avenue, Springfield, IL 62701, USA", replyAddress: "" })).toEqual({ ok: true, value: { name: "Legiit", postalAddress: "100 Example Avenue, Springfield, IL 62701, USA", replyAddress: null } });
    expect(parseSetupSetting("outreach.sender", { name: "" })).toMatchObject({ ok: false, errors: [expect.stringMatching(/name/)] });
    expect(parseSetupSetting("outreach.sender", { name: "Legiit", replyAddress: "not an address" })).toMatchObject({ ok: false, errors: [expect.stringMatching(/replyAddress: .*email/)] });
  });

  it("panel models name known surfaces with a model id, never a key", () => {
    expect(parseSetupSetting("ai.panel.models", { openai: "example-search-model-1" })).toEqual({ ok: true, value: { openai: "example-search-model-1" } });
    expect(parseSetupSetting("ai.panel.models", { gemini: "example-model" })).toMatchObject({ ok: false, errors: [expect.stringMatching(/unknown answer surface gemini/)] });
    expect(parseSetupSetting("ai.panel.models", {})).toMatchObject({ ok: false, errors: [expect.stringMatching(/at least one/)] });
    expect(parseSetupSetting("ai.panel.models", { openai: "sk-proj-0123456789abcdef" })).toMatchObject({ ok: false, errors: [expect.stringMatching(/looks like an API key/)] });
    expect(parseSetupSetting("ai.panel.models", { perplexity: "pplx-0123456789abcdef" })).toMatchObject({ ok: false });
  });

  it("reads the dashboard's lines and the recorded value", () => {
    expect(parsePanelModelLines("openai = example-search-model-1\n\n Perplexity: example-sonar\n")).toEqual({ ok: true, value: { openai: "example-search-model-1", perplexity: "example-sonar" } });
    expect(parsePanelModelLines("openai example")).toMatchObject({ ok: false, errors: ["Line 1: write surface = model id"] });
    expect(parsePanelModelLines("openai = a\nopenai = b")).toMatchObject({ ok: false, errors: ["Line 2: openai is named twice"] });
    expect(recordedPanelModels({ OpenAI: " m1 ", anthropic: "", perplexity: 3 })).toEqual({ openai: "m1" });
    expect(recordedPanelModels(null)).toEqual({});
  });
});
