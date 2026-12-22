// What Chris sees when he signs in, on phone and desktop: every source with its last read and next run, opportunities
// with the words and page behind them, finished private previews, and the grant form as plain boxes to tick. Granting,
// pausing, revoking and granting again never release anything that is waiting for a decision.
import { test, expect, type Page } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
import { startApp, type App } from "./support";

let app: App & { items: Record<string, string> };
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  app = await startApp({ OV_CMO_MODEL: "" });
  const q = (sql: string, params: unknown[] = []) => app.t.su.query(sql, params);
  const now = Date.now();
  const source = async (key: string, family: string, o: { outcome: string; detail?: string; active?: boolean; failures?: number; next?: number }) =>
    (
      await q(`insert into ov.sources (id, family, kind, config, active, last_run_at, last_success_at, last_outcome, last_outcome_detail, consecutive_failures, next_run_at) values ('browser:' || $2, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`, [
        family, key, { key: `browser:${key}` }, o.active ?? true, new Date(now - 600_000), o.outcome === "read" ? new Date(now - 600_000) : null, o.outcome, o.detail ?? null, o.failures ?? 0, new Date(now + (o.next ?? 3_600_000)),
      ])
    ).rows[0].id;
  const demand = await source("web.demand", "09-organic-social", { outcome: "read" });
  await source("reddit.search", "02-research-listening", { outcome: "held", detail: "no Reddit account is granted" });
  await source("podcast.shows", "16-digital-pr", { outcome: "failed", detail: "the page answered 403", failures: 3 });
  await q(`insert into ov.source_reads (source_id, at, outcome, items, new_items, findings, opportunities, next_run_at) values ($1, $2, 'read', 10, 4, 3, 1, $3)`, [demand, new Date(now - 600_000), new Date(now + 3_600_000)]);
  const finding = (await q(`insert into ov.findings (family, signal_ids, kind, summary, quote, url, observed_at, evidence_strength) values ('09-organic-social', '{}', 'demand', 'An owner asks who to hire', 'Can anyone recommend a good Shopify SEO freelancer?', 'https://community.shopify.com/t/example/1', now(), 0.9) returning id`)).rows[0].id;
  const gate = (await q(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome) values ('intake', 'opportunity', 'browser', 'h', 'seller-rule/5', true, 'pass') returning id`)).rows[0].id;
  await q(`insert into ov.opportunities (family, dedupe_key, origin, objective, owner_role, angle, products, channel, state, work_kind, score_value, finding_ids, decision, intake_gate_id, next_check_at) values ('09-organic-social', 'browser:demand', 'listening', 'visits', 'strategist', 'How to choose a Shopify SEO freelancer', '{marketplace}', 'bluesky', 'scored', 'original', 0.72, $1, $2, $3, now() + interval '1 hour')`, [[finding], { reason: "waiting for an account that may publish" }, gate]);
});
test.afterAll(async () => app?.stop());

async function signIn(page: Page, who: string) {
  await page.context().clearCookies();
  await page.goto(`${app.url}/sign-in`);
  await page.getByLabel("Email").fill(`${who}@example.test`);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: /Decisions waiting/ })).toBeVisible();
}
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const accessible = async (page: Page) => expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(" ")}`)).toEqual([]);
const actionStates = async () => (await app.t.su.query(`select action_key, state from ov.actions order by action_key`)).rows;

test("every source shows its last read, why it waits or fails, and its next run", async ({ page }, info) => {
  await signIn(page, "viewer");
  const w = page.locator("#watching");
  await expect(w).toContainText("In the last 24 hours: reads 1, new items 4, findings 3, opportunities 1.");
  await expect(page.locator("#now")).toContainText("Last 24 hours: 1 source read, 3 findings, 1 new opportunity, 0 verified deliveries");
  await expect(page.locator("#now")).toContainText(/Next: .+, in /);
  const failing = w.locator("details", { hasText: "Failing now" });
  await expect(failing).toHaveAttribute("open", "");
  await expect(failing).toContainText("Podcasts that take guests");
  await expect(failing).toContainText("3 times in a row: the page answered 403. Last good read: never");
  await w.getByText(/^Working/).click();
  await expect(w).toContainText("Buyer discussions on the web, read in full");
  await w.getByText(/^Waiting for something/).click();
  await expect(w).toContainText("Waiting: no Reddit account is granted");
  await expect(page.locator("#activity")).toContainText("“Can anyone recommend a good Shopify SEO freelancer?”");
  await expect(page.locator("#activity").getByRole("link", { name: "source" })).toHaveAttribute("href", "https://community.shopify.com/t/example/1");
  await expect(page.locator("#activity")).toContainText("Not started: waiting for an account that may publish");
  await expect(page.locator("#status")).toContainText("Alerts: no destination yet");
  expect(await fits(page)).toBe(true);
  await accessible(page);
  if (process.env.OV_SHOTS) await page.screenshot({ path: `${process.env.OV_SHOTS}/owner-${info.project.name}.png`, fullPage: true });
});

test("a grant names exactly the boxes left ticked; pause, revoke and a new grant release nothing that waits", async ({ page }, info) => {
  await signIn(page, "owner");
  const before = await actionStates();
  const account = page.locator("#account-acct-chris");
  await expect(account).toContainText("Not granted: nothing runs on this account.");
  // For Chris's own account only reading is suggested: he ticks anything that posts himself.
  const ticked = await account.locator("input[name=operations]:checked").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  expect(ticked.length).toBeGreaterThan(0);
  expect(ticked.some((id) => /create|post$|send|reply/.test(id))).toBe(false);
  if (process.env.OV_SHOTS) await account.screenshot({ path: `${process.env.OV_SHOTS}/grant-${info.project.name}.png` });
  await account.getByRole("button", { name: "Grant" }).click();
  await expect(page.getByRole("status")).toContainText("Grant recorded.");
  const granted = async () => (await app.t.su.query(`select operations from ov.grants where account_id = 'acct-chris' and revoked_at is null`)).rows;
  expect((await granted())[0].operations.sort()).toEqual([...ticked].sort());
  // With nothing ticked the form is refused and the grant stays as it was.
  for (const id of ticked) await account.locator(`input[name=operations][value="${id}"]`).uncheck();
  await account.getByRole("button", { name: "Update grant" }).click();
  await expect(page.locator("p.error")).toBeVisible();
  expect((await granted())[0].operations.sort()).toEqual([...ticked].sort());

  await page.getByRole("button", { name: "Pause everything" }).click();
  await expect(page.getByText("Everything is paused.")).toBeVisible();
  await page.locator("#account-acct-chris").getByRole("button", { name: "Revoke" }).click();
  await expect(page.getByRole("status")).toContainText("Grant revoked.");
  expect(await granted()).toEqual([]);
  await page.getByRole("button", { name: "Resume everything" }).click();
  await expect(page.getByText("Running.")).toBeVisible();
  await page.locator("#account-acct-chris").getByRole("button", { name: "Grant" }).click();
  await expect(page.getByRole("status")).toContainText("Grant recorded.");
  expect(await granted()).toHaveLength(1);
  expect(await actionStates()).toEqual(before);
  expect(await fits(page)).toBe(true);
  await accessible(page);
  // Leave the account as it was for the next screen size.
  await page.locator("#account-acct-chris").getByRole("button", { name: "Revoke" }).click();
  await expect(page.getByRole("status")).toContainText("Grant revoked.");
});
