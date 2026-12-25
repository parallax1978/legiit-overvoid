/**
 * Teaching Overvoid, as a person does it: the page of one private draft explains why it was written the way it was
 * (its brief, the editor's verdict, the checks, both versions side by side), each answer is asked for once and shown
 * as being prepared, an example saved from the page appears under "What you taught Overvoid", and the Content list
 * says whether new pieces wait for approval and marks what the editor turned down. Nothing here sends anything.
 * Local test data only; every name and address is made up.
 */
import { expect, test, type Page } from "@playwright/test";
import type { TestDb } from "../support/db";
import { accessible, answer, fits, openAs } from "./person";
import { startApp, type App } from "./support";

test.describe.configure({ mode: "serial" });

const HOUR = 3_600_000;
const FIRST = "Hiring a Shopify developer? Go beyond the CV: ask about past projects, their role and their plan for updates after launch.\n\nBrowse Shopify & WooCommerce services on Legiit: https://legiit.com/categories/ecommerce/shopify-woocommerce";
const SECOND = "A Shopify developer's CV tells you what they built. Ask what broke after launch, and who fixed it.\n\nCompare Shopify developers on Legiit: https://legiit.com/categories/ecommerce/shopify-woocommerce";
const MINE = "Before you hire a Shopify developer, ask what broke after their last launch and who fixed it.\n\nCompare Shopify developers on Legiit: https://legiit.com/categories/ecommerce/shopify-woocommerce";
const TURNED_DOWN = "Legiit sells digital services, so it has no honest way to help a reader who needs a plumber";

let app: App;
let ids: { draft: string; rejected: string; owner: string };

async function seed(t: TestDb): Promise<typeof ids> {
  const q = (sql: string, params: unknown[] = []) => t.su.query(sql, params);
  const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * HOUR);
  const owner = (await q(`select id from ov.users where email = 'owner@example.test'`)).rows[0].id as string;
  await q(`insert into ov.facts (key, value, status, verified_at) values ('claim.reviews_from_orders', '{"statement": "Every review on Legiit comes from a completed order."}', 'verified', $1)`, [at(48)]);
  const strategy = (await q(`insert into ov.strategies (version, body, input_hash, reason) values (1, '{}', 'h-teach', 'first') returning id`)).rows[0].id;
  const campaign = (await q(`insert into ov.campaigns (key, strategy_id, product, title, seed, proposal) values ('hiring-without-regret', $1, 'marketplace', 'Hiring without regret', '{}', '{}') returning id`, [strategy])).rows[0].id;
  const work = async (key: string, state: string, meta: Record<string, unknown>, text: string) => {
    const gate = (await q(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome) values ('work_order', 'work_order', $1, 'h', 'seller-rule/5', true, 'pass') returning id`, [key])).rows[0].id;
    return (
      await q(
        `insert into ov.work_orders (family, channel, form, kind, action_kind, audience, evidence, angle, destination_url, measurement, role, next_decision_at, state, work_order_gate_id, preview, products, objective, meta, created_at)
         values ('09-organic-social', 'x', 'post', 'original', 'original', '{"intents": ["buyers_of_services"]}', '{}', $1, 'https://legiit.com/categories/ecommerce/shopify-woocommerce', '{"metrics": ["qualified_visits"]}', 'copywriter', now() + interval '1 day', $2, $3, true, '{marketplace}', 'buyer_acquisition', $4, $5) returning id`,
        [text, state, gate, meta, at(30)],
      )
    ).rows[0].id as string;
  };
  const version = async (workOrderId: string, hash: string, hoursAgo: number, text: string, passed: boolean, inputs: Record<string, unknown>, quality: Record<string, unknown>, claims: string[] = []) => {
    const asset = (await q(`insert into ov.assets (work_order_id, kind, channel, created_at) values ($1, 'post', 'x', $2) returning id`, [workOrderId, at(hoursAgo)])).rows[0].id;
    await q(`insert into ov.asset_versions (asset_id, version, content, content_hash, inputs, quality, quality_passed, claims, created_at) values ($1, 1, $2, $3, $4, $5, $6, $7, $8)`, [asset, { text }, hash, inputs, quality, passed, claims, at(hoursAgo)]);
  };
  const brief = {
    reader: "An owner of a Shopify shop who needs a developer for ongoing work", problem: "They cannot tell a dependable developer from a good CV", theirWords: ["I'm looking for a Shopify developer to work with on an ongoing basis."],
    motivation: "A shop that keeps working after launch, without chasing the person who built it", objections: ["A marketplace is a lottery", "Good developers are already booked"],
    help: "Legiit lists Shopify developers with reviews from buyers who completed an order.", difference: "Every review on Legiit comes from a completed order.", proofFactIds: ["claim.reviews_from_orders"], action: "Compare Shopify developers on Legiit",
    whyHere: "The question was asked in public, and X is where shop owners trade this kind of advice.", approach: "proof", concept: "Ask what broke, not what was built", register: "dry", sell: "soft",
    guidance: [], examples: { good: [], bad: [] }, feedback: [],
    campaign: { title: "Hiring without regret", concept: "What a CV hides, and the questions that show it", role: "The opening post: one question a buyer can use today", audience: "Shop owners hiring their first developer", positioning: "On the buyer's side of the table" },
  };
  const scores = (v: number) => ({ interesting: v, relevant: v + 0.05, commercial: v, credible: 0.9, distinctive: v - 0.05, fit: v });
  const asked = { at: at(4).toISOString(), by: owner, kind: "rewrite", note: "Do not open with a question. Lead with what to ask." };
  const job = (await q(`insert into ov.jobs (key, class, payload, state, due_at, result) values ('rework:seed-teach:1', 'rework', $1, 'succeeded', $2, '{"recorded": "rewrite"}') returning id`, [{ ...asked, workOrderId: "seed" }, at(4)])).rows[0].id;
  const draft = await work("teach:draft", "preview", { campaignId: campaign, feedback: [{ ...asked, job }], verdict: { at: asked.at, by: owner, kind: "rewrite" }, revision: 2 }, "Vetting a Shopify developer for ongoing work");
  await version(draft, "h-teach-1", 20, FIRST, false, { brief, context: { strategyVersion: 1, campaignId: campaign, assetKey: "opening-post" } }, {
    defects: [{ code: "editorial", detail: "the editor would not publish it as it is: the editor asked for changes" }], repairs: 2,
    repaired: [{ code: "editor_stock_question", detail: "editor: it opens with the topic as a question and goes straight to a pitch Fix: open with what this reader does not know yet" }],
    reviewer: { pass: true, score: 0.82, defects: [] }, sellerClassifier: { recruits: false, reason: "" },
    editor: { verdict: "revise", scores: { ...scores(0.6), interesting: 0.4, distinctive: 0.4 }, swap: { generic: true, why: "any marketplace could post this unchanged" }, best: "", problems: [{ code: "stock_question", detail: "it opens with the topic as a question and goes straight to a pitch", fix: "open with what this reader does not know yet" }], note: "Sound advice, told the way everybody tells it.", decision: { outcome: "revise", why: "the editor asked for changes", min: 0.4, mean: 0.63 } },
  }, ["claim.reviews_from_orders"]);
  await version(draft, "h-teach-2", 3, SECOND, true, { brief: { ...brief, guidance: ["Write like a person, not a brochure."], feedback: [asked.note] }, request: asked, context: { strategyVersion: 1, campaignId: campaign, assetKey: "opening-post" } }, {
    defects: [], repairs: 0, repaired: [], reviewer: { pass: true, score: 0.9, defects: [] }, sellerClassifier: { recruits: false, reason: "" },
    editor: { verdict: "publish", scores: scores(0.85), swap: { generic: false, why: "" }, best: "It gives the reader one question they can use today.", problems: [], note: "It says one specific thing and stops.", decision: { outcome: "publish", why: "the editor would publish it unchanged", min: 0.8, mean: 0.86 } },
  }, ["claim.reviews_from_orders"]);
  const rejected = await work("teach:rejected", "retired", { retired: `editor: ${TURNED_DOWN}` }, "A reader who needs a plumber this weekend");
  await version(rejected, "h-teach-3", 10, "Need a plumber this weekend? Find local trades on Legiit.", false, {}, {
    defects: [{ code: "editorial", detail: `the editor turned it down: ${TURNED_DOWN}` }], reviewer: { pass: true, score: 0.8, defects: [] }, sellerClassifier: { recruits: false, reason: "" },
    editor: { verdict: "reject", scores: scores(0.35), swap: { generic: true, why: "" }, best: "", problems: [{ code: "off_brief", detail: "Legiit has no service for this reader", fix: "do not publish" }], note: "", decision: { outcome: "reject", why: TURNED_DOWN, min: 0.3, mean: 0.44 } },
  });
  return { draft, rejected, owner };
}

test.beforeAll(async () => {
  app = await startApp({ OV_CMO_MODEL: "" }, { bare: true, prepare: async (t) => void (ids = await seed(t)) });
});
test.afterAll(async () => app?.stop());

const sql = async (text: string, params: unknown[] = []) => (await app.t.su.query(text, params)).rows;
const region = (page: Page, name: string | RegExp) => page.getByRole("main").getByRole("region", { name });
const latestJob = async (kind: string) => (await sql(`select id, key, payload, state from ov.jobs where class = 'rework' and payload->>'workOrderId' = $1 and payload->>'kind' = $2 order by created_at desc limit 1`, [ids.draft, kind]))[0];
/** The engine deals with what waits on the draft, the way it records an answer: on the piece, with the job that carried it. */
async function engineRecords(): Promise<void> {
  for (const j of await sql(`select id, payload from ov.jobs where class = 'rework' and state = 'queued' and payload->>'workOrderId' = $1 order by created_at`, [ids.draft])) {
    const entry = { at: new Date().toISOString(), by: j.payload.by, kind: j.payload.kind, note: j.payload.note, job: j.id };
    await sql(`update ov.work_orders set meta = jsonb_set(meta, '{feedback}', (meta->'feedback') || $2::jsonb) where id = $1`, [ids.draft, JSON.stringify([entry])]);
    await sql(`update ov.jobs set state = 'succeeded', result = $2 where id = $1`, [j.id, { recorded: j.payload.kind }]);
  }
}

test("a draft's page says why it was written this way: the brief, the editor's verdict, the checks and both versions", async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openAs(page, app, "owner", `/work/${ids.draft}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  const main = page.getByRole("main");
  await expect(main.locator(".post-text").first()).toHaveText(SECOND);

  const written = region(page, "Why it was written this way");
  for (const text of ["Who it is for", "An owner of a Shopify shop who needs a developer for ongoing work", "How they put it", "I'm looking for a Shopify developer to work with on an ongoing basis.", "The idea", "Ask what broke, not what was built", "Sell with facts", "Dry and understated", "The proof it used", "Every review on Legiit comes from a completed order.", "What it asks the reader to do", "Compare Shopify developers on Legiit"]) {
    await expect(written, text).toContainText(text);
  }
  await expect(written.getByRole("link", { name: "Hiring without regret" })).toHaveAttribute("href", "/strategy/hiring-without-regret");
  await expect(written).toContainText("The opening post: one question a buyer can use today");
  await expect(written).toContainText("1 standing preference or instruction");

  const editor = region(page, "What the editor thought");
  await expect(editor).toContainText("The editor would publish it as written.");
  await expect(editor).toContainText("It says one specific thing and stops.");
  await expect(editor.getByRole("list", { name: "The editor's six scores" }).getByRole("listitem")).toHaveCount(6);
  await expect(editor).toContainText("Sounds like Legiit");
  await expect(editor).toContainText("8.5 out of 10");

  // The checks are a separate judgement: facts and rules, not quality.
  const checks = region(page, "Checks");
  await expect(checks).toContainText("The editor judges quality. The checks judge facts and rules");
  for (const text of ["Facts and policy", "found nothing wrong", "The seller rule", "It does not recruit freelancers or sellers.", "Rules checked in code"]) await expect(checks, text).toContainText(text);

  // Two versions, the newest first, with what changed it; before and after side by side on a computer, stacked on a phone.
  const versions = region(page, "Versions");
  await expect(versions.getByRole("heading", { name: /Version 2, the newest: You asked for a rewrite/ })).toBeVisible();
  await expect(versions).toContainText("“Do not open with a question. Lead with what to ask.”");
  const before = versions.getByRole("heading", { name: "Before: version 1" }).first();
  const after = versions.getByRole("heading", { name: "After: version 2" });
  await expect(before.locator("..")).toContainText("Hiring a Shopify developer? Go beyond the CV");
  await expect(after.locator("..")).toContainText("Ask what broke after launch, and who fixed it.");
  const [a, b] = [(await before.boundingBox())!, (await after.boundingBox())!];
  if (info.project.name === "desktop") {
    expect(Math.abs(a.y - b.y)).toBeLessThan(2);
    expect(b.x).toBeGreaterThan(a.x + 200);
  } else {
    expect(Math.abs(a.x - b.x)).toBeLessThan(2);
    expect(b.y).toBeGreaterThan(a.y + 40);
  }
  // The first version keeps its own story: what the editor asked for before it was kept.
  await versions.getByText(/Version 1: the first version/).click();
  await expect(versions).toContainText("The editor asked for changes before it could be published.");
  await versions.getByText(/Corrected 2 times before it was kept/).click();
  await expect(versions).toContainText("It opens with the topic as a question and goes straight to a pitch");

  // What was asked earlier is on the page, and the page says plainly that a private draft is never sent.
  const verdict = region(page, "What do you think of it?");
  await expect(verdict).toContainText("A private draft is never sent.");
  await expect(verdict).toContainText("teaches Overvoid what you like");
  await expect(verdict).toContainText("You asked for a rewrite: “Do not open with a question. Lead with what to ask.”");
  for (const name of [/publish/i, /^send/i, /^post/i, /^approve/i]) await expect(main.getByRole("button", { name })).toHaveCount(0);

  if (process.env.OV_SHOTS) await page.screenshot({ path: `${process.env.OV_SHOTS}/teach-piece-${info.project.name}.png`, fullPage: true });
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await page.evaluate(async () => {
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      await Promise.allSettled(document.getAnimations().map((x) => x.finished));
    });
    await accessible(page);
  }
  expect(await fits(page)).toBe(true);
  // The narrowest phone, and a wide desk.
  await page.setViewportSize(info.project.name === "phone" ? { width: 320, height: 640 } : { width: 1440, height: 970 });
  expect(await fits(page)).toBe(true);
});

test("each answer is asked for once, shown as being prepared, and sends nothing", async ({ page }, info) => {
  test.setTimeout(180_000);
  const before = (await sql(`select to_jsonb(w) - 'updated_at' as w from ov.work_orders w where id = $1`, [ids.draft]))[0].w;
  await openAs(page, app, "owner", `/work/${ids.draft}`);
  const verdict = region(page, "What do you think of it?");
  const dialog = (name: string | RegExp) => page.getByRole("dialog", { name });
  const base = { workOrderId: ids.draft, by: ids.owner };

  // Their own wording: the form holds the text as it stands.
  await verdict.getByRole("button", { name: "Edit the text" }).click();
  await expect(dialog("Edit the text").getByRole("textbox", { name: "Text", exact: true })).toHaveValue(SECOND);
  await dialog("Edit the text").getByRole("textbox", { name: "Text", exact: true }).fill(MINE);
  if (process.env.OV_SHOTS) await page.screenshot({ path: `${process.env.OV_SHOTS}/teach-edit-${info.project.name}.png` });
  await dialog("Edit the text").getByRole("button", { name: "Save my wording" }).click();
  await expect(answer(page)).toContainText("Asked for");
  await expect(verdict).toContainText("Asked for, being prepared");
  await expect(verdict).toContainText("You wrote it in your own words.");
  expect((await latestJob("edit")).payload).toEqual({ ...base, kind: "edit", note: "", text: MINE });
  // While the new version is on its way there is nothing to answer.
  await expect(verdict).toContainText("Overvoid is preparing a new version of this draft.");
  for (const name of ["I like this as written", "Ask for a rewrite", "Try another angle", "Edit the text", "Reject"]) await expect(verdict.getByRole("button", { name, exact: true })).toHaveCount(0);
  await engineRecords();
  await page.reload();

  await verdict.getByRole("button", { name: "Ask for a rewrite" }).click();
  await dialog("Ask for a rewrite").getByLabel("What should change?").fill("Lead with the price.");
  await dialog("Ask for a rewrite").getByRole("button", { name: "Ask for the rewrite" }).click();
  await expect(answer(page)).toContainText("Asked for");
  await expect(verdict.locator(".teach-asked")).toContainText("Asked for, being prepared");
  await expect(verdict.locator(".teach-asked")).toContainText("You asked for a rewrite: “Lead with the price.”");
  expect((await latestJob("rewrite")).payload).toEqual({ ...base, kind: "rewrite", note: "Lead with the price." });
  await engineRecords();
  await page.reload();

  await verdict.getByRole("button", { name: "Try another angle" }).click();
  await dialog("Try another angle").getByRole("button", { name: "Try another angle" }).click();
  await expect(answer(page)).toContainText("Asked for");
  await expect(verdict.locator(".teach-asked")).toContainText("You asked for another angle");
  expect((await latestJob("angle")).payload).toEqual({ ...base, kind: "angle", note: "Try a different angle from the one this draft took." });
  await engineRecords();
  await page.reload();

  // A rejection needs its reason.
  await verdict.getByRole("button", { name: "Reject", exact: true }).click();
  await dialog("Reject this draft?").getByRole("button", { name: "Reject this draft" }).click();
  await expect(dialog("Reject this draft?")).toBeVisible();
  expect(await latestJob("reject")).toBeUndefined();
  await dialog("Reject this draft?").getByLabel("What do you dislike about it?").fill("It sounds like a brochure.");
  await dialog("Reject this draft?").getByRole("button", { name: "Reject this draft" }).click();
  await expect(answer(page)).toContainText("Asked for");
  await expect(verdict.locator(".teach-asked")).toContainText("You rejected it: “It sounds like a brochure.”");
  await expect(verdict.locator(".teach-asked")).toContainText("Asked for, being set aside");
  expect((await latestJob("reject")).payload).toEqual({ ...base, kind: "reject", note: "It sounds like a brochure." });

  // Liking it keeps it as an example of good work, which is what teaches Overvoid.
  await verdict.getByRole("button", { name: "I like this as written" }).click();
  await expect(dialog("You like this draft as written").getByLabel(/Keep it as an example of good work/)).toBeChecked();
  await dialog("You like this draft as written").getByRole("button", { name: "Yes, I like it" }).click();
  await expect(answer(page)).toContainText("Asked for");
  await expect(answer(page)).toContainText("kept as an example of good work");
  await expect(verdict.locator(".teach-asked")).toContainText("You liked it as written.");
  await expect(verdict.locator(".teach-asked")).toContainText("Asked for, being recorded");
  await expect(verdict).toContainText("Saved as an example of good work by Owner");
  expect((await latestJob("approve")).payload).toEqual({ ...base, kind: "approve", note: "", saveAs: "example_good" });

  // One job for each answer, each keyed by the piece and the moment; nothing was sent and the draft is as it was.
  const jobs = await sql(`select key, payload->>'kind' as kind from ov.jobs where class = 'rework' and payload->>'workOrderId' = $1 order by created_at`, [ids.draft]);
  expect(jobs.map((j) => j.kind)).toEqual(["edit", "rewrite", "angle", "reject", "approve"]);
  for (const j of jobs) expect(j.key).toMatch(new RegExp(`^rework:${ids.draft}:\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z$`));
  expect((await sql(`select count(*)::int as n from ov.actions`))[0].n).toBe(0);
  const now = (await sql(`select to_jsonb(w) - 'updated_at' as w from ov.work_orders w where id = $1`, [ids.draft]))[0].w;
  expect({ ...now, meta: { ...now.meta, feedback: before.meta.feedback } }).toEqual(before);
  expect(now).toMatchObject({ preview: true, state: "preview", account_id: null });
});

test("an example saved from a piece appears under What you taught Overvoid, apart from the lessons", async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openAs(page, app, "owner", "/learning?view=taught");
  const main = page.getByRole("main");
  await expect(main).toContainText("Preferences are what you like; lessons are what results showed.");
  const good = region(page, "Examples of good work");
  await expect(good).toContainText("Ask what broke after launch, and who fixed it.");
  await expect(good).toContainText("In use");
  await expect(good).toContainText("Saved by Owner");
  await expect(good.getByRole("link", { name: "Open the piece" })).toHaveAttribute("href", `/work/${ids.draft}`);
  await expect(region(page, "Examples of what to avoid")).toContainText("No examples of what to avoid yet");
  // What was answered on pieces: the newest still being prepared, the earlier ones dealt with.
  const said = region(page, "What you said about pieces");
  await expect(said).toContainText("Asked for, being recorded");
  await expect(said).toContainText("You liked it as written.");
  await expect(said).toContainText("You asked for a rewrite: “Lead with the price.”");

  // A preference in a sentence, in force at once, and switched off without being deleted.
  const preferences = region(page, "Your preferences");
  await preferences.getByLabel("Add a preference, in a sentence").fill("Never open with a question.");
  await preferences.getByRole("button", { name: "Add preference" }).click();
  await expect(answer(page)).toContainText("Preference added");
  await expect(preferences.getByRole("listitem").filter({ hasText: "Never open with a question." })).toContainText("In use");
  await expect(preferences).toContainText("Added by Owner");
  expect(await sql(`select scope, text, structured, active from ov.shared_instructions where structured->>'kind' = 'preference'`)).toEqual([{ scope: "editorial", text: "Never open with a question.", structured: { kind: "preference" }, active: true }]);
  if (process.env.OV_SHOTS) await page.screenshot({ path: `${process.env.OV_SHOTS}/teach-taught-${info.project.name}.png`, fullPage: true });
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await page.evaluate(async () => {
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      await Promise.allSettled(document.getAnimations().map((x) => x.finished));
    });
    await accessible(page);
  }
  expect(await fits(page)).toBe(true);
  await preferences.getByRole("button", { name: /^Switch off: Never open with a question/ }).click();
  await expect(answer(page)).toContainText("switched off");
  await expect(preferences.getByRole("listitem").filter({ hasText: "Never open with a question." })).toContainText("Switched off");
  expect(await sql(`select text, active from ov.shared_instructions where structured->>'kind' = 'preference'`)).toEqual([{ text: "Never open with a question.", active: false }]);

  // The same piece kept the other way takes the place of the first; the first stays in the history, switched off.
  await page.goto(`${app.url}/work/${ids.draft}`);
  await region(page, "What do you think of it?").getByRole("button", { name: "Save as an example of what to avoid" }).click();
  await expect(answer(page)).toContainText("Saved as an example of what to avoid");
  await page.goto(`${app.url}/learning?view=taught`);
  await expect(region(page, "Examples of what to avoid").getByRole("listitem").filter({ hasText: "Ask what broke after launch" })).toContainText("In use");
  await expect(region(page, "Examples of good work").getByRole("listitem").filter({ hasText: "Ask what broke after launch" })).toContainText("Switched off");
  // The lessons are another thing, on their own tab: nothing taught by a person is counted as one.
  await main.getByRole("link", { name: /^Lessons/ }).first().click();
  await expect(region(page, "Lessons")).toContainText("No lessons yet");
});

test("the Content list says whether new pieces wait for approval, and marks what the editor turned down", async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openAs(page, app, "owner", "/content");
  const main = page.getByRole("main");
  await expect(main.locator("#approve-first")).toContainText("Approve before publishing is off.");
  await expect(main.locator("#approve-first").getByRole("link", { name: "Change this in Settings" })).toHaveAttribute("href", "/settings/controls#reviews");
  await main.getByRole("link", { name: /^Turned down by the editor/ }).click();
  await expect(page).toHaveURL(/show=editor/);
  const row = main.getByRole("listitem").filter({ hasText: "Need a plumber this weekend?" });
  await expect(row).toContainText(`The editor turned it down: ${TURNED_DOWN}.`);
  await expect(main.getByRole("listitem").filter({ hasText: "Ask what broke after launch" })).toHaveCount(0);
  if (process.env.OV_SHOTS) await page.screenshot({ path: `${process.env.OV_SHOTS}/teach-content-${info.project.name}.png`, fullPage: true });
  await accessible(page);
  expect(await fits(page)).toBe(true);
  // The same reason where the piece is listed with everything else that stopped.
  await page.goto(`${app.url}/content?show=stopped`);
  await expect(main.getByRole("listitem").filter({ hasText: "Need a plumber this weekend?" })).toContainText(`The editor turned it down: ${TURNED_DOWN}.`);
  // Its own page gives the verdict, and offers to open it again.
  await main.getByRole("listitem").filter({ hasText: "Need a plumber this weekend?" }).getByRole("link", { name: /Inspect draft/ }).click();
  await expect(region(page, "What do you think of it?")).toContainText(`The editor turned this draft down, so it was set aside: ${TURNED_DOWN}.`);
  await expect(region(page, "What the editor thought")).toContainText("The editor turned it down: in its view this piece should not be published in any form.");
  await expect(region(page, "What do you think of it?").getByRole("button", { name: "Ask for a rewrite" })).toBeVisible();
  await expect(region(page, "What do you think of it?").getByRole("button", { name: "I like this as written" })).toHaveCount(0);

  // The owner's switch is what the line reports.
  await sql(`alter table ov.review_controls disable trigger user`);
  await sql(`update ov.review_controls set enabled = true where control = 'review_o'`);
  await sql(`alter table ov.review_controls enable trigger user`);
  await page.goto(`${app.url}/content`);
  await expect(main.locator("#approve-first")).toContainText("Approve before publishing is on. Every new piece waits for a person before it is published or sent.");
});

test("a reviewer answers a draft but cannot keep examples; a viewer can only read", async ({ page }) => {
  await engineRecords();
  await openAs(page, app, "reviewer", `/work/${ids.draft}`);
  let verdict = region(page, "What do you think of it?");
  await expect(verdict.getByRole("button", { name: "Ask for a rewrite" })).toBeVisible();
  await expect(verdict.getByRole("button", { name: /^Save as an example/ })).toHaveCount(0);
  await expect(verdict).toContainText("Only the owner, or a person who may write shared instructions, can keep examples.");
  await verdict.getByRole("button", { name: "I like this as written" }).click();
  await expect(page.getByRole("dialog", { name: "You like this draft as written" }).getByRole("checkbox")).toHaveCount(0);
  await page.getByRole("dialog", { name: "You like this draft as written" }).getByRole("button", { name: "Yes, I like it" }).click();
  await expect(answer(page)).toContainText("Asked for");
  await expect(verdict.locator(".teach-asked")).toContainText("You liked it as written.");
  await openAs(page, app, "reviewer", "/learning?view=taught");
  await expect(page.getByRole("main").getByRole("button", { name: /Add preference|Switch/ })).toHaveCount(0);

  await openAs(page, app, "viewer", `/work/${ids.draft}`);
  verdict = region(page, "What do you think of it?");
  await expect(verdict).toContainText("Only a reviewer or the owner can answer a draft.");
  await expect(verdict.getByRole("button")).toHaveCount(0);
  // They still read the whole story.
  await expect(region(page, "Why it was written this way")).toContainText("Ask what broke, not what was built");
  await expect(verdict.locator(".teach-asked")).toContainText("Reviewer liked it as written.");
});
