/**
 * A check the provider refused is said as that, with what settles it. Before this, an account whose every check X
 * had refused for lack of credit read "The first checks are still running" for as long as the refusal lasted.
 */
import { describe, expect, it } from "vitest";
import { integration } from "../../../src/connections/integrations";
import { deriveView, refusedCheck, type Facts } from "../../../src/web/dashboard/integrations";

const OPS = ["x.posts.create", "x.mentions.read", "x.search.recent", "x.users.posts", "x.posts.lookup"];
const AT = "2026-12-26T09:34:22.298Z";
const NO_CREDIT = "credits_exhausted: X reports the API credits are used up (credits-depleted).";
const FIRST = "waiting for this operation's first read-only check, which runs at the next pulse after the grant";

/** One X account, connected, with five kinds of work allowed and each in the given state. */
const facts = (status: string, fix: string | null): Facts =>
  ({
    settings: new Map(),
    appKeys: new Map([["app:x", { updatedAt: AT, by: null }]]),
    conns: {
      accounts: [{ id: "x:1", identity: "legiit", channel: "x", provider: "x", name: "@example", externalId: "1", grant: { id: "g", operations: OPS, exclusions: [], audiences: [] } }],
      connections: [{ id: "c", provider: "x", identity: "legiit", status: "connected", authKind: "oauth", products: ["x"], scopes: [], expiresAt: null, lastCheckedAt: AT, lastError: null }],
      capabilities: OPS.map((operation) => ({ operation, accountId: "x:1", status, lastCheckAt: AT, fix, restriction: {} })),
    },
    unbound: [],
    checks: new Map(),
    steps: new Map(),
    panelModels: {},
    ai: { configured: true, certified: 1 },
    tagVisits: false,
  }) as unknown as Facts;

describe("a check the provider refused", () => {
  it("is named, with what settles it, and is never shown as a check still running", () => {
    const v = deriveView(integration("x")!, facts("degraded", NO_CREDIT));
    expect(v.status).toBe("limited");
    expect(v.summary).toBe("X refused the check because its API credit is used up or capped. Add credit at X, then press Check now.");
    expect(v.summary).not.toMatch(/still running|credits_exhausted|credits-depleted/);
    expect(v.lastCheck?.ok).toBe(false);
    const allowed = v.capabilities.filter((c) => OPS.includes(c.id));
    expect(allowed).toHaveLength(OPS.length);
    for (const c of allowed) expect(c).toMatchObject({ state: "waiting", failure: "credits_exhausted", detail: v.summary });
  });

  it("a first check that has not run yet still reads as running, and is not a failure", () => {
    const v = deriveView(integration("x")!, facts("needs_connection", FIRST));
    expect(v.summary).toBe("Allowed. The first checks are still running.");
    expect(v.lastCheck?.ok).toBe(true);
    expect(v.capabilities.some((c) => c.failure)).toBe(false);
  });

  it("once the checks pass, nothing of it is left", () => {
    const v = deriveView(integration("x")!, facts("implemented_unverified", null));
    expect(v.status).toBe("active");
    expect(v.capabilities.some((c) => c.failure)).toBe(false);
  });

  it("reads the failure class the adapter wrote, and leaves every other note as it is", () => {
    expect(refusedCheck("X", NO_CREDIT)?.failure).toBe("credits_exhausted");
    expect(refusedCheck("X", "transient: fetch failed")).toEqual({ failure: "transient", detail: "X could not be reached at the last check. Overvoid checks again by itself." });
    expect(refusedCheck("X", "setup_required: the app is not attached to a project")).toEqual({ failure: "setup_required", detail: "X refused the check: the app is not attached to a project." });
    expect(refusedCheck("X", FIRST)).toBeNull();
    expect(refusedCheck("X", "no credential for this account")).toBeNull();
    expect(refusedCheck("X", "no operation is named x.foo; operations on a x account: x.posts.create. Correct the grant.")).toBeNull();
  });
});
