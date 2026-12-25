/**
 * Legiit's existing Matomo, from the token typed into the dashboard to the four parts of the Results screen, on phone
 * and desktop. Matomo is a local stand-in (packages/emulators/src/matomo.ts): the app reaches it with its own outbound
 * code, and the engine that reads it runs here on the app's own database. No request leaves this machine, the token
 * is a made-up value, and nothing is published.
 */
import { test, expect, type Page } from "@playwright/test";
import { accessible, fits } from "./person";
import { startApp, type App } from "./support";
import { MATOMO, MATOMO_TOKEN, startProviders, type Providers } from "./providers";
import { createRouter } from "../../packages/emulators/src";
import { fixtureAccount, harness, type Harness } from "../support/harness";
import { deliveredPost } from "../support/delivered-post";
import { coreHandlers } from "../../src/engine/handlers";
import { matomoAdapter } from "../../src/providers/matomo";
import { dayIn } from "../../src/measurement/visit-sources";

test.use({ actionTimeout: 10_000 });

const DAY = 86_400_000;
const ZONE = "America/New_York";
const PARTS = ["1. All visits to Legiit", "2. Visits Overvoid brought", "3. Conversions and revenue", "4. Not known or not available"];

let app: App;
let p: Providers;
let engine: Harness | null = null;

test.beforeEach(async () => {
  p = await startProviders();
  // Outside production the app accepts no real Matomo address: this test's Matomo is the local stand-in.
  app = await startApp({ OV_OAUTH_X_CLIENT_ID: "", OV_OAUTH_X_CLIENT_SECRET: "", ...p.env, OV_HOST_MATOMO: `https://${MATOMO}` }, { bare: true, vault: true });
});
test.afterEach(async () => {
  await engine?.close();
  engine = null;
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

/** A day in the site's own time zone, counted back from today. */
const day = (back: number) => new Date(Date.parse(`${dayIn(Date.now(), ZONE)}T00:00:00.000Z`) - back * DAY).toISOString().slice(0, 10);

/**
 * The engine's part, run here on the app's database: the read-only check a grant starts, then one read of visits.
 * Nothing the engine does on its own schedule runs, only what this test and the dashboard queued.
 */
async function read(): Promise<{ sources: number; visits: number; goalDays: number }> {
  if (!engine) {
    const router = createRouter();
    router.register("matomo.emulator.local", p.matomo.handle);
    engine = await harness({ db: { name: app.t.name, url: app.t.url }, adapters: [matomoAdapter], handlers: coreHandlers, model: null, fetch: router.fetch, credential: async () => MATOMO_TOKEN, start: new Date().toISOString(), monitor: false });
    await engine.su(`update ov.schedules set next_due_at = now() + interval '10 years'`);
  }
  // The engine's clock follows the real one, which is the clock the dashboard reads.
  engine.clock.advance(Math.max(0, (Date.now() - engine.clock.now().getTime()) / 1000) + 1);
  await engine.tick();
  const key = `visits_collect:browser:${Date.now()}`;
  await engine.su(`insert into ov.jobs (key, class, payload, due_at, fairness_key) values ($1, 'visits_collect', '{}', $2, 'visits_collect')`, [key, engine.clock.now()]);
  await engine.tick();
  const [j] = await engine.su(`select state, result, last_error from ov.jobs where key = $1`, [key]);
  expect(j.state, j.last_error ?? "").toBe("succeeded");
  return j.result;
}

/** The screen in light and dark against the accessibility rules, and within the window at its usual and narrowest width. */
async function looksRight(page: Page, project: string, what: string): Promise<void> {
  const usual = page.viewportSize()!;
  const narrow = project === "phone" ? { width: 320, height: 640 } : { width: 1440, height: 970 };
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await page.evaluate(async () => {
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      await Promise.allSettled(document.getAnimations().map((a) => a.finished));
    });
    await accessible(page);
  }
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  for (const size of [usual, narrow]) {
    await page.setViewportSize(size);
    expect(await fits(page), `${what} at ${size.width}`).toBe(true);
  }
  await page.setViewportSize(usual);
}

test("Matomo: connected with a token from the dashboard, read by the engine, and shown on Results in four parts", async ({ page }, info) => {
  test.setTimeout(240_000);
  const crashes: string[] = [];
  page.on("pageerror", (e) => crashes.push(e.message));
  await signIn(page, "owner");

  // Before anything is connected, Results says in each of its four parts that it is not known, never zero.
  await page.goto(`${app.url}/results`);
  const main = page.getByRole("main");
  const parts = main.getByRole("heading", { level: 2 }).filter({ hasText: /^\d\. / });
  await expect(parts).toHaveText(PARTS);
  await expect(main.locator("#site")).toContainText("Not known. No analytics source is connected, so visits to Legiit are not measured. Unknown is not zero.");
  await expect(main.locator("#overvoid")).toContainText("Not known.");
  await expect(main.locator("#conversions")).toContainText("Not known. Goals, orders and revenue are read from Matomo, and Matomo is not connected.");
  await expect(main.locator("#missing")).toHaveCount(0);

  // The Matomo card: the existing installation, a token and a site ID. A token Matomo does not know is refused and
  // nothing is stored.
  await page.goto(`${app.url}/accounts/matomo`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Matomo");
  await expect(main).toContainText("Nothing new is installed: no second analytics account, no new website in Matomo and no new tracking code on Legiit.");
  const form = page.getByRole("form", { name: "Connect Matomo" });
  const connect = async (site: string, token: string) => {
    if (!(await form.isVisible())) await page.locator("#step-enter_key > summary").click();
    await form.getByLabel("Site ID").fill(site);
    await form.getByLabel("Auth token").fill(token);
    await form.getByRole("button", { name: /^(Connect Matomo|Replace or add an account)$/ }).click();
  };
  await connect("1", "not-a-token-matomo-knows");
  await refused(page, /Matomo did not accept this key.*Nothing was changed/);
  expect(await rows(`select 1 from ov.connections`)).toHaveLength(0);
  expect(await rows(`select 1 from vault.secrets where name like 'ov/conn/%'`)).toHaveLength(0);

  // The right token is checked at once and what Matomo reports is shown: the owner's first reading of it.
  p.matomo.addGoal("1", { idGoal: 3, name: "Order completed" });
  p.matomo.addGoal("1", { idGoal: 4, name: "Seller sign-up" });
  await connect("1", MATOMO_TOKEN);
  await said(page, /Saved\. Matomo accepted the token\. Matomo 5\.2\.1, site "Legiit" \(legiit\.com\), time zone America\/New_York, currency USD, ecommerce on, 2 goals/);
  // The token is in the vault and nowhere a person or a log could see it.
  expect((await rows(`select secret from vault.secrets where name like 'ov/conn/%'`)).map((r) => r.secret)).toEqual([MATOMO_TOKEN]);
  expect(await page.content()).not.toContain(MATOMO_TOKEN);
  expect(app.log()).not.toContain(MATOMO_TOKEN);
  for (const { t } of await rows(`select format('%I.%I', schemaname, tablename) as t from pg_tables where schemaname in ('ov', 'ov_private', 'public')`)) {
    expect((await rows(`select count(*)::int as n from ${t} x where x::text like '%' || $1 || '%'`, [MATOMO_TOKEN]))[0].n, t).toBe(0);
  }
  // Every request the app made to Matomo was a POST to index.php: the token travels in the body, never in an address.
  const calls = p.seen.filter((x) => x.includes(MATOMO));
  expect(calls.length).toBeGreaterThan(0);
  expect(calls.filter((x) => x !== `POST ${MATOMO}/index.php`)).toEqual([]);

  // Connecting alone starts nothing. The owner picks the site and allows the read.
  expect(await rows(`select 1 from ov.grants`)).toHaveLength(0);
  await page.getByRole("button", { name: /^Use this account/ }).click();
  await expect(page.getByRole("heading", { name: "Permissions" })).toBeVisible();
  const permissions = page.getByRole("form", { name: /^Permissions for/ });
  const box = permissions.getByRole("checkbox", { name: /Count visits/ });
  if (!(await box.isChecked())) await box.check();
  await permissions.getByRole("button", { name: /^(Allow|Save)/ }).click();
  await said(page, "Permission saved.");
  expect(await rows(`select operations from ov.grants where revoked_at is null`)).toEqual([{ operations: ["matomo.visits.read"] }]);
  expect(await rows(`select 1 from ov.visits`)).toHaveLength(0);

  // Three days of Legiit's ordinary traffic in Matomo, and one visit through a link Overvoid published three days ago.
  // That visit placed an order; another visitor signed up as a seller, which never counts as a result.
  await fixtureAccount(app.t.su, "x-legiit", "legiit", "x", "x", ["x.posts.create"]);
  const piece = await deliveredPost(app.t.su, { at: new Date(Date.now() - 3 * DAY), destination: "https://legiit.com/categories/seo", angle: "How to brief an SEO provider" });
  const ordinary = (on: string, n: number) => p.matomo.seed({ idSite: "1", day: on, entryUrl: "https://legiit.com/", durationSeconds: 60, actions: 3, visitorType: "returning" }, n);
  ordinary(day(2), 9);
  ordinary(day(1), 12);
  ordinary(day(0), 4);
  p.matomo.seed({ idSite: "1", day: day(1), entryUrl: piece.link!, durationSeconds: 45, actions: 3, visitorType: "new", conversions: [{ idGoal: 3 }, { idGoal: "ecommerceOrder", revenue: 49 }] });
  p.matomo.seed({ idSite: "1", day: day(1), entryUrl: "https://legiit.com/sell", durationSeconds: 90, actions: 4, visitorType: "new", conversions: [{ idGoal: 4 }] });
  const first = await read();
  expect(first).toMatchObject({ sources: 1, visits: 27 });
  // Read again: the same days add nothing.
  expect(await read()).toMatchObject({ visits: 0 });

  // Results, in its four parts and in this order.
  await page.goto(`${app.url}/results`);
  await expect(page.getByRole("heading", { level: 1, name: "Results" })).toBeVisible();
  await expect(parts).toHaveText(PARTS);
  // The four parts come first, in this order, before anything else on the screen.
  expect((await main.getByRole("heading", { level: 2 }).allTextContents()).slice(0, 4)).toEqual(PARTS);
  // The period is whole days in the site's time zone, and says so.
  await expect(main.locator("#period")).toContainText("Last 7 days, today included.");
  await expect(main.locator("#period")).toContainText("Matomo reports whole days in the site's time zone (America/New_York), so this period is 7 calendar days");
  await expect(main.locator("#untracked")).toHaveCount(0);

  // 1. All of Legiit's traffic, counted once, from Matomo. None of it is called Overvoid's.
  const site = main.locator("#site");
  await expect(site.locator("dl.facts > div").first()).toHaveText(/^Visits\s*27$/);
  await expect(site).toContainText("Counted from Matomo.");
  await expect(site).toContainText("Matomo reported 27 visits. All of them are counted.");
  await expect(site).toContainText("None of it is credited to Overvoid here.");
  await expect(site.locator("#results")).toContainText(/Legiit\.com\s*27 visits/);
  await expect(site.locator("#results")).toContainText(/Legiit Leads\s*Not known: no analytics source has reported a visit to this destination/);

  // 2. Only the visit that carried Overvoid's marker, by kind of work, channel, product and piece.
  const ours = main.locator("#overvoid");
  await expect(ours.locator("dl.facts > div").first()).toHaveText(/^Visits\s*1$/);
  await expect(ours.locator("#families")).toContainText("Organic social");
  await expect(ours.locator("#campaigns").getByRole("link", { name: /How to brief an SEO provider/ })).toHaveAttribute("href", `/work/${piece.wo}`);
  await expect(ours.locator("#campaigns")).toContainText("1 visit");

  // 3. Orders and revenue: all of Legiit's beside what came through Overvoid's link. The seller sign-up is listed
  // apart and never counted.
  const conv = main.locator("#conversions");
  await expect(conv.getByRole("heading", { name: "All of Legiit" }).locator("xpath=..").locator("dl.facts")).toHaveText(/Orders\s*1\s*Revenue\s*\$49\.00/);
  await expect(conv.getByRole("heading", { name: "From Overvoid's work" }).locator("xpath=..").locator("dl.facts")).toHaveText(/Orders\s*1\s*Revenue\s*\$49\.00/);
  await expect(conv.locator("#orders-by-piece")).toContainText("How to brief an SEO provider");
  await expect(conv.locator("#not-counted")).toContainText(/Seller sign-up: 1 on the whole site/);
  await expect(conv.locator("#not-counted")).toContainText("Recorded, never counted as results");
  await expect(conv.getByRole("heading", { name: "All of Legiit" }).locator("xpath=..")).not.toContainText("Seller sign-up");

  // 4. What is not known, each with its reason.
  const unknown = main.locator("#unknown");
  await expect(unknown).toContainText("Visits to Legiit Leads");
  await expect(unknown).toContainText("Whether visitors were new or returning");
  await expect(unknown).toContainText("Unknown is never shown as zero.");
  await expect(main.locator("#missing")).toHaveCount(0);

  // The four figures at the top are the same four things, each leading to its part.
  const top = main.locator("dl.metrics");
  await expect(top.locator(".metric").nth(0)).toHaveText(/All visits to Legiit\s*27\s*Counted from Matomo/);
  await expect(top.locator(".metric").nth(1)).toHaveText(/Visits Overvoid brought\s*1\s*1 qualified/);
  await expect(top.locator(".metric").nth(2)).toHaveText(/Orders from Overvoid's work\s*1\s*\$49\.00 in revenue/);
  await looksRight(page, info.project.name, "Results with Matomo's figures");

  // A shorter period is the two newest days, named: yesterday's 14 visits and today's 4.
  await page.getByLabel("Period").selectOption("24h");
  await expect(page).toHaveURL(/\/results\?period=24h$/);
  await expect(main.locator("#period")).toContainText("Yesterday and today so far.");
  await expect(main.locator("#site dl.facts > div").first()).toHaveText(/^Visits\s*18$/);
  await expect(main.locator("#overvoid dl.facts > div").first()).toHaveText(/^Visits\s*1$/);

  // Something genuinely missing: ecommerce is switched off in Matomo. The next check says so, and Results gives a
  // developer the steps, all of them in the Matomo and the tracking code Legiit already has.
  p.matomo.sites.get("1")!.ecommerce = false;
  await page.goto(`${app.url}/accounts/matomo`);
  await page.getByRole("form", { name: "Check Matomo" }).first().getByRole("button", { name: "Check now" }).click();
  await said(page, /ecommerce off/);
  await page.goto(`${app.url}/results`);
  const missing = main.locator("#missing");
  await expect(missing).toContainText("Tracking a developer needs to add or fix");
  await expect(missing).toContainText("Orders and revenue are not tracked in Matomo");
  await expect(missing).toContainText("No second tracking script or analytics account is needed.");
  await missing.locator("#fix-ecommerce_off > summary").click();
  await expect(missing.locator("#fix-ecommerce_off ol > li")).toHaveCount(5);
  await expect(missing.locator("#fix-ecommerce_off")).toContainText("trackEcommerceOrder");
  await expect(missing.locator("#fix-ecommerce_off")).toContainText("How to tell it worked: Then press Check now on the Matomo card in Accounts.");
  // A link to the steps opens them.
  await page.goto(`${app.url}/results#fix-ecommerce_off`);
  await expect(main.locator("#fix-ecommerce_off ol")).toBeVisible();
  await looksRight(page, info.project.name, "Results with developer steps");

  // The Matomo card itself fits and passes the same rules once connected.
  await page.goto(`${app.url}/accounts/matomo`);
  await looksRight(page, info.project.name, "the Matomo card");
  // Nothing was written to Matomo, and nothing was published by any of this.
  expect(p.seen.filter((x) => x.includes(MATOMO) && x !== `POST ${MATOMO}/index.php`)).toEqual([]);
  expect((await rows(`select count(*)::int as n from ov.actions where created_at > $1`, [new Date(Date.now() - DAY)]))[0].n).toBe(0);
  expect(crashes).toEqual([]);
});
