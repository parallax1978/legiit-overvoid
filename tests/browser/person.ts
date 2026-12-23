/** What a person does and sees on the dashboard, shared by the browser tests. */
import { expect, type Page } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
import type { App } from "./support";

export async function signIn(page: Page, app: App, who: string): Promise<void> {
  await page.context().clearCookies();
  await page.goto(`${app.url}/sign-in`);
  await page.getByLabel("Email").fill(`${who}@example.test`);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** Signs in and opens one screen, as someone following a link to it does. */
export async function openAs(page: Page, app: App, who: string, path: string): Promise<void> {
  await signIn(page, app, who);
  await page.waitForLoadState("networkidle");
  await page.goto(`${app.url}${path}`);
}

export const fits = (page: Page): Promise<boolean> => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

/** The whole page, or one part of it, against WCAG 2 A and AA. */
export async function accessible(page: Page, part?: string): Promise<void> {
  // After a form sends someone to another screen its title follows a moment later.
  await page.waitForLoadState("networkidle");
  const a = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]);
  const found = await (part ? a.include(part) : a).analyze();
  expect(found.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(" ")}`)).toEqual([]);
}

/** The page's own answers to a form. Next's route announcer is an alert region too, so only the page's count. */
export const answer = (page: Page) => page.locator('main > p[role="status"]');
export const refusal = (page: Page) => page.locator('main > p[role="alert"]');

/** The menu: always there on a computer, behind its button on a phone. */
export async function openMenu(page: Page): Promise<void> {
  const button = page.getByRole("button", { name: "Open the menu" });
  if (await button.isVisible()) await button.click();
}

/** Stops or restarts all work with the control in the header, which every screen has. */
export async function pauseAll(page: Page, pause: boolean): Promise<void> {
  const word = pause ? "Pause" : "Resume";
  await page.getByRole("banner").getByRole("button", { name: word, exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: `${word} everything`, exact: true }).click();
  await expect(answer(page)).toBeVisible();
}
