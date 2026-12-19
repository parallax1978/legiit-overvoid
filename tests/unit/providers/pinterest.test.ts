/**
 * Contract tests: the real Pinterest adapter against the Pinterest emulator through the fetch router.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createPinterestEmulator, type PinterestEmulator } from "../../../packages/emulators/src/pinterest";
import { createPinterestAdapter, HOSTS, PINTEREST_OPERATIONS, pinterestAdapter } from "@/providers/pinterest";
import type { ProviderContext } from "@/providers/types";

const HOST = "pinterest.emulator.local";
const USER = "testbrand";
const BOARD = "900000000000000001";

let now: Date;
let router: Router;
let pin: PinterestEmulator;
let creds: Record<string, string | null>;
let ctx: ProviderContext;
const standard = createPinterestAdapter({ accessTier: "standard" });

beforeEach(() => {
  now = new Date("2027-01-04T12:00:00Z");
  router = createRouter();
  pin = createPinterestEmulator({ now: () => now, tier: "standard" });
  router.register(HOST, pin.handle);
  pin.tokens.set("pina_made-up-token", USER);
  pin.addBoard({ id: BOARD, owner: USER, name: "Design hiring tips", privacy: "PUBLIC" });
  creds = { "acct-pin": "pina_made-up-token" };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now: () => now };
});

const PAYLOAD = { chosenBy: "reviewer-1", boardId: BOARD, imageUrl: "https://cdn.example.test/pins/logo-checklist.png", title: "Logo brief checklist", description: "What to include when you hire a logo designer.", link: "https://legiit.com/categories/logo-design?ov_c=2", altText: "Checklist graphic" };
const exec = (adapter: typeof pinterestAdapter, payload: Record<string, unknown> = PAYLOAD) => adapter.execute(ctx, { operation: "pinterest.pins.create", accountId: "acct-pin", externalAccountId: USER, actionKey: "act-1", payload });
const reconcile = (adapter: typeof pinterestAdapter, externalId: string | null, payload: Record<string, unknown> = PAYLOAD) => adapter.reconcile(ctx, { operation: "pinterest.pins.create", accountId: "acct-pin", externalAccountId: USER, actionKey: "act-1", externalId, contentHash: "h", publicUrl: null, payload });
const creates = () => router.effects(HOST, "POST", "/pins");

describe("Pinterest adapter: operation declarations", () => {
  it("records the person-chooses-each-Pin rule and the Trial visibility", () => {
    expect(HOSTS).toEqual({ pinterest: "https://api.pinterest.com/v5" });
    const c = PINTEREST_OPERATIONS.find((o) => o.id === "pinterest.pins.create")!;
    expect(c).toMatchObject({ channel: "pinterest", spendEffect: "none", actionKinds: ["original"], verification: "provider_read", isRead: false });
    expect(c.restriction.automated).toBe("not_allowed");
    expect(c.restriction.conditions.join(" ")).toMatch(/choose|chooses/);
    expect(c.restriction.conditions.join(" ")).toMatch(/Trial-access Pins/);
    const a = PINTEREST_OPERATIONS.find((o) => o.id === "pinterest.pins.analytics")!;
    expect(a).toMatchObject({ isRead: true, readKind: "metrics" });
    for (const op of PINTEREST_OPERATIONS) {
      expect(op.endpoint.url).toMatch(/^https:\/\/api\.pinterest\.com\/v5\//);
      expect(op.restriction.sources.every((s) => s.readAt === "2026-12-19")).toBe(true);
    }
  });
});

describe("Pinterest adapter: Pins", () => {
  it("creates one Pin with exactly the documented fields and verifies it with Standard access on a public board", async () => {
    const r = await exec(standard, { ...PAYLOAD, aiDisclosures: ["AI_MODIFIED", "not-a-value"] });
    expect(r.outcome).toBe("submitted");
    expect(creates()).toHaveLength(1);
    expect(creates()[0]!.body).toEqual({
      board_id: BOARD, media_source: { source_type: "image_url", url: PAYLOAD.imageUrl }, title: PAYLOAD.title, description: PAYLOAD.description, link: PAYLOAD.link, alt_text: PAYLOAD.altText,
      ai_disclosures: { values: ["AI_MODIFIED"] },
    });
    const id = r.outcome === "submitted" ? r.externalId : "";
    if (r.outcome === "submitted") expect(r.publicUrl).toBe(`https://www.pinterest.com/pin/${id}/`);
    const v = await reconcile(standard, id);
    expect(v.state).toBe("verified");
  });

  it("with Trial access (the default instance) a created Pin is delivered_not_public", async () => {
    pin.tier = "trial";
    const r = await exec(pinterestAdapter);
    expect((await reconcile(pinterestAdapter, r.outcome === "submitted" ? r.externalId : null)).state).toBe("delivered_not_public");
  });

  it("a Pin on a secret board is delivered_not_public even with Standard access", async () => {
    pin.boards.get(BOARD)!.privacy = "SECRET";
    const r = await exec(standard);
    expect((await reconcile(standard, r.outcome === "submitted" ? r.externalId : null)).state).toBe("delivered_not_public");
  });

  it("refuses a Pin nobody chose, before any call", async () => {
    const { chosenBy: _chosen, ...rest } = PAYLOAD;
    const r = await exec(standard, rest);
    expect(r.outcome === "failed" && r.failure.class).toBe("policy_denial");
    expect(router.ledger).toHaveLength(0);
  });

  it("rejects over-long fields before any call", async () => {
    const r = await exec(standard, { ...PAYLOAD, title: "x".repeat(101) });
    expect(r.outcome === "failed" && r.failure.class).toBe("content_defect");
    expect(router.ledger).toHaveLength(0);
  });

  it("a timeout after success is unknown; reconcile finds exactly one Pin on the board", async () => {
    router.inject({ host: HOST, method: "POST", path: "/pins", kind: "timeout_after_success" });
    expect((await exec(standard)).outcome).toBe("unknown");
    const v = await reconcile(standard, null);
    expect(v.state).toBe("verified");
    expect(creates()).toHaveLength(1);
  });

  it("a 5xx is unknown, and reconcile reports not_found when nothing was created", async () => {
    router.inject({ host: HOST, method: "POST", path: "/pins", kind: "status", status: 503 });
    expect((await exec(standard)).outcome).toBe("unknown");
    expect((await reconcile(standard, null)).state).toBe("not_found");
  });

  it("a missing credential fails with no call", async () => {
    creds = {};
    const r = await exec(standard);
    expect(r.outcome === "failed" && r.failure.class).toBe("missing_credential");
    expect(router.ledger).toHaveLength(0);
  });

  it("maps a 429 with x-ratelimit-reset (seconds) to rate_limited", async () => {
    pin.limits.standardWritesPerMinute = 1;
    expect((await exec(standard)).outcome).toBe("submitted");
    now = new Date(now.getTime() + 20_000);
    const r = await exec(standard, { ...PAYLOAD, title: "Second" });
    expect(r.outcome === "failed" && r.failure).toMatchObject({ class: "rate_limited", retryAfterSeconds: 40 });
  });

  it("maps the Trial daily write cap to rate_limited until the next UTC day", async () => {
    pin.tier = "trial";
    pin.limits.trialWritesPerDay = 0;
    const r = await exec(pinterestAdapter);
    expect(r.outcome === "failed" && r.failure).toMatchObject({ class: "rate_limited", retryAfterSeconds: 12 * 3600 });
  });

  it("maps 401 and PINNER_DATA_ACCESS_DENIED", async () => {
    creds["acct-pin"] = "pina_unknown";
    const a = await exec(standard);
    expect(a.outcome === "failed" && a.failure.class).toBe("auth_expired");
    creds["acct-pin"] = "pina_made-up-token";
    pin.pinnerDataAccessDenied = true;
    const b = await exec(standard);
    expect(b.outcome === "failed" && b.failure.class).toBe("setup_required");
    expect(creates()).toHaveLength(0);
  });
});

describe("Pinterest adapter: metrics and probe", () => {
  it("reads per-Pin analytics and nulls what is not reported", async () => {
    const r = await exec(standard);
    const id = r.outcome === "submitted" ? r.externalId : "";
    pin.analytics.set(id, { IMPRESSION: 240, SAVE: 20, PIN_CLICK: 37, OUTBOUND_CLICK: 12 });
    const { items } = await standard.metrics!(ctx, { operation: "pinterest.pins.analytics", accountId: "acct-pin", externalAccountId: USER, externalIds: [id, "not-a-pin"] });
    const val = (x: string, m: string) => items.find((i) => i.externalId === x && i.metric === m)?.value;
    expect(val(id, "impressions")).toBe(240);
    expect(val(id, "clicks")).toBe(12);
    expect(val(id, "saves")).toBe(20);
    expect(val(id, "engagements")).toBe(69);
    expect(val(id, "comments")).toBeNull();
    expect(items.filter((i) => i.externalId === "not-a-pin").every((i) => i.value === null)).toBe(true);
    const q = router.ledger.at(-1)!;
    expect(q.query.metric_types).toBe("IMPRESSION,SAVE,PIN_CLICK,OUTBOUND_CLICK,TOTAL_COMMENTS,TOTAL_REACTIONS");
    expect(q.query.start_date).toBe("2026-10-07");
  });

  it("probe only reads", async () => {
    const p = await standard.probe!(ctx, { operation: "pinterest.pins.create", accountId: "acct-pin", externalAccountId: USER });
    expect(p.ok).toBe(true);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
    expect(pin.pins.size).toBe(0);
  });
});
