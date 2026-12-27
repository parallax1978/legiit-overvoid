/**
 * Stand-in providers for the browser tests: the sign-in and read endpoints of tests/support/fake-oauth.ts, the
 * Discourse emulator, the Matomo emulator and one alert webhook, on one local port. The app under test reaches them
 * through provider-network.cjs with the providers' own addresses in the request, exactly as it would send them.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { createDiscourseEmulator, createGetResponseEmulator, createMatomoEmulator, createRouter, type GetResponseEmulator, type MatomoEmulator } from "../../packages/emulators/src";
import { FakeOAuth } from "../support/fake-oauth";

export const FORUM = "forum.example.test";
/**
 * The stand-in for Legiit's Matomo. Outside production no real Matomo address is accepted, so a test that connects
 * Matomo starts the app with OV_HOST_MATOMO set to this one (tests/browser/matomo.spec.ts).
 */
export const MATOMO = "matomo.example.test";
/** A made-up value the stand-in Matomo is told to accept. It is not a credential for anything. */
export const MATOMO_TOKEN = "made-up-matomo-token-0001";

/** The stand-in for the email provider: a test that connects it starts the app with OV_HOST_GETRESPONSE set to this. */
export const MAIL = "getresponse.example.test";
export const MAIL_KEY = "made-up-getresponse-key-0001";

export interface Providers {
  oauth: FakeOAuth;
  forum: ReturnType<typeof createDiscourseEmulator>;
  /** Legiit's site as Matomo holds it: site 1, New York time, US dollars, ecommerce on. */
  matomo: MatomoEmulator;
  /** The email provider with three lists and no contacts. */
  mail: GetResponseEmulator;
  /** Every request, in order: method, host and path. */
  seen: string[];
  /** Bodies posted to the alert webhook. */
  alerts: unknown[];
  /** The X app the stand-in knows. Any other client is refused the way X refuses one. */
  xApp: { id: string; secret: string };
  env: Record<string, string>;
  close(): Promise<void>;
}

export async function startProviders(): Promise<Providers> {
  const oauth = new FakeOAuth();
  const forum = createDiscourseEmulator({ now: () => new Date(), host: FORUM });
  forum.addCategory({ name: "General" });
  forum.addTopic({ title: "Welcome", categoryId: 1, by: "legiit_team", raw: "Hello." });
  forum.apiKeys.set("forum-key-good-0001", { username: "legiit_team", readOnly: false });
  forum.apiKeys.set("forum-key-good-0002", { username: "legiit_team", readOnly: false });
  const matomo = createMatomoEmulator({ now: () => new Date(), host: MATOMO });
  matomo.addSite({ idSite: "1", name: "Legiit", mainUrl: "https://legiit.com", timezone: "America/New_York", currency: "USD", ecommerce: true });
  matomo.addToken(MATOMO_TOKEN, ["1"]);
  const mail = createGetResponseEmulator({ now: () => new Date(), host: MAIL });
  mail.apiKeys.set(MAIL_KEY, "mail-account");
  for (const [name, campaignId] of [["Legiit customers", "CUST1"], ["Blog sign-ups", "BLOG2"], ["Old test list", "OLD3"]] as const) mail.addCampaign(name, { campaignId });
  const router = createRouter();
  for (const [name, sid] of [["Lapsed customers", "LAPSED"], ["Opened last month", "OPEN30"]] as const) mail.addSegment(name, [], sid, ["CUST1"]);
  router.register(MAIL, mail.handle);
  router.register(FORUM, forum.handle);
  router.register(MATOMO, matomo.handle);
  const seen: string[] = [];
  const alerts: unknown[] = [];
  const xApp = { id: "x-app-from-dashboard", secret: "x-secret-from-dashboard-1" };
  const token = oauth.routes.get("POST api.x.com/2/oauth2/token")!;
  oauth.grantedScopes["api.x.com"] = "tweet.read tweet.write users.read media.write offline.access";
  oauth.routes.set("POST api.x.com/2/oauth2/token", (s) => {
    const [id, secret] = Buffer.from((s.headers.get("authorization") ?? "").replace(/^Basic /, ""), "base64").toString().split(":").map(decodeURIComponent);
    if (id !== xApp.id || secret !== xApp.secret) return { status: 401, body: { error: "unauthorized_client", error_description: "Missing valid authorization header" } };
    if (s.form?.get("grant_type") === "authorization_code" && s.form.get("code") !== "allowed") return { status: 400, body: { error: "invalid_request", error_description: "Value passed for the authorization code was invalid." } };
    return token(s);
  });

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const host = req.headers.host ?? "";
      const url = `https://${host}${req.url}`;
      const body = Buffer.concat(chunks).toString();
      seen.push(`${req.method} ${host}${new URL(url).pathname}`);
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([k, v]) => typeof v === "string" && !["host", "connection", "content-length", "transfer-encoding"].includes(k))) as Record<string, string>;
      const init = { method: req.method, headers, ...(body ? { body } : {}) };
      let out: Response;
      if (host === "hooks.slack.com") {
        const ok = req.url === "/services/T000/B000/goodhook";
        if (ok) alerts.push(JSON.parse(body));
        out = new Response(ok ? "ok" : "no_service", { status: ok ? 200 : 404 });
      } else out = [FORUM, MATOMO, MAIL].includes(host) ? await router.fetch(url, init) : await oauth.fetch(url, init);
      res.writeHead(out.status, Object.fromEntries(out.headers));
      res.end(Buffer.from(await out.arrayBuffer()));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return {
    oauth, forum, matomo, mail, seen, alerts, xApp,
    env: {
      OV_TEST_PROVIDER_PORT: String(port),
      NODE_OPTIONS: `--require=${fileURLToPath(new URL("./provider-network.cjs", import.meta.url))}`,
      OV_HOST_DISCOURSE: `https://${FORUM}`,
      OV_HOST_X: "https://api-x.example.test",
    },
    close: () => new Promise((r) => (server.closeAllConnections(), server.close(() => r()))),
  };
}

/**
 * The provider's own consent page, answered in the browser. The app's redirect to the provider is caught before the
 * browser follows it, so no provider is contacted; Allow and Cancel lead back to the callback the app asked for.
 */
export async function consentPage(page: Page, signIn: string, provider: string): Promise<void> {
  await page.route(`**/api/connect/${signIn}/start?**`, async (route) => {
    const answer = await route.fetch({ maxRedirects: 0 });
    const u = new URL(answer.headers().location ?? "", route.request().url());
    if (u.origin !== provider) return route.fulfill({ response: answer });
    const back = (q: Record<string, string>) => `${u.searchParams.get("redirect_uri")}?${new URLSearchParams({ ...q, state: u.searchParams.get("state")! })}`.replaceAll("&", "&amp;");
    await route.fulfill({ contentType: "text/html", body: `<h1>Consent page</h1><p id="client">${u.searchParams.get("client_id")}</p><p id="scope">${u.searchParams.get("scope")}</p><a href="${back({ code: "allowed" })}">Allow</a> <a href="${back({ error: "access_denied" })}">Cancel</a>` });
  });
}
