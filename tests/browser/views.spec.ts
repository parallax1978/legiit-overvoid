/**
 * Every screen of the dashboard, as a person uses it: each opens on its own address, fits the window from 320 to 1440
 * pixels, reads well in light and dark, and can be left for any other by the menu. The first visit works with nothing
 * connected: a draft within two taps, a blocker that leads to its own setup, and no way to send a private preview.
 * Old bookmarks land in the right place. Every figure and state comes from the seeded records.
 */
import { expect, test, type Page } from "@playwright/test";
import { accessible, fits, openAs, openMenu, signIn } from "./person";
import { seedDiscovery } from "./seed";
import { startApp, type App } from "./support";

test.describe.configure({ mode: "serial" });

let app: App & { items: Record<string, string> };
let bare: App;
let ids: Awaited<ReturnType<typeof seedDiscovery>>;
test.beforeAll(async () => {
  app = await startApp({ OV_CMO_MODEL: "" }, { prepare: async (t) => void (ids = await seedDiscovery(t)) });
  // The first day: nothing connected, no app details on the host, one private draft made from a real request.
  bare = await startApp({ OV_CMO_MODEL: "", OV_OAUTH_X_CLIENT_ID: "", OV_OAUTH_X_CLIENT_SECRET: "" }, { bare: true, vault: true, prepare: async (t) => void (await seedDiscovery(t)) });
});
test.afterAll(async () => {
  await app?.stop();
  await bare?.stop();
});

const SCREENS: Array<[path: string, heading: string]> = [
  ["/", "Overview"], ["/attention", "Needs attention"], ["/opportunities", "Opportunities"], ["/content", "Content"], ["/activity", "Activity"],
  ["/results", "Results"], ["/learning", "Learning"], ["/spending", "Spending"], ["/accounts", "Accounts"], ["/ask", "Ask Overvoid"], ["/settings", "Settings"],
];
const DEEPER = [
  "/briefing", "/attention?view=problems", "/opportunities?view=sources", "/activity?view=upcoming", "/learning?view=values", "/accounts?show=publishing", "/accounts?show=tracking",
  "/accounts/ai", "/accounts/x", "/accounts/forum", "/accounts/facebook", "/accounts/matomo", "/accounts/ga4", "/accounts/clicky", "/accounts/getresponse", "/accounts/alerts", "/accounts/blog",
  "/settings/direction", "/settings/instructions", "/settings/priorities", "/settings/facts", "/settings/lists", "/settings/controls", "/settings/brand", "/settings/people", "/settings/developers", "/settings/diagnostics",
];

/** Moves by the menu, so each step also proves that the screen before it can be left. The chat is in the header. */
async function go(page: Page, name: string): Promise<void> {
  if (name === "Ask Overvoid") return page.getByRole("banner").getByRole("link", { name }).click();
  await openMenu(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: new RegExp(`^${name}\\b`) }).click();
}

test("every main screen is one press away in the menu, and each can be left for the next", async ({ page }) => {
  test.setTimeout(120_000);
  const crashes: string[] = [];
  page.on("pageerror", (e) => crashes.push(e.message));
  await signIn(page, app, "owner");
  for (const [path, heading] of [...SCREENS.slice(1), SCREENS[0]!]) {
    await go(page, heading);
    await expect(page, heading).toHaveURL(new RegExp(`${path.replace("?", "\\?")}$`));
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await expect(page).toHaveTitle(`${heading} · Legiit Overvoid`);
  }
  // Within Settings, and out again: the row of sections scrolls itself into view and must not break the way back.
  for (const section of ["Priorities", "Diagnostics", "Brand and sender"]) {
    await go(page, "Settings");
    await page.getByRole("main").getByRole("link", { name: new RegExp(`^${section}`) }).first().click();
    await expect(page.getByRole("heading", { level: 1, name: section })).toBeVisible();
    await go(page, "Overview");
    await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  }
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "Brand and sender" })).toBeVisible();
  expect(crashes).toEqual([]);
});

const LOOKS: Record<string, () => string[]> = {
  "the main screens": () => SCREENS.map(([p]) => p),
  "accounts and their setup": () => DEEPER.filter((p) => p.startsWith("/accounts")),
  "settings, lists and details": () => [...DEEPER.filter((p) => !p.startsWith("/accounts")), `/work/${ids.draft}`, `/opportunities/${ids.opportunity}`, `/items/${app.items.guest}`, `/items/${app.items.refresh}`],
};
for (const [what, paths] of Object.entries(LOOKS)) {
  test(`${what}: each fits its window and passes the accessibility rules in light and dark`, async ({ page }, info) => {
    test.setTimeout(240_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await signIn(page, app, "owner");
    await page.waitForLoadState("networkidle");
    const narrow = info.project.name === "phone" ? { width: 320, height: 640 } : { width: 1440, height: 970 };
    const usual = page.viewportSize()!;
    const problems: string[] = [];
    for (const path of paths()) {
      await page.emulateMedia({ colorScheme: "light" });
      const r = await page.goto(`${app.url}${path}`);
      expect(r!.status(), path).toBe(200);
      await expect(page.getByRole("heading", { level: 1 }), path).toHaveCount(1);
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        // Measured once the colours have settled, not half way between the two.
        await page.evaluate(async () => {
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          await Promise.allSettled(document.getAnimations().map((a) => a.finished));
        });
        await accessible(page).catch((e: Error) => problems.push(`${path} ${scheme}: ${e.message.replace(/\s+/g, " ").slice(0, 500)}`));
      }
      for (const size of [usual, narrow]) {
        await page.setViewportSize(size);
        if (!(await fits(page))) problems.push(`${path}: wider than ${size.width}`);
      }
      await page.setViewportSize(usual);
    }
    expect(problems).toEqual([]);
  });
}

test("the first visit, with nothing connected: a whole draft within two taps, and why it has not been sent", async ({ page }) => {
  await signIn(page, bare, "owner");
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  // Nothing may publish: the Publish stage says so in a word.
  await expect(page.getByRole("main").getByRole("link", { name: /^Publish: Off/ })).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Latest draft" }).click();
  await expect(page).toHaveURL(/\/work\//);
  const main = page.getByRole("main");
  await expect(main.getByText("Private preview").first()).toBeVisible();
  await expect(main.locator(".post-text").first()).not.toBeEmpty();
  await expect(main.getByRole("heading", { name: "Why this draft?" })).toBeVisible();
  await expect(main.getByRole("heading", { name: /Why hasn.t this been sent\?/ })).toBeVisible();
  // A private preview has nothing that could send it, and nothing was sent by looking.
  for (const name of [/publish/i, /^send/i, /^post/i, /^approve/i]) await expect(main.getByRole("button", { name })).toHaveCount(0);
  expect((await bare.t.su.query(`select count(*)::int as n from ov.actions where state not in ('retired', 'voided')`)).rows[0].n).toBe(0);
  // From the blocker to the choice of an account, then to one provider's own steps.
  await main.getByRole("link", { name: "See publishing options" }).click();
  await expect(page).toHaveURL(/\/accounts\?show=publishing/);
  await expect(page.getByRole("main")).toContainText("Connecting alone grants no permission to post.");
  // The first choices are accounts a business usually has; Bluesky is never put forward as one.
  await expect(page.getByRole("main").locator(".int-grid").first()).not.toContainText(/bluesky/i);
  await page.getByRole("main").getByRole("link", { name: /^(View setup|Set up|Continue setup)/ }).first().click();
  await expect(page).toHaveURL(/\/accounts\/[a-z0-9]+$/);
  await expect(page.getByRole("heading", { name: "Set it up" }).first()).toBeVisible();
});

test("from missing tracking straight to its setup; visits read as untracked, never as zero", async ({ page }) => {
  await openAs(page, bare, "owner", "/results");
  const main = page.getByRole("main");
  await expect(main).toContainText(/not (tracked|measured|connected)|untracked/i);
  await main.getByRole("link", { name: /tracking|analytics/i }).first().click();
  await expect(page).toHaveURL(/\/accounts/);
  await expect(page.getByRole("main")).toContainText(/Clicky|Google Analytics/);
  // Legiit's own Matomo is offered there too, as the source to connect first.
  await expect(page.getByRole("main")).toContainText("Matomo");
});

test("old bookmarks open the screen that now holds that section", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, app, "owner");
  await page.waitForLoadState("networkidle");
  for (const [old, now] of [
    ["/#connections", /\/accounts$/], ["/#setup", /\/settings\/brand$/], ["/#previews", /\/content$/], ["/#considered", /\/opportunities$/], ["/#watching", /\/opportunities\?view=sources$/],
    ["/#outages", /\/results#outages$/], ["/#dead-letter", /\/settings\/diagnostics#dead-letter$/], ["/#decisions", /\/attention$/], ["/#controls", /\/settings\/controls$/], ["/#chat", /\/ask$/],
    ["/#costs", /\/spending$/], ["/#models", /\/accounts\/ai$/],
    // The sections the Overview held before it became one screen are in the full briefing.
    ["/#blocked", /\/briefing#blocked$/], ["/#recommendations", /\/briefing#recommendations$/],
  ] as const) {
    await page.goto("about:blank");
    await page.goto(`${app.url}${old}`);
    await expect(page, old).toHaveURL(now);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  }
});

test("a signed-out visitor is sent to sign in and comes back to the screen they asked for", async ({ page }) => {
  await page.context().clearCookies();
  await page.goto(`${app.url}/accounts/x`);
  await expect(page).toHaveURL(/\/sign-in/);
  await accessible(page);
  expect(await fits(page)).toBe(true);
  await page.getByLabel("Email").fill("owner@example.test");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/accounts\/x$/);
  // An old bookmark survives sign-in too, with the part only the browser knows.
  await page.context().clearCookies();
  await page.goto("about:blank");
  await page.goto(`${app.url}/#connections`);
  await page.getByLabel("Email").fill("owner@example.test");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/accounts$/);
});

test("the keyboard reaches the content, the menu and the pause control, and always shows where it is", async ({ page }, info) => {
  await openAs(page, app, "owner", "/");
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: /skip to/i });
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  if (info.project.name === "phone") {
    await page.getByRole("button", { name: "Open the menu" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Open the menu" })).toBeFocused();
  }
  const pause = page.getByRole("banner").getByRole("button", { name: "Pause", exact: true });
  await pause.focus();
  expect(await pause.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(pause).toBeFocused();
});

test("looking at a screen changes nothing: no work, no model call, no charge, no message", async ({ page }) => {
  const state = async () => (await app.t.su.query(`select (select count(*) from ov.jobs)::int as jobs, (select count(*) from ov.actions)::int as actions, (select count(*) from ov.role_runs)::int as runs, (select count(*) from ov.costs)::int as costs, (select count(*) from ov.audit_log)::int as audit`)).rows[0];
  await signIn(page, app, "owner");
  await page.waitForLoadState("networkidle");
  const before = await state();
  for (const [path] of SCREENS) await page.goto(`${app.url}${path}`);
  await page.goto(`${app.url}/accounts/ai`);
  expect(await state()).toEqual(before);
});

test("each role sees what it may, and is told why it cannot do the rest", async ({ page }) => {
  test.setTimeout(120_000);
  for (const who of ["viewer", "reviewer", "approver", "operator"]) {
    await openAs(page, app, who, "/accounts/x");
    // An app's own ID and secret are the owner's; nobody else is even shown the boxes.
    await expect(page.getByRole("main").locator('input[type="password"]'), who).toHaveCount(0);
    await page.goto(`${app.url}/settings/priorities`);
    await expect(page.getByRole("main").getByRole("button", { name: /save/i }), who).toHaveCount(0);
    await page.goto(`${app.url}/settings/people`);
    await expect(page.getByRole("heading", { name: "Nothing here" }), who).toBeVisible();
    expect(await page.content(), who).not.toContain("owner@example.test");
    const pause = page.getByRole("banner").getByRole("button", { name: "Pause", exact: true });
    await expect(pause, who).toHaveCount(who === "operator" ? 1 : 0);
  }
});
