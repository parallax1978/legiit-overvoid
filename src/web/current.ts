/**
 * The signed-in person for the current request (server components, server actions and dashboard routes).
 * OV_AUTH selects the port: "supabase" (the reference) or "local" (test and simulation environments only).
 */
import { cookies } from "next/headers";
import { cache } from "react";
import type { AuthPort, WebSession } from "./session";
import { resolveSession } from "./session";
import { supabaseAuthPort, supabaseServerClient, type CookieJar } from "./auth-supabase";
import { localAuthPort, LOCAL_SESSION_COOKIE } from "./auth-local";
import { runtime } from "../runtime/wiring";
import type { EnvironmentName } from "../core/policy/engine";

export async function cookieJar(): Promise<CookieJar> {
  const jar = await cookies();
  return { getAll: () => jar.getAll().map((c) => ({ name: c.name, value: c.value })), set: (n, v, o) => jar.set(n, v, o) };
}

export async function requestAuthPort(): Promise<AuthPort> {
  if (process.env.OV_AUTH === "local") {
    const jar = await cookies();
    return localAuthPort(process.env.OV_ENV as EnvironmentName, jar.get(LOCAL_SESSION_COOKIE)?.value, process.env.OV_LOCAL_AUTH_SECRET);
  }
  return supabaseAuthPort(supabaseServerClient(await cookieJar()));
}

/** Memoized per request. Null when nobody invited is signed in. */
export const currentSession = cache(async (): Promise<WebSession | null> => {
  const deps = await runtime();
  return resolveSession(deps.db, await (await requestAuthPort()).identity());
});
