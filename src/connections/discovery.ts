/**
 * Asset discovery after a sign-in: which channels, properties, Pages and ad accounts the authorization reaches, read
 * through the verified read endpoints listed in the catalog's sources. Results are candidates only; a person binds
 * each one to an identity (service.bindAsset). A read that fails leaves a note and the rest continues.
 *
 * Superstar SEO is never a candidate (owner decision 7).
 */
import { request, type HttpResult } from "../providers/http";
import type { Fetch, ProviderContext } from "../providers/types";
import { LINKEDIN_VERSION } from "../providers/linkedin/adapter";
import { namesExcludedBrand, type SignInId } from "./catalog";

export interface Candidate {
  provider: string;
  externalId: string;
  displayName: string;
  detail: Record<string, unknown>;
}

export interface DiscoveryResult {
  candidates: Candidate[];
  /** The provider's id for the authorizing person or system user, when a read names it. */
  externalUser: string | null;
  displayName: string | null;
  /** Reads that failed or were skipped, without response bodies. */
  notes: string[];
}

const GRAPH = "https://graph.facebook.com/v27.0";

class ReadFailed extends Error {}

function ctxFor(fetch: Fetch, now: Date): ProviderContext {
  return { fetch, baseUrl: () => "https://read.invalid", credential: async () => null, now: () => now };
}

async function read(fetch: Fetch, now: Date, url: string, opts: { token: string; query?: Record<string, string | number | undefined>; headers?: Record<string, string>; method?: "GET" | "POST"; json?: unknown }): Promise<{ body: any; text: string }> {
  const r: HttpResult = await request(ctxFor(fetch, now), { hostKey: "read", path: url, method: opts.method ?? "GET", token: opts.token, query: opts.query, headers: opts.headers, json: opts.json });
  if (r.kind !== "response") throw new ReadFailed(r.error);
  if (r.status < 200 || r.status >= 300) throw new ReadFailed(String(r.status));
  return { body: r.body, text: r.text };
}

/** Follow a provider's own `next` link only on the same origin, once per distinct link. */
function nextOn(origin: string, next: unknown, seen: Set<string>): string | null {
  if (typeof next !== "string" || !next) return null;
  try {
    if (new URL(next).origin !== origin || seen.has(next)) return null;
  } catch {
    return null;
  }
  seen.add(next);
  return next;
}

/** A Facebook Page's access token from the user's Page list (GET /me/accounts, fields id and access_token). */
export async function metaPageToken(fetch: Fetch, userToken: string, pageId: string, now: Date): Promise<string | null> {
  const seen = new Set<string>();
  let url: string | null = `${GRAPH}/me/accounts`;
  let query: Record<string, string> | undefined = { fields: "id,access_token" };
  while (url) {
    const { body } = await read(fetch, now, url, { token: userToken, query });
    const hit = ((body?.data ?? []) as any[]).find((p) => String(p?.id) === String(pageId));
    if (hit && typeof hit.access_token === "string" && hit.access_token) return hit.access_token;
    url = nextOn(new URL(GRAPH).origin, body?.paging?.next, seen);
    query = undefined;
  }
  return null;
}

async function graphList(fetch: Fetch, now: Date, token: string, path: string, fields: string): Promise<any[]> {
  const out: any[] = [];
  const seen = new Set<string>();
  let url: string | null = `${GRAPH}${path}`;
  let query: Record<string, string> | undefined = { fields };
  while (url) {
    const { body } = await read(fetch, now, url, { token, query });
    out.push(...((body?.data ?? []) as any[]));
    url = nextOn(new URL(GRAPH).origin, body?.paging?.next, seen);
    query = undefined;
  }
  return out;
}

type Reader = (x: { fetch: Fetch; now: Date; token: string; appKey(key: string): Promise<string | null>; externalUser: string | null }) => Promise<{ candidates: Candidate[]; externalUser?: string | null; displayName?: string | null; note?: string }>;

const c = (provider: string, externalId: unknown, displayName: unknown, detail: Record<string, unknown> = {}): Candidate => ({
  provider, externalId: String(externalId), displayName: String(displayName ?? externalId), detail,
});

const READERS: Record<string, Reader> = {
  youtube: async ({ fetch, now, token }) => {
    const { body } = await read(fetch, now, "https://youtube.googleapis.com/youtube/v3/channels", { token, query: { part: "snippet", mine: "true" } });
    return { candidates: ((body?.items ?? []) as any[]).map((i) => c("youtube", i.id, i.snippet?.title)) };
  },
  gsc: async ({ fetch, now, token }) => {
    const { body } = await read(fetch, now, "https://www.googleapis.com/webmasters/v3/sites", { token });
    const sites = ((body?.siteEntry ?? []) as any[]).filter((s) => s.permissionLevel !== "siteUnverifiedUser");
    return { candidates: sites.map((s) => c("gsc", s.siteUrl, s.siteUrl, { permissionLevel: s.permissionLevel })) };
  },
  ga4: async ({ fetch, now, token }) => {
    const out: Candidate[] = [];
    const tokens = new Set<string>();
    let pageToken: string | undefined;
    do {
      const { body } = await read(fetch, now, "https://analyticsadmin.googleapis.com/v1beta/accountSummaries", { token, query: { pageToken } });
      for (const a of (body?.accountSummaries ?? []) as any[]) {
        for (const p of (a.propertySummaries ?? []) as any[]) out.push(c("ga4", p.property, `${p.displayName ?? p.property} (${a.displayName ?? a.account})`, { account: a.account, propertyType: p.propertyType ?? null }));
      }
      pageToken = typeof body?.nextPageToken === "string" && body.nextPageToken && !tokens.has(body.nextPageToken) ? body.nextPageToken : undefined;
      if (pageToken) tokens.add(pageToken);
    } while (pageToken);
    return { candidates: out };
  },
  googleads: async ({ fetch, now, token, appKey }) => {
    const dev = await appKey("app:googleads");
    const { body } = await read(fetch, now, "https://googleads.googleapis.com/v26/customers:listAccessibleCustomers", { token, headers: dev ? { "developer-token": dev } : {} });
    return { candidates: ((body?.resourceNames ?? []) as string[]).map((r) => String(r).replace(/^customers\//, "")).filter((id) => /^\d+$/.test(id)).map((id) => c("googleads", id, `Google Ads customer ${id}`)) };
  },
  gmail: async ({ fetch, now, token }) => {
    const { body } = await read(fetch, now, "https://gmail.googleapis.com/gmail/v1/users/me/profile", { token });
    return body?.emailAddress ? { candidates: [c("gmail", body.emailAddress, body.emailAddress)], displayName: body.emailAddress } : { candidates: [] };
  },
  facebook: async ({ fetch, now, token }) => ({
    candidates: (await graphList(fetch, now, token, "/me/accounts", "id,name,tasks")).map((p) => c("facebook", p.id, p.name, { tasks: Array.isArray(p.tasks) ? p.tasks : [] })),
  }),
  instagram: async ({ fetch, now, token }) => ({
    candidates: (await graphList(fetch, now, token, "/me/assigned_instagram_accounts", "id,username")).map((a) => c("instagram", a.id, a.username)),
  }),
  metaads: async ({ fetch, now, token }) => ({
    candidates: (await graphList(fetch, now, token, "/me/adaccounts", "id,account_id,name,currency,account_status")).map((a) => c("metaads", a.id, a.name, { currency: a.currency ?? null, accountStatus: a.account_status ?? null })),
  }),
  threads: async ({ fetch, now, token }) => {
    const { body, text } = await read(fetch, now, "https://graph.threads.com/v1.0/me", { token, query: { fields: "id,username" } });
    const id = typeof body?.id === "string" ? body.id : /"id"\s*:\s*"?(\d+)"?/.exec(text)?.[1];
    return id ? { candidates: [c("threads", id, body?.username)], externalUser: id, displayName: body?.username ?? null } : { candidates: [] };
  },
  x: async ({ fetch, now, token }) => {
    const { body } = await read(fetch, now, "https://api.x.com/2/users/me", { token });
    const d = body?.data;
    return d?.id ? { candidates: [c("x", d.id, d.username ? `@${d.username}` : d.name)], externalUser: String(d.id), displayName: d.username ? `@${d.username}` : null } : { candidates: [] };
  },
  xads: async ({ fetch, now, token }) => {
    const out: Candidate[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const { body } = await read(fetch, now, "https://ads-api.x.com/12/accounts", { token, query: { cursor } });
      for (const a of (body?.data ?? []) as any[]) out.push(c("xads", a.id, a.name));
      cursor = typeof body?.next_cursor === "string" && body.next_cursor && !seen.has(body.next_cursor) ? body.next_cursor : undefined;
      if (cursor) seen.add(cursor);
    } while (cursor);
    return { candidates: out };
  },
  linkedin: async ({ fetch, now, token }) => {
    const out: Candidate[] = [];
    let start = 0;
    for (;;) {
      const { body } = await read(fetch, now, "https://api.linkedin.com/rest/organizationAcls", { token, query: { q: "roleAssignee", role: "ADMINISTRATOR", state: "APPROVED", start }, headers: { "linkedin-version": LINKEDIN_VERSION, "x-restli-protocol-version": "2.0.0" } });
      const els = (body?.elements ?? []) as any[];
      for (const e of els) {
        const urn = e.organization ?? e.organizationTarget;
        if (typeof urn === "string") out.push(c("linkedin", urn, urn, { role: e.role ?? null }));
      }
      const total = Number(body?.paging?.total);
      start += els.length;
      if (!els.length || !Number.isFinite(total) || start >= total) break;
    }
    return { candidates: out };
  },
  linkedinads: async ({ fetch, now, token }) => {
    const { body } = await read(fetch, now, "https://api.linkedin.com/rest/adAccountUsers", { token, query: { q: "authenticatedUser" }, headers: { "linkedin-version": LINKEDIN_VERSION, "x-restli-protocol-version": "2.0.0" } });
    const out: Candidate[] = [];
    for (const e of (body?.elements ?? []) as any[]) {
      const id = /^urn:li:sponsoredAccount:(\d+)$/.exec(String(e.account ?? ""))?.[1];
      if (id) out.push(c("linkedinads", id, `LinkedIn ad account ${id}`, { role: e.role ?? null }));
    }
    return { candidates: out };
  },
  tiktok: async ({ externalUser }) => (externalUser ? { candidates: [c("tiktok", externalUser, `TikTok account ${externalUser}`)] } : { candidates: [], note: "tiktok: the token response named no open_id" }),
  pinterest: async ({ fetch, now, token }) => {
    const { body } = await read(fetch, now, "https://api.pinterest.com/v5/user_account", { token });
    const id = body?.id ?? body?.username;
    return id ? { candidates: [c("pinterest", id, body?.business_name || body?.username || id)], externalUser: String(id), displayName: body?.username ?? null } : { candidates: [] };
  },
  pinterestads: async ({ fetch, now, token }) => {
    const out: Candidate[] = [];
    const seen = new Set<string>();
    let bookmark: string | undefined;
    do {
      const { body } = await read(fetch, now, "https://api.pinterest.com/v5/ad_accounts", { token, query: { bookmark } });
      for (const a of (body?.items ?? []) as any[]) out.push(c("pinterestads", a.id, a.name, { currency: a.currency ?? null }));
      bookmark = typeof body?.bookmark === "string" && body.bookmark && !seen.has(body.bookmark) ? body.bookmark : undefined;
      if (bookmark) seen.add(bookmark);
    } while (bookmark);
    return { candidates: out };
  },
  microsoftads: async ({ fetch, now, token, appKey }) => {
    const dev = await appKey("app:microsoftads");
    if (!dev) return { candidates: [], note: "microsoftads: discovery needs the developer token (app key app:microsoftads)" };
    const { body } = await read(fetch, now, "https://clientcenter.api.bingads.microsoft.com/CustomerManagement/v13/User/Query", { token, method: "POST", json: { UserId: null }, headers: { DeveloperToken: dev } });
    const out: Candidate[] = [];
    for (const r of (body?.CustomerRoles ?? []) as any[]) {
      for (const a of (r.AccountIds ?? []) as unknown[]) out.push(c("microsoftads", `${r.CustomerId}:${a}`, `Microsoft Advertising account ${a} (customer ${r.CustomerId})`, { roleId: r.RoleId ?? null }));
    }
    const uid = body?.User?.Id;
    return { candidates: out, externalUser: uid !== undefined && uid !== null ? String(uid) : null, displayName: body?.User?.UserName ?? null };
  },
};

/** Meta's /me names the person or system user behind the token (used to recognise a reconnect). */
async function metaMe(fetch: Fetch, now: Date, token: string): Promise<{ id: string | null; name: string | null }> {
  const { body } = await read(fetch, now, `${GRAPH}/me`, { token, query: { fields: "id,name" } });
  return { id: body?.id ? String(body.id) : null, name: body?.name ?? null };
}

export async function discover(fetch: Fetch, signIn: SignInId, products: readonly string[], token: string, opts: { now: Date; externalUser: string | null; appKey(key: string): Promise<string | null> }): Promise<DiscoveryResult> {
  const res: DiscoveryResult = { candidates: [], externalUser: opts.externalUser, displayName: null, notes: [] };
  if (signIn === "meta") {
    try {
      const me = await metaMe(fetch, opts.now, token);
      res.externalUser ??= me.id;
      res.displayName = me.name;
    } catch (e) {
      res.notes.push(`meta: identity read failed (${(e as Error).message})`);
    }
  }
  // X and Pinterest always grant the read that names the account (base scopes), even for an ads-only connection.
  const identityProduct = ({ x: "x", pinterest: "pinterest" } as Partial<Record<SignInId, string>>)[signIn];
  const reads = identityProduct && !products.includes(identityProduct) ? [identityProduct, ...products] : [...products];
  for (const p of reads) {
    const reader = READERS[p];
    if (!reader) continue;
    try {
      const r = await reader({ fetch, now: opts.now, token, appKey: opts.appKey, externalUser: res.externalUser });
      if (products.includes(p)) res.candidates.push(...r.candidates);
      if (r.externalUser) res.externalUser ??= r.externalUser;
      if (r.displayName) res.displayName ??= r.displayName;
      if (r.note) res.notes.push(r.note);
    } catch (e) {
      res.notes.push(`${p}: read failed (${e instanceof ReadFailed ? e.message : "error"})`);
    }
  }
  const before = res.candidates.length;
  res.candidates = res.candidates.filter((x) => x.externalId && !namesExcludedBrand(x.externalId, x.displayName));
  if (res.candidates.length < before) res.notes.push(`${before - res.candidates.length} asset(s) left out (excluded brand or no id)`);
  res.displayName ??= res.candidates[0]?.displayName ?? null;
  return res;
}
