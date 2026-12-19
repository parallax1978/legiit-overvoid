/** Constant-time bearer token check for machine-to-machine routes (pulse, recovery). */
import { timingSafeEqual, createHash } from "node:crypto";

export function bearerMatches(req: Request, secret: string | undefined): boolean {
  if (!secret || secret.length < 16) return false;
  const h = req.headers.get("authorization") ?? "";
  const m = /^Bearer (.+)$/.exec(h);
  if (!m) return false;
  // Compare digests so the comparison takes the same time whatever the lengths.
  const a = createHash("sha256").update(m[1]!).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b);
}
