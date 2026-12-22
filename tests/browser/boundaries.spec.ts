// Scenario 6, boundaries over HTTP (plan section 13): the built app refuses every caller it cannot identify. The pulse
// and the recovery route need their bearer tokens; previews of held drafts need a signed-in person; connection
// changes refuse cross-origin form posts; the event endpoint takes only allowlisted site origins; the site API needs
// a site account's key; and a signed-out visitor sees no dashboard data. Nothing here reaches a provider.
import { test, expect } from "@playwright/test";
import { startApp, type App } from "./support";

let app: App & { items: Record<string, string> };
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  app = await startApp({ CRON_SECRET: "c".repeat(40), OV_RECOVERY_TOKEN: "r".repeat(40) });
});
test.afterAll(async () => app?.stop());

test("the pulse and the recovery route refuse a caller without their tokens, and run nothing", async ({ request }) => {
  const before = (await app.t.su.query(`select count(*)::int n from ov.heartbeats`)).rows[0].n;
  for (const auth of [undefined, "Bearer wrong", `Bearer ${"r".repeat(40)}`]) {
    const r = await request.get(`${app.url}/api/tick`, { headers: auth ? { authorization: auth } : {}, maxRedirects: 0 });
    expect(r.status(), auth ?? "no token").toBe(401);
  }
  for (const auth of [undefined, "Bearer wrong", `Bearer ${"c".repeat(40)}`]) {
    const r = await request.post(`${app.url}/api/recover`, { headers: auth ? { authorization: auth } : {}, maxRedirects: 0 });
    expect(r.status(), auth ?? "no token").toBe(401);
  }
  expect((await app.t.su.query(`select count(*)::int n from ov.heartbeats`)).rows[0].n).toBe(before);
});

test("a held draft's preview, the dashboard and its data need a signed-in person", async ({ request }) => {
  const preview = await request.get(`${app.url}/items/${app.items.refresh}/site-preview`, { maxRedirects: 0 });
  expect(preview.status()).toBe(401);
  expect(await preview.text()).not.toContain("Updated intro");
  expect((await request.get(`${app.url}/media/${app.items.refresh}`, { maxRedirects: 0 })).status()).toBe(401);
  const home = await request.get(app.url, { maxRedirects: 0 });
  expect([302, 303, 307, 308]).toContain(home.status());
  expect(home.headers()["location"]).toMatch(/\/sign-in$/);
  // Following it lands on sign-in, which shows none of the waiting decisions.
  const page = await request.get(app.url);
  const html = await page.text();
  expect(html).not.toContain("Pat Host");
  expect(html).not.toContain("placement fee");
});

test("connection changes refuse cross-origin form posts and signed-out callers; a sign-in cannot start signed out", async ({ request }) => {
  for (const path of ["/api/connect/bluesky/key", "/api/connect/google/disconnect"]) {
    const cross = await request.post(`${app.url}${path}`, { headers: { origin: "https://evil.test", "content-type": "application/x-www-form-urlencoded" }, data: "identity=legiit&external_id=x&secret=not-a-secret", maxRedirects: 0 });
    expect(cross.status(), path).toBe(403);
    expect(await cross.text()).not.toContain("not-a-secret");
  }
  const start = await request.get(`${app.url}/api/connect/x/start?identity=legiit`, { maxRedirects: 0 });
  expect(start.status()).toBeLessThan(400);
  expect(start.headers()["location"] ?? "").not.toMatch(/twitter\.com|x\.com/);
  expect((await app.t.su.query(`select count(*)::int n from ov.oauth_states`)).rows[0].n).toBe(0);
});

test("the event endpoint takes only allowlisted site origins, and the site API only a site account's key", async ({ request }) => {
  const ev = await request.post(`${app.url}/api/events`, { headers: { origin: "https://evil.test", "content-type": "application/json" }, data: { event_id: "e1" } });
  expect(ev.status()).toBe(403);
  const pre = await request.fetch(`${app.url}/api/events`, { method: "OPTIONS", headers: { origin: "https://evil.test", "access-control-request-method": "POST" } });
  expect(pre.status()).toBe(403);
  expect((await app.t.su.query(`select count(*)::int n from ov.events_raw`)).rows[0].n).toBe(0);
  for (const auth of [undefined, "Bearer not-a-site-key"]) {
    const r = await request.get(`${app.url}/api/site/v1/pages`, { headers: auth ? { authorization: auth } : {} });
    expect([401, 409], auth ?? "no key").toContain(r.status());
  }
});
