import { describe, it, expect } from "vitest";
import { pkceChallenge, pkceVerifier, signState, verifyState, StateRejected } from "../../../src/connections/state";

const SECRET = "s".repeat(32);
const ID = "1b4e28ba-2fa1-41d2-883f-0016d3cca427";
const now = new Date("2027-01-04T12:00:00Z");

describe("OAuth state", () => {
  it("round-trips for the sign-in it was made for", () => {
    const t = signState(SECRET, { id: ID, signIn: "google", expiresAt: new Date(now.getTime() + 600_000) });
    expect(verifyState(SECRET, t, "google", now).id).toBe(ID);
  });
  it("refuses another sign-in, another secret, a changed id or expiry, and junk", () => {
    const t = signState(SECRET, { id: ID, signIn: "google", expiresAt: new Date(now.getTime() + 600_000) });
    expect(() => verifyState(SECRET, t, "x", now)).toThrow(StateRejected);
    expect(() => verifyState("o".repeat(32), t, "google", now)).toThrow(StateRejected);
    const [id, exp, sig] = t.split(".");
    expect(() => verifyState(SECRET, `${id!.replace(/^1/, "2")}.${exp}.${sig}`, "google", now)).toThrow(StateRejected);
    expect(() => verifyState(SECRET, `${id}.${Number(exp) + 1}.${sig}`, "google", now)).toThrow(StateRejected);
    expect(() => verifyState(SECRET, "nonsense", "google", now)).toThrow(StateRejected);
    expect(() => verifyState(SECRET, "", "google", now)).toThrow(StateRejected);
  });
  it("expires", () => {
    const t = signState(SECRET, { id: ID, signIn: "google", expiresAt: new Date(now.getTime() + 1000) });
    expect(() => verifyState(SECRET, t, "google", new Date(now.getTime() + 1000))).toThrow(/expired/);
  });
});

describe("PKCE (RFC 7636)", () => {
  it("matches the S256 example of RFC 7636 Appendix B (https://www.rfc-editor.org/rfc/rfc7636.txt)", () => {
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });
  it("derives a 43-character unreserved verifier per state, only with the server's secret", () => {
    const v = pkceVerifier(SECRET, ID);
    expect(v).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(pkceVerifier(SECRET, ID)).toBe(v);
    expect(pkceVerifier(SECRET, "2b4e28ba-2fa1-41d2-883f-0016d3cca427")).not.toBe(v);
    expect(pkceVerifier("o".repeat(32), ID)).not.toBe(v);
  });
});
