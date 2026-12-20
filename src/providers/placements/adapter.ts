/**
 * Legiit web push and on-site placements connector (brief, family 14: "support authorized web or app push and on-site
 * placements"; plan section 3: client and contract built, a Legiit-side interface needed).
 *
 * Every operation uses the REST contract Overvoid defines for Legiit's developers in docs/contracts/placements-api.md:
 * **contract defined by Overvoid, awaiting Legiit implementation**. Legiit has no such interface today, so every
 * operation is declared `automated: "unverified"` and the host stays unconfigured (the operation fails closed with a
 * concrete fix) until Legiit ships it and a probe succeeds.
 *
 * - push.campaigns.send: one campaign to a segment the grant names (`segmentIds` in the request, from the audience
 *   recorded for this account). Verified from Legiit's own send record: status "sent" with a sent count above zero.
 * - placements.create: one placement for an audience (by intents) with a required end time; Legiit chooses the slots.
 *   Verified when Legiit reports it live on at least one surface.
 * - Both writes carry an Idempotency-Key and Overvoid's externalRef (derived from the action key), so a timeout is
 *   reconciled by looking the object up, never by sending again.
 * - Reads (push.campaigns.read, placements.read) return the provider's statistics; a statistic it does not report is
 *   null, never zero.
 *
 * No field limit is assumed here: Legiit states its limits (per segment, in GET /push/segments) and refuses a longer
 * field with 422, which becomes a content defect for targeted repair.
 */
import type { FailureInfo } from "../../core/recovery";
import { executeOutcome, failureOf, missingCredential, okResponse, request, sha256Hex, type HttpResult } from "../http";
import type { ExecuteResult, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReconcileResult, Restriction } from "../types";

const READ_AT = "2026-12-20";
export const SOURCES = { contract: "docs/contracts/placements-api.md" } as const;
const src = (url: string) => ({ url, readAt: READ_AT });

export const CONTRACT_STATUS = "contract defined by Overvoid, awaiting Legiit implementation";
const API = "placements";
const BASE = "https://legiit.com/api/overvoid/placements/v1";

const R_CONTRACT: Restriction = {
  summary: `Legiit has no push or on-site placement interface today; this connector implements docs/contracts/placements-api.md (${CONTRACT_STATUS}). It stays unverified until Legiit implements the contract and a probe succeeds.`,
  automated: "unverified",
  conditions: [
    "Only against Legiit's own implementation of the contract, with a token scoped to this interface.",
    "Push goes only to segments of people who opted in to Legiit's notifications and that the grant names; placements only to audiences Legiit's own records define. Neither is widened.",
  ],
  sources: [src(SOURCES.contract)],
};

export const PLACEMENTS_OPERATIONS: OperationSpec[] = [
  {
    id: "push.campaigns.send", provider: "placements", channel: "push", title: "Send a web or app push to a segment", spendEffect: "none", actionKinds: ["newsletter", "return_campaign"], verification: "private_evidence", isRead: false,
    restriction: R_CONTRACT,
    endpoint: { method: "POST", url: `${BASE}/push/campaigns`, docs: SOURCES.contract },
  },
  {
    id: "push.campaigns.read", provider: "placements", channel: "push", title: "Push campaign results", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "metrics",
    restriction: R_CONTRACT,
    endpoint: { method: "GET", url: `${BASE}/push/campaigns/{id}`, docs: SOURCES.contract },
  },
  {
    id: "placements.create", provider: "placements", channel: "push", title: "Show an on-site placement for a stated period", spendEffect: "none", actionKinds: ["original"], verification: "provider_read", isRead: false,
    restriction: R_CONTRACT,
    endpoint: { method: "POST", url: `${BASE}/placements`, docs: SOURCES.contract },
  },
  {
    id: "placements.read", provider: "placements", channel: "push", title: "On-site placement results", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "metrics",
    restriction: R_CONTRACT,
    endpoint: { method: "GET", url: `${BASE}/placements/{id}`, docs: SOURCES.contract },
  },
];

// ------------------------------------------------------------------------------------------------
// Helpers

interface Campaign {
  id: string;
  externalRef: string;
  segmentId: string;
  status: "queued" | "sending" | "sent" | "cancelled" | "failed";
  sentAt?: string | null;
  stats?: { targeted?: number | null; sent?: number | null; delivered?: number | null; clicked?: number | null; failed?: number | null; reportedAt?: string | null } | null;
}

interface Placement {
  id: string;
  externalRef: string;
  status: "scheduled" | "live" | "ended" | "rejected";
  reason?: string | null;
  surfaces?: Array<{ page: string; slot: string }>;
  startsAt: string;
  endsAt: string;
  stats?: { impressions?: number | null; clicks?: number | null; reportedAt?: string | null } | null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const enc = encodeURIComponent;
const failed = (cls: FailureInfo["class"], message: string): ExecuteResult => ({ outcome: "failed", failure: { class: cls, message } });
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function refine(status: number, body: any): Partial<FailureInfo> | null {
  const code = body?.error?.code;
  if (status === 403 && code === "insufficient_scope") return { class: "setup_required", message: "the placements token lacks the scope for this call" };
  if (status === 404 && code === "segment_not_found") return { class: "setup_required", message: "the segment the grant names does not exist at Legiit; record the account's segments again" };
  if (status === 422 && code === "idempotency_key_reused") return { class: "hard_refusal", message: "idempotency key reused with a different request" };
  if (status === 422 && code === "destination_not_allowed") return { class: "policy_denial", message: "Legiit does not allow this destination for push or placements" };
  if (status === 422 && code === "invalid") {
    const fields = Array.isArray(body?.error?.fields) ? body.error.fields.map((f: any) => `${f?.field}: ${f?.message}`).join("; ") : "";
    return { class: "content_defect", message: `Legiit refused the content${fields ? `: ${fields}` : ""}` };
  }
  return null;
}

/** Overvoid's reference for an object, derived from the action key: "ov-" + 40 hex characters. */
export async function externalRefFor(actionKey: string): Promise<string> {
  return `ov-${(await sha256Hex(`placements:${actionKey}`)).slice(0, 40)}`;
}

const urlOf = (p: Record<string, any>): string | null => str(p.link) ?? str(p.destination);
const isHttps = (u: string) => {
  try {
    return new URL(u).protocol === "https:";
  } catch {
    return false;
  }
};

// ------------------------------------------------------------------------------------------------
// Writes

async function sendCampaign(ctx: ProviderContext, input: { accountId: string; actionKey: string; payload: Record<string, any> }): Promise<ExecuteResult> {
  const p = input.payload;
  const segments = Array.isArray(p.segmentIds) ? p.segmentIds.map(String).filter(Boolean) : [];
  if (segments.length !== 1) return failed("setup_required", segments.length ? "a push goes to exactly one segment; the audience names several" : "no push segment recorded for this audience; nothing was sent");
  const title = str(p.title);
  const body = str(p.text);
  const url = urlOf(p);
  if (!title || !body) return failed("content_defect", "a push needs a title and a body");
  if (!url || !isHttps(url)) return failed("content_defect", "a push needs an https destination");
  const tok = await ctx.credential(input.accountId);
  if (!tok) return { outcome: "failed", failure: missingCredential(input.accountId) };
  const ref = await externalRefFor(input.actionKey);
  const r = await request(ctx, { hostKey: API, path: "/push/campaigns", method: "POST", token: tok, headers: { "idempotency-key": `${ref}:push` }, json: { externalRef: ref, segmentId: segments[0], title, body, url } });
  return executeOutcome(ctx, r, (b) => ({ externalId: b?.campaign?.id ? String(b.campaign.id) : null }), { refine });
}

async function createPlacement(ctx: ProviderContext, input: { accountId: string; actionKey: string; payload: Record<string, any> }): Promise<ExecuteResult> {
  const p = input.payload;
  const title = str(p.title);
  const body = str(p.text);
  const url = urlOf(p);
  const ctaLabel = str(p.ctaLabel) ?? title;
  const intents = Array.isArray(p.intents) ? p.intents.map(String).filter(Boolean) : [];
  const endsAt = str(p.endsAt);
  const startsAt = ctx.now();
  if (!title || !body) return failed("content_defect", "a placement needs a title and a body");
  if (!url || !isHttps(url)) return failed("content_defect", "a placement needs an https destination");
  if (!intents.length) return failed("content_defect", "a placement needs the audience it is for");
  if (p.sellerOnly === true) return failed("policy_denial", "seller-only placements are not sent: Legiit's audience for them cannot be checked here");
  if (!endsAt || Number.isNaN(Date.parse(endsAt)) || Date.parse(endsAt) <= startsAt.getTime()) return failed("content_defect", "a placement needs an end time after it starts (the work's own window)");
  const tok = await ctx.credential(input.accountId);
  if (!tok) return { outcome: "failed", failure: missingCredential(input.accountId) };
  const ref = await externalRefFor(input.actionKey);
  const r = await request(ctx, {
    hostKey: API, path: "/placements", method: "POST", token: tok, headers: { "idempotency-key": `${ref}:placement` },
    json: { externalRef: ref, audience: { intents }, title, body, ctaLabel, url, startsAt: startsAt.toISOString(), endsAt: new Date(endsAt).toISOString() },
  });
  return executeOutcome(ctx, r, (b) => ({ externalId: b?.placement?.id ? String(b.placement.id) : null }), { refine });
}

// ------------------------------------------------------------------------------------------------
// Reconcile (never resends)

async function lookUp<T>(ctx: ProviderContext, tok: string, kind: "campaign" | "placement", externalId: string | null, actionKey: string): Promise<{ obj: T | null; r: HttpResult; ref: string }> {
  const base = kind === "campaign" ? "/push/campaigns" : "/placements";
  const ref = await externalRefFor(actionKey);
  if (externalId) {
    const r = await request(ctx, { hostKey: API, path: `${base}/${enc(externalId)}`, token: tok });
    return { obj: (okResponse(r)?.body?.[kind] as T | undefined) ?? null, r, ref };
  }
  const r = await request(ctx, { hostKey: API, path: base, token: tok, query: { externalRef: ref } });
  const list = okResponse(r)?.body?.[`${kind}s`];
  return { obj: Array.isArray(list) && list.length ? (list[0] as T) : null, r, ref };
}

const missing = (r: HttpResult, evidence: Record<string, unknown>): ReconcileResult =>
  r.kind === "response" && (r.status === 404 || okResponse(r)) ? { state: "not_found", evidence } : { state: "unknown", evidence: { ...evidence, reason: `lookup failed: ${r.kind === "response" ? r.status : r.error}` } };

async function reconcileCampaign(ctx: ProviderContext, input: { accountId: string; actionKey: string; externalId: string | null }): Promise<ReconcileResult> {
  const tok = await ctx.credential(input.accountId);
  if (!tok) return { state: "unknown", evidence: { reason: "no credential to look the campaign up" } };
  const { obj: c, r, ref } = await lookUp<Campaign>(ctx, tok, "campaign", input.externalId, input.actionKey);
  if (!c) return missing(r, { externalRef: ref, externalId: input.externalId });
  const sent = num(c.stats?.sent);
  const evidence = { campaignId: c.id, externalRef: c.externalRef, segmentId: c.segmentId, status: c.status, sentAt: c.sentAt ?? null, stats: c.stats ?? null };
  if (c.status === "sent" && sent !== null && sent > 0) return { state: "verified", evidence, externalId: c.id };
  if (c.status === "cancelled" || c.status === "failed" || (c.status === "sent" && sent === 0)) return { state: "failed", evidence: { ...evidence, reason: c.status === "sent" ? "Legiit reports the campaign sent to nobody" : `Legiit reports the campaign ${c.status}` } };
  return { state: "submitted", evidence };
}

async function reconcilePlacement(ctx: ProviderContext, input: { accountId: string; actionKey: string; externalId: string | null }): Promise<ReconcileResult> {
  const tok = await ctx.credential(input.accountId);
  if (!tok) return { state: "unknown", evidence: { reason: "no credential to look the placement up" } };
  const { obj: pl, r, ref } = await lookUp<Placement>(ctx, tok, "placement", input.externalId, input.actionKey);
  if (!pl) return missing(r, { externalRef: ref, externalId: input.externalId });
  const surfaces = Array.isArray(pl.surfaces) ? pl.surfaces : [];
  const evidence = { placementId: pl.id, externalRef: pl.externalRef, status: pl.status, surfaces, startsAt: pl.startsAt, endsAt: pl.endsAt };
  if (pl.status === "live" && surfaces.length > 0) return { state: "verified", evidence, externalId: pl.id };
  if (pl.status === "rejected") return { state: "failed", evidence: { ...evidence, reason: pl.reason ?? "rejected by Legiit" } };
  if (pl.status === "ended") return { state: "failed", evidence: { ...evidence, reason: "the placement ended without being seen live" } };
  return { state: "submitted", evidence };
}

// ------------------------------------------------------------------------------------------------
// Metrics

async function readMetrics(ctx: ProviderContext, input: { operation: string; accountId: string; externalIds: string[] }): Promise<{ items: MetricItem[] }> {
  const tok = await ctx.credential(input.accountId);
  if (!tok) throw Object.assign(new Error(`${input.operation} metrics: no credential`), { failure: missingCredential(input.accountId) });
  const isPush = input.operation.startsWith("push.");
  const items: MetricItem[] = [];
  const observedAt = ctx.now().toISOString();
  for (const id of input.externalIds) {
    const r = await request(ctx, { hostKey: API, path: `${isPush ? "/push/campaigns" : "/placements"}/${enc(id)}`, token: tok });
    const ok = okResponse(r);
    if (!ok) {
      if (r.kind === "response" && r.status === 404) continue;
      throw Object.assign(new Error(`${input.operation} metrics failed`), { failure: failureOf(ctx, r, { refine }) });
    }
    if (isPush) {
      const s = (ok.body?.campaign as Campaign | undefined)?.stats ?? null;
      const at = str(s?.reportedAt) ?? observedAt;
      const add = (metric: string, v: unknown) => items.push({ externalId: id, metric, value: num(v), observedAt: at });
      add("sent", s?.sent);
      add("delivered", s?.delivered);
      add("clicks", s?.clicked);
      add("failed", s?.failed);
    } else {
      const s = (ok.body?.placement as Placement | undefined)?.stats ?? null;
      const at = str(s?.reportedAt) ?? observedAt;
      items.push({ externalId: id, metric: "impressions", value: num(s?.impressions), observedAt: at }, { externalId: id, metric: "clicks", value: num(s?.clicks), observedAt: at });
    }
  }
  return { items };
}

// ------------------------------------------------------------------------------------------------

const PUSH_WRITE = "push.campaigns.send";
const PLACEMENT_WRITE = "placements.create";
const metricsOpFor = (op: string) => (op === PUSH_WRITE || op === "push.campaigns.read" ? "push.campaigns.read" : "placements.read");

export const placementsAdapter: ProviderAdapter = {
  id: "placements",
  hostKeys: [API],
  operations: PLACEMENTS_OPERATIONS,
  async execute(ctx, input) {
    if (input.operation === PUSH_WRITE) return sendCampaign(ctx, input);
    if (input.operation === PLACEMENT_WRITE) return createPlacement(ctx, input);
    return failed("hard_refusal", `unsupported operation ${input.operation}`);
  },
  async reconcile(ctx, input) {
    if (input.operation === PUSH_WRITE) return reconcileCampaign(ctx, input);
    if (input.operation === PLACEMENT_WRITE) return reconcilePlacement(ctx, input);
    return { state: "unknown", evidence: { reason: `unsupported operation ${input.operation}` } };
  },
  async metrics(ctx, input) {
    return readMetrics(ctx, { ...input, operation: metricsOpFor(input.operation) });
  },
  async probe(ctx, input) {
    if (!PLACEMENTS_OPERATIONS.some((o) => o.id === input.operation)) return { ok: false, detail: `unknown operation ${input.operation}` };
    const tok = await ctx.credential(input.accountId);
    if (!tok) return { ok: false, detail: "no credential for Legiit's push and placements interface", status: "needs_connection" };
    const isPush = input.operation.startsWith("push.");
    let r: HttpResult;
    try {
      // Read-only: the segments list for push, an empty lookup for placements. Nothing is created.
      r = isPush ? await request(ctx, { hostKey: API, path: "/push/segments", token: tok }) : await request(ctx, { hostKey: API, path: "/placements", token: tok, query: { externalRef: "ov-probe" } });
    } catch (e) {
      if ((e as { hostKey?: unknown })?.hostKey === API) return { ok: false, detail: (e as Error).message, status: "needs_connection" };
      throw e;
    }
    const ok = okResponse(r);
    if (ok) {
      if (isPush) {
        const segs = Array.isArray(ok.body?.segments) ? ok.body.segments : null;
        return segs ? { ok: true, detail: `push interface reachable; ${segs.length} segment(s)` } : { ok: false, detail: "content_defect: GET /push/segments did not return segments in the contract's shape" };
      }
      return Array.isArray(ok.body?.placements) ? { ok: true, detail: "placements interface reachable" } : { ok: false, detail: "content_defect: GET /placements did not return a list in the contract's shape" };
    }
    if (r.kind === "response" && r.status === 401) return { ok: false, detail: "bad token: Legiit's placements interface did not accept it; store a new token", status: "needs_connection" };
    const f = failureOf(ctx, r, { refine });
    if (f.class === "setup_required") return { ok: false, detail: `insufficient scope: ${f.message}`, status: "needs_connection" };
    return { ok: false, detail: `${f.class}: ${f.message}` };
  },
};
