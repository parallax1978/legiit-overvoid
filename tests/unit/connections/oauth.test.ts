import { describe, it, expect } from "vitest";
import { SIGN_INS, SIGN_IN_IDS, scopesFor, grantedProducts } from "../../../src/connections/catalog";
import { authorizeUrl, exchangeCode, refreshTokens, safeErrorCode } from "../../../src/connections/oauth";
import { FakeOAuth } from "../../support/fake-oauth";

const client = { clientId: "cid", clientSecret: "csecret", configId: "cfg-1" };
const now = new Date("2027-01-04T12:00:00Z");
const redirectUri = "https://overvoid.example/api/connect/x/callback";

describe("authorization URLs", () => {
  it("carry client, redirect, code response, state and the documented extras for every sign-in", () => {
    for (const id of SIGN_IN_IDS) {
      const s = SIGN_INS[id];
      const u = new URL(authorizeUrl(s, client, { redirectUri, state: "st", products: Object.keys(s.products), codeChallenge: s.pkce ? "chal" : null }));
      expect(`${u.origin}${u.pathname}`).toBe(s.authorizeUrl);
      expect(u.searchParams.get(s.clientIdParam)).toBe("cid");
      expect(u.searchParams.get("redirect_uri")).toBe(redirectUri);
      expect(u.searchParams.get("response_type")).toBe("code");
      expect(u.searchParams.get("state")).toBe("st");
      for (const [k, v] of Object.entries(s.authorizeParams)) expect(u.searchParams.get(k)).toBe(v);
      if (s.pkce) {
        expect(u.searchParams.get("code_challenge")).toBe("chal");
        expect(u.searchParams.get("code_challenge_method")).toBe("S256");
      } else expect(u.searchParams.has("code_challenge")).toBe(false);
      if (id === "meta") {
        expect(u.searchParams.get("config_id")).toBe("cfg-1");
        expect(u.searchParams.has("scope")).toBe(false);
      } else expect(u.searchParams.get("scope")!.split(s.scopeSeparator)).toEqual(scopesFor(s, Object.keys(s.products)));
    }
  });
  it("PKCE where the provider documents it (Google, X, Microsoft) and nowhere else", () => {
    expect(SIGN_IN_IDS.filter((id) => SIGN_INS[id].pkce)).toEqual(["google", "x", "microsoft"]);
    expect(() => authorizeUrl(SIGN_INS.x, client, { redirectUri, state: "s", products: ["x"], codeChallenge: null })).toThrow();
  });
  it("asks only for the products requested, plus the sign-in's base scopes", () => {
    const u = new URL(authorizeUrl(SIGN_INS.google, client, { redirectUri, state: "s", products: ["gsc"], codeChallenge: "c" }));
    expect(u.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/webmasters.readonly");
    const x = new URL(authorizeUrl(SIGN_INS.x, client, { redirectUri, state: "s", products: ["xads"], codeChallenge: "c" }));
    expect(x.searchParams.get("scope")!.split(" ").sort()).toEqual(["ads.read", "offline.access", "tweet.read", "users.read"]);
  });
  it("Meta without a Login for Business configuration is refused", () => {
    expect(() => authorizeUrl(SIGN_INS.meta, { clientId: "a", clientSecret: "b" }, { redirectUri, state: "s", products: ["facebook"], codeChallenge: null })).toThrow(/configuration/);
  });
});

describe("token exchange and refresh against the fake endpoints", () => {
  it("X: Basic client authentication, PKCE verifier, no client secret in the body", async () => {
    const f = new FakeOAuth();
    f.grantedScopes["api.x.com"] = "tweet.read tweet.write users.read offline.access";
    const r = await exchangeCode(f.fetch, SIGN_INS.x, client, { code: "c1", redirectUri, codeVerifier: "v".repeat(43), products: ["x"], now });
    expect(r.kind).toBe("ok");
    const s = f.seen[0]!;
    expect(s.headers.get("authorization")).toBe(`Basic ${Buffer.from("cid:csecret").toString("base64")}`);
    expect(s.form!.get("code_verifier")).toBe("v".repeat(43));
    expect(s.form!.has("client_secret")).toBe(false);
    if (r.kind === "ok") {
      expect(r.tokens.expiresAt!.getTime()).toBe(now.getTime() + 3600_000);
      expect(grantedProducts(SIGN_INS.x, ["x", "xads"], r.tokens.scopes)).toEqual(["x"]);
    }
  });
  it("Google, LinkedIn and Microsoft send the client in the body; TikTok as client_key; Pinterest with Basic", async () => {
    const f = new FakeOAuth();
    await exchangeCode(f.fetch, SIGN_INS.google, client, { code: "g", redirectUri, codeVerifier: "v", products: ["youtube"], now });
    await exchangeCode(f.fetch, SIGN_INS.linkedin, client, { code: "l", redirectUri, codeVerifier: null, products: ["linkedin"], now });
    await exchangeCode(f.fetch, SIGN_INS.microsoft, client, { code: "m", redirectUri, codeVerifier: "v", products: ["microsoftads"], now });
    const tt = await exchangeCode(f.fetch, SIGN_INS.tiktok, client, { code: "t", redirectUri, codeVerifier: null, products: ["tiktok"], now });
    await exchangeCode(f.fetch, SIGN_INS.pinterest, client, { code: "p", redirectUri, codeVerifier: null, products: ["pinterest"], now });
    const [g, l, m, t, p] = f.seen;
    expect(g!.form!.get("client_secret")).toBe("csecret");
    expect(g!.form!.get("code_verifier")).toBe("v");
    expect(l!.form!.get("client_id")).toBe("cid");
    expect(l!.form!.has("code_verifier")).toBe(false);
    expect(m!.form!.get("scope")).toBe("offline_access https://ads.microsoft.com/msads.manage");
    expect(t!.form!.get("client_key")).toBe("cid");
    expect(tt.kind === "ok" && tt.tokens.externalUser).toBe("tt-open-1");
    expect(tt.kind === "ok" && tt.tokens.refreshExpiresAt!.getTime()).toBe(now.getTime() + 180 * 86400_000);
    expect(p!.headers.get("authorization")).toMatch(/^Basic /);
    expect(p!.form!.has("client_secret")).toBe(false);
  });
  it("Meta trades a short-lived token for a long-lived one", async () => {
    const f = new FakeOAuth();
    const r = await exchangeCode(f.fetch, SIGN_INS.meta, client, { code: "m", redirectUri, codeVerifier: null, products: ["facebook"], now });
    expect(r.kind === "ok" && r.tokens.accessToken).toMatch(/^meta-long-/);
    expect(r.kind === "ok" && r.tokens.expiresAt!.getTime()).toBe(now.getTime() + 60 * 86400_000);
    expect(f.seen[1]!.url.searchParams.get("grant_type")).toBe("fb_exchange_token");
  });
  it("Threads keeps the exact user_id (larger than a double holds) and the long-lived token", async () => {
    const f = new FakeOAuth();
    const r = await exchangeCode(f.fetch, SIGN_INS.threads, client, { code: "t", redirectUri, codeVerifier: null, products: ["threads"], now });
    expect(r.kind === "ok" && r.tokens.externalUser).toBe("17841400000000001234");
    expect(r.kind === "ok" && r.tokens.accessToken).toMatch(/^threads-long-/);
    const rr = await refreshTokens(f.fetch, SIGN_INS.threads, client, { secret: "threads-long-x", products: ["threads"], now });
    expect(rr.kind).toBe("ok");
    expect(f.seen.at(-1)!.url.searchParams.get("grant_type")).toBe("th_refresh_token");
  });
  it("a refused refresh is distinguished from an outage, and only plain error codes are kept", async () => {
    const f = new FakeOAuth();
    const bad = await refreshTokens(f.fetch, SIGN_INS.google, client, { secret: "never-issued", products: ["youtube"], now });
    expect(bad).toEqual({ kind: "refused", status: 400, code: "invalid_grant" });
    f.refreshFailure = { status: 503, body: { error: "temporarily unavailable: token abc123 leaked here" } };
    const down = await refreshTokens(f.fetch, SIGN_INS.google, client, { secret: "x", products: ["youtube"], now });
    expect(down).toEqual({ kind: "failed", status: 503, code: "unknown" });
    expect(await refreshTokens(f.fetch, SIGN_INS.meta, client, { secret: "x", products: ["facebook"], now })).toMatchObject({ kind: "failed" });
    expect(safeErrorCode({ kind: "response", status: 400, body: { error: { code: 190, message: "secret text" } }, text: "", headers: new Headers() })).toBe("graph_190");
  });
});
