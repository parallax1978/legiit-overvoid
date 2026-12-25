/**
 * The Integrations Center covers everything the app can connect (D-069): every sign-in, key, application key, managed
 * setting and provider adapter has a card, and every value a card needs can be entered on that card. Values are
 * checked before they are stored, and a key can never be pointed at a server that is not the provider's or Legiit's.
 */
import { describe, expect, it } from "vitest";
import { API_KEY_PROVIDERS, APP_KEYS, SIGN_INS, SIGN_IN_IDS } from "../../../src/connections/catalog";
import { GROUPS, INTEGRATIONS, integrationFor } from "../../../src/connections/integrations";
import { signInSettings } from "../../../src/connections/manage";
import { MANAGED_SETTINGS, SettingRefused, alertKind, normalizeSettings, overlay } from "../../../src/connections/settings";
import { ADAPTERS } from "../../../src/providers/registry";
import { namedOperations, operationName } from "../../../src/web/dashboard/operations";

const forms = (i: (typeof INTEGRATIONS)[number]) => new Set(i.steps.map((s) => s.form).filter(Boolean));

describe("every supported integration has a card that can set it up", () => {
  it("covers every sign-in, account key, application key, managed setting and adapter", () => {
    for (const id of SIGN_IN_IDS) expect(integrationFor({ signIn: id }), id).toBeTruthy();
    for (const id of Object.keys(API_KEY_PROVIDERS)) expect(integrationFor({ provider: id }), id).toBeTruthy();
    // A key worked out from an app's own details (Meta's app token) has nothing to enter; that app's card covers it.
    for (const [id, k] of Object.entries(APP_KEYS)) expect(integrationFor(k.derivedFrom ? { signIn: k.derivedFrom } : { appKey: id }), id).toBeTruthy();
    const appSettings = new Set(SIGN_IN_IDS.flatMap(signInSettings));
    for (const name of MANAGED_SETTINGS.keys()) if (!appSettings.has(name)) expect(integrationFor({ setting: name }), name).toBeTruthy();
    const carried = new Set(INTEGRATIONS.flatMap((i) => i.adapters));
    for (const a of ADAPTERS) expect(carried.has(a.id), a.id).toBe(true);
    // Every product a sign-in can ask for belongs to a card, so none can be reached only by hand.
    for (const id of SIGN_IN_IDS) for (const p of Object.keys(SIGN_INS[id].products)) expect(INTEGRATIONS.some((i) => i.signIn === id && i.products?.includes(p)), `${id}:${p}`).toBe(true);
  });

  it("gives each value a card needs a form on that card", () => {
    for (const i of INTEGRATIONS) {
      const f = forms(i);
      if (i.signIn) expect(f.has("app"), `${i.id} app details`).toBe(true);
      if (i.keyProvider) expect(f.has("key") && !!i.keyLabels, `${i.id} key`).toBe(true);
      // A key no step asks for any more is folded under the app details, so it must not be a required one.
      if (i.appKeys?.length) expect(f.has("app_key") || (f.has("app") && i.appKeys.every((k) => !k.required)), `${i.id} application key`).toBe(true);
      // A setting is entered in its own step, or folded inside the key step; the AI screen has its own form.
      if (i.settings?.length) expect(f.has("settings") || f.has("key") || i.id === "gateway", `${i.id} settings`).toBe(true);
      for (const s of i.settings ?? []) expect(MANAGED_SETTINGS.has(s.name), s.name).toBe(true);
      for (const k of i.appKeys ?? []) expect(APP_KEYS[k.key], k.key).toBeTruthy();
      if (!i.builtIn && !i.unavailable) expect(i.steps.length, `${i.id} steps`).toBeGreaterThan(0);
      expect(new Set(i.steps.map((s) => s.id)).size, `${i.id} step ids`).toBe(i.steps.length);
      expect(GROUPS.some((g) => g.id === i.group), i.id).toBe(true);
    }
    expect(new Set(INTEGRATIONS.map((i) => i.id)).size).toBe(INTEGRATIONS.length);
  });

  it("explains itself: what it enables, its charges and where to go, never the host's own settings", () => {
    for (const i of INTEGRATIONS) {
      expect(i.enables.length, i.id).toBeGreaterThan(10);
      expect(i.charges.length, i.id).toBeGreaterThan(3);
      for (const l of i.steps.flatMap((s) => s.links ?? [])) expect(l.url, `${i.id}: ${l.label}`).toMatch(/^(https:\/\/|\/)/);
      const text = JSON.stringify(i);
      expect(text, i.id).not.toMatch(/\bOV_[A-Z]+_[A-Z_]+\b(?=[^"]* (in|on|to) )|environment variable|Supabase|terminal|redeploy/i);
      if (i.id !== "gateway") expect(text, i.id).not.toMatch(/Vercel/);
    }
  });

  it("suggests no account the owner does not have", () => {
    expect(INTEGRATIONS.filter((i) => i.suggested).map((i) => i.id)).not.toContain("bluesky");
  });

  it("asks for an app's identifier and its secret, and keeps only the secret in the vault", () => {
    for (const id of SIGN_IN_IDS) {
      const [clientId, secret] = signInSettings(id);
      expect(MANAGED_SETTINGS.get(clientId!)!.secret).toBe(false);
      expect(MANAGED_SETTINGS.get(secret!)!.secret).toBe(true);
    }
    for (const n of ["OV_ALERT_URL", "AI_GATEWAY_API_KEY"]) expect(MANAGED_SETTINGS.get(n)!.secret).toBe(true);
  });
});

describe("values are checked before they are stored", () => {
  const refused = (name: string, value: string): string => {
    try {
      normalizeSettings({ [name]: value });
    } catch (e) {
      expect(e).toBeInstanceOf(SettingRefused);
      return (e as Error).message;
    }
    throw new Error(`${name} accepted ${value}`);
  };

  it("says what is wrong with an app's details in a sentence", () => {
    expect(refused("OV_OAUTH_GOOGLE_CLIENT_ID", "GOCSPX-abcdefgh")).toMatch(/ends with \.apps\.googleusercontent\.com/);
    expect(refused("OV_OAUTH_META_CLIENT_ID", "my app")).toMatch(/space/);
    expect(refused("OV_OAUTH_META_CLIENT_ID", "abcdef123")).toMatch(/number only/);
    expect(refused("OV_OAUTH_MICROSOFT_CLIENT_ID", "not-a-guid")).toMatch(/looks like/);
    expect(refused("OV_OAUTH_X_CLIENT_SECRET", "short")).toMatch(/too short/);
    expect(normalizeSettings({ OV_OAUTH_GOOGLE_CLIENT_ID: "  1-a.apps.googleusercontent.com " })).toEqual({ OV_OAUTH_GOOGLE_CLIENT_ID: "1-a.apps.googleusercontent.com" });
  });

  it("sends a key only to the provider's own servers, or to Legiit's own domain", () => {
    for (const bad of ["https://evil.example.com", "https://api-us1.com.evil.net", "http://acct.api-us1.com", "https://user:pw@acct.api-us1.com", "https://acct.api-us1.com:8443", "https://10.0.0.1"]) refused("OV_HOST_ACTIVECAMPAIGN", bad);
    expect(normalizeSettings({ OV_HOST_ACTIVECAMPAIGN: "https://legiit.api-us1.com/" })).toEqual({ OV_HOST_ACTIVECAMPAIGN: "https://legiit.api-us1.com" });
    refused("OV_HOST_GETRESPONSE", "https://api.getresponse.com.evil.net/v3");
    for (const n of ["OV_HOST_DISCOURSE", "OV_HOST_BLOG", "OV_HOST_CATALOG", "OV_HOST_PLACEMENTS"]) {
      refused(n, "https://notlegiit.com/api");
      refused(n, "https://legiit.com.evil.net/api");
      expect(Object.values(normalizeSettings({ [n]: "https://forum.legiit.com/" }))).toEqual(["https://forum.legiit.com"]);
    }
  });

  it("accepts only Legiit's own Matomo as the Matomo address, so its token can never be sent elsewhere", () => {
    for (const bad of [
      "https://matomo.example.com",
      "https://analytics.legiit.com.evil.net",
      "https://evil.net/analytics.legiit.com",
      "https://legiit.com",
      "https://other.legiit.com",
      "https://analytics.legiitleads.com",
      "http://analytics.legiit.com",
      "https://user:pw@analytics.legiit.com",
      "https://analytics.legiit.com:8443",
      "https://analytics.legiit.com/?redirect=https://evil.net",
      "https://10.0.0.1",
      "analytics.legiit.com",
    ]) {
      const said = refused("OV_HOST_MATOMO", bad);
      // A plain sentence, never a stack or a code.
      expect(said, bad).toMatch(/^The Matomo address /);
    }
    expect(refused("OV_HOST_MATOMO", "https://matomo.example.com")).toBe("The Matomo address must be https://analytics.legiit.com, the Matomo Legiit already runs. Overvoid sends the token nowhere else, so another address cannot be saved.");
    for (const good of ["https://analytics.legiit.com", " https://analytics.legiit.com/ ", "https://ANALYTICS.legiit.com/index.php"]) expect(normalizeSettings({ OV_HOST_MATOMO: good })).toEqual({ OV_HOST_MATOMO: "https://analytics.legiit.com" });
    // The address the app uses while nothing is saved is the same one, and it is not a secret.
    expect(MANAGED_SETTINGS.get("OV_HOST_MATOMO")).toMatchObject({ secret: false, initial: "https://analytics.legiit.com" });
    expect(integrationFor({ provider: "matomo" })!.settings).toEqual([{ name: "OV_HOST_MATOMO", required: false }]);
  });

  it("accepts a whole webhook, a website or a model name, and nothing less", () => {
    expect(refused("OV_ALERT_URL", "https://hooks.slack.com/")).toMatch(/incomplete/);
    refused("OV_ALERT_URL", "http://hooks.slack.com/services/T/B/x");
    refused("OV_ALERT_URL", "https://localhost/hook");
    expect(alertKind("https://hooks.slack.com/services/T/B/x")).toBe("Slack");
    expect(alertKind("https://discord.com/api/webhooks/123/abc")).toBe("Discord");
    expect(normalizeSettings({ OV_EVENT_ORIGINS: "https://legiit.com\nhttps://www.legiit.com, https://legiit.com" })).toEqual({ OV_EVENT_ORIGINS: "https://legiit.com,https://www.legiit.com" });
    expect(refused("OV_EVENT_ORIGINS", "https://legiit.com/blog")).toMatch(/includes a page/);
    expect(refused("OV_SITE_ORIGIN", "https://legiit.com")).toMatch(/main Legiit website/);
    refused("OV_SHORT_LINK_BASE", "https://bit.ly");
    refused("OV_CMO_MODEL", "gpt");
  });

  it("refuses the names of the host's own secrets", () => {
    for (const n of ["OV_DATABASE_URL", "OV_STATE_SECRET", "CRON_SECRET", "OV_RECOVERY_TOKEN", "VERCEL_TOKEN", "SUPABASE_SERVICE_ROLE_KEY"]) {
      expect(MANAGED_SETTINGS.has(n)).toBe(false);
      refused(n, "anything-at-all-here");
    }
  });
});

describe("one rule decides where a setting comes from", () => {
  const host = { OV_OAUTH_X_CLIENT_ID: "host-id", OV_OAUTH_X_CLIENT_SECRET: "host-secret", OV_DATABASE_URL: "postgres://host" };
  it("uses the dashboard's value over the host's, and the host's where the dashboard has none", () => {
    expect(overlay(host, new Map([["OV_OAUTH_X_CLIENT_ID", "dash-id"]]))).toMatchObject({ OV_OAUTH_X_CLIENT_ID: "dash-id", OV_OAUTH_X_CLIENT_SECRET: "host-secret" });
  });
  it("leaves a removed setting out, whatever the host holds", () => {
    expect(overlay(host, new Map([["OV_OAUTH_X_CLIENT_SECRET", null]])).OV_OAUTH_X_CLIENT_SECRET).toBeUndefined();
  });
  it("never touches a setting that is not an integration's", () => {
    expect(overlay(host, new Map([["OV_DATABASE_URL", "postgres://other"]])).OV_DATABASE_URL).toBe("postgres://host");
  });

  it("names every permission in plain words", () => {
    const all = ADAPTERS.flatMap((a) => a.operations.map((o) => o.id));
    expect(all.filter((id) => !namedOperations().includes(id))).toEqual([]);
    expect(namedOperations().filter((id) => !all.includes(id))).toEqual([]);
    for (const id of all) expect(operationName(id), id).not.toMatch(/calibration|ledger|API|GAQL|baseline|inbound|review [AB]|\(.*\)|_/i);
  });
});
