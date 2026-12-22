// The dashboard in a real browser, on phone and desktop sizes: invite-only sign-in, decisions waiting with entries
// that need several approvals, the second sign-in step for purchases, owner-only controls, pause everything, the
// before-and-after preview, and accessibility.
import { test, expect, type Page } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
import { startApp, type App } from "./support";

let app: App & { items: Record<string, string> };
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  app = await startApp();
});
test.afterAll(async () => app?.stop());

async function signIn(page: Page, who: string) {
  await page.context().clearCookies();
  await page.goto(`${app.url}/sign-in`);
  await page.getByLabel("Email").fill(`${who}@example.test`);
  await page.getByRole("button", { name: "Sign in" }).click();
}

const noHorizontalScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test("signed out, the dashboard sends you to sign-in; an address that is not invited gets nothing", async ({ page }) => {
  await page.goto(app.url);
  await expect(page).toHaveURL(/\/sign-in$/);
  await signIn(page, "stranger");
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByText("Decisions waiting")).toHaveCount(0);
});

test("a reviewer approves review A on a guest reply; the entry keeps waiting for Chris", async ({ page }, info) => {
  await signIn(page, "reviewer");
  await expect(page.getByRole("heading", { name: /Decisions waiting \(3\)/ })).toBeVisible();
  const guest = page.locator("li.item", { has: page.getByRole("link", { name: /Pitch proposing Chris/ }) });
  await expect(guest.getByText("Rule C · pitch proposing Chris (owner only)")).toBeVisible();
  await guest.getByRole("button", { name: /^Approve review A$/ }).click();
  await expect(page.getByRole("status")).toContainText("Still waiting for: Chris (rule C)");
  await expect(page.getByRole("heading", { name: /Decisions waiting \(3\)/ })).toBeVisible();
  await expect(page.locator("#controls").getByRole("button", { name: /Turn (off|on)/ })).toHaveCount(0);
  expect(await noHorizontalScroll(page)).toBe(true);
  const a11y = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(a11y.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  if (info.project.name === "phone") await page.screenshot({ path: test.info().outputPath("reviewer-phone.png"), fullPage: false });
});

test("the before-and-after preview of a change to published content", async ({ page }) => {
  await signIn(page, "reviewer");
  await page.goto(`${app.url}/items/${app.items.refresh}`);
  await expect(page.getByRole("heading", { name: "Live now" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "After approval" })).toBeVisible();
  await expect(page.getByText("Updated intro with verified facts.")).toBeVisible();
  const a11y = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(a11y.violations.map((v) => v.id)).toEqual([]);
});

test("a purchase approval needs the second sign-in step first", async ({ page }) => {
  await signIn(page, "approver");
  const fee = page.locator("li.item", { hasText: "$500 placement fee" });
  await fee.getByRole("button", { name: /second sign-in step first/ }).click();
  await expect(page).toHaveURL(/\/auth\/mfa/);
  await page.getByRole("button", { name: "Complete second step" }).click();
  await expect(page.getByText("second step done")).toBeVisible();
  await page.locator("li.item", { hasText: "$500 placement fee" }).getByRole("button", { name: /^Approve purchase$/ }).click();
  await expect(page.getByRole("status")).toContainText("Still waiting for: review A");
});

test("the owner decides rule C, switches review B off and on, and can pause everything", async ({ page }) => {
  await signIn(page, "owner");
  const guest = page.locator("li.item", { has: page.getByRole("link", { name: /Pitch proposing Chris/ }) });
  if ((await guest.count()) > 0) {
    await guest.getByRole("button", { name: /^Approve/ }).click();
    await expect(page.getByRole("status")).toHaveText("Approved.");
  }
  await expect(page.getByRole("link", { name: /Pitch proposing Chris/ })).toHaveCount(0);
  const b = page.locator("#controls li", { hasText: "Review B" });
  await b.getByRole("button", { name: "Turn off" }).click();
  await expect(page.getByRole("status")).toHaveText("Review B is now off.");
  await expect(page.locator("#controls li", { hasText: "Review A" })).toContainText("on");
  await page.locator("#controls li", { hasText: "Review B" }).getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByRole("status")).toHaveText("Review B is now on.");
  await page.getByRole("button", { name: "Pause everything" }).click();
  await expect(page.getByText("Everything is paused.")).toBeVisible();
  await page.getByRole("button", { name: "Resume everything" }).click();
  await expect(page.getByText("Running.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "People and roles (owner only)" })).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
});

test("a viewer sees everything but can change nothing", async ({ page }) => {
  await signIn(page, "viewer");
  await expect(page.getByRole("heading", { name: /Decisions waiting/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Approve/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Pause everything" })).toHaveCount(0);
  await expect(page.getByText("Pausing needs the operator role.")).toBeVisible();
  await expect(page.getByRole("heading", { name: /People and roles/ })).toHaveCount(0);
  await expect(page.getByText("Visits: unknown.").first()).toBeVisible();
  await expect(page.locator("#chat")).toContainText("Off: no chat model is configured (OV_CMO_MODEL).");
});

test("an operator binds an account a sign-in found; Chris's personal accounts and keys are his alone", async ({ page }) => {
  await signIn(page, "operator");
  const acc = page.locator("#connections");
  const legiit = acc.locator("li.item", { hasText: "Legiit on YouTube" });
  const chris = acc.locator("li.item", { hasText: "Chris on YouTube" });
  await expect(chris).toBeVisible();
  await expect(chris.getByRole("button", { name: /^Bind/ })).toHaveCount(0);
  await acc.getByText("Connect an account").click();
  await expect(acc.getByRole("link", { name: "Connect for Legiit" })).toHaveAttribute("href", "/api/connect/x/start?identity=legiit");
  await expect(acc.getByRole("link", { name: "Connect for Chris personal" })).toHaveCount(0);
  await expect(acc.getByText(/needs OV_OAUTH_GOOGLE_CLIENT_ID/)).toBeVisible();
  await expect(acc.getByRole("combobox", { name: "For" }).locator("option")).toHaveText(["Legiit"]);
  // Without a vault nothing can be stored, and the page says so instead of failing.
  await acc.getByLabel("Provider").selectOption("bluesky");
  await acc.getByLabel(/^Account/).fill("legiit.example.test");
  await acc.getByLabel("Key, token or app password").fill("not-a-real-app-password");
  await acc.getByRole("button", { name: "Store in the vault" }).click();
  await expect(page.locator("p.error")).toContainText("no vault");
  await legiit.getByRole("button", { name: "Bind for Legiit" }).click();
  await expect(page.getByRole("status")).toContainText("Bound youtube:UC-legiit. Tick what it may do below and press Grant; until then nothing runs on it.");
  await expect(acc.locator("li.item", { hasText: "Legiit on YouTube" }).getByText("Not granted: nothing runs on this account.")).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
  const a11y = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(a11y.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
});

test("the owner can bind his own account", async ({ page }) => {
  await signIn(page, "owner");
  const chris = page.locator("#connections li.item", { hasText: "Chris on YouTube" }).first();
  await chris.getByRole("button", { name: "Bind for Chris personal" }).click();
  await expect(page.getByRole("status")).toContainText("Bound youtube:UC-chris.");
});


test("the owner records an event; it is listed as unverified until a job reads its page", async ({ page }) => {
  await signIn(page, "owner");
  const facts = page.locator("#facts");
  await facts.getByText("Record an event").click();
  const form = facts.locator("form", { has: page.getByRole("button", { name: "Record event" }) });
  await form.getByLabel("Title, as the page shows it").fill("Agency Growth Live");
  await form.getByLabel("Starts at").fill("2027-03-04T17:00:00Z");
  await form.getByLabel("Source page").fill("https://events.example.org/agency-growth-live");
  await form.getByLabel("Excerpt copied from the page").fill("Join us online on 4 March 2027");
  await form.getByLabel("Legiit Command Center").check();
  await form.getByRole("button", { name: "Record event" }).click();
  await expect(page.getByRole("status")).toContainText("Recorded event.agency-growth-live-2027-03-04 as unverified.");
  const item = page.locator("#facts li.item", { hasText: "Agency Growth Live" });
  await expect(item).toContainText("starts 2027-03-04T17:00:00Z");
  await expect(item).toContainText("Status: unverified · last verified never");
  await expect(item.getByRole("link", { name: "https://events.example.org/agency-growth-live" })).toBeVisible();
  await expect(item).toContainText("its source page has not been read yet");
  expect(await noHorizontalScroll(page)).toBe(true);
  const a11y = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(a11y.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  // A viewer sees it and cannot record.
  await signIn(page, "viewer");
  await expect(page.locator("#facts li.item", { hasText: "Agency Growth Live" })).toContainText("Status: unverified");
  await expect(page.locator("#facts").getByText("Record an event")).toHaveCount(0);
});

test("the owner records an operating value only with its basis; staff cannot", async ({ page }) => {
  await signIn(page, "owner");
  const learning = page.locator("#learning");
  await learning.getByText(/Operating choices and their basis/).click();
  const form = learning.locator("form", { has: page.getByRole("button", { name: "Record this version" }) });
  await form.getByLabel("Choice", { exact: true }).selectOption("scheduler.pulse_interval_seconds");
  await form.getByLabel("Value", { exact: true }).fill("300");
  await form.getByLabel("Unit", { exact: true }).fill("seconds");
  await form.getByLabel("Method", { exact: true }).fill("every five minutes");
  await form.getByLabel("Changes when", { exact: true }).fill("observed latency");
  await form.getByLabel("Rationale", { exact: true }).fill("a common default");
  await form.getByLabel("Uncertainty", { exact: true }).fill("high");
  await form.getByLabel("Applies to", { exact: true }).fill("this deployment");
  await form.getByRole("button", { name: "Record this version" }).click();
  await expect(page.locator("p.error[role=alert]")).toContainText("the scheduler interval needs the selected host's documented scheduling");

  await learning.getByText(/Operating choices and their basis/).click();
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
  await form.getByLabel("Method", { exact: true }).fill("tightest pickup need within the host minimum");
  await form.getByLabel("Changes when", { exact: true }).fill("p95 pickup latency, missed windows, empty runs");
  await form.getByLabel("Rationale", { exact: true }).fill("Dispatch pickups ran late at 300 seconds; the host supports one minute.");
  await form.getByLabel("Uncertainty", { exact: true }).fill("medium: one week of runs");
  await form.getByLabel("Applies to", { exact: true }).fill("this deployment");
  await form.getByRole("button", { name: "Record this version" }).click();
  await expect(page.getByRole("status")).toContainText(/Recorded version \d+\./);
  const a11y = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(a11y.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  // Staff see the values and their basis, and no form.
  await signIn(page, "reviewer");
  await expect(page.locator("#learning").getByRole("button", { name: "Record this version" })).toHaveCount(0);
});

test("the dead-letter list: everyone sees it, only an operator replays a job", async ({ page }) => {
  await signIn(page, "viewer");
  const dl = page.locator("#dead-letter");
  await dl.locator("summary").click();
  await expect(dl).toContainText("produce");
  await expect(dl).toContainText("model call timed out");
  await expect(dl.getByRole("button", { name: "Replay" })).toHaveCount(0);
  await signIn(page, "operator");
  await page.locator("#dead-letter summary").click();
  const a11y = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(a11y.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  await page.locator("#dead-letter").getByRole("button", { name: "Replay" }).click();
  await expect(page.getByRole("status")).toContainText("Replayed: the produce job");
  await expect(page.locator("#dead-letter")).toHaveCount(0);
  expect((await app.t.su.query(`select state, replays from ov.jobs where key = 'produce:browser-dead'`)).rows[0]).toEqual({ state: "queued", replays: 1 });
});

test("staff lists: everyone sees them; an instruction editor saves one and discovery reads it", async ({ page }) => {
  await signIn(page, "viewer");
  const seen = page.locator("#instructions details", { has: page.locator("summary", { hasText: "Watched pages" }) });
  await seen.locator("summary").click();
  await expect(seen.getByText("None yet.")).toBeVisible();
  await expect(page.locator("#instructions").getByRole("button", { name: "Save watched pages" })).toHaveCount(0);
  await signIn(page, "owner");
  const watched = page.locator("#instructions details", { has: page.locator("summary", { hasText: "Watched pages" }) });
  await watched.locator("summary").click();
  const a11y = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(a11y.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  await watched.getByLabel("Watched pages").fill("https://example.org/resources\nnot a page");
  await watched.getByRole("button", { name: "Save watched pages" }).click();
  await expect(page.locator('p.error[role="alert"]')).toContainText("Line 2 is not a web address");
  const again = page.locator("#instructions details", { has: page.locator("summary", { hasText: "Watched pages" }) });
  if (!(await again.getAttribute("open"))) await again.locator("summary").click();
  await again.getByLabel("Watched pages").fill("https://example.org/resources\nhttps://example.net/best-seo-tools");
  await again.getByRole("button", { name: "Save watched pages" }).click();
  await expect(page.getByRole("status")).toContainText("Watched pages saved (2)");
  await expect(page.locator("#instructions summary", { hasText: "Watched pages" })).toContainText("2 items");
  expect((await app.t.su.query(`select items from ov.staff_lists where key = 'watched_pages'`)).rows[0].items).toEqual(["https://example.org/resources", "https://example.net/best-seo-tools"]);
});

test("exports: the activity CSV keeps formulas inert, an article's CMS export carries its checklist, and neither is open to a signed-out caller", async ({ page, request }) => {
  for (const path of ["/export/activity", `/work/${app.items.article}/cms/${app.items.articleVersion}`]) {
    const r = await request.get(`${app.url}${path}`, { maxRedirects: 0 });
    expect(r.status()).toBe(401);
    expect(await r.text()).not.toContain("HYPERLINK");
  }
  await signIn(page, "viewer");
  const [csv] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: /Download every action of the last 7 days/ }).click()]);
  expect(csv.suggestedFilename()).toMatch(/^overvoid-activity-\d{4}-\d{2}-\d{2}-7d\.csv$/);
  const text = await (await import("node:fs/promises")).readFile((await csv.path())!, "utf8");
  expect(text.startsWith("\uFEFFUpdated (UTC),Channel,Operation,")).toBe(true);
  expect(text).toContain(`"'=HYPERLINK(""https://evil.test"",""hire an SEO freelancer"")"`);
  expect(text).not.toMatch(/(^|,)=HYPERLINK/m);
  expect(text).toContain("blog.posts.create,original,scheduled");

  await page.goto(`${app.url}/work/${app.items.article}`);
  const a11y = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(a11y.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  expect(await noHorizontalScroll(page)).toBe(true);
  const [cms] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "CMS export (JSON)" }).click()]);
  expect(cms.suggestedFilename()).toBe("how-to-hire-an-seo-freelancer-v1.cms.json");
  const doc = JSON.parse(await (await import("node:fs/promises")).readFile((await cms.path())!, "utf8"));
  expect(doc).toMatchObject({ format: "overvoid.cms-export.v1", evidence: "assisted", title: "How to hire an SEO freelancer", imageAlt: "A hiring checklist" });
  expect(doc.claims).toEqual([{ key: "browser_orders_total", value: "over one million orders since 2018", status: "verified", sources: [{ url: "https://legiit.com/about", readAt: "2026-12-19" }] }]);
  expect(doc.checklist.every((c: { ok: boolean }) => c.ok)).toBe(true);
});
