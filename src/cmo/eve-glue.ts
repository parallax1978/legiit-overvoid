/**
 * Glue between eve and the CMO service: the chat channel's route authentication and the per-call person.
 *
 * Route auth reuses the dashboard's sign-in (the same cookie, the same invite-only resolution), so the chat has no
 * separate login, token or user list. The principal carries the person's id and email only; roles are read again on
 * every tool call (src/cmo/service.ts chatSession), so a removed role or a deactivated account takes effect at once.
 */
import type { AuthFn } from "eve/channels/auth";
import { runtime } from "../runtime/wiring";
import { resolveSession, AuthRequired, Forbidden, StepUpRequired, type AuthIdentity, type WebSession } from "../web/session";
import { InvalidInput } from "../web/dashboard/write";
import { localAuthAllowed, readLocalSession, LOCAL_SESSION_COOKIE } from "../web/auth-local";
import { supabaseAuthPort, supabaseServerClient } from "../web/auth-supabase";
import type { EnvironmentName } from "../core/policy/engine";
import type { Db } from "../db/pool";
import { jsonLog, recordCharge } from "../runtime/production";
import { CHAT_AUTHENTICATOR, chatSession, type ChatPrincipal } from "./service";

function parseCookies(header: string | null): Array<{ name: string; value: string }> {
  if (!header) return [];
  const out: Array<{ name: string; value: string }> = [];
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    const name = part.slice(0, i).trim();
    let value = part.slice(i + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      /* keep the raw value */
    }
    out.push({ name, value });
  }
  return out;
}

/** The verified identity behind a chat request, from the dashboard's sign-in cookie. Null when nobody is signed in. */
export async function requestIdentity(req: Request, env: Record<string, string | undefined> = process.env): Promise<AuthIdentity | null> {
  const cookies = parseCookies(req.headers.get("cookie"));
  if (env.OV_AUTH === "local") {
    if (!localAuthAllowed(env.OV_ENV as EnvironmentName)) return null;
    return readLocalSession(cookies.find((c) => c.name === LOCAL_SESSION_COOKIE)?.value, env.OV_LOCAL_AUTH_SECRET ?? "");
  }
  // Token refresh writes are not needed here: the dashboard's proxy refreshes the cookie on page loads.
  const client = supabaseServerClient({ getAll: () => cookies, set: () => undefined }, env);
  return supabaseAuthPort(client).identity();
}

/** eve route auth for the chat channel: admits invited, active people signed in to the dashboard; skips everyone else. */
export function dashboardChatAuth(getDb: () => Promise<Db> = async () => (await runtime()).db): AuthFn<Request> {
  return async (req) => {
    let identity: AuthIdentity | null;
    try {
      identity = await requestIdentity(req);
    } catch {
      return null; // sign-in not configured or unreadable: fall through to the next entry (then 401)
    }
    if (!identity) return null;
    const s = await resolveSession(await getDb(), identity);
    if (!s) return null;
    return { authenticator: CHAT_AUTHENTICATOR, principalId: s.userId, principalType: "user", attributes: { email: s.email, authUserId: identity.authUserId } };
  };
}

/**
 * Record one chat answer's charge (agent/hooks/charges.ts). The reference is eve's key for the event, so a repeated
 * delivery is recorded once. A failure is logged and never disturbs the conversation.
 */
export async function recordChatCharge(
  e: { principal: { authenticator?: string } | null; usage: { inputTokens?: number; outputTokens?: number; costUsd?: number }; reference: string },
  getDb: () => Promise<Db> = async () => (await runtime()).db,
  env?: Record<string, string | undefined>,
): Promise<boolean> {
  if (e.principal?.authenticator !== CHAT_AUTHENTICATOR) return false; // a development or evaluation session
  try {
    await recordCharge(await getDb(), {
      provider: "ai_gateway", kind: "chat", modelId: (env ?? (await runtime()).settings ?? process.env).OV_CMO_MODEL ?? "unnamed", reference: e.reference, costUsd: e.usage.costUsd ?? null, ok: true,
      usage: { inputTokens: e.usage.inputTokens ?? null, outputTokens: e.usage.outputTokens ?? null },
    });
    return true;
  } catch (err) {
    jsonLog("chat_charge_not_recorded", { error: (err as Error).name });
    return false;
  }
}

/** The minimum of eve's tool context this glue reads. */
export interface ToolCtx {
  session: { auth: { current: ChatPrincipal | null } };
}

/**
 * Run a tool as the person who sent the current message. Refusals come back as plain sentences the model can relay;
 * anything else is rethrown (eve reports it to the model as a failed call and never retries it).
 */
export async function asPerson<T>(ctx: ToolCtx, fn: (db: Db, s: WebSession, now: Date) => Promise<T>): Promise<T | { refused: string }> {
  const deps = await runtime();
  try {
    const s = await chatSession(deps.db, ctx.session.auth.current);
    return await fn(deps.db, s, deps.clock.now());
  } catch (e) {
    if (e instanceof AuthRequired) return { refused: "Nobody invited is signed in to this chat. Sign in on the Overvoid dashboard first." };
    if (e instanceof StepUpRequired) return { refused: "That needs the second sign-in step, which only the dashboard offers." };
    if (e instanceof Forbidden) return { refused: `Your role does not allow this (${e.message}).` };
    if (e instanceof InvalidInput) return { refused: e.message };
    if (e instanceof Error && /signed in on the dashboard|role .* required|via/.test(e.message)) return { refused: "The database refused this from the chat: it can only be done on the dashboard." };
    throw e;
  }
}
