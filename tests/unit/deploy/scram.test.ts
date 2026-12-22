/**
 * The SCRAM-SHA-256 verifier the deploy sets on the app's login role (D-052) admits exactly its password: a full
 * exchange is run with node-postgres's own SCRAM client (pg/lib/crypto/sasl.js) on one side and, on the other, the
 * server's check from RFC 5802 section 3 using only what the verifier stores (StoredKey, ServerKey, salt, iterations).
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { scramVerifier, SCRAM_ITERATIONS } from "../../../src/deploy/scram";

interface Session {
  clientNonce: string;
  response: string;
}
const sasl = createRequire(import.meta.url)("pg/lib/crypto/sasl.js") as {
  startSession(mechanisms: string[]): Session;
  continueSession(session: Session, password: string, serverData: string): Promise<void>;
  finalizeSession(session: Session, serverData: string): void;
};

/** The server side of one exchange, from the stored verifier only. Returns whether the client proved the password. */
async function exchange(verifier: string, password: string): Promise<boolean> {
  const m = /^SCRAM-SHA-256\$(\d+):([^$]+)\$([^:]+):(.+)$/.exec(verifier);
  if (!m) throw new Error("not a SCRAM-SHA-256 verifier");
  const [, iterations, salt, storedKeyB64, serverKeyB64] = m;
  const storedKey = Buffer.from(storedKeyB64!, "base64");
  const serverKey = Buffer.from(serverKeyB64!, "base64");
  const session = sasl.startSession(["SCRAM-SHA-256"]);
  const clientFirstBare = session.response.replace(/^n,,/, "");
  const nonce = session.clientNonce + randomBytes(18).toString("base64");
  const serverFirst = `r=${nonce},s=${salt},i=${iterations}`;
  await sasl.continueSession(session, password, serverFirst);
  const clientFinal = session.response;
  const withoutProof = clientFinal.replace(/,p=[^,]+$/, "");
  const proof = Buffer.from(/,p=([^,]+)$/.exec(clientFinal)![1]!, "base64");
  const authMessage = `${clientFirstBare},${serverFirst},${withoutProof}`;
  const clientSignature = createHmac("sha256", storedKey).update(authMessage).digest();
  const clientKey = Buffer.from(proof.map((b, i) => b ^ clientSignature[i]!));
  if (!createHash("sha256").update(clientKey).digest().equals(storedKey)) return false;
  // The client checks the server too: only the holder of ServerKey can sign the exchange.
  sasl.finalizeSession(session, `v=${createHmac("sha256", serverKey).update(authMessage).digest("base64")}`);
  return true;
}

describe("SCRAM verifier for the app's login role", () => {
  it("is in PostgreSQL's stored form, at the server's iteration count, with a fresh salt each time", () => {
    const pw = randomBytes(32).toString("hex");
    const a = scramVerifier(pw);
    expect(a).toMatch(new RegExp(`^SCRAM-SHA-256\\$${SCRAM_ITERATIONS}:[A-Za-z0-9+/=]{24}\\$[A-Za-z0-9+/=]{44}:[A-Za-z0-9+/=]{44}$`));
    expect(scramVerifier(pw)).not.toBe(a);
    expect(a).not.toContain(pw);
  });

  it("admits its password and only its password in a real SCRAM exchange", async () => {
    const pw = randomBytes(32).toString("hex");
    const v = scramVerifier(pw);
    expect(await exchange(v, pw)).toBe(true);
    expect(await exchange(v, randomBytes(32).toString("hex"))).toBe(false);
  });

  it("refuses a password SASLprep would change", () => {
    expect(() => scramVerifier("pass word")).toThrow(/printable ASCII/);
    expect(() => scramVerifier("pässword")).toThrow(/printable ASCII/);
  });
});
