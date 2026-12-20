/**
 * Pinterest API v5 adapter: image Pins on the account's boards, and per-Pin analytics. Written against Pinterest's
 * official OpenAPI description (pinterest/api-description, v5) and developers.pinterest.com pages read 2026-12-19:
 * Create Pin, rate limits, access tiers, app setup, and the Developer Guidelines. Every fact used is cited in SOURCES.
 *
 * Visibility: "all Pins and Boards created with Trial access are only visible to their creator as Sandbox
 * entities"; Standard access is needed for public Pins. The access tier is a property of the app, not something a
 * Pin read reports, so it is configuration: `createPinterestAdapter({ accessTier })`. The exported default assumes
 * Trial (the conservative reading): every Pin is then delivered_not_public until the deployment sets "standard"
 * after Pinterest grants Standard access. A Pin on a SECRET or PROTECTED board is never public either.
 *
 * Automation: the Developer Guidelines forbid "features that enable end users to automatically initiate actions
 * without specifically considering each action", e.g. "if your app allows end users to schedule Pin publishing, the
 * end user must choose each Pin to be published". The adapter therefore requires `payload.chosenBy`, the person who
 * chose this Pin, and refuses without it.
 */
import type { FailureInfo } from "../../core/recovery";
import { executeOutcome, failureOf, missingCredential, okResponse, request, statusOf, type HttpResult } from "../http";
import type { ExecuteResult, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReconcileResult, Restriction } from "../types";

const READ_AT = "2026-12-19";
export const SOURCES = {
  openapi: "https://raw.githubusercontent.com/pinterest/api-description/HEAD/v5/openapi.json",
  createPin: "https://developers.pinterest.com/docs/api/v5/pins-create/",
  rateLimits: "https://developers.pinterest.com/docs/reference/rate-limits/",
  accessTiers: "https://developers.pinterest.com/docs/key-concepts/access-tiers/",
  setUpApp: "https://developers.pinterest.com/docs/getting-started/set-up-app/",
  guidelines: "https://policy.pinterest.com/en/developer-guidelines",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

const HOST = "pinterest";
export type PinterestAccessTier = "trial" | "standard";
const LIMITS = { title: 100, description: 800, alt_text: 500, link: 2_048 } as const;
const AI_VALUES = new Set(["AI_MODIFIED", "SYNTHETIC_PERFORMER"]);

const R_CREATE: Restriction = {
  summary:
    "Pins can be created through the API, but Pinterest's Developer Guidelines require the user to consider each action: a scheduling app must let the user choose each Pin. Unattended automatic Pin publishing is not allowed; Trial-access Pins are visible only to their creator.",
  automated: "not_allowed",
  conditions: [
    "A person chooses each Pin before it is published (payload.chosenBy names them); the adapter refuses a Pin nobody chose.",
    "Standard access is needed for public Pins; it requires a video recording of the app and compliance with the Developer Guidelines. Trial-access Pins and boards are Sandbox entities visible only to their creator.",
    "Create Pin is intended solely for publishing new content created by the user, not saving others' content.",
    "No spam; scopes boards:read, boards:write, pins:read, pins:write; the board must be owned by the token's user.",
  ],
  sources: [src(SOURCES.guidelines), src(SOURCES.accessTiers), src(SOURCES.openapi), src(SOURCES.createPin)],
  alternative: "None inside Overvoid: the adapter refuses a Pin no person chose, and Overvoid adds no step that asks someone to choose Pins (that would be an approval step beyond the owner decisions). Pinterest therefore stays unused, and the same images go to the networks that allow unattended posting. A person may still pin Overvoid's published images themselves; that is not counted as an automated delivery.",
};
const R_ANALYTICS: Restriction = {
  summary: "Per-Pin analytics for the user's own Pins (up to 90 days back).",
  automated: "allowed_with_conditions",
  conditions: ["Scopes boards:read and pins:read; start_date at most 90 days back.", "Do not store API data beyond what the Developer Guidelines allow (campaign analytics)."],
  sources: [src(SOURCES.openapi), src(SOURCES.guidelines), src(SOURCES.rateLimits)],
};

export const PINTEREST_OPERATIONS: OperationSpec[] = [
  {
    id: "pinterest.pins.create", provider: "pinterest", channel: "pinterest", title: "Create an image Pin (chosen by a person)", spendEffect: "none", actionKinds: ["original"], verification: "provider_read", isRead: false,
    restriction: R_CREATE,
    endpoint: { method: "POST", url: "https://api.pinterest.com/v5/pins", docs: SOURCES.createPin },
    limits: { perDay: 300, note: "Rate category org_write. Trial: 1,000 calls per day per app overall and 300 org_write per day; Standard: 100 org_write per minute per user per app (no daily figure). perDay is the Trial figure.", source: src(SOURCES.rateLimits) },
    textLimit: { maxChars: LIMITS.description, source: src(SOURCES.openapi) },
  },
  {
    id: "pinterest.pins.analytics", provider: "pinterest", channel: "pinterest", title: "Pin analytics", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "metrics",
    restriction: R_ANALYTICS,
    endpoint: { method: "GET", url: "https://api.pinterest.com/v5/pins/{pin_id}/analytics", docs: SOURCES.openapi },
    limits: { note: "Rate category org_analytics: 60 per minute per user per app on Standard access; Trial shares 1,000 calls per day.", source: src(SOURCES.rateLimits) },
  },
];

function refine(status: number, body: any): Partial<FailureInfo> | null {
  const msg = String(body?.message ?? "");
  if (/PINNER_DATA_ACCESS_DENIED/.test(msg) || /PINNER_DATA_ACCESS_DENIED/.test(String(body?.code ?? ""))) return { class: "setup_required", message: `Pinterest denied access to this user's data (PINNER_DATA_ACCESS_DENIED). ${msg}`.slice(0, 300) };
  if (status === 401) return { class: "auth_expired", message: `Pinterest rejected the access token. ${msg}`.slice(0, 300) };
  return null;
}
const fail = (ctx: ProviderContext, r: HttpResult) => failureOf(ctx, r, { refine });
const pinUrl = (id: string) => `https://www.pinterest.com/pin/${id}/`;
const day = (d: Date) => d.toISOString().slice(0, 10);

interface Pin { id: string; board_id?: string; title?: string | null; description?: string | null; link?: string | null; created_at?: string }

export function createPinterestAdapter(opts: { accessTier: PinterestAccessTier | (() => PinterestAccessTier) }): ProviderAdapter {
  const tier = () => (typeof opts.accessTier === "function" ? opts.accessTier() : opts.accessTier);

  async function pinState(ctx: ProviderContext, token: string, pin: Pin): Promise<ReconcileResult> {
    const evidence: Record<string, unknown> = { externalId: pin.id, boardId: pin.board_id ?? null, accessTier: tier() };
    const b = await request(ctx, { hostKey: HOST, path: `/boards/${encodeURIComponent(String(pin.board_id ?? ""))}`, token });
    const ok = okResponse(b);
    if (!ok) return { state: "submitted", evidence: { ...evidence, publicCheck: `board read failed (${statusOf(b)})` } };
    const privacy = String(ok.body?.privacy ?? "PUBLIC");
    evidence.boardPrivacy = privacy;
    if (privacy !== "PUBLIC") return { state: "delivered_not_public", evidence: { ...evidence, reason: `board is ${privacy}` } };
    if (tier() !== "standard") return { state: "delivered_not_public", evidence: { ...evidence, reason: "Trial access: Pins are Sandbox entities visible only to their creator" } };
    return { state: "verified", externalId: pin.id, publicUrl: pinUrl(pin.id), evidence: { ...evidence, method: "Pin and board read with Standard access on a PUBLIC board" } };
  }

  return {
    id: "pinterest",
    hostKeys: [HOST],
    operations: PINTEREST_OPERATIONS,

    async execute(ctx, input): Promise<ExecuteResult> {
      if (input.operation !== "pinterest.pins.create") return { outcome: "failed", failure: { class: "policy_denial", message: `unknown write operation ${input.operation}` } };
      const token = await ctx.credential(input.accountId);
      if (!token) return { outcome: "failed", failure: missingCredential(input.accountId) };
      const p = input.payload;
      if (typeof p.chosenBy !== "string" || !p.chosenBy.trim()) return { outcome: "failed", failure: { class: "policy_denial", message: "Pinterest's Developer Guidelines require a person to choose each Pin; payload.chosenBy is missing" } };
      const boardId = String(p.boardId ?? "");
      if (!/^\d+$/.test(boardId)) return { outcome: "failed", failure: { class: "content_defect", message: "a Pin needs the numeric board_id of one of the account's boards" } };
      const imageUrl = String(p.imageUrl ?? "");
      if (!/^https?:\/\//.test(imageUrl)) return { outcome: "failed", failure: { class: "content_defect", message: "a Pin needs an image URL" } };
      const fields = { title: p.title, description: p.description, link: p.link, alt_text: p.altText } as Record<keyof typeof LIMITS, unknown>;
      for (const [k, max] of Object.entries(LIMITS) as Array<[keyof typeof LIMITS, number]>) {
        const v = fields[k];
        if (v !== undefined && v !== null && String(v).length > max) return { outcome: "failed", failure: { class: "content_defect", message: `${k} is ${String(v).length} characters; Pinterest allows ${max}` } };
      }
      const body: Record<string, unknown> = { board_id: boardId, media_source: { source_type: "image_url", url: imageUrl } };
      for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null && String(v) !== "") body[k] = String(v);
      if (p.boardSectionId !== undefined) body.board_section_id = String(p.boardSectionId);
      if (Array.isArray(p.aiDisclosures)) {
        const values = (p.aiDisclosures as unknown[]).map(String).filter((v) => AI_VALUES.has(v));
        if (values.length) body.ai_disclosures = { values };
      }
      const r = await request(ctx, { hostKey: HOST, path: "/pins", method: "POST", token, json: body });
      return executeOutcome(ctx, r, (b) => ({ externalId: typeof b?.id === "string" ? b.id : null, publicUrl: typeof b?.id === "string" ? pinUrl(b.id) : null }), { refine });
    },

    async reconcile(ctx, input): Promise<ReconcileResult> {
      const token = await ctx.credential(input.accountId);
      if (!token) return { state: "unknown", evidence: { reason: "no credential to reconcile with" } };
      if (input.externalId) {
        const r = await request(ctx, { hostKey: HOST, path: `/pins/${encodeURIComponent(input.externalId)}`, token });
        const ok = okResponse(r);
        if (r.kind === "response" && r.status === 404) return { state: "not_found", evidence: { externalId: input.externalId } };
        if (!ok) return { state: "unknown", evidence: { externalId: input.externalId, status: statusOf(r) } };
        return pinState(ctx, token, ok.body as Pin);
      }
      // Lost response: no idempotency key is documented; match title, link and description among the board's Pins.
      const boardId = String(input.payload.boardId ?? "");
      if (!/^\d+$/.test(boardId)) return { state: "unknown", evidence: { reason: "no board id to search" } };
      const want = { title: input.payload.title ?? null, link: input.payload.link ?? null, description: input.payload.description ?? null };
      const same = (a: unknown, b: unknown) => String(a ?? "") === String(b ?? "");
      let bookmark: string | null = null;
      for (let page = 0; page < 3; page++) {
        const r = await request(ctx, { hostKey: HOST, path: `/boards/${boardId}/pins`, query: { page_size: 100, bookmark }, token });
        const ok = okResponse(r);
        if (!ok) return { state: "unknown", evidence: { reason: "board Pin list failed", status: statusOf(r) } };
        const hit = ((ok.body?.items ?? []) as Pin[]).find((x) => same(x.title, want.title) && same(x.link, want.link) && same(x.description, want.description));
        if (hit) return pinState(ctx, token, { ...hit, board_id: hit.board_id ?? boardId });
        bookmark = ok.body?.bookmark ?? null;
        if (!bookmark) break;
      }
      return { state: "not_found", evidence: { searched: `the newest Pins on board ${boardId}`, matchedOn: "title, link and description" } };
    },

    async metrics(ctx, input): Promise<{ items: MetricItem[] }> {
      const observedAt = ctx.now().toISOString();
      const names = ["impressions", "saves", "clicks", "comments", "likes", "engagements"];
      const nulls = (id: string): MetricItem[] => names.map((metric) => ({ externalId: id, metric, value: null, observedAt }));
      const token = input.externalIds.length ? await ctx.credential(input.accountId) : null;
      const items: MetricItem[] = [];
      const end = ctx.now();
      const start = new Date(end.getTime() - 89 * 86_400_000);
      for (const id of input.externalIds) {
        if (!token || !/^\d+$/.test(id)) {
          items.push(...nulls(id));
          continue;
        }
        // metric_types is comma-separated (explode: false); kept raw in the path.
        const r = await request(ctx, { hostKey: HOST, path: `/pins/${id}/analytics?start_date=${day(start)}&end_date=${day(end)}&metric_types=IMPRESSION,SAVE,PIN_CLICK,OUTBOUND_CLICK,TOTAL_COMMENTS,TOTAL_REACTIONS&app_types=ALL&split_field=NO_SPLIT`, token });
        const ok = okResponse(r);
        // unconfirmed: the response is a map keyed by app type (documented as additionalProperties); the first entry is read.
        const entry = ok && ok.body && typeof ok.body === "object" ? (Object.values(ok.body)[0] as { summary_metrics?: Record<string, number>; lifetime_metrics?: Record<string, number> } | undefined) : undefined;
        if (!entry) {
          items.push(...nulls(id));
          continue;
        }
        const get = (k: string) => {
          const v = entry.summary_metrics?.[k] ?? entry.lifetime_metrics?.[k];
          return typeof v === "number" ? v : null;
        };
        const parts = [get("PIN_CLICK"), get("OUTBOUND_CLICK"), get("SAVE")];
        items.push(
          { externalId: id, metric: "impressions", value: get("IMPRESSION"), observedAt },
          { externalId: id, metric: "saves", value: get("SAVE"), observedAt },
          // clicks = OUTBOUND_CLICK (clicks to the Pin's link).
          { externalId: id, metric: "clicks", value: get("OUTBOUND_CLICK"), observedAt },
          { externalId: id, metric: "comments", value: get("TOTAL_COMMENTS"), observedAt },
          // likes = TOTAL_REACTIONS.
          { externalId: id, metric: "likes", value: get("TOTAL_REACTIONS"), observedAt },
          // engagements = PIN_CLICK + OUTBOUND_CLICK + SAVE.
          { externalId: id, metric: "engagements", value: parts.every((x) => x !== null) ? (parts as number[]).reduce((a, x) => a + x, 0) : null, observedAt },
        );
      }
      return { items };
    },

    async probe(ctx, input) {
      // Read-only: list one board.
      const token = await ctx.credential(input.accountId);
      if (!token) return { ok: false, detail: "missing_credential" };
      const r = await request(ctx, { hostKey: HOST, path: "/boards", query: { page_size: 1 }, token });
      if (okResponse(r)) return { ok: true, detail: `boards readable; access tier configured as ${tier()}` };
      const f = fail(ctx, r);
      return { ok: false, detail: `${f.class}: ${f.message}` };
    },
  };
}

/** Default instance: Trial access assumed until the deployment configures Standard (see the module comment). */
export const pinterestAdapter = createPinterestAdapter({ accessTier: "trial" });
