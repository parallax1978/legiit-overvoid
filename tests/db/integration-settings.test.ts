/**
 * Marketing integrations managed on the dashboard (D-069), against a real database with a vault: what the owner enters
 * is what the whole application uses, from sign-in to background renewal, without a redeploy; a secret leaves no
 * trace outside the vault; a removed setting never comes back from the host's environment; nobody but the owner can
 * change an application credential, in the code or in the database. Providers are the deterministic fake; nothing
 * leaves the test.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { harness, type Harness } from "../support/harness";
import { FakeOAuth } from "../support/fake-oauth";
import { installVaultDouble } from "../support/commissioning";
import { coreHandlers } from "../../src/engine/handlers";
import { Forbidden, resolveSession, webTx, type WebSession } from "../../src/web/session";
import { vaultSecretStore } from "../../src/connections/secret-store";
import { CredentialRefused, applyAppKey, applySettings, clearSettings, markStep, recheck, signInSettings } from "../../src/connections/manage";
import { SettingRefused, SETTINGS_TTL_MS, forgetIntegrationSettings, integrationEnv, settingStates } from "../../src/connections/settings";
import { ConnectInputError, bindCandidate, completeConnect, disconnect, listCandidates, startConnect, type ConnectContext } from "../../src/connections/service";
import { connectionsCredentialFactory } from "../../src/connections/runtime";
import { connectionWatchHandler } from "../../src/connections/watch";
import { withIntegrationSettings } from "../../src/runtime/production";
import { keepAlertDestination } from "../../src/runtime/alert-destination";
import { openStandby, schedulerAlertUrl, sealStandby } from "../../src/runtime/alert-standby";
import { deriveView, integrationFacts, integrationViews, readiness, type IntegrationView } from "../../src/web/dashboard/integrations";
import { integration } from "../../src/connections/integrations";
import { setModelConfiguration } from "../../src/web/dashboard/write";
import type { Deps } from "../../src/engine/deps";
import type { JobCtx } from "../../src/engine/runner";

const ID = "1234567890-abc.apps.googleusercontent.com";
const SECRET = "GOCSPX-first-secret-value";
const SECOND = "GOCSPX-second-secret-value";
const HOOK = "https://hooks.slack.com/services/T000/B000/abcdefghijkl";

interface World {
  h: Harness;
  f: FakeOAuth;
  /** The host's own environment: the state secret and address only, plus whatever a test puts there. */
  host: Record<string, string>;
  x(): Promise<ConnectContext>;
  /** The dependencies a background job of a running server gets now. */
  worker(): Promise<Deps>;
  owner: WebSession;
  operator: WebSession;
  viewer: WebSession;
  view(id: string): Promise<IntegrationView>;
}

async function world(host: Record<string, string> = {}): Promise<World> {
  const h = await harness({ adapters: [], handlers: coreHandlers, model: null, monitor: false });
  await installVaultDouble(h.t);
  await h.t.su.query("select ov.install_vault_access()");
  const f = new FakeOAuth();
  // Google answers a made-up code as its documentation says: it names the app first, then the code.
  const token = f.routes.get("POST oauth2.googleapis.com/token")!;
  const good = new Set([SECRET, SECOND]);
  f.routes.set("POST oauth2.googleapis.com/token", (s) => {
    if (s.form!.get("client_id") !== ID || !good.has(s.form!.get("client_secret") ?? "")) return { status: 401, body: { error: "invalid_client" } };
    if (s.form!.get("code") === "overvoid-app-check") return { status: 400, body: { error: "invalid_grant" } };
    return token(s);
  });
  f.grantedScopes["oauth2.googleapis.com"] = "https://www.googleapis.com/auth/webmasters.readonly";
  const env: Record<string, string> = { OV_PUBLIC_URL: "https://overvoid.example", OV_STATE_SECRET: "state-secret-for-tests-".padEnd(40, "x"), ...host };
  const db = h.deps.db;
  const person = async (email: string, role: string, isOwner = false) => {
    const id = (await h.t.su.query(`insert into ov.users (email, display_name, is_owner) values ($1, $1, $2) returning id`, [email, isOwner])).rows[0].id;
    await h.t.su.query(`insert into ov.user_roles (user_id, role) values ($1, $2)`, [id, role]);
    return (await resolveSession(db, { authUserId: `auth-${email}`, email, aal: "aal1" }))!;
  };
  const viewer = await person("viewer@example.test", "viewer");
  const x = async (): Promise<ConnectContext> => ({ db, clock: h.clock, store: vaultSecretStore(db), fetch: f.fetch, env: await integrationEnv(db, env, { fresh: true }), envClass: "other", target: "emulator", log: () => undefined });
  return {
    h, f, host: env, x, viewer,
    worker: async () => {
      const base: Deps = { ...h.deps, providerCtx: { ...h.deps.providerCtx, fetch: f.fetch } };
      const deps = withIntegrationSettings(base, await integrationEnv(db, env), env);
      return { ...deps, providerCtx: { ...deps.providerCtx, credential: connectionsCredentialFactory(deps) } };
    },
    owner: await person("owner@example.test", "owner", true),
    operator: await person("op@example.test", "operator"),
    view: async (id) => deriveView(integration(id)!, await webTx(db, viewer, async (c) => integrationFacts(c, await integrationEnv(db, env, { fresh: true }), await listCandidates(await x(), viewer)))),
  };
}

const q = async (w: World, sql: string, params: unknown[] = []) => (await w.h.t.su.query(sql, params)).rows;

/** Everything stored outside the vault, as text: a secret must appear in none of it. */
async function outsideTheVault(w: World): Promise<string> {
  const tables = await q(w, `select tablename from pg_tables where schemaname = 'ov'`);
  const parts: string[] = [];
  for (const { tablename } of tables) parts.push(JSON.stringify((await q(w, `select coalesce(jsonb_agg(to_jsonb(t)), '[]') as j from ov.${tablename} t`))[0].j));
  return parts.join("\n");
}

const app = (secret = SECRET, id = ID) => ({ OV_OAUTH_GOOGLE_CLIENT_ID: id, OV_OAUTH_GOOGLE_CLIENT_SECRET: secret });
const asDashboard = (s: WebSession) => ({ "ov.actor_user_id": s.userId, "ov.actor_via": "dashboard" });

describe("one integration from nothing to working and back, entered on the dashboard only", () => {
  let w: World;
  let connectionId: string;
  let accountId: string;
  beforeAll(async () => {
    w = await world();
  });
  afterAll(async () => w?.h.close());

  it("starts as not connected, and says what is missing", async () => {
    const v = await w.view("gsc");
    expect(v.status).toBe("not_connected");
    expect(v.missing.slice(0, 2)).toEqual(["Client ID", "Client secret"]);
    await expect(startConnect(await w.x(), w.operator, { signIn: "google", identity: "legiit" })).rejects.toThrow(/Google/);
  });

  it("refuses details the provider does not recognise and stores nothing", async () => {
    await expect(applySettings(await w.x(), w.owner, "app_google", app("GOCSPX-not-the-right-one"))).rejects.toThrow(/Google did not recognise these app details.*Nothing was changed/);
    await expect(applySettings(await w.x(), w.owner, "app_google", app("GOCSPX-with a space"))).rejects.toThrow(SettingRefused);
    await expect(applySettings(await w.x(), w.owner, "app_google", { OV_OAUTH_GOOGLE_CLIENT_ID: " " })).rejects.toThrow(ConnectInputError);
    expect(await q(w, `select name from ov.integration_settings`)).toEqual([]);
    expect(await q(w, `select name from vault.secrets where name like 'ov/app/%'`)).toEqual([]);
  });

  it("only the owner can save or remove application credentials, in the code and in the database", async () => {
    for (const s of [w.operator, w.viewer]) {
      await expect(applySettings(await w.x(), s, "app_google", app())).rejects.toThrow(Forbidden);
      await expect(clearSettings(await w.x(), s, "app_google", signInSettings("google"))).rejects.toThrow(Forbidden);
      await expect(applyAppKey(await w.x(), s, "youtube", "app:youtube", "key")).rejects.toThrow(Forbidden);
      await expect(w.h.deps.db.tx("ov_web", (c) => c.query(`insert into ov.integration_settings (name, secret, value) values ('OV_OAUTH_GOOGLE_CLIENT_ID', false, 'x')`), asDashboard(s))).rejects.toThrow();
      await expect(w.h.deps.db.tx("ov_web", (c) => c.query(`insert into ov.app_credentials (key, secret_ref) values ('app:youtube', 'ov/app/x')`), asDashboard(s))).rejects.toThrow();
    }
    await expect(applySettings(await w.x(), null, "app_google", app())).rejects.toThrow();
    // Not from the chat either, whoever is signed in there.
    await expect(w.h.deps.db.tx("ov_web", (c) => c.query(`insert into ov.integration_settings (name, secret, value) values ('OV_CMO_MODEL', false, 'a/b')`), { "ov.actor_user_id": w.owner.userId, "ov.actor_via": "chat" })).rejects.toThrow();
    expect(await q(w, `select name from ov.integration_settings`)).toEqual([]);
  });

  it("stores the details the provider recognises: the secret in the vault, never in a table, a log or the page", async () => {
    expect(await applySettings(await w.x(), w.owner, "app_google", app())).toMatch(/^Saved\. Google recognised the app/);
    const rows = await q(w, `select name, secret, value, secret_ref, updated_by from ov.integration_settings order by name`);
    expect(rows).toEqual([
      { name: "OV_OAUTH_GOOGLE_CLIENT_ID", secret: false, value: ID, secret_ref: null, updated_by: w.owner.userId },
      { name: "OV_OAUTH_GOOGLE_CLIENT_SECRET", secret: true, value: null, secret_ref: expect.stringMatching(/^ov\/app\//), updated_by: w.owner.userId },
    ]);
    expect(await outsideTheVault(w)).not.toContain(SECRET);
    const states = await webTx(w.h.deps.db, w.viewer, (c) => settingStates(c, w.host));
    expect(states.get("OV_OAUTH_GOOGLE_CLIENT_SECRET")).toMatchObject({ source: "dashboard", value: null, updatedBy: "owner@example.test" });
    expect(await q(w, `select actor, action, subject, detail from ov.audit_log where action = 'integration.settings_saved'`)).toEqual([
      { actor: w.owner.userId, action: "integration.settings_saved", subject: "app_google", detail: { settings: signInSettings("google") } },
    ]);
    // The signed-in roles can store and delete a secret, never read one back.
    await expect(w.h.deps.db.tx("ov_web", (c) => c.query(`select * from vault.decrypted_secrets`), asDashboard(w.owner))).rejects.toThrow(/permission denied/);
  });

  it("the sign-in uses them at once: every Google integration waits only for the authorization", async () => {
    expect((await w.view("gsc")).status).toBe("awaiting_authorization");
    expect((await w.view("youtube")).status).toBe("awaiting_authorization");
    const s = await startConnect(await w.x(), w.operator, { signIn: "google", identity: "legiit", products: ["gsc"] });
    expect(new URL(s.url).searchParams.get("client_id")).toBe(ID);
    expect(s.url).not.toContain(SECRET);
    const r = await completeConnect(await w.x(), w.operator, { signIn: "google", state: new URL(s.url).searchParams.get("state"), code: "code-1" });
    connectionId = r.connectionId;
    expect(w.f.seen.at(-2)?.form?.get("client_secret") ?? w.f.seen.find((x) => x.form?.get("code") === "code-1")?.form?.get("client_secret")).toBe(SECRET);
    const v = await w.view("gsc");
    expect(v.status).toBe("connected");
    expect(v.next?.label).toBe("Choose the account");
  });

  it("a connected and chosen account may still do nothing until it is allowed", async () => {
    const [k] = await listCandidates(await w.x(), w.operator, connectionId);
    accountId = (await bindCandidate(await w.x(), w.operator, { candidateId: k!.id, identity: "legiit" })).accountId;
    const v = await w.view("gsc");
    expect(v.status).toBe("connected");
    expect(v.missing).toEqual(["Your permission to act"]);
    expect(v.capabilities.every((c) => c.state === "off" || c.state === "unavailable")).toBe(true);
    expect((await q(w, `select count(*)::int as n from ov.grants`))[0].n).toBe(0);
  });

  it("a background job renews the token with the dashboard's details, with nothing in the host's environment", async () => {
    expect(Object.keys(w.host).some((k) => k.startsWith("OV_OAUTH_"))).toBe(false);
    w.h.clock.advance(2 * 3600);
    const seen = w.f.seen.length;
    const deps = await w.worker();
    expect(await deps.providerCtx.credential(accountId)).toMatch(/^oauth2\.googleapis\.com-access-/);
    const renewal = w.f.seen.slice(seen).find((s) => s.form?.get("grant_type") === "refresh_token")!;
    expect(renewal.form!.get("client_id")).toBe(ID);
    expect(renewal.form!.get("client_secret")).toBe(SECRET);
    // The scheduled watch reads the same settings through its own default ports.
    const ctx = { deps, job: { id: "watch", class: "connection_watch" }, leaseNo: 1, now: w.h.clock.now(), tx: (role: any, fn: any) => deps.db.tx(role, fn), usage: { events: 0, inputTokens: 0, outputTokens: 0 } } as unknown as JobCtx;
    await connectionWatchHandler()(ctx);
    expect((await q(w, `select status from ov.connections where id = $1`, [connectionId]))[0].status).toBe("connected");
  });

  it("a refused replacement leaves the working value; an accepted one is used by the next renewal, without a restart", async () => {
    await expect(applySettings(await w.x(), w.owner, "app_google", { OV_OAUTH_GOOGLE_CLIENT_SECRET: "GOCSPX-wrong-replacement" })).rejects.toThrow(CredentialRefused);
    expect((await integrationEnv(w.h.deps.db, w.host, { fresh: true })).OV_OAUTH_GOOGLE_CLIENT_SECRET).toBe(SECRET);
    const [before] = await q(w, `select secret_ref from ov.integration_settings where secret`);
    await applySettings(await w.x(), w.owner, "app_google", { OV_OAUTH_GOOGLE_CLIENT_SECRET: SECOND });
    // Replaced in place: the old value is gone from the vault, and no second copy is left behind.
    expect((await q(w, `select secret_ref from ov.integration_settings where secret`))[0]).toEqual(before);
    expect((await q(w, `select count(*)::int as n from vault.secrets where secret = $1`, [SECRET]))[0].n).toBe(0);
    w.h.clock.advance(2 * 3600);
    const seen = w.f.seen.length;
    await (await w.worker()).providerCtx.credential(accountId);
    expect(w.f.seen.slice(seen).find((s) => s.form?.get("grant_type") === "refresh_token")!.form!.get("client_secret")).toBe(SECOND);
  });

  it("another server sees a change within seconds; the one that made it, at once", async () => {
    const other = { tx: w.h.deps.db.tx.bind(w.h.deps.db) } as typeof w.h.deps.db;
    expect((await integrationEnv(other, w.host)).OV_CMO_MODEL).toBeUndefined();
    await applySettings(await w.x(), w.owner, "gateway", { OV_CMO_MODEL: "openai/gpt-6.2-sol" });
    expect((await integrationEnv(w.h.deps.db, w.host)).OV_CMO_MODEL).toBe("openai/gpt-6.2-sol");
    expect(SETTINGS_TTL_MS).toBeLessThanOrEqual(10_000);
    forgetIntegrationSettings(other); // stands for the seconds passing
    expect((await integrationEnv(other, w.host)).OV_CMO_MODEL).toBe("openai/gpt-6.2-sol");
  });

  it("keeps what it last read when the database cannot be reached, and never falls back to the host alone", async () => {
    let down = false;
    const db = { tx: ((...a: Parameters<typeof w.h.deps.db.tx>) => (down ? Promise.reject(new Error("the database is down")) : w.h.deps.db.tx(...a))) as typeof w.h.deps.db.tx };
    const host = { ...w.host, OV_OAUTH_GOOGLE_CLIENT_SECRET: "an-old-host-secret" };
    expect((await integrationEnv(db, host)).OV_OAUTH_GOOGLE_CLIENT_SECRET).toBe(SECOND);
    down = true;
    expect((await integrationEnv(db, host, { fresh: true })).OV_OAUTH_GOOGLE_CLIENT_SECRET).toBe(SECOND);
    await expect(integrationEnv({ tx: db.tx }, host)).rejects.toThrow(/database is down/);
  });

  it("disconnecting stops the account; connecting again brings the same account back", async () => {
    await disconnect(await w.x(), w.operator, { connectionId });
    expect(await (await w.worker()).providerCtx.credential(accountId)).toBeNull();
    expect((await q(w, `select count(*)::int as n from vault.secrets where name like $1`, [`ov/conn/${connectionId}/%`]))[0].n).toBe(0);
    expect((await w.view("gsc")).status).toBe("awaiting_authorization");
    const s = await startConnect(await w.x(), w.operator, { signIn: "google", identity: "legiit", products: ["gsc"] });
    const r = await completeConnect(await w.x(), w.operator, { signIn: "google", state: new URL(s.url).searchParams.get("state"), code: "code-2" });
    expect(r.inUse).toBe(1);
    expect(await (await w.worker()).providerCtx.credential(accountId)).toMatch(/^oauth2\.googleapis\.com-access-/);
  });

  it("asking for one more product keeps the ones already allowed", async () => {
    const s = await startConnect(await w.x(), w.operator, { signIn: "google", identity: "legiit", products: ["ga4"] });
    expect(s.products.sort()).toEqual(["ga4", "gsc"]);
  });

  it("removal deletes the secret and stays removed, whatever the host's environment holds", async () => {
    w.host.OV_OAUTH_GOOGLE_CLIENT_ID = ID;
    w.host.OV_OAUTH_GOOGLE_CLIENT_SECRET = "an-old-host-secret";
    await clearSettings(await w.x(), w.owner, "app_google", signInSettings("google"));
    expect((await q(w, `select count(*)::int as n from vault.secrets where secret = $1`, [SECOND]))[0].n).toBe(0);
    const env = await integrationEnv(w.h.deps.db, w.host, { fresh: true });
    expect(env.OV_OAUTH_GOOGLE_CLIENT_ID).toBeUndefined();
    expect(env.OV_OAUTH_GOOGLE_CLIENT_SECRET).toBeUndefined();
    w.h.clock.advance(2 * 3600);
    const seen = w.f.seen.length;
    await (await w.worker()).providerCtx.credential(accountId).catch(() => null);
    expect(w.f.seen.slice(seen).filter((s) => s.form?.get("client_secret") === "an-old-host-secret")).toEqual([]);
    expect((await q(w, `select last_error from ov.connections where status = 'error'`))[0].last_error).toMatch(/Google app details, which are not saved/);
    expect(await q(w, `select detail from ov.audit_log where action = 'integration.settings_removed'`)).toEqual([{ detail: { settings: signInSettings("google") } }]);
    expect((await w.view("gsc")).status).toBe("reconnect");
  });

  it("no secret ever entered is left in any table", async () => {
    const all = await outsideTheVault(w);
    for (const s of [SECRET, SECOND, "GOCSPX-not-the-right-one", "GOCSPX-wrong-replacement"]) expect(all).not.toContain(s);
  });
});

describe("existing settings, alerts, keys and models", () => {
  let w: World;
  beforeAll(async () => {
    w = await world({ OV_ALERT_URL: "https://hooks.slack.com/services/HOST/HOST/hosthosthost", OV_OAUTH_GOOGLE_CLIENT_ID: ID, OV_OAUTH_GOOGLE_CLIENT_SECRET: SECRET });
    w.f.routes.set("POST hooks.slack.com/services/T000/B000/abcdefghijkl", () => ({ status: 200, raw: "ok" }));
    w.f.routes.set("GET www.googleapis.com/webmasters/v3/sites", () => ({ status: 200, body: { siteEntry: [] } }));
  });
  afterAll(async () => w?.h.close());

  it("a working configuration on the host keeps working until the owner changes it", async () => {
    expect((await w.view("gsc")).status).toBe("awaiting_authorization");
    const states = await webTx(w.h.deps.db, w.viewer, (c) => settingStates(c, w.host));
    expect(states.get("OV_OAUTH_GOOGLE_CLIENT_ID")).toMatchObject({ source: "host" });
    expect((await integrationEnv(w.h.deps.db, w.host, { fresh: true })).OV_ALERT_URL).toMatch(/hosthosthost$/);
  });

  it("the alert destination is tested when saved and reaches the independent monitor's own copy", async () => {
    await expect(applySettings(await w.x(), w.owner, "alerts", { OV_ALERT_URL: "https://hooks.slack.com/services/T000/B000/deleted0000" })).rejects.toThrow(/does not exist or was switched off.*Nothing was changed/);
    expect(await applySettings(await w.x(), w.owner, "alerts", { OV_ALERT_URL: HOOK })).toMatch(/^Saved\. Slack accepted a test message/);
    const deps = await w.worker();
    await keepAlertDestination(deps.db, deps.settings!.OV_ALERT_URL, {});
    const [row] = await q(w, `select d.active, s.secret from ov.alert_destinations d join vault.secrets s on s.name = d.secret_ref where d.id = 'owner'`);
    expect(row).toEqual({ active: true, secret: HOOK });
    expect((await w.view("alerts")).status).toBe("active");
    await expect(recheck(await w.x(), w.operator, "alerts", { settings: ["OV_ALERT_URL"] })).rejects.toThrow(Forbidden);
  });

  it("a removed alert destination is silent everywhere, even with an old one on the host", async () => {
    await clearSettings(await w.x(), w.owner, "alerts", ["OV_ALERT_URL"]);
    const deps = await w.worker();
    expect(deps.settings!.OV_ALERT_URL).toBeUndefined();
    await keepAlertDestination(deps.db, deps.settings!.OV_ALERT_URL, {});
    expect(await q(w, `select active from ov.alert_destinations where id = 'owner'`)).toEqual([{ active: false }]);
    expect(await schedulerAlertUrl(async () => deps.settings!, w.host)).toBeNull();
    expect((await w.view("alerts")).status).not.toBe("active");
  });

  it("the standby copy opens only with the app's own secret and remembers a removal", () => {
    const secret = w.host.OV_STATE_SECRET!;
    const sealed = sealStandby({ url: HOOK }, secret);
    expect(sealed).not.toContain("hooks.slack");
    expect(openStandby(sealed, secret)).toEqual({ url: HOOK });
    expect(openStandby(sealed, "another-secret-another-secret-aaaaaaa")).toBeNull();
    expect(openStandby(sealStandby({ removed: true }, secret), secret)).toEqual({ removed: true });
  });

  it("a setup step stays ticked, so setup can be left and resumed; a viewer cannot tick one", async () => {
    await markStep(await w.x(), w.operator, "x", "x_app", true);
    await markStep(await w.x(), w.operator, "x", "x_app", true);
    expect((await w.view("x")).status).toBe("setup_required");
    await expect(markStep(await w.x(), w.viewer, "x", "x_app", false)).rejects.toThrow(Forbidden);
    await markStep(await w.x(), w.operator, "x", "x_app", false);
    expect((await w.view("x")).status).toBe("not_connected");
  });

  it("nothing unused is an error, and readiness names what to do next", async () => {
    const views = await webTx(w.h.deps.db, w.viewer, async (c) => integrationViews(await integrationFacts(c, await integrationEnv(w.h.deps.db, w.host, { fresh: true }), [])));
    expect(views.filter((v) => v.error)).toEqual([]);
    const ready = readiness(views);
    const social = ready.find((r) => r.id === "social")!;
    expect(social.state).not.toBe("working");
    expect(social.actions.length).toBeGreaterThan(0);
    expect(social.actions.every((a) => a.href.startsWith("/accounts/"))).toBe(true);
    expect(JSON.stringify(ready)).not.toMatch(/bluesky"?\)?[^,]*href|\/accounts\/bluesky/);
    expect(ready.find((r) => r.id === "discovery")!.state).toBe("working");
    expect(ready.find((r) => r.id === "tracking")!.actions.map((a) => a.href)).toContain("/accounts/clicky");
  });

  it("only the owner changes the models on the dashboard, a bad list changes nothing, and no certificate moves", async () => {
    const certs = await q(w, `select * from ov.model_certificates order by 1`);
    await expect(setModelConfiguration(w.h.deps.db, w.operator, { candidates: "a/b", aliases: "" })).rejects.toThrow(Forbidden);
    await expect(setModelConfiguration(w.h.deps.db, w.owner, { candidates: "not a model", aliases: "" })).rejects.toThrow(/not a model id.*Nothing was changed/);
    await expect(w.h.deps.db.tx("ov_web", (c) => c.query(`select ov.set_model_configuration('model.candidates', '[]')`), asDashboard(w.operator))).rejects.toThrow(/only the owner/);
    await expect(w.h.deps.db.tx("ov_web", (c) => c.query(`select ov.set_model_configuration('model.certificates', '[]')`), asDashboard(w.owner))).rejects.toThrow(/not a model setting/);
    expect(await setModelConfiguration(w.h.deps.db, w.owner, { candidates: "anthropic/claude-haiku-5.5\nreview = openai/gpt-6.2-sol", aliases: "" })).toEqual({ changed: true });
    expect((await q(w, `select value from ov.settings where key = 'model.candidates'`))[0].value).toEqual({ default: ["anthropic/claude-haiku-5.5"], review: ["openai/gpt-6.2-sol"] });
    expect((await q(w, `select value from ov.settings where key = 'model.candidates.managed_on'`))[0].value).toBe("dashboard");
    expect(await setModelConfiguration(w.h.deps.db, w.owner, { candidates: "anthropic/claude-haiku-5.5\nreview = openai/gpt-6.2-sol", aliases: "" })).toEqual({ changed: false });
    expect(await q(w, `select * from ov.model_certificates order by 1`)).toEqual(certs);
  });
});

describe("the gateway key and provider addresses", () => {
  it("the app's own sign-in to AI Gateway stays in use unless the owner enters a key", async () => {
    const w = await world();
    try {
      const base = { ...w.h.deps };
      expect(withIntegrationSettings(base, { ...w.host }, w.host).model).toBe(base.model);
      expect(withIntegrationSettings(base, { ...w.host, AI_GATEWAY_API_KEY: "owner-entered-key-1234567890" }, { ...w.host, OV_MODEL_PROVIDER: "gateway" }).model).not.toBe(base.model);
      // An address entered on the dashboard is the one the adapters call; the database and the rest stay as assembled.
      const deps = withIntegrationSettings(base, { ...w.host, OV_HOST_DISCOURSE: "https://forum.example.test" }, w.host);
      expect(deps.providerCtx.baseUrl("discourse")).toBe("https://forum.example.test");
      expect(deps.db).toBe(base.db);
    } finally {
      await w.h.close();
    }
  });
});
