/**
 * Overvoid marketing site connector (channel overvoid_site).
 *
 * The provider is Overvoid itself: this deployment serves the site API (docs/contracts/site-api.md, src/site/api.ts)
 * and the public pages on the configured marketing host. No third-party platform rule applies; the conditions are
 * Overvoid's own: the marketing host must be configured, a change to anything live waits for review B, pages come
 * from the deterministic templates and the seller rule is checked again by the server.
 *
 * - site.pages.publish: the page document is built from the engine's request (src/site/document.ts pageFromRequest)
 *   and POSTed with Overvoid's external reference and an idempotency key derived from the action key.
 * - site.pages.update (modify_published): the approved state hash travels in liveTarget.stateHash. The live page is
 *   read first; any other state is refused with nothing written (policy_denial). The new state is derived from the
 *   live state and the request by the same function the reviewer's preview used (applyChange), and the PUT carries
 *   the approved hash in If-Match, so a change that lands in between is refused by the server.
 * - site.redirects.set (modify_published): the same, for a redirect on the marketing host; a revert is another exact
 *   version.
 * - site.pages.read: live state of every page (state hash, live and variant version hashes, documents), the source of
 *   liveTarget.stateHash for a later change.
 * - Verification is a signed-out fetch of the public URL that must declare exactly the expected state hash (and, for
 *   a redirect, answer with the expected status and Location). The API saying "live" while the public URL shows
 *   something else is delivered_not_public.
 * - Reconcile never resends: it finds the write by the external reference the request carried.
 */
import { executeOutcome, failureOf, missingCredential, okResponse, request, sha256Hex, type HttpResult } from "../http";
import type { DiscoveryItem, ExecuteResult, MetricItem, OperationSpec, ProviderAdapter, ProviderContext, ReadResult, ReconcileResult, Restriction } from "../types";
import type { FailureInfo } from "../../core/recovery";
import { applyChange, pageFromRequest, redirectFromRequest, redirectStateHash, slugFor, stateHashOf, validatePage, type PageDocument, type PageState } from "../../site/document";
import { declaredHashes } from "../../site/render";

const READ_AT = "2026-12-19";
export const SOURCES = { contract: "docs/contracts/site-api.md" } as const;
const API = "site";
/** Generic self-identified robot: the site counts verification fetches as filtered, never as views. */
export const VERIFIER_UA = "OvervoidSiteCheckBot/1.0";

const R_OWN: Restriction = {
  summary:
    "Overvoid's own surface: this deployment serves the site API (docs/contracts/site-api.md) and the public pages on the Legiit-branded marketing host it is configured for. No third-party platform rule applies to it.",
  automated: "allowed_with_conditions",
  conditions: [
    "The marketing host must be configured (one DNS record and OV_SITE_ORIGIN); until then the API refuses to publish and the operation stays needs_connection.",
    "Pages render from the deterministic templates, or are complete pages an agent built, served in an origin of their own with no outside files.",
    "A change to a live page, a live variant, a redirect change or a revert waits for review B; the approved state hash is sent as If-Match and nothing is written if the live state changed.",
    "The server checks the seller rule on every document and redirect target before storing it (OD-10).",
  ],
  sources: [{ url: SOURCES.contract, readAt: READ_AT }],
};
const endpoint = (method: string, path: string) => ({ method, url: `{site api base}${path}`, docs: SOURCES.contract });

export const SITE_OPERATIONS: OperationSpec[] = [
  { id: "site.pages.publish", provider: "site", channel: "overvoid_site", title: "Publish a page or tool on the marketing site", spendEffect: "none", actionKinds: ["original"], verification: "public_fetch", isRead: false, restriction: R_OWN, endpoint: endpoint("POST", "/pages") },
  { id: "site.pages.update", provider: "site", channel: "overvoid_site", title: "Change a live page: new version, variant or revert (review B)", spendEffect: "none", actionKinds: ["modify_published"], verification: "public_fetch", isRead: false, restriction: R_OWN, endpoint: endpoint("PUT", "/pages/{slug}") },
  { id: "site.redirects.set", provider: "site", channel: "overvoid_site", title: "Set or revert a redirect on the marketing host (review B)", spendEffect: "none", actionKinds: ["modify_published"], verification: "public_fetch", isRead: false, restriction: R_OWN, endpoint: endpoint("PUT", "/redirects") },
  { id: "site.pages.read", provider: "site", channel: "overvoid_site", title: "Read the live state of every site page", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery", restriction: R_OWN, endpoint: endpoint("GET", "/pages?include=documents") },
];

// ------------------------------------------------------------------------------------------------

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

const enc = encodeURIComponent;
const failed = (cls: FailureInfo["class"], message: string): ExecuteResult => ({ outcome: "failed", failure: { class: cls, message } });

function refine(status: number, body: any): Partial<FailureInfo> | null {
  const code = body?.error?.code;
  if (status === 409 && code === "site_host_not_configured") return { class: "setup_required", message: String(body?.error?.fix ?? body?.error?.message ?? "the marketing host is not configured") };
  if (status === 409 && code === "slug_taken") return { class: "content_defect", message: "a page already lives at that slug" };
  if (status === 412) return { class: "policy_denial", message: `the live state changed since approval (now ${body?.error?.currentStateHash ?? "unknown"}); nothing was written` };
  if (status === 422 && code === "seller_rule") return { class: "policy_denial", message: `the site refused it under the seller rule: ${(body?.error?.details ?? []).join("; ").slice(0, 200)}` };
  if (status === 422 && code === "invalid_document") return { class: "content_defect", message: `the site refused the document: ${(body?.error?.details ?? []).join("; ").slice(0, 200)}` };
  if (status === 422 && code === "idempotency_key_reused") return { class: "hard_refusal", message: "idempotency key reused with a different request" };
  if (status === 428) return { class: "hard_refusal", message: String(body?.error?.message ?? "precondition required") };
  if (status === 403 && code === "not_owner") return { class: "policy_denial", message: "that page or redirect belongs to another site account" };
  return null;
}

/** Overvoid's reference for a write, derived from the action key: "ov-" + 40 hex characters. */
export async function externalRefFor(actionKey: string): Promise<string> {
  return `ov-${(await sha256Hex(`site:${actionKey}`)).slice(0, 40)}`;
}

const token = async (ctx: ProviderContext, accountId: string | null) => (accountId ? ctx.credential(accountId) : null);

async function getPage(ctx: ProviderContext, tok: string, slug: string): Promise<{ page: ApiPage | null; r: HttpResult }> {
  const r = await request(ctx, { hostKey: API, path: `/pages/${enc(slug)}`, token: tok });
  return { page: (okResponse(r)?.body?.page as ApiPage | undefined) ?? null, r };
}

async function getRedirect(ctx: ProviderContext, tok: string, path: string): Promise<{ redirect: any | null; r: HttpResult }> {
  const r = await request(ctx, { hostKey: API, path: "/redirects", token: tok, query: { path } });
  return { redirect: okResponse(r)?.body?.redirect ?? null, r };
}

/** Signed-out fetch of a public URL, no redirects followed. */
async function publicGet(ctx: ProviderContext, url: string): Promise<{ status: number; location: string | null; text: string; headers: Headers } | { error: string }> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(new DOMException("timeout", "TimeoutError")), 30_000);
  try {
    const res = await ctx.fetch(url, { method: "GET", redirect: "manual", signal: ac.signal, headers: { "user-agent": VERIFIER_UA, accept: "text/html" } });
    const text = (await res.text()).slice(0, 2_000_000);
    return { status: res.status, location: res.headers.get("location"), text, headers: res.headers };
  } catch (e) {
    return { error: String((e as Error)?.message ?? e).slice(0, 200) };
  } finally {
    clearTimeout(t);
  }
}

/** Verified only when the public page answers 200 at its own URL and declares exactly the expected state. */
async function publicCheckPage(ctx: ProviderContext, page: ApiPage, expectedState: string): Promise<ReconcileResult> {
  const base = { slug: page.slug, stateHash: page.stateHash, expectedState, publicUrl: page.url };
  if (!page.url) return { state: "delivered_not_public", evidence: { ...base, reason: "the marketing host is not configured, so the page has no public URL" } };
  const r = await publicGet(ctx, page.url);
  if ("error" in r) return { state: "submitted", evidence: { ...base, publicCheck: `unreachable (${r.error})` } };
  const declared = declaredHashes(r.text);
  const evidence = { ...base, httpStatus: r.status, declaredState: declared.state, declaredVersion: declared.version, headerState: r.headers.get("x-overvoid-state"), checkedAt: ctx.now().toISOString() };
  if (r.status === 200 && declared.state === expectedState) return { state: "verified", evidence, publicUrl: page.url, externalId: page.slug };
  return { state: "delivered_not_public", evidence: { ...evidence, reason: r.status !== 200 ? `the public URL answered ${r.status}` : "the public page does not show the expected state" } };
}

async function publicCheckRedirect(ctx: ProviderContext, red: { path: string; url: string | null; target: string | null; status: number | null; stateHash: string }): Promise<ReconcileResult> {
  const base = { path: red.path, stateHash: red.stateHash, target: red.target, status: red.status, publicUrl: red.url };
  if (!red.url) return { state: "delivered_not_public", evidence: { ...base, reason: "the marketing host is not configured" } };
  const r = await publicGet(ctx, red.url);
  if ("error" in r) return { state: "submitted", evidence: { ...base, publicCheck: `unreachable (${r.error})` } };
  const evidence = { ...base, httpStatus: r.status, location: r.location, checkedAt: ctx.now().toISOString() };
  const ok = red.target ? r.status === red.status && r.location === red.target : !(r.status >= 300 && r.status < 400);
  if (ok) return { state: "verified", evidence, publicUrl: red.url, externalId: `redirect:${red.path}` };
  return { state: "delivered_not_public", evidence: { ...evidence, reason: "the public path does not answer with the expected redirect" } };
}

// ------------------------------------------------------------------------------------------------
// Writes

async function publish(ctx: ProviderContext, input: { accountId: string; actionKey: string; payload: Record<string, any> }): Promise<ExecuteResult> {
  const p = input.payload;
  const doc = pageFromRequest(p);
  const v = validatePage(doc);
  if (!v.ok) return failed("content_defect", `the page is not valid: ${v.errors.slice(0, 5).join("; ")}`);
  const slug = slugFor(p);
  const tok = await token(ctx, input.accountId);
  if (!tok) return { outcome: "failed", failure: missingCredential(input.accountId) };
  const ref = await externalRefFor(input.actionKey);
  const r = await request(ctx, { hostKey: API, path: "/pages", method: "POST", token: tok, headers: { "idempotency-key": `${ref}:publish` }, json: { slug, document: doc, externalRef: ref, actionKey: input.actionKey } });
  return executeOutcome(ctx, r, (b) => (b?.page?.slug ? { externalId: String(b.page.slug), publicUrl: b.page.url ?? null } : null), { refine });
}

/** The live page and the state the request produces from it, or why not. Nothing is written here. */
async function planUpdate(ctx: ProviderContext, tok: string, p: Record<string, any>): Promise<{ slug: string; live: ApiPage; target: PageState } | ExecuteResult> {
  const expected = typeof p.liveTarget?.stateHash === "string" && p.liveTarget.stateHash ? p.liveTarget.stateHash : null;
  if (!expected) return failed("policy_denial", "a change to a live page needs the approved state (liveTarget.stateHash); nothing was written");
  const slug = slugFor(p);
  const { page, r } = await getPage(ctx, tok, slug);
  if (!page || !page.document) return r.kind === "response" && r.status === 404 ? failed("not_found", `no live page at /${slug}`) : { outcome: "failed", failure: failureOf(ctx, r, { refine }) };
  if (page.stateHash !== expected) return failed("policy_denial", `the live page changed since approval (approved ${expected}, live ${page.stateHash}); nothing was written`);
  const live: PageState = { control: page.document, variant: page.variant && page.variantDocument ? { document: page.variantDocument, share: page.variant.share } : null };
  const next = applyChange(live, p);
  if (!next.ok) return failed("content_defect", next.error);
  for (const d of [next.state.control, ...(next.state.variant ? [next.state.variant.document] : [])]) {
    const v = validatePage(d);
    if (!v.ok) return failed("content_defect", `the changed page is not valid: ${v.errors.slice(0, 5).join("; ")}`);
  }
  return { slug, live: page, target: next.state };
}

async function update(ctx: ProviderContext, input: { accountId: string; actionKey: string; payload: Record<string, any> }): Promise<ExecuteResult> {
  const tok = await token(ctx, input.accountId);
  if (!tok) return { outcome: "failed", failure: missingCredential(input.accountId) };
  const plan = await planUpdate(ctx, tok, input.payload);
  if ("outcome" in plan) return plan;
  const ref = await externalRefFor(input.actionKey);
  const r = await request(ctx, {
    hostKey: API, path: `/pages/${enc(plan.slug)}`, method: "PUT", token: tok,
    headers: { "if-match": `"${plan.live.stateHash}"`, "idempotency-key": `${ref}:update` },
    json: { document: plan.target.control, variant: plan.target.variant, externalRef: ref, actionKey: input.actionKey },
  });
  return executeOutcome(ctx, r, (b) => (b?.page?.slug ? { externalId: String(b.page.slug), publicUrl: b.page.url ?? null } : null), { refine });
}

async function setRedirect(ctx: ProviderContext, input: { accountId: string; actionKey: string; payload: Record<string, any> }): Promise<ExecuteResult> {
  const p = input.payload;
  const want = redirectFromRequest(p);
  if (!want) return failed("content_defect", "a redirect change needs site.redirect.path (and a target or the tracked destination)");
  const expected = typeof p.liveTarget?.stateHash === "string" && p.liveTarget.stateHash ? p.liveTarget.stateHash : null;
  if (!expected) return failed("policy_denial", "a redirect change needs the approved state (liveTarget.stateHash); nothing was written");
  const tok = await token(ctx, input.accountId);
  if (!tok) return { outcome: "failed", failure: missingCredential(input.accountId) };
  const { redirect, r } = await getRedirect(ctx, tok, want.path);
  if (!redirect) return { outcome: "failed", failure: failureOf(ctx, r, { refine }) };
  if (redirect.stateHash !== expected) return failed("policy_denial", `the redirect changed since approval (approved ${expected}, live ${redirect.stateHash}); nothing was written`);
  const ref = await externalRefFor(input.actionKey);
  const put = await request(ctx, {
    hostKey: API, path: "/redirects", method: "PUT", token: tok,
    headers: { "if-match": `"${expected}"`, "idempotency-key": `${ref}:redirect` },
    json: { path: want.path, target: want.target, status: want.status, externalRef: ref, actionKey: input.actionKey },
  });
  return executeOutcome(ctx, put, (b) => (b?.redirect?.path ? { externalId: `redirect:${b.redirect.path}`, publicUrl: b.redirect.url ?? null } : null), { refine });
}

// ------------------------------------------------------------------------------------------------
// Reconcile (never resends)

async function reconcilePage(ctx: ProviderContext, input: { operation: string; accountId: string; actionKey: string; payload: Record<string, any> }): Promise<ReconcileResult> {
  const tok = await token(ctx, input.accountId);
  if (!tok) return { state: "unknown", evidence: { reason: "no credential to look the page up" } };
  const ref = await externalRefFor(input.actionKey);
  const slug = slugFor(input.payload);
  const { page, r } = await getPage(ctx, tok, slug);
  if (!page) {
    if (r.kind === "response" && r.status === 404) return { state: "not_found", evidence: { slug, externalRef: ref } };
    return { state: "unknown", evidence: { reason: `lookup failed: ${r.kind === "response" ? r.status : r.error}` } };
  }
  const ours = input.operation === "site.pages.publish" ? page.externalRef === ref || page.lastChange.externalRef === ref : page.lastChange.externalRef === ref;
  if (!ours) {
    if (input.operation === "site.pages.update" && page.stateHash === input.payload.liveTarget?.stateHash) return { state: "not_found", evidence: { slug, stateHash: page.stateHash, reason: "the page is still in the approved state; the change was not applied" } };
    if (input.operation === "site.pages.publish") return { state: "not_found", evidence: { slug, externalRef: ref, reason: "the page at this slug was not made by this action" } };
    return { state: "failed", evidence: { slug, stateHash: page.stateHash, reason: "the page is in another state that this action did not make" } };
  }
  // The state this action made is the one the API reports as last made by it; the public page must show exactly it.
  if (input.operation === "site.pages.publish") {
    const expected = stateHashOf({ control: pageFromRequest(input.payload), variant: null });
    if (page.lastChange.externalRef === ref && page.stateHash !== expected) return { state: "failed", evidence: { slug, stateHash: page.stateHash, expected, reason: "the page this action made does not hold the document it sent" } };
  }
  return publicCheckPage(ctx, page, page.stateHash);
}

async function reconcileRedirect(ctx: ProviderContext, input: { accountId: string; actionKey: string; payload: Record<string, any> }): Promise<ReconcileResult> {
  const tok = await token(ctx, input.accountId);
  if (!tok) return { state: "unknown", evidence: { reason: "no credential to look the redirect up" } };
  const want = redirectFromRequest(input.payload);
  if (!want) return { state: "failed", evidence: { reason: "the request names no redirect" } };
  const ref = await externalRefFor(input.actionKey);
  const { redirect, r } = await getRedirect(ctx, tok, want.path);
  if (!redirect) return { state: "unknown", evidence: { reason: `lookup failed: ${r.kind === "response" ? r.status : r.error}` } };
  if (redirect.lastChange?.externalRef !== ref) {
    if (redirect.stateHash === input.payload.liveTarget?.stateHash) return { state: "not_found", evidence: { path: want.path, reason: "the redirect is still in the approved state; the change was not applied" } };
    return { state: "failed", evidence: { path: want.path, stateHash: redirect.stateHash, reason: "the redirect is in another state that this action did not make" } };
  }
  if (redirect.stateHash !== redirectStateHash(want)) return { state: "failed", evidence: { path: want.path, stateHash: redirect.stateHash, reason: "the redirect this action made does not point where it asked" } };
  return publicCheckRedirect(ctx, redirect);
}

// ------------------------------------------------------------------------------------------------
// Read and metrics

const toError = (f: FailureInfo): Error => Object.assign(new Error(`site.pages.read failed: ${f.class}: ${f.message}`), { failure: f });

async function readPages(ctx: ProviderContext, input: { accountId: string | null; cursor: Record<string, unknown> }): Promise<ReadResult<DiscoveryItem>> {
  const tok = await token(ctx, input.accountId);
  if (!tok) throw toError(missingCredential(input.accountId));
  const r = await request(ctx, { hostKey: API, path: "/pages", token: tok, query: { include: "documents" } });
  const pages = okResponse(r)?.body?.pages;
  if (!Array.isArray(pages)) throw toError(failureOf(ctx, r, { refine }));
  const observedAt = ctx.now().toISOString();
  const items: DiscoveryItem[] = (pages as ApiPage[]).map((p) => ({
    externalId: `${p.slug}@${p.stateHash.slice(0, 16)}`,
    observedAt,
    url: p.url ?? "",
    text: p.document?.title ?? p.slug,
    kind: "page",
    meta: { slug: p.slug, assetId: p.assetId, pageKind: p.kind, stateHash: p.stateHash, liveHash: p.live.hash, variant: p.variant, ctaHref: p.document?.cta?.href ?? null, variantCtaHref: p.variantDocument?.cta?.href ?? null, lastChange: p.lastChange, document: p.document ?? null, variantDocument: p.variantDocument ?? null },
  }));
  return { items, cursor: { readAt: observedAt }, usage: { reads: 1 } };
}

async function pageMetrics(ctx: ProviderContext, input: { accountId: string; externalIds: string[] }): Promise<{ items: MetricItem[] }> {
  const tok = await token(ctx, input.accountId);
  const observedAt = ctx.now().toISOString();
  const items: MetricItem[] = [];
  for (const id of input.externalIds) {
    const unknown = () => items.push(...["views", "cta_clicks", "tool_uses"].map((metric) => ({ externalId: id, metric, value: null, observedAt })));
    if (!tok || id.startsWith("redirect:")) {
      unknown();
      continue;
    }
    const r = await request(ctx, { hostKey: API, path: `/pages/${enc(id)}/stats`, token: tok });
    const versions = okResponse(r)?.body?.versions;
    if (!Array.isArray(versions)) {
      unknown();
      continue;
    }
    const sum = (k: string) => versions.reduce((a: number, v: any) => a + Number(v?.[k] ?? 0), 0);
    items.push({ externalId: id, metric: "views", value: sum("views"), observedAt }, { externalId: id, metric: "cta_clicks", value: sum("ctaClicks"), observedAt }, { externalId: id, metric: "tool_uses", value: sum("toolUses"), observedAt });
  }
  return { items };
}

// ------------------------------------------------------------------------------------------------

export const siteAdapter: ProviderAdapter = {
  id: "site",
  hostKeys: [API],
  operations: SITE_OPERATIONS,

  async execute(ctx, input) {
    if (input.operation === "site.pages.publish") return publish(ctx, input);
    if (input.operation === "site.pages.update") return update(ctx, input);
    if (input.operation === "site.redirects.set") return setRedirect(ctx, input);
    return failed("hard_refusal", `unknown operation ${input.operation}`);
  },

  async reconcile(ctx, input) {
    if (input.operation === "site.pages.publish" || input.operation === "site.pages.update") return reconcilePage(ctx, input);
    if (input.operation === "site.redirects.set") return reconcileRedirect(ctx, input);
    return { state: "failed", evidence: { reason: `unknown operation ${input.operation}` } };
  },

  async read(ctx, input) {
    if (input.operation === "site.pages.read") return readPages(ctx, input);
    throw toError({ class: "hard_refusal", message: `unknown operation ${input.operation}` });
  },

  async metrics(ctx, input) {
    return pageMetrics(ctx, input);
  },

  /**
   * Read-only: the API's status endpoint proves the key works and says whether the marketing host is configured.
   * Without a key or without the host, the operation needs a connection (not a fault).
   */
  async probe(ctx, input) {
    const tok = await token(ctx, input.accountId);
    if (!tok) return { ok: false, detail: "no key stored for the site account", status: "needs_connection" };
    const r = await request(ctx, { hostKey: API, path: "/status", token: tok });
    const b = okResponse(r)?.body;
    if (b && b.ready === true) return { ok: true, detail: `site API reachable; public pages on ${b.marketingOrigin}` };
    if (b && b.ready === false) return { ok: false, detail: String(b.fix ?? "the marketing host is not configured"), status: "needs_connection" };
    if (r.kind === "response" && r.status === 401) return { ok: false, detail: "the site API did not accept the stored key; store the same key again for the site account", status: "needs_connection" };
    const f = failureOf(ctx, r, { refine });
    return { ok: false, detail: `${f.class}: ${f.message}` };
  },
};

