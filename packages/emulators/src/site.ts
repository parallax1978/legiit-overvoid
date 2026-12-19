/**
 * Overvoid marketing-site emulator: the site API contract (docs/contracts/site-api.md) and the public pages, for the
 * adapter's contract tests and the simulation. The real server is src/site (exercised against a database by
 * tests/db/site.test.ts); this emulator keeps the same shapes, error codes and hashes in memory.
 *
 * API (host, default site.emulator.local; base path "/"): bearer keys, Idempotency-Key replay of successful writes,
 * If-Match state hashes on changes, lookups by external reference, redirects with version history, status endpoint.
 * Public site (publicHost, default sitepub.emulator.local): GET /<slug> answers a small page that declares its state
 * and version hashes in <meta name="overvoid-state"> and <meta name="overvoid-version">; GET on a redirect path answers
 * its status and Location. Pages in `hidden` are accepted by the API but not shown publicly (404).
 *
 * Hashes follow the contract: SHA-256 of canonical JSON (sorted keys, no whitespace); a page's state hash covers
 * {live: control hash, variant: {hash, share} | null}; a redirect's covers {path, target, status}.
 */
import { createHash } from "node:crypto";
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface SiteEmulatorPage {
  slug: string;
  kind: string;
  account: string;
  control: { document: any; hash: string };
  variant: { document: any; hash: string; share: number } | null;
  stateHash: string;
  externalRef: string;
  lastChange: { externalRef: string; actionKey: string | null; at: string };
  versions: Array<{ seq: number; role: "control" | "variant"; hash: string; externalRef: string; actionKey: string | null }>;
}

export interface SiteEmulatorRedirect {
  path: string;
  target: string | null;
  status: number | null;
  stateHash: string;
  lastChange: { externalRef: string; actionKey: string | null } | null;
  versions: Array<{ seq: number; target: string | null; status: number | null; stateHash: string; actionKey: string | null }>;
}

export interface SiteEmulator {
  host: string;
  publicHost: string;
  /** The marketing origin pages are served on; null: not configured (writes refused with the fix). */
  origin: string | null;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  handlePublic: (req: EmulatedRequest) => EmulatedResponse;
  pages: Map<string, SiteEmulatorPage>;
  redirects: Map<string, SiteEmulatorRedirect>;
  /** Bearer key -> site account id. */
  keys: Map<string, string>;
  /** Slugs the API reports live but the public site does not show. */
  hidden: Set<string>;
  stats: Map<string, { views: number; ctaClicks: number; toolUses: number }>;
}

export function siteCanonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map((x) => siteCanonicalJson(x === undefined ? null : x)).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${siteCanonicalJson(o[k])}`).join(",")}}`;
}
export const siteContentHash = (v: unknown): string => createHash("sha256").update(siteCanonicalJson(v)).digest("hex");
export const sitePageStateHash = (control: string, variant: { hash: string; share: number } | null): string => siteContentHash({ live: control, variant });
export const siteRedirectStateHash = (path: string, target: string | null, status: number | null): string => siteContentHash({ path, target, status: target ? status : null });

const err = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) => json(status, { error: { code, message, ...extra } });
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;
const PATH = /^\/[A-Za-z0-9][A-Za-z0-9._~\-/]{0,199}$/;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function createSiteEmulator(opts: { host?: string; publicHost?: string; origin?: string | null; now?: () => Date } = {}): SiteEmulator {
  const host = opts.host ?? "site.emulator.local";
  const publicHost = opts.publicHost ?? "sitepub.emulator.local";
  const now = opts.now ?? (() => new Date());
  const pages = new Map<string, SiteEmulatorPage>();
  const redirects = new Map<string, SiteEmulatorRedirect>();
  const keys = new Map<string, string>();
  const hidden = new Set<string>();
  const stats = new Map<string, { views: number; ctaClicks: number; toolUses: number }>();
  const idem = new Map<string, { hash: string; res: EmulatedResponse }>();
  let seq = 0;

  const em: SiteEmulator = { host, publicHost, origin: opts.origin === undefined ? `https://${publicHost}` : opts.origin, handle, handlePublic, pages, redirects, keys, hidden, stats };

  const view = (p: SiteEmulatorPage, docs: boolean) => ({
    slug: p.slug, kind: p.kind, url: em.origin ? `${em.origin}/${p.slug}` : null, assetId: `site:page:${p.slug}`, stateHash: p.stateHash,
    live: { hash: p.control.hash }, variant: p.variant ? { hash: p.variant.hash, share: p.variant.share } : null, externalRef: p.externalRef, lastChange: p.lastChange,
    ...(docs ? { document: p.control.document, variantDocument: p.variant?.document ?? null } : {}),
  });
  const redirectView = (path: string) => {
    const r = redirects.get(path);
    if (!r) return { path, url: em.origin ? `${em.origin}${path}` : null, assetId: `site:redirect:${path}`, target: null, status: null, stateHash: siteRedirectStateHash(path, null, null), lastChange: null, versions: [] };
    return { path, url: em.origin ? `${em.origin}${path}` : null, assetId: `site:redirect:${path}`, target: r.target, status: r.status, stateHash: r.stateHash, lastChange: r.lastChange, versions: r.versions };
  };

  function write(req: EmulatedRequest, account: string, run: () => EmulatedResponse): EmulatedResponse {
    const key = req.headers.get("idempotency-key");
    if (!key) return err(428, "idempotency_key_required", "writes need an Idempotency-Key header");
    const ifMatch = /^"?([0-9a-f]{64})"?$/.exec(req.headers.get("if-match") ?? "")?.[1] ?? null;
    const hash = siteContentHash({ m: req.method, p: req.url.pathname, b: req.body, ifMatch });
    const prev = idem.get(`${account}:${key}`);
    if (prev) return prev.hash === hash ? { ...prev.res, headers: { ...prev.res.headers, "idempotency-replayed": "true" } } : err(422, "idempotency_key_reused", "this Idempotency-Key was used with a different request");
    const res = run();
    if (res.status >= 200 && res.status < 300) idem.set(`${account}:${key}`, { hash, res });
    return res;
  }

  function handle(req: EmulatedRequest): EmulatedResponse {
    const tok = bearer(req);
    const account = tok ? keys.get(tok) : undefined;
    if (!account) return err(401, "unauthorized", "a site account's key is required");
    const parts = req.url.pathname.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
    const [a, b, c] = parts;
    const body = (req.body ?? {}) as Record<string, any>;
    const notConfigured = () => err(409, "site_host_not_configured", "the marketing host is not configured", { fix: "set OV_SITE_ORIGIN" });
    if (a === "status" && req.method === "GET") return json(200, { ready: !!em.origin, marketingOrigin: em.origin, fix: em.origin ? null : "set OV_SITE_ORIGIN", account });
    if (a === "pages" && !b && req.method === "GET") {
      const ref = req.url.searchParams.get("externalRef");
      const slug = req.url.searchParams.get("slug");
      const list = [...pages.values()].filter((p) => (!ref || p.externalRef === ref || p.lastChange.externalRef === ref) && (!slug || p.slug === slug));
      return json(200, { pages: list.map((p) => view(p, req.url.searchParams.get("include") === "documents")) });
    }
    if (a === "pages" && !b && req.method === "POST")
      return write(req, account, () => {
        if (!em.origin) return notConfigured();
        if (!SLUG.test(body.slug ?? "")) return err(422, "invalid_request", "bad slug");
        if (!body.document || typeof body.document.title !== "string" || !body.document.title) return err(422, "invalid_document", "not a page document", { details: ["document.title"] });
        if (pages.has(body.slug)) return err(409, "slug_taken", "slug taken");
        const at = now().toISOString();
        const hash = siteContentHash(body.document);
        const p: SiteEmulatorPage = { slug: body.slug, kind: body.document.kind, account, control: { document: body.document, hash }, variant: null, stateHash: sitePageStateHash(hash, null), externalRef: body.externalRef, lastChange: { externalRef: body.externalRef, actionKey: body.actionKey ?? null, at }, versions: [{ seq: ++seq, role: "control", hash, externalRef: body.externalRef, actionKey: body.actionKey ?? null }] };
        pages.set(p.slug, p);
        return json(201, { page: view(p, false) });
      });
    if (a === "pages" && b && c === "stats" && req.method === "GET") {
      const p = pages.get(b);
      if (!p) return err(404, "not_found", "no page");
      const s = stats.get(b) ?? { views: 0, ctaClicks: 0, toolUses: 0 };
      return json(200, { slug: b, stateHash: p.stateHash, versions: [{ versionHash: p.control.hash, views: s.views, ctaClicks: s.ctaClicks, toolUses: s.toolUses, filtered: 0 }] });
    }
    if (a === "pages" && b && !c && req.method === "GET") {
      const p = pages.get(b);
      return p ? json(200, { page: view(p, true) }) : err(404, "not_found", "no page");
    }
    if (a === "pages" && b && !c && req.method === "PUT") {
      const ifMatch = /^"?([0-9a-f]{64})"?$/.exec(req.headers.get("if-match") ?? "")?.[1];
      if (!ifMatch) return err(428, "if_match_required", "If-Match required");
      return write(req, account, () => {
        if (!em.origin) return notConfigured();
        const p = pages.get(b);
        if (!p) return err(404, "not_found", "no page");
        if (p.account !== account) return err(403, "not_owner", "another account's page");
        if (p.stateHash !== ifMatch) return err(412, "state_changed", "state changed", { currentStateHash: p.stateHash });
        const control = body.document === undefined ? p.control : { document: body.document, hash: siteContentHash(body.document) };
        const variant = body.variant === undefined ? p.variant : body.variant === null ? null : { document: body.variant.document, hash: siteContentHash(body.variant.document), share: Number(body.variant.share) };
        if (control.hash !== p.control.hash) p.versions.push({ seq: ++seq, role: "control", hash: control.hash, externalRef: body.externalRef, actionKey: body.actionKey ?? null });
        if (variant && variant.hash !== p.variant?.hash) p.versions.push({ seq: ++seq, role: "variant", hash: variant.hash, externalRef: body.externalRef, actionKey: body.actionKey ?? null });
        const before = p.stateHash;
        p.control = control;
        p.variant = variant;
        p.stateHash = sitePageStateHash(control.hash, variant ? { hash: variant.hash, share: variant.share } : null);
        p.lastChange = { externalRef: body.externalRef, actionKey: body.actionKey ?? null, at: now().toISOString() };
        return json(200, { page: view(p, false), changed: before !== p.stateHash });
      });
    }
    if (a === "redirects" && !b && req.method === "GET") {
      const path = req.url.searchParams.get("path") ?? "";
      if (!PATH.test(path)) return err(422, "invalid_request", "bad path");
      return json(200, { redirect: redirectView(path) });
    }
    if (a === "redirects" && !b && req.method === "PUT") {
      const ifMatch = /^"?([0-9a-f]{64})"?$/.exec(req.headers.get("if-match") ?? "")?.[1];
      if (!ifMatch) return err(428, "if_match_required", "If-Match required");
      return write(req, account, () => {
        if (!em.origin) return notConfigured();
        const path = String(body.path ?? "");
        if (!PATH.test(path)) return err(422, "invalid_request", "bad path");
        const cur = redirectView(path);
        if (cur.stateHash !== ifMatch) return err(412, "state_changed", "state changed", { currentStateHash: cur.stateHash });
        const target = body.target ?? null;
        const status = target ? Number(body.status) : null;
        const stateHash = siteRedirectStateHash(path, target, status);
        const r = redirects.get(path) ?? { path, target: null, status: null, stateHash, lastChange: null, versions: [] };
        r.versions.push({ seq: r.versions.length + 1, target, status, stateHash, actionKey: body.actionKey ?? null });
        Object.assign(r, { target, status, stateHash, lastChange: { externalRef: body.externalRef, actionKey: body.actionKey ?? null } });
        redirects.set(path, r);
        return json(200, { redirect: redirectView(path) });
      });
    }
    return err(404, "not_found", "no such endpoint");
  }

  function handlePublic(req: EmulatedRequest): EmulatedResponse {
    const path = req.url.pathname;
    const r = redirects.get(path);
    if (r?.target) return { status: r.status ?? 302, headers: { location: r.target } };
    const slug = path.replace(/^\/+|\/+$/g, "");
    const p = pages.get(slug);
    if (!p || hidden.has(slug) || !em.origin) return { status: 404, body: "Not found", headers: { "content-type": "text/plain" } };
    const s = stats.get(slug) ?? { views: 0, ctaClicks: 0, toolUses: 0 };
    if (!/bot\b|crawler|spider/i.test(req.headers.get("user-agent") ?? "")) s.views++;
    stats.set(slug, s);
    const doc = p.control.document;
    return {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8", "x-overvoid-state": p.stateHash, "x-overvoid-version": p.control.hash },
      body: `<!doctype html><html><head><title>${esc(doc.title)}</title><meta name="overvoid-state" content="${p.stateHash}"><meta name="overvoid-version" content="${p.control.hash}"></head><body><h1>${esc(doc.title)}</h1></body></html>`,
    };
  }

  return em;
}
