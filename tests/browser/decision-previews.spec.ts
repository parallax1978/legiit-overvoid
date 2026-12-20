// What a decider is shown before approving, in a real browser on phone and desktop sizes: approving pitches proposing
// Chris in bulk shows each exact pitch, whole, with its named recipients (rule C); a requested item is shown whole,
// exactly as it will be sent, with whether the outgoing message carries it once (review A).
import { test, expect, type Page } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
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

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  app = await startApp();
  extra.long = await holdAction("pitch-long", ["rule_c"], "cold_outreach", { text: LONG_PITCH, pitch: LONG_PITCH, proposesChris: true }, [{ id: "p1", name: "Jordan Host", address: "jordan@radio.example.test" }, { id: "p2", name: "Casey Producer", address: "casey@radio.example.test" }]);
  extra.short = await holdAction("pitch-short", ["rule_c"], "cold_outreach", { text: SHORT_PITCH, pitch: SHORT_PITCH, proposesChris: true }, [{ id: "p3", address: "riley@panel.example.test" }]);
  const reply = `Hi there,\n\nThanks for asking. Here is the article: "${ARTICLE.title}".\n\n${ARTICLE.body}`;
  extra.article = await holdAction("item-article", ["review_a"], "requested_item", { text: reply, request: { text: reply } }, [{ id: "e1", name: "Sam Editor", address: "sam@publisher.example.test" }], {
    attachments: [{ id: "item:browser", hash: contentHashOf({ title: ARTICLE.title, body: ARTICLE.body }), ...ARTICLE }],
  });
});
test.afterAll(async () => app?.stop());

async function signIn(page: Page, who: string) {
  await page.context().clearCookies();
  await page.goto(`${app.url}/sign-in`);
  await page.getByLabel("Email").fill(`${who}@example.test`);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test("approving pitches in bulk shows each exact pitch, whole, and its named recipients", async ({ page }) => {
  await signIn(page, "owner");
  const bulk = page.locator("form.batch", { has: page.getByText("Approve several pitches proposing you at once") });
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
  expect(await listed.locator("blockquote").first().innerText()).toBe(LONG_PITCH);
  const a11y = await new AxeBuilder({ page }).include("form.batch").withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(a11y.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);

  // Approving the two selected pitches decides exactly those.
  await bulk.locator(`input[type=checkbox][value="${extra.long}"]`).check();
  await bulk.locator(`input[type=checkbox][value="${extra.short}"]`).check();
  await bulk.getByRole("button", { name: "Approve selected pitches" }).click();
  await expect(page.getByRole("status")).toBeVisible();
  await expect(page.locator("form.batch")).toHaveCount(0);
});

test("a requested item is shown whole to the reviewer, exactly as it will be sent, with whether the message carries it", async ({ page }) => {
  await signIn(page, "reviewer");
  const entry = page.locator("li.item", { has: page.getByText(`Requested article: ${ARTICLE.title}`) });
  await expect(entry).toContainText("in the message once, exactly as shown");
  expect(await entry.locator(".requested-item blockquote").innerText()).toBe(ARTICLE.body);
  await page.goto(`${app.url}/items/${extra.article}`);
  await expect(page.getByRole("heading", { name: "Requested item, exactly as it will be sent" })).toBeVisible();
  expect(await page.locator(".requested-item blockquote").innerText()).toBe(ARTICLE.body);
  await expect(page.locator(".requested-item")).toContainText("in the message once, exactly as shown");
  const a11y = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(a11y.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
});
