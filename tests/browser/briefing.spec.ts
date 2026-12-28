/**
 * The Overview and the full briefing as the owner uses them. The Overview answers five questions on one screen; the
 * briefing, one press away, answers his questions in his order from seeded records. A blocker opens to its seven parts
 * with its button, and a team task can be copied for Slack, handed to a person and marked done, after which Overvoid
 * checks it. Nothing here publishes, sends or contacts anyone: the seed is local
 * test data, every address and name is made up.
 */
import { expect, test, type Page } from "@playwright/test";
import { accessible, fits, openMenu, signIn } from "./person";
import { seedDiscovery } from "./seed";
import { startApp, type App } from "./support";
import { seedAccount, seedBlogImprovement, seedCampaign, seedOpportunity, seedPageReading, seedTicket } from "../support/briefing-seed";
import { openException } from "../../src/engine/exceptions";
import { syncTeamTasks } from "../../src/engine/pipeline/team-tasks";
import { describeCreditStop, PROVIDER_REFUSED_WHY } from "../../src/gate/credit-words";
import { issueCertificates } from "../../src/roles/harness";
import { MODEL_DOUBLE_ID } from "../../packages/emulators/src/model-double";

test.describe.configure({ mode: "serial" });

const HOUR = 3_600_000;
const PAGES = [0, 1, 2].map((i) => `https://legiit.com/categories/sample-${i}`);
const TASK = "Give 3 pages a full share address";
// The app's own settings for the X sign-in, so the hourly job and the screens read the same integrations.
const ENV = { OV_OAUTH_X_CLIENT_ID: "test-client-id", OV_OAUTH_X_CLIENT_SECRET: "test-client-not-a-secret" };
let app: App;

/** What the hourly job does: bring the team's tasks up to date and re-check the ones marked done. */
const hourly = () => app.t.db.tx("ov_app", (c) => syncTeamTasks(c, new Date(), { env: ENV, evidenceClass: "simulated" }));
const shot = (page: Page, name: string, project: string) => page.screenshot({ path: `test-results/briefing-${name}-${project}.png`, fullPage: true });
/** The full briefing: one press from the Overview, which is where signing in lands. */
async function openBriefing(page: Page): Promise<void> {
  await signIn(page, app, "owner");
  await page.getByRole("main").getByRole("link", { name: "Full briefing" }).click();
  await expect(page).toHaveURL(/\/briefing$/);
}

test.beforeAll(async () => {
  app = await startApp(
    { OV_CMO_MODEL: "" },
    {
      bare: true,
      prepare: async (t) => {
        const now = new Date();
        await seedDiscovery(t);
        // As production stands: X is connected for reading only; nothing may publish or send.
        await seedAccount(t.su, { id: "x-legiit", channel: "x", provider: "x", signIn: "x", name: "@legiit", operations: ["x.search.recent"] });
        // Improvements to published articles are the largest and most valuable group that waits, as in production.
        const articles = ["local-seo-guide", "etsy-seo-tools", "hire-a-writer", "link-building-basics", "shopify-seo-checklist", "podcast-booking", "press-release-guide", "video-editing-rates", "logo-design-brief", "email-copy-examples", "amazon-listing-tips", "youtube-seo-basics", "guest-post-outreach", "local-citations", "content-calendar", "landing-page-copy"];
        for (const [i, slug] of articles.entries()) await seedBlogImprovement(t.su, { slug, title: slug.replace(/-/g, " "), reasons: ["no_internal_links"], impressions: 4200 - i * 200, clicks: 10, position: 8, score: 0.5, now });
        for (let i = 0; i < 4; i++) await seedOpportunity(t.su, { key: `post-${i}`, family: "09-organic-social", angle: `Buyers ask how to brief an SEO freelancer (${i})`, products: ["marketplace"], score: 0.6, now });
        for (const url of PAGES) {
          await seedPageReading(t.su, { url, issues: ["relative_og_url"], at: new Date(now.getTime() - 3 * HOUR) });
          await seedTicket(t.su, { kind: "relative_og_url", url, detail: { quote: `relative_og_url: og:url is "${new URL(url).pathname}"` }, at: new Date(now.getTime() - 2 * HOUR) });
        }
        // One campaign whose plan is written and that waits for a decision; one the strategy proposed, still being planned.
        await seedCampaign(t.su, { key: "command-center-agencies", title: "Command Center for agencies", state: "ready", product: "command_center" });
        await seedCampaign(t.su, { key: "seo-for-shops", title: "SEO services for shop owners", state: "proposed", planned: false });
        await t.db.tx("ov_app", (c) => syncTeamTasks(c, now, { env: ENV, evidenceClass: "simulated" }));
      },
    },
  );
});
test.afterAll(async () => app?.stop());

test("the Overview answers five questions on one screen, and the rest is one press away", async ({ page }, info) => {
  await signIn(page, app, "owner");
  const main = page.getByRole("main");
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  // Is it working: one state in words, with when it last checked. What is it doing: five stages, each a link.
  await expect(page.locator("#h-status")).toHaveText(/^(Working|Waiting for AI credit|Waiting for a model test|Waiting for an AI model|Paused|Stopped|Not started|Problem found)$/);
  await expect(page.locator(".home-check")).toContainText("Last check");
  const stages = main.getByRole("list", { name: "What Overvoid is doing now" }).getByRole("link");
  await expect(stages.locator(".stage-label")).toHaveText(["Find", "Plan", "Create", "Publish", "Measure"]);
  await expect(stages.nth(1)).toContainText("2");
  await expect(stages.nth(1)).toHaveAttribute("href", "/strategy");
  // Nothing may publish: the stage says so in a word and nothing is counted as published.
  await expect(stages.nth(3)).toContainText("Off");
  // What it did and what that brought: six figures, none of them a sentence.
  await expect(main.locator(".kpi .kpi-label")).toHaveText(["Source checks", "Opportunities", "Drafts ready", "Published", "Visits earned", "Spent"]);
  await expect(main.locator(".kpi", { hasText: "Opportunities" }).locator(".kpi-value")).toHaveText("23");
  await expect(main.locator(".kpi", { hasText: "Published" }).locator(".kpi-value")).toHaveText("0");
  await expect(main.locator(".kpi", { hasText: "Visits earned" }).locator(".kpi-value")).toHaveText("—");
  // What needs the owner in person: the count is the number of rows, and each row has one button.
  const needs = page.locator("#needs");
  const rows = await needs.locator(".home-need").count();
  await expect(needs.locator(".home-count")).toHaveText(String(rows));
  if (!rows) await expect(needs).toContainText("Nothing needs you");
  for (let i = 0; i < rows; i++) await expect(needs.locator(".home-need").nth(i).getByRole("link")).toHaveCount(1);
  // The team's work is a count by who does it, never a list of assignments.
  const team = main.locator(".home-team");
  const counts = (await team.locator(".team-bars li .num").allTextContents()).map(Number);
  await expect(team.locator(".home-count")).toHaveText(String(counts.reduce((a, b) => a + b, 0)));
  await expect(team.getByRole("link", { name: "Team jobs" })).toHaveAttribute("href", "/attention#team");
  // No paragraphs, no strategy text, no assignment list, no engine words.
  for (const text of await main.locator("p, li, dd").allTextContents()) expect(text.trim().length, text).toBeLessThan(110);
  await expect(main).not.toContainText(/work order|capability|certificate|exception|grant\b/i);
  expect(await fits(page)).toBe(true);
  await accessible(page);
  await shot(page, "home", info.project.name);
  if (info.project.name === "desktop") {
    // A laptop's browser window, and a small one: all of it shows without scrolling.
    for (const size of [{ width: 1440, height: 780 }, { width: 1366, height: 650 }, { width: 1280, height: 720 }]) {
      await page.setViewportSize(size);
      await page.waitForTimeout(150);
      expect(await page.evaluate(() => Math.round(document.querySelector(".home")!.getBoundingClientRect().bottom + scrollY) <= innerHeight), `${size.width}x${size.height}`).toBe(true);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  }
  // The frame agrees with this screen and adds nothing: the menu counts what needs the reader, the Needs attention
  // screen opens with the same items and no setup suggestions, and the top bar carries the one state on every screen
  // but this one, where the heading already says it.
  if (info.project.name === "desktop") {
    const count = Number(await page.locator("#h-needs .home-count").textContent());
    const state = (await page.locator("#h-status").textContent())!;
    const menu = page.locator(".nav-link", { hasText: "Needs attention" });
    expect(count).toBeGreaterThan(0);
    await expect(menu.locator(".count")).toHaveText(new RegExp(`^${count}\\b`));
    await expect(page.getByLabel("Operating state")).toBeHidden();
    await menu.click();
    await expect(page).toHaveURL(/\/attention$/);
    await expect(page.getByLabel("Operating state").getByRole("link")).toHaveText([state]);
    await expect(page.locator("#needs .home-need")).toHaveCount(count);
    await expect(page.getByRole("main")).not.toContainText("Worth setting up");
    expect(await fits(page)).toBe(true);
    await accessible(page);
    await page.goBack();
    await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  }
  // One press to the newest draft, and one to everything the Overview leaves out.
  await main.getByRole("link", { name: "Latest draft" }).click();
  await expect(page).toHaveURL(/\/work\//);
  await page.goBack();
  await main.getByRole("link", { name: "7 days" }).click();
  await expect(page).toHaveURL(/\/\?period=7d$/);
  await main.getByRole("link", { name: "Full briefing" }).click();
  await expect(page).toHaveURL(/\/briefing\?period=7d$/);
  await expect(page.getByRole("heading", { level: 1, name: "Full briefing" })).toBeVisible();
});

test("a reviewer's Overview asks for the reviews that are theirs, and nothing that is the owner's alone", async ({ page }) => {
  await signIn(page, app, "reviewer");
  const needs = page.locator("#needs");
  await expect(needs.locator(".home-need")).toHaveCount(1);
  await expect(needs).toContainText("Campaign waiting: Command Center for agencies");
  await expect(needs).not.toContainText(/credit/i);
  await needs.locator(".home-need").getByRole("link").click();
  await expect(page).toHaveURL(/\/strategy#campaign-/);
});

test("the full briefing answers the owner's questions in his order, from the records", async ({ page }, info) => {
  await openBriefing(page);
  await expect(page.getByRole("heading", { level: 1, name: "Full briefing" })).toBeVisible();
  const main = page.getByRole("main");
  // His nine questions, then every activity, in this order. A first visit has no earlier one to count from.
  expect((await main.locator("h2:visible").allTextContents()).slice(0, 10)).toEqual([
    "What Overvoid did, last 24 hours", "Working on now", "Planned next", "Current strategy", "Most valuable recommendations", "Blocked, and why", "What it needs from you", "What it needs from your team", "Results, last 24 hours", "Every marketing activity",
  ]);
  await expect(page.locator("#since")).toContainText("No earlier visit of yours is on record");
  await shot(page, "overview", info.project.name);

  // 1. Found, prepared, sent, learned: each a sentence from the records.
  const since = page.locator("#since");
  await expect(since).toContainText("23 opportunities: 2 buyer requests, 16 improvements to Legiit's own pages and 5 others. It also noted 3 problems on Legiit's own pages.");
  await expect(since).toContainText(/1 piece as a private draft, which can never be sent, version 1 of the marketing strategy, 2 campaign proposals and \d+ assignments for people\./);
  await expect(since).toContainText("Nothing. No account may publish or send yet.");
  await expect(since).toContainText("Overvoid learns only from verified real results, and nothing has gone out yet.");
  // 2 and 3. Now and next.
  await expect(page.locator("#working")).toContainText("3 of its 5 sources.");
  await expect(page.locator("#working")).toContainText("1 campaign the strategy proposed. Its plan is being written.");
  await expect(page.locator("#next")).toContainText("Nothing is scheduled: no account may publish or send yet.");
  await expect(page.locator("#next")).toContainText("each waiting piece is checked again for relevance, quality and permission before anything goes out");
  // 4. The strategy in force, with the way to the whole of it.
  await expect(page.locator("#strategy")).toContainText("Seeded strategy.");
  await expect(page.locator("#strategy").getByRole("link", { name: "Open the strategy" })).toHaveAttribute("href", "/strategy");
  // 5. Recommendations: what lets the most valuable prepared work go ahead first, each with what waits for it, in
  // numbers, and one action. Sixteen improvements that name no product (half weight, scored 0.5) outweigh six posts
  // for the Marketplace (full weight, scored about 0.6): 4.0 against 3.5.
  const recs = page.locator("#recommendations li");
  await expect(recs.nth(0)).toContainText("Hand the Legiit blog assignment to Legiit's developers");
  await expect(recs.nth(0)).toContainText("16 improvements to published articles wait for it.");
  await expect(recs.nth(0).getByRole("link", { name: "Open the assignment" })).toHaveAttribute("href", /^\/attention#task-/);
  await expect(recs.nth(1)).toContainText("Allow an account to publish posts on X");
  await expect(recs.nth(1)).toContainText("6 posts for X wait for it.");
  await expect(recs.nth(1).getByRole("link", { name: "Why, and what to do" })).toHaveAttribute("href", /^\/team\/blockers\?open=.+#blocker-/);
  await expect(recs.nth(2)).toContainText("Decide the campaign “Command Center for agencies”");
  await expect(recs.nth(2).getByRole("link", { name: "Read the proposal" })).toHaveAttribute("href", "/strategy/command-center-agencies");
  await expect(page.locator("#recommendations")).not.toContainText(/bluesky|facebook|instagram|threads/i);
  // 7 and 8. What it needs from the owner, and from the team, with the developer hand-over impossible to miss.
  await expect(page.locator("#needs")).toContainText("Decide the campaign “Command Center for agencies”");
  await expect(page.locator("#needs")).toContainText("Approving it publishes nothing by itself");
  // The campaign that is still being planned has nothing to decide yet, so it is asked of nobody.
  await expect(page.locator("#needs")).not.toContainText("SEO services for shop owners");
  await expect(page.locator("#recommendations")).not.toContainText("SEO services for shop owners");
  await expect(page.locator("#team")).toContainText("Hand this to Legiit's developers first");
  await expect(page.locator("#team").getByRole("button", { name: /^Copy for Slack: Build the blog publishing interface/ })).toBeVisible();
  await expect(page.locator("#team").getByRole("link", { name: "Open team jobs" })).toHaveAttribute("href", "/attention#team");
  // 9. Results: all traffic to Legiit's site and Overvoid's own visits are two figures, and neither is a zero without a source.
  const all = page.locator("#measured").getByRole("link", { name: /^Site visits, all sources/ });
  const own = page.locator("#measured").getByRole("link", { name: /^Visits from Overvoid's links/ });
  for (const tile of [all, own]) {
    await expect(tile.locator(".metric-value")).toHaveText("—");
    await expect(tile).toContainText("Not measured. Tracking off");
  }
  await expect(page.locator("#measured").getByRole("link", { name: /^Verified deliveries/ }).locator(".metric-value")).toHaveText("0");
  // 10. All 22 activities, each in one of the five states with its reason.
  const acts = page.locator("#activities");
  await expect(acts.locator("section li")).toHaveCount(22);
  await expect(acts.locator("section", { has: page.getByRole("heading", { name: "Blocked" }) })).toContainText("SEO");
  await expect(acts.locator("section", { has: page.getByRole("heading", { name: "Blocked" }) })).toContainText("16 pieces cannot go ahead: the Legiit blog cannot be published to yet.");
  await expect(acts).toContainText("Operating: 0");
  await expect(acts.getByRole("heading", { name: "Operating" })).toHaveCount(0);
  // The engine's own words for a held piece are nowhere a person reads; the technical figures are folded away.
  await expect(main).not.toContainText("no granted channel or verified destination");
  await expect(page.locator("#technical")).not.toHaveAttribute("open", "");
  await expect(page.locator("#chart")).toBeHidden();
  expect(await fits(page)).toBe(true);
  await accessible(page);
});

test("the next visit counts from the one before; the period switch still works", async ({ page }) => {
  // As if the owner had last opened the Overview two hours ago.
  await app.t.su.query(`update ov.users set overview_seen_at = now() - interval '2 hours', overview_seen_before = null where email = 'owner@example.test'`);
  await openBriefing(page);
  const since = page.locator("#since");
  await expect(since.getByRole("heading", { name: "Since your last visit" })).toBeVisible();
  await expect(since).toContainText("You were last here 2 hours ago");
  // The tasks, the strategy and the campaign were written before that visit; nothing new was found since.
  await expect(since).toContainText("Nothing new.");
  await page.getByLabel("Period").selectOption("7d");
  await expect(page).toHaveURL(/\?period=7d$/);
  await expect(page.getByRole("heading", { name: "Results, last 7 days" })).toBeVisible();
  // Changing the period is the same visit: the briefing still counts from the earlier one.
  await expect(since.getByRole("heading", { name: "Since your last visit" })).toBeVisible();
  await expect(since).toContainText("You were last here 2 hours ago");
});

test("a blocker opens to its seven parts, with the button that resolves it", async ({ page }, info) => {
  await openBriefing(page);
  const blocked = page.locator("#blocked");
  await expect(blocked).toContainText("22 prepared pieces cannot go ahead, for 2 reasons.");
  const blog = blocked.locator("details.blocker", { hasText: "The Legiit blog cannot be published to yet" });
  await expect(blog.locator("summary")).toContainText("Needs Legiit's developers");
  await blog.locator("summary").click();
  await expect(blog.locator("dl.parts dt")).toHaveText(["What Overvoid wants to do", "What is missing", "Why it matters", "Who can resolve it", "How to resolve it", "What resolving it unlocks", "What Overvoid does in the meantime"]);
  for (const part of await blog.locator("dl.parts dd").allTextContents()) expect(part.trim().length).toBeGreaterThan(20);
  await expect(blog.locator("dl.parts")).toContainText("Nothing is released by the change itself");
  await expect(blog.getByRole("link", { name: "See what the developers need" })).toHaveAttribute("href", "/settings/developers");
  await expect(blog.getByRole("link", { name: "Open the assignment to hand over" })).toHaveAttribute("href", /^\/attention#task-/);
  await shot(page, "blocker", info.project.name);
  // Every group, and every piece behind each, is one press further.
  await blocked.getByRole("link", { name: "See everything that is blocked" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "What is blocked, and why" })).toBeVisible();
  const x = page.locator("details.blocker", { hasText: /may publish posts on X/ }).first();
  await x.locator("summary").first().click();
  await expect(x.locator("dl.parts dt")).toHaveCount(7);
  await expect(page.getByRole("main")).not.toContainText(/connect (bluesky|facebook|instagram|threads)/i);
  expect(await fits(page)).toBe(true);
  await accessible(page);
  await shot(page, "blockers", info.project.name);
});

test("a task is copied for Slack, handed to a person and marked done; then Overvoid checks it", async ({ page }, info) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await signIn(page, app, "owner");
  // The team's jobs are on Needs attention, the one page to look at (D-119), and have no place of their own in the menu.
  await openMenu(page);
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /^Team tasks\b/ })).toHaveCount(0);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /^Needs attention\b/ }).click();
  await expect(page).toHaveURL(/\/attention$/);
  await expect(page.getByRole("heading", { level: 2, name: /^Jobs for your team \(\d+\)$/ })).toBeVisible();
  const task = page.locator("details.task", { hasText: TASK });
  await task.locator("summary").click();
  for (const part of ["The problem", "What Overvoid saw", "Why it matters", "What to do", "Links and files", "Who should do it", "Expected outcome", "Done when"]) await expect(task.getByRole("heading", { name: part, exact: true })).toBeVisible();
  await shot(page, "team", info.project.name);
  expect(await fits(page)).toBe(true);
  await accessible(page);

  // Copy: plain text on the clipboard, or shown ready to select where the browser refuses. Nothing is sent.
  await task.getByRole("button", { name: `Copy for Slack: ${TASK}` }).click();
  const manual = task.locator(".team-copy-manual textarea");
  await expect(task.getByText("Copied").or(manual)).toBeVisible();
  const text = (await manual.count()) ? await manual.inputValue() : await page.evaluate(() => navigator.clipboard.readText());
  expect(text.startsWith(TASK)).toBe(true);
  for (const part of ["The problem", "What to do", "Done when", PAGES[0]!, `${app.url}/team#task-`]) expect(text).toContain(part);
  expect(text).not.toMatch(/\*\*|<\/|\]\(/);
  expect((await app.t.su.query(`select count(*)::int as n from ov.actions`)).rows[0].n).toBe(0);

  // Hand it to a named person.
  await task.getByLabel(`Who has it: ${TASK}`, { exact: true }).fill("Dana in engineering");
  await task.getByRole("button", { name: `Save who has it: ${TASK}` }).click();
  await expect(page.locator("details.task", { hasText: TASK }).locator("summary")).toContainText("With Dana in engineering");
  // Mark it done: it moves to the finished list and waits for Overvoid's own check.
  const open = page.locator("details.task", { hasText: TASK });
  if ((await open.getAttribute("open")) === null) await open.locator("summary").click();
  await open.getByRole("button", { name: `Mark done: ${TASK}` }).click();
  await expect(page).toHaveURL(/\/team\?show=finished/);
  const done = page.locator("details.task", { hasText: TASK });
  await expect(done.locator("summary")).toContainText(/Marked done/);
  // Overvoid opens the pages again on its next hourly run and finds the problem gone.
  for (const url of PAGES) await seedPageReading(app.t.su, { url, issues: [], at: new Date() });
  await hourly();
  await page.reload();
  await expect(done.locator("summary")).toContainText("Checked by Overvoid");
  if ((await done.getAttribute("open")) === null) await done.locator("summary").click();
  await expect(done).toContainText("Overvoid opened these pages again. None shows the problem any more.");
  await shot(page, "team-finished", info.project.name);
});

test("a viewer reads the tasks and can copy one, but cannot change any", async ({ page }) => {
  await signIn(page, app, "viewer");
  await page.goto(`${app.url}/team`);
  const first = page.locator("details.task").first();
  await first.locator("summary").click();
  await expect(first.getByRole("button", { name: /^Copy for Slack/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Mark done|Dismiss|Reopen|Save who has it)/ })).toHaveCount(0);
  await expect(first).toContainText("Your role can read tasks but cannot change them.");
});

test("AI credit that ran short is one blocker for the work that waits, asked of the owner once", async ({ page }, info) => {
  // As the model check records it: writing has no tested model yet; for strategy the first choice passed and works.
  const stop = (capability: string, live: boolean) =>
    describeCreditStop({ capability, models: ["anthropic/claude-fable-5.2", "openai/gpt-6.2-sol"], balanceUsd: 1.2, reserveUsd: 0.4, done: 21, expected: 102, spentUsd: 3.1, remainingUsd: 11.9, unpriced: 0, live });
  await app.t.db.tx("ov_app", async (c) => {
    for (const [capability, summary] of [["write", stop("write", false)], ["strategy", stop("strategy", true)]] as const) {
      await openException(c, { kind: "model_gate_needs_credit", scope: `capability:${capability}`, summary, tried: ["anthropic/claude-fable-5.2, dev run: stopped before the next question"], ifNoAnswer: "The qualification resumes by itself, where it stopped, at the next check after credit is added.", smallestFix: "Add AI Gateway credits in the Vercel dashboard (AI Gateway, Credits)." });
    }
    // What production records when no model may write a piece yet, before it can know why: technical words and a fix
    // that would mislead here, since the model is chosen and only its test waits.
    await openException(c, { kind: "capability", scope: "capability:no_qualified_model", summary: "Production waits: no configured model is certified for routine write work as copywriter", tried: [], ifNoAnswer: "This work waits for a qualified model; discovery, measurement and work other models can take continue.", smallestFix: "Add a stronger model under Accounts → AI providers and models, so the private check can approve it for this level of work." });
  });
  // As after a release that changed the instructions for writing and editorial judgement: a model is chosen for every
  // kind of work, and all but those two have passed. Editorial judgement is next in line to be tested.
  await app.t.su.query(`insert into ov.settings (key, value) values ('model.candidates', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify([MODEL_DOUBLE_ID])]);
  await app.t.db.tx("ov_gate", async (c) => {
    for (const capability of ["extract", "classify", "strategy", "review", "analyse"]) await issueCertificates(c, { capability, modelId: MODEL_DOUBLE_ID, report: { fixture: "test" }, at: new Date() });
  });
  await signIn(page, app, "owner");
  // The Overview says it in a line, once, with the way to add credit; the briefing explains.
  const home = page.locator("#needs");
  await expect(page.locator(".home-status")).toContainText("Waiting for AI credit");
  await expect(home.locator(".home-need")).toHaveCount(1);
  await expect(home.getByRole("link", { name: "Add credit" })).toHaveAttribute("href", /^https:\/\/vercel\.com\//);
  await expect(page.getByRole("main")).not.toContainText(/Production waits|anthropic\//);
  await page.getByRole("main").getByRole("link", { name: "Full briefing" }).click();
  await expect(page).toHaveURL(/\/briefing$/);
  const credit = page.locator("#blocked details.blocker", { hasText: "AI credit ran short: writing waits for it" });
  await expect(credit.locator("summary")).toContainText("Needs you");
  await credit.locator("summary").click();
  await expect(credit.locator("dl.parts dt")).toHaveText(["What Overvoid wants to do", "What is missing", "Why it matters", "Who can resolve it", "How to resolve it", "What resolving it unlocks", "What Overvoid does in the meantime"]);
  await expect(credit.locator("dl.parts")).toContainText("$1.20 is left there, and $0.40 of it is kept for the work already running.");
  await expect(credit.locator("dl.parts")).toContainText("Writing: 21 of about 102 test answers are in, for $3.10.");
  await expect(credit.locator("dl.parts")).toContainText("about $23 more than is there now would finish these tests");
  // The model names stay with the technical record; the briefing speaks of the work.
  await expect(credit.locator("dl.parts")).not.toContainText("anthropic/");
  await expect(credit.locator("dl.parts")).toContainText("Until a model has passed, no new piece can be written");
  await expect(credit.locator("dl.parts")).toContainText("For strategy and campaigns the first choice has already passed and does the work.");
  await expect(credit.locator("dl.parts")).toContainText("Overvoid never buys anything");
  await expect(credit.getByRole("link", { name: "See AI cost" })).toHaveAttribute("href", "/spending#by-model");
  // Asked of the owner once: not once for each kind of work, and not a second time as a raw problem.
  const needs = page.locator("#needs");
  await expect(needs.getByRole("heading", { name: /^AI credit ran short/ })).toHaveCount(1);
  await expect(needs).not.toContainText("is waiting for AI credit");
  // Nor a third time as the record production wrote when no model could take a piece.
  await expect(needs).not.toContainText("Production waits");
  // The work whose models are still being tested is said under Working on now, with nothing to do.
  await expect(page.locator("#working")).toContainText("The models you chose for editorial judgement are being tested on Legiit's own cases.");
  await expect(page.locator("#working")).toContainText("Nothing is needed from you.");
  await shot(page, "credit-overview", info.project.name);
  // The technical record stays under Needs attention, with what is true now in place of the fix it was written with.
  await page.goto(`${app.url}/attention?view=problems`);
  const waited = page.locator("#exceptions li", { hasText: "Production waits" });
  await expect(waited).toContainText("To fix it: Nothing to change in Overvoid. The models chosen for this work could not finish their test because AI credit ran short.");
  await expect(waited).not.toContainText("Add a stronger model");
  await expect(waited.getByRole("link", { name: "Why, and what to do" })).toHaveAttribute("href", /^\/team\/blockers\?open=/);
  await page.goto(`${app.url}/briefing`);
  await needs.getByRole("link", { name: "Why, and what to do" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "What is blocked, and why" })).toBeVisible();
  const open = page.locator("details.blocker[open]", { hasText: "AI credit ran short: writing waits for it" });
  await expect(open.locator("dl.parts dt")).toHaveCount(7);
  await expect(open).not.toContainText("behind this");
  expect(await fits(page)).toBe(true);
  await accessible(page);
  await shot(page, "credit", info.project.name);
});

test("when the provider refuses for want of credit, what waits for it is part of the same one item, without the provider's raw words", async ({ page }, info) => {
  // As production recorded it on the day the credit ran out: a campaign plan's wait with the provider's own words,
  // and a web search the gateway would not run. The test of the models for writing had already stopped (above).
  const plan = `A campaign plan waits because the model provider did not answer, and it tries again by itself. ${PROVIDER_REFUSED_WHY} The provider's own words: "AI Gateway requires a positive credit balance for all requests (including BYOK requests). Buy AI Gateway Credit at https://vercel.example.test/ai-gateway?modal=top-up.".`;
  await app.t.db.tx("ov_app", async (c) => {
    await openException(c, { kind: "capability", scope: "capability:strategy", summary: plan, tried: ["asked once, and put off"], ifNoAnswer: "It asks again by itself.", smallestFix: "If the account has no credit left, adding credit is the owner's decision." });
    await openException(c, { kind: "source_setup", scope: "operation:web.search.query", summary: "Search the public web for demand, mentions and prospects is waiting: web.search.query failed: credits_exhausted: AI Gateway has no credit left for web searches", tried: [], ifNoAnswer: "The source is read again at its next run.", smallestFix: "Add credit at the provider." });
  });
  await openBriefing(page);
  const needs = page.locator("#needs");
  // One item for the one cause, naming everything that waits for it.
  await expect(needs.getByRole("heading", { name: /^AI credit/ })).toHaveCount(1);
  await expect(needs.getByRole("heading", { name: "AI credit has run out: campaign plans, writing and web searches wait for it" })).toBeVisible();
  for (const raw of ["The provider's own words", "BYOK", "credits_exhausted", "web.search.query", "did not answer"]) await expect(needs).not.toContainText(raw);
  const credit = page.locator("#blocked details.blocker", { hasText: "AI credit has run out" });
  await expect(credit).toHaveCount(1);
  await credit.locator("summary").click();
  await expect(credit.locator("dl.parts dt")).toHaveCount(7);
  await expect(credit.locator("dl.parts")).toContainText("Go on with campaign plans and web searches.");
  await expect(credit.locator("dl.parts")).toContainText("Since those figures were read, the provider has begun to refuse every request for this account");
  await expect(credit.locator("dl.parts")).toContainText("Campaign plans and web searches go ahead at their next try, with nothing to do in Overvoid.");
  await expect(credit.locator("dl.parts")).toContainText("Everything that needs no model keeps running");
  await expect(credit.locator("dl.parts")).not.toContainText("BYOK");
  await shot(page, "credit-refused-overview", info.project.name);
  // The technical records keep the provider's words, under Needs attention, with the fix that is true now.
  await page.goto(`${app.url}/attention?view=problems`);
  for (const text of ["The provider's own words", "credits_exhausted"]) {
    const record = page.locator("#exceptions li", { hasText: text });
    await expect(record).toContainText("To fix it: Nothing to change in Overvoid. The model provider refuses requests because the account has no credit left.");
    await expect(record.getByRole("link", { name: "Why, and what to do" })).toHaveAttribute("href", "/team/blockers?open=credit%3Aai");
  }
  expect(await fits(page)).toBe(true);
  await accessible(page);
});

test("the briefing, the tasks and the blockers fit from 320 to 1440 pixels and read well in light and dark, every fold open", async ({ page }, info) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page, app, "owner");
  await page.waitForLoadState("networkidle");
  const other = info.project.name === "phone" ? { width: 320, height: 640 } : { width: 1440, height: 970 };
  const usual = page.viewportSize()!;
  const problems: string[] = [];
  for (const path of ["/", "/briefing", "/team", "/team?show=finished", "/team/blockers"]) {
    await page.emulateMedia({ colorScheme: "light" });
    const r = await page.goto(`${app.url}${path}`);
    expect(r!.status(), path).toBe(200);
    await expect(page.getByRole("heading", { level: 1 }), path).toHaveCount(1);
    // Everything these screens fold away is open, so the whole assignment, every part of a blocker and the technical
    // figures are measured too. The chart keeps its own table folded, as it is on every screen that shows a chart.
    await page.evaluate(() => document.querySelectorAll("main details:not(#chart details)").forEach((d) => ((d as HTMLDetailsElement).open = true)));
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.evaluate(async () => {
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        await Promise.allSettled(document.getAnimations().map((a) => a.finished));
      });
      await accessible(page).catch((e: Error) => problems.push(`${path} ${scheme}: ${e.message.replace(/\s+/g, " ").slice(0, 700)}`));
    }
    for (const size of [usual, other]) {
      await page.setViewportSize(size);
      if (!(await fits(page))) problems.push(`${path}: wider than ${size.width}`);
    }
    await page.setViewportSize(usual);
  }
  expect(problems).toEqual([]);
});
