/**
 * A deterministic stand-in for the providers' token and read endpoints (test double at the external boundary).
 * It answers the documented request shapes with fixed fixtures, issues numbered fake tokens, rotates refresh tokens
 * where the provider does, and records every request so tests can check what was sent. It never touches a network.
 */
import type { Fetch } from "../../src/providers/types";

export interface Seen {
  method: string;
  url: URL;
  headers: Headers;
  form: URLSearchParams | null;
  json: unknown;
}

type Reply = { status: number; body?: unknown; raw?: string };
type Route = (r: Seen) => Reply | Promise<Reply>;

const ROTATES = new Set(["open.tiktokapis.com", "api.pinterest.com", "api.x.com", "login.microsoftonline.com"]);

export class FakeOAuth {
  seen: Seen[] = [];
  private n = 0;
  /** Access token lifetime the fake token endpoints report. */
  accessTtl = 3600;
  /** Refresh tokens currently accepted. */
  validRefresh = new Set<string>();
  /** Scopes reported as granted by endpoints that report scopes (null: report what the test sets per host). */
  grantedScopes: Record<string, string> = {};
  /** Make the next refresh calls fail this way. */
  refreshFailure: Reply | null = null;
  /** Hold every refresh call until this promise settles (to overlap concurrent jobs). */
  refreshGate: Promise<void> | null = null;
  routes = new Map<string, Route>();

  constructor() {
    this.installDefaults();
  }

  token(prefix: string): string {
    return `${prefix}-${++this.n}`;
  }

  count(method: string, hostPath: string): number {
    return this.seen.filter((s) => s.method === method && `${s.url.host}${s.url.pathname}` === hostPath).length;
  }

  fetch: Fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers as HeadersInit);
    const body = init?.body;
    const ct = headers.get("content-type") ?? "";
    const form = typeof body === "string" && ct.includes("x-www-form-urlencoded") ? new URLSearchParams(body) : null;
    const json = typeof body === "string" && ct.includes("json") ? JSON.parse(body) : null;
    const s: Seen = { method: init?.method ?? "GET", url, headers, form, json };
    this.seen.push(s);
    const route = this.routes.get(`${s.method} ${url.host}${url.pathname}`);
    if (!route) return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "content-type": "application/json" } });
    const r = await route(s);
    return new Response(r.raw ?? JSON.stringify(r.body ?? {}), { status: r.status, headers: { "content-type": "application/json" } });
  };

  private grant(s: Seen, host: string): Reply {
    const p = s.form ?? s.url.searchParams;
    const grantType = p.get("grant_type");
    const scope = this.grantedScopes[host];
    if (grantType === "refresh_token") return { status: 0 }; // handled by the caller
    const access = this.token(`${host}-access`);
    const refresh = this.token(`${host}-refresh`);
    this.validRefresh.add(refresh);
    const body: Record<string, unknown> = { access_token: access, token_type: "bearer", expires_in: this.accessTtl, refresh_token: refresh };
    if (scope !== undefined) body.scope = scope;
    if (host === "open.tiktokapis.com") Object.assign(body, { open_id: "tt-open-1", refresh_expires_in: 180 * 86400 });
    if (host === "www.linkedin.com" || host === "api.pinterest.com") body.refresh_token_expires_in = host === "www.linkedin.com" ? 365 * 86400 : 60 * 86400;
    return { status: 200, body };
  }

  private async refresh(s: Seen, host: string): Promise<Reply> {
    if (this.refreshGate) await this.refreshGate;
    if (this.refreshFailure) return this.refreshFailure;
    const p = s.form!;
    const old = p.get("refresh_token") ?? "";
    if (!this.validRefresh.has(old)) return { status: 400, body: { error: "invalid_grant", error_description: `bad token ${old}` } };
    const body: Record<string, unknown> = { access_token: this.token(`${host}-access`), token_type: "bearer", expires_in: this.accessTtl };
    if (ROTATES.has(host)) {
      this.validRefresh.delete(old);
      const next = this.token(`${host}-refresh`);
      this.validRefresh.add(next);
      body.refresh_token = next;
      if (host === "api.pinterest.com") body.refresh_token_expires_in = 60 * 86400;
      if (host === "open.tiktokapis.com") body.refresh_expires_in = 180 * 86400;
    }
    return { status: 200, body };
  }

  private installDefaults(): void {
    for (const [host, path] of [
      ["oauth2.googleapis.com", "/token"], ["api.x.com", "/2/oauth2/token"], ["www.linkedin.com", "/oauth/v2/accessToken"],
      ["open.tiktokapis.com", "/v2/oauth/token/"], ["api.pinterest.com", "/v5/oauth/token"], ["login.microsoftonline.com", "/common/oauth2/v2.0/token"],
    ] as const) {
      this.routes.set(`POST ${host}${path}`, (s) => (s.form?.get("grant_type") === "refresh_token" ? this.refresh(s, host) : this.grant(s, host)));
    }
    // Meta: GET code exchange (short-lived), then fb_exchange_token (long-lived, about 60 days).
    this.routes.set("GET graph.facebook.com/v27.0/oauth/access_token", (s) => {
      const q = s.url.searchParams;
      if (q.get("grant_type") === "fb_exchange_token") return { status: 200, body: { access_token: this.token("meta-long"), token_type: "bearer", expires_in: 60 * 86400 } };
      if (q.get("code") === "bad") return { status: 400, body: { error: { message: "Invalid verification code format.", type: "OAuthException", code: 100 } } };
      return { status: 200, body: { access_token: this.token("meta-short"), token_type: "bearer", expires_in: 3600 } };
    });
    this.routes.set("GET graph.facebook.com/v27.0/me", () => ({ status: 200, body: { id: "meta-user-1", name: "Legiit Ops" } }));
    this.routes.set("GET graph.facebook.com/v27.0/me/accounts", (s) => {
      const fields = s.url.searchParams.get("fields") ?? "";
      if (s.url.searchParams.get("after") === "p2") return { status: 200, body: { data: [{ id: "page-2", name: "Legiit Deals", access_token: "page-token-2", tasks: ["CREATE_CONTENT"] }] } };
      const data = [
        { id: "page-1", name: "Legiit", access_token: "page-token-1", tasks: ["CREATE_CONTENT", "MODERATE"] },
        { id: "page-ss", name: "Superstar SEO", access_token: "page-token-ss", tasks: ["CREATE_CONTENT"] },
      ].map((p) => (fields.includes("access_token") ? p : { id: p.id, name: p.name, tasks: p.tasks }));
      return { status: 200, body: { data, paging: { next: "https://graph.facebook.com/v27.0/me/accounts?after=p2" } } };
    });
    this.routes.set("GET graph.facebook.com/v27.0/me/assigned_instagram_accounts", () => ({ status: 200, body: { data: [{ id: "17841400000000001", username: "legiit" }] } }));
    this.routes.set("GET graph.facebook.com/v27.0/me/adaccounts", () => ({ status: 200, body: { data: [{ id: "act_123", account_id: "123", name: "Legiit Ads", currency: "USD", account_status: 1 }] } }));
    // Threads: POST code exchange (user_id is a JSON number too large for a double), then the long-lived exchange.
    this.routes.set("POST graph.threads.com/oauth/access_token", () => ({ status: 200, raw: `{"access_token":"${this.token("threads-short")}","user_id":17841400000000001234}` }));
    this.routes.set("GET graph.threads.com/access_token", () => ({ status: 200, body: { access_token: this.token("threads-long"), token_type: "bearer", expires_in: 60 * 86400 } }));
    this.routes.set("GET graph.threads.com/refresh_access_token", async () => {
      if (this.refreshGate) await this.refreshGate;
      if (this.refreshFailure) return this.refreshFailure;
      return { status: 200, body: { access_token: this.token("threads-long"), token_type: "bearer", expires_in: 60 * 86400 } };
    });
    this.routes.set("GET graph.threads.com/v1.0/me", () => ({ status: 200, raw: `{"id":"17841400000000001234","username":"legiit"}` }));
    // Google reads.
    this.routes.set("GET youtube.googleapis.com/youtube/v3/channels", () => ({ status: 200, body: { items: [{ id: "UC-legiit", snippet: { title: "Legiit" } }] } }));
    this.routes.set("GET www.googleapis.com/webmasters/v3/sites", () => ({ status: 200, body: { siteEntry: [{ siteUrl: "sc-domain:legiit.com", permissionLevel: "siteOwner" }, { siteUrl: "https://other.example/", permissionLevel: "siteUnverifiedUser" }, { siteUrl: "https://superstarseo.com/", permissionLevel: "siteOwner" }] } }));
    this.routes.set("GET analyticsadmin.googleapis.com/v1beta/accountSummaries", (s) =>
      s.url.searchParams.get("pageToken") === "n2"
        ? { status: 200, body: { accountSummaries: [{ account: "accounts/2", displayName: "Other", propertySummaries: [{ property: "properties/222", displayName: "Leads site" }] }] } }
        : { status: 200, body: { accountSummaries: [{ account: "accounts/1", displayName: "Legiit", propertySummaries: [{ property: "properties/111", displayName: "legiit.com" }] }], nextPageToken: "n2" } },
    );
    this.routes.set("GET googleads.googleapis.com/v26/customers:listAccessibleCustomers", () => ({ status: 200, body: { resourceNames: ["customers/1234567890"] } }));
    this.routes.set("GET gmail.googleapis.com/gmail/v1/users/me/profile", () => ({ status: 200, body: { emailAddress: "outreach@legiit.example" } }));
    // X, LinkedIn, Pinterest, Microsoft reads.
    this.routes.set("GET api.x.com/2/users/me", () => ({ status: 200, body: { data: { id: "x-user-1", username: "legiit", name: "Legiit" } } }));
    this.routes.set("GET ads-api.x.com/12/accounts", () => ({ status: 200, body: { data: [{ id: "18ce54d4x5t", name: "Legiit X Ads" }] } }));
    this.routes.set("GET api.linkedin.com/rest/organizationAcls", () => ({ status: 200, body: { elements: [{ organization: "urn:li:organization:5590506", role: "ADMINISTRATOR" }], paging: { start: 0, count: 10, total: 1 } } }));
    this.routes.set("GET api.linkedin.com/rest/adAccountUsers", () => ({ status: 200, body: { elements: [{ account: "urn:li:sponsoredAccount:507404993", role: "ACCOUNT_MANAGER" }] } }));
    this.routes.set("GET api.pinterest.com/v5/user_account", () => ({ status: 200, body: { id: "pin-user-1", username: "legiit", business_name: "Legiit" } }));
    this.routes.set("GET api.pinterest.com/v5/ad_accounts", () => ({ status: 200, body: { items: [{ id: "549755885175", name: "Legiit Pins", currency: "USD" }] } }));
    this.routes.set("POST clientcenter.api.bingads.microsoft.com/CustomerManagement/v13/User/Query", (s) =>
      s.headers.get("developertoken") ? { status: 200, body: { User: { Id: 77, UserName: "ops@legiit.example" }, CustomerRoles: [{ RoleId: 41, CustomerId: 1000, AccountIds: [2000, 2001] }] } } : { status: 401, body: {} },
    );
  }
}
