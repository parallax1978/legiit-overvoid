/**
 * Legiit catalog feed connector (read-only).
 *
 * Reads the feed Overvoid defines for Legiit's developers in docs/contracts/catalog-feed.md: **contract defined by
 * Overvoid, awaiting Legiit implementation**. Legiit has no such API today, so the operation is declared
 * `automated: "unverified"` until Legiit ships the contract and a probe succeeds against it.
 *
 * The feed is the first-party record of Legiit's live services and their sellers: whether a seller is an existing
 * verified seller (seller-only work goes only to them), which service pages exist (links go only to existing
 * services), and the programme's link parameter (a seller's own referral parameter is preserved). It exposes no
 * buyers, orders or revenue.
 *
 * Each read: GET /programme, then ONE page of GET /services. The cursor is a plain JSON object:
 *   { updatedSince: ISO | null, page: string | null, programmeVersion: string | null, done: boolean }
 * `updatedSince` stays fixed while a pass pages through; when the server's nextCursor is null the pass is done and
 * the next pass starts from that page's serverTime. A page cursor the server no longer accepts (400 invalid_cursor)
 * restarts the pass from `updatedSince` within the same call.
 *
 * Params: `limit` (or the source's `maxItems`) is sent as the page size only when it is configured; no page size is
 * ever invented here (the server documents and enforces its own maximum).
 *
 * Items (consumed by a family module; keep the shapes):
 * - kind "programme" (only when the programme version differs from cursor.programmeVersion, including the first
 *   read): meta { version, updatedAt, linkParam, termsUrl }.
 * - kind "service": meta { serviceId, title, category, active, updatedAt, sellerId, sellerUsername, verifiedSeller,
 *   refCode, contact, consent, audiences, linkParam }.
 * Malformed service records are skipped one by one (never a thrown read); a seller whose verifiedSeller is not
 * exactly true is reported as not verified.
 */
import type { FailureInfo } from "../../core/recovery";
import { failureOf, missingCredential, okResponse, request, type HttpResult } from "../http";
import type { DiscoveryItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, Restriction } from "../types";
import { isLegiitUrl } from "../../legiit/crawl";

const READ_AT = "2026-12-19";
export const SOURCES = {
  contract: "docs/contracts/catalog-feed.md",
} as const;
const src = (url: string) => ({ url, readAt: READ_AT });

export const CONTRACT_STATUS = "contract defined by Overvoid, awaiting Legiit implementation";
const API = "catalog";
const OP = "legiit.catalog.read";

const R_CONTRACT: Restriction = {
  summary: `Legiit has no catalog API today; this connector reads the feed defined in docs/contracts/catalog-feed.md (${CONTRACT_STATUS}). It stays unverified until Legiit implements the contract and a probe succeeds.`,
  automated: "unverified",
  conditions: [
    "Only against Legiit's own implementation of the contract, with a token scoped to catalog:read.",
    "Read-only: GET requests only; the feed exposes no buyers, orders or revenue.",
  ],
  sources: [src(SOURCES.contract)],
};

export const CATALOG_OPERATIONS: OperationSpec[] = [
  {
    id: OP, provider: "catalog", channel: "legiit_destinations", title: "Read Legiit's catalog feed (services, verified sellers, programme terms)", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery",
    restriction: R_CONTRACT,
    endpoint: { method: "GET", url: "https://legiit.com/api/overvoid/catalog/v1/services", docs: SOURCES.contract },
  },
];

// ------------------------------------------------------------------------------------------------
// Helpers

export interface CatalogCursor {
  updatedSince: string | null;
  page: string | null;
  programmeVersion: string | null;
  done: boolean;
}

interface Programme {
  version: string;
  updatedAt: string | null;
  linkParam: string | null;
  termsSummary: string;
  termsUrl: string;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
/** Opaque server values (ids, versions, cursors) are kept exactly as sent. */
const opaque = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const isIso = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v));
const posInt = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 1 ? v : null);
const httpsUrl = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  try {
    return new URL(v).protocol === "https:" ? v : null;
  } catch {
    return null;
  }
};
const webUrl = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  try {
    const p = new URL(v).protocol;
    return p === "https:" || p === "http:" ? v : null;
  } catch {
    return null;
  }
};
const email = (v: unknown): string | null => {
  const e = typeof v === "string" ? v.trim().toLowerCase() : "";
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
};

/** Error codes of the contract that need a class other than the HTTP default. */
function refine(status: number, body: any): Partial<FailureInfo> | null {
  const code = body?.error?.code;
  if (status === 403 && code === "insufficient_scope") return { class: "setup_required", message: "the catalog token lacks the catalog:read scope" };
  if (status === 401) return { class: "auth_expired", message: "Legiit's catalog API did not accept the token (missing, invalid or expired)" };
  return null;
}

const toError = (f: FailureInfo): Error => Object.assign(new Error(`${OP} failed: ${f.class}: ${f.message}`), { failure: f });

function cursorOf(c: Record<string, unknown>): CatalogCursor {
  return {
    updatedSince: isIso(c.updatedSince) ? c.updatedSince : null,
    page: opaque(c.page),
    programmeVersion: opaque(c.programmeVersion),
    done: c.done === true,
  };
}

function parseProgramme(body: any): Programme | null {
  const p = body?.programme;
  if (!isObj(p)) return null;
  const version = opaque(p.version);
  const termsUrl = httpsUrl(p.terms?.url);
  const termsSummary = typeof p.terms?.summary === "string" ? p.terms.summary.trim() : null;
  if (!version || !termsUrl || termsSummary === null) return null;
  let linkParam: string | null = null;
  if (p.link !== null && p.link !== undefined) {
    linkParam = str(p.link?.param);
    if (!linkParam) return null;
  }
  return { version, updatedAt: isIso(p.updatedAt) ? p.updatedAt : null, linkParam, termsSummary, termsUrl };
}

/** One service record as a discovery item, or null when it breaks the contract (skipped, never thrown). */
function serviceItem(s: unknown, observedAt: string, linkParam: string | null): DiscoveryItem | null {
  if (!isObj(s)) return null;
  const id = opaque(s.id);
  const url = httpsUrl(s.url);
  const title = str(s.title);
  if (!id || !url || !isLegiitUrl(url) || !title || typeof s.active !== "boolean" || !isIso(s.updatedAt)) return null;
  const seller = s.seller;
  if (!isObj(seller)) return null;
  const sellerId = opaque(seller.id);
  const sellerUsername = str(seller.username);
  if (!sellerId || !sellerUsername || typeof seller.verifiedSeller !== "boolean") return null;
  // A contact is usable only with a valid address; consent counts only for a usable contact.
  const contact = isObj(seller.contact) ? seller.contact : null;
  const contactEmail = contact ? email(contact.email) : null;
  const audiences = Array.isArray(seller.audiences)
    ? seller.audiences.flatMap((a: unknown) => {
        if (!isObj(a)) return [];
        const aUrl = webUrl(a.url);
        if (!aUrl) return [];
        const followers = typeof a.followers === "number" && Number.isFinite(a.followers) && a.followers >= 0 ? a.followers : null;
        return [{ url: aUrl, platform: str(a.platform) ?? "unknown", followers }];
      })
    : [];
  return {
    externalId: `service:${id}@${s.updatedAt}`,
    observedAt,
    url,
    text: title,
    kind: "service",
    author: sellerUsername,
    meta: {
      serviceId: id,
      title,
      category: str(s.category),
      active: s.active,
      updatedAt: s.updatedAt,
      sellerId,
      sellerUsername,
      verifiedSeller: seller.verifiedSeller,
      refCode: str(seller.refCode),
      contact: contactEmail,
      consent: contactEmail !== null && contact?.consent === "seller_updates",
      audiences,
      linkParam,
    },
  };
}

async function getProgramme(ctx: ProviderContext, tok: string): Promise<{ programme: Programme | null; r: HttpResult }> {
  const r = await request(ctx, { hostKey: API, path: "/programme", token: tok });
  const ok = okResponse(r);
  return { programme: ok ? parseProgramme(ok.body) : null, r };
}

// ------------------------------------------------------------------------------------------------
// Read

async function readCatalog(ctx: ProviderContext, input: { accountId: string | null; cursor: Record<string, unknown>; params: Record<string, unknown> }): Promise<ReadResult<DiscoveryItem>> {
  const tok = input.accountId ? await ctx.credential(input.accountId) : null;
  if (!tok) throw toError(missingCredential(input.accountId));
  const prev = cursorOf(input.cursor);
  const limit = posInt(input.params.limit) ?? posInt(input.params.maxItems);
  const observedAt = ctx.now().toISOString();
  let reads = 0;

  reads++;
  const { programme, r: pr } = await getProgramme(ctx, tok);
  if (!okResponse(pr)) throw toError(failureOf(ctx, pr, { refine }));
  if (!programme) throw toError({ class: "content_defect", message: "GET /programme did not return a programme with a version, terms (summary and https URL) and a link that is null or names its param" });
  const items: DiscoveryItem[] = [];
  if (programme.version !== prev.programmeVersion) {
    items.push({
      externalId: `programme:${programme.version}`,
      observedAt,
      url: programme.termsUrl,
      text: programme.termsSummary,
      kind: "programme",
      author: null,
      meta: { version: programme.version, updatedAt: programme.updatedAt, linkParam: programme.linkParam, termsUrl: programme.termsUrl },
    });
  }

  const page = (cursor: string | null) => request(ctx, { hostKey: API, path: "/services", token: tok, query: { updatedSince: prev.updatedSince, cursor, limit } });
  reads++;
  let sr = await page(prev.page);
  if (prev.page && sr.kind === "response" && sr.status === 400 && sr.body?.error?.code === "invalid_cursor") {
    // The server dropped the page cursor: restart this pass from its updatedSince (records are keyed, so a repeat is harmless).
    reads++;
    sr = await page(null);
  }
  const ok = okResponse(sr);
  if (!ok) throw toError(failureOf(ctx, sr, { refine }));
  const body = ok.body;
  if (!isObj(body) || !Array.isArray(body.services)) throw toError({ class: "content_defect", message: "GET /services did not return a services array" });
  const nextCursor = opaque(body.nextCursor);
  const serverTime = isIso(body.serverTime) ? body.serverTime : null;
  if (!nextCursor && !serverTime) throw toError({ class: "content_defect", message: "the last page of GET /services carried no serverTime, so the next pass cannot start from it" });
  let skipped = 0;
  for (const s of body.services) {
    const item = serviceItem(s, observedAt, programme.linkParam);
    if (item) items.push(item);
    else skipped++;
  }
  const next: CatalogCursor = { updatedSince: nextCursor ? prev.updatedSince : serverTime, page: nextCursor, programmeVersion: programme.version, done: !nextCursor };
  return { items, cursor: { ...next, readAt: observedAt, skipped }, usage: { reads } };
}

// ------------------------------------------------------------------------------------------------

export const catalogAdapter: ProviderAdapter = {
  id: "catalog",
  hostKeys: [API],
  operations: CATALOG_OPERATIONS,

  async execute(_ctx, input) {
    return { outcome: "failed", failure: { class: "hard_refusal", message: input.operation === OP ? "the catalog feed is read-only" : `unknown operation ${input.operation}` } };
  },

  async reconcile(_ctx, input) {
    return { state: "not_found", evidence: { reason: input.operation === OP ? "the catalog feed is read-only and creates nothing" : `unknown operation ${input.operation}` } };
  },

  async read(ctx, input) {
    if (input.operation === OP) return readCatalog(ctx, input);
    throw toError({ class: "hard_refusal", message: `unknown operation ${input.operation}` });
  },

  /**
   * Read-only: GET /programme with the account's token. Without a token, with a token Legiit refuses, or before the
   * catalog host is configured, the operation needs a connection (not a fault).
   */
  async probe(ctx, input) {
    if (input.operation !== OP) return { ok: false, detail: `unknown operation ${input.operation}` };
    const tok = input.accountId ? await ctx.credential(input.accountId) : null;
    if (!tok) return { ok: false, detail: "no credential for Legiit's catalog feed", status: "needs_connection" };
    let res: { programme: Programme | null; r: HttpResult };
    try {
      res = await getProgramme(ctx, tok);
    } catch (e) {
      if ((e as { hostKey?: unknown })?.hostKey === API) return { ok: false, detail: (e as Error).message, status: "needs_connection" };
      throw e;
    }
    const { programme, r } = res;
    if (okResponse(r)) return programme ? { ok: true, detail: `catalog feed reachable; programme version ${programme.version}` } : { ok: false, detail: "content_defect: GET /programme did not return a programme in the contract's shape" };
    const f = failureOf(ctx, r, { refine });
    if (r.kind === "response" && r.status === 401) return { ok: false, detail: "bad token: Legiit's catalog API did not accept it; store a new catalog token", status: "needs_connection" };
    if (f.class === "setup_required") return { ok: false, detail: "insufficient scope: the catalog token lacks catalog:read", status: "needs_connection" };
    return { ok: false, detail: `${f.class}: ${f.message}` };
  },
};
