/**
 * The site API (docs/contracts/site-api.md), served by Overvoid itself under /api/site/v1. The site adapter
 * (src/providers/site) is its only intended client.
 *
 * - Authentication: `Authorization: Bearer <key>`, where the key is the one stored for a site account (provider
 *   "site") through the dashboard's key form. The server compares it in constant time with each site account's stored
 *   key, resolved through the same credential resolver the adapter uses. Keys shorter than 32 characters never
 *   authenticate.
 * - Writes need an Idempotency-Key. A repeated key with the same request gets the first answer (header
 *   Idempotency-Replayed: true); with another request it is refused (422 idempotency_key_reused). Only successful
 *   answers are stored, so a refused write can be retried once its cause is fixed.
 * - Changes to a live page or redirect need If-Match with the state hash they were approved against; any other live
 *   state is refused with 412 and nothing is written.
 * - Until the marketing host is configured (OV_SITE_ORIGIN), writes are refused with 409 site_host_not_configured
 *   and the fix.
 * - The seller rule is checked on every document and redirect target before anything is stored (OD-10).
 */
import type pg from "pg";
import { createHash, timingSafeEqual } from "node:crypto";
import { all, one } from "../db/pool";
import { contentHash, isRedirectPath, isSafeHref, isSlug, pageStateHash, redirectStateHash, REDIRECT_STATUSES, sellerRuleDefects, validatePage, type PageDocument } from "./document";
import { assetIdForPage, assetIdForRedirect, livePageBySlug, livePagesWhere, pageStats, pageUrl, redirectAt, redirectHistory, type LivePage } from "./store";
import type { SitePort } from "./port";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const MAX_BODY = 1536 * 1024;
const MIN_KEY = 32;

export class SiteApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...headers } });
const errorResponse = (e: SiteApiError) => json(e.status, { error: { code: e.code, message: e.message, ...e.extra } });

const sha = (s: string) => createHash("sha256").update(s).digest();

/** The site account whose stored key matches the bearer key, or null. Every candidate is compared, in constant time. */
async function authenticate(port: SitePort, req: Request): Promise<string | null> {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "");
  if (!m || m[1]!.length < MIN_KEY) return null;
  const presented = sha(m[1]!);
  const accounts = await port.db.tx("ov_app", (c) => all<{ id: string }>(c, `select id from ov.accounts where provider = 'site' order by id`));
  let match: string | null = null;
  for (const a of accounts) {
    const key = await port.credential(a.id).catch(() => null);
    if (!key || key.length < MIN_KEY) continue;
    if (timingSafeEqual(sha(key), presented) && match === null) match = a.id;
  }
  return match;
}

interface ApiPage {
  slug: string;
  kind: string;
  url: string | null;
  assetId: string;
  stateHash: string;
  live: { hash: string };
  variant: { hash: string; share: number } | null;
  externalRef: string;
  lastChange: { externalRef: string; actionKey: string | null; at: string };
  document?: PageDocument;
  variantDocument?: PageDocument | null;
}

function pageView(p: LivePage, origin: string | null, withDocs: boolean): ApiPage {
  return {
    slug: p.row.slug,
    kind: p.row.kind,
    url: pageUrl(origin, p.row.slug),
    assetId: assetIdForPage(p.row.slug),
    stateHash: p.stateHash,
    live: { hash: p.controlHash },
    variant: p.variantHash && p.state.variant ? { hash: p.variantHash, share: p.state.variant.share } : null,
    externalRef: p.row.external_ref,
    lastChange: { externalRef: p.row.last_external_ref, actionKey: p.row.last_action_key, at: new Date(p.row.updated_at).toISOString() },
    ...(withDocs ? { document: p.state.control, variantDocument: p.state.variant?.document ?? null } : {}),
  };
}

async function readBody(req: Request): Promise<Record<string, any>> {
  const text = await req.text();
  if (text.length > MAX_BODY) throw new SiteApiError(413, "body_too_large", `the request body is over ${MAX_BODY} bytes`);
  try {
    const b = text ? JSON.parse(text) : {};
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new Error("not an object");
    return b;
  } catch {
    throw new SiteApiError(400, "invalid_json", "the request body must be a JSON object");
  }
}

function requireConfigured(port: SitePort): string {
  if (!port.config.origin) throw new SiteApiError(409, "site_host_not_configured", port.config.problem ?? "the marketing host is not configured", { fix: port.config.problem });
  return port.config.origin;
}

function checkDocument(doc: unknown, at: string): PageDocument {
  const v = validatePage(doc);
  if (!v.ok) throw new SiteApiError(422, "invalid_document", `${at} is not a valid page document`, { details: v.errors.slice(0, 20) });
  const rule = sellerRuleDefects(v.doc);
  if (rule.length) throw new SiteApiError(422, "seller_rule", "Overvoid never recruits sellers or freelancers (OD-09, OD-10); nothing was stored", { details: rule.slice(0, 20) });
  return v.doc;
}

const ifMatch = (req: Request): string | null => /^"?([0-9a-f]{64})"?$/.exec((req.headers.get("if-match") ?? "").trim())?.[1] ?? null;
const refOf = (b: Record<string, any>): { externalRef: string; actionKey: string | null } => {
  if (typeof b.externalRef !== "string" || !/^[A-Za-z0-9._:-]{1,120}$/.test(b.externalRef)) throw new SiteApiError(422, "invalid_request", "externalRef must be 1-120 characters of [A-Za-z0-9._:-]");
  return { externalRef: b.externalRef, actionKey: typeof b.actionKey === "string" ? b.actionKey.slice(0, 200) : null };
};

/** Run a write once per (account, Idempotency-Key). Only successful answers are stored. */
async function idempotent(port: SitePort, accountId: string, req: Request, body: unknown, run: (c: pg.PoolClient) => Promise<{ status: number; body: unknown }>): Promise<Response> {
  const key = (req.headers.get("idempotency-key") ?? "").trim();
  if (!key || key.length > 200) throw new SiteApiError(428, "idempotency_key_required", "writes need an Idempotency-Key header (1-200 characters)");
  const requestHash = contentHash({ m: req.method, p: new URL(req.url).pathname, b: body, ifMatch: ifMatch(req) });
  return port.db.tx("ov_app", async (c) => {
    await c.query(`select pg_advisory_xact_lock(hashtext($1))`, [`ov.site.idempotency:${accountId}:${key}`]);
    const prev = await one<{ request_hash: string; status: number; body: unknown }>(c, `select request_hash, status, body from ov.site_idempotency where account_id = $1 and key = $2`, [accountId, key]);
    if (prev) {
      if (prev.request_hash !== requestHash) return errorResponse(new SiteApiError(422, "idempotency_key_reused", "this Idempotency-Key was used with a different request"));
      return json(prev.status, prev.body, { "idempotency-replayed": "true" });
    }
    const out = await run(c);
    if (out.status >= 200 && out.status < 300) await c.query(`insert into ov.site_idempotency (account_id, key, request_hash, status, body, created_at) values ($1, $2, $3, $4, $5, $6)`, [accountId, key, requestHash, out.status, JSON.stringify(out.body), port.now()]);
    return json(out.status, out.body);
  });
}

async function audit(c: pg.PoolClient, accountId: string, action: string, subject: string, detail: Record<string, unknown>): Promise<void> {
  await c.query(`insert into ov.audit_log (actor, action, subject, detail) values ($1, $2, $3, $4)`, [`site-api:${accountId}`, action, subject, detail]);
}

async function insertVersion(c: pg.PoolClient, pageId: string, role: "control" | "variant", doc: PageDocument, operation: string, ref: { externalRef: string; actionKey: string | null }, now: Date): Promise<string> {
  const r = await one<{ id: string }>(
    c,
    `insert into ov.site_page_versions (page_id, seq, role, document, content_hash, operation, action_key, external_ref, created_at)
     values ($1, coalesce((select max(seq) from ov.site_page_versions where page_id = $1), 0) + 1, $2, $3, $4, $5, $6, $7, $8) returning id`,
    [pageId, role, JSON.stringify(doc), contentHash(doc), operation, ref.actionKey, ref.externalRef, now],
  );
  return r!.id;
}

// ------------------------------------------------------------------------------------------------
// Handlers

async function publishPage(port: SitePort, accountId: string, req: Request): Promise<Response> {
  const body = await readBody(req);
  return idempotent(port, accountId, req, body, async (c) => {
    const origin = requireConfigured(port);
    if (!isSlug(body.slug)) throw new SiteApiError(422, "invalid_request", "slug must be lower-case letters, digits and hyphens (1-80)");
    const ref = refOf(body);
    const doc = checkDocument(body.document, "document");
    const now = port.now();
    if (await one(c, `select 1 from ov.site_pages where slug = $1`, [body.slug])) throw new SiteApiError(409, "slug_taken", `a page already lives at /${body.slug}`);
    const stateHash = pageStateHash({ control: contentHash(doc), variant: null });
    const page = await one<{ id: string }>(
      c,
      `insert into ov.site_pages (slug, kind, account_id, state_hash, external_ref, last_external_ref, last_action_key, created_at, updated_at) values ($1, $2, $3, $4, $5, $5, $6, $7, $7) returning id`,
      [body.slug, doc.kind, accountId, stateHash, ref.externalRef, ref.actionKey, now],
    );
    const vid = await insertVersion(c, page!.id, "control", doc, "site.pages.publish", ref, now);
    await c.query(`update ov.site_pages set live_version_id = $2 where id = $1`, [page!.id, vid]);
    await audit(c, accountId, "site.page.publish", `page:${body.slug}`, { fromState: null, toState: stateHash, controlHash: contentHash(doc), variantHash: null, variantShare: null, ...ref });
    const live = await livePageBySlug(c, body.slug);
    return { status: 201, body: { page: pageView(live!, origin, false) } };
  });
}

async function updatePage(port: SitePort, accountId: string, req: Request, slug: string): Promise<Response> {
  const body = await readBody(req);
  const expected = ifMatch(req);
  if (!expected) throw new SiteApiError(428, "if_match_required", "a change to a live page needs If-Match with the state hash it was approved against");
  return idempotent(port, accountId, req, body, async (c) => {
    const origin = requireConfigured(port);
    const ref = refOf(body);
    const live = await livePageBySlug(c, slug, { forUpdate: true });
    if (!live) throw new SiteApiError(404, "not_found", `no page at /${slug}`);
    if (live.row.account_id !== accountId) throw new SiteApiError(403, "not_owner", "this page belongs to another site account");
    if (live.stateHash !== expected) throw new SiteApiError(412, "state_changed", "the live page is not in the state this change was approved against; nothing was written", { currentStateHash: live.stateHash });
    const control = body.document === undefined ? live.state.control : checkDocument(body.document, "document");
    if (control.kind !== live.row.kind) throw new SiteApiError(422, "invalid_document", "a page's kind cannot change");
    let variant: { document: PageDocument; share: number } | null = live.state.variant;
    if (body.variant !== undefined) {
      if (body.variant === null) variant = null;
      else {
        const share = Number(body.variant?.share);
        if (!(share > 0 && share < 1)) throw new SiteApiError(422, "invalid_request", "variant.share must be between 0 and 1");
        const vd = checkDocument(body.variant?.document, "variant.document");
        if (vd.kind !== live.row.kind) throw new SiteApiError(422, "invalid_document", "a variant has the page's kind");
        variant = { document: vd, share };
      }
    }
    const now = port.now();
    const controlHash = contentHash(control);
    const variantHash = variant ? contentHash(variant.document) : null;
    if (variant && variantHash === controlHash) throw new SiteApiError(422, "invalid_request", "a variant must differ from the control");
    const stateHash = pageStateHash({ control: controlHash, variant: variant ? { hash: variantHash!, share: variant.share } : null });
    const liveId = controlHash === live.controlHash ? live.row.live_version_id : await insertVersion(c, live.row.id, "control", control, "site.pages.update", ref, now);
    const variantId = !variant ? null : variantHash === live.variantHash ? live.row.variant_version_id : await insertVersion(c, live.row.id, "variant", variant.document, "site.pages.update", ref, now);
    await c.query(`update ov.site_pages set live_version_id = $2, variant_version_id = $3, variant_share = $4, state_hash = $5, last_external_ref = $6, last_action_key = $7, updated_at = $8 where id = $1`, [live.row.id, liveId, variantId, variant?.share ?? null, stateHash, ref.externalRef, ref.actionKey, now]);
    await audit(c, accountId, "site.page.update", `page:${slug}`, { fromState: live.stateHash, toState: stateHash, controlHash, variantHash, variantShare: variant?.share ?? null, changed: stateHash !== live.stateHash, ...ref });
    const after = await livePageBySlug(c, slug);
    return { status: 200, body: { page: pageView(after!, origin, false), changed: stateHash !== live.stateHash } };
  });
}

async function setRedirect(port: SitePort, accountId: string, req: Request): Promise<Response> {
  const body = await readBody(req);
  const expected = ifMatch(req);
  if (!expected) throw new SiteApiError(428, "if_match_required", "a redirect change needs If-Match with the redirect's state hash (the empty state's hash for a new path)");
  return idempotent(port, accountId, req, body, async (c) => {
    requireConfigured(port);
    if (!isRedirectPath(body.path)) throw new SiteApiError(422, "invalid_request", "path must be a path on the marketing host, such as /seo-costs (not /r/, /_next/, /api/ or /.well-known/)");
    const ref = refOf(body);
    const target = body.target === null ? null : body.target;
    if (target !== null && !isSafeHref(target)) throw new SiteApiError(422, "invalid_request", "target must be an absolute https URL or null");
    const status = target === null ? null : Number(body.status);
    if (target !== null && !(REDIRECT_STATUSES as readonly number[]).includes(status!)) throw new SiteApiError(422, "invalid_request", "status must be 301, 302, 307 or 308");
    const rule = sellerRuleDefects(null, target);
    if (rule.length) throw new SiteApiError(422, "seller_rule", "Overvoid never recruits sellers or freelancers (OD-09, OD-10); nothing was stored", { details: rule });
    const cur = await redirectAt(c, body.path, { forUpdate: true });
    if (cur.account_id && cur.account_id !== accountId) throw new SiteApiError(403, "not_owner", "this redirect belongs to another site account");
    if (cur.state_hash !== expected) throw new SiteApiError(412, "state_changed", "the redirect is not in the state this change was approved against; nothing was written", { currentStateHash: cur.state_hash });
    const now = port.now();
    const stateHash = redirectStateHash({ path: body.path, target, status: status as any });
    let id = cur.id;
    if (!id) {
      id = (await one<{ id: string }>(c, `insert into ov.site_redirects (path, account_id, state_hash, last_external_ref, last_action_key, created_at, updated_at) values ($1, $2, $3, $4, $5, $6, $6) returning id`, [body.path, accountId, stateHash, ref.externalRef, ref.actionKey, now]))!.id;
    }
    const v = await one<{ id: string }>(
      c,
      `insert into ov.site_redirect_versions (redirect_id, seq, target, status, state_hash, action_key, external_ref, created_at)
       values ($1, coalesce((select max(seq) from ov.site_redirect_versions where redirect_id = $1), 0) + 1, $2, $3, $4, $5, $6, $7) returning id`,
      [id, target, status, stateHash, ref.actionKey, ref.externalRef, now],
    );
    await c.query(`update ov.site_redirects set current_version_id = $2, state_hash = $3, last_external_ref = $4, last_action_key = $5, updated_at = $6 where id = $1`, [id, v!.id, stateHash, ref.externalRef, ref.actionKey, now]);
    await audit(c, accountId, "site.redirect.set", `redirect:${body.path}`, { fromState: cur.state_hash, toState: stateHash, target, status, ...ref });
    return { status: 200, body: { redirect: await redirectView(c, port.config.origin, body.path) } };
  });
}

async function redirectView(c: pg.PoolClient, origin: string | null, path: string) {
  const r = await redirectAt(c, path);
  return { path: r.path, url: origin ? `${origin}${r.path}` : null, assetId: assetIdForRedirect(r.path), target: r.target, status: r.status, stateHash: r.state_hash, lastChange: r.last_external_ref ? { externalRef: r.last_external_ref, actionKey: r.last_action_key } : null, versions: r.id ? await redirectHistory(c, r.id) : [] };
}

// ------------------------------------------------------------------------------------------------

/** Route a request under /api/site/v1. `segments` are the path segments after v1. */
export async function handleSiteApi(req: Request, segments: string[], getPort: () => Promise<SitePort>): Promise<Response> {
  let port: SitePort;
  try {
    port = await getPort();
  } catch {
    return json(503, { error: { code: "unavailable", message: "the site API cannot reach its database" } });
  }
  try {
    const accountId = await authenticate(port, req);
    if (!accountId) throw new SiteApiError(401, "unauthorized", "a site account's key is required (Authorization: Bearer <key>)");
    const [a, b, c3] = segments;
    const url = new URL(req.url);
    const m = req.method.toUpperCase();
    if (a === "status" && !b && m === "GET") {
      return json(200, { ready: !!port.config.origin, marketingOrigin: port.config.origin, fix: port.config.problem, account: accountId });
    }
    if (a === "pages" && !b && m === "GET") {
      const q = url.searchParams;
      let slug = q.get("slug") ?? undefined;
      const byUrl = q.get("url");
      if (byUrl) {
        if (!port.config.origin || !byUrl.startsWith(`${port.config.origin}/`)) return json(200, { pages: [] });
        slug = byUrl.slice(port.config.origin.length + 1).replace(/\/$/, "");
        if (!isSlug(slug)) return json(200, { pages: [] });
      }
      const pages = await port.db.tx("ov_app", (c) => livePagesWhere(c, { externalRef: q.get("externalRef") ?? undefined, slug }));
      return json(200, { pages: pages.map((p) => pageView(p, port.config.origin, q.get("include") === "documents")) });
    }
    if (a === "pages" && !b && m === "POST") return await publishPage(port, accountId, req);
    if (a === "pages" && b && !c3 && m === "GET") {
      if (!isSlug(b)) throw new SiteApiError(404, "not_found", "no such page");
      const p = await port.db.tx("ov_app", (c) => livePageBySlug(c, b));
      if (!p) throw new SiteApiError(404, "not_found", `no page at /${b}`);
      return json(200, { page: pageView(p, port.config.origin, true) });
    }
    if (a === "pages" && b && c3 === "stats" && m === "GET") {
      if (!isSlug(b)) throw new SiteApiError(404, "not_found", "no such page");
      const out = await port.db.tx("ov_app", async (c) => {
        const p = await livePageBySlug(c, b);
        return p ? { slug: b, stateHash: p.stateHash, versions: await pageStats(c, p.row.id) } : null;
      });
      if (!out) throw new SiteApiError(404, "not_found", `no page at /${b}`);
      return json(200, out);
    }
    if (a === "pages" && b && !c3 && m === "PUT") {
      if (!isSlug(b)) throw new SiteApiError(404, "not_found", "no such page");
      return await updatePage(port, accountId, req, b);
    }
    if (a === "redirects" && !b && m === "GET") {
      const path = url.searchParams.get("path");
      if (!isRedirectPath(path)) throw new SiteApiError(422, "invalid_request", "path must be a path on the marketing host");
      return json(200, { redirect: await port.db.tx("ov_app", (c) => redirectView(c, port.config.origin, path)) });
    }
    if (a === "redirects" && !b && m === "PUT") return await setRedirect(port, accountId, req);
    throw new SiteApiError(m === "GET" || m === "POST" || m === "PUT" ? 404 : 405, m === "GET" || m === "POST" || m === "PUT" ? "not_found" : "method_not_allowed", "no such endpoint");
  } catch (e) {
    if (e instanceof SiteApiError) return errorResponse(e);
    port.log("site_api_error", { message: e instanceof Error ? e.message.slice(0, 200) : String(e).slice(0, 200) });
    return json(500, { error: { code: "internal", message: "the write may not have been applied; look it up before retrying" } });
  }
}
