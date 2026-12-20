/**
 * Contract tests: the push and on-site placements connector against the emulator of Overvoid's contract
 * (docs/contracts/placements-api.md, packages/emulators/src/placements.ts). Legiit has not implemented the contract,
 * so every operation is declared unverified and the production host fails closed until it is configured.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createPlacementsEmulator, type PlacementsEmulator } from "../../../packages/emulators/src/placements";
import { HOSTS, PLACEMENTS_OPERATIONS, placementsAdapter, placementsExternalRefFor as externalRefFor } from "@/providers/placements";
import { HostNotConfigured, productionBaseUrl, unconfiguredHosts } from "@/providers/registry";
import { restrictedCapability, type ProviderContext } from "@/providers/types";

const API = "placements.emulator.local";
const PUSH = "push.campaigns.send";
const PLACE = "placements.create";
const L = "https://legiit.com";

let now: Date;
let router: Router;
let emu: PlacementsEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;

beforeEach(() => {
  now = new Date("2026-12-20T12:00:00Z");
  router = createRouter();
  emu = createPlacementsEmulator({ now: () => now });
  router.register(API, emu.handle);
  emu.tokens.set("push-token", ["push:send", "push:read", "placements:write", "placements:read"]);
  emu.tokens.set("read-only-token", ["push:read", "placements:read"]);
  emu.segments.set("seg-buyers", { id: "seg-buyers", name: "Opted-in buyers", platform: "web", subscribers: 1200, intents: ["buyers_of_services"], sellerOnly: false, record: "legiit notification opt-ins", limits: { titleMaxChars: 50, bodyMaxChars: 120 } });
  creds = { "acct-push": "push-token" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const pushPayload = (over: Record<string, unknown> = {}) => ({ segmentIds: ["seg-buyers"], title: "Find a technical SEO audit", text: "Vetted SEO audits from sellers with delivered orders.", link: `${L}/categories/seo?ov=c1`, ...over });
const placementPayload = (over: Record<string, unknown> = {}) => ({ title: "Need an SEO audit?", text: "Compare audits by delivered orders.", link: `${L}/categories/seo?ov=p1`, intents: ["buyers_of_services"], endsAt: "2026-12-27T12:00:00Z", ...over });
const exec = (operation: string, payload: Record<string, unknown>, actionKey = "act-1", accountId = "acct-push") => placementsAdapter.execute(ctx, { operation, accountId, externalAccountId: "legiit", actionKey, payload } as any);
const recon = (operation: string, externalId: string | null, actionKey = "act-1") => placementsAdapter.reconcile(ctx, { operation, accountId: "acct-push", externalAccountId: "legiit", actionKey, externalId } as any);
const writes = () => router.effects(API, "POST");

describe("placements connector: declarations", () => {
  it("declares two writes and two metric reads on the push channel, each unverified until Legiit implements the contract", () => {
    expect(PLACEMENTS_OPERATIONS.map((o) => o.id)).toEqual([PUSH, "push.campaigns.read", PLACE, "placements.read"]);
    for (const op of PLACEMENTS_OPERATIONS) {
      expect(op.channel).toBe("push");
      expect(op.spendEffect).toBe("none");
      expect(op.restriction.automated).toBe("unverified");
      expect(op.restriction.sources[0]!.url).toBe("docs/contracts/placements-api.md");
      expect(restrictedCapability(op)?.status).toBe("needs_review");
      expect(op.endpoint.url.startsWith(HOSTS.placements!)).toBe(true);
    }
    expect(PLACEMENTS_OPERATIONS.find((o) => o.id === PUSH)).toMatchObject({ actionKinds: ["newsletter", "return_campaign"], verification: "private_evidence", isRead: false });
    expect(PLACEMENTS_OPERATIONS.find((o) => o.id === PLACE)).toMatchObject({ actionKinds: ["original"], verification: "provider_read", isRead: false });
    expect(PLACEMENTS_OPERATIONS.filter((o) => o.isRead).every((o) => o.readKind === "metrics")).toBe(true);
  });

  it("the production host is unconfigured until Legiit ships it: the base URL refuses and the preflight lists the fix", () => {
    expect(() => productionBaseUrl("placements", {})).toThrow(HostNotConfigured);
    expect(unconfiguredHosts({}).find((h) => h.hostKey === "placements")?.fix).toMatch(/OV_HOST_PLACEMENTS/);
    expect(productionBaseUrl("placements", { OV_HOST_PLACEMENTS: "https://legiit.com/api/overvoid/placements/v1/" })).toBe("https://legiit.com/api/overvoid/placements/v1");
  });
});

describe("push campaigns", () => {
  it("sends one campaign to the named segment, then verifies it from Legiit's send record", async () => {
    const r = await exec(PUSH, pushPayload());
    expect(r).toMatchObject({ outcome: "submitted", externalId: "pc_1" });
    const ref = await externalRefFor("act-1");
    expect(writes()).toHaveLength(1);
    expect(writes()[0]!.body).toEqual({ externalRef: ref, segmentId: "seg-buyers", title: "Find a technical SEO audit", body: "Vetted SEO audits from sellers with delivered orders.", url: `${L}/categories/seo?ov=c1` });
    expect(await recon(PUSH, "pc_1")).toMatchObject({ state: "submitted", evidence: { status: "queued" } });
    emu.deliver("pc_1", { delivered: 1100, clicked: 40, failed: 100 });
    expect(await recon(PUSH, "pc_1")).toMatchObject({ state: "verified", externalId: "pc_1", evidence: { status: "sent", segmentId: "seg-buyers", stats: { sent: 1200 } } });
  });

  it("a cancelled campaign, or one sent to nobody, is failed", async () => {
    await exec(PUSH, pushPayload());
    emu.reject("pc_1", "cancelled by staff");
    expect(await recon(PUSH, "pc_1")).toMatchObject({ state: "failed", evidence: { reason: expect.stringMatching(/cancelled/) } });
    await exec(PUSH, pushPayload(), "act-2");
    emu.deliver("pc_2", { sent: 0 });
    expect(await recon(PUSH, "pc_2", "act-2")).toMatchObject({ state: "failed", evidence: { reason: expect.stringMatching(/nobody/) } });
  });

  it("a timeout after Legiit took the campaign is reconciled by externalRef, and a retry with the same key creates nothing new", async () => {
    router.inject({ host: API, method: "POST", path: "/push/campaigns", kind: "timeout_after_success" });
    expect(await exec(PUSH, pushPayload())).toMatchObject({ outcome: "unknown" });
    expect(emu.campaigns.size).toBe(1);
    expect(await recon(PUSH, null)).toMatchObject({ state: "submitted", evidence: { campaignId: "pc_1" } });
    const lookup = router.ledger.at(-1)!;
    expect(lookup).toMatchObject({ method: "GET", path: "/push/campaigns", query: { externalRef: await externalRefFor("act-1") } });
    expect(await exec(PUSH, pushPayload())).toMatchObject({ outcome: "submitted", externalId: "pc_1" });
    expect(emu.campaigns.size).toBe(1);
  });

  it("no object for the reference is not_found; a failed lookup is unknown", async () => {
    expect(await recon(PUSH, null, "never-sent")).toMatchObject({ state: "not_found" });
    expect(await recon(PUSH, "pc_404")).toMatchObject({ state: "not_found" });
    router.inject({ host: API, path: "/push/campaigns", kind: "status", status: 503 });
    expect(await recon(PUSH, null)).toMatchObject({ state: "unknown" });
  });

  it("refuses before any call: no segment, several segments, no title or body, a non-https link, no credential", async () => {
    expect(await exec(PUSH, pushPayload({ segmentIds: [] }))).toMatchObject({ outcome: "failed", failure: { class: "setup_required", message: expect.stringMatching(/no push segment/) } });
    expect(await exec(PUSH, pushPayload({ segmentIds: ["a", "b"] }))).toMatchObject({ outcome: "failed", failure: { class: "setup_required" } });
    expect(await exec(PUSH, pushPayload({ title: "" }))).toMatchObject({ outcome: "failed", failure: { class: "content_defect" } });
    expect(await exec(PUSH, pushPayload({ link: "http://legiit.com/x" }))).toMatchObject({ outcome: "failed", failure: { class: "content_defect", message: expect.stringMatching(/https/) } });
    expect(await exec(PUSH, pushPayload(), "act-1", "acct-none")).toMatchObject({ outcome: "failed", failure: { class: "missing_credential" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("maps Legiit's refusals: field limits to a content defect, an unknown segment or missing scope to setup, a disallowed destination to policy", async () => {
    const long = await exec(PUSH, pushPayload({ title: "x".repeat(51) }));
    expect(long).toMatchObject({ outcome: "failed", failure: { class: "content_defect", message: expect.stringMatching(/title: at most 50/) } });
    expect(await exec(PUSH, pushPayload({ segmentIds: ["seg-gone"] }), "act-2")).toMatchObject({ outcome: "failed", failure: { class: "setup_required", message: expect.stringMatching(/segment/) } });
    expect(await exec(PUSH, pushPayload({ link: "https://elsewhere.example/x" }), "act-3")).toMatchObject({ outcome: "failed", failure: { class: "policy_denial" } });
    creds["acct-push"] = "read-only-token";
    expect(await exec(PUSH, pushPayload(), "act-4")).toMatchObject({ outcome: "failed", failure: { class: "setup_required", message: expect.stringMatching(/scope/) } });
    expect(emu.campaigns.size).toBe(0);
  });

  it("a reused idempotency key with another body is a hard refusal, never a second campaign", async () => {
    await exec(PUSH, pushPayload());
    expect(await exec(PUSH, pushPayload({ text: "Different body." }))).toMatchObject({ outcome: "failed", failure: { class: "hard_refusal" } });
    expect(emu.campaigns.size).toBe(1);
  });

  it("metrics come from push.campaigns.read; a statistic Legiit does not report is null, never zero", async () => {
    await exec(PUSH, pushPayload());
    emu.deliver("pc_1", { clicked: 40 });
    const { items } = await placementsAdapter.metrics!(ctx, { operation: PUSH, accountId: "acct-push", externalIds: ["pc_1", "pc_gone"] } as any);
    const by = Object.fromEntries(items.map((i) => [i.metric, i.value]));
    expect(by).toEqual({ sent: 1200, delivered: null, clicks: 40, failed: null });
    expect(router.ledger.filter((e) => e.method === "GET").map((e) => e.path)).toEqual(["/push/campaigns/pc_1", "/push/campaigns/pc_gone"]);
    router.inject({ host: API, path: "/push/campaigns/pc_1", kind: "status", status: 500 });
    await expect(placementsAdapter.metrics!(ctx, { operation: "push.campaigns.read", accountId: "acct-push", externalIds: ["pc_1"] } as any)).rejects.toMatchObject({ failure: { class: expect.any(String) } });
  });
});

describe("on-site placements", () => {
  it("creates a placement for an audience with its own end time, then verifies it once Legiit shows it live", async () => {
    const r = await exec(PLACE, placementPayload());
    expect(r).toMatchObject({ outcome: "submitted", externalId: "pl_1" });
    expect(writes()[0]!.body).toEqual({
      externalRef: await externalRefFor("act-1"), audience: { intents: ["buyers_of_services"] }, title: "Need an SEO audit?", body: "Compare audits by delivered orders.", ctaLabel: "Need an SEO audit?",
      url: `${L}/categories/seo?ov=p1`, startsAt: now.toISOString(), endsAt: "2026-12-27T12:00:00.000Z",
    });
    expect(await recon(PLACE, "pl_1")).toMatchObject({ state: "submitted", evidence: { status: "scheduled" } });
    emu.goLive("pl_1");
    expect(await recon(PLACE, "pl_1")).toMatchObject({ state: "verified", externalId: "pl_1", evidence: { status: "live", surfaces: [{ slot: "category_sidebar" }] } });
  });

  it("live with no surface is not verified; rejected or ended without being seen is failed", async () => {
    await exec(PLACE, placementPayload());
    emu.goLive("pl_1", []);
    expect(await recon(PLACE, "pl_1")).toMatchObject({ state: "submitted" });
    emu.reject("pl_1", "outside Legiit's placement rules");
    expect(await recon(PLACE, "pl_1")).toMatchObject({ state: "failed", evidence: { reason: "outside Legiit's placement rules" } });
    await exec(PLACE, placementPayload(), "act-2");
    emu.placements.get("pl_2")!.status = "ended";
    expect(await recon(PLACE, "pl_2", "act-2")).toMatchObject({ state: "failed", evidence: { reason: expect.stringMatching(/ended/) } });
  });

  it("a timeout after success is found by externalRef, and the retry replays the same placement", async () => {
    router.inject({ host: API, method: "POST", path: "/placements", kind: "timeout_after_success" });
    expect(await exec(PLACE, placementPayload())).toMatchObject({ outcome: "unknown" });
    expect(await recon(PLACE, null)).toMatchObject({ state: "submitted", evidence: { placementId: "pl_1" } });
    expect(await exec(PLACE, placementPayload())).toMatchObject({ outcome: "submitted", externalId: "pl_1" });
    expect(emu.placements.size).toBe(1);
  });

  it("refuses a seller-only placement, no audience, no end time or an end time already past, before any call", async () => {
    expect(await exec(PLACE, placementPayload({ sellerOnly: true }))).toMatchObject({ outcome: "failed", failure: { class: "policy_denial" } });
    expect(await exec(PLACE, placementPayload({ intents: [] }))).toMatchObject({ outcome: "failed", failure: { class: "content_defect", message: expect.stringMatching(/audience/) } });
    expect(await exec(PLACE, placementPayload({ endsAt: null }))).toMatchObject({ outcome: "failed", failure: { class: "content_defect", message: expect.stringMatching(/end time/) } });
    expect(await exec(PLACE, placementPayload({ endsAt: "2026-12-20T11:00:00Z" }))).toMatchObject({ outcome: "failed", failure: { class: "content_defect" } });
    expect(router.ledger).toHaveLength(0);
  });

  it("Legiit's field limits come back as a content defect naming the fields", async () => {
    const r = await exec(PLACE, placementPayload({ ctaLabel: "y".repeat(31) }));
    expect(r).toMatchObject({ outcome: "failed", failure: { class: "content_defect", message: expect.stringMatching(/ctaLabel: at most 30/) } });
  });

  it("metrics come from placements.read with impressions and clicks; unknown stays null", async () => {
    await exec(PLACE, placementPayload());
    emu.goLive("pl_1", undefined, { impressions: 900 });
    const { items } = await placementsAdapter.metrics!(ctx, { operation: PLACE, accountId: "acct-push", externalIds: ["pl_1"] } as any);
    expect(items.map((i) => [i.metric, i.value])).toEqual([["impressions", 900], ["clicks", null]]);
    expect(router.ledger.at(-1)).toMatchObject({ method: "GET", path: "/placements/pl_1" });
  });
});

describe("probe", () => {
  const probe = (operation: string, accountId = "acct-push") => placementsAdapter.probe!(ctx, { operation, accountId, externalAccountId: "legiit" } as any);

  it("ok with a scoped token, read-only for both writes", async () => {
    expect(await probe(PUSH)).toMatchObject({ ok: true, detail: expect.stringMatching(/1 segment/) });
    expect(await probe(PLACE)).toMatchObject({ ok: true });
    expect(router.ledger.map((e) => `${e.method} ${e.path}`)).toEqual(["GET /push/segments", "GET /placements"]);
    expect(emu.campaigns.size + emu.placements.size).toBe(0);
  });

  it("waits for a connection without a credential, with a refused token, without the scope or with the host unconfigured", async () => {
    expect(await probe(PUSH, "acct-none")).toMatchObject({ ok: false, status: "needs_connection", detail: expect.stringMatching(/no credential/) });
    creds["acct-push"] = "revoked";
    expect(await probe(PUSH)).toMatchObject({ ok: false, status: "needs_connection", detail: expect.stringMatching(/bad token/) });
    emu.tokens.set("placements-only", ["placements:read"]);
    creds["acct-push"] = "placements-only";
    expect(await probe(PUSH)).toMatchObject({ ok: false, status: "needs_connection", detail: expect.stringMatching(/insufficient scope/) });
    creds["acct-push"] = "push-token";
    const prodCtx: ProviderContext = { ...ctx, baseUrl: (k) => productionBaseUrl(k, {}) };
    expect(await placementsAdapter.probe!(prodCtx, { operation: PLACE, accountId: "acct-push", externalAccountId: "legiit" } as any)).toMatchObject({ ok: false, status: "needs_connection", detail: expect.stringMatching(/OV_HOST_PLACEMENTS/) });
    router.inject({ host: API, path: "/push/segments", kind: "status", status: 503 });
    const down = await probe(PUSH);
    expect(down.ok).toBe(false);
    expect(down.status).toBeUndefined();
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
  });
});
