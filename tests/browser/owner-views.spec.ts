// What Chris sees when he signs in, on phone and desktop: every source with its last read and next run, opportunities
// with the words and page behind them, finished private previews, and the grant form as plain boxes to tick. Granting,
// pausing, revoking and granting again never release anything that is waiting for a decision.
import { test, expect } from "@playwright/test";
import { accessible, answer, fits, openAs, pauseAll, refusal, signIn } from "./person";
import { startApp, type App } from "./support";
import { integrationFor } from "../../src/connections/integrations";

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

const actionStates = async () => (await app.t.su.query(`select action_key, state from ov.actions order by action_key`)).rows;

test("every source shows its last read, why it waits or fails, and its next run", async ({ page }, info) => {
  await signIn(page, app, "viewer");
  // The first screen: how much was read, found and sent. The opportunity itself is in the full briefing.
  const figure = (label: string) => page.locator("a.kpi", { hasText: label });
  await expect(figure("Source checks").locator(".kpi-value")).toHaveText("1");
  await expect(figure("Source checks")).toContainText("3 findings");
  await expect(figure("Opportunities").locator(".kpi-value")).toHaveText("1");
  await expect(figure("Published").locator(".kpi-value")).toHaveText("0");
  await page.getByRole("main").getByRole("link", { name: "Full briefing" }).click();
  await page.locator("#recent").getByRole("link", { name: /An owner asks who to hire/ }).click();
  await expect(page.locator("main")).toContainText("How to choose a Shopify SEO freelancer");
  await expect(page.getByText("“Can anyone recommend a good Shopify SEO freelancer?”").first()).toBeVisible();
  await expect(page.locator('main a[href="https://community.shopify.com/t/example/1"]').first()).toBeVisible();
  await expect(page.locator("main")).toContainText("Waiting for an account that may publish.");
  expect(await fits(page)).toBe(true);
  await accessible(page);

  await page.goto(`${app.url}/opportunities?view=sources`);
  const day = page.locator("#watching");
  for (const [label, n] of [["Source checks", 1], ["New items", 4], ["Findings", 3], ["Led to opportunities", 1]]) await expect(day.locator(".metric", { hasText: String(label) }).locator(".metric-value")).toHaveText(String(n));
  await expect(day).toContainText("last 24 hours");
  const failing = page.locator("#failing");
  await expect(failing).toContainText("Podcasts that take guests");
  await expect(failing).toContainText("The page answered 403.");
  await expect(failing).toContainText("3 times in a row");
  await expect(failing).toContainText("last good read never");
  await expect(failing).toContainText(/next in /);
  await expect(page.locator("#working")).toContainText("Buyer discussions on the web, read in full");
  await expect(page.locator("#working")).toContainText(/Checked .+ ago/);
  await expect(page.locator("#waiting")).toContainText("No Reddit account is granted.");
  expect(await fits(page)).toBe(true);
  await accessible(page);
  if (process.env.OV_SHOTS) await page.screenshot({ path: `${process.env.OV_SHOTS}/sources-${info.project.name}.png`, fullPage: true });

  await page.goto(`${app.url}/settings/diagnostics`);
  await expect(page.locator("main")).toContainText("No destination yet");
  await accessible(page);
});

test("a grant names exactly the boxes left ticked; pause, revoke and a new grant release nothing that waits", async ({ page }, info) => {
  await openAs(page, app, "owner", "/accounts");
  const before = await actionStates();
  const { provider } = (await app.t.su.query(`select provider from ov.accounts where id = 'acct-chris'`)).rows[0];
  const at = `/accounts/${integrationFor({ provider })!.id}`;
  await page.goto(`${app.url}${at}`);
  await expect(page.locator("#account-acct-chris .badge")).toHaveText("No permission yet");
  const several = page.locator("#permissions details", { has: page.locator('form input[value="acct-chris"]') });
  const open = async () => {
    if ((await several.count()) && !(await several.first().evaluate((d) => (d as HTMLDetailsElement).open))) await several.first().locator("> summary").click();
  };
  const form = page.locator("#permissions form", { has: page.locator('input[name="accountId"][value="acct-chris"]') }).filter({ has: page.locator('input[name="operations"]') });
  await open();
  await expect(form).toContainText("Nothing runs on this account until you press Allow.");
  // For Chris's own account only reading is suggested: he ticks anything that posts himself.
  const ticked = await form.locator("input[name=operations]:checked").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  expect(ticked.length).toBeGreaterThan(0);
  expect(ticked.some((id) => /create|post$|send|reply/.test(id))).toBe(false);
  if (process.env.OV_SHOTS) await form.screenshot({ path: `${process.env.OV_SHOTS}/grant-${info.project.name}.png` });
  await form.getByRole("button", { name: /^Allow on / }).click();
  await expect(answer(page)).toContainText("Permission saved.");
  const granted = async () => (await app.t.su.query(`select operations from ov.grants where account_id = 'acct-chris' and revoked_at is null`)).rows;
  expect((await granted())[0].operations.sort()).toEqual([...ticked].sort());
  await expect(page.locator("#account-acct-chris .badge")).toHaveText("Allowed to act");
  // With nothing ticked the form is refused and the grant stays as it was.
  await open();
  for (const id of ticked) await form.locator(`input[name=operations][value="${id}"]`).uncheck();
  await form.getByRole("button", { name: "Save permissions" }).click();
  await expect(refusal(page)).toBeVisible();
  expect((await granted())[0].operations.sort()).toEqual([...ticked].sort());

  const revoke = async () => {
    await page.goto(`${app.url}${at}`);
    await open();
    await page.locator("#permissions").getByRole("button", { name: "Remove permission" }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove permission" }).click();
    await expect(answer(page)).toContainText("Permission removed.");
  };
  await pauseAll(page, true);
  await expect(page.getByText("Everything is paused.")).toBeVisible();
  await revoke();
  expect(await granted()).toEqual([]);
  await pauseAll(page, false);
  await expect(page.getByText("Everything is paused.")).toHaveCount(0);
  await page.goto(`${app.url}${at}`);
  await open();
  await form.getByRole("button", { name: /^Allow on / }).click();
  await expect(answer(page)).toContainText("Permission saved.");
  expect(await granted()).toHaveLength(1);
  expect(await actionStates()).toEqual(before);
  expect(await fits(page)).toBe(true);
  await accessible(page);
  // Leave the account as it was for the next screen size.
  await revoke();
});
