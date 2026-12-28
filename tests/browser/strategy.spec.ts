// The Strategy screen, a campaign's page and the "which model does what" table, as a person reads them on a phone and
// on a computer. The strategy and campaigns are rows written the way the strategy job writes them (strategy-seed.ts);
// no model and no provider is called. Approving a campaign publishes nothing, and the test checks that it does not.
import { test, expect, type Page } from "@playwright/test";
import { accessible, answer, fits, openAs } from "./person";
import { FIRST, PLAN, seedStrategy, STRATEGY, type Seeded } from "./strategy-seed";
import { startApp, type App } from "./support";
import { openException, resolveException } from "../../src/engine/exceptions";

/** With OV_SHOTS set to a folder, keeps a picture of the whole page as a person scrolling from the top sees it. */
const shot = async (page: Page, name: string, project: string) => {
  if (!process.env.OV_SHOTS) return;
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
  });
  await page.screenshot({ path: `${process.env.OV_SHOTS}/${name}-${project}.png`, fullPage: true });
};
const heading = (page: Page, name: string | RegExp) => page.getByRole("heading", { name });
/** Opens a folded part by its summary and returns it. */
async function unfold(scope: ReturnType<Page["locator"]>, summary: string | RegExp) {
  const fold = scope.locator("details.fold").filter({ has: scope.page().locator("summary", { hasText: summary }) }).first();
  await fold.locator("summary").first().click();
  await expect(fold).toHaveAttribute("open", "");
  return fold;
}

test.describe("before the first strategy", () => {
  let app: App;
  test.beforeAll(async () => {
    app = await startApp({ OV_CMO_MODEL: "" }, { bare: true });
  });
  test.afterAll(async () => app?.stop());

  test("says there is none yet and what Overvoid needs before it writes one", async ({ page }, info) => {
    await openAs(page, app, "owner", "/strategy");
    await expect(page.locator("h1")).toHaveText("Strategy");
    await expect(page).toHaveTitle("Strategy · Legiit Overvoid");
    const first = page.locator("#first");
    await expect(first).toContainText("No strategy yet");
    await expect(first).toContainText("It writes the first one by itself once it has what it needs, and it never writes one from nothing.");
    for (const need of ["Verified facts about a Legiit product", "Something prospective customers said", "A model that has passed its private test for strategy work"]) await expect(first).toContainText(need);
    await expect(first.locator(".ground > li").nth(1)).toContainText("None is on record yet.");
    await expect(first.getByRole("link", { name: "Which model does what" })).toHaveAttribute("href", "/accounts/ai#tasks");
    expect(await fits(page)).toBe(true);
    await accessible(page);
    await shot(page, "strategy-none", info.project.name);
  });
});

test.describe("a strategy and its campaigns", () => {
  let app: App;
  let seeded: Seeded;
  test.beforeAll(async () => {
    app = await startApp({ OV_CMO_MODEL: "" }, { bare: true, prepare: async (t) => void (seeded = await seedStrategy(t)) });
  });
  test.afterAll(async () => app?.stop());
  const q = (sql: string, params: unknown[] = []) => app.t.su.query(sql, params);

  test("the strategy reads as a document, with the evidence behind each claim one click away", async ({ page }, info) => {
    await openAs(page, app, "viewer", "/strategy");
    await expect(page.locator("h1")).toHaveText("Strategy");
    await expect(page).toHaveTitle("Strategy · Legiit Overvoid");
    await expect(page.locator("h1")).toHaveCount(1);
    const main = page.locator("main");
    // Every part, in the order a person reads it.
    const parts = ["The plan (version 2)", "Tell Overvoid what to change", "Campaigns", "What changed since the last version, and why", "Positioning", "Who it is for", "Themes", "What it is researching next", "What it needs from people", "What it cites", "How this was written", "Other versions"];
    await expect(main.locator(".card > .card-head h2")).toHaveText(parts);
    await expect(page.locator("#version")).toContainText("Version 2, written");
    await expect(page.locator("#version")).toContainText("by Second Choice 1");

    // The plan in a few lines, where it stands, and nothing to press for a person who is not the owner.
    const plan = page.locator("#plan");
    await expect(plan).toContainText(STRATEGY.summary);
    await expect(plan.locator(".badge").first()).toHaveText("In use");
    await expect(plan).toContainText("Only the owner approves, edits or rejects the plan.");
    await expect(plan.getByRole("button")).toHaveCount(0);
    await expect(plan.getByRole("link", { name: "Edit" })).toHaveCount(0);
    await expect(page.locator("#tell")).toContainText("The owner, or a person who may write shared instructions, tells Overvoid what to change.");
    await expect(page.locator("#tell textarea")).toHaveCount(0);
    await expect(page.locator("#changed")).toContainText(STRATEGY.changed);
    await expect(page.locator("#changed")).toContainText("Why it was written now: 12 new buyer statements arrived since the last strategy.");

    // Positioning, with the facts it rests on behind one click.
    const positioning = page.locator("#positioning");
    await expect(positioning).toContainText("Command Center");
    await expect(positioning).toContainText(STRATEGY.positioning[0]!.statement);
    await expect(positioning.getByText("Payment is released when the buyer accepts the delivery.")).toBeHidden();
    const facts = await unfold(positioning.locator(".doc-item").nth(1), "The facts it rests on (2)");
    await expect(facts).toContainText("Every service page shows the provider's completed orders and reviews before purchase.");
    await expect(facts.getByRole("link", { name: /Checked against legiit\.com/ })).toHaveAttribute("href", "https://legiit.com/services");
    await expect(facts).toContainText("No source page is recorded for this fact");

    // An audience: who, their problem, what they want, what makes them hesitate, and what they said.
    const audience = page.locator("#audience-a1");
    await expect(heading(page, "Owners of small agencies and freelancers with ten or more retainer clients")).toBeVisible();
    for (const label of ["Their problem", "What they want", "What makes them hesitate"]) await expect(audience.locator("dt", { hasText: label })).toBeVisible();
    await expect(audience).toContainText("Reporting and admin eat a day a week because client work lives in four or five tools.");
    await expect(audience).toContainText("Moving clients into a new tool is a project in itself");
    const quote = "“I spend every Friday copying numbers out of four tools into client reports. There has to be a better way to run an agency this size.”";
    await expect(audience.getByText(quote)).toBeHidden();
    const said = await unfold(audience, "What they said (3)");
    // The quote, who said it, what kind of statement it is, the link and the date.
    const item = said.locator(".evidence > li").first();
    await expect(item.getByText(quote)).toBeVisible();
    await expect(item).toContainText("Owner of a five-person SEO agency");
    await expect(item).toContainText("Describing their own problem");
    await expect(item).toContainText("wants: one place to see every client's work and send the reports");
    await expect(item.getByRole("link", { name: /forum\.example\.test/ })).toHaveAttribute("href", "https://forum.example.test/t/friday-reports/4411");
    await expect(item).toContainText("said or last seen Dec 18, 2026");
    // A search figure cited as evidence reads as a figure; what was not measured says so.
    await expect(said).toContainText("People search for “white label seo reports”");
    await expect(said).toContainText("Shown 1,840 times · clicked 37 times · average position 14.2");

    // Themes with their status, why, and the kinds of response chosen; what is pursued comes first.
    const themes = page.locator("#themes .doc-item");
    await expect(themes).toHaveCount(4);
    await expect(themes.locator(".badge")).toHaveText(["Pursue", "Pursue", "Watch", "Drop"]);
    await expect(themes.first()).toContainText("The Friday reporting tax");
    await expect(themes.first()).toContainText("Why pursue it: Two people described the same Friday in their own words");
    await expect(themes.first()).toContainText("How Overvoid will respond: an article, social posts and an email.");
    // The strategy cites what it was given by short ids (e4, s1). A reader sees words, and each leads to the item itself.
    await expect(themes.nth(2)).toContainText("Why only watch it: Only one person raised it, in statement 4, and search figure 1 measures a different search.");
    await expect(themes.nth(2)).not.toContainText(/\b(e4|s1)\b/);
    const cite = themes.nth(2).getByRole("link", { name: "statement 4" });
    await expect(cite).toHaveAttribute("href", "#cited-e4");
    await expect(themes.nth(2).getByRole("link", { name: "search figure 1" })).toHaveAttribute("href", "#cited-s1");
    const cited = page.locator("#cited");
    await expect(cited.locator("li")).toHaveCount(2);
    const first = cited.locator("#cited-e4");
    await expect(first).toContainText("Statement 4.");
    await expect(first).toContainText("“We paid for a link package and got spam. How do you find a link builder who shows their work before you pay?”");
    await expect(first).toContainText("marketing manager at a dental group");
    await expect(first.getByRole("link", { name: "Read it there" })).toHaveAttribute("href", "https://community.example.test/link-building/871");
    await expect(cited.locator("#cited-s1")).toContainText("Search figure 1. People search for “white label seo reports”: shown 1,840 times, clicked 37 times, average position 14.2");
    await cite.click();
    await expect(page).toHaveURL(/#cited-e4$/);
    await expect(first).toBeInViewport();
    await expect(themes.nth(3)).toContainText("No response is planned.");
    await unfold(themes.nth(1), "The evidence (2)");
    await expect(themes.nth(1)).toContainText("“We paid for a link package and got spam. How do you find a link builder who shows their work before you pay?”");

    await expect(page.locator("#research")).toContainText("Do agency owners compare reporting tools by price or by the time they save?");
    await expect(page.locator("#research")).toContainText("Searching for “agency client reporting tool time saved”");
    const needs = page.locator("#needs");
    await expect(needs).toContainText("Give the LinkedIn company page permission to publish posts");
    await expect(needs).toContainText("What that would unlock");
    await expect(needs).toContainText("The LinkedIn post in the Command Center campaign could be scheduled, still waiting for approval before it goes out.");
    await expect(needs.locator(".doc-item").first().locator("dd").first()).toHaveText("Chris");
    await expect(needs.getByRole("link", { name: "Team jobs" })).toHaveAttribute("href", "/attention#team");

    // The campaigns with their state, each one a link to its plan.
    const campaigns = page.locator("#campaigns");
    await expect(campaigns.locator("li h3")).toHaveText(["Get your Friday back", "See the work before you pay", "The link audit", "Five subscriptions, one workspace"]);
    await expect(campaigns.locator("li .badge")).toHaveText(["Waiting for a decision", "Waiting for a decision", "Waiting for a decision", "Being planned"]);
    await expect(campaigns.getByRole("link", { name: "Get your Friday back" })).toHaveAttribute("href", "/strategy/cc-friday-reports");
    await expect(campaigns).toContainText("Running one publishes nothing by itself");
    await expect(campaigns.getByRole("button")).toHaveCount(0);

    // When, by which model and at what cost: a stand-in says whose place it took, and an unknown cost is not zero.
    const written = page.locator("#written");
    await expect(written).toContainText("Second Choice 1");
    await expect(written).toContainText("Fallback for First Choice 1 because it has not passed its private test for this work.");
    await expect(written.locator("dt", { hasText: "Cost" }).locator("xpath=following-sibling::dd[1]")).toContainText("Not reported");
    await expect(written).toContainText("It is not counted as free.");
    await expect(written).toContainText("Command Center: read 2 of 9 on record");
    await unfold(written, "The channels as they stood (4)");
    await expect(written).toContainText("Connected, not allowed to publish");

    const history = page.locator("#history");
    await expect(history).toContainText("Version 1");
    await expect(history).toContainText("Why it was written: First strategy: none existed yet.");
    await expect(history).toContainText("This is the first strategy. It rests on eleven statements from prospective customers and three verified facts.");

    expect(await fits(page)).toBe(true);
    await accessible(page);
    await shot(page, "strategy", info.project.name);
  });

  test("the owner tells Overvoid what to change, and the new plan waits until he rewords and approves it", async ({ page }, info) => {
    await openAs(page, app, "owner", "/strategy");
    const plan = page.locator("#plan");
    // The plan in use was put to work before plans waited: he can still approve, reword or reject it.
    await expect(plan.locator(".badge").first()).toHaveText("In use");
    await expect(plan).toContainText("It was put to work before plans needed your approval, so nobody has approved it yet.");
    await expect(plan.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
    await expect(plan.getByRole("link", { name: "Edit", exact: true })).toBeVisible();
    await expect(plan.getByRole("button", { name: "Reject", exact: true })).toBeVisible();
    // Each campaign that waits has its two buttons on the card.
    const friday = page.locator("#campaign-cc-friday-reports");
    await expect(friday.getByRole("button", { name: "Run it" })).toBeVisible();
    await expect(friday.getByRole("button", { name: "Leave it out" })).toBeVisible();

    // In words: recorded, and one rewrite is asked for.
    const tell = page.locator("#tell");
    await tell.getByLabel("What should change?").fill("Put the agency campaign first.");
    await tell.getByRole("button", { name: "Send and rewrite the plan" }).click();
    await expect(answer(page)).toContainText("Recorded. Overvoid is rewriting the plan now.");
    await expect(tell).toContainText("Put the agency campaign first.");
    const asked = page.locator("#asked");
    await expect(asked).toContainText("You asked for a rewritten plan");
    await expect(asked).toContainText("Overvoid has not started on it yet.");
    const jobs = (await q(`select key, class, payload, state from ov.jobs where class = 'strategy'`)).rows;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ class: "strategy", payload: { trigger: "owner" }, state: "queued" });
    expect(jobs[0].key).toMatch(/^strategy:owner:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    // The job looked and wrote nothing: the page gives the recorded reason.
    await q(`update ov.jobs set state = 'succeeded', result = '{"skipped": "unchanged"}' where class = 'strategy'`);
    await page.reload();
    await expect(asked).toContainText("Overvoid wrote no new plan: Nothing it reads has changed enough since the current version.");

    // A newer version answers the request, and waits: the plan in use stays in use until he approves the new one.
    await q(`insert into ov.strategies (version, body, inputs, input_hash, reason) select 3, body, inputs, 'h3', 'the owner asked for a fresh one' from ov.strategies where version = 2`);
    await page.reload();
    await expect(page.locator("#version")).toContainText("Version 3, written");
    await expect(asked).toHaveCount(0);
    await expect(page.locator("#plan h2")).toHaveText("The plan (version 3)");
    await expect(plan.locator(".badge").first()).toHaveText("Waiting for your approval");
    await expect(plan).toContainText("Nothing changes until you approve it. Overvoid keeps working from version 2 meanwhile.");
    await expect(page.locator("#history")).toContainText("Version 2");
    expect(await fits(page)).toBe(true);
    await accessible(page);
    await shot(page, "plan-waiting", info.project.name);
    // The Overview and Needs attention each say so in one line that leads here.
    await page.goto(`${app.url}/attention`);
    await expect(page.locator("#plan")).toContainText("A new plan is waiting for your approval");
    await expect(page.locator("#ask-first")).toContainText("Approve before publishing");
    await shot(page, "attention-plan", info.project.name);
    await page.locator("#plan").getByRole("link", { name: "Open the plan" }).click();
    await expect(page).toHaveURL(/\/strategy$/);

    // He rewords it himself, free, and approves it.
    await plan.getByRole("link", { name: "Edit", exact: true }).click();
    await expect(page.locator("h1")).toHaveText("Edit the plan (version 3)");
    await shot(page, "plan-edit", info.project.name);
    const box = page.getByLabel("The plan in a few lines");
    await box.fill(`Agencies first. ${await box.inputValue()}`);
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(answer(page)).toContainText("Saved. One part of the plan changed. No AI credit was used.");
    await expect(page).toHaveURL(/\/strategy\?v=3/);
    await expect(plan).toContainText("Agencies first.");
    await expect(plan).toContainText("Wording changed by Owner");
    await plan.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(answer(page)).toContainText("Plan approved. Overvoid works from it now.");
    await expect(plan.locator(".badge").first()).toHaveText("In use");
    await expect(plan).toContainText("Approved by Owner");
    await expect(plan.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
    expect((await q(`select state, body->>'summary' like 'Agencies first. %' as reworded, original_body is not null as kept from ov.strategies where version = 3`)).rows[0]).toEqual({ state: "approved", reworded: true, kept: true });
    expect((await q(`select count(*)::int as n from ov.jobs where class = 'strategy' and payload ? 'apply'`)).rows[0].n).toBe(1);
    // Approving published nothing.
    expect((await q(`select count(*)::int as n from ov.actions where state not in ('pending_review', 'voided')`)).rows[0].n).toBe(0);

    // The old Direction page leads here.
    await page.goto(`${app.url}/settings/direction`);
    await expect(page).toHaveURL(/\/strategy#tell$/);
    await q(`delete from ov.jobs where class = 'strategy'`);
    await q(`delete from ov.strategies where version = 3`);
    await q(`delete from ov.cmo_directions where text = 'Put the agency campaign first.'`);
  });

  test("a campaign shows its eleven elements, its pieces, and the model that planned it", async ({ page }, info) => {
    await openAs(page, app, "viewer", "/strategy/cc-friday-reports");
    await expect(page.locator("h1")).toHaveText("Get your Friday back");
    await expect(page).toHaveTitle("Get your Friday back · Legiit Overvoid");
    await expect(page.locator("h1")).toHaveCount(1);
    const main = page.locator("main");
    await expect(main.locator(".card > .card-head h2")).toHaveText([
      "1. Market research", "2. The commercial opportunity", "3. The intended customer", "4. Their problem and motivation", "5. Strategic reasoning", "6. Competitive positioning", "7. The creative concept", "8. Recommended channels, and each one's job",
      "9. The finished pieces", "10. Proposed measurement", "11. Permissions and help from people", "How this plan was written",
    ]);
    await expect(main).toContainText("Waiting for a decision");
    await expect(page.locator("#decision")).toContainText("This campaign waits for you. Running it publishes nothing by itself");

    const research = page.locator("#research");
    await expect(research).toContainText(PLAN.research.summary);
    const read = await unfold(research, "The evidence it read (3)");
    await expect(read).toContainText("“Which tool do you use to keep client tasks, reports and invoices in one place? I am paying for five subscriptions.”");
    await expect(read.getByRole("link", { name: /community\.example\.test/ })).toHaveAttribute("href", "https://community.example.test/agency-stack/2207");
    await expect(page.locator("#opportunity")).toContainText(PLAN.opportunity);
    await expect(page.locator("#customer")).toContainText(PLAN.customer);
    await expect(page.locator("#problem")).toContainText(PLAN.problem);
    await expect(page.locator("#problem")).toContainText(PLAN.motivation);
    await expect(page.locator("#reasoning")).toContainText(PLAN.reasoning);

    // Each alternative with its weakness, the evidence for it, Legiit's answer and the facts behind the answer.
    const positioning = page.locator("#positioning");
    await expect(positioning).toContainText(PLAN.positioning.statement);
    const alternative = positioning.locator(".doc-item").first();
    await expect(alternative).toContainText("Instead of Legiit: A spreadsheet and four dashboards");
    await expect(alternative).toContainText("Somebody copies the numbers across every week, and that somebody is the owner.");
    await expect(alternative).toContainText("Tasks, deliveries and reports live in one workspace, so nothing is copied.");
    await unfold(alternative, "The evidence for the weakness (1)");
    await expect(alternative).toContainText("“I spend every Friday copying numbers out of four tools into client reports.");
    const behind = await unfold(alternative, "The facts behind the answer (1)");
    await expect(behind).toContainText("Command Center keeps clients, tasks, reports and invoices in one workspace.");

    // The concept, with the approach by its plain name.
    const concept = page.locator("#concept");
    await expect(concept).toContainText("The Friday tax");
    await expect(concept).toContainText("You did the work on Tuesday. Why are you still reporting it on Friday?");
    await expect(concept).toContainText("One surprising idea");
    await expect(concept).toContainText("Dry, understated");
    const channels = page.locator("#channels .doc-item");
    await expect(channels).toHaveCount(3);
    await expect(channels.first()).toContainText("Legiit blog");
    await expect(channels.first()).toContainText("Its job: Earn the searches for white label reports and give the other pieces somewhere to send people");

    // The pieces: what was written, how it stands, the editor's verdict in a line and a link to the piece itself.
    const pieces = page.locator("#pieces .piece");
    await expect(pieces).toHaveCount(4);
    await expect(page.locator("#pieces")).toContainText("A private draft can never be sent.");
    await expect(page.locator("#pieces")).toContainText("2 pieces of 4 written so far.");
    const article = pieces.first();
    await expect(article.locator("h3")).toContainText("Blog article");
    await expect(article.locator(".badge").first()).toHaveText("Private preview");
    await expect(article).toContainText("What a reporting Friday really costs a ten-client agency");
    await expect(article).toContainText("A ten-client agency does not lose its Friday to reporting all at once.");
    await expect(article).toContainText("The editor would publish it");
    await expect(article).toContainText("Specific and credible: the hours are counted, not asserted.");
    await expect(article.getByRole("link", { name: "Inspect this draft" })).toHaveAttribute("href", `/work/${seeded.draft}`);
    await unfold(article, /Read the whole piece/);
    await expect(article).toContainText("That is what Legiit's Command Center is for: clients, tasks, reports and invoices in one workspace.");
    await expect(pieces.nth(1).locator("h3")).toContainText("LinkedIn post");
    await expect(pieces.nth(1)).toContainText("The editor asked for changes");
    await expect(pieces.nth(1)).toContainText("2 versions written");
    // A piece that is not written yet says why.
    await expect(pieces.nth(2)).toContainText("Overvoid is writing it now.");
    await expect(pieces.nth(3).locator(".badge").first()).toHaveText("Not written yet");
    await expect(pieces.nth(3)).toContainText("it is a kind of piece Overvoid does not write itself");

    await expect(page.locator("#measurement")).toContainText("Visits to the Command Center page from these pieces");
    await expect(page.locator("#measurement")).toContainText("Counted from the tracked link on each piece, apart from every other visit.");
    const needs = page.locator("#needs");
    await expect(needs).toContainText("Chris: Give the LinkedIn company page permission to publish posts");
    await expect(needs).toContainText("A designer: Record a two-minute screen capture of a report being produced in Command Center");
    await expect(needs).toContainText("Connected, not allowed to publish");
    await expect(needs).toContainText("Giving an account permission publishes nothing by itself.");

    const planned = page.locator("#planned");
    await expect(planned).toContainText("Second Choice 1");
    await expect(planned).toContainText("Fallback for First Choice 1 because it has not passed its private test for this work.");
    await expect(planned.locator("dt", { hasText: "Cost" }).locator("xpath=following-sibling::dd[1]")).toHaveText("$0.31");

    // The decision sits at the top: what running it does and does not do. A viewer reads it and cannot decide.
    const decision = page.locator("#decision");
    await expect(decision).toContainText("Running it publishes nothing by itself: each piece still waits for every approval that applies.");
    await expect(decision.getByRole("button")).toHaveCount(0);
    await expect(decision).toContainText("A reviewer or the owner decides this. You can read it.");
    expect(await fits(page)).toBe(true);
    await accessible(page);
    await shot(page, "campaign", info.project.name);

    // A piece that waits to be written while the model for that work has not passed its test says so, with the way to
    // the fix: it is not said to be written now. In this seed no model has passed for writing; the test stopped for
    // credit, as the model check records it.
    const waiting = await q(`update ov.work_orders set state = 'queued' where state = 'producing' returning id`);
    expect(waiting.rowCount).toBe(1);
    await app.t.db.tx("ov_app", (c) =>
      openException(c, { kind: "model_gate_needs_credit", scope: "capability:editorial", summary: "Testing for writing is waiting for AI credit.", tried: [], ifNoAnswer: "The test resumes by itself once credit is added.", smallestFix: "Add AI credit at the provider." }),
    );
    await page.reload();
    const held = page.locator("#pieces .piece").nth(2);
    await expect(held.locator(".badge").first()).toHaveText("Waiting to be written");
    await expect(held).toContainText("It is not being written yet. The model chosen for this work has to pass its test first, and that test stopped because AI credit ran short. Overvoid writes the piece by itself once credit is added and the test has passed.");
    await expect(held).not.toContainText("Overvoid is writing it now.");
    await expect(held.getByRole("link", { name: /Why, and what to do/ })).toHaveAttribute("href", "/team/blockers?open=credit%3Aai");
    expect(await fits(page)).toBe(true);
    await accessible(page);
    await shot(page, "campaign-waiting", info.project.name);
    // The campaign itself, while it is planned and its pieces are not all written, is not said to be "Being planned":
    // its plan is on the page. It says what its pieces wait for, and that the decision comes once they are written.
    await q(`update ov.campaigns set state = 'proposed' where key = 'cc-friday-reports'`);
    await page.reload();
    await expect(page.locator("main p.row .badge").first()).toHaveText("Pieces wait for AI credit");
    await expect(page.locator("#decision")).toContainText("You can decide now or wait until its pieces are written.");
    await expect(page.locator("#decision").getByRole("button")).toHaveCount(0);
    await page.goto(`${app.url}/strategy`);
    const row = page.locator("#campaigns li").filter({ has: page.locator('a[href="/strategy/cc-friday-reports"]') }).first();
    await expect(row.locator(".badge").first()).toHaveText("Pieces wait for AI credit");
    await expect(row).toContainText("Its plan is written. Its pieces are not written yet: the model chosen for that work has to pass its test first, and the test stopped because AI credit ran short.");
    await app.t.db.tx("ov_app", (c) => resolveException(c, "model_gate_needs_credit", "capability:editorial", new Date()));
    await q(`update ov.work_orders set state = 'producing' where id = $1`, [waiting.rows[0].id]);
    await q(`update ov.campaigns set state = 'ready' where key = 'cc-friday-reports'`);
    await page.goto(`${app.url}/strategy/cc-friday-reports`);
    await expect(page.locator("#decision")).toContainText("This campaign waits for you.");

    // A campaign whose plan is not written yet says so, and an address that names no campaign is not a page.
    await page.goto(`${app.url}/strategy/cc-five-subscriptions`);
    await expect(page.locator("h1")).toHaveText("Five subscriptions, one workspace");
    await expect(page.locator("#plan")).toContainText("Overvoid has not written its plan yet, so there is nothing to decide.");
    await expect(page.locator("#decision").getByRole("button")).toHaveCount(0);
    expect(await fits(page)).toBe(true);
    await accessible(page);
    // A campaign Overvoid could not plan is closed with the reason on its record. The page says why, in one place.
    await q(`update ov.campaigns set state = 'closed', decision_note = 'Not planned. No statement from a prospective buyer stands behind it any more.' where key = 'cc-five-subscriptions'`);
    try {
      await page.reload();
      await expect(page.locator("#plan h2")).toHaveText("This campaign was not planned");
      await expect(page.locator("#plan")).toContainText("Why: No statement from a prospective buyer stands behind it any more.");
      await expect(page.locator("main p.row .badge").first()).toHaveText("Closed");
      await expect(page.locator("#decision").getByRole("button")).toHaveCount(0);
      await expect(page.locator("main").getByText("No statement from a prospective buyer stands behind it any more.")).toHaveCount(1);
      await accessible(page);
      await page.goto(`${app.url}/strategy#campaigns`);
      const closed = page.locator("#campaigns li").filter({ hasText: "Five subscriptions, one workspace" });
      await expect(closed.locator(".badge")).toHaveText("Closed");
      await expect(closed).toContainText("Not planned. No statement from a prospective buyer stands behind it any more.");
    } finally {
      await q(`update ov.campaigns set state = 'proposed', decision_note = null where key = 'cc-five-subscriptions'`);
    }
    await page.goto(`${app.url}/strategy/no-such-campaign`);
    await expect(page.getByRole("heading", { name: "Nothing here" })).toBeVisible();
  });

  test("a reviewer runs one campaign and the owner leaves another out; nothing is published", async ({ page }) => {
    const before = (await q(`select (select count(*)::int from ov.actions) as actions, (select count(*)::int from ov.work_orders) as work, (select count(*)::int from ov.opportunities) as opportunities`)).rows[0];
    await openAs(page, app, "reviewer", "/strategy/mp-proof-first");
    await expect(page.locator("h1")).toHaveText("See the work before you pay");
    const decision = page.locator("#decision");
    await decision.getByRole("button", { name: "Run it" }).click();
    await expect(answer(page)).toContainText("This campaign runs now. Nothing was published");
    await expect(decision).toContainText("Running. Approved by Reviewer");
    // It runs: the only button left stops it.
    await expect(decision.getByRole("button", { name: "Run it" })).toHaveCount(0);
    await expect(decision.getByRole("button", { name: "Stop it" })).toBeVisible();
    const approved = (await q(`select k.state, u.email, k.proposal->>'title' as title from ov.campaigns k join ov.users u on u.id = k.decided_by where k.key = 'mp-proof-first'`)).rows[0];
    expect(approved).toEqual({ state: "approved", email: "reviewer@example.test", title: "See the work before you pay" });
    // Running it creates no work, no action and no job: the engine plans the pieces under every check that applies.
    expect((await q(`select (select count(*)::int from ov.actions) as actions, (select count(*)::int from ov.work_orders) as work, (select count(*)::int from ov.opportunities) as opportunities`)).rows[0]).toEqual(before);
    expect((await q(`select count(*)::int as n from ov.jobs where class = 'campaign_plan'`)).rows[0].n).toBe(0);

    // Leaving one out asks once, because it cannot be undone here.
    await openAs(page, app, "owner", "/strategy/mp-link-audit");
    await page.locator("#decision").getByRole("button", { name: "Leave it out" }).click();
    const sure = page.getByRole("dialog", { name: "Leave this campaign out?" });
    await expect(sure).toContainText("This cannot be undone here.");
    await sure.getByRole("button", { name: "Leave it out" }).click();
    await expect(answer(page)).toContainText("This campaign is left out.");
    await expect(page.locator("#decision")).toContainText("Left out by Owner");
    await expect(page.locator("#decision").getByRole("button")).toHaveCount(0);
    // Declining hands the campaign back to the engine once, so its unwritten pieces are set aside.
    const closing = (await q(`select key, payload, state from ov.jobs where class = 'campaign_plan'`)).rows;
    expect(closing).toEqual([{ key: `campaign_plan:closed:${seeded.campaign["mp-link-audit"]}`, payload: { campaignId: seeded.campaign["mp-link-audit"], closed: true }, state: "queued" }]);
    expect((await q(`select key, state from ov.campaigns order by key`)).rows).toEqual([
      { key: "cc-five-subscriptions", state: "proposed" }, { key: "cc-friday-reports", state: "ready" }, { key: "mp-link-audit", state: "declined" }, { key: "mp-proof-first", state: "approved" },
    ]);
    expect((await q(`select count(*)::int as n from ov.actions`)).rows[0].n).toBe(before.actions);

    // The Strategy screen lists each campaign with what was decided.
    await page.goto(`${app.url}/strategy#campaigns`);
    const rows = page.locator("#campaigns li");
    await expect(rows.filter({ hasText: "See the work before you pay" }).locator(".badge")).toHaveText("Approved");
    await expect(rows.filter({ hasText: "The link audit" }).locator(".badge")).toHaveText("Declined");
    await expect(rows.filter({ hasText: "See the work before you pay" })).toContainText("approved by Reviewer");
    await expect(rows.filter({ hasText: "The link audit" })).toContainText("left out by Owner");
  });

  test("the AI screen shows which model does each kind of work, and Spending shows the cost by model", async ({ page }, info) => {
    await openAs(page, app, "viewer", "/accounts/ai");
    const table = page.locator("#tasks table");
    await expect(page.locator("#tasks h2")).toHaveText("Which model does what");
    await expect(table.locator("thead th")).toHaveText(["Work", "Preferred model", "Did the work", "Qualified or waiting", "Fallbacks, last 30 days", "Cost of live work"]);
    await expect(table.locator("tbody tr > th")).toContainText(["Reading", "Safety check", "Strategy and campaigns", "Writing", "Final review", "Editorial judgement", "Learning from results", "Ask Overvoid"]);
    const strategy = page.locator("#task-strategy");
    // The owner's first choice is preferred; the model that did the work is the one that passed its private test.
    await expect(strategy.locator("td").nth(0)).toContainText("First Choice 1");
    await expect(strategy.locator("td").nth(1)).toContainText("Second Choice 1");
    await expect(strategy.locator("td").nth(1)).toContainText("It stood in because First Choice 1 has not passed its private test for this work.");
    await expect(strategy.locator("td").nth(1)).toContainText("Second Choice 1: 2 answers (100%)");
    await expect(strategy.locator("td").nth(2)).toContainText("First Choice 1");
    await expect(strategy.locator("td").nth(3)).toContainText("3 times");
    await expect(strategy.locator("td").nth(3)).toContainText("Second Choice 1 did the work 3 times because First Choice 1 has not passed its private test for this work.");
    // What live work cost, with the call that reported nothing named; the private tests stand apart.
    await expect(strategy.locator("td").nth(4)).toContainText("$0.31 in 7 days, $0.69 in 30 days");
    await expect(strategy.locator("td").nth(4)).toContainText("1 of 3 calls reported no cost");
    await expect(strategy.locator("td").nth(4)).toContainText("$1.50");
    await expect(page.locator("#task-extract").locator("td").nth(0)).toContainText(/cheapest qualified/i);
    // Work no model has passed its private test for is "being qualified": the model that answered last is history,
    // never shown as if it were doing the work.
    const writing = page.locator("#task-write");
    await expect(writing.locator("td").nth(1).locator(".badge")).toHaveText("Being qualified");
    await expect(writing.locator("td").nth(1)).toContainText("No model does this work now. It starts by itself when one passes its private test.");
    await expect(writing.locator("td").nth(1)).toContainText("The last answer came from First Choice 1");
    await expect(writing.locator("td").nth(1).locator(".strong")).toHaveCount(0);
    await expect(writing.locator("td").nth(2).locator(".badge")).toHaveText(["Being qualified", "Being qualified"]);
    await expect(writing.locator("td").nth(2)).toContainText("No model has passed its private test for this work as it is written now, so the work waits.");
    // The provider's card adds up the charges reported call by call, up to now, with no daily record written yet:
    // $0.38, $0.31, $0.002 and $0.05 of live work, never the $1.50 test. The call that reported none is named, never
    // counted as zero.
    await expect(page.locator("#provider")).toContainText("$0.74 charged");
    await expect(page.locator("#provider")).toContainText("1 call reported no cost");
    await expect(page.locator("#provider")).not.toContainText("$0.00");
    await expect(page.locator("#task-chat")).toContainText("Ask Overvoid");
    expect(await fits(page)).toBe(true);
    await accessible(page);
    await shot(page, "models", info.project.name);

    await page.goto(`${app.url}/spending`);
    const byModel = page.locator("#by-model");
    await expect(byModel.locator("h2")).toHaveText("AI cost by model");
    await expect(byModel).toContainText("Second Choice 1");
    await expect(byModel).toContainText(FIRST);
    await expect(byModel).toContainText("Private tests, 30 days");
    expect(await fits(page)).toBe(true);
    await accessible(page);
    await shot(page, "spending", info.project.name);
  });

  test("opportunities say who is speaking, keep buyer demand apart, and say what a waiting item waits for", async ({ page }, info) => {
    await openAs(page, app, "viewer", "/opportunities");
    const main = page.locator("main");
    const tabs = page.getByRole("navigation", { name: "Kind of opportunity" });
    // Each count says what it counts, and the groups add up to all that is open.
    await expect(tabs.getByRole("link", { name: /Buyer demand/ })).toContainText("2");
    await expect(tabs.getByRole("link", { name: /Not buyer demand/ })).toContainText("2");
    await expect(tabs.getByRole("link", { name: /Campaign pieces/ })).toContainText("1");
    await expect(tabs.getByRole("link", { name: /All open/ })).toContainText("5");
    await expect(page.locator("#counted")).toContainText("Buyer demand counts:");
    const feed = page.locator("#considered > li").filter({ hasText: "A pet supplies store wants someone reliable to fix its product feed and handle SEO" });
    await expect(feed.locator("dt")).toHaveText(["Who is speaking", "What they want", "Kind of statement"]);
    await expect(feed).toContainText("Owner of a Shopify store selling pet supplies");
    await expect(feed).toContainText("Asking to buy or hire");
    await expect(feed).toContainText("A prospective customer is speaking. Overvoid counts this as buyer demand.");
    // What it waits for, from the exact permission selection recorded.
    await expect(feed).toContainText("It waits for permission: no account has been given permission to publish or send it. It could go out as: LinkedIn post.");
    await expect(page.locator("#considered > li").filter({ hasText: "A bakery asks for a logo designer this month" })).toContainText("Kept as evidence, on purpose.");
    expect(await fits(page)).toBe(true);
    await accessible(page);
    await shot(page, "opportunities", info.project.name);

    await tabs.getByRole("link", { name: /Not buyer demand/ }).click();
    await expect(page.locator("#counted")).toContainText("Not buyer demand counts:");
    const job = page.locator("#considered > li").filter({ hasText: "A furniture retailer is hiring a full-time SEO manager" });
    await expect(job).toContainText("Job advertisement");
    await expect(job).toContainText("Not buyer demand. A job advertisement: an employer hiring staff, not a buyer of a service.");
    await expect(page.locator("#considered > li").filter({ hasText: "An agency advertises its own link building packages" })).toContainText("Not buyer demand. A provider advertising their own services, not a buyer.");
    // The recorded phrase is never shown: the screen says what it means.
    await expect(job).toContainText("no account has been given permission to publish or send this kind of piece, or no verified page exists to send people to");
    await expect(main).not.toContainText("no granted channel or verified destination");
    expect(await fits(page)).toBe(true);
    await accessible(page);

    await page.goto(`${app.url}/opportunities/${seeded.opportunity.job}`);
    await expect(main).toContainText("Not buyer demand");
    await expect(main).toContainText("Hiring manager at a furniture retailer");
    // A job advertisement is not described as an open request from a buyer.
    await expect(main).not.toContainText("A request that is still open.");
    await expect(main).not.toContainText("Original request");
    await expect(main).not.toContainText("no granted channel or verified destination");
    const recorded = await unfold(page.locator("#decision"), "The recorded reason");
    await expect(recorded).toContainText("not ready: no account has been given permission to publish or send this kind of piece, or no verified page exists to send people to");
    await expect(main).not.toContainText("no granted channel or verified destination");
    expect(await fits(page)).toBe(true);
    await accessible(page);
    await shot(page, "opportunity", info.project.name);
  });
});
