/**
 * Shared plumbing for the /api/connect/[provider]/… routes: the production context, the same-origin check for form
 * posts, and error responses that carry a status and a plain message, never a value or a provider body.
 */
import { runtime } from "../runtime/wiring";
import { envClass } from "../engine/deps";
import { jsonLog } from "../runtime/production";
import { AuthRequired, Forbidden } from "../web/session";
import { ConnectNotConfigured, publicOrigin } from "./config";
import { vaultSecretStore } from "./secret-store";
import { BindRefused, ConnectInputError, StateRejected, type ConnectContext } from "./service";

export async function connectContext(): Promise<ConnectContext> {
  const deps = await runtime();
  return { db: deps.db, clock: deps.clock, store: vaultSecretStore(deps.db), fetch: deps.providerCtx.fetch, env: process.env, envClass: envClass(deps), log: deps.log };
}

/** Form posts must come from the dashboard's own origin (sign-in cookies alone are not enough). */
export function sameOrigin(req: Request): boolean {
  const want = publicOrigin(process.env);
  const got = req.headers.get("origin");
  return !!want && got === want;
}

export async function formOf(req: Request): Promise<Record<string, string>> {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    return Object.fromEntries(Object.entries(body ?? {}).filter(([, v]) => typeof v === "string")) as Record<string, string>;
  }
  const f = await req.formData();
  const out: Record<string, string> = {};
  for (const [k, v] of f.entries()) if (typeof v === "string") out[k] = v;
  return out;
}

export function errorResponse(e: unknown, route: string): Response {
  if (e instanceof AuthRequired) return Response.json({ ok: false, error: e.message }, { status: 401 });
  if (e instanceof Forbidden) return Response.json({ ok: false, error: e.message }, { status: 403 });
  if (e instanceof ConnectInputError || e instanceof StateRejected) return Response.json({ ok: false, error: e.message }, { status: 400 });
  if (e instanceof BindRefused) return Response.json({ ok: false, error: e.message }, { status: 409 });
  if (e instanceof ConnectNotConfigured) return Response.json({ ok: false, error: e.message }, { status: 503 });
  jsonLog("connect.error", { route, error: (e as Error)?.name ?? "Error" });
  return Response.json({ ok: false, error: "the connection could not be completed" }, { status: 500 });
}

/** Back to the dashboard's Accounts section with a notice or an error, for the browser legs of a sign-in. */
export function toDashboard(req: Request, q: { notice?: string; error?: string }): Response {
  const u = new URL("/", publicOrigin(process.env) ?? req.url);
  for (const [k, v] of Object.entries(q)) if (v) u.searchParams.set(k, v.slice(0, 400));
  u.hash = "connections";
  return new Response(null, { status: 303, headers: { location: u.toString(), "cache-control": "no-store" } });
}

/** The same mapping as errorResponse, as a redirect a person can read on the dashboard. */
export function errorToDashboard(req: Request, e: unknown, route: string): Response {
  if (e instanceof AuthRequired) {
    const u = new URL("/sign-in", publicOrigin(process.env) ?? req.url);
    return new Response(null, { status: 303, headers: { location: u.toString(), "cache-control": "no-store" } });
  }
  if (e instanceof Forbidden || e instanceof ConnectInputError || e instanceof StateRejected || e instanceof BindRefused || e instanceof ConnectNotConfigured) return toDashboard(req, { error: e.message });
  jsonLog("connect.error", { route, error: (e as Error)?.name ?? "Error" });
  return toDashboard(req, { error: "The connection could not be completed. Nothing was connected." });
}

