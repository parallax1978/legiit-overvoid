/**
 * A PostgreSQL SCRAM-SHA-256 password verifier (RFC 5802 and RFC 7677, in the form PostgreSQL stores in pg_authid:
 * `SCRAM-SHA-256$<iterations>:<salt>$<StoredKey>:<ServerKey>`, read 2026-12-22 at
 * https://www.postgresql.org/docs/current/catalog-pg-authid.html). `CREATE ROLE … PASSWORD '<verifier>'` stores it as
 * it is, so the deploy sets a login role's password without the password itself reaching the server (D-052).
 * Passwords here are generated hex, which SASLprep leaves unchanged; anything else is refused.
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";

/** PostgreSQL's default (scram_iterations, read on the production database 2026-12-22: 4096). */
export const SCRAM_ITERATIONS = 4096;

export function scramVerifier(password: string, salt: Buffer = randomBytes(16), iterations = SCRAM_ITERATIONS): string {
  if (!/^[\x21-\x7e]+$/.test(password)) throw new Error("only printable ASCII passwords are supported (SASLprep would change others)");
  const salted = pbkdf2Sync(Buffer.from(password, "utf8"), salt, iterations, 32, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = createHash("sha256").update(clientKey).digest();
  const serverKey = createHmac("sha256", salted).update("Server Key").digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}
