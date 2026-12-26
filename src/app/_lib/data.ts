/**
 * What every dashboard screen starts from: the signed-in person, the runtime and one read of the records, all under
 * that person's own database role. Memoized per request, so the frame and the page inside it agree.
 */
import { redirect } from "next/navigation";
import { cookies, headers } from "next/headers";
import { cache } from "react";
import type pg from "pg";
import { currentSession } from "../../web/current";
import { runtime } from "../../runtime/wiring";
import { webTx, type WebSession } from "../../web/session";
import { PATH_HEADER, signInPath } from "../../web/return-path";
import type { Role } from "../../core/types";
import { listCandidates } from "../../connections/service";
import { integrationFacts, integrationViews, type Facts, type IntegrationView } from "../../web/dashboard/integrations";
import { shellState, type ShellState } from "../../web/dashboard/overview";
import { standing, type Standing } from "../../web/dashboard/home";
import { creditRefused } from "../../web/dashboard/work-blockers";
import { validZone } from "./time";

export const context = cache(async () => {
  const s = await currentSession();
  if (!s) redirect(signInPath((await headers()).get(PATH_HEADER)));
  const deps = await runtime();
  const zone = validZone((await cookies()).get("ov_tz")?.value);
  return { s, deps, now: deps.clock.now(), zone, env: (deps.settings ?? process.env) as Record<string, string | undefined> };
});

export async function read<T>(fn: (c: pg.PoolClient, x: { s: WebSession; now: Date }) => Promise<T>): Promise<T> {
  const { s, deps, now } = await context();
  return webTx(deps.db, s, (c) => fn(c, { s, now }));
}

export const integrationsNow = cache(async (): Promise<{ facts: Facts; views: IntegrationView[] }> => {
  const { s, deps, env } = await context();
  const unbound = s.isOwner || s.roles.length > 0 ? (await listCandidates({ db: deps.db }, s)).filter((k) => !k.boundAccountId) : [];
  const facts = await webTx(deps.db, s, (c) => integrationFacts(c, env, unbound));
  return { facts, views: integrationViews(facts) };
});

export const frame = cache(async (): Promise<ShellState> => {
  const { views } = await integrationsNow();
  return read((c, { s, now }) => shellState(c, s, now, views));
});

/**
 * The one state in words and what needs this reader, from the records alone: the top bar, the menu's count and the
 * Needs attention screen read it, so they agree with each other and with the Overview.
 */
export const standingNow = cache(async (): Promise<Standing> => {
  const f = await frame();
  const { views } = await integrationsNow();
  const { s } = await context();
  // The balance is asked for only while a refusal for want of credit is on record: it says whether credit has come back.
  const refused = s.isOwner ? (await read((c) => creditRefused(c))).length > 0 : false;
  const creditMinor = refused ? await creditNow() : null;
  return read((c, { now }) => standing(c, now, { frame: f, views, isOwner: s.isOwner, roles: s.roles, creditMinor }));
});

/**
 * The balance at the model provider in cents, read once for a request. Null when it is not reported in time: no screen
 * waits for it.
 */
export const creditNow = cache(async (): Promise<number | null> => {
  const { deps } = await context();
  const model = deps.model as { credits?: () => Promise<{ amountMinor: number; currency: string } | null> } | null;
  if (!model?.credits) return null;
  try {
    const b = await Promise.race([model.credits(), new Promise<null>((ok) => setTimeout(() => ok(null), 2500))]);
    return b && b.currency === "USD" ? b.amountMinor : null;
  } catch {
    return null;
  }
});

export const can = (s: WebSession, role: Role): boolean => s.isOwner || s.roles.includes(role);
/** Staff with the operator role handle Legiit's accounts; only Chris handles his own. */
export const mayChange = (s: WebSession, identity: string): boolean => can(s, "operator") && (identity !== "chris_personal" || s.isOwner);

/** The address people reach this app at, for the values they copy into a provider's page. */
export async function origin(): Promise<string> {
  if (process.env.OV_PUBLIC_URL) return process.env.OV_PUBLIC_URL.replace(/\/$/, "");
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost";
  return `${h.get("x-forwarded-proto") ?? (host.startsWith("127.") || host.startsWith("localhost") ? "http" : "https")}://${host}`;
}

export type Query = Promise<Record<string, string | string[] | undefined>>;
export const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);
