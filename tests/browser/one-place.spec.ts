// One page to look at (D-118 to D-120), in a real browser on phone and desktop sizes: a waiting reply shows the message
// it answers, email drafts and the team's jobs are on Needs attention, an opportunity can be gone after or dropped, and
// Activity opens on what Overvoid did by itself.
import { seedBlogImprovement } from "../support/briefing-seed";
import { test, expect } from "@playwright/test";
import { accessible, fits, openAs } from "./person";
import { holdForReview } from "../../src/engine/decisions";
import { currentCampaign } from "../../src/engine/pipeline/big-campaigns";
import { startApp, type App } from "./support";

let app: App & { items: Record<string, string> };
const email: string[] = [];

test.beforeAll(async () => {
  app = await startApp();
  const q = async (sql: string, p: unknown[] = []) => (await app.t.su.query(sql, p)).rows;
  await q(`insert into ov.accounts (id, identity, channel, provider, external_id, display_name) values ('acct-yt', 'legiit', 'youtube', 'youtube', 'UC1', 'Legiit')`);
  const talk = (await q(`insert into ov.conversations (channel, account_id, handle, external_thread_id, state) values ('youtube', 'acct-yt', '@billy', 'yt-1', 'open') returning id`))[0].id;
  await q(`insert into ov.inbound_messages (conversation_id, external_id, received_at, body, evidence_class, url) values ($1, 'c-1', now(), 'How much does a logo cost on here?', 'simulated', 'https://www.youtube.com/watch?v=abc&lc=c-1')`, [talk]);
  const a = (await q(
    `insert into ov.actions (action_key, channel, operation, account_id, kind, content_hash, state, wake_at, payload, recipients, conversation_id) values ('yt-reply', 'youtube', 'youtube.comments.reply', 'acct-yt', 'reply', 'h-yt', 'eligible', now(), $1, $2, $3) returning *`,
    [{ text: "Most logos on Legiit start under $100.", request: { inReplyTo: "c-1", text: "Most logos on Legiit start under $100." } }, JSON.stringify([{ id: "@billy" }]), talk],
  ))[0];
  const c = await app.t.su.connect();
  try {
    await holdForReview(c, a, ["review_a"] as never, new Date(), null);
  } finally {
    c.release();
  }
  const gate = (await q(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome) values ('work_order', 'work_order', 'one', 'h', 'seller-rule/5', true, 'pass') returning id`))[0].id;
  for (const [n, channel, subject] of [[1, "email", "What should you order next?"], [2, "outreach", "A partner idea for your agency list"]] as const) {
    const w = (await q(`insert into ov.work_orders (family, channel, form, kind, action_kind, audience, evidence, angle, measurement, role, next_decision_at, state, work_order_gate_id, preview, products) values ('14-email', $1, 'issue', 'original', 'original', '{}', '{}', 'An email', '{}', 'copywriter', now(), 'preview', $2, true, '{marketplace}') returning id`, [channel, gate]))[0].id;
    const asset = (await q(`insert into ov.assets (work_order_id, kind, channel) values ($1, 'email', $2) returning id`, [w, channel]))[0].id;
    await q(`insert into ov.asset_versions (asset_id, version, content, content_hash, quality_passed, inputs) values ($1, 1, $2, $3, true, '{}')`, [asset, { subject, text: `The whole email number ${n}.` }, `one-${n}`]);
    email.push(String(w));
  }
  await q(`insert into ov.sources (id, family, kind, config, active) values ('one', '02-research-listening', 'web.demand', '{}', false)`);
  for (const what of ["Logo for a bakery", "Website for a plumber"]) {
    const f = (await q(`insert into ov.findings (signal_ids, source_id, family, kind, summary, quote, url, observed_at, products, evidence_strength, fresh_until, meta, dedupe_key) values ('{}', 'one', '02-research-listening', 'demand', $1, $1, $2, now(), '{marketplace}', 0.8, now() + interval '9 days', '{"signal":"request","buyerIntent":"buyer","freshness":"current"}', $1) returning id`, [what, `https://community.example/${encodeURIComponent(what)}`]))[0].id;
    const g = (await q(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome) values ('intake', 'opportunity', $1, 'h', 'seller-rule/5', true, 'pass') returning id`, [what]))[0].id;
    await q(`insert into ov.opportunities (family, origin, finding_ids, products, objective, audience_intents, angle, work_kind, owner_role, next_check_at, dedupe_key, state, score_value, qualifies, intake_gate_id, evidence_class) values ('02-research-listening', 'listening', $1, '{marketplace}', 'buyer_acquisition', '{buyers_of_services}', $2, 'original', 'strategist', now(), $2, 'scored', 0.6, true, $3, 'simulated')`, [[f], what, g]);
  }
  const ask = (await q(`select id from ov.opportunities where angle = 'Logo for a bakery'`))[0].id;
  await q(`update ov.findings set url = 'https://x.com/bakery/status/111', quote = 'I need a logo designer for my bakery' where summary = 'Logo for a bakery'`);
  await q(`update ov.opportunities set meta = '{"sourceUrl":"https://x.com/bakery/status/111"}', deadline = now() + interval '1 day' where id = $1`, [ask]);
  const reply = (await q(`insert into ov.work_orders (opportunity_id, family, channel, form, kind, action_kind, audience, evidence, angle, measurement, role, next_decision_at, state, work_order_gate_id, preview, products, meta) values ($1, '02-research-listening', 'x', 'reply', 'original', 'original', '{}', '{}', 'Logo', '{}', 'copywriter', now(), 'preview', $2, true, '{marketplace}', '{"answering":{"who":"@bakery","postId":"111","url":"https://x.com/bakery/status/111","service":"Logo design"}}') returning id`, [ask, gate]))[0].id;
  const words = (await q(`insert into ov.assets (work_order_id, kind, channel) values ($1, 'reply', 'x') returning id`, [reply]))[0].id;
  await q(`insert into ov.asset_versions (asset_id, version, content, content_hash, quality_passed, inputs) values ($1, 1, $2, 'one-reply', true, '{}')`, [words, { text: "You can compare logo designers and their prices here: https://legiit.com/categories/graphics-design" }]);
  await seedBlogImprovement(app.t.su, { slug: "worth", title: "What is a customer worth?", reasons: ["no_internal_links"] });
  await q(`update ov.opportunities set meta = meta || $1 where meta->>'liveUrl' = 'https://legiit.com/blog/worth'`, [{ linkEdits: [{ sentence: "Before you order SEO services, write down what a new customer is worth.", words: "SEO services", url: "https://legiit.com/categories/seo" }] }]);
  await q(`insert into ov.source_reads (source_id, at, outcome, items, new_items, findings, opportunities) values ('one', now(), 'read', 9, 4, 3, 2)`);
});
test.afterAll(async () => app?.stop());
const shot = async (page: import("@playwright/test").Page, name: string, project: string) => {
  if (process.env.OV_SHOTS) await page.screenshot({ path: `${process.env.OV_SHOTS}/${name}-${project}.png`, fullPage: true });
};

test("Needs attention shows the message a reply answers, the emails and the team's jobs", async ({ page }, info) => {
  await openAs(page, app, "owner", "/attention");
  const card = page.locator("li.item", { hasText: "Reply to @billy on YouTube" });
  await expect(card.locator("blockquote")).toHaveText("How much does a logo cost on here?");
  await expect(card.getByRole("link", { name: /See it on YouTube/ })).toHaveAttribute("href", "https://www.youtube.com/watch?v=abc&lc=c-1");
  await expect(card).toContainText("Most logos on Legiit start under $100.");
  await expect(page.getByRole("heading", { name: "Emails to review (2)" })).toBeVisible();
  await expect(page.locator(`#email-${email[0]}`)).toContainText("The whole email number 1.");
  await expect(page.getByRole("heading", { name: /^Jobs for your team \(\d+\)$/ })).toBeVisible();
  await shot(page, "attention", info.project.name);
  expect(await fits(page)).toBe(true);
  await accessible(page);

  if (info.project.name.includes("desktop")) {
    const person = page.locator("#asking li.item", { hasText: "@bakery needs: Logo design" });
    await expect(person.locator("blockquote")).toHaveText("I need a logo designer for my bakery");
    await expect(person.getByRole("link", { name: "Reply on X to @bakery" })).toHaveAttribute("href", /^https:\/\/x\.com\/intent\/post\?in_reply_to=111&text=You\+can\+compare/);
    await person.getByRole("button", { name: "I posted it" }).click();
    await expect(page.getByText("Noted as posted.")).toBeVisible();
    await expect(page.locator("#asking")).toHaveCount(0);
  }

  const mine = info.project.name.includes("desktop") ? 0 : 1;
  const one = page.locator(`#email-${email[mine]}`);
  if (await one.count()) {
    await one.getByRole("button", { name: mine ? "Reject" : "Approve", exact: true }).click();
    await expect(page.getByText(mine ? "Rejected. The email is set aside" : "Approved. Nothing was sent")).toBeVisible();
    await expect(page.locator(`#email-${email[mine]}`)).toHaveCount(0);
  }
});

test("an opportunity can be gone after or dropped", async ({ page }, info) => {
  await openAs(page, app, "owner", "/opportunities?show=open");
  const row = (name: string) => page.locator("#considered > li", { hasText: name });
  await shot(page, "opportunities", info.project.name);
  expect(await fits(page)).toBe(true);
  await accessible(page);
  if (await row("Website for a plumber").count()) {
    await row("Website for a plumber").getByRole("button", { name: "Drop it" }).click();
    await expect(page.getByText("Dropped. Overvoid will not work on that one.")).toBeVisible();
    await expect(row("Website for a plumber")).toHaveCount(0);
  }
  if (await row("Logo for a bakery").getByRole("button", { name: "Go after it" }).count()) {
    await row("Logo for a bakery").getByRole("button", { name: "Go after it" }).click();
    await expect(page.getByText("On it. Overvoid starts within about five minutes.")).toBeVisible();
    await expect(row("Logo for a bakery")).toContainText("You asked for this one.");
  }
});

test("Activity opens on what Overvoid did by itself", async ({ page }, info) => {
  await openAs(page, app, "viewer", "/activity");
  await expect(page.getByRole("heading", { level: 2, name: "Today" })).toBeVisible();
  await expect(page.locator("main")).toContainText("Looked for buyers 1 time, noted 3 things, got 2 ideas from them");
  await expect(page.locator("main")).toContainText("Wrote an outreach email");
  await shot(page, "activity", info.project.name);
  expect(await fits(page)).toBe(true);
  await accessible(page);
  await page.getByRole("link", { name: "Posts and messages" }).click();
  await expect(page.getByText("Everything prepared to go out, and how each one ended.")).toBeVisible();
});

test("the links to add are one list with the exact words and pages", async ({ page }, info) => {
  await openAs(page, app, "viewer", "/content/links");
  await expect(page.getByText("1 links in 1 articles.")).toHaveCount(0);
  await expect(page.getByText("1 link in 1 article.")).toBeVisible();
  await expect(page.locator("mark")).toHaveText("SEO services");
  await expect(page.getByRole("link", { name: "legiit.com/categories/seo" })).toHaveAttribute("href", "https://legiit.com/categories/seo");
  await shot(page, "links", info.project.name);
  expect(await fits(page)).toBe(true);
  await accessible(page);
});

test("the owner picks the week's big campaign with one press, and it is not asked again", async ({ page }) => {
  await app.t.su.query(`delete from ov.big_campaigns`);
  const c = await app.t.su.connect();
  try {
    await currentCampaign(c, new Date());
  } finally {
    c.release();
  }
  await openAs(page, app, "owner", "/attention");
  const pick = page.locator("#pick");
  await expect(pick.getByRole("button", { name: "Build this one" })).toHaveCount(3);
  await expect(pick).toContainText("The Real Price List");
  await expect(pick).toContainText("up to 59,000 people a month");
  await fits(page);
  await accessible(page);
  if (process.env.OV_SHOTS) await page.screenshot({ path: `${process.env.OV_SHOTS}/pick-${test.info().project.name}.png` });
  await page.locator("#pick-real-price-list").getByRole("button", { name: "Build this one" }).click();
  await expect(page.getByText("The Real Price List is this week's campaign.")).toBeVisible();
  await expect(page.locator("#pick")).toHaveCount(0);
  const rows = (await app.t.su.query(`select key, state, chosen_by is not null as by from ov.big_campaigns order by key`)).rows;
  expect(rows).toEqual([{ key: "real-price-list", state: "chosen", by: true }, { key: "second-opinion", state: "passed", by: false }, { key: "who-does-ai-recommend", state: "passed", by: false }]);
});
