/**
 * Supabase Auth reference adapter (owner decision 25: a reference where compatible; another provider is another
 * AuthPort). Every call runs on the server: the browser never holds a key or talks to the auth service directly.
 *
 * - Invite-only: a sign-in link is sent only to an address invited in Overvoid (an active ov.users row: the owner the
 *   deploy provisions, or staff the owner invites on the dashboard). Its Supabase account is created on that first
 *   link, so no one is ever invited twice, and no account is ever created for any other address. resolveSession
 *   still refuses anyone without an active ov.users row, so a Supabase account alone opens nothing.
 * - Identity comes from getClaims(), which verifies the access token rather than trusting the cookie.
 * - The second sign-in step is Supabase MFA (TOTP); an "aal2" session satisfies purchase approvals' step-up.
 *
 * Settings (names only; values live in the host's secret store): SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY.
 */
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AuthIdentity, AuthPort } from "./session";

export interface CookieJar {
  getAll(): Array<{ name: string; value: string }>;
  set(name: string, value: string, options: CookieOptions): void;
}

export class AuthNotConfigured extends Error {}

export function supabaseSettings(env: Record<string, string | undefined> = process.env): { url: string; key: string } {
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new AuthNotConfigured("SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are not set");
  return { url, key };
}

export function supabaseServerClient(jar: CookieJar, env?: Record<string, string | undefined>): SupabaseClient {
  const { url, key } = supabaseSettings(env);
  return createServerClient(url, key, {
    cookies: {
      getAll: () => jar.getAll(),
      setAll(list) {
        // Server components cannot set cookies; the proxy refreshes them on the next request instead.
        try {
          for (const c of list) jar.set(c.name, c.value, c.options);
        } catch {
          /* read-only cookie store */
        }
      },
    },
  });
}

export function supabaseAuthPort(client: SupabaseClient): AuthPort {
  return {
    kind: "supabase",
    async identity(): Promise<AuthIdentity | null> {
      const { data, error } = await client.auth.getClaims();
      if (error || !data?.claims) return null;
      const c = data.claims;
      if (!c.email || !c.sub) return null;
      return { authUserId: c.sub, email: c.email, aal: c.aal === "aal2" ? "aal2" : "aal1" };
    },
  };
}

/**
 * Email a one-time sign-in link to a person invited in Overvoid; the caller has checked the invitation. The person's
 * Supabase account is created with the first link. An address that is not invited gets nothing, and the caller
 * answers the same either way.
 */
export async function sendSignInLink(client: SupabaseClient, email: string, redirectTo: string): Promise<{ ok: boolean; error?: string }> {
  const { error } = await client.auth.signInWithOtp({ email, options: { shouldCreateUser: true, emailRedirectTo: redirectTo } });
  if (!error) return { ok: true };
  // The page answers the same whether or not the address is invited, so it reveals nothing about who has access. The
  // reason goes to the host's log, without the address, so a mail that never came can be explained.
  console.error(`sign-in link not sent: ${error.status ?? "no status"} ${error.code ?? error.name}`);
  return { ok: false, error: error.code ?? "unavailable" };
}

export async function exchangeCode(client: SupabaseClient, code: string): Promise<boolean> {
  const { error } = await client.auth.exchangeCodeForSession(code);
  if (error) console.error(`sign-in link refused: ${error.status ?? "no status"} ${error.code ?? error.name}`);
  return !error;
}

/** Start TOTP enrolment: returns the factor id and the QR code (SVG) for an authenticator app. */
export async function enrolTotp(client: SupabaseClient): Promise<{ factorId: string; qrSvg: string; secret: string } | null> {
  const { data, error } = await client.auth.mfa.enroll({ factorType: "totp" });
  if (error || !data) return null;
  return { factorId: data.id, qrSvg: data.totp.qr_code, secret: data.totp.secret };
}

export async function listTotpFactors(client: SupabaseClient): Promise<Array<{ id: string; status: string }>> {
  const { data } = await client.auth.mfa.listFactors();
  return (data?.totp ?? []).map((f) => ({ id: f.id, status: f.status }));
}

/** Complete the second sign-in step; the refreshed session carries aal2. */
export async function verifyTotp(client: SupabaseClient, factorId: string, code: string): Promise<boolean> {
  const { error } = await client.auth.mfa.challengeAndVerify({ factorId, code });
  return !error;
}

export async function signOut(client: SupabaseClient): Promise<void> {
  await client.auth.signOut();
}

/** Remove enrolments that were started but never verified, so a fresh one can be shown. */
export async function clearUnverifiedFactors(client: SupabaseClient): Promise<void> {
  for (const f of await listTotpFactors(client)) if (f.status !== "verified") await client.auth.mfa.unenroll({ factorId: f.id });
}

/** The base URL sign-in links return to: the configured public URL of this deployment. */
export function publicBaseUrl(env: Record<string, string | undefined> = process.env): string | null {
  const u = env.OV_PUBLIC_URL;
  if (!u) return null;
  try {
    const x = new URL(u);
    return x.protocol === "https:" || x.hostname === "localhost" || x.hostname === "127.0.0.1" ? x.origin : null;
  } catch {
    return null;
  }
}
