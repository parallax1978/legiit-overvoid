/**
 * OAuth `state` and PKCE.
 *
 * The state the browser carries is `<row id>.<expiry seconds>.<signature>`: an HMAC-SHA256 (key OV_STATE_SECRET)
 * over the row id, expiry and sign-in. The row in ov.oauth_states is the server-side half: it names the person who
 * started, the identity and products, and is marked used by the first callback that presents it, so a state works
 * once, for the person who started it, before its expiry.
 *
 * The PKCE code_verifier (RFC 7636, S256) is derived from the same secret and the row id, so no verifier is stored
 * anywhere and the callback can rebuild it only with the server's secret.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const b64url = (b: Buffer) => b.toString("base64url");

export class StateRejected extends Error {}

/** A secret shorter than this many bytes of key material is refused (HMAC-SHA256's own output size, RFC 2104 §3). */
export const MIN_STATE_SECRET_LENGTH = 32;

function mac(secret: string, ...parts: string[]): Buffer {
  return createHmac("sha256", secret).update(parts.join("|")).digest();
}

export function signState(secret: string, input: { id: string; signIn: string; expiresAt: Date }): string {
  const exp = String(Math.floor(input.expiresAt.getTime() / 1000));
  return `${input.id}.${exp}.${b64url(mac(secret, "state.v1", input.id, exp, input.signIn))}`;
}

/** Checks the signature and expiry; the caller then consumes the row once. */
export function verifyState(secret: string, token: string, signIn: string, now: Date): { id: string; expiresAt: Date } {
  const m = /^([0-9a-f-]{36})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token ?? "");
  if (!m) throw new StateRejected("malformed state");
  const [, id, exp, sig] = m as unknown as [string, string, string, string];
  const want = mac(secret, "state.v1", id, exp, signIn);
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw new StateRejected("state signature does not match");
  const expiresAt = new Date(Number(exp) * 1000);
  if (expiresAt.getTime() <= now.getTime()) throw new StateRejected("state expired");
  return { id, expiresAt };
}

/** 43 characters of base64url (32 bytes), inside RFC 7636's 43–128 unreserved characters. */
export function pkceVerifier(secret: string, stateId: string): string {
  return b64url(mac(secret, "pkce.v1", stateId));
}

/** S256: BASE64URL(SHA256(ASCII(code_verifier))) (RFC 7636 §4.2). */
export function pkceChallenge(verifier: string): string {
  return b64url(createHash("sha256").update(verifier, "ascii").digest());
}
