/**
 * Marketing integration settings managed on the dashboard (D-069). One rule decides where a setting comes from:
 *
 *   1. a dashboard record, if there is one: its value, or nothing at all once the owner removed it;
 *   2. otherwise the host's own setting, so an existing working configuration keeps working.
 *
 * `integrationEnv` returns the host's settings with every dashboard record laid over them, so each place that reads a
 * setting (OAuth start, callback and token exchange, renewal, discovery, provider addresses, alerts, tracking,
 * models) uses the dashboard's value without knowing where it came from. It is read again within seconds of a change;
 * nothing needs a redeploy.
 *
 * Secret values live in the vault under ov/app/<uuid>. The dashboard role can store and delete them, never read them
 * back. Infrastructure and security settings (the database, the scheduler's tokens, sign-in, the state secret) are
 * not in this list, and the table refuses their names.
 */
import type pg from "pg";
import { randomUUID } from "node:crypto";
import type { Db } from "../db/pool";
import { all, one } from "../db/pool";
import { requireOwner, webTx, type WebSession } from "../web/session";
import { SIGN_INS, SIGN_IN_IDS, type SignInId } from "./catalog";
import type { Env } from "./config";
import { secretRefs, vaultSecretStore } from "./secret-store";
import type { SecretStore } from "./types";
import { MATOMO_ADDRESS, MATOMO_HOSTNAME } from "../providers/matomo/host";

export class SettingRefused extends Error {
  readonly status = 400;
  constructor(readonly field: string, message: string) {
    super(message);
  }
}

export interface ManagedSetting {
  name: string;
  label: string;
  secret: boolean;
  /** What the person should paste, in one line. */
  help: string;
  placeholder?: string;
  /** Fixed choices, where the provider documents exactly which values exist. */
  choices?: Array<{ value: string; label: string }>;
  /** The value the app uses while nothing is saved, shown in the field so the person sees it. */
  initial?: string;
  /** The value as it will be stored, or a plain sentence saying what is wrong with it. */
  normalize(raw: string): string;
}

const refuse = (field: string, message: string): never => {
  throw new SettingRefused(field, message);
};

/** One line, no spaces inside, a plausible length: catches a truncated or doubled paste before it is stored. */
function credential(name: string, label: string, min: number, max = 4096) {
  return (raw: string): string => {
    const v = raw.trim();
    if (!v) refuse(name, `${label} is empty.`);
    if (/\s/.test(v)) refuse(name, `${label} has a space or a line break in it. Copy it again without anything around it.`);
    if (v.length < min) refuse(name, `${label} looks too short (${v.length} characters). Copy the whole value.`);
    if (v.length > max) refuse(name, `${label} is longer than any real one. Paste only that value.`);
    return v;
  };
}

/** An https origin or address with no sign-in details, custom port, query or fragment. */
export function httpsAddress(name: string, label: string, raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return refuse(name, `${label} is not a web address. It starts with https://`);
  }
  if (u.protocol !== "https:") refuse(name, `${label} must start with https://`);
  if (u.username || u.password || u.port || u.search || u.hash) refuse(name, `${label} must be the plain address, without a port, a question mark or a # part.`);
  if (/^\[|^[\d.]+$/.test(u.hostname) || !u.hostname.includes(".") || /(^|\.)(localhost|local|internal|lan|home|test|invalid|example)$/i.test(u.hostname)) refuse(name, `${label} must be a public website name.`);
  return u;
}

const under = (host: string, domains: readonly string[]) => domains.some((d) => host === d || host.endsWith(`.${d}`));

/**
 * Where a credential may be sent. A key is only ever sent to the provider's documented servers, or to Legiit's own
 * domain for the interfaces Legiit's developers build: an address anywhere else is refused, so nobody can point a
 * stored key at another server.
 */
function addressUnder(name: string, label: string, domains: readonly string[], who: string) {
  return (raw: string): string => {
    const u = httpsAddress(name, label, raw);
    if (!under(u.hostname.toLowerCase(), domains)) refuse(name, `${label} must be an address at ${domains.join(" or ")}: ${who}`);
    return `${u.origin}${u.pathname}`.replace(/\/+$/, "");
  };
}

const LEGIIT = ["legiit.com"] as const;

export const ALERT_HOSTS: Array<{ id: string; title: string; test: RegExp }> = [
  { id: "slack", title: "Slack", test: /^https:\/\/hooks\.slack\.com\/(services|workflows|triggers)\/\S+$/ },
  { id: "discord", title: "Discord", test: /^https:\/\/(?:[a-z]+\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/\S+$/ },
];
export const alertKind = (url: string): string => ALERT_HOSTS.find((h) => h.test.test(url))?.title ?? "Webhook";

const signInName: Record<SignInId, string> = { google: "Google", meta: "Meta", threads: "Threads", x: "X", linkedin: "LinkedIn", tiktok: "TikTok", pinterest: "Pinterest", microsoft: "Microsoft" };
const idLabel: Partial<Record<SignInId, string>> = { meta: "App ID", threads: "Threads app ID", tiktok: "Client key", pinterest: "App ID", microsoft: "Application (client) ID" };
const secretLabel: Partial<Record<SignInId, string>> = { meta: "App secret", threads: "Threads app secret", pinterest: "App secret key", microsoft: "Client secret value" };

function clientId(id: SignInId, name: string, label: string) {
  const base = credential(name, label, 4, 300);
  return (raw: string): string => {
    const v = base(raw);
    if (/^https?:/.test(v)) refuse(name, `${label} is not a web address. It is the identifier shown on the app's credentials page.`);
    if (id === "google" && !v.endsWith(".apps.googleusercontent.com")) refuse(name, "A Google client ID ends with .apps.googleusercontent.com. The client secret goes in the next box.");
    if ((id === "meta" || id === "threads") && !/^\d{8,20}$/.test(v)) refuse(name, `${label} is a number only, without letters.`);
    if (id === "microsoft" && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v)) refuse(name, "The application (client) ID looks like 11111111-2222-3333-4444-555555555555. It is on the app's Overview page.");
    return v;
  };
}

const list: ManagedSetting[] = [
  ...SIGN_IN_IDS.flatMap((id): ManagedSetting[] => {
    const k = SIGN_INS[id].envKey;
    const idName = `OV_OAUTH_${k}_CLIENT_ID`;
    const secretName = `OV_OAUTH_${k}_CLIENT_SECRET`;
    return [
      { name: idName, label: idLabel[id] ?? "Client ID", secret: false, help: `Identifies your ${signInName[id]} app. It is not secret.`, normalize: clientId(id, idName, idLabel[id] ?? "Client ID") },
      { name: secretName, label: secretLabel[id] ?? "Client secret", secret: true, help: "Stored encrypted. It is never shown again, so replace it here if you create a new one.", normalize: credential(secretName, secretLabel[id] ?? "Client secret", 8) },
    ];
  }),
  {
    name: "OV_OAUTH_META_CONFIG_ID", label: "Configuration ID", secret: false, help: "The number Meta gives the Facebook Login for Business configuration.",
    normalize: (raw) => (/^\d{6,24}$/.test(raw.trim()) ? raw.trim() : refuse("OV_OAUTH_META_CONFIG_ID", "The configuration ID is a number only. It is listed beside the configuration's name.")),
  },
  {
    // Legiit's existing Matomo, and nothing else: the token is never sent to another address (owner instruction, 2026-12-25).
    name: "OV_HOST_MATOMO", label: "Matomo address", secret: false, initial: MATOMO_ADDRESS, placeholder: MATOMO_ADDRESS,
    help: `Legiit's own Matomo. It is already ${MATOMO_ADDRESS}; no other address can be saved, so the token cannot be sent anywhere else.`,
    normalize: (raw) => {
      const u = httpsAddress("OV_HOST_MATOMO", "The Matomo address", raw);
      if (u.hostname.toLowerCase() !== MATOMO_HOSTNAME) refuse("OV_HOST_MATOMO", `The Matomo address must be ${MATOMO_ADDRESS}, the Matomo Legiit already runs. Overvoid sends the token nowhere else, so another address cannot be saved.`);
      return u.origin;
    },
  },
  {
    name: "OV_HOST_ACTIVECAMPAIGN", label: "API URL", secret: false, help: "The address shown on ActiveCampaign's Developer page, next to the key.", placeholder: "https://youraccount.api-us1.com",
    normalize: (raw) => {
      const u = httpsAddress("OV_HOST_ACTIVECAMPAIGN", "The API URL", raw);
      if (!/^[a-z0-9-]+\.(api-us1\.com|activehosted\.com)$/i.test(u.hostname)) refuse("OV_HOST_ACTIVECAMPAIGN", "The API URL must be your own ActiveCampaign address, ending in api-us1.com or activehosted.com. Copy it from Settings, Developer.");
      return u.origin;
    },
  },
  {
    name: "OV_HOST_GETRESPONSE", label: "Which GetResponse do you use?", secret: false, help: "Most accounts are standard. MAX customers learn their server from their GetResponse account manager.",
    choices: [
      { value: "https://api.getresponse.com/v3", label: "Standard GetResponse" },
      { value: "https://api3.getresponse360.com/v3", label: "GetResponse MAX, .com server" },
      { value: "https://api3.getresponse360.pl/v3", label: "GetResponse MAX, .pl server" },
    ],
    normalize: (raw) => (["https://api.getresponse.com/v3", "https://api3.getresponse360.com/v3", "https://api3.getresponse360.pl/v3"].includes(raw.trim()) ? raw.trim() : refuse("OV_HOST_GETRESPONSE", "Choose one of GetResponse's own servers.")),
  },
  { name: "OV_HOST_DISCOURSE", label: "Forum address", secret: false, help: "Only if the forum moves. Until you set one, Overvoid uses https://forum.legiit.com.", placeholder: "https://forum.legiit.com", normalize: addressUnder("OV_HOST_DISCOURSE", "The forum address", LEGIIT, "the key only ever goes to Legiit's own servers.") },
  { name: "OV_HOST_BLOG", label: "Blog API address", secret: false, help: "Your developers give you this once the blog interface exists.", placeholder: "https://legiit.com/api/overvoid/blog", normalize: addressUnder("OV_HOST_BLOG", "The blog API address", LEGIIT, "the key only ever goes to Legiit's own servers.") },
  { name: "OV_HOST_CATALOG", label: "Catalog feed address", secret: false, help: "Your developers give you this once the catalog feed exists.", placeholder: "https://legiit.com/api/overvoid/catalog", normalize: addressUnder("OV_HOST_CATALOG", "The catalog feed address", LEGIIT, "the key only ever goes to Legiit's own servers.") },
  { name: "OV_HOST_PLACEMENTS", label: "Placements API address", secret: false, help: "Your developers give you this once the push and on-site interface exists.", placeholder: "https://legiit.com/api/overvoid/placements", normalize: addressUnder("OV_HOST_PLACEMENTS", "The placements API address", LEGIIT, "the key only ever goes to Legiit's own servers.") },
  {
    name: "OV_ALERT_URL", label: "Webhook address", secret: true, help: "Anyone with this address can post to the channel, so it is stored encrypted like a password.", placeholder: "https://hooks.slack.com/services/…",
    normalize: (raw) => {
      const v = raw.trim();
      let u: URL;
      try {
        u = new URL(v);
      } catch {
        return refuse("OV_ALERT_URL", "That is not a web address. A Slack webhook starts with https://hooks.slack.com/");
      }
      if (u.protocol !== "https:" || u.username || u.password || /\s/.test(v) || v.length > 2000) refuse("OV_ALERT_URL", "The webhook address must be one https address, exactly as the service gave it.");
      if (u.port) refuse("OV_ALERT_URL", "The webhook address must not name a port.");
      if (/^\[|^[\d.]+$/.test(u.hostname) || !u.hostname.includes(".") || /(^|\.)(localhost|local|internal)$/i.test(u.hostname)) refuse("OV_ALERT_URL", "The webhook must be on a public website.");
      if (u.hostname === "hooks.slack.com" && !ALERT_HOSTS[0]!.test.test(v)) refuse("OV_ALERT_URL", "That Slack address is incomplete. Copy the whole webhook URL.");
      return v;
    },
  },
  {
    name: "OV_EVENT_ORIGINS", label: "Websites that may send visits", secret: false, help: "One address per line, for example https://legiit.com. Only pages on these sites can report a visit.", placeholder: "https://legiit.com",
    normalize: (raw) => {
      const parts = raw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
      if (!parts.length) refuse("OV_EVENT_ORIGINS", "Enter at least one website.");
      if (parts.length > 20) refuse("OV_EVENT_ORIGINS", "That is more than 20 websites.");
      return [...new Set(parts.map((p) => {
        const u = httpsAddress("OV_EVENT_ORIGINS", p, p);
        if (u.pathname !== "/") refuse("OV_EVENT_ORIGINS", `${p} includes a page. Enter only the website, like ${u.origin}.`);
        return u.origin;
      }))].join(",");
    },
  },
  {
    name: "OV_SITE_ORIGIN", label: "Address of the marketing site", secret: false, help: "A Legiit address of its own, not the dashboard's.", placeholder: "https://tools.legiit.com",
    normalize: (raw) => {
      const u = httpsAddress("OV_SITE_ORIGIN", "The marketing site address", raw);
      if (u.pathname !== "/") refuse("OV_SITE_ORIGIN", "Enter only the website, without a page.");
      if (!under(u.hostname.toLowerCase(), ["legiit.com", "legiitleads.com"])) refuse("OV_SITE_ORIGIN", "The marketing site must be on a Legiit domain.");
      if (["legiit.com", "www.legiit.com", "legiitleads.com", "www.legiitleads.com"].includes(u.hostname.toLowerCase())) refuse("OV_SITE_ORIGIN", "That is the main Legiit website. Use an address of its own, such as https://tools.legiit.com.");
      return u.origin;
    },
  },
  {
    name: "OV_SHORT_LINK_BASE", label: "Address for short links", secret: false, help: "Optional. Until you set one, short links use the dashboard's own address.", placeholder: "https://go.legiit.com",
    normalize: (raw) => {
      const u = httpsAddress("OV_SHORT_LINK_BASE", "The short link address", raw);
      if (u.pathname !== "/") refuse("OV_SHORT_LINK_BASE", "Enter only the website, without a page.");
      if (!under(u.hostname.toLowerCase(), ["legiit.com", "legiitleads.com"])) refuse("OV_SHORT_LINK_BASE", "Short links must be on a Legiit domain.");
      return u.origin;
    },
  },
  {
    name: "OV_CMO_MODEL", label: "Model that answers in Ask Overvoid", secret: false, help: "A model name as AI Gateway lists it, for example openai/gpt-6.2-sol.", placeholder: "openai/gpt-6.2-sol",
    normalize: (raw) => (/^[a-z0-9-]+\/[a-z0-9._:-]+$/i.test(raw.trim()) ? raw.trim() : refuse("OV_CMO_MODEL", "Use the provider and the model name with a slash between them, for example openai/gpt-6.2-sol.")),
  },
  { name: "AI_GATEWAY_API_KEY", label: "AI Gateway API key", secret: true, help: "Optional. The app already signs in to AI Gateway by itself.", normalize: credential("AI_GATEWAY_API_KEY", "The API key", 16) },
];

export const MANAGED_SETTINGS: ReadonlyMap<string, ManagedSetting> = new Map(list.map((s) => [s.name, s]));

type Row = { name: string; secret: boolean; value: string | null; secret_ref: string | null; removed: boolean };

/** Read every dashboard record with its value. Workers only: the dashboard role cannot read a secret back. */
async function readRecords(db: Pick<Db, "tx">, store: SecretStore): Promise<Map<string, string | null>> {
  return db.tx("ov_app", async (c) => {
    const rows = await all<Row>(c, `select name, secret, value, secret_ref, removed from ov.integration_settings`);
    const out = new Map<string, string | null>();
    const s = store.within(c);
    for (const r of rows) out.set(r.name, r.removed ? null : r.secret ? await s.get(r.secret_ref!) : r.value);
    return out;
  });
}

/** The host's settings with the dashboard's laid over them. A removed setting is absent, whatever the host holds. */
export function overlay(base: Env, records: ReadonlyMap<string, string | null>): Env {
  const env: Env = { ...base };
  for (const [name, value] of records) {
    if (!MANAGED_SETTINGS.has(name)) continue;
    env[name] = value ?? undefined;
  }
  return env;
}

/** How long one server instance may keep using what it read; a change reaches every instance within this time. */
export const SETTINGS_TTL_MS = 5_000;

const cache = new WeakMap<object, { at: number; records: Promise<Map<string, string | null>>; good: Map<string, string | null> | null }>();

/** Forget what this instance read, so the next use sees a change at once. */
export function forgetIntegrationSettings(db: Pick<Db, "tx">): void {
  const e = cache.get(db);
  if (e) e.at = -Infinity;
}

/**
 * The settings in force now. If the database cannot be read, the last records this instance read stay in force; with
 * none, the error is raised: falling back to the host's values alone could revive a setting the owner removed.
 */
export async function integrationEnv(db: Pick<Db, "tx">, base: Env = process.env, opts: { fresh?: boolean; store?: SecretStore } = {}): Promise<Env> {
  const store = opts.store ?? vaultSecretStore(db as Db);
  const now = performance.now();
  let e = cache.get(db);
  if (!e || opts.fresh || now - e.at > SETTINGS_TTL_MS) {
    const good = e?.good ?? null;
    const entry = { at: now, records: readRecords(db, store), good };
    entry.records.then((r) => { entry.good = r; }, () => { entry.at = -Infinity; });
    cache.set(db, entry);
    e = entry;
  }
  try {
    return overlay(base, await e.records);
  } catch (err) {
    if (e.good) return overlay(base, e.good);
    throw err;
  }
}

export type SettingSource = "dashboard" | "host" | "removed" | "none";
export interface SettingState {
  name: string;
  source: SettingSource;
  /** The value itself for a setting that is not secret; never for a secret. */
  value: string | null;
  updatedAt: Date | null;
  updatedBy: string | null;
}

/** What is set, where it came from and who changed it, for the dashboard. A secret's value is never included. */
export async function settingStates(c: pg.PoolClient, base: Env = process.env): Promise<Map<string, SettingState>> {
  const rows = new Map((await all<Row & { updated_at: Date; by: string | null }>(c, `select s.name, s.secret, s.value, s.removed, s.updated_at, u.display_name as by from ov.integration_settings s left join ov.users u on u.id = s.updated_by`)).map((r) => [r.name, r]));
  const out = new Map<string, SettingState>();
  for (const [name, spec] of MANAGED_SETTINGS) {
    const r = rows.get(name);
    const host = !!base[name];
    out.set(name, {
      name,
      source: r ? (r.removed ? "removed" : "dashboard") : host ? "host" : "none",
      value: spec.secret ? null : r ? (r.removed ? null : r.value) : (base[name] ?? null),
      updatedAt: r?.updated_at ?? null,
      updatedBy: r?.by ?? null,
    });
  }
  return out;
}

export interface SettingsContext {
  db: Db;
  store: SecretStore;
}

async function audit(c: pg.PoolClient, s: WebSession, action: string, integration: string, names: string[]): Promise<void> {
  await c.query(`insert into ov.audit_log (actor, action, subject, detail) values ($1, $2, $3, $4)`, [s.userId, action, integration, { settings: names }]);
}

/** Check every value before anything is stored; nothing is saved when one of them is wrong. */
export function normalizeSettings(values: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, raw] of Object.entries(values)) {
    const spec = MANAGED_SETTINGS.get(name);
    if (!spec) throw new SettingRefused(name, "That setting is not managed on the dashboard.");
    out[name] = spec.normalize(raw);
  }
  return out;
}

/** Store settings (owner only). Values are already checked; secrets go to the vault in the same transaction. */
export async function saveSettings(x: SettingsContext, session: WebSession | null, integration: string, values: Record<string, string>): Promise<void> {
  const s = requireOwner(session);
  const clean = normalizeSettings(values);
  if (!Object.keys(clean).length) return;
  await webTx(x.db, s, async (c) => {
    const store = x.store.within(c);
    for (const [name, value] of Object.entries(clean)) {
      const spec = MANAGED_SETTINGS.get(name)!;
      if (spec.secret) {
        const cur = await one<{ secret_ref: string | null }>(c, `select secret_ref from ov.integration_settings where name = $1 for update`, [name]);
        const ref = cur?.secret_ref ?? secretRefs.app(randomUUID());
        await store.put(ref, value, `${integration}: ${spec.label}`);
        await c.query(`insert into ov.integration_settings (name, secret, secret_ref) values ($1, true, $2) on conflict (name) do update set secret_ref = excluded.secret_ref, removed = false, updated_at = ov.now()`, [name, ref]);
      } else {
        await c.query(`insert into ov.integration_settings (name, secret, value) values ($1, false, $2) on conflict (name) do update set value = excluded.value, removed = false, updated_at = ov.now()`, [name, value]);
      }
    }
    await audit(c, s, "integration.settings_saved", integration, Object.keys(clean));
  });
  forgetIntegrationSettings(x.db);
}

/**
 * Remove settings (owner only). The stored secret is deleted and a removal record stays, so a value left in the
 * host's environment is not used again.
 */
export async function removeSettings(x: SettingsContext, session: WebSession | null, integration: string, names: readonly string[]): Promise<void> {
  const s = requireOwner(session);
  await webTx(x.db, s, async (c) => {
    const store = x.store.within(c);
    for (const name of names) {
      const spec = MANAGED_SETTINGS.get(name);
      if (!spec) throw new SettingRefused(name, "That setting is not managed on the dashboard.");
      const cur = await one<{ secret_ref: string | null }>(c, `select secret_ref from ov.integration_settings where name = $1 for update`, [name]);
      if (cur?.secret_ref) await store.delete(cur.secret_ref);
      await c.query(`insert into ov.integration_settings (name, secret, removed) values ($1, $2, true) on conflict (name) do update set value = null, secret_ref = null, removed = true, updated_at = ov.now()`, [name, spec.secret]);
    }
    await audit(c, s, "integration.settings_removed", integration, [...names]);
  });
  forgetIntegrationSettings(x.db);
}
