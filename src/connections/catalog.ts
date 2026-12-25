/**
 * What each sign-in covers, how it authorizes and refreshes, which scopes each adapter needs, and the first-party
 * pages every endpoint and lifetime was read from (2026-12-19). Nothing here is a guess: a provider whose current
 * documentation could not be read is listed in UNVERIFIED and has no flow, so its accounts resolve to no credential.
 *
 * Scopes are only those the adapters' operations need (each adapter's restriction text names them), plus the one
 * read a sign-in needs to identify the asset it reaches where the adapter scopes do not cover it.
 */
import type { SourceRef } from "../core/types";

const READ = "2026-12-19";
const src = (url: string, title: string, applicability: string): SourceRef => ({ url, title, readAt: READ, applicability });

export const SIGN_IN_IDS = ["google", "meta", "threads", "x", "linkedin", "tiktok", "pinterest", "microsoft"] as const;
export type SignInId = (typeof SIGN_IN_IDS)[number];

export const IDENTITIES = ["legiit", "chris_personal"] as const;
export type IdentityId = (typeof IDENTITIES)[number];

/**
 * How a sign-in keeps working:
 * - refresh_token: a refresh token gets new access tokens (OAuth 2.0 refresh grant).
 * - threads_self: the long-lived token refreshes itself (at least 24 hours old, not expired).
 * - none: no refresh API; the person reconnects before the token's end.
 */
export type RefreshKind = "refresh_token" | "threads_self" | "none";

export interface SignInSpec {
  id: SignInId;
  title: string;
  /** OV_OAUTH_<envKey>_CLIENT_ID / _CLIENT_SECRET */
  envKey: string;
  authorizeUrl: string;
  tokenUrl: string;
  pkce: boolean;
  /** How the client authenticates at the token endpoint. */
  clientAuth: "body" | "basic" | "query";
  clientIdParam: "client_id" | "client_key";
  scopeSeparator: " " | ",";
  /** Fixed authorize parameters the documentation requires for this flow. */
  authorizeParams: Record<string, string>;
  refresh: RefreshKind;
  /** A refresh also renews the date after which the authorization cannot be renewed (so the expiry watch refreshes
   * ahead of it instead of asking for a reconnect). */
  refreshExtendsHardExpiry: boolean;
  /** Scopes (or Meta permissions) each adapter needs. */
  products: Record<string, string[]>;
  /** Scopes always requested with this sign-in (a refresh token, identifying the account). */
  baseScopes: string[];
  sources: SourceRef[];
}

const G = "https://www.googleapis.com/auth";

export const SIGN_INS: Record<SignInId, SignInSpec> = {
  google: {
    id: "google", title: "Google", envKey: "GOOGLE",
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    pkce: true, clientAuth: "body", clientIdParam: "client_id", scopeSeparator: " ",
    // access_type=offline returns a refresh token; prompt=consent returns it again on a reconnect.
    authorizeParams: { access_type: "offline", prompt: "consent" },
    refresh: "refresh_token", refreshExtendsHardExpiry: false,
    products: {
      youtube: [`${G}/youtube.readonly`, `${G}/yt-analytics.readonly`, `${G}/youtube.force-ssl`, `${G}/youtube.upload`],
      gsc: [`${G}/webmasters.readonly`],
      ga4: [`${G}/analytics.readonly`],
      googleads: [`${G}/adwords`],
      gmail: [`${G}/gmail.send`, `${G}/gmail.readonly`],
    },
    baseScopes: [],
    sources: [
      src("https://developers.google.com/identity/protocols/oauth2/web-server", "Using OAuth 2.0 for Web Server Applications", "authorize and token endpoints, access_type=offline, prompt=consent, refresh grant, token response fields including refresh_token_expires_in, revoke endpoint"),
      src("https://developers.google.com/identity/protocols/oauth2/native-app", "OAuth 2.0 for iOS & Desktop Apps", "code_challenge / code_challenge_method=S256 on the same authorize endpoint and code_verifier at the token endpoint"),
      src("https://developers.google.com/youtube/v3/docs/channels/list", "YouTube Data API: Channels: list", "discovery: channels?part=snippet&mine=true"),
      src("https://developers.google.com/webmaster-tools/v1/sites/list", "Search Console API: Sites: list", "discovery: GET webmasters/v3/sites with webmasters.readonly"),
      src("https://developers.google.com/analytics/devguides/config/admin/v1/rest/v1beta/accountSummaries/list", "Analytics Admin API: accountSummaries.list", "discovery: GA4 properties with analytics.readonly"),
      src("https://developers.google.com/google-ads/api/docs/account-management/listing-accounts", "Google Ads API: Listing accessible accounts", "discovery: customers:listAccessibleCustomers (ignores login-customer-id)"),
      src("https://developers.google.com/workspace/gmail/api/reference/rest/v1/users/getProfile", "Gmail API: users.getProfile", "discovery: the mailbox address"),
    ],
  },
  meta: {
    id: "meta", title: "Meta (Facebook Login for Business)", envKey: "META",
    authorizeUrl: "https://www.facebook.com/v27.0/dialog/oauth",
    tokenUrl: "https://graph.facebook.com/v27.0/oauth/access_token",
    // The Login for Business configuration (config_id) carries the permissions; no PKCE is documented.
    pkce: false, clientAuth: "query", clientIdParam: "client_id", scopeSeparator: ",",
    authorizeParams: {},
    refresh: "none", refreshExtendsHardExpiry: false,
    products: {
      facebook: ["pages_show_list", "pages_manage_posts", "pages_read_engagement", "pages_manage_engagement", "pages_read_user_engagement", "read_insights"],
      instagram: ["instagram_basic", "instagram_content_publish", "instagram_manage_comments", "instagram_manage_insights", "pages_read_engagement"],
      metaads: ["ads_management", "ads_read"],
    },
    baseScopes: [],
    sources: [
      src("https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow", "Manually Build a Login Flow", "login dialog (client_id, redirect_uri, state, response_type=code) and code exchange at oauth/access_token"),
      src("https://developers.facebook.com/docs/facebook-login/facebook-login-for-business", "Facebook Login for Business", "config_id replaces scope; business integration system user tokens default to never expire"),
      src("https://developers.facebook.com/docs/facebook-login/guides/access-tokens", "Access Tokens", "short-lived user tokens last one to two hours; app access token may be passed as app_id|app_secret"),
      src("https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived", "Long-Lived Access Tokens", "fb_exchange_token gives about 60 days, no refresh API; Page tokens from /{user-id}/accounts; Page tokens from a long-lived user token do not expire"),
      src("https://developers.facebook.com/docs/pages-api/getting-started", "Pages API: Getting started", "Page access tokens and tasks (CREATE_CONTENT to publish)"),
      src("https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started", "Instagram API with unified login: Get started", "discovery: /me/assigned_instagram_accounts?fields=id,username with instagram_basic"),
      src("https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference", "Marketing API reference: User adaccounts edge", "discovery: /me/adaccounts"),
      src("https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account.md", "Marketing API: Ad Account", "ad account fields id (act_…), account_id, name, currency, account_status"),
    ],
  },
  threads: {
    id: "threads", title: "Threads", envKey: "THREADS",
    authorizeUrl: "https://threads.com/oauth/authorize",
    tokenUrl: "https://graph.threads.com/oauth/access_token",
    pkce: false, clientAuth: "body", clientIdParam: "client_id", scopeSeparator: ",",
    authorizeParams: {},
    refresh: "threads_self", refreshExtendsHardExpiry: true,
    products: {
      threads: ["threads_basic", "threads_content_publish", "threads_manage_replies", "threads_read_replies", "threads_manage_insights", "threads_keyword_search"],
    },
    baseScopes: [],
    sources: [
      src("https://developers.facebook.com/documentation/threads/get-started/get-access-tokens-and-permissions.md", "Threads: Get access tokens and permissions", "authorize URL, comma-separated scope, codes valid one hour and single use, POST code exchange returning user_id"),
      src("https://developers.facebook.com/documentation/threads/get-started/long-lived-tokens.md", "Threads: Long-lived tokens", "th_exchange_token (60 days); th_refresh_token for tokens at least 24 hours old and unexpired"),
      src("https://developers.facebook.com/documentation/threads/threads-profiles.md", "Threads: Profiles", "discovery: /me?fields=id,username"),
      src("https://developers.facebook.com/documentation/threads/keyword-search.md", "Threads: Keyword search", "threads_keyword_search for the keyword search endpoint"),
    ],
  },
  x: {
    id: "x", title: "X", envKey: "X",
    authorizeUrl: "https://x.com/i/oauth2/authorize",
    tokenUrl: "https://api.x.com/2/oauth2/token",
    pkce: true, clientAuth: "basic", clientIdParam: "client_id", scopeSeparator: " ",
    authorizeParams: {},
    refresh: "refresh_token", refreshExtendsHardExpiry: false,
    products: {
      x: ["tweet.read", "tweet.write", "users.read"],
      xads: ["ads.read"],
    },
    // offline.access issues a refresh token; users.read and tweet.read identify the account (GET /2/users/me).
    baseScopes: ["offline.access", "users.read", "tweet.read"],
    sources: [
      src("https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code", "X: OAuth 2.0 Authorization Code Flow with PKCE", "authorize URL, PKCE S256, two-hour access tokens, offline.access for a refresh token"),
      src("https://docs.x.com/fundamentals/authentication/oauth-2-0/user-access-token", "X: How to connect to endpoints using OAuth 2.0", "token endpoint, Basic client authentication for confidential clients, refresh grant, revoke"),
      src("https://docs.x.com/x-api/users/get-my-user.md", "X API: Get my user", "discovery: GET /2/users/me with tweet.read and users.read"),
      src("https://docs.x.com/x-ads-api/fundamentals/making-authenticated-requests.md", "X Ads API: Making authenticated requests", "ads.read / ads.write scopes; OAuth 1.0a disabled for new apps"),
      src("https://docs.x.com/x-ads-api/campaign-management/reference.md", "X Ads API: Accounts", "discovery: GET /12/accounts"),
    ],
  },
  linkedin: {
    id: "linkedin", title: "LinkedIn", envKey: "LINKEDIN",
    authorizeUrl: "https://www.linkedin.com/oauth/v2/authorization",
    tokenUrl: "https://www.linkedin.com/oauth/v2/accessToken",
    pkce: false, clientAuth: "body", clientIdParam: "client_id", scopeSeparator: " ",
    authorizeParams: {},
    refresh: "refresh_token", refreshExtendsHardExpiry: false,
    products: {
      linkedin: ["w_organization_social", "w_organization_social_feed", "r_organization_social", "r_organization_social_feed", "rw_organization_admin"],
      linkedinads: ["r_ads", "r_ads_reporting"],
    },
    baseScopes: [],
    sources: [
      src("https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow", "LinkedIn: Authorization Code Flow", "authorize and accessToken endpoints, space-separated scope, 30-minute codes, 60-day access tokens"),
      src("https://learn.microsoft.com/en-us/linkedin/shared/authentication/programmatic-refresh-tokens", "LinkedIn: Programmatic refresh tokens", "refresh grant; refresh token TTL fixed at 365 days and not extended by refreshing"),
      src("https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-access-control-by-role", "LinkedIn: Organization Access Control", "discovery: organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED"),
      src("https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/account-structure/create-and-manage-account-users", "LinkedIn: Ad Account Users", "discovery: adAccountUsers?q=authenticatedUser with r_ads"),
    ],
  },
  tiktok: {
    id: "tiktok", title: "TikTok (Login Kit)", envKey: "TIKTOK",
    authorizeUrl: "https://www.tiktok.com/v2/auth/authorize/",
    tokenUrl: "https://open.tiktokapis.com/v2/oauth/token/",
    // code_verifier is documented for mobile and desktop apps only; the web flow has none.
    pkce: false, clientAuth: "body", clientIdParam: "client_key", scopeSeparator: ",",
    authorizeParams: {},
    refresh: "refresh_token", refreshExtendsHardExpiry: false,
    products: { tiktok: ["video.publish", "video.list"] },
    baseScopes: [],
    sources: [
      src("https://developers.tiktok.com/doc/login-kit-web", "TikTok Login Kit for Web", "authorize URL with client_key, comma-separated scope, state, response_type=code"),
      src("https://developers.tiktok.com/docs/en/oauth-get-a-user-access-token", "TikTok: Get a user access token", "token endpoint; code_verifier only for mobile and desktop; response with open_id, two-hour access token, refresh_expires_in"),
      src("https://developers.tiktok.com/docs/en/oauth-refresh-a-user-access-token", "TikTok: Refresh a user access token", "refresh grant; the returned refresh token replaces the old one"),
      src("https://developers.tiktok.com/doc/oauth-user-access-token-management", "TikTok: Manage user access tokens", "lifetimes overview"),
    ],
  },
  pinterest: {
    id: "pinterest", title: "Pinterest", envKey: "PINTEREST",
    authorizeUrl: "https://www.pinterest.com/oauth/",
    tokenUrl: "https://api.pinterest.com/v5/oauth/token",
    pkce: false, clientAuth: "basic", clientIdParam: "client_id", scopeSeparator: ",",
    authorizeParams: {},
    refresh: "refresh_token", refreshExtendsHardExpiry: true,
    products: {
      pinterest: ["boards:read", "boards:write", "pins:read", "pins:write"],
      pinterestads: ["ads:read"],
    },
    // user_accounts:read identifies the account (GET /v5/user_account).
    baseScopes: ["user_accounts:read"],
    sources: [
      src("https://developers.pinterest.com/docs/getting-started/set-up-authentication-and-authorization/", "Pinterest: Set up authentication and authorization", "authorize URL, scopes separated by spaces or commas, Basic client authentication, code and refresh grants, continuous refresh tokens renewed on each refresh (60 days)"),
      src("https://raw.githubusercontent.com/pinterest/api-description/HEAD/v5/openapi.json", "Pinterest API v5 OpenAPI 5.32.0", "discovery: GET /user_account (user_accounts:read) and GET /ad_accounts (ads:read)"),
    ],
  },
  microsoft: {
    id: "microsoft", title: "Microsoft Advertising", envKey: "MICROSOFT",
    authorizeUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    pkce: true, clientAuth: "body", clientIdParam: "client_id", scopeSeparator: " ",
    authorizeParams: { response_mode: "query" },
    refresh: "refresh_token", refreshExtendsHardExpiry: false,
    products: { microsoftads: ["https://ads.microsoft.com/msads.manage"] },
    baseScopes: ["offline_access"],
    sources: [
      src("https://learn.microsoft.com/en-us/advertising/guides/authentication-oauth-consent", "Microsoft Advertising: Request user consent", "authorize URL, msads.manage and offline_access, response_mode=query, PKCE S256 recommended for all apps"),
      src("https://learn.microsoft.com/en-us/advertising/guides/authentication-oauth-get-tokens", "Microsoft Advertising: Get access and refresh tokens", "token endpoint, refresh grant with scope, replace the refresh token when a new one is returned"),
      src("https://learn.microsoft.com/en-us/advertising/customer-management-service/getuser", "Customer Management: GetUser", "discovery: POST CustomerManagement/v13/User/Query returning CustomerRoles with AccountIds"),
    ],
  },
};

/** Adapter id → the sign-in that covers it. */
export const PRODUCT_SIGN_IN: Record<string, SignInId> = Object.fromEntries(
  SIGN_IN_IDS.flatMap((id) => Object.keys(SIGN_INS[id].products).map((p) => [p, id] as const)),
);

/** Adapter id → its channel (the same value its operations declare; checked against the adapters by a unit test). */
export const PRODUCT_CHANNEL: Record<string, string> = {
  youtube: "youtube", gsc: "analytics", ga4: "analytics", googleads: "google_ads", gmail: "outreach",
  facebook: "facebook", instagram: "instagram", metaads: "meta_ads", threads: "threads", x: "x", xads: "x_ads",
  linkedin: "linkedin", linkedinads: "linkedin_ads", tiktok: "tiktok", pinterest: "pinterest", pinterestads: "pinterest_ads",
  microsoftads: "microsoft_ads",
  bing: "analytics", clicky: "analytics", matomo: "analytics", discourse: "forum", getresponse: "email", activecampaign: "email", bluesky: "bluesky",
  blog: "legiit_blog", catalog: "legiit_destinations", ai_answers: "ai_search", site: "overvoid_site", placements: "push",
};

/**
 * Providers authorized by a key a person pastes (an API key, app password or token). `externalId` says what the
 * account's external id is for that adapter; `meta` lists non-secret fields entered with the key.
 */
export const API_KEY_PROVIDERS: Record<string, { title: string; secret: string; externalId: string; meta?: Record<string, string> }> = {
  bing: { title: "Bing Webmaster Tools", secret: "API key (sent as the apikey parameter)", externalId: "site URL" },
  clicky: { title: "Clicky", secret: "site key (sitekey)", externalId: "site_id" },
  matomo: { title: "Matomo", secret: "auth token (sent only in the body of a POST request)", externalId: "site ID (idSite)" },
  discourse: { title: "Discourse forum", secret: "API key (Api-Key header)", externalId: "username sent as Api-Username" },
  getresponse: { title: "GetResponse", secret: "API key (X-Auth-Token: api-key …)", externalId: "account label", meta: { x_domain: "GetResponse MAX domain (X-Domain header), if the account is on MAX" } },
  activecampaign: { title: "ActiveCampaign", secret: "API token (Api-Token header)", externalId: "account label" },
  bluesky: { title: "Bluesky", secret: "app password (exchanged for a session token per call)", externalId: "handle or DID" },
  blog: { title: "Legiit blog API", secret: "bearer token for the blog API contract", externalId: "blog label" },
  catalog: { title: "Legiit catalog feed", secret: "bearer token scoped catalog:read for the catalog feed contract (docs/contracts/catalog-feed.md)", externalId: "catalog label" },
  placements: { title: "Legiit push and on-site placements", secret: "bearer token with the scopes push:send, push:read, placements:write and placements:read for the placements contract (docs/contracts/placements-api.md)", externalId: "interface label" },
  // Overvoid's own site API (docs/contracts/site-api.md): the key is generated by the person (at least 32 random
  // characters) and stored once; the adapter sends it and the site API accepts exactly the stored key.
  site: { title: "Overvoid marketing site API", secret: "a key of at least 32 random characters, stored once: the site API accepts exactly this key", externalId: "site label" },
  ai_answers: { title: "AI answer engine", secret: "the answer engine's API key", externalId: "surface name" },
};

/** Application-level keys (no identity). `derived` keys can also come from the configured OAuth client. */
export const APP_KEYS: Record<string, { title: string; usedBy: string; derivedFrom?: SignInId }> = {
  "app:x": { title: "X app-only bearer token", usedBy: "x (the signed-out check that each post is public, and public search and lookups without an account)" },
  "app:facebook": { title: "Meta app access token", usedBy: "facebook (public Page reads)", derivedFrom: "meta" },
  "app:youtube": { title: "YouTube Data API key", usedBy: "youtube (public search and video reads)" },
  "app:googleads": { title: "Google Ads developer token (optional; Google ignores the header since September 2026)", usedBy: "googleads" },
  "app:microsoftads": { title: "Microsoft Advertising developer token", usedBy: "microsoftads (DeveloperToken header) and Microsoft discovery" },
  "ai:openai": { title: "OpenAI API key", usedBy: "ai_answers (surface openai, without an account)" },
  "ai:anthropic": { title: "Anthropic API key", usedBy: "ai_answers (surface anthropic, without an account)" },
  "ai:perplexity": { title: "Perplexity API key", usedBy: "ai_answers (surface perplexity, without an account)" },
};

/** No flow and no stored key: their current first-party documentation could not be read during the build. */
export const UNVERIFIED: Record<string, string> = {
  reddit: "Reddit's current OAuth documentation (www.reddit.com/dev/api, the Data API wiki) could not be read from the build environment; only the archived 2016 wiki was readable, which is not a basis for an implementation.",
  redditads: "Reddit Ads authorization documentation (ads-api.reddit.com) could not be read from the build environment.",
  tiktokads: "The TikTok API for Business token endpoints are documented in TikTok's own SDK docs, but the advertiser authorization URL is only on a JavaScript-rendered portal that could not be read; no first-party source for it was found.",
  "app:reddit": "Reddit app-only tokens: see reddit.",
};

/** Products needing no credential at all. */
export const NO_CREDENTIAL = ["legiit", "web", "rss"] as const;

/** Every scope a request for these products asks for (base scopes first, no duplicates). */
export function scopesFor(signIn: SignInSpec, products: readonly string[]): string[] {
  return [...new Set([...signIn.baseScopes, ...products.flatMap((p) => signIn.products[p] ?? [])])];
}

/** Products whose scopes the provider reported as granted. A provider that does not report scopes grants what was asked. */
export function grantedProducts(signIn: SignInSpec, requested: readonly string[], granted: readonly string[] | null): string[] {
  if (!granted) return [...requested];
  const g = new Set(granted);
  return requested.filter((p) => (signIn.products[p] ?? []).every((s) => g.has(s)));
}

/** Owner decision 7: the excluded brand is matched in one place (core/policy/exclusions.ts). */
export { namesExcludedBrand } from "../core/policy/exclusions";

export const isSignIn = (v: string): v is SignInId => (SIGN_IN_IDS as readonly string[]).includes(v);
export const isIdentity = (v: string): v is IdentityId => (IDENTITIES as readonly string[]).includes(v);

export const VAULT_SOURCE = src("https://supabase.com/docs/guides/database/vault", "Supabase Vault", "vault.create_secret, vault.update_secret, vault.decrypted_secrets, delete from vault.secrets");
