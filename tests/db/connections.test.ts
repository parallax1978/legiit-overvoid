/**
 * Connections and credentials against a real database: vault functions, the sign-in flow with role checks and
 * one-time state, discovery into candidates (never grants), binding, the resolver for every credential key form,
 * refresh (once under concurrency, failure handling), disconnect and the expiry watch. Providers are the
 * deterministic fake in tests/support/fake-oauth.ts; secrets live in the in-memory store except in the vault test.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { harness, type Harness } from "../support/harness";
import { FakeOAuth } from "../support/fake-oauth";
import { coreHandlers } from "../../src/engine/handlers";
import { SCHEDULES } from "../../src/db/bootstrap";
import { resolveSession, AuthRequired, Forbidden, type WebSession } from "../../src/web/session";
import { memorySecretStore, vaultSecretStore } from "../../src/connections/secret-store";
import { oauthClientFromEnv } from "../../src/connections/config";
import { createCredentialResolver, type ConnectionsPorts } from "../../src/connections/resolver";
import { connectionWatchHandler } from "../../src/connections/watch";
import { SIGN_INS, type SignInId } from "../../src/connections/catalog";
import {
  BindRefused, ConnectInputError, StateRejected, bindAsset, bindCandidate, completeConnect, disconnect, listCandidates, listConnections, rediscover, removeAppKey, startConnect, storeApiKey, storeAppKey,
  type ConnectContext,
} from "../../src/connections/service";
import type { JobCtx } from "../../src/engine/runner";

const ENV: Record<string, string> = { OV_PUBLIC_URL: "https://overvoid.example", OV_STATE_SECRET: "state-secret-for-tests-".padEnd(40, "x"), OV_OAUTH_META_CONFIG_ID: "cfg-1" };
for (const id of Object.keys(SIGN_INS)) {
  const k = SIGN_INS[id as SignInId].envKey;
  ENV[`OV_OAUTH_${k}_CLIENT_ID`] = `${id}-id`;
  ENV[`OV_OAUTH_${k}_CLIENT_SECRET`] = `${id}-secret`;
}

interface World {
  h: Harness;
  f: FakeOAuth;
  store: ReturnType<typeof memorySecretStore>;
  x: ConnectContext;
  ports: ConnectionsPorts;
  owner: WebSession;
  operator: WebSession;
  viewer: WebSession;
  logs: Array<{ event: string; detail?: Record<string, unknown> }>;
}

async function world(): Promise<World> {
  const h = await harness({ adapters: [], handlers: coreHandlers, model: null, monitor: false });
  const f = new FakeOAuth();
  const store = memorySecretStore();
  const logs: World["logs"] = [];
  const log = (event: string, detail?: Record<string, unknown>) => void logs.push({ event, detail });
  const x: ConnectContext = { db: h.deps.db, clock: h.clock, store, fetch: f.fetch, env: ENV, envClass: "other", log };
  const ports: ConnectionsPorts = { db: h.deps.db, clock: h.clock, store, fetch: f.fetch, envClass: "other", log, client: (s) => oauthClientFromEnv(ENV, s) };
  const person = async (email: string, role: string, isOwner = false) => {
    const id = (await h.t.su.query(`insert into ov.users (email, display_name, is_owner) values ($1, $1, $2) returning id`, [email, isOwner])).rows[0].id;
    await h.t.su.query(`insert into ov.user_roles (user_id, role) values ($1, $2)`, [id, role]);
    return (await resolveSession(h.deps.db, { authUserId: `auth-${email}`, email, aal: "aal1" }))!;
  };
  return { h, f, store, x, ports, logs, owner: await person("owner@example.test", "owner", true), operator: await person("op@example.test", "operator"), viewer: await person("viewer@example.test", "viewer") };
}

async function connect(w: World, signIn: SignInId, identity = "legiit", products?: string[], who: WebSession = w.operator) {
  const s = await startConnect(w.x, who, { signIn, identity, products });
  const state = new URL(s.url).searchParams.get("state");
  return completeConnect(w.x, who, { signIn, state, code: "code-1" });
}

async function bindAll(w: World, connectionId: string, identity = "legiit"): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const k of await listCandidates(w.x, w.operator, connectionId)) {
    const r = await bindCandidate(w.x, w.operator, { candidateId: k.id, identity });
    out[`${k.provider}:${k.externalId}`] = r.accountId;
  }
  return out;
}

const q = async (w: World, sql: string, params: unknown[] = []) => (await w.h.t.su.query(sql, params)).rows;

function jobCtx(w: World): JobCtx {
  return { deps: w.h.deps, job: { id: "watch", class: "connection_watch" } as any, leaseNo: 1, now: w.h.clock.now(), tx: (role, fn) => w.h.deps.db.tx(role, fn), usage: { events: 0, inputTokens: 0, outputTokens: 0, providerCalls: 0, renderSeconds: 0 } };
}

describe("vault access (migration 0012)", () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
    // A stand-in for Supabase Vault's documented surface: create_secret, update_secret, decrypted_secrets, secrets.
    await w.h.t.su.query(`
      create schema vault;
      revoke all on schema vault from public;
      create table vault.secrets (id uuid primary key default gen_random_uuid(), name text unique, description text, secret text not null);
      create function vault.create_secret(new_secret text, new_name text default null, new_description text default '', new_key_id uuid default null) returns uuid
        language sql as $$ insert into vault.secrets (name, description, secret) values (new_name, new_description, new_secret) returning id $$;
      create function vault.update_secret(secret_id uuid, new_secret text default null, new_name text default null, new_description text default null, new_key_id uuid default null) returns void
        language sql as $$ update vault.secrets set secret = coalesce(new_secret, secret), name = coalesce(new_name, name), description = coalesce(new_description, description) where id = secret_id $$;
      create view vault.decrypted_secrets as select id, name, description, secret as decrypted_secret from vault.secrets;
      insert into vault.secrets (name, secret) values ('overvoid_recovery_token', 'monitor-only');
    `);
  });
  afterAll(async () => w?.h.close());

  it("installs only where the vault exists, and then stores, updates, reads and deletes under ov/ names", async () => {
    expect((await q(w, `select ov.install_vault_access() as ok`))[0].ok).toBe(true);
    const v = vaultSecretStore(w.h.deps.db);
    const ref = "ov/conn/00000000-0000-4000-8000-000000000001/access";
    await v.put(ref, "value-1", "test");
    await v.put(ref, "value-2", "test");
    expect(await v.get(ref)).toBe("value-2");
    expect((await q(w, `select count(*)::int as n from vault.secrets where name = $1`, [ref]))[0].n).toBe(1);
    await v.delete(ref);
    expect(await v.get(ref)).toBeNull();
  });
  it("confines names to ov/ so the monitor's own secret cannot be read or overwritten", async () => {
    await expect(w.h.deps.db.tx("ov_app", (c) => c.query(`select ov.secret_put('overvoid_recovery_token', 'x', '')`))).rejects.toThrow(/outside ov/);
    expect((await w.h.deps.db.tx("ov_app", (c) => c.query(`select ov.secret_get('overvoid_recovery_token') as v`))).rows[0].v).toBeNull();
    expect(await vaultSecretStore(w.h.deps.db).get("overvoid_recovery_token")).toBeNull();
    await expect(vaultSecretStore(w.h.deps.db).put("overvoid_recovery_token", "x")).rejects.toThrow();
  });
  it("reads reach an alert destination's URL only while an active destination names it, and never the monitor's token", async () => {
    await q(w, `insert into vault.secrets (name, secret) values ('owner_alert_url', 'https://hooks.example/owner')`);
    const v = vaultSecretStore(w.h.deps.db);
    expect(await v.get("owner_alert_url")).toBeNull();
    await q(w, `insert into ov.alert_destinations (id, kind, secret_ref) values ('owner', 'webhook', 'owner_alert_url'), ('sneaky', 'webhook', 'overvoid_recovery_token')`);
    expect(await v.get("owner_alert_url")).toBe("https://hooks.example/owner");
    expect((await w.h.deps.db.tx("ov_app", (c) => c.query(`select ov.secret_get('overvoid_recovery_token') as v`))).rows[0].v).toBeNull();
    await q(w, `update ov.alert_destinations set active = false where id = 'owner'`);
    expect(await v.get("owner_alert_url")).toBeNull();
    await expect(w.h.deps.db.tx("ov_app", (c) => c.query(`select ov.secret_put('owner_alert_url', 'x', '')`))).rejects.toThrow(/outside ov/);
    await q(w, `delete from ov.alert_destinations`);
  });
  it("workers read through the function only; the dashboard role can store and delete but never read", async () => {
    await expect(w.h.deps.db.tx("ov_app", (c) => c.query(`select * from vault.decrypted_secrets`))).rejects.toThrow(/permission denied/);
    const ref = "ov/app/00000000-0000-4000-8000-000000000002";
    await w.h.deps.db.tx("ov_web", (c) => vaultSecretStore(w.h.deps.db).within(c).put(ref, "app-key", "test"), { "ov.actor_user_id": w.operator.userId, "ov.actor_via": "dashboard" });
    await expect(w.h.deps.db.tx("ov_web", (c) => c.query(`select ov.secret_get($1)`, [ref]))).rejects.toThrow(/permission denied/);
    expect(await vaultSecretStore(w.h.deps.db).get(ref)).toBe("app-key");
  });
});

describe("sign-in flow, candidates and binding", () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  });
  afterAll(async () => w?.h.close());

  it("only a signed-in operator or the owner can start, for one of the two identities", async () => {
    await expect(startConnect(w.x, null, { signIn: "google", identity: "legiit" })).rejects.toThrow(AuthRequired);
    await expect(startConnect(w.x, w.viewer, { signIn: "google", identity: "legiit" })).rejects.toThrow(Forbidden);
    await expect(startConnect(w.x, w.operator, { signIn: "google", identity: "superstar" })).rejects.toThrow(ConnectInputError);
    await expect(startConnect(w.x, w.operator, { signIn: "google", identity: null })).rejects.toThrow(ConnectInputError);
    await expect(startConnect(w.x, w.operator, { signIn: "reddit", identity: "legiit" })).rejects.toThrow(/no verified sign-in/);
    await expect(startConnect(w.x, w.operator, { signIn: "google", identity: "legiit", products: ["facebook"] })).rejects.toThrow(/does not cover/);
    const s = await startConnect(w.x, w.owner, { signIn: "google", identity: "chris_personal", products: ["youtube"] });
    const u = new URL(s.url);
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("redirect_uri")).toBe("https://overvoid.example/api/connect/google/callback");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    const row = (await q(w, `select * from ov.oauth_states where id = $1`, [s.stateId]))[0];
    expect(row).toMatchObject({ sign_in: "google", identity: "chris_personal", products: ["youtube"], created_by: w.owner.userId, used_at: null });
    expect(new Date(row.expires_at).getTime() - w.h.clock.now().getTime()).toBe(1800 * 1000); // connections.state_ttl_seconds
  });

  it("a state works once, only for the person who started it, before it expires", async () => {
    const s = await startConnect(w.x, w.operator, { signIn: "x", identity: "legiit" });
    const state = new URL(s.url).searchParams.get("state");
    await expect(completeConnect(w.x, w.owner, { signIn: "x", state, code: "c" })).rejects.toThrow(StateRejected);
    await expect(completeConnect(w.x, w.operator, { signIn: "google", state, code: "c" })).rejects.toThrow(StateRejected);
    const r = await completeConnect(w.x, w.operator, { signIn: "x", state, code: "c" });
    expect(r.products).toEqual(["x", "xads"]);
    await expect(completeConnect(w.x, w.operator, { signIn: "x", state, code: "c" })).rejects.toThrow(StateRejected);
    // The PKCE verifier sent at the token endpoint is the one whose S256 the authorize URL carried.
    const { createHash } = await import("node:crypto");
    const verifier = w.f.seen.find((x) => x.url.host === "api.x.com" && x.url.pathname === "/2/oauth2/token")!.form!.get("code_verifier")!;
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(new URL(s.url).searchParams.get("code_challenge"));

    const late = await startConnect(w.x, w.operator, { signIn: "x", identity: "legiit" });
    w.h.clock.advance(1801);
    await expect(completeConnect(w.x, w.operator, { signIn: "x", state: new URL(late.url).searchParams.get("state"), code: "c" })).rejects.toThrow(/expired/);
  });

  it("a provider error or a failed exchange connects nothing, and the state is spent", async () => {
    const s = await startConnect(w.x, w.operator, { signIn: "meta", identity: "legiit" });
    const state = new URL(s.url).searchParams.get("state");
    await expect(completeConnect(w.x, w.operator, { signIn: "meta", state, code: "bad" })).rejects.toThrow(/did not issue a token \(400 graph_100\)/);
    await expect(completeConnect(w.x, w.operator, { signIn: "meta", state, code: "c" })).rejects.toThrow(StateRejected);
    const d = await startConnect(w.x, w.operator, { signIn: "meta", identity: "legiit" });
    await expect(completeConnect(w.x, w.operator, { signIn: "meta", state: new URL(d.url).searchParams.get("state"), code: null, error: "access_denied" })).rejects.toThrow(/access_denied/);
    expect((await q(w, `select count(*)::int as n from ov.connections where provider = 'meta'`))[0].n).toBe(0);
  });

  it("stores tokens only in the secret store and the assets found as candidates; no account, no grant", async () => {
    w.f.grantedScopes["oauth2.googleapis.com"] = Object.values(SIGN_INS.google.products).flat().join(" ");
    const r = await connect(w, "google");
    expect(r.products).toEqual(["youtube", "gsc", "ga4", "googleads", "gmail"]);
    const conn = (await q(w, `select * from ov.connections where id = $1`, [r.connectionId]))[0];
    expect(conn).toMatchObject({ status: "connected", identity: "legiit", auth_kind: "oauth2", secret_ref: `ov/conn/${r.connectionId}/access`, refresh_secret_ref: `ov/conn/${r.connectionId}/refresh`, connected_by: w.operator.userId });
    expect(JSON.stringify(conn)).not.toMatch(/oauth2\.googleapis\.com-(access|refresh)-/);
    expect(w.store.peek(conn.secret_ref)).toMatch(/^oauth2\.googleapis\.com-access-/);
    expect(w.store.peek(conn.refresh_secret_ref)).toMatch(/^oauth2\.googleapis\.com-refresh-/);
    const cands = await listCandidates(w.x, w.viewer, r.connectionId);
    expect(cands.map((k) => `${k.provider}:${k.externalId}`).sort()).toEqual(["ga4:properties/111", "ga4:properties/222", "gmail:outreach@legiit.example", "googleads:1234567890", "gsc:sc-domain:legiit.com", "youtube:UC-legiit"]);
    expect(cands.every((k) => k.identity === "legiit" && k.boundAccountId === null)).toBe(true);
    expect((await q(w, `select count(*)::int as n from ov.accounts`))[0].n).toBe(0);
    expect((await q(w, `select count(*)::int as n from ov.grants`))[0].n).toBe(0);
    const audit = await q(w, `select actor, action, detail from ov.audit_log where action = 'connection.connect' and subject = $1`, [r.connectionId]);
    expect(audit[0]).toMatchObject({ actor: w.operator.userId });
    expect(JSON.stringify(audit)).not.toMatch(/access-|refresh-/);
  });

  it("only products whose scopes were granted are recorded", async () => {
    w.f.grantedScopes["oauth2.googleapis.com"] = "https://www.googleapis.com/auth/webmasters.readonly";
    const r = await connect(w, "google", "chris_personal", undefined, w.owner);
    expect(r.products).toEqual(["gsc"]);
    expect((await listCandidates(w.x, w.operator, r.connectionId)).map((k) => k.provider)).toEqual(["gsc"]);
  });

  it("Superstar SEO is never a candidate, an account or a key", async () => {
    const r = await connect(w, "meta");
    const cands = await listCandidates(w.x, w.operator, r.connectionId);
    expect(cands.map((k) => `${k.provider}:${k.externalId}`).sort()).toEqual(["facebook:page-1", "facebook:page-2", "instagram:17841400000000001", "metaads:act_123"]);
    expect(JSON.stringify(await q(w, `select * from ov.connection_candidates`))).not.toMatch(/superstar/i);
    await expect(storeApiKey(w.x, w.operator, { provider: "bing", identity: "legiit", externalId: "https://superstarseo.com/", secret: "k" })).rejects.toThrow(Forbidden);
    await expect(q(w, `insert into ov.accounts (id, identity, channel, provider, external_id, display_name) values ('fb:ss', 'legiit', 'facebook', 'facebook', 'x1', 'Superstar SEO')`)).rejects.toThrow(/accounts_no_excluded_brand/);
  });

  it("only Chris connects, binds or disconnects his personal accounts", async () => {
    await expect(startConnect(w.x, w.operator, { signIn: "google", identity: "chris_personal" })).rejects.toThrow(Forbidden);
    await expect(storeApiKey(w.x, w.operator, { provider: "bluesky", identity: "chris_personal", externalId: "chris.example.test", secret: "k" })).rejects.toThrow(Forbidden);
    const personal = (await listConnections(w.x, w.viewer)).find((c) => c.identity === "chris_personal")!;
    const cand = (await listCandidates(w.x, w.operator, personal.id))[0]!;
    await expect(bindCandidate(w.x, w.operator, { candidateId: cand.id, identity: "chris_personal" })).rejects.toThrow(Forbidden);
    await expect(disconnect(w.x, w.operator, { connectionId: personal.id })).rejects.toThrow(Forbidden);
    expect((await q(w, `select status from ov.connections where id = $1`, [personal.id]))[0].status).toBe("connected");
    // The database holds the same rule if the application check were bypassed.
    await expect(
      w.h.deps.db.tx("ov_web", (c) => c.query(`update ov.connections set updated_at = updated_at where id = $1`, [personal.id]), { "ov.actor_user_id": w.operator.userId, "ov.actor_via": "dashboard" }),
    ).rejects.toThrow(/only the owner/);
  });

  it("binding is a person's act: one account bound to the connection's identity, no grant", async () => {
    const [conn] = await listConnections(w.x, w.viewer).then((cs) => cs.filter((c) => c.provider === "google" && c.identity === "legiit"));
    const yt = (await listCandidates(w.x, w.operator, conn!.id)).find((k) => k.provider === "youtube")!;
    await expect(bindCandidate(w.x, w.viewer, { candidateId: yt.id, identity: "legiit" })).rejects.toThrow(Forbidden);
    await expect(bindCandidate(w.x, w.owner, { candidateId: yt.id, identity: "chris_personal" })).rejects.toThrow(BindRefused);
    const b = await bindCandidate(w.x, w.operator, { candidateId: yt.id, identity: "legiit" });
    expect(b).toEqual({ accountId: "youtube:UC-legiit", created: true });
    const acct = (await q(w, `select * from ov.accounts where id = $1`, [b.accountId]))[0];
    expect(acct).toMatchObject({ identity: "legiit", channel: "youtube", provider: "youtube", external_id: "UC-legiit", display_name: "Legiit", connection_id: conn!.id });
    expect((await q(w, `select count(*)::int as n from ov.grants`))[0].n).toBe(0);
    expect((await listCandidates(w.x, w.operator, conn!.id)).find((k) => k.id === yt.id)!.boundAccountId).toBe("youtube:UC-legiit");
    // The low-level function refuses a mismatched identity the same way.
    await expect(w.h.deps.db.tx("ov_web", (c) => bindAsset(c, { candidateId: yt.id, identity: "chris_personal", userId: w.operator.userId }), { "ov.actor_user_id": w.operator.userId, "ov.actor_via": "dashboard" })).rejects.toThrow(BindRefused);
  });

  it("a reconnect moves the person's existing bindings onto the new authorization and binds nothing new", async () => {
    w.f.grantedScopes["oauth2.googleapis.com"] = Object.values(SIGN_INS.google.products).flat().join(" ");
    const r = await connect(w, "google");
    expect(r.relinked).toBe(1);
    expect((await q(w, `select connection_id from ov.accounts where id = 'youtube:UC-legiit'`))[0].connection_id).toBe(r.connectionId);
    expect((await q(w, `select count(*)::int as n from ov.accounts`))[0].n).toBe(1);
    const again = await rediscover(w.x, w.operator, r.connectionId);
    expect(again.candidates).toBe(6);
  });

  it("the same Meta person reconnecting updates the same connection", async () => {
    const before = await q(w, `select id from ov.connections where provider = 'meta'`);
    const r = await connect(w, "meta");
    expect(before.map((x) => x.id)).toEqual([r.connectionId]);
  });
});

describe("credential resolver: every key form", () => {
  let w: World;
  let ids: Record<string, string>;
  let resolve: (k: string) => Promise<string | null>;
  beforeAll(async () => {
    w = await world();
    for (const sc of ["oauth2.googleapis.com"]) w.f.grantedScopes[sc] = Object.values(SIGN_INS.google.products).flat().join(" ");
    await storeAppKey(w.x, w.owner, { key: "app:microsoftads", secret: "dev-token" });
    ids = {};
    for (const s of ["google", "meta", "threads", "x", "linkedin", "tiktok", "pinterest", "microsoft"] as SignInId[]) Object.assign(ids, await bindAll(w, (await connect(w, s)).connectionId));
    for (const [provider, externalId, meta] of [["bing", "https://legiit.com/", {}], ["clicky", "101", {}], ["discourse", "overvoid", {}], ["getresponse", "legiit-max", { x_domain: "max.legiit.example" }], ["activecampaign", "legiit-ac", {}], ["bluesky", "legiit.bsky.social", {}], ["blog", "legiit-blog", {}], ["ai_answers", "openai", {}]] as const) {
      const k = await storeApiKey(w.x, w.operator, { provider, identity: "legiit", externalId, secret: `${provider}-secret`, meta });
      ids[`${provider}:${externalId}`] = (await bindCandidate(w.x, w.operator, { candidateId: k.candidateId, identity: "legiit" })).accountId;
    }
    resolve = createCredentialResolver(w.ports);
  });
  afterAll(async () => w?.h.close());

  it("discovery found every product's assets and they were bound", () => {
    expect(Object.keys(ids).sort()).toEqual([
      "activecampaign:legiit-ac", "ai_answers:openai", "bing:https://legiit.com/", "blog:legiit-blog", "bluesky:legiit.bsky.social", "clicky:101", "discourse:overvoid",
      "facebook:page-1", "facebook:page-2", "ga4:properties/111", "ga4:properties/222", "getresponse:legiit-max", "gmail:outreach@legiit.example", "googleads:1234567890", "gsc:sc-domain:legiit.com",
      "instagram:17841400000000001", "linkedin:urn:li:organization:5590506", "linkedinads:507404993", "metaads:act_123", "microsoftads:1000:2000", "microsoftads:1000:2001",
      "pinterest:pin-user-1", "pinterestads:549755885175", "threads:17841400000000001234", "tiktok:tt-open-1", "x:x-user-1", "xads:18ce54d4x5t", "youtube:UC-legiit",
    ]);
  });

  it("OAuth accounts resolve to their connection's access token", async () => {
    const want: Record<string, RegExp> = {
      youtube: /^oauth2\.googleapis\.com-access-/, gsc: /^oauth2\.googleapis\.com-access-/, ga4: /^oauth2\.googleapis\.com-access-/, googleads: /^oauth2\.googleapis\.com-access-/, gmail: /^oauth2\.googleapis\.com-access-/,
      instagram: /^meta-long-/, metaads: /^meta-long-/, threads: /^threads-long-/, x: /^api\.x\.com-access-/, xads: /^api\.x\.com-access-/,
      linkedin: /^www\.linkedin\.com-access-/, linkedinads: /^www\.linkedin\.com-access-/, tiktok: /^open\.tiktokapis\.com-access-/,
      pinterest: /^api\.pinterest\.com-access-/, pinterestads: /^api\.pinterest\.com-access-/, microsoftads: /^login\.microsoftonline\.com-access-/,
    };
    for (const [key, accountId] of Object.entries(ids)) {
      const provider = key.split(":")[0]!;
      if (!want[provider]) continue;
      expect(await resolve(accountId), key).toMatch(want[provider]!);
    }
  });

  it("a Facebook Page resolves to its own Page token, derived once and then read from the store", async () => {
    expect(await resolve(ids["facebook:page-1"]!)).toBe("page-token-1");
    expect(await resolve(ids["facebook:page-2"]!)).toBe("page-token-2"); // found on the second page of /me/accounts
    const reads = w.f.count("GET", "graph.facebook.com/v27.0/me/accounts");
    expect(await resolve(ids["facebook:page-1"]!)).toBe("page-token-1");
    expect(w.f.count("GET", "graph.facebook.com/v27.0/me/accounts")).toBe(reads);
    const cred = (await q(w, `select * from ov.account_credentials where account_id = $1`, [ids["facebook:page-1"]]))[0];
    expect(cred.secret_ref).toMatch(/^ov\/cred\//);
    expect(JSON.stringify(cred)).not.toContain("page-token");
  });

  it("API-key accounts resolve to the pasted key; the GetResponse MAX domain to its non-secret setting", async () => {
    for (const p of ["bing", "clicky", "discourse", "getresponse", "activecampaign", "bluesky", "blog", "ai_answers"]) {
      const id = Object.entries(ids).find(([k]) => k.startsWith(`${p}:`))![1];
      expect(await resolve(id), p).toBe(`${p}-secret`);
    }
    expect(await resolve(`${ids["getresponse:legiit-max"]}:x-domain`)).toBe("max.legiit.example");
    expect(await resolve(`${ids["activecampaign:legiit-ac"]}:x-domain`)).toBeNull();
    expect(await resolve("nobody:x-domain")).toBeNull();
  });

  it("application keys resolve from their own store; app:facebook falls back to the configured Meta app", async () => {
    expect(await resolve("app:microsoftads")).toBe("dev-token");
    expect(await resolve("app:facebook")).toBe("meta-id|meta-secret");
    for (const k of ["app:x", "app:youtube", "app:googleads", "ai:openai", "ai:anthropic", "ai:perplexity"]) expect(await resolve(k), k).toBeNull();
    for (const k of ["app:x", "app:facebook", "app:youtube", "app:googleads", "ai:openai", "ai:anthropic", "ai:perplexity"]) await storeAppKey(w.x, w.owner, { key: k, secret: `${k}-value` });
    for (const k of ["app:x", "app:facebook", "app:youtube", "app:googleads", "ai:openai", "ai:anthropic", "ai:perplexity"]) expect(await resolve(k), k).toBe(`${k}-value`);
    // An application's own key belongs to every account that uses it: the owner's alone.
    for (const who of [w.viewer, w.operator]) await expect(storeAppKey(w.x, who, { key: "app:x", secret: "v" })).rejects.toThrow(Forbidden);
    await expect(removeAppKey(w.x, w.operator, "app:x")).rejects.toThrow(Forbidden);
    await expect(storeAppKey(w.x, w.owner, { key: "app:reddit", secret: "v" })).rejects.toThrow(ConnectInputError);
    expect(await removeAppKey(w.x, w.owner, "app:x")).toEqual({ removed: true });
    expect(await resolve("app:x")).toBeNull();
  });

  it("unverified providers, unbound and unknown keys resolve to nothing", async () => {
    for (const [id, provider, channel] of [["reddit:1", "reddit", "reddit"], ["redditads:1", "redditads", "reddit_ads"], ["tiktokads:1", "tiktokads", "tiktok_ads"], ["x:unbound", "x", "x"]]) {
      await q(w, `insert into ov.accounts (id, identity, channel, provider, external_id, display_name) values ($1, 'legiit', $2, $3, $1, $1)`, [id, channel, provider]);
      expect(await resolve(id!), id).toBeNull();
    }
    for (const k of ["app:reddit", "app:unknown", "unknown-account", ""]) expect(await resolve(k), k).toBeNull();
  });

  it("alert:<destination> resolves to an active destination's URL from the store", async () => {
    const ref = "ov/alert/00000000-0000-4000-8000-0000000000a1";
    await w.ports.store.put(ref, "https://hooks.example/owner");
    await q(w, `insert into ov.alert_destinations (id, kind, secret_ref) values ('owner-alerts', 'webhook', $1)`, [ref]);
    expect(await resolve("alert:owner-alerts")).toBe("https://hooks.example/owner");
    expect(await resolve("alert:nobody")).toBeNull();
    await q(w, `update ov.alert_destinations set active = false where id = 'owner-alerts'`);
    expect(await resolve("alert:owner-alerts")).toBeNull();
  });

  it("an account bound to a connection that no longer covers its product resolves to nothing", async () => {
    const yt = ids["youtube:UC-legiit"]!;
    const conn = (await q(w, `select connection_id from ov.accounts where id = $1`, [yt]))[0].connection_id;
    await q(w, `update ov.connections set products = array_remove(products, 'youtube') where id = $1`, [conn]);
    expect(await resolve(yt)).toBeNull();
    await q(w, `update ov.connections set products = array_append(products, 'youtube') where id = $1`, [conn]);
    expect(await resolve(yt)).not.toBeNull();
  });
});

describe("refresh", () => {
  let w: World;
  let yt: string;
  let tt: string;
  let googleConn: string;
  beforeAll(async () => {
    w = await world();
    const r = await connect(w, "google", "legiit", ["youtube"]);
    googleConn = r.connectionId;
    yt = (await bindAll(w, r.connectionId))["youtube:UC-legiit"]!;
    tt = (await bindAll(w, (await connect(w, "tiktok")).connectionId))["tiktok:tt-open-1"]!;
    await q(w, `insert into ov.capability_status (operation, account_id, status) values ('youtube.videos.insert', $1, 'tested_in_sandbox'), ('youtube.comments.reply', $1, 'blocked')`, [yt]);
  });
  afterAll(async () => w?.h.close());

  const refreshCalls = (host: string, path: string) => w.f.seen.filter((s) => s.url.host === host && s.url.pathname === path && s.form?.get("grant_type") === "refresh_token").length;

  it("a token that would expire within one job lease is renewed before it is handed out", async () => {
    const resolve = createCredentialResolver(w.ports);
    const first = await resolve(yt);
    w.h.clock.advance(3600 - 599); // 599 s left: inside the 600 s lease (2 × the 300 s test host maximum)
    const second = await resolve(yt);
    expect(second).not.toBe(first);
    expect(refreshCalls("oauth2.googleapis.com", "/token")).toBe(1);
    const conn = (await q(w, `select * from ov.connections where id = $1`, [googleConn]))[0];
    expect(new Date(conn.expires_at).getTime()).toBe(w.h.clock.now().getTime() + 3600_000);
    expect(conn.refresh_secret_ref).toBe(`ov/conn/${googleConn}/refresh`); // Google returns no new refresh token: the stored one stays
    expect(w.store.peek(conn.secret_ref)).toBe(second);
  });

  it("concurrent jobs renew once and all get the new token", async () => {
    w.h.clock.advance(3600 - 100);
    let release!: () => void;
    w.f.refreshGate = new Promise((r) => (release = r));
    const before = refreshCalls("oauth2.googleapis.com", "/token");
    const pending = Array.from({ length: 5 }, () => createCredentialResolver(w.ports)(yt));
    await new Promise((r) => setTimeout(r, 100));
    release();
    const tokens = await Promise.all(pending);
    w.f.refreshGate = null;
    expect(new Set(tokens).size).toBe(1);
    expect(tokens[0]).toMatch(/^oauth2\.googleapis\.com-access-/);
    expect(refreshCalls("oauth2.googleapis.com", "/token") - before).toBe(1);
  });

  it("rotated refresh tokens replace the old ones (TikTok)", async () => {
    const resolve = createCredentialResolver(w.ports);
    for (let i = 0; i < 2; i++) {
      w.h.clock.advance(3600);
      expect(await resolve(tt)).toMatch(/^open\.tiktokapis\.com-access-/);
    }
    const conn = (await q(w, `select c.* from ov.connections c join ov.accounts a on a.connection_id = c.id where a.id = $1`, [tt]))[0];
    expect(w.f.validRefresh.has(w.store.peek(conn.refresh_secret_ref)!)).toBe(true);
    expect(conn.status).toBe("connected");
  });

  it("an outage marks the connection error, returns nothing, and the next use renews", async () => {
    w.h.clock.advance(3600);
    w.f.refreshFailure = { status: 503, body: { error: "temporarily_unavailable" } };
    expect(await createCredentialResolver(w.ports)(yt)).toBeNull();
    let conn = (await q(w, `select * from ov.connections where id = $1`, [googleConn]))[0];
    expect(conn).toMatchObject({ status: "error", last_error: "renewal failed (503 temporarily_unavailable)" });
    w.f.refreshFailure = null;
    expect(await createCredentialResolver(w.ports)(yt)).toMatch(/^oauth2\.googleapis\.com-access-/);
    conn = (await q(w, `select * from ov.connections where id = $1`, [googleConn]))[0];
    expect(conn).toMatchObject({ status: "connected", last_error: null });
  });

  it("a refused renewal expires the connection, holds its operations and opens one exception, with no secret in any message", async () => {
    w.h.clock.advance(3600);
    w.f.validRefresh.clear();
    expect(await createCredentialResolver(w.ports)(yt)).toBeNull();
    const conn = (await q(w, `select * from ov.connections where id = $1`, [googleConn]))[0];
    expect(conn).toMatchObject({ status: "expired", last_error: "renewal refused (400 invalid_grant)" });
    const caps = await q(w, `select operation, status, fix from ov.capability_status where account_id = $1 order by operation`, [yt]);
    expect(caps).toMatchObject([{ operation: "youtube.comments.reply", status: "blocked" }, { operation: "youtube.videos.insert", status: "needs_connection" }]);
    expect(caps[1].fix).toMatch(/Reconnect Google for Legiit/);
    const ex = await q(w, `select * from ov.exceptions where kind = 'connection_reconnect' and scope = $1`, [`connection:${googleConn}`]);
    expect(ex).toHaveLength(1);
    expect(ex[0].smallest_fix).toBe("Reconnect Google for Legiit under Accounts.");
    const text = JSON.stringify([conn, caps, ex, w.logs]);
    expect(text).not.toMatch(/oauth2\.googleapis\.com-(access|refresh)-|bad token/);
    // Expired stays expired: no further renewal attempts.
    const calls = refreshCalls("oauth2.googleapis.com", "/token");
    expect(await createCredentialResolver(w.ports)(yt)).toBeNull();
    expect(refreshCalls("oauth2.googleapis.com", "/token")).toBe(calls);
  });

  it("reconnecting moves the account onto the new authorization and closes the exception", async () => {
    const r = await connect(w, "google", "legiit", ["youtube"]);
    expect(r.relinked).toBe(1); // Google names no user without extra scopes, so a reconnect is a new connection
    expect(await createCredentialResolver(w.ports)(yt)).toMatch(/^oauth2\.googleapis\.com-access-/);
    expect((await q(w, `select state from ov.exceptions where scope = $1`, [`connection:${googleConn}`]))[0].state).toBe("resolved");
  });

  it("without a recorded lease no expiring token is handed out (no invented margin)", async () => {
    await q(w, `update ov.operating_choices set superseded_at = now() where key = 'jobs.lease_seconds' and superseded_at is null`);
    try {
      expect(await createCredentialResolver(w.ports)(yt)).toBeNull();
      expect(w.logs.some((l) => l.event === "connections.no_lease_choice")).toBe(true);
    } finally {
      await q(w, `update ov.operating_choices set superseded_at = null where key = 'jobs.lease_seconds' and version = (select max(version) from ov.operating_choices where key = 'jobs.lease_seconds')`);
    }
  });
});

describe("disconnect", () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  });
  afterAll(async () => w?.h.close());

  it("revokes, deletes the secrets and holds the operations of the accounts that used it", async () => {
    const r = await connect(w, "meta");
    const ids = await bindAll(w, r.connectionId);
    const resolve = createCredentialResolver(w.ports);
    expect(await resolve(ids["facebook:page-1"]!)).toBe("page-token-1");
    await q(w, `insert into ov.capability_status (operation, account_id, status) values ('facebook.page.posts.create', $1, 'verified_live'), ('instagram.media.publish', $2, 'tested_in_sandbox'), ('facebook.page.posts.history', $1, 'unsupported')`, [ids["facebook:page-1"], ids["instagram:17841400000000001"]]);
    const refs = (await q(w, `select secret_ref from ov.connections where id = $1 union all select secret_ref from ov.account_credentials where connection_id = $1`, [r.connectionId])).map((x) => x.secret_ref);
    expect(refs.every((ref) => w.store.peek(ref))).toBe(true);
    await expect(disconnect(w.x, w.viewer, { connectionId: r.connectionId })).rejects.toThrow(Forbidden);
    await expect(disconnect(w.x, w.operator, { connectionId: r.connectionId, provider: "google" })).rejects.toThrow(ConnectInputError);
    await expect(disconnect(w.x, w.operator, { connectionId: "not-a-uuid" })).rejects.toThrow(ConnectInputError);
    const d = await disconnect(w.x, w.operator, { connectionId: r.connectionId, provider: "meta" });
    expect(d).toEqual({ accounts: 4, capabilities: 2 });
    expect(refs.every((ref) => w.store.peek(ref) === undefined)).toBe(true);
    const conn = (await q(w, `select * from ov.connections where id = $1`, [r.connectionId]))[0];
    expect(conn).toMatchObject({ status: "revoked", secret_ref: null, refresh_secret_ref: null });
    expect(await q(w, `select operation, status from ov.capability_status order by operation`)).toEqual([
      { operation: "facebook.page.posts.create", status: "needs_connection" }, { operation: "facebook.page.posts.history", status: "unsupported" }, { operation: "instagram.media.publish", status: "needs_connection" },
    ]);
    expect((await q(w, `select count(*)::int as n from ov.account_credentials`))[0].n).toBe(0);
    for (const id of Object.values(ids)) expect(await createCredentialResolver(w.ports)(id)).toBeNull();
    expect((await q(w, `select count(*)::int as n from ov.audit_log where action = 'connection.disconnect'`))[0].n).toBe(1);
    // The capability function never touches a working connection.
    const live = await connect(w, "x");
    await expect(w.h.deps.db.tx("ov_app", (c) => c.query(`select ov.connection_needs_connection($1, 'x')`, [live.connectionId]))).rejects.toThrow(/is connected/);
  });

  it("an API-key connection disconnects the same way, and a stored key can be replaced", async () => {
    const k = await storeApiKey(w.x, w.operator, { provider: "discourse", identity: "legiit", externalId: "overvoid", secret: "old" });
    const a = await bindCandidate(w.x, w.operator, { candidateId: k.candidateId, identity: "legiit" });
    const again = await storeApiKey(w.x, w.operator, { provider: "discourse", identity: "legiit", externalId: "overvoid", secret: "new" });
    expect(again.connectionId).toBe(k.connectionId);
    expect(await createCredentialResolver(w.ports)(a.accountId)).toBe("new");
    await disconnect(w.x, w.owner, { connectionId: k.connectionId });
    expect(await createCredentialResolver(w.ports)(a.accountId)).toBeNull();
    await expect(storeApiKey(w.x, w.operator, { provider: "reddit", identity: "legiit", externalId: "x", secret: "s" })).rejects.toThrow(ConnectInputError);
    await expect(storeApiKey(w.x, w.operator, { provider: "bing", identity: "legiit", externalId: "https://legiit.com/", secret: "  " })).rejects.toThrow(ConnectInputError);
  });
});

describe("expiry watch", () => {
  let w: World;
  const watch = () => connectionWatchHandler(() => w.ports)(jobCtx(w));
  beforeAll(async () => {
    w = await world();
  });
  afterAll(async () => w?.h.close());

  it("is scheduled with a recorded cadence and has a handler", async () => {
    expect(SCHEDULES).toContain("connection_watch");
    expect(coreHandlers.connection_watch).toBeDefined();
    const rows = await q(w, `select key, scope, value, status, basis from ov.operating_choices where key in ('schedule.cadence_seconds', 'connections.expiry_warning_hours', 'connections.state_ttl_seconds') and (scope = 'schedule:connection_watch' or key <> 'schedule.cadence_seconds') order by key`);
    expect(rows.map((r) => [r.key, r.value, r.status])).toEqual([
      ["connections.expiry_warning_hours", 168, "labelled_assumption"], ["connections.state_ttl_seconds", 1800, "labelled_assumption"], ["schedule.cadence_seconds", 86400, "labelled_assumption"],
    ]);
    for (const r of rows) expect(r.basis.providerRequirements.length).toBeGreaterThan(0);
  });

  it("warns once per connection ahead of an end that cannot be renewed, and expires it after", async () => {
    const meta = await connect(w, "meta");
    const ids = await bindAll(w, meta.connectionId);
    await q(w, `insert into ov.capability_status (operation, account_id, status) values ('facebook.page.posts.create', $1, 'tested_in_sandbox')`, [ids["facebook:page-1"]]);
    const unused = await connect(w, "meta", "chris_personal", undefined, w.owner);
    w.h.clock.advance(60 * 86400 - 5 * 86400); // five days before the 60-day end
    const r1 = await watch();
    expect(r1).toMatchObject({ kind: "done", result: { warned: 1, expired: 0 } });
    const r2 = await watch();
    expect(r2).toMatchObject({ kind: "done", result: { warned: 0 } });
    const ex = await q(w, `select * from ov.exceptions where kind = 'connection_reconnect' and state = 'open'`);
    expect(ex.map((e) => e.scope)).toEqual([`connection:${meta.connectionId}`]); // the connection no account uses raises nothing
    expect(ex[0].summary).toMatch(/Meta \(Facebook Login for Business\) authorization for Legiit can be renewed only until \d{4}-\d{2}-\d{2}/);
    expect(ex[0].smallest_fix).toMatch(/Reconnect Meta/);
    w.h.clock.advance(5 * 86400 + 1);
    const r3 = await watch();
    expect(r3).toMatchObject({ result: { expired: 2 } });
    expect((await q(w, `select status from ov.connections where id = $1`, [meta.connectionId]))[0].status).toBe("expired");
    expect((await q(w, `select status from ov.connections where id = $1`, [unused.connectionId]))[0].status).toBe("expired");
    expect((await q(w, `select status from ov.capability_status where account_id = $1`, [ids["facebook:page-1"]]))[0].status).toBe("needs_connection");
    expect(await q(w, `select count(*)::int as n from ov.exceptions where kind = 'connection_reconnect'`)).toEqual([{ n: 1 }]);
  });

  it("renews ahead of the end where renewal moves it (Threads, Pinterest), and warns where it does not (LinkedIn)", async () => {
    const th = await connect(w, "threads");
    await bindAll(w, th.connectionId);
    const pin = await connect(w, "pinterest");
    await bindAll(w, pin.connectionId);
    const li = await connect(w, "linkedin");
    await bindAll(w, li.connectionId);
    const now = w.h.clock.now().getTime();
    const inDays = (d: number) => new Date(now + d * 86400_000);
    await q(w, `update ov.connections set expires_at = $2, token_issued_at = $3 where id = $1`, [th.connectionId, inDays(3), inDays(-57)]);
    await q(w, `update ov.connections set refresh_expires_at = $2 where id = $1`, [pin.connectionId, inDays(2)]);
    await q(w, `update ov.connections set refresh_expires_at = $2 where id = $1`, [li.connectionId, inDays(2)]);
    const r = await watch();
    expect(r).toMatchObject({ result: { renewed: 2, warned: 1 } });
    const rows = Object.fromEntries((await q(w, `select id, expires_at, refresh_expires_at, status from ov.connections where id = any($1)`, [[th.connectionId, pin.connectionId, li.connectionId]])).map((x) => [x.id, x]));
    expect(new Date(rows[th.connectionId].expires_at).getTime()).toBe(now + 60 * 86400_000);
    expect(new Date(rows[pin.connectionId].refresh_expires_at).getTime()).toBe(now + 60 * 86400_000);
    expect(rows[li.connectionId].status).toBe("connected");
    const open = await q(w, `select scope from ov.exceptions where kind = 'connection_reconnect' and state = 'open' and scope = any($1)`, [[th, pin, li].map((x) => `connection:${x.connectionId}`)]);
    expect(open.map((e) => e.scope)).toEqual([`connection:${li.connectionId}`]);
  });

  it("a Threads token too young to renew is not renewed and the warning says why", async () => {
    // The Threads account is already bound to Legiit's connection: a new token issued now, ending in a day.
    const [th] = await q(w, `select id from ov.connections where provider = 'threads'`);
    const now = w.h.clock.now().getTime();
    await q(w, `update ov.connections set token_issued_at = $2, expires_at = $3 where id = $1`, [th.id, new Date(now), new Date(now + 86400_000)]);
    const calls = w.f.count("GET", "graph.threads.com/refresh_access_token");
    await watch();
    expect(w.f.count("GET", "graph.threads.com/refresh_access_token")).toBe(calls);
    const ex = await q(w, `select tried from ov.exceptions where scope = $1`, [`connection:${th.id}`]);
    expect(JSON.stringify(ex[0].tried)).toMatch(/at least 24 hours old/);
  });
});
