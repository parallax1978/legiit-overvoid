/**
 * Local sign-in for browser tests and local development against emulators. It is refused unless the environment
 * identity is "test" or "simulation", so a production or staging deployment can never accept it. The cookie is an
 * HMAC-signed statement of an email and assurance level, keyed by OV_LOCAL_AUTH_SECRET.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { EnvironmentName } from "../core/policy/engine";
import type { AuthIdentity, AuthPort } from "./session";

export const LOCAL_SESSION_COOKIE = "ov_local_session";

export function localAuthAllowed(env: EnvironmentName): boolean {
  return env === "test" || env === "simulation";
}

function mac(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function signLocalSession(id: { email: string; aal: "aal1" | "aal2" }, secret: string): string {
  if (secret.length < 32) throw new Error("OV_LOCAL_AUTH_SECRET must be at least 32 characters");
  const payload = Buffer.from(JSON.stringify({ email: id.email, aal: id.aal })).toString("base64url");
  return `${payload}.${mac(payload, secret)}`;
}

export function readLocalSession(value: string | undefined, secret: string): AuthIdentity | null {
  if (!value || secret.length < 32) return null;
  const [payload, sig] = value.split(".");
  if (!payload || !sig) return null;
  const want = Buffer.from(mac(payload, secret));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const p = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { email?: unknown; aal?: unknown };
    if (typeof p.email !== "string") return null;
    return { authUserId: `local:${p.email}`, email: p.email, aal: p.aal === "aal2" ? "aal2" : "aal1" };
  } catch {
    return null;
  }
}

export function localAuthPort(env: EnvironmentName, cookieValue: string | undefined, secret: string | undefined): AuthPort {
  if (!localAuthAllowed(env)) throw new Error(`local sign-in is refused in the ${env} environment`);
  return { kind: "local", identity: async () => readLocalSession(cookieValue, secret ?? "") };
}
