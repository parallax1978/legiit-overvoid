/**
 * Shared HTTP plumbing for provider adapters: one request function, and the mapping from an HTTP outcome to the
 * engine's ExecuteResult and FailureInfo.
 *
 * Rules that hold for every adapter:
 * - A write whose response was lost (timeout, connection drop) or that got a 5xx may have taken effect: it is
 *   reported as `unknown`, so the reconciler looks for it before anything else happens. It is never resent blind.
 * - A 429 on a write was refused by the provider, so it is an ordinary rate-limit failure with the provider's
 *   reset time.
 * - Reads have no side effects: every failure is an ordinary failure.
 * - Response bodies are never logged whole; a short excerpt goes into the failure message, with any token-like
 *   strings removed.
 */
import { classifyHttp, type FailureInfo } from "../core/recovery";
import type { ExecuteResult, ProviderContext } from "./types";

export interface HttpRequest {
  hostKey: string;
  path: string;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  query?: Record<string, string | number | boolean | null | undefined | Array<string | number>>;
  json?: unknown;
  form?: Record<string, string>;
  /** Raw body with its content type (uploads). */
  raw?: { body: string | Uint8Array; contentType: string };
  /** Bearer token. Other schemes go in `headers`. */
  token?: string | null;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export type HttpResult =
  | { kind: "response"; status: number; body: any; text: string; headers: Headers }
  | { kind: "transport"; error: "timeout" | "network"; detail: string };

export function buildUrl(ctx: ProviderContext, hostKey: string, path: string, query?: HttpRequest["query"]): string {
  const base = ctx.baseUrl(hostKey).replace(/\/+$/, "");
  const u = new URL(path.startsWith("http") ? path : `${base}${path.startsWith("/") ? "" : "/"}${path}`);
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v === null || v === undefined || v === "") continue;
    u.searchParams.set(k, Array.isArray(v) ? v.join(",") : String(v));
  }
  return u.toString();
}

export async function request(ctx: ProviderContext, r: HttpRequest): Promise<HttpResult> {
  const url = buildUrl(ctx, r.hostKey, r.path, r.query);
  const headers: Record<string, string> = { accept: "application/json", ...r.headers };
  if (r.token) headers.authorization = `Bearer ${r.token}`;
  let body: BodyInit | undefined;
  if (r.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(r.json);
  } else if (r.form) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(r.form).toString();
  } else if (r.raw) {
    headers["content-type"] = r.raw.contentType;
    body = r.raw.body as BodyInit;
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new DOMException("timeout", "TimeoutError")), r.timeoutMs ?? 30_000);
  try {
    const res = await ctx.fetch(url, { method: r.method ?? "GET", headers, body, signal: ac.signal, redirect: "follow" });
    const text = await res.text();
    let parsed: any = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    return { kind: "response", status: res.status, body: parsed, text, headers: res.headers };
  } catch (e) {
    const name = (e as Error)?.name;
    return { kind: "transport", error: name === "AbortError" || name === "TimeoutError" ? "timeout" : "network", detail: String((e as Error)?.message ?? e).slice(0, 200) };
  } finally {
    clearTimeout(timer);
  }
}

export type HttpResponse = Extract<HttpResult, { kind: "response" }>;
/** The response when it is a 2xx, otherwise null (not a type guard: a non-2xx is still a response). */
export const okResponse = (r: HttpResult): HttpResponse | null => (r.kind === "response" && r.status >= 200 && r.status < 300 ? r : null);
export const statusOf = (r: HttpResult): number | string => (r.kind === "response" ? r.status : r.error);

/** Remove anything that looks like a credential before a provider message is stored. */
export function redact(s: string): string {
  return s
    .replace(/(bearer|token|key|secret|password|authorization)(["'\s:=]+)[A-Za-z0-9._\-~+/]{8,}=*/gi, "$1$2[redacted]")
    .replace(/\b(ya29\.|EAA|xox[abp]-|sk-|AKIA)[A-Za-z0-9._-]{6,}/g, "[redacted]");
}

/**
 * Seconds until the provider says a retry may succeed. Order: Retry-After (delta seconds or HTTP date), then the
 * common reset headers, which carry either an epoch second or delta seconds depending on the provider.
 */
export function providerResetSeconds(headers: Headers | null, nowMs: number, opts: { resetIsEpoch?: boolean } = {}): number | null {
  if (!headers) return null;
  const ra = headers.get("retry-after");
  if (ra) {
    const n = Number(ra);
    if (Number.isFinite(n)) return Math.max(0, n);
    const d = Date.parse(ra);
    if (Number.isFinite(d)) return Math.max(0, (d - nowMs) / 1000);
  }
  for (const h of ["x-rate-limit-reset", "x-ratelimit-reset", "ratelimit-reset"]) {
    const v = headers.get(h);
    if (!v) continue;
    const n = Number(v);
    if (!Number.isFinite(n)) continue;
    const epoch = opts.resetIsEpoch ?? n > 1_000_000_000;
    return epoch ? Math.max(0, n - nowMs / 1000) : Math.max(0, n);
  }
  return null;
}

export function failureOf(ctx: ProviderContext, r: HttpResult, opts: { resetIsEpoch?: boolean; refine?: (status: number, body: any) => Partial<FailureInfo> | null } = {}): FailureInfo {
  const nowMs = ctx.now().getTime();
  if (r.kind === "transport") return { class: r.error === "timeout" ? "timeout_unknown_outcome" : "transient", message: `${r.error}: ${r.detail}` };
  const excerpt = redact(typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? "")).slice(0, 300);
  const base = classifyHttp(r.status, excerpt, null, nowMs);
  const reset = providerResetSeconds(r.headers, nowMs, opts);
  if (reset !== null && (base.class === "rate_limited" || base.class === "transient")) base.retryAfterSeconds = reset;
  const refined = opts.refine?.(r.status, r.body);
  return refined ? { ...base, ...refined, status: r.status } : base;
}

/**
 * Map the HTTP outcome of a side-effecting call. `onOk` extracts the created object's id and public URL; a 2xx
 * that names no object is treated as unknown (it may or may not have taken effect).
 */
export function executeOutcome(ctx: ProviderContext, r: HttpResult, onOk: (body: any, headers: Headers) => { externalId: string | null; publicUrl?: string | null } | null, opts: Parameters<typeof failureOf>[2] = {}): ExecuteResult {
  if (r.kind === "transport") return { outcome: "unknown", reason: `${r.error} after the request was sent: ${r.detail}` };
  if (r.status >= 200 && r.status < 300) {
    const got = onOk(r.body, r.headers);
    if (!got?.externalId) return { outcome: "unknown", reason: `provider answered ${r.status} without an object id` };
    return { outcome: "submitted", externalId: got.externalId, publicUrl: got.publicUrl ?? null, raw: summarise(r.body) };
  }
  if (r.status >= 500) return { outcome: "unknown", reason: `provider answered ${r.status}; the write may have taken effect` };
  return { outcome: "failed", failure: failureOf(ctx, r, opts) };
}

/** Small, credential-free summary of a provider response for receipts. */
export function summarise(body: unknown): unknown {
  if (body === null || typeof body !== "object") return body;
  const s = JSON.stringify(body);
  return s.length <= 2_000 ? JSON.parse(redact(s)) : { truncated: redact(s.slice(0, 2_000)) };
}

/** A missing credential is its own failure class: the channel degrades with one exception, other work continues. */
export const missingCredential = (accountId: string | null): FailureInfo => ({ class: "missing_credential", message: `no credential for ${accountId ?? "app"}` });

/** SHA-256 hex of a string (content hashes and idempotency keys). */
export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}
