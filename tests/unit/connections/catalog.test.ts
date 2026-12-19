import { describe, it, expect } from "vitest";
import { ADAPTERS } from "../../../src/providers/registry";
import { API_KEY_PROVIDERS, APP_KEYS, NO_CREDENTIAL, PRODUCT_CHANNEL, PRODUCT_SIGN_IN, SIGN_INS, SIGN_IN_IDS, UNVERIFIED, namesExcludedBrand } from "../../../src/connections/catalog";

describe("connection catalog", () => {
  it("every adapter is covered by exactly one way to get its credential, or is listed as unverified or credential-free", () => {
    for (const a of ADAPTERS) {
      const ways = [PRODUCT_SIGN_IN[a.id] ? 1 : 0, API_KEY_PROVIDERS[a.id] ? 1 : 0, UNVERIFIED[a.id] ? 1 : 0, (NO_CREDENTIAL as readonly string[]).includes(a.id) ? 1 : 0].reduce((x, y) => x + y, 0);
      expect(ways, a.id).toBe(1);
    }
  });
  it("channels match what each adapter's operations declare", () => {
    for (const [provider, channel] of Object.entries(PRODUCT_CHANNEL)) {
      const a = ADAPTERS.find((x) => x.id === provider);
      expect(a, provider).toBeDefined();
      expect(new Set(a!.operations.map((o) => o.channel)), provider).toEqual(new Set([channel]));
    }
    for (const p of [...Object.keys(PRODUCT_SIGN_IN), ...Object.keys(API_KEY_PROVIDERS)]) expect(PRODUCT_CHANNEL[p], p).toBeDefined();
  });
  it("every sign-in cites first-party pages read on the build date and names scopes for each product", () => {
    for (const id of SIGN_IN_IDS) {
      const s = SIGN_INS[id];
      expect(s.sources.length).toBeGreaterThan(0);
      for (const src of s.sources) {
        expect(src.url).toMatch(/^https:\/\//);
        expect(src.readAt).toBe("2026-12-19");
      }
      for (const p of Object.keys(s.products)) expect(s.products[p]!.length, `${id}/${p}`).toBeGreaterThan(0);
    }
  });
  it("YouTube asks for exactly the scopes the adapter's operations name", async () => {
    const { SCOPES } = await import("../../../src/providers/youtube/adapter");
    expect(new Set(SIGN_INS.google.products.youtube)).toEqual(new Set(Object.values(SCOPES).flat()));
  });
  it("application keys are the ones the adapters read", () => {
    expect(Object.keys(APP_KEYS).sort()).toEqual(["ai:anthropic", "ai:openai", "ai:perplexity", "app:facebook", "app:googleads", "app:microsoftads", "app:x", "app:youtube"]);
    expect(UNVERIFIED["app:reddit"]).toBeDefined();
  });
  it("recognises the excluded brand however it is written", () => {
    for (const v of ["Superstar SEO", "superstar-seo.com", "SUPERSTAR_SEO", "https://www.superstarseo.com/"]) expect(namesExcludedBrand(v), v).toBe(true);
    expect(namesExcludedBrand("Legiit", "Superstar Marketing", null)).toBe(false);
  });
});
