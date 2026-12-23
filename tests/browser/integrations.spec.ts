/**
 * Connecting and managing integrations from the dashboard alone, on phone and desktop: an installation that starts
 * with nothing connected and nothing set on the host. The providers are local stand-ins (./providers.ts), reached by
 * the app's own outbound code; no request leaves this machine and nothing is published.
 */
import { test, expect, type Page } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
import { startApp, type App } from "./support";
import { consentPage, startProviders, type Providers } from "./providers";

test.use({ actionTimeout: 10_000 });

let app: App;
let p: Providers;
// Values the host never held: everything below is typed into the dashboard.
const NOTHING = { OV_OAUTH_X_CLIENT_ID: "", OV_OAUTH_X_CLIENT_SECRET: "" };

test.beforeEach(async () => {
  p = await startProviders();
  app = await startApp({ ...NOTHING, ...p.env }, { bare: true, vault: true });
});
test.afterEach(async () => {
  await app?.stop();
  await p?.close();
});

async function signIn(page: Page, who: string) {
  await page.goto(`${app.url}/sign-in`);
  await page.getByLabel("Email").fill(`${who}@example.test`);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(`${app.url}/`);
}
const rows = async (sql: string, params: unknown[] = []) => (await app.t.su.query(sql, params)).rows;
const said = (page: Page, text: string | RegExp) => expect(page.getByRole("status").filter({ hasText: text }).first()).toBeVisible({ timeout: 15_000 });
const refused = (page: Page, text: string | RegExp) => expect(page.getByRole("alert").filter({ hasText: text }).first()).toBeVisible({ timeout: 15_000 });

/** No stored secret anywhere a person or a log could see it: the page, the server's output, any ordinary table. */
async function nowhere(page: Page, secret: string) {
  expect(await page.content()).not.toContain(secret);
  expect(app.log()).not.toContain(secret);
  const tables = await rows(`select format('%I.%I', schemaname, tablename) as t from pg_tables where schemaname in ('ov', 'ov_private', 'public')`);
  for (const { t } of tables) expect((await rows(`select count(*)::int as n from ${t} x where x::text like '%' || $1 || '%'`, [secret]))[0].n, t).toBe(0);
}

test("an X app and account, from nothing to connected, without touching the host", async ({ page }) => {
  test.setTimeout(180_000);
  await consentPage(page, "x", "https://x.com");
  await signIn(page, "owner");
  await page.goto(`${app.url}/accounts?view=all`);
  await page.getByRole("link", { name: /^View setup ?: X$/ }).click();
  await expect(page).toHaveURL(`${app.url}/accounts/x`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Set up X");
  // The exact callback address is there to copy, and connecting waits for the app details.
  await expect(page.locator("code", { hasText: `${app.url}/api/connect/x/callback` })).toHaveCount(1);
  await expect(page.getByRole("link", { name: /Connect with X/ })).toHaveCount(0);

  const form = page.getByRole("form", { name: "X details" });
  const open = async () => {
    if (!(await form.isVisible())) await page.locator("#step-enter_app > summary").click();
  };
  const reconnect = async () => {
    const link = page.getByRole("link", { name: "Reconnect with X", exact: true }).first();
    if (!(await link.isVisible())) await page.locator("#step-connect > summary").click();
    await link.click();
  };
  // A wrong secret is refused with the reason, and nothing is stored.
  await open();
  await form.getByLabel("Client ID").fill("x-app-from-dashboard");
  await form.getByLabel("Client secret").fill("mistyped-secret");
  await form.getByRole("button", { name: "Save the X app" }).click();
  await refused(page, /did not recognise these app details.*Nothing was changed/);
  expect(await rows(`select 1 from ov.integration_settings`)).toHaveLength(0);
  expect(await rows(`select 1 from vault.secrets`)).toHaveLength(0);
  // What was typed is still there to correct.
  await expect(form.getByLabel("Client ID")).toHaveValue("x-app-from-dashboard");
  await form.getByLabel("Client secret").fill(p.xApp.secret);
  await form.getByRole("button", { name: "Save the X app" }).click();
  await said(page, /Saved, not confirmed yet\. X does not confirm app details on their own/);
  await nowhere(page, p.xApp.secret);

  // Leave and come back: the finished steps are still finished.
  await page.goto(`${app.url}/`);
  await page.goto(`${app.url}/accounts/x`);
  // Cancelling at the provider changes nothing and says so; the sign-in can be started again.
  await page.getByRole("link", { name: "Connect with X", exact: true }).click();
  await expect(page.locator("#client")).toHaveText("x-app-from-dashboard");
  await page.getByRole("link", { name: "Cancel" }).click();
  await expect(page).toHaveURL(new RegExp(`^${app.url}/accounts/x`));
  await refused(page, /cancelled there\. Press Connect to try again/);
  expect(await rows(`select 1 from ov.connections`)).toHaveLength(0);
  await page.getByRole("link", { name: "Connect with X", exact: true }).click();
  await page.getByRole("link", { name: "Allow" }).click();
  await said(page, /Connected to X.*no permission to act/);
  await page.getByRole("button", { name: /^Use this account/ }).first().click();
  await said(page, /./);

  // Connected is not permitted: no grant exists, and the page says what is still off.
  expect(await rows(`select 1 from ov.grants`)).toHaveLength(0);
  await expect(page.getByText("No permission yet").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expect(page).toHaveTitle("X · Legiit Overvoid");
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(", ")}`)).toEqual([]);

  // A restart, as a new release does, keeps it all. A value left on the host does not win over the dashboard's.
  await app.restart({ OV_OAUTH_X_CLIENT_ID: "old-host-app", OV_OAUTH_X_CLIENT_SECRET: "old-host-secret" });
  await page.goto(`${app.url}/accounts/x`);
  await expect(page.locator("#account")).toContainText("Legiit");
  await reconnect();
  await expect(page.locator("#client")).toHaveText("x-app-from-dashboard");

  // A replacement is in use at the next click, in the same running server.
  Object.assign(p.xApp, { id: "x-app-second", secret: "x-secret-second-000" });
  await page.goto(`${app.url}/accounts/x`);
  await open();
  await form.getByLabel("Client ID").fill("x-app-second");
  await form.getByLabel("Client secret").fill("x-secret-second-000");
  await form.getByRole("button", { name: "Save changes" }).click();
  await said(page, /Saved, not confirmed yet\. X does not confirm app details on their own/);
  await reconnect();
  await expect(page.locator("#client")).toHaveText("x-app-second");
  await page.getByRole("link", { name: "Allow" }).click();
  await said(page, /the accounts you already use are connected again/);
  expect(await rows(`select 1 from ov.accounts`)).toHaveLength(1);

  // Removing the details stops their use and does not bring the host's old value back.
  await page.goto(`${app.url}/accounts/x`);
  await open();
  await page.getByRole("button", { name: "Remove these details" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove the details" }).click();
  await said(page, /Removed\. Overvoid no longer uses these details, whatever is set on the server/);
  const start = await page.request.get(`${app.url}/api/connect/x/start?identity=legiit`, { maxRedirects: 0 });
  expect(decodeURIComponent((start.headers().location ?? "").replaceAll("+", " "))).toMatch(/needs its app details first/);
  expect(await rows(`select 1 from vault.secrets where name like 'ov/app/%'`)).toHaveLength(0);

  // The history says who changed what and holds no value.
  const audit = await rows(`select action, subject, detail::text as d from ov.audit_log where action like 'integration.%' order by id`);
  expect(audit.length).toBeGreaterThanOrEqual(3);
  for (const s of ["mistyped-secret", "x-secret-from-dashboard-1", "x-secret-second-000"]) await nowhere(page, s);
  // Nothing was posted anywhere: only sign-in and read endpoints were called.
  expect(p.seen.filter((x) => x.startsWith("POST") && !x.endsWith("/2/oauth2/token"))).toEqual([]);
});

test("a key for the forum: refused, corrected, permitted, revoked, replaced, removed and connected again", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner");
  await page.goto(`${app.url}/accounts/forum`);
  const form = page.getByRole("form", { name: "Connect Legiit forum" });
  const key = async (secret: string, button: RegExp = /Connect forum account|Replace or add an account/) => {
    if (!(await form.isVisible())) await page.locator("#step-enter_key > summary").click();
    await form.getByLabel("Posting username").fill("legiit_team");
    await form.getByLabel("Forum API key").fill(secret);
    await form.getByRole("button", { name: button }).click();
  };
  await key("not-a-real-key-000");
  await refused(page, /did not accept this key.*Nothing was changed/);
  expect(await rows(`select 1 from ov.connections`)).toHaveLength(0);
  await key("forum-key-good-0001");
  await said(page, /Saved\. Legiit forum.*accepted the key/);
  await page.getByRole("button", { name: /^Use this account/ }).click();
  await expect(page.getByRole("heading", { name: "Permissions" })).toBeVisible();
  expect(await rows(`select 1 from ov.grants`)).toHaveLength(0);

  // Only the person's own choice gives a permission, and it can be taken back.
  const permissions = page.getByRole("form", { name: /^Permissions for/ });
  const boxes = permissions.getByRole("checkbox", { name: /topic/i });
  if (!(await boxes.first().isChecked())) await boxes.first().check();
  await permissions.getByRole("button", { name: /^(Allow|Save)/ }).click();
  await said(page, "Permission saved.");
  expect(await rows(`select 1 from ov.grants where revoked_at is null`)).toHaveLength(1);
  await page.getByRole("button", { name: /Remove (the |this |all )?permission/i }).first().click();
  const confirm = page.getByRole("dialog").getByRole("button", { name: /Remove/ });
  if (await confirm.isVisible()) await confirm.click();
  await said(page, "Permission removed.");
  expect(await rows(`select 1 from ov.grants where revoked_at is null`)).toHaveLength(0);

  // A refused replacement leaves the working key alone; an accepted one takes over.
  const stored = async () => (await rows(`select secret from vault.secrets where name like 'ov/conn/%'`)).map((r) => r.secret);
  await key("another-wrong-key-0");
  await refused(page, /did not accept this key.*Nothing was changed/);
  expect(await stored()).toEqual(["forum-key-good-0001"]);
  await key("forum-key-good-0002");
  await said(page, /Saved\./);
  expect(await stored()).toEqual(["forum-key-good-0002"]);
  await nowhere(page, "forum-key-good-0002");

  // Disconnect deletes the key; connecting again finds the same account.
  await page.getByRole("button", { name: /^Disconnect/ }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: /Disconnect/ }).click();
  await said(page, /Disconnected/i);
  expect(await stored()).toEqual([]);
  await key("forum-key-good-0001");
  await said(page, /Saved\./);
  expect(await rows(`select 1 from ov.accounts where provider = 'discourse'`)).toHaveLength(1);
  // Every request to the forum was a read.
  expect(p.seen.filter((x) => x.includes("forum.example.test") && !x.startsWith("GET"))).toEqual([]);
});

test("an alert destination is tested before it is trusted, and staff cannot set one", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signIn(page, "owner");
  await page.goto(`${app.url}/accounts/alerts`);
  const form = page.getByRole("form", { name: /details$/ });
  const save = async (url: string) => {
    if (!(await form.isVisible())) await page.locator("#setup summary").last().click();
    await form.getByLabel("Webhook address").fill(url);
    await form.getByRole("button", { name: /Save/ }).click();
  };
  await save("http://10.0.0.5/hook");
  await refused(page, /https address/);
  await save("https://10.0.0.5/hook");
  await refused(page, /public website/);
  await save("https://hooks.slack.com/services/T000/B000/wronghook");
  await refused(page, /does not exist or was switched off.*Nothing was changed/);
  expect(await rows(`select 1 from ov.integration_settings`)).toHaveLength(0);
  await save("https://hooks.slack.com/services/T000/B000/goodhook");
  await said(page, /Slack accepted a test message/);
  expect(p.alerts).toHaveLength(1);
  await nowhere(page, "T000/B000/goodhook");

  // Staff see that it is set, and get no form for it or for an app's secret.
  for (const who of ["operator", "viewer"]) {
    const ctx = await browser.newContext();
    const staff = await ctx.newPage();
    await signIn(staff, who);
    for (const id of ["alerts", "x"]) {
      await staff.goto(`${app.url}/accounts/${id}`);
      await expect(staff.locator('input[type="password"]')).toHaveCount(0);
      expect(await staff.content()).toContain("Only the owner can enter");
      expect(await staff.content()).not.toContain("goodhook");
    }
    await ctx.close();
  }
});
