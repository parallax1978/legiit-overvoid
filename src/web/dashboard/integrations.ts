/**
 * The Integrations Center's read model: for every supported integration, its status, what is missing, what it is
 * allowed to do and the one next step, all worked out from the live records (settings, keys, connections, bound
 * accounts, grants and each operation's own check). Nothing is changed by reading, and no secret is ever included.
 */
import type pg from "pg";
import { all } from "../../db/pool";
import { SIGN_INS } from "../../connections/catalog";
import type { Env } from "../../connections/config";
import { INTEGRATIONS, integration, type Integration } from "../../connections/integrations";
import { signInSettings } from "../../connections/manage";
import type { CandidateView } from "../../connections/service";
import { MANAGED_SETTINGS, settingStates, type SettingState } from "../../connections/settings";
import { ADAPTERS } from "../../providers/registry";
import { operationName } from "./operations";
import type { OperationSpec } from "../../providers/types";
import { connections } from "./read";

export type StatusId = "not_connected" | "setup_required" | "awaiting_authorization" | "connected" | "active" | "limited" | "reconnect" | "provider_approval" | "developer";

export const STATUS: Record<StatusId, { label: string; tone: "good" | "warn" | "bad" | "info" | "idle" }> = {
  active: { label: "Active", tone: "good" },
  limited: { label: "Limited access", tone: "warn" },
  connected: { label: "Connected", tone: "info" },
  awaiting_authorization: { label: "Awaiting authorization", tone: "info" },
  setup_required: { label: "Setup required", tone: "warn" },
  reconnect: { label: "Reconnection required", tone: "bad" },
  provider_approval: { label: "Provider approval required", tone: "warn" },
  developer: { label: "Developer integration required", tone: "idle" },
  not_connected: { label: "Not connected", tone: "idle" },
};

export type Conns = Awaited<ReturnType<typeof connections>>;
export type AccountView = Conns["accounts"][number];

export interface Facts {
  settings: ReadonlyMap<string, SettingState>;
  appKeys: ReadonlyMap<string, { updatedAt: string; by: string | null }>;
  conns: Conns;
  unbound: CandidateView[];
  checks: ReadonlyMap<string, { outcome: "passed" | "refused" | "unconfirmed"; detail: string; at: string }>;
  steps: ReadonlyMap<string, ReadonlySet<string>>;
  /** Answer engines with a model chosen for them (ai.panel.models). */
  panelModels: Record<string, string>;
  /** Work kinds with a certified model, and whether a model provider is configured at all. */
  ai: { configured: boolean; certified: number };
  /** Direct visits have arrived from the tracking tag. */
  tagVisits: boolean;
}

export interface CapabilityView {
  id: string;
  title: string;
  read: boolean;
  /** `ready` works now; `waiting` is allowed but not usable yet; `off` was not allowed by you; `unavailable` cannot be. */
  state: "ready" | "waiting" | "off" | "unavailable";
  detail: string | null;
  /** The provider's failure class when its last check was refused (`credits_exhausted`, ...); null while none was. */
  failure: string | null;
}

export interface IntegrationView {
  spec: Integration;
  status: StatusId;
  /** One sentence on where it stands. */
  summary: string;
  missing: string[];
  next: { label: string; href: string } | null;
  accounts: AccountView[];
  connections: Conns["connections"];
  unbound: CandidateView[];
  capabilities: CapabilityView[];
  permissions: string[];
  lastCheck: { at: string; ok: boolean; detail: string } | null;
  error: string | null;
  appReady: boolean;
}

export async function integrationFacts(c: pg.PoolClient, env: Env, unbound: CandidateView[]): Promise<Facts> {
  const raw = await connections(c);
  // A permission past its end date allows nothing, exactly as the engine treats it.
  const [clock] = await all<{ now: Date }>(c, `select ov.now() as now`);
  const conns = { ...raw, accounts: raw.accounts.map((a) => (a.grant?.expiresAt && new Date(a.grant.expiresAt) <= new Date(clock!.now) ? { ...a, grant: null } : a)) };
  const keys = await all<{ key: string; updated_at: Date; by: string | null }>(c, `select a.key, a.updated_at, u.display_name as by from ov.app_credentials a left join ov.users u on u.id = a.updated_by`);
  const checks = await all<{ integration: string; outcome: "passed" | "refused" | "unconfirmed"; detail: string; checked_at: Date }>(c, `select integration, outcome, detail, checked_at from ov.integration_checks`);
  const steps = await all<{ integration: string; step: string }>(c, `select integration, step from ov.integration_steps`);
  const [panel] = await all<{ value: Record<string, string> }>(c, `select value from ov.settings where key = 'ai.panel.models'`);
  const [ai] = await all<{ configured: boolean; certified: number }>(c, `select exists (select 1 from ov.settings where key = 'model.candidates') as configured, (select count(distinct capability)::int from ov.model_certificates where valid) as certified`);
  const [tag] = await all<{ seen: boolean }>(c, `select exists (select 1 from ov.capability_status where operation like 'tag.%' and status in ('implemented_unverified', 'tested_in_sandbox', 'verified_live')) as seen`);
  const bySteps = new Map<string, Set<string>>();
  for (const r of steps) bySteps.set(r.integration, (bySteps.get(r.integration) ?? new Set()).add(r.step));
  return {
    settings: await settingStates(c, env),
    appKeys: new Map(keys.map((k) => [k.key, { updatedAt: new Date(k.updated_at).toISOString(), by: k.by }])),
    conns,
    // The two lists are read one after the other: an account chosen in between is not offered again.
    unbound: unbound.filter((u) => !conns.accounts.some((a) => a.provider === u.provider && a.externalId === u.externalId)),
    checks: new Map(checks.map((r) => [r.integration, { outcome: r.outcome, detail: r.detail, at: new Date(r.checked_at).toISOString() }])),
    steps: bySteps,
    panelModels: panel?.value ?? {},
    ai: { configured: !!ai?.configured, certified: ai?.certified ?? 0 },
    tagVisits: !!tag?.seen,
  };
}

export const isSet = (f: Pick<Facts, "settings">, name: string) => ["dashboard", "host"].includes(f.settings.get(name)?.source ?? "none");
const USABLE = new Set(["implemented_unverified", "tested_in_sandbox", "verified_live"]);
const OPS = new Map<string, OperationSpec[]>(ADAPTERS.map((a) => [a.id, a.operations]));

/** The provider's rule for an operation in one plain sentence, when it keeps the operation from running by itself. */
const barred = (o: OperationSpec): string | null =>
  o.restriction.automated === "not_allowed" ? "The platform does not allow this to run automatically." : o.restriction.automated === "unverified" ? "Not confirmed to work yet, so it stays off." : null;

/**
 * A check the provider refused, in plain words: what it said and what settles it. The adapter's text opens with its
 * failure class (calibrate.ts). A check that was refused is never described as a check that is still running.
 */
const AGAIN = "Overvoid checks again by itself.";
const REFUSED: Record<string, (title: string) => string> = {
  credits_exhausted: (t) => `${t} refused the check because its API credit is used up or capped. Add credit at ${t}, then press Check now.`,
  auth_expired: (t) => `${t} no longer accepts this sign-in. Connect again.`,
  missing_credential: (t) => `${t} no longer accepts this sign-in. Connect again.`,
  plan_limit: (t) => `${t} says this account's plan does not include this.`,
  rate_limited: (t) => `${t} is limiting requests right now. ${AGAIN}`,
  transient: (t) => `${t} could not be reached at the last check. ${AGAIN}`,
  timeout_unknown_outcome: (t) => `${t} could not be reached at the last check. ${AGAIN}`,
};
const SAID = new Set(["setup_required", "policy_denial", "hard_refusal", "not_found"]);

export function refusedCheck(title: string, fix: string): { failure: string; detail: string } | null {
  const m = /^([a-z_]+): ([\s\S]+)$/.exec(fix);
  if (!m) return null;
  const [, failure, said] = m as unknown as [string, string, string];
  if (REFUSED[failure]) return { failure, detail: REFUSED[failure]!(title) };
  if (!SAID.has(failure)) return null;
  const words = said.trim();
  return { failure, detail: `${title} refused the check: ${words}${/[.!?]$/.test(words) ? "" : "."}` };
}

function capabilitiesOf(i: Integration, f: Facts, accounts: AccountView[]): CapabilityView[] {
  // Reading who is on a list comes with sending to it and is no permission of its own (D-117).
  const ops = i.adapters.flatMap((a) => OPS.get(a) ?? []).filter((o) => o.readKind !== "contacts");
  return ops.map((o) => {
    const title = `${operationName(o.id, o.title)}${/\(held for review A\)/.test(o.title) ? " (you approve each one)" : /\(review B\)/.test(o.title) ? " (you approve each change)" : ""}`;
    const base = { id: o.id, title, read: o.isRead, failure: null };
    const no = barred(o);
    if (no) return { ...base, state: "unavailable" as const, detail: no };
    if (i.builtIn) return { ...base, state: "ready" as const, detail: null };
    const rows = f.conns.capabilities.filter((c) => c.operation === o.id);
    const granted = accounts.filter((a) => a.grant?.operations.includes(o.id));
    const usable = rows.some((r) => USABLE.has(r.status) && (r.accountId === "*" || granted.some((a) => a.id === r.accountId)));
    if (usable && (granted.length || rows.some((r) => r.accountId === "*" && USABLE.has(r.status)))) return { ...base, state: "ready" as const, detail: null };
    if (granted.length) {
      const bad = rows.find((r) => granted.some((a) => a.id === r.accountId) && !USABLE.has(r.status));
      const refused = bad?.fix ? refusedCheck(i.title, bad.fix) : null;
      if (refused) return { ...base, state: "waiting" as const, ...refused };
      return { ...base, state: "waiting" as const, detail: bad ? (bad.fix ?? "Its check has not passed yet.") : "Its first check runs within a few minutes." };
    }
    return { ...base, state: "off" as const, detail: accounts.length ? "You have not allowed this." : null };
  });
}

/** Pure: the same facts always give the same status. */
export function deriveView(i: Integration, f: Facts): IntegrationView {
  const here = `/accounts/${i.id}`;
  const providerIds = new Set([...(i.signIn ? [i.signIn as string] : []), ...(i.keyProvider ? [i.keyProvider] : [])]);
  const mine = f.conns.connections.filter((k) => providerIds.has(k.provider) && k.status !== "revoked" && (!i.products || k.products.some((p) => i.products!.includes(p))));
  const accounts = f.conns.accounts.filter((a) => i.adapters.includes(a.provider));
  const candidateProviders = new Set([...i.adapters, ...(i.keyProvider ? [i.keyProvider] : [])]);
  const unbound = f.unbound.filter((k) => candidateProviders.has(k.provider));
  const capabilities = capabilitiesOf(i, f, accounts);
  const granted = accounts.filter((a) => a.grant);
  const steps = f.steps.get(i.id) ?? new Set<string>();
  const check = f.checks.get(i.id) ?? (i.signIn ? f.checks.get(`app_${i.signIn}`) : undefined) ?? null;

  const missing: string[] = [];
  const app = i.signIn ? signInSettings(i.signIn) : [];
  const appMissing = app.filter((n) => !isSet(f, n));
  const appReady = !!i.signIn && appMissing.length === 0;
  for (const n of appMissing) missing.push(MANAGED_SETTINGS.get(n)!.label);
  const settingsMissing = (i.settings ?? []).filter((s) => s.required && !isSet(f, s.name));
  for (const s of settingsMissing) missing.push(MANAGED_SETTINGS.get(s.name)!.label);
  const keysMissing = (i.appKeys ?? []).filter((k) => k.required && !f.appKeys.has(k.key));
  for (const k of keysMissing) missing.push(k.label);
  const needsAccount = !!(i.signIn || i.keyProvider);
  const broken = mine.filter((k) => k.status === "expired" || k.status === "error");
  if (needsAccount && !mine.length) missing.push(i.signIn ? "Your authorization at " + SIGN_INS[i.signIn].title : (i.keyLabels?.secret ?? "A key"));
  else if (needsAccount && !accounts.length) missing.push("Which account to use");
  else if (needsAccount && !granted.length) missing.push("Your permission to act");

  const begun = steps.size > 0 || app.some((n) => isSet(f, n)) || (i.settings ?? []).some((s) => isSet(f, s.name)) || (i.appKeys ?? []).some((k) => f.appKeys.has(k.key));
  const permissions = [...new Set(mine.flatMap((k) => k.scopes as string[]))];
  const lastAt = [check?.at, ...mine.map((k) => k.lastCheckedAt), ...f.conns.capabilities.filter((k) => accounts.some((a) => a.id === k.accountId)).map((k) => k.lastCheckAt)].filter((x): x is string => !!x).sort().at(-1) ?? null;
  const connError = broken[0]?.lastError ?? null;
  const lastCheck = lastAt ? { at: lastAt, ok: !broken.length && check?.outcome !== "refused" && !capabilities.some((k) => k.failure), detail: connError ?? (check && check.at === lastAt ? check.detail : "The connection answered.") } : null;
  const view = (status: StatusId, summary: string, next: IntegrationView["next"], error: string | null = null): IntegrationView => ({
    spec: i, status, summary, missing, next, accounts, connections: mine, unbound, capabilities, permissions, lastCheck, error: error ?? connError ?? (check?.outcome === "refused" ? check.detail : null), appReady,
  });

  if (i.unavailable) return view("developer", i.unavailable, null);
  if (i.id === "gateway") {
    if (!f.ai.configured) return view("setup_required", "No model is chosen yet, so nothing can be written or checked.", { label: "Choose models", href: "/accounts/ai" });
    return f.ai.certified ? view("active", "Signed in by itself. Models are tested and working.", { label: "View models", href: "/accounts/ai" }) : view("limited", "Signed in, but no model has passed its tests yet.", { label: "View models", href: "/accounts/ai" });
  }
  if (i.builtIn) return view("active", i.builtIn, i.steps.length ? { label: "Options", href: here } : null);
  if (broken.length) return view("reconnect", "The provider ended this connection, so its work is waiting.", { label: "Reconnect", href: here });
  if (i.developer && settingsMissing.length && !mine.length && !(i.id === "tag")) return view("developer", i.developer, { label: "See what is needed", href: here });

  if (!needsAccount) {
    if (i.id === "tag") {
      if (settingsMissing.length) return view(steps.size ? "setup_required" : "not_connected", i.developer!, { label: "Set up", href: here });
      return f.tagVisits ? view("active", "Visits are arriving from the tag.", { label: "Manage", href: here }) : view("developer", "Ready to receive visits. The tag has not reported one yet.", { label: "See what is needed", href: here });
    }
    if (settingsMissing.length || keysMissing.length) return view(begun ? "setup_required" : "not_connected", i.enables, { label: begun ? "Continue setup" : "Set up", href: here });
    if (i.adapters.includes("ai_answers") && !f.panelModels[i.id]) return view("setup_required", "The key is saved. Choose which model to ask.", { label: "Choose the model", href: "/accounts/ai#panel" });
    if (check?.outcome === "refused") return view("limited", check.detail, { label: "Fix", href: here });
    return view("active", check?.outcome === "passed" ? check.detail : "Set up.", { label: "Manage", href: here });
  }

  if (!mine.length) {
    if (i.signIn && appReady) return view("awaiting_authorization", `The app is set up. Connect with ${SIGN_INS[i.signIn].title} to continue.`, { label: "Connect", href: here });
    return view(begun ? "setup_required" : "not_connected", begun ? `Still needed: ${missing[0]}.` : i.enables, { label: begun ? "Continue setup" : "Set up", href: here });
  }
  if (!accounts.length) return unbound.length ? view("connected", "Choose which account Overvoid should use.", { label: "Choose the account", href: here }) : view("limited", "Connected, but the provider showed no account Overvoid can use.", { label: "Look again", href: here });
  if (!granted.length) return view("connected", "Connected. Overvoid may do nothing with it until you allow it.", { label: "Choose permissions", href: `${here}#permissions` });

  const allowed = capabilities.filter((c) => accounts.some((a) => a.grant?.operations.includes(c.id)));
  const ready = allowed.filter((c) => c.state === "ready");
  if (ready.length === allowed.length && !keysMissing.length) return view("active", ready.some((c) => !c.read) ? "Working. Overvoid may act within what you allowed." : "Working. Overvoid reads from it.", { label: "Manage", href: here });
  if (keysMissing.length) return view("limited", `Works in part. ${keysMissing[0]!.why}`, { label: `Add the ${keysMissing[0]!.label}`, href: here });
  const waitsForProvider = f.conns.capabilities.some((k) => k.status === "needs_review" && accounts.some((a) => a.id === k.accountId && a.grant?.operations.includes(k.operation)));
  if (!ready.length && waitsForProvider) return view("provider_approval", i.approval ?? "The provider has to approve this first.", { label: "See what is needed", href: here });
  const why = allowed.find((c) => c.state !== "ready");
  // A check the provider refused is said as that, with what settles it: it is not a check that is still running.
  const refused = allowed.find((c) => c.failure);
  if (refused) return view("limited", ready.length ? `Works in part. ${refused.detail}` : refused.detail!, { label: "See what to do", href: here }, null);
  return view("limited", ready.length ? `Works in part: ${why?.title.toLowerCase()} is waiting.` : "Allowed. The first checks are still running.", { label: "See details", href: here }, null);
}

export const integrationViews = (f: Facts): IntegrationView[] => INTEGRATIONS.map((i) => deriveView(i, f));

// --- Readiness by what Overvoid can do ------------------------------------------------------------------------------

export type ReadyState = "working" | "partial" | "credentials" | "authorization" | "developers" | "approval";
export const READY: Record<ReadyState, { label: string; tone: "good" | "warn" | "info" | "idle" }> = {
  working: { label: "Working", tone: "good" },
  partial: { label: "Partly working", tone: "warn" },
  authorization: { label: "Waiting for your authorization", tone: "info" },
  credentials: { label: "Waiting for account details", tone: "idle" },
  approval: { label: "Waiting for the provider", tone: "warn" },
  developers: { label: "Waiting for your developers", tone: "idle" },
};

export interface Readiness {
  id: string;
  title: string;
  state: ReadyState;
  why: string;
  unlocks: string;
  actions: Array<{ label: string; href: string }>;
  ids: string[];
}

const stateOf = (v: IntegrationView): ReadyState =>
  v.status === "active" ? "working" : v.status === "limited" || v.status === "reconnect" ? "partial" : v.status === "connected" || v.status === "awaiting_authorization" ? "authorization" : v.status === "provider_approval" ? "approval" : v.status === "developer" ? "developers" : "credentials";
const RANK: ReadyState[] = ["working", "partial", "authorization", "approval", "credentials", "developers"];

const CAPABILITIES: Array<{ id: string; title: string; from: string[]; offer: string[]; unlocks: string; off: string; writes?: boolean }> = [
  { id: "discovery", title: "Finding opportunities", from: ["web", "legiitpages", "feeds"], offer: ["x", "youtube"], unlocks: "Connecting X or YouTube adds the conversations there.", off: "" },
  { id: "ai", title: "Writing and checking with AI", from: ["gateway"], offer: ["gateway"], unlocks: "Every draft, check and decision needs a tested model.", off: "No model has passed its tests." },
  { id: "social", title: "Social publishing", from: ["x", "forum", "facebook", "threads", "linkedin", "youtube", "bluesky"], offer: ["x", "forum", "facebook"], unlocks: "Drafts can be published for real, and buyers can answer.", off: "Overvoid has no account it may post from.", writes: true },
  { id: "tracking", title: "Knowing where visitors come from", from: ["matomo", "ga4", "clicky", "tag"], offer: ["matomo", "clicky", "ga4"], unlocks: "Shows which work brings people to Legiit, so Overvoid can do more of it.", off: "No tracking is connected, so visits read as unknown, never as zero." },
  { id: "email", title: "Newsletters and return campaigns", from: ["getresponse", "activecampaign"], offer: ["getresponse", "activecampaign"], unlocks: "Brings existing customers back.", off: "No email service is connected.", writes: true },
  { id: "outreach", title: "Outreach emails", from: ["gmail"], offer: ["gmail"], unlocks: "Contacts sites, podcasts and partners, and stops when someone answers.", off: "No mailbox is connected.", writes: true },
  { id: "search", title: "Search insight", from: ["gsc", "bing"], offer: ["gsc", "bing"], unlocks: "Shows which searches lead to Legiit and which pages lose clicks.", off: "No search account is connected." },
  { id: "alerts", title: "Alerts when something stops", from: ["alerts"], offer: ["alerts"], unlocks: "You hear about a problem without opening the dashboard.", off: "Overvoid has nowhere to send an alert." },
  { id: "ads", title: "Advertising", from: ["googleads", "metaads", "microsoftads", "linkedinads", "xads", "pinterestads"], offer: ["googleads", "metaads"], unlocks: "Prepares campaigns for your approval and reports what they bring.", off: "No ad account is connected. Everything else works without ads." },
  { id: "legiit", title: "Publishing on Legiit's own pages", from: ["blog", "site", "placements", "catalog"], offer: ["blog", "site"], unlocks: "New articles, free tools and on-site messages.", off: "Legiit's developers have to build the interfaces first." },
];

export function readiness(views: IntegrationView[]): Readiness[] {
  const by = new Map(views.map((v) => [v.spec.id, v]));
  return CAPABILITIES.map((c) => {
    const vs = c.from.map((id) => by.get(id)!);
    // A connection that only reads does not make a publishing capability work.
    const state = (v: IntegrationView): ReadyState => {
      const s = stateOf(v);
      return c.writes && s === "working" && !v.capabilities.some((k) => !k.read && k.state === "ready") ? "partial" : s;
    };
    const ordered = [...vs].sort((a, b) => RANK.indexOf(state(a)) - RANK.indexOf(state(b)));
    const top = ordered[0]!;
    const best = state(top);
    const working = vs.filter((v) => state(v) === "working");
    const why = best === "working" ? `${working.map((v) => v.spec.title).join(", ")} ${working.length === 1 ? "is" : "are"} working.` : best === "credentials" || best === "developers" ? c.off : `${top.spec.title}: ${top.summary}`;
    const pending = ordered.filter((v) => state(v) !== "working" && v.next && !["not_connected", "developer"].includes(v.status)).slice(0, 1);
    const offers = c.offer.map((id) => by.get(id)!).filter((v) => state(v) !== "working" && !pending.includes(v));
    const actions = [...pending, ...offers].slice(0, best === "working" ? 2 : 3).map((v) => ({ label: v.next?.label === "Connect" || v.next?.label === "Reconnect" ? `${v.next.label} ${v.spec.title}` : v.next && v.next.label !== "Set up" ? `${v.next.label}: ${v.spec.title}` : `Set up ${v.spec.title}`, href: v.next?.href ?? `/accounts/${v.spec.id}` }));
    return { id: c.id, title: c.title, state: best, why, unlocks: c.unlocks, actions, ids: c.from };
  });
}

/** Whether Overvoid may post, message or change anything anywhere: at least one live grant with a writing operation. */
export function publishingAccounts(views: IntegrationView[]): { allowed: number; ready: number } {
  const writers = views.filter((v) => ["social", "email", "outreach", "legiit"].includes(v.spec.group));
  return {
    allowed: writers.filter((v) => v.capabilities.some((c) => !c.read && v.accounts.some((a) => a.grant?.operations.includes(c.id)))).length,
    ready: writers.filter((v) => v.capabilities.some((c) => !c.read && c.state === "ready")).length,
  };
}

export { integration };
