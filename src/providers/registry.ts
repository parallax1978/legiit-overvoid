/**
 * Every provider adapter the app ships, and the production base URL for each host key. Business logic never
 * names a provider: the engine looks operations up here by id.
 *
 * Base URLs are the documented production hosts, read with each adapter (sources in each provider's index.ts).
 * Three kinds of host need configuration instead of a default, and stay unresolved (the operation fails closed
 * with a concrete fix) until it is set through OV_HOST_<KEY>:
 * - per-account hosts whose documented form contains a placeholder (ActiveCampaign's account URL);
 * - Legiit-side contracts that Legiit's developers have not implemented yet (the blog API in
 *   docs/contracts/blog-api.md, the catalog feed in docs/contracts/catalog-feed.md and push and on-site placements in
 *   docs/contracts/placements-api.md are Overvoid's proposals, not existing endpoints);
 * - the site API this deployment serves itself (docs/contracts/site-api.md), derived from OV_PUBLIC_URL;
 * - any host the owner moves (a Bluesky account on its own PDS).
 * Emulator hosts are refused in production and real hosts elsewhere (src/core/policy/engine.ts).
 */
import type { ProviderAdapter, ProviderContext, Fetch } from "./types";
import { activecampaignAdapter, HOSTS as ACTIVECAMPAIGN } from "./activecampaign";
import { aiAnswersAdapter, HOSTS as AI_ANSWERS } from "./ai-answers";
import { bingAdapter, HOSTS as BING } from "./bing";
import { blogAdapter } from "./blog";
import { blueskyAdapter, HOSTS as BLUESKY } from "./bluesky";
import { catalogAdapter } from "./catalog";
import { clickyAdapter, HOSTS as CLICKY } from "./clicky";
import { discourseAdapter, HOSTS as DISCOURSE } from "./discourse";
import { facebookAdapter, HOSTS as FACEBOOK } from "./facebook";
import { ga4Adapter, HOSTS as GA4 } from "./ga4";
import { getresponseAdapter, HOSTS as GETRESPONSE } from "./getresponse";
import { gmailAdapter, HOSTS as GMAIL } from "./gmail";
import { googleAdsAdapter, HOSTS as GOOGLE_ADS } from "./googleads";
import { gscAdapter, HOSTS as GSC } from "./gsc";
import { instagramAdapter, HOSTS as INSTAGRAM } from "./instagram";
import { legiitAdapter, HOSTS as LEGIIT } from "./legiit";
import { linkedinAdapter, HOSTS as LINKEDIN } from "./linkedin";
import { linkedinadsAdapter, HOSTS as LINKEDIN_ADS } from "./linkedinads";
import { matomoAdapter, HOSTS as MATOMO, MATOMO_HOSTNAME } from "./matomo";
import { metaAdsAdapter, HOSTS as META_ADS } from "./metaads";
import { microsoftadsAdapter, HOSTS as MICROSOFT_ADS } from "./microsoftads";
import { pinterestAdapter, HOSTS as PINTEREST } from "./pinterest";
import { placementsAdapter } from "./placements";
import { pinterestadsAdapter, HOSTS as PINTEREST_ADS } from "./pinterestads";
import { redditAdapter, HOSTS as REDDIT } from "./reddit";
import { redditadsAdapter, HOSTS as REDDIT_ADS } from "./redditads";
import { rssAdapter } from "./rss";
import { siteAdapter } from "./site";
import { threadsAdapter, HOSTS as THREADS } from "./threads";
import { tiktokAdapter, HOSTS as TIKTOK } from "./tiktok";
import { tiktokadsAdapter, HOSTS as TIKTOK_ADS } from "./tiktokads";
import { webAdapter } from "./web";
import { xAdapter } from "./x";
import { xadsAdapter, HOSTS as X_ADS } from "./xads";
import { youtubeAdapter, HOSTS as YOUTUBE } from "./youtube";

export const ADAPTERS: ProviderAdapter[] = [
  legiitAdapter, blogAdapter, catalogAdapter, siteAdapter, webAdapter, rssAdapter, discourseAdapter,
  matomoAdapter, ga4Adapter, gscAdapter, bingAdapter, clickyAdapter, aiAnswersAdapter,
  youtubeAdapter, xAdapter, facebookAdapter, instagramAdapter, threadsAdapter, linkedinAdapter, blueskyAdapter,
  tiktokAdapter, pinterestAdapter, redditAdapter,
  getresponseAdapter, activecampaignAdapter, gmailAdapter, placementsAdapter,
  googleAdsAdapter, metaAdsAdapter, microsoftadsAdapter, linkedinadsAdapter, xadsAdapter, tiktokadsAdapter, redditadsAdapter, pinterestadsAdapter,
];

/** X API v2: every operation's documented endpoint is under https://api.x.com (src/providers/x/adapter.ts). */
const X = { x: "https://api.x.com" };

/** Host keys with no usable default: they must be configured before their operations can run. */
export const CONFIGURED_HOSTS: Record<string, string> = {
  activecampaign: "the account's own API URL from ActiveCampaign Settings > Developer (https://<account>.api-us1.com)",
  blog: "the base URL of Legiit's implementation of docs/contracts/blog-api.md, once it exists",
  catalog: "the base URL of Legiit's implementation of docs/contracts/catalog-feed.md, once it exists",
  placements: "the base URL of Legiit's implementation of docs/contracts/placements-api.md, once it exists",
  site: "this deployment's own site API, <OV_PUBLIC_URL>/api/site/v1 (docs/contracts/site-api.md); it is derived from OV_PUBLIC_URL when that is set",
};

/** Hosts this deployment serves itself: their base URL follows from its public address. */
const DERIVED: Record<string, (env: Record<string, string | undefined>) => string | null> = {
  site: (env) => {
    const pub = (env.OV_PUBLIC_URL ?? "").trim();
    if (!pub) return null;
    try {
      const u = new URL(pub);
      return u.protocol === "https:" ? `${u.origin}/api/site/v1` : null;
    } catch {
      return null;
    }
  },
};

const DOCUMENTED: Record<string, string> = {
  ...ACTIVECAMPAIGN, ...AI_ANSWERS, ...BING, ...BLUESKY, ...CLICKY, ...DISCOURSE, ...FACEBOOK, ...GA4, ...GETRESPONSE, ...GMAIL,
  ...GOOGLE_ADS, ...GSC, ...INSTAGRAM, ...LEGIIT, ...LINKEDIN, ...LINKEDIN_ADS, ...MATOMO, ...META_ADS, ...MICROSOFT_ADS, ...PINTEREST,
  ...PINTEREST_ADS, ...REDDIT, ...REDDIT_ADS, ...THREADS, ...TIKTOK, ...TIKTOK_ADS, ...X, ...X_ADS, ...YOUTUBE,
};
const DEFAULTS: Record<string, string> = Object.fromEntries(Object.entries(DOCUMENTED).filter(([k, v]) => !(k in CONFIGURED_HOSTS) && !v.includes("{")));

/** Every OV_HOST_<KEY> setting the app reads: one per provider host key (the deploy's runtime allowlist, D-052). */
export function hostSettingNames(): string[] {
  return [...new Set([...Object.keys(DOCUMENTED), ...Object.keys(CONFIGURED_HOSTS)])].map((k) => `OV_HOST_${envKey(k)}`).sort();
}

export class HostNotConfigured extends Error {
  constructor(readonly hostKey: string, reason?: string) {
    super(reason ? `host "${hostKey}" is not configured: ${reason}` : `host "${hostKey}" is not configured: set OV_HOST_${envKey(hostKey)} to ${CONFIGURED_HOSTS[hostKey] ?? "its documented base URL"}`);
  }
}

const envKey = (hostKey: string) => hostKey.replace(/[^a-z0-9]/gi, "_").toUpperCase();

/** Hosts that are production Legiit itself, never a target outside production (the brief: leave legiit.com untouched). */
const LEGIIT_DOMAINS = ["legiit.com", "legiitleads.com"];
/** Host keys whose production address is fixed: Legiit's own Matomo installation (owner instruction, 2026-12-25). */
const PINNED: Record<string, string> = { matomo: MATOMO_HOSTNAME };
const REAL_HOSTS = new Set(Object.values(DEFAULTS).map((u) => new URL(u).hostname));

/** A documented production provider host, or production Legiit. */
export function isRealHost(url: string): boolean {
  const host = new URL(url).hostname.toLowerCase();
  return REAL_HOSTS.has(host) || LEGIIT_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
}

export class RealHostOutsideProduction extends HostNotConfigured {
  constructor(hostKey: string, url: string) {
    super(hostKey, `OV_HOST_${envKey(hostKey)} names ${new URL(url).hostname}, a real provider or Legiit host: outside production every provider host is an emulator`);
  }
}

/**
 * The base URL for a host key. Production: an explicit OV_HOST_<KEY> setting, else the documented default. Anywhere
 * else (`target` "emulator", from the environment identity): only an explicit setting or this deployment's own site,
 * and never a documented provider host or production Legiit, so test content cannot reach a real target (plan
 * section 9, item 18).
 */
export function productionBaseUrl(hostKey: string, env: Record<string, string | undefined> = process.env, target: "real" | "emulator" = "real"): string {
  const set = env[`OV_HOST_${envKey(hostKey)}`];
  if (set) {
    const u = new URL(set);
    if (u.protocol !== "https:") throw new Error(`OV_HOST_${envKey(hostKey)} must be an https URL`);
    // A pinned host is the only production address its credential may be sent to, wherever the setting came from.
    if (target === "real" && PINNED[hostKey] && u.hostname.toLowerCase() !== PINNED[hostKey]) throw new HostNotConfigured(hostKey, `OV_HOST_${envKey(hostKey)} must be https://${PINNED[hostKey]}: its credential is never sent to another address`);
    if (target === "emulator" && isRealHost(set)) throw new RealHostOutsideProduction(hostKey, set);
    return set.replace(/\/+$/, "");
  }
  const derived = DERIVED[hostKey]?.(env);
  if (derived) {
    if (target === "emulator" && isRealHost(derived)) throw new RealHostOutsideProduction(hostKey, derived);
    return derived;
  }
  if (target === "emulator") throw new HostNotConfigured(hostKey, `outside production every provider host is an emulator: set OV_HOST_${envKey(hostKey)} to the emulator's https URL`);
  const d = DEFAULTS[hostKey];
  if (!d) throw new HostNotConfigured(hostKey);
  return d;
}

/** Every host key the shipped adapters use, so the deploy preflight can report the ones still unconfigured. */
export function allHostKeys(adapters: ProviderAdapter[] = ADAPTERS): string[] {
  return [...new Set(adapters.flatMap((a) => a.hostKeys))].sort();
}

export function unconfiguredHosts(env: Record<string, string | undefined> = process.env, adapters: ProviderAdapter[] = ADAPTERS, target: "real" | "emulator" = "real"): Array<{ hostKey: string; fix: string }> {
  return allHostKeys(adapters).flatMap((k) => {
    try {
      productionBaseUrl(k, env, target);
      return [];
    } catch (e) {
      return [{ hostKey: k, fix: (e as Error).message }];
    }
  });
}

/** The host keys an environment cannot use yet, for the deploy report (each operation on them reports the fix). */
export function hostIssues(env: Record<string, string | undefined>, target: "real" | "emulator"): Array<{ hostKey: string; fix: string }> {
  return unconfiguredHosts(env, ADAPTERS, target);
}

/** The production provider context: the network fetch (with the app's public-address fetcher), real hosts, and
 * credentials from the vault. */
export function productionProviderContext(input: { fetch: Fetch; credential: (accountId: string) => Promise<string | null>; now: () => Date; env?: Record<string, string | undefined>; target?: "real" | "emulator" }): ProviderContext {
  return { fetch: input.fetch, baseUrl: (k) => productionBaseUrl(k, input.env, input.target ?? "real"), credential: input.credential, now: input.now };
}
