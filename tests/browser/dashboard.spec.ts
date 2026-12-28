// The dashboard in a real browser, on phone and desktop sizes: invite-only sign-in, decisions waiting with entries
// that need several approvals, the second sign-in step for purchases, owner-only controls, pause everything, the
// before-and-after preview, and accessibility.
import { test, expect, type Page } from "@playwright/test";
import { accessible, answer, fits, openAs, openMenu, pauseAll, refusal, signIn } from "./person";
import { startApp, type App } from "./support";

let app: App & { items: Record<string, string> };
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  app = await startApp();
});
test.afterAll(async () => app?.stop());

const decision = (page: Page, text: string | RegExp) => page.locator("li.item", { hasText: text });

test("signed out, the dashboard sends you to sign-in; an address that is not invited gets nothing", async ({ page }) => {
  await page.goto(app.url);
  await expect(page).toHaveURL(/\/sign-in$/);
  await accessible(page);
  await signIn(page, app, "stranger");
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByText("Decisions waiting")).toHaveCount(0);
  await expect(page.getByText("Needs attention")).toHaveCount(0);
});

test("a reviewer approves the reply in a guest pitch; the entry keeps waiting for Chris", async ({ page }, info) => {
  await signIn(page, app, "reviewer");
  // One tap from the first screen to a decision: each one waiting has its own line.
  await page.locator("#needs").getByRole("link", { name: /^Open: / }).first().click();
  await expect(page.getByRole("heading", { name: "Decisions waiting (3)" })).toBeVisible();
  const guest = page.locator("li.item", { has: page.getByRole("link", { name: /Pitch proposing Chris/ }) });
  await expect(guest.locator(".req", { hasText: "Your approval of a speaking pitch" })).toContainText("decided by Chris");
  await guest.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(answer(page)).toContainText("Approved. Still waiting for: Chris's own approval.");
  await expect(page.getByRole("heading", { name: "Decisions waiting (3)" })).toBeVisible();
  expect(await fits(page)).toBe(true);
  await accessible(page);
  if (info.project.name === "phone") await page.screenshot({ path: test.info().outputPath("reviewer-phone.png"), fullPage: false });
  await page.goto(`${app.url}/settings/controls`);
  await expect(page.locator("#reviews")).toContainText("Only the owner can change a review.");
  await expect(page.locator("#reviews").getByRole("button")).toHaveCount(0);
  await accessible(page);
});

test("the before-and-after preview of a change to published content", async ({ page }) => {
  await openAs(page, app, "reviewer", `/items/${app.items.refresh}`);
  await expect(page.getByRole("heading", { name: "Live now" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "After approval" })).toBeVisible();
  await expect(page.getByText("Updated intro with verified facts.")).toBeVisible();
  expect(await fits(page)).toBe(true);
  await accessible(page);
});

test("a purchase approval needs the second sign-in step first", async ({ page }) => {
  await openAs(page, app, "approver", "/attention");
  await decision(page, "$500 placement fee").getByRole("button", { name: /second sign-in step first/ }).click();
  await expect(page).toHaveURL(/\/auth\/mfa/);
  await accessible(page);
  await page.getByRole("button", { name: "Complete second step" }).click();
  // Back at the decision, with the step recorded for this sign-in.
  await expect(page).toHaveURL(/\/attention$/);
  await openMenu(page);
  await page.locator("details.account summary").click();
  await expect(page.getByText("Second sign-in step done")).toBeVisible();
  await page.goto(`${app.url}/attention`);
  await decision(page, "$500 placement fee").getByRole("button", { name: "Approve", exact: true }).click();
  await expect(answer(page)).toContainText("Still waiting for: a reviewer's approval of the reply.");
});

test("the owner decides rule C, switches review B off and on, and can pause everything", async ({ page }) => {
  await signIn(page, app, "owner");
  // Of the three decisions waiting, one is the owner's alone: the pitch that proposes him. The others are his team's.
  const needs = page.locator("#needs");
  await expect(needs).toContainText("Pitch proposing Chris");
  await expect(needs).toContainText("Waiting for your approval");
  await expect(needs).not.toContainText(/placement fee|Legiit vs Fiverr/);
  await expect(page.locator(".home-team .team-bars li", { hasText: "To review" }).locator(".num")).toHaveText("2");
  await needs.getByRole("link", { name: /^Open: .*Pitch proposing Chris/ }).click();
  await expect(page).toHaveURL(/\/attention#item-/);
  await page.locator("li.item", { has: page.getByRole("link", { name: /Pitch proposing Chris/ }) }).getByRole("button", { name: "Approve", exact: true }).click();
  await expect(answer(page)).toHaveText("Approved.");
  await expect(page.getByRole("heading", { name: "Decisions waiting (2)" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Pitch proposing Chris/ })).toHaveCount(0);

  await page.goto(`${app.url}/settings/controls`);
  const review = (title: string) => page.locator("#reviews .setting-row", { hasText: title });
  const b = review("Review changes to published content");
  await b.getByRole("button", { name: "Turn off" }).click();
  await expect(answer(page)).toHaveText("Review changes to published content is now off.");
  await expect(review("Review replies").locator(".badge")).toHaveText("On");
  await expect(b.locator(".badge")).toHaveText("Off");
  await b.getByRole("button", { name: "Turn on" }).click();
  await expect(answer(page)).toHaveText("Review changes to published content is now on.");
  await pauseAll(page, true);
  await expect(page.getByText("Everything is paused.")).toBeVisible();
  await expect(page.locator("#pause")).toContainText("Nothing is searched, written or sent.");
  await pauseAll(page, false);
  await expect(answer(page)).toHaveText("Resumed.");
  await expect(page.getByText("Everything is paused.")).toHaveCount(0);
  await expect(page.locator("#pause .badge").first()).toHaveText("Running");
  expect(await fits(page)).toBe(true);
  await accessible(page);
  await page.goto(`${app.url}/settings/people`);
  await expect(page.getByText("Only you see this screen.")).toBeVisible();
  expect(await fits(page)).toBe(true);
  await accessible(page);
});

test("a viewer sees everything but can change nothing", async ({ page }) => {
  await signIn(page, app, "viewer");
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  // No visit has a source yet: the figure is a gap and says why, never zero.
  const visits = page.getByRole("main").getByRole("link", { name: /Visits earned/ });
  await expect(visits).toContainText("—");
  await expect(visits).toContainText("not tracked");
  // Nothing here is a viewer's to decide, and what is the owner's alone is not put to them.
  await expect(page.locator("#needs")).toContainText("Nothing needs you");
  await expect(page.getByRole("banner").getByRole("button", { name: "Pause", exact: true })).toHaveCount(0);
  await page.goto(`${app.url}/attention`);
  await expect(page.getByRole("heading", { name: /Decisions waiting/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Approve/ })).toHaveCount(0);
  await page.goto(`${app.url}/settings/controls`);
  await expect(page.getByText("Pausing needs the operator role.")).toBeVisible();
  await expect(page.locator("main").getByRole("button")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "People" })).toHaveCount(0);
  await page.goto(`${app.url}/settings/people`);
  await expect(page.getByRole("heading", { name: "Nothing here" })).toBeVisible();
  await expect(page.getByText("@example.test")).toHaveCount(0);
  await page.goto(`${app.url}/ask`);
  await expect(page.locator("#chat")).toContainText("The chat is off");
  await expect(page.locator("#chat")).toContainText("No chat model is chosen.");
});

test("an operator binds an account a sign-in found; Chris's personal accounts and keys are his alone", async ({ page }) => {
  // Google's own app details are the owner's to enter; without them no sign-in is offered.
  await openAs(page, app, "operator", "/accounts/youtube");
  await expect(page.locator("#step-enter_app")).toContainText("Only the owner can enter these details. They are not saved yet.");
  await expect(page.locator('a[href^="/api/connect/google/start"]')).toHaveCount(0);
  const legiit = page.locator("#account li", { hasText: "Legiit on YouTube" });
  const chris = page.locator("#account li", { hasText: "Chris on YouTube" });
  await expect(chris.first()).toBeVisible();
  await expect(chris.getByRole("button")).toHaveCount(0);

  await page.goto(`${app.url}/accounts/x`);
  await expect(page.locator("main").getByRole("link", { name: "Connect with X", exact: true })).toHaveAttribute("href", /^\/api\/connect\/x\/start\?identity=legiit&/);
  await expect(page.locator('a[href*="identity=chris_personal"]')).toHaveCount(0);

  // Without a vault nothing can be stored, and the page says so instead of failing.
  await page.goto(`${app.url}/accounts/bluesky`);
  const key = page.locator("form", { has: page.locator('input[name="secret"]') });
  await key.getByText("More options").click();
  await expect(key.getByRole("combobox", { name: "Whose account is it?" }).locator("option")).toHaveText(["Legiit"]);
  await key.locator('input[name="externalId"]').fill("legiit.example.test");
  await key.locator('input[name="secret"]').fill("not-a-real-app-password");
  await key.getByRole("button", { name: "Connect Bluesky" }).click();
  await expect(refusal(page)).toContainText("no vault");

  await page.goto(`${app.url}/accounts/youtube`);
  await legiit.getByRole("button", { name: /^Use this account/ }).click();
  await expect(answer(page)).toContainText("until you save that, nothing runs on it");
  await expect(page.locator("#account li", { hasText: "Legiit on YouTube" }).locator(".badge").first()).toHaveText("No permission yet");
  expect((await app.t.su.query(`select identity from ov.accounts where external_id = 'UC-legiit'`)).rows).toEqual([{ identity: "legiit" }]);
  expect((await app.t.su.query(`select count(*)::int as n from ov.grants g join ov.accounts a on a.id = g.account_id where a.external_id = 'UC-legiit'`)).rows[0].n).toBe(0);
  expect(await fits(page)).toBe(true);
  await accessible(page);
});

test("the owner can bind his own account", async ({ page }) => {
  await openAs(page, app, "owner", "/accounts/youtube");
  await page.locator("#account li", { hasText: "Chris on YouTube" }).first().getByRole("button", { name: /^Use this account/ }).click();
  await expect(answer(page)).toContainText("until you save that, nothing runs on it");
  expect((await app.t.su.query(`select identity from ov.accounts where external_id = 'UC-chris'`)).rows).toEqual([{ identity: "chris_personal" }]);
});

test("the owner records an event; it is listed as unverified until a job reads its page", async ({ page }) => {
  await openAs(page, app, "owner", "/settings/facts?show=event");
  await page.locator("#new-event summary").click();
  const form = page.getByRole("form", { name: "Add an event" });
  await form.getByLabel("Title, as its page shows it").fill("Agency Growth Live");
  await form.getByLabel("Starts at").fill("2027-03-04T17:00:00Z");
  await form.getByLabel("Source page").fill("https://events.example.org/agency-growth-live");
  await form.getByLabel("The words on that page that prove it").fill("Join us online on 4 March 2027");
  await form.getByLabel("Legiit Command Center").check();
  await accessible(page);
  await form.getByRole("button", { name: "Record event" }).click();
  await expect(answer(page)).toContainText("Recorded event.agency-growth-live-2027-03-04 as unverified.");
  await page.goto(`${app.url}/settings/facts?show=event`);
  const item = page.locator("#facts li.item", { hasText: "Agency Growth Live" });
  await expect(item).toContainText(/Starts (4 Mar|Mar 4).*2027/);
  await expect(item).toContainText("Not checked yet");
  await expect(item).toContainText("Never confirmed");
  await expect(item.getByRole("link", { name: "events.example.org" })).toHaveAttribute("href", "https://events.example.org/agency-growth-live");
  await expect(item).toContainText("its source page has not been read yet");
  expect(await fits(page)).toBe(true);
  await accessible(page);
  // A viewer sees it and cannot record.
  await openAs(page, app, "viewer", "/settings/facts?show=event");
  await expect(page.locator("#facts li.item", { hasText: "Agency Growth Live" })).toContainText("Not checked yet");
  await expect(page.locator("#new-event")).toHaveCount(0);
  await expect(page.locator("#new-claim")).toHaveCount(0);
});

test("the owner records an operating value only with its basis; staff cannot", async ({ page }) => {
  await openAs(page, app, "owner", "/learning?view=values");
  const form = page.getByRole("form", { name: "Record an operating value" });
  await page.locator("#record-form > summary").click();
  await form.getByLabel("Choice", { exact: true }).selectOption("scheduler.pulse_interval_seconds");
  await form.getByLabel("Value", { exact: true }).fill("300");
  await form.getByLabel("Unit", { exact: true }).fill("seconds");
  await form.getByLabel("How you worked it out", { exact: true }).fill("every five minutes");
  await form.getByLabel("What would change it", { exact: true }).fill("observed latency");
  await form.getByLabel("Reason", { exact: true }).fill("a common default");
  await form.getByLabel("How uncertain it is", { exact: true }).fill("high");
  await form.getByLabel("Where it holds", { exact: true }).fill("this deployment");
  await form.getByRole("button", { name: "Record this version" }).click();
  await expect(refusal(page)).toContainText("the scheduler interval needs the selected host's documented scheduling");

  // What was typed is still there, so it is corrected and not entered again.
  await expect(form.getByLabel("Reason", { exact: true })).toHaveValue("a common default");
  await form.getByLabel("Choice", { exact: true }).selectOption("scheduler.pulse_interval_seconds");
  await form.getByLabel("Value", { exact: true }).fill("120");
  await form.getByLabel("Unit", { exact: true }).fill("seconds");
  await form.getByLabel("Source page", { exact: true }).fill("https://vercel.com/docs/cron-jobs");
  await form.getByLabel("Source title", { exact: true }).fill("Cron jobs");
  await form.getByLabel("Read on", { exact: true }).fill("2027-01-04");
  await form.getByLabel("Metric", { exact: true }).fill("dispatch pickup latency p95");
  await form.getByLabel("Window", { exact: true }).fill("last 7 days");
  await form.getByLabel("Observations", { exact: true }).fill("2016");
  await form.getByLabel("What it showed", { exact: true }).fill("p95 412 seconds against a 300-second need");
  await form.getByLabel("How you worked it out", { exact: true }).fill("tightest pickup need within the host minimum");
  await form.getByLabel("What would change it", { exact: true }).fill("p95 pickup latency, missed windows, empty runs");
  await form.getByLabel("Reason", { exact: true }).fill("Dispatch pickups ran late at 300 seconds; the host supports one minute.");
  await form.getByLabel("How uncertain it is", { exact: true }).fill("medium: one week of runs");
  await form.getByLabel("Where it holds", { exact: true }).fill("this deployment");
  await form.getByRole("button", { name: "Record this version" }).click();
  await expect(answer(page)).toContainText(/Recorded version \d+\./);
  await accessible(page);
  // Staff see the values and their basis, and no form.
  await openAs(page, app, "reviewer", "/learning?view=values");
  await expect(page.getByText("Dispatch pickups ran late at 300 seconds; the host supports one minute.")).toBeAttached();
  await expect(page.getByRole("button", { name: "Record this version" })).toHaveCount(0);
});

test("the dead-letter list: everyone sees it, only an operator replays a job", async ({ page }) => {
  await openAs(page, app, "viewer", "/settings/diagnostics");
  const dl = page.locator("#dead-letter");
  await expect(dl).toContainText("Produce");
  await expect(dl).toContainText("model call timed out");
  await expect(dl.getByRole("button")).toHaveCount(0);
  // The old address of the list still opens it.
  await openAs(page, app, "operator", "/#dead-letter");
  await expect(page).toHaveURL(/\/settings\/diagnostics#dead-letter$/);
  await accessible(page);
  await dl.getByRole("button", { name: "Run again" }).click();
  await expect(answer(page)).toContainText(/produce job/i);
  await expect(dl).toContainText("Nothing has stopped");
  expect((await app.t.su.query(`select state, replays from ov.jobs where key = 'produce:browser-dead'`)).rows[0]).toEqual({ state: "queued", replays: 1 });
});

test("staff lists: everyone sees them; an instruction editor saves one and discovery reads it", async ({ page }) => {
  await openAs(page, app, "viewer", "/settings/lists");
  const watched = page.locator("#list-watched_pages");
  await expect(watched).toContainText("None yet.");
  await expect(page.locator("main").getByRole("button")).toHaveCount(0);
  await openAs(page, app, "owner", "/settings/lists");
  await accessible(page);
  await watched.getByRole("textbox", { name: "Watched pages" }).fill("https://example.org/resources\nnot a page");
  await watched.getByRole("button", { name: "Save watched pages" }).click();
  await expect(refusal(page)).toContainText("Line 2 is not a web address");
  // The list as typed is kept for the correction.
  await expect(watched.getByRole("textbox", { name: "Watched pages" })).toHaveValue("https://example.org/resources\nnot a page");
  await watched.getByRole("textbox", { name: "Watched pages" }).fill("https://example.org/resources\nhttps://example.net/best-seo-tools");
  await watched.getByRole("button", { name: "Save watched pages" }).click();
  await expect(answer(page)).toContainText("Watched pages saved (2)");
  await expect(watched.locator(".badge")).toHaveText("2 items");
  expect((await app.t.su.query(`select items from ov.staff_lists where key = 'watched_pages'`)).rows[0].items).toEqual(["https://example.org/resources", "https://example.net/best-seo-tools"]);
});

test("exports: the activity CSV keeps formulas inert, an article's CMS export carries its checklist, and neither is open to a signed-out caller", async ({ page, request }) => {
  for (const path of ["/export/activity", `/work/${app.items.article}/cms/${app.items.articleVersion}`]) {
    const r = await request.get(`${app.url}${path}`, { maxRedirects: 0 });
    expect(r.status()).toBe(401);
    expect(await r.text()).not.toContain("HYPERLINK");
  }
  await openAs(page, app, "viewer", "/activity?view=all");
  const [csv] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Last 7 days" }).click()]);
  expect(csv.suggestedFilename()).toMatch(/^overvoid-activity-\d{4}-\d{2}-\d{2}-7d\.csv$/);
  const text = await (await import("node:fs/promises")).readFile((await csv.path())!, "utf8");
  expect(text.startsWith("\uFEFFUpdated (UTC),Channel,Operation,")).toBe(true);
  expect(text).toContain(`"'=HYPERLINK(""https://evil.test"",""hire an SEO freelancer"")"`);
  expect(text).not.toMatch(/(^|,)=HYPERLINK/m);
  expect(text).toContain("blog.posts.create,original,scheduled");

  await page.goto(`${app.url}/work/${app.items.article}`);
  await accessible(page);
  expect(await fits(page)).toBe(true);
  const [cms] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "CMS export (JSON)" }).click()]);
  expect(cms.suggestedFilename()).toBe("how-to-hire-an-seo-freelancer-v1.cms.json");
  const doc = JSON.parse(await (await import("node:fs/promises")).readFile((await cms.path())!, "utf8"));
  expect(doc).toMatchObject({ format: "overvoid.cms-export.v1", evidence: "assisted", title: "How to hire an SEO freelancer", imageAlt: "A hiring checklist" });
  expect(doc.claims).toEqual([{ key: "browser_orders_total", value: "over one million orders since 2018", status: "verified", sources: [{ url: "https://legiit.com/about", readAt: "2026-12-19" }] }]);
  expect(doc.checklist.every((c: { ok: boolean }) => c.ok)).toBe(true);
});
