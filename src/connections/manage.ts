/**
 * What the Integrations Center does with a form (D-069): check the values with the provider, store them only when
 * the provider did not refuse them, and record what the check said. A refused replacement never touches the working
 * value. Global application credentials are the owner's alone; connecting an account with a key stays with the
 * operator role, and no function here grants permission to act.
 */
import { requireOwner, requireRole, webTx, type WebSession } from "../web/session";
import { all, one } from "../db/pool";
import { APP_KEYS, SIGN_INS, type SignInId } from "./catalog";
import { checkAlertUrl, checkApiKey, checkAppKey, checkGatewayKey, checkOAuthClient, type CheckContext, type CheckResult } from "./check";
import { oauthClientFromEnv, type Env } from "./config";
import { secretRefs } from "./secret-store";
import { ConnectInputError, queueProbes, storeApiKey, storeAppKey, type ConnectContext } from "./service";
import { MANAGED_SETTINGS, normalizeSettings, removeSettings, saveSettings } from "./settings";

/** The provider refused the value, so nothing was saved. */
export class CredentialRefused extends Error {
  readonly status = 400;
}

export const signInSettings = (id: SignInId): string[] => [
  `OV_OAUTH_${SIGN_INS[id].envKey}_CLIENT_ID`,
  `OV_OAUTH_${SIGN_INS[id].envKey}_CLIENT_SECRET`,
  ...(id === "meta" ? ["OV_OAUTH_META_CONFIG_ID"] : []),
];

const checks = (x: ConnectContext, env: Env = x.env): CheckContext => ({ fetch: x.fetch, env, now: x.clock.now(), target: x.target ?? "real" });

export async function recordCheck(x: ConnectContext, s: WebSession, integration: string, r: CheckResult): Promise<void> {
  await webTx(x.db, s, (c) => c.query(`insert into ov.integration_checks (integration, outcome, detail, checked_at) values ($1, $2, $3, $4) on conflict (integration) do update set outcome = excluded.outcome, detail = excluded.detail, checked_at = excluded.checked_at`, [integration, r.outcome, r.detail.slice(0, 1000), x.clock.now()]));
}

const stop = (r: CheckResult) => {
  if (r.outcome === "refused") throw new CredentialRefused(`${r.detail} Nothing was changed.`);
};

const said = (r: CheckResult) => (r.outcome === "passed" ? `Saved. ${r.detail}` : `Saved, not confirmed yet. ${r.detail}`);

/** The check that belongs to a set of settings, once everything it needs is present. */
async function checkSettings(x: ConnectContext, env: Env, names: readonly string[]): Promise<CheckResult | null> {
  for (const id of Object.keys(SIGN_INS) as SignInId[]) {
    if (!names.some((n) => signInSettings(id).includes(n))) continue;
    const client = oauthClientFromEnv(env, id);
    if (client) return checkOAuthClient(checks(x, env), id, client);
  }
  if (names.includes("OV_ALERT_URL") && env.OV_ALERT_URL) return checkAlertUrl(checks(x, env), env.OV_ALERT_URL);
  if (names.includes("AI_GATEWAY_API_KEY") && env.AI_GATEWAY_API_KEY) return checkGatewayKey(checks(x, env), env.AI_GATEWAY_API_KEY);
  return null;
}

/**
 * Save an integration's settings (owner only). Empty fields are left as they are, so one value can be replaced on
 * its own. Returns the sentence to show.
 */
export async function applySettings(x: ConnectContext, session: WebSession | null, integration: string, values: Record<string, string>): Promise<string> {
  const s = requireOwner(session);
  const given = Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim()));
  if (!Object.keys(given).length) throw new ConnectInputError("Nothing was entered. Fill in at least one box, then save.");
  const clean = normalizeSettings(given);
  const next: Env = { ...x.env, ...clean };
  const r = await checkSettings(x, next, Object.keys(clean));
  if (r) stop(r);
  await saveSettings(x, s, integration, clean);
  if (r) {
    await recordCheck(x, s, integration, r);
    return said(r);
  }
  const labels = Object.keys(clean).map((n) => MANAGED_SETTINGS.get(n)!.label);
  return `Saved: ${labels.join(", ")}.`;
}

/** Remove an integration's settings (owner only). A value left on the host stays unused afterwards. */
export async function clearSettings(x: ConnectContext, session: WebSession | null, integration: string, names: readonly string[]): Promise<void> {
  const s = requireOwner(session);
  await removeSettings(x, s, integration, names);
  await webTx(x.db, s, (c) => c.query(`update ov.integration_checks set outcome = 'unconfirmed', detail = 'The saved details were removed. Enter them again to use this integration.', checked_at = $2 where integration = $1`, [integration, x.clock.now()]));
}

export async function applyAppKey(x: ConnectContext, session: WebSession | null, integration: string, key: string, secret: string): Promise<string> {
  const s = requireOwner(session);
  const v = secret.trim();
  if (!APP_KEYS[key]) throw new ConnectInputError(`${key} is not an application key Overvoid uses`);
  if (!v) throw new ConnectInputError(`${APP_KEYS[key]!.title} is empty.`);
  if (/\s/.test(v)) throw new ConnectInputError(`${APP_KEYS[key]!.title} has a space or a line break in it. Copy it again without anything around it.`);
  const r = await checkAppKey(checks(x), key, v);
  stop(r);
  await storeAppKey(x, s, { key, secret: v });
  await recordCheck(x, s, integration, r);
  return said(r);
}

export async function applyApiKey(x: ConnectContext, session: WebSession | null, integration: string, input: Parameters<typeof storeApiKey>[2]): Promise<{ message: string; connectionId: string; candidateId: string }> {
  const s = requireRole(session, ["operator"]);
  const secret = typeof input.secret === "string" ? input.secret.trim() : "";
  const externalId = String(input.externalId ?? "").trim();
  let r: CheckResult | null = null;
  if (secret && externalId) {
    const meta = Object.fromEntries(Object.entries(input.meta ?? {}).flatMap(([k, v]) => (typeof v === "string" && v.trim() ? [[k, v.trim()]] : [])));
    r = await checkApiKey(checks(x), { provider: input.provider, externalId, secret, meta });
    stop(r);
  }
  const saved = await storeApiKey(x, s, input);
  if (r) await recordCheck(x, s, integration, r);
  return { message: r ? said(r) : "Saved.", ...saved };
}

/** Check what is already stored, without changing it. */
export async function recheck(x: ConnectContext, session: WebSession | null, integration: string, what: { signIn?: SignInId; settings?: readonly string[]; appKeys?: readonly string[]; provider?: string }): Promise<CheckResult> {
  const s = requireRole(session, ["operator"]);
  const results: CheckResult[] = [];
  const names = [...(what.signIn ? signInSettings(what.signIn) : []), ...(what.settings ?? [])].filter((n) => x.env[n]);
  // The alert test posts a message, so only the owner, who set the destination, can ask for one.
  if (names.includes("OV_ALERT_URL")) requireOwner(session);
  const r = names.length ? await checkSettings(x, x.env, names) : null;
  if (r) results.push(r);
  for (const key of what.appKeys ?? []) {
    const secret = await x.db.tx("ov_app", async (c) => {
      const row = await one<{ secret_ref: string }>(c, `select secret_ref from ov.app_credentials where key = $1`, [key]);
      return row ? x.store.within(c).get(row.secret_ref) : null;
    });
    if (secret) results.push(await checkAppKey(checks(x), key, secret));
  }
  if (what.provider) {
    const conns = await x.db.tx("ov_app", async (c) => {
      const rows = await all<{ id: string; external_user: string; secret_ref: string; meta: Record<string, string> }>(c, `select id, external_user, secret_ref, meta from ov.connections where provider = $1 and status <> 'revoked' and secret_ref is not null`, [what.provider]);
      return Promise.all(rows.map(async (row) => ({ ...row, secret: await x.store.within(c).get(row.secret_ref) })));
    });
    for (const k of conns) if (k.secret && k.secret_ref === secretRefs.apiKey(k.id)) results.push(await checkApiKey(checks(x), { provider: what.provider, externalId: k.external_user, secret: k.secret, meta: k.meta ?? {} }));
  }
  const worst = results.find((q) => q.outcome === "refused") ?? results.find((q) => q.outcome === "unconfirmed") ?? results[0] ?? null;
  // Each permission on this integration's accounts is checked again too (the six-hourly check would otherwise be
  // next). Not after a refusal: a credential the provider has just refused is not sent again.
  const providers = [what.signIn, what.provider].filter((p): p is NonNullable<typeof p> => !!p);
  const queued = worst?.outcome !== "refused" && providers.length
    ? await webTx(x.db, s, async (c) => ((await queueProbes(c, providers, x.clock.now())) ? { paused: !!(await one(c, `select 1 from ov.pause_controls where scope_kind = 'org' and paused`)) } : null))
    : null;
  // A pause holds the check with everything else (tick.ts), so the page must not promise a result in minutes.
  const again = !queued ? "" : queued.paused ? "Overvoid is paused, so each permission is checked again as soon as you resume it." : "Each permission is being checked again: the result shows on this page within a few minutes.";
  if (!worst && !again) throw new ConnectInputError("There is nothing saved to check yet.");
  if (!worst) return { outcome: "unconfirmed", detail: again };
  await recordCheck(x, s, integration, worst);
  return again ? { ...worst, detail: `${worst.detail} ${again}` } : worst;
}

/** Tick or untick a step done on the provider's own site, so setup can be left and resumed. */
export async function markStep(x: Pick<ConnectContext, "db" | "clock">, session: WebSession | null, integration: string, step: string, done: boolean): Promise<void> {
  const s = requireRole(session, ["operator"]);
  await webTx(x.db, s, (c) =>
    done
      ? c.query(`insert into ov.integration_steps (integration, step, done_at) values ($1, $2, $3) on conflict do nothing`, [integration, step, x.clock.now()])
      : c.query(`delete from ov.integration_steps where integration = $1 and step = $2`, [integration, step]),
  );
}
