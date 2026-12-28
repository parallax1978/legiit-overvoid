/**
 * Choosing who Overvoid may email by the lists' own names (D-108), from the key typed into the dashboard to the saved
 * permission. The email provider is a local stand-in; no contact is read and nothing is sent.
 */
import { test, expect } from "@playwright/test";
import { accessible, fits } from "./person";
import { startApp, type App } from "./support";
import { MAIL, MAIL_KEY, startProviders, type Providers } from "./providers";

test.use({ actionTimeout: 10_000 });

let app: App;
let p: Providers;
test.beforeEach(async () => {
  p = await startProviders();
  app = await startApp({ ...p.env, OV_HOST_GETRESPONSE: `https://${MAIL}` }, { bare: true, vault: true });
});
test.afterEach(async () => {
  await app?.stop();
  await p?.close();
});

test("the email lists are chosen by name, and the choice is kept", async ({ page }, info) => {
  test.setTimeout(90_000);
  await page.goto(`${app.url}/sign-in`);
  await page.getByLabel("Email").fill("owner@example.test");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(`${app.url}/`);
  await page.goto(`${app.url}/accounts/getresponse`);
  await page.getByLabel("API key", { exact: true }).fill(MAIL_KEY);
  await page.getByLabel("Name for this account").fill("Legiit newsletter");
  await page.getByRole("button", { name: /^(Save|Connect|Check)/ }).first().click();
  await expect(page.getByRole("status").filter({ hasText: /Saved|Connected/ }).first()).toBeVisible({ timeout: 15_000 });

  await page.goto(`${app.url}/accounts/getresponse`);
  await page.getByRole("button", { name: /^Use this account/ }).click();
  const form = page.getByRole("form", { name: /^Permissions for/ });
  for (const name of ["Legiit customers", "Blog sign-ups", "Old test list"]) await expect(form.getByLabel(name)).toHaveValue("");
  await expect(form.getByPlaceholder(/campaign:/)).toHaveCount(0);
  await form.getByLabel("Legiit customers").selectOption({ label: "Past customers" });
  await form.getByLabel("Blog sign-ups").selectOption({ label: "Interested, but not customers yet" });
  await form.getByLabel("Your segment of past or lapsed customers").selectOption({ label: "Lapsed customers" });
  await expect(form.getByText("Read who is on each list")).toHaveCount(0);
  await accessible(page);
  await fits(page);
  if (process.env.OV_SHOTS) await form.screenshot({ path: `${process.env.OV_SHOTS}/lists-${info.project.name}.png` });
  await form.getByRole("button", { name: /^(Allow|Save)/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "Permission saved." }).first()).toBeVisible({ timeout: 15_000 });
  const saved = (await app.t.su.query(`select name, lists, intents, verification->>'source' as record from ov.audiences where cardinality(lists) > 0 order by name`)).rows;
  expect(saved).toEqual([
    { name: "Blog sign-ups", lists: ["campaign:BLOG2"], intents: ["buyers_of_services"], record: null },
    { name: "Lapsed customers", lists: ["segment:LAPSED"], intents: ["existing_customers"], record: null },
    { name: "Legiit customers", lists: ["campaign:CUST1"], intents: ["existing_customers"], record: "first_party_customer_record" },
  ]);
  await page.goto(`${app.url}/accounts/getresponse`);
  await expect(form.getByLabel("Legiit customers")).toHaveValue("customers");
  await expect(form.getByLabel("Old test list")).toHaveValue("");
  await expect(form.getByLabel("Your segment of past or lapsed customers")).toHaveValue("LAPSED Lapsed customers");
  expect(p.seen.filter((x) => x.includes(MAIL) && (!x.startsWith("GET") || x.includes("/contacts")))).toEqual([]);
});
