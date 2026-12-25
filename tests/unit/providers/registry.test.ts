import { describe, expect, it } from "vitest";
import { ADAPTERS, allHostKeys, productionBaseUrl, unconfiguredHosts, HostNotConfigured } from "../../../src/providers/registry";
import { createRegistry } from "../../../src/engine/deps";
import { restrictedCapability } from "../../../src/providers/types";

const SPEND = new Set(["none", "reduce_or_stop", "may_commit_or_increase", "provider_plan_or_billing"]);

describe("provider registry (plan section 9, items 9 and 16)", () => {
  it("lists every adapter once and every operation id once", () => {
    expect(new Set(ADAPTERS.map((a) => a.id)).size).toBe(ADAPTERS.length);
    const ids = ADAPTERS.flatMap((a) => a.operations.map((o) => o.id));
    expect(new Set(ids).size).toBe(ids.length);
    const reg = createRegistry(ADAPTERS);
    for (const id of ids) expect(reg.op(id)?.spec.id).toBe(id);
  });

  it("tags every operation with its spend effect, action kinds, verification and a dated restriction", () => {
    for (const a of ADAPTERS)
      for (const o of a.operations) {
        expect(SPEND.has(o.spendEffect), `${o.id} spend effect`).toBe(true);
        expect(o.provider, o.id).toBe(a.id);
        if (!o.isRead) expect(o.actionKinds.length, `${o.id} action kinds`).toBeGreaterThan(0);
        expect(o.restriction.sources.length, `${o.id} restriction sources`).toBeGreaterThan(0);
        for (const s of o.restriction.sources) expect(s.readAt, `${o.id} source date`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(o.endpoint.url, `${o.id} endpoint`).toMatch(/^(https:\/\/|\{[a-z ]+\})/i); // a public URL the source names
      }
  });

  it("never offers an operation that changes a provider plan or billing (OD-26)", () => {
    for (const a of ADAPTERS) for (const o of a.operations) expect(o.spendEffect, o.id).not.toBe("provider_plan_or_billing");
  });

  it("resolves every host to a documented https base URL or names the setting it needs", () => {
    const missing = unconfiguredHosts({});
    expect(missing.map((m) => m.hostKey).sort()).toEqual(["activecampaign", "blog", "catalog", "placements", "site"]);
    // The site API is this deployment's own: its base follows from OV_PUBLIC_URL unless OV_HOST_SITE says otherwise.
    expect(productionBaseUrl("site", { OV_PUBLIC_URL: "https://overvoid.example/" })).toBe("https://overvoid.example/api/site/v1");
    expect(productionBaseUrl("site", { OV_PUBLIC_URL: "https://overvoid.example", OV_HOST_SITE: "https://api.example/site/v1" })).toBe("https://api.example/site/v1");
    expect(() => productionBaseUrl("site", { OV_PUBLIC_URL: "http://overvoid.example" })).toThrow(HostNotConfigured);
    for (const key of allHostKeys().filter((h) => !missing.some((m) => m.hostKey === h))) expect(productionBaseUrl(key, {}), key).toMatch(/^https:\/\/[a-z0-9.-]+/);
    expect(() => productionBaseUrl("blog", {})).toThrow(HostNotConfigured);
    expect(productionBaseUrl("activecampaign", { OV_HOST_ACTIVECAMPAIGN: "https://example.api-us1.com/" })).toBe("https://example.api-us1.com");
    expect(() => productionBaseUrl("blog", { OV_HOST_BLOG: "http://insecure.example" })).toThrow(/https/);
    expect(productionBaseUrl("x", {})).toBe("https://api.x.com");
    // Any https address may be set for a host, except a pinned one: Matomo's token goes to Legiit's own installation only.
    const everySet = Object.fromEntries(allHostKeys().map((h) => [`OV_HOST_${h.replace(/[^a-z0-9]/gi, "_").toUpperCase()}`, `https://${h}.example`]));
    for (const k of allHostKeys().filter((h) => h !== "matomo")) expect(() => productionBaseUrl(k, everySet)).not.toThrow();
    expect(() => productionBaseUrl("matomo", everySet)).toThrow(/must be https:\/\/analytics\.legiit\.com/);
    expect(productionBaseUrl("matomo", { ...everySet, OV_HOST_MATOMO: "https://analytics.legiit.com" })).toBe("https://analytics.legiit.com");
  });

  it("outside production only emulator hosts named explicitly are used: no documented default, no real provider or Legiit host", () => {
    // Nothing falls back to a documented real host: every host key waits for its emulator setting.
    expect(unconfiguredHosts({}, ADAPTERS, "emulator").map((m) => m.hostKey).sort()).toEqual([...allHostKeys()].sort());
    expect(() => productionBaseUrl("x", {}, "emulator")).toThrow(/outside production every provider host is an emulator: set OV_HOST_X/);
    expect(productionBaseUrl("x", { OV_HOST_X: "https://x.emulator.example/" }, "emulator")).toBe("https://x.emulator.example");
    // A real provider host or production Legiit is refused, however it is configured; production accepts the same.
    expect(() => productionBaseUrl("x", { OV_HOST_X: "https://api.x.com" }, "emulator")).toThrow(/api\.x\.com, a real provider or Legiit host/);
    expect(() => productionBaseUrl("blog", { OV_HOST_BLOG: "https://api.legiit.com/blog/v1" }, "emulator")).toThrow(/real provider or Legiit host/);
    expect(() => productionBaseUrl("legiit", { OV_HOST_LEGIIT: "https://legiit.com" }, "emulator")).toThrow(/real provider or Legiit host/);
    expect(productionBaseUrl("x", { OV_HOST_X: "https://api.x.com" })).toBe("https://api.x.com");
    // The deployment's own site API follows from its public address in every environment.
    expect(productionBaseUrl("site", { OV_PUBLIC_URL: "https://overvoid-staging.example" }, "emulator")).toBe("https://overvoid-staging.example/api/site/v1");
    // Every key named with an emulator: nothing is missing.
    const all = Object.fromEntries(allHostKeys().map((h) => [`OV_HOST_${h.replace(/[^a-z0-9]/gi, "_").toUpperCase()}`, `https://${h}.emulator.example`]));
    expect(unconfiguredHosts(all, ADAPTERS, "emulator")).toEqual([]);
  });

  it("starts an operation the platform does not allow, or whose rules are unverified, as blocked or awaiting review", () => {
    const restricted = ADAPTERS.flatMap((a) => a.operations).filter((o) => o.restriction.automated === "not_allowed" || o.restriction.automated === "unverified");
    expect(restricted.length).toBeGreaterThan(0);
    for (const o of restricted) expect(restrictedCapability(o)?.status, o.id).toBe(o.restriction.automated === "not_allowed" ? "blocked" : "needs_review");
  });
});
