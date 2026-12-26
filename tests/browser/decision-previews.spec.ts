// What a decider is shown before approving, in a real browser on phone and desktop sizes: approving pitches proposing
// Chris in bulk shows each exact pitch, whole, with its named recipients (rule C); a requested item is shown whole,
// exactly as it will be sent, with whether the outgoing message carries it once (review A).
import { test, expect } from "@playwright/test";
import { accessible, answer, fits, openAs } from "./person";
import { holdForReview } from "../../src/engine/decisions";
import { contentHashOf } from "../../src/engine/outbox";
import { startApp, type App } from "./support";

let app: App & { items: Record<string, string> };
const extra: Record<string, string> = {};

const LONG_PITCH = [
  "Hi Jordan,",
  "Chris M. Walker, who founded Legiit, would love to join Agency Growth Radio as a guest for a single interview on how agencies vet SEO freelancers before they hire.",
  ...Array.from({ length: 8 }, (_, i) => `Point ${i + 1}: what an agency owner checks in a freelancer's past work before handing over a client account, explained from what buyers on the marketplace ask most.`),
  "Thanks for considering it.",
].join("\n\n");
const SHORT_PITCH = "Hi Riley,\n\nChris M. Walker would love to speak on your panel about buying marketing services that work for small businesses.";
const ARTICLE = { kind: "article", title: "Vetting SEO freelancers", body: "Vetting SEO freelancers starts with the work they have already shipped for clients like yours." };

async function holdAction(key: string, kinds: string[], kind: string, payload: Record<string, unknown>, recipients: unknown[], inputs?: Record<string, unknown>) {
  const t = app.t;
  let versionId: string | null = null;
  if (inputs) {
    const asset = (await t.su.query(`insert into ov.assets (kind, channel) values ($1, 'email') returning id`, [kind])).rows[0].id;
    versionId = (await t.su.query(`insert into ov.asset_versions (asset_id, version, content, content_hash, quality_passed, inputs) values ($1, 1, $2, $3, true, $4) returning id`, [asset, { text: payload.text }, `h-${key}`, inputs])).rows[0].id;
  }
  const a = (
    await t.su.query(
      `insert into ov.actions (action_key, channel, operation, account_id, kind, content_hash, state, wake_at, payload, recipients, conversation_id, asset_version_id)
       values ($1, 'email', 'email.reply', 'acct-legiit', $2, $1, 'eligible', now(), $3, $4, $5, $6) returning *`,
      [key, kind, payload, JSON.stringify(recipients), kind === "cold_outreach" ? null : crypto.randomUUID(), versionId],
    )
  ).rows[0];
  const c = await t.su.connect();
  try {
    return (await holdForReview(c, a, kinds as never, new Date(), null)).itemId;
  } finally {
    c.release();
  }
}

const POST = "Before you hire an SEO freelancer, ask what they shipped last month for a business like yours.\n\nCompare SEO freelancers on Legiit: https://legiit.com/categories/seo";
const REWORDED = "Hiring an SEO freelancer? Ask what they shipped last month for a business like yours.\n\nCompare SEO freelancers on Legiit: https://legiit.com/categories/seo";

/** A new post Overvoid wrote that waits for approval before it goes out (the owner's option). Local test data only. */
async function holdPost(key: string) {
  const t = app.t;
  const gate = (await t.su.query(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome) values ('work_order', 'work_order', $1, 'h', 'seller-rule/5', true, 'pass') returning id`, [key])).rows[0].id;
  const wo = (
    await t.su.query(
      `insert into ov.work_orders (family, channel, form, kind, action_kind, audience, evidence, angle, destination_url, measurement, role, next_decision_at, state, work_order_gate_id, preview, products, objective, meta)
       values ('09-organic-social', 'x', 'post', 'original', 'original', '{"intents": ["buyers_of_services"]}', '{}', 'Vetting an SEO freelancer', 'https://legiit.com/categories/seo', '{"metrics": ["qualified_visits"]}', 'copywriter', now() + interval '1 day', 'scheduled', $1, false, '{marketplace}', 'buyer_acquisition', '{}') returning id`,
      [gate],
    )
  ).rows[0].id;
  const asset = (await t.su.query(`insert into ov.assets (work_order_id, kind, channel) values ($1, 'post', 'x') returning id`, [wo])).rows[0].id;
  const version = (await t.su.query(`insert into ov.asset_versions (asset_id, version, content, content_hash, quality_passed, inputs) values ($1, 1, $2, $3, true, '{}') returning id`, [asset, { text: POST }, `h-${key}`])).rows[0].id;
  const a = (
    await t.su.query(
      `insert into ov.actions (action_key, channel, operation, kind, content_hash, state, wake_at, payload, recipients, work_order_id, asset_version_id)
       values ($1, 'x', 'x.posts.create', 'original', $1, 'eligible', now(), $2, '[]', $3, $4) returning *`,
      [key, { text: POST }, wo, version],
    )
  ).rows[0];
  const c = await t.su.connect();
  try {
    return { wo: String(wo), actionId: String(a.id), itemId: (await holdForReview(c, a, ["review_o"] as never, new Date(), null)).itemId };
  } finally {
    c.release();
  }
}
let post: Awaited<ReturnType<typeof holdPost>>;

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  app = await startApp();
  extra.long = await holdAction("pitch-long", ["rule_c"], "cold_outreach", { text: LONG_PITCH, pitch: LONG_PITCH, proposesChris: true }, [{ id: "p1", name: "Jordan Host", address: "jordan@radio.example.test" }, { id: "p2", name: "Casey Producer", address: "casey@radio.example.test" }]);
  extra.short = await holdAction("pitch-short", ["rule_c"], "cold_outreach", { text: SHORT_PITCH, pitch: SHORT_PITCH, proposesChris: true }, [{ id: "p3", address: "riley@panel.example.test" }]);
  const reply = `Hi there,\n\nThanks for asking. Here is the article: "${ARTICLE.title}".\n\n${ARTICLE.body}`;
  extra.article = await holdAction("item-article", ["review_a"], "requested_item", { text: reply, request: { text: reply } }, [{ id: "e1", name: "Sam Editor", address: "sam@publisher.example.test" }], {
    attachments: [{ id: "item:browser", hash: contentHashOf({ title: ARTICLE.title, body: ARTICLE.body }), ...ARTICLE }],
  });
  post = await holdPost("post-waiting");
});
test.afterAll(async () => app?.stop());

test("approving pitches in bulk shows each exact pitch, whole, and its named recipients", async ({ page }) => {
  await openAs(page, app, "owner", "/attention");
  const bulk = page.locator("form.batch", { has: page.getByText("Each approval covers the exact pitch and the people named in it.") });
  await expect(bulk).toBeVisible();
  const pitch = (name: RegExp) => bulk.locator("div.pitch", { has: page.getByRole("checkbox") }).filter({ hasText: name });
  const long = pitch(/Agency Growth Radio/);
  // The whole pitch, past any shortened preview, exactly as it will be sent, and every named recipient with address.
  expect(await long.locator("blockquote").innerText()).toBe(LONG_PITCH);
  await expect(long).toContainText("To: Jordan Host <jordan@radio.example.test>, Casey Producer <casey@radio.example.test>");
  const short = pitch(/your panel/);
  expect(await short.locator("blockquote").innerText()).toBe(SHORT_PITCH);
  await expect(short).toContainText("To: riley@panel.example.test");
  // Each checkbox is described by the pitch and recipients it approves.
  for (const id of [extra.long!, extra.short!]) {
    const box = bulk.locator(`input[type=checkbox][value="${id}"]`);
    const described = await box.getAttribute("aria-describedby");
    expect(await bulk.locator(`[id="${described}"]`).innerText()).toContain("To: ");
  }
  // The same pitch in the list is shown whole too.
  const listed = page.locator("li.item", { has: page.getByText("Agency Growth Radio", { exact: false }) }).first();
  expect(await listed.locator(".post-text").first().innerText()).toBe(LONG_PITCH);
  await accessible(page, "form.batch");

  // Approving the two selected pitches decides exactly those.
  await bulk.locator(`input[type=checkbox][value="${extra.long}"]`).check();
  await bulk.locator(`input[type=checkbox][value="${extra.short}"]`).check();
  await bulk.getByRole("button", { name: "Approve selected pitches" }).click();
  await expect(answer(page)).toHaveText("Approved.");
  await expect(page.locator("form.batch")).toHaveCount(0);
});

test("a requested item is shown whole to the reviewer, exactly as it will be sent, with whether the message carries it", async ({ page }) => {
  await openAs(page, app, "reviewer", "/attention");
  const entry = page.locator("li.item", { has: page.getByText(`Requested article: ${ARTICLE.title}`) });
  await expect(entry).toContainText("In the message once, exactly as shown.");
  expect(await entry.locator(".requested-item blockquote").innerText()).toBe(ARTICLE.body);
  await page.goto(`${app.url}/items/${extra.article}`);
  await expect(page.locator(".requested-item")).toContainText(`Requested article: ${ARTICLE.title}`);
  expect(await page.locator(".requested-item blockquote").innerText()).toBe(ARTICLE.body);
  await expect(page.locator(".requested-item")).toContainText("In the message once, exactly as shown.");
  await accessible(page);
  expect(await fits(page)).toBe(true);
});

test("a waiting post has Approve, Edit and Reject; new wording is checked before it takes the text's place, and nothing is sent", async ({ page }, info) => {
  const shot = async (name: string, target: { screenshot: (o: { path: string }) => Promise<unknown> } = page) => {
    if (process.env.OV_SHOTS) await target.screenshot({ path: `${process.env.OV_SHOTS}/${name}-${info.project.name}.png` });
  };
  const q = async (sql: string, args: unknown[] = []) => (await app.t.su.query(sql, args)).rows;
  await openAs(page, app, "owner", "/attention");
  const row = page.locator(`li.item#item-${post.itemId}`);
  await expect(row).toContainText("Before you hire an SEO freelancer");
  await expect(row.getByRole("button", { name: "Approve" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Reject" })).toBeVisible();
  // A reply or a requested item keeps Approve and Reject only.
  const article = page.locator(`li.item#item-${extra.article}`);
  await expect(article.getByRole("button", { name: "Approve" })).toBeVisible();
  await expect(article.getByRole("link", { name: "Edit" })).toHaveCount(0);

  await shot("post-row", row);
  await row.getByRole("link", { name: "Edit" }).click();
  await expect(page).toHaveURL(new RegExp(`/items/${post.itemId}#edit$`));
  const edit = page.locator("#edit");
  await expect(edit.getByRole("heading", { name: "Edit the wording" })).toBeVisible();
  const box = edit.getByLabel("Text");
  expect(await box.inputValue()).toBe(POST);
  await accessible(page);
  expect(await fits(page)).toBe(true);
  await box.fill(REWORDED);
  await shot("post-edit");
  await edit.getByRole("button", { name: "Save my wording" }).click();
  await expect(answer(page)).toContainText("Your wording is being checked");
  // While it is checked the entry is not decided, here or in the list, and the earlier text is still what is shown.
  await expect(page.getByText("New wording for this piece is being checked.", { exact: false }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await expect(page.locator("#edit")).toHaveCount(0);
  await shot("post-checking");
  await page.goto(`${app.url}/attention`);
  await expect(row).toContainText("New wording for this piece is being checked.");
  await expect(row.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await expect(row.getByRole("link", { name: "Edit" })).toHaveCount(0);

  // One request for the engine with the wording as written; the piece, its action and its entry are untouched.
  const jobs = await q(`select payload from ov.jobs where class = 'rework' and payload->>'workOrderId' = $1`, [post.wo]);
  expect(jobs.map((j) => ({ kind: j.payload.kind, text: j.payload.text }))).toEqual([{ kind: "edit", text: REWORDED }]);
  expect(await q(`select state, external_id from ov.actions where id = $1`, [post.actionId])).toEqual([{ state: "pending_review", external_id: null }]);
  expect(await q(`select state, current_action_id from ov.decision_items where id = $1`, [post.itemId])).toEqual([{ state: "waiting", current_action_id: post.actionId }]);
  expect(await q(`select state from ov.work_orders where id = $1`, [post.wo])).toEqual([{ state: "scheduled" }]);

  // What the checks refused is said in words, and the earlier wording can be approved after all.
  await q(`update ov.jobs set state = 'succeeded' where class = 'rework' and payload->>'workOrderId' = $1`, [post.wo]);
  await q(`update ov.work_orders set meta = meta || $2 where id = $1`, [post.wo, { editRefused: { at: new Date().toISOString(), defects: [{ code: "too_long", detail: "301 > 280 (x.posts.create)" }] } }]);
  await page.reload();
  await expect(row).toContainText("Your wording was not used.");
  await expect(row).toContainText("It is too long: 301 characters where the limit is 280.");
  await shot("post-refused", row);
  await expect(row.getByRole("button", { name: "Approve" })).toBeVisible();
  await expect(row.getByRole("link", { name: "Edit" })).toBeVisible();
});

test("a viewer sees a waiting post and cannot edit it", async ({ page }) => {
  await openAs(page, app, "viewer", "/attention");
  const row = page.locator(`li.item#item-${post.itemId}`);
  await expect(row).toContainText("Before you hire an SEO freelancer");
  await expect(row.getByRole("link", { name: "Edit" })).toHaveCount(0);
  await page.goto(`${app.url}/items/${post.itemId}`);
  await expect(page.locator("#edit")).toHaveCount(0);
});
