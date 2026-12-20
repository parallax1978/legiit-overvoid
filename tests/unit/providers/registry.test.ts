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
    for (const k of allHostKeys()) expect(() => productionBaseUrl(k, Object.fromEntries(allHostKeys().map((h) => [`OV_HOST_${h.replace(/[^a-z0-9]/gi, "_").toUpperCase()}`, `https://${h}.example`])))).not.toThrow();
  });

  it("starts an operation the platform does not allow, or whose rules are unverified, as blocked or awaiting review", () => {
    const restricted = ADAPTERS.flatMap((a) => a.operations).filter((o) => o.restriction.automated === "not_allowed" || o.restriction.automated === "unverified");
    expect(restricted.length).toBeGreaterThan(0);
    for (const o of restricted) expect(restrictedCapability(o)?.status, o.id).toBe(o.restriction.automated === "not_allowed" ? "blocked" : "needs_review");
  });
});
