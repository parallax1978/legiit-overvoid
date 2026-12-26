/**
 * An account whose provider refuses every check for lack of credit. The page says so and what settles it, the step
 * that sets it up is open again, and the check can be run from there. Before, it read "the first checks are still
 * running" for as long as the refusal lasted.
 */
import { expect, test } from "@playwright/test";
import { seedAccount } from "../support/briefing-seed";
import { accessible, fits, openAs } from "./person";
import { startApp, type App } from "./support";

const OPS = ["x.posts.create", "x.mentions.read", "x.search.recent", "x.users.posts", "x.posts.lookup"];
const SAID = "X refused the check because its API credit is used up or capped. Add credit at X, then press Check now.";
let app: App;

test.beforeAll(async () => {
  app = await startApp();
  const su = app.t.su;
  await seedAccount(su, { id: "x-credit", channel: "x", provider: "x", signIn: "x", name: "@example", operations: OPS });
  await su.query(`insert into ov.app_credentials (key, secret_ref, updated_at) values ('app:x', 'ov/app/none', now()) on conflict do nothing`);
  await su.query(`update ov.capability_status set status = 'degraded', last_check_at = now(), fix = 'credits_exhausted: X reports the API credits are used up (credits-depleted).' where account_id = 'x-credit'`);
});
test.afterAll(async () => {
  await app?.stop();
});

test("X refusing for lack of credit is said in plain words, with the step to do and the way to check again", async ({ page }, info) => {
  await openAs(page, app, "owner", "/accounts/x");
  const main = page.locator("main");
  await expect(main.getByRole("region", { name: "What is wrong" })).toHaveText(SAID);
  for (const wrong of ["still running", "This takes a few minutes", "credits_exhausted", "credits-depleted", "being checked"]) await expect(main).not.toContainText(wrong);

  // The credit step is the open one and is not ticked; it offers the check, not a tick.
  const credit = page.locator("#step-x_credits");
  await expect(credit).toHaveAttribute("open", "");
  await expect(credit.getByRole("button", { name: "Check now" })).toBeVisible();
  await expect(credit.getByRole("button", { name: /I have done this|Reopen this step/ })).toHaveCount(0);
  await expect(page.locator("li.step-now")).toContainText("Add credit at X");

  await expect(page.locator("#glance")).toContainText(": failed");
  const can = page.locator("#capabilities");
  await expect(can.getByText("Check failed")).toHaveCount(OPS.length);
  // The reason is said once, at the top, not on every line.
  await expect(can).not.toContainText("API credit");
  await accessible(page);
  expect(await fits(page)).toBe(true);
  await page.screenshot({ path: `${process.env.OV_SHOTS ?? "test-results"}/refused-check-${info.project.name}.png`, fullPage: true });

  // The Accounts list says the same thing.
  await page.goto(`${app.url}/accounts`);
  await expect(page.locator("main")).toContainText("X refused the check because its API credit is used up or capped.");
  await expect(page.locator("main")).not.toContainText("still running");
});
