// Purchase approvals in a real browser, on phone and desktop sizes (OD-27): the full fixed proposal is shown before a
// purchase can be approved, from the dashboard list and from the item page; the server refuses an approval of terms
// that were not shown (a tampered form) or of an earlier version; and the pause controls and the status screen say
// that approved ads already running keep spending, with how to stop them.
import { test, expect, type Page } from "@playwright/test";
import { accessible, answer, fits, openAs, pauseAll, refusal, signIn } from "./person";
import { startApp, type App } from "./support";
import { holdForReview } from "../../src/engine/decisions";
import { writeChoiceVersion } from "../../src/engine/choices";
import { chargesOnTop, newVersion } from "../../src/engine/pipeline/paid";
import { loadChoices } from "../../src/engine/choices";

let app: App & { items: Record<string, string> };
const P: Record<string, string> = {};
const DEST = "https://legiit.com/categories/seo?utm_source=overvoid&utm_medium=google_ads";
const HEADLINES = ["Hire an SEO Freelancer", "Vetted SEO Help for Agencies", "Order an SEO Audit Today", "Fixed-Price SEO Services"];
const DESCRIPTIONS = ["Compare reviewed SEO freelancers and order a fixed-price audit.", "Buyer protection on every order placed through Legiit."];

test.describe.configure({ mode: "serial" });

/** A paid proposal's version built by the engine itself (amounts, reserve, request), held for its purchase approval. */
async function version(proposalId: string, maxTotalMinor: number, marker: string): Promise<{ itemId: string; actionId: string }> {
  const c = await app.t.su.connect();
  try {
    const now = new Date();
    const charges = chargesOnTop(await loadChoices(c), "gads", "USD", now, "other");
    if (!charges.ok) throw new Error(charges.reason);
    const spec = {
      platform: "google_ads",
      objective: "qualified_visits",
      destination: DEST,
      creative: { form: "search_ad", headline: `${marker} Hire an SEO Freelancer`, text: `${marker} Compare reviewed SEO freelancers.`, headlines: [`${marker} SEO`, ...HEADLINES], descriptions: DESCRIPTIONS },
      targeting: { intents: ["hire_seo_help"], locations: ["US"], languages: ["en"], keywords: ["hire seo freelancer", "seo audit service"], expansion: { lookalike: false, broadMatch: false, interestExpansion: false } },
      bidding: { strategy: "maximize_clicks", portfolio: false },
      budget: { shared: false },
      placements: { network: "search" },
      request: {},
    };
    const draft = {
      workOrderId: null, assetVersionId: null, channel: "google_ads", operation: "googleads.campaigns.create", accountId: "gads", spendEffect: "may_commit_or_increase", evidenceClass: "simulated",
      payload: { title: `${marker} Hire an SEO Freelancer`, text: `${marker} Compare reviewed SEO freelancers.`, ctas: [{ text: "Hire now", href: DEST }], request: {} },
      spec, evidence: { amount: { minor: maxTotalMinor, source: "stated by a person in the dashboard" } }, sendAt: now.toISOString(),
    };
    const v = await newVersion(c, proposalId, { draft, maxTotalMinor, charges, reserveShare: null, currency: "USD", locations: ["US"], runDays: 14, now, preflight: async () => null });
    if ("blocked" in v) throw new Error(v.blocked.message);
    const a = (await c.query(`select * from ov.actions where id = $1`, [v.actionId])).rows[0];
    const { itemId } = await holdForReview(c, a, ["purchase"], now, null);
    return { itemId, actionId: v.actionId };
  } finally {
    c.release();
  }
}

test.beforeAll(async () => {
  app = await startApp();
  const su = app.t.su;
  await su.query(`insert into ov.accounts (id, identity, channel, provider, external_id, display_name, meta) values ('gads', 'legiit', 'google_ads', 'googleads', '123-456-7890', 'Legiit Google Ads', '{"currency":"USD"}')`);
  // The ads account's billing evidence: 20% billed on top of ad spend in USD.
  const c = await su.connect();
  try {
    const r = await writeChoiceVersion(c, {
      key: "paid.charges_on_top", scope: "account:gads", value: { share: 0.2, currency: "USD" }, unit: "share of ad spend", status: "verified",
      basis: { providerRequirements: [{ url: "https://ads.example.test/billing/taxes", title: "Ads account billing settings: taxes and fees", readAt: "2026-12-20", applicability: "ads account gads" }], research: [], firstParty: [] },
      method: "read from the ads account's billing settings", changeTrigger: "billing country, tax status or currency changes", rationale: "browser fixture", uncertainty: "fixture", applicability: "ads account gads",
      trial: null, evidenceClass: "simulated", createdBy: "test", now: new Date(),
    });
    if (!r.written) throw new Error(r.errors.join("; "));
  } finally {
    c.release();
  }
  for (const k of ["list", "item"]) P[k] = (await su.query(`insert into ov.paid_proposals (platform, account_id, kind, draft) values ('google_ads', 'gads', 'campaign', '{}') returning id`)).rows[0].id;
  const list = await version(P.list!, 50_000, "LISTPATH");
  const item = await version(P.item!, 30_000, "ITEMPATH");
  P.listItem = list.itemId;
  P.itemItem = item.itemId;
  P.itemAction = item.actionId;
  // A proposal that waits for the evidence of what another ads account is billed on top.
  await su.query(`insert into ov.accounts (id, identity, channel, provider, external_id, display_name, meta) values ('gads2', 'legiit', 'google_ads', 'googleads', '222-333-4444', 'Legiit Google Ads 2', '{"currency":"USD"}')`);
  await su.query(
    `insert into ov.paid_proposals (platform, account_id, kind, draft, needs, state_reason) values ('google_ads', 'gads2', 'campaign', '{"spec":{}}', '{charges}', 'the tax and other charges billed on top of ad spend for ads account gads2 in USD are not established (paid.charges_on_top for account:gads2: no record), so a maximum total that includes them cannot be guaranteed')`,
  );
});
test.afterAll(async () => app?.stop());

async function stepUp(page: Page) {
  await page.goto(`${app.url}/auth/mfa?next=/attention`);
  await page.getByRole("button", { name: "Complete second step" }).click();
  await expect(page).toHaveURL(/\/attention$/);
}
const entry = (page: Page, marker: string) => page.locator("li.item", { hasText: `${marker} Compare reviewed` });

test("the full fixed proposal is shown before a purchase can be approved; terms not shown, or an earlier version, are refused", async ({ page }) => {
  await signIn(page, app, "approver");
  await stepUp(page);
  const e = entry(page, "LISTPATH");
  const terms = e.getByRole("region", { name: "Purchase terms, version 1" });
  await expect(terms).toBeVisible();
  // Version, account, every creative variant, destination, targeting, placements, bidding, dates, currency, the
  // platform cap, the reserve for the charges billed on top, and the maximum total.
  await expect(terms).toContainText("Exact purchase: version 1");
  await expect(terms).toContainText("Legiit Google Ads (gads) · platform account 123-456-7890");
  for (const h of ["LISTPATH SEO", ...HEADLINES]) await expect(terms.getByText(h, { exact: true })).toBeVisible();
  for (const d of DESCRIPTIONS) await expect(terms.getByText(d, { exact: true })).toBeVisible();
  await expect(terms).toContainText(`Headlines (${HEADLINES.length + 1})`);
  await expect(terms).toContainText(DEST);
  await expect(terms).toContainText("locations US · languages en · keywords hire seo freelancer, seo audit service");
  await expect(terms).toContainText('{"network":"search"}');
  await expect(terms).toContainText('"strategy":"maximize_clicks"');
  await expect(terms).toContainText("own budget · no portfolio bidding");
  await expect(terms).toContainText(/\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC to \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/);
  await expect(terms).toContainText("Currency");
  await expect(terms).toContainText("$500.00 including tax and other charges billed on top of ad spend");
  await expect(terms).toContainText("$416.66 of ad spend");
  await expect(terms).toContainText("$83.34 · charges billed on top at most $83.34 (20% of ad spend)");
  await expect(terms).toContainText("Ads account billing settings: taxes and fees (https://ads.example.test/billing/taxes, read 2026-12-20)");
  await expect(terms).toContainText("Maximum guaranteed now: platform cap 416.66 USD + charges billed on top of at most 83.34 USD");
  expect(await fits(page)).toBe(true);
  await accessible(page);

  // The button names the most that can be spent.
  await expect(e.getByRole("button", { name: "Approve up to $500.00", exact: true })).toBeVisible();

  // A form that names other terms than those shown is refused by the server.
  await e.locator('input[name="purchase"]').evaluate((el) => ((el as HTMLInputElement).value = (el as HTMLInputElement).value.replace(/:[0-9a-f]{64}$/, `:${"0".repeat(64)}`)));
  await e.getByRole("button", { name: /^Approve up to / }).click();
  await expect(refusal(page)).toContainText("full proposal");
  await expect(entry(page, "LISTPATH")).toBeVisible();

  // The amount changes while the page is open: a new version replaces the one on screen, and approving what is on
  // screen is refused.
  await version(P.list!, 40_000, "LISTPATH");
  await entry(page, "LISTPATH").getByRole("button", { name: /^Approve up to / }).click();
  await expect(refusal(page)).toContainText("newer draft");
  // The new version is shown in full and approved as shown.
  const v2 = entry(page, "LISTPATH").getByRole("region", { name: "Purchase terms, version 2" });
  await expect(v2).toContainText("$400.00 including tax and other charges billed on top of ad spend");
  await expect(v2).toContainText("$333.33 of ad spend");
  await entry(page, "LISTPATH").getByRole("button", { name: /^Approve up to / }).click();
  await expect(answer(page)).toHaveText("Approved.");
  await expect(entry(page, "LISTPATH")).toHaveCount(0);
});

test("the item page shows the same full proposal and approves it as shown", async ({ page }) => {
  await signIn(page, app, "approver");
  await stepUp(page);
  await page.goto(`${app.url}/items/${P.itemItem}`);
  const terms = page.getByRole("region", { name: "Purchase terms, version 1" });
  await expect(terms).toContainText("$300.00 including tax and other charges billed on top of ad spend");
  await expect(terms).toContainText("$250.00 of ad spend");
  await expect(terms).toContainText("Legiit Google Ads (gads) · platform account 123-456-7890");
  for (const h of ["ITEMPATH SEO", ...HEADLINES]) await expect(terms.getByText(h, { exact: true })).toBeVisible();
  for (const d of DESCRIPTIONS) await expect(terms.getByText(d, { exact: true })).toBeVisible();
  expect(await fits(page)).toBe(true);
  await accessible(page);
  // Without the terms the form displayed, the item page's approval is refused too.
  await page.locator('input[name="purchase"]').evaluate((el) => el.remove());
  await page.getByRole("button", { name: "Approve up to $300.00", exact: true }).click();
  await expect(refusal(page)).toContainText("full proposal");
  await page.reload();
  await page.getByRole("button", { name: "Approve up to $300.00", exact: true }).click();
  await expect(answer(page)).toHaveText("Approved.");
});

test("a proposal waiting for the charges billed on top says why, and offers no way round the evidence", async ({ page }) => {
  await openAs(page, app, "approver", "/attention#values");
  const waiting = page.locator("#values .card");
  await expect(waiting).toHaveCount(1);
  await expect(waiting).toContainText("Needs values");
  await expect(waiting).toContainText("cannot be guaranteed");
  await expect(waiting).toContainText("paid.charges_on_top for account:gads2");
  await expect(waiting.getByRole("button", { name: "Record values" })).toHaveCount(0);
  // The one way forward is the billing evidence, on the form that holds this account's value.
  await expect(waiting.getByRole("link", { name: "Record the charges" })).toHaveAttribute("href", "/learning?view=values&key=paid.charges_on_top&scope=account%3Agads2#record");
});

test("pausing says approved ads already running keep spending, and how to stop them; the stop works while paused", async ({ page }) => {
  // The approved item-page purchase went out and runs as a managed campaign that has spent $120.00 of its $250.00 cap.
  const v = (await app.t.su.query(`select payload->>'proposalVersionId' as v, payload->>'proposalId' as p from ov.actions where id = $1`, [P.itemAction])).rows[0];
  // (The full launch, registration and monitor path is exercised in tests/db/paid.test.ts; here only what the screens
  // show of a running campaign and its stop control.)
  await app.t.su.query(
    `insert into ov.managed_campaigns (platform, account_id, external_campaign_id, origin, shared_budget, portfolio_bidding, approved_version_id, state, launch_action_id, proposal_id, currency, approved_max_minor, enforced_cap_minor, spend_minor, spend_reported_at, ends_at)
     values ('google_ads', 'gads', 'cmp-running', 'created', false, false, $1, 'active', $2, $3, 'USD', 30000, 25000, 12000, now(), now() + interval '10 days')`,
    [v.v, P.itemAction, v.p],
  );
  await openAs(page, app, "operator", "/spending");
  const running = page.locator("#running").getByRole("region", { name: "Approved ads still running" });
  await expect(running).toContainText("1 approved ad can still spend.");
  await expect(running).toContainText("campaign cmp-running · spent $120.00");
  await expect(running).toContainText("platform cap of $250.00 (approved maximum $300.00 with charges)");
  // The operator cannot revoke a purchase; the screen says who can.
  await expect(running).toContainText("a purchase approver or the owner uses Revoke approval and stop");
  await expect(running.getByRole("button")).toHaveCount(0);
  await expect(running).toContainText("It does not stop a campaign already running on a platform, which keeps spending up to its platform cap");
  // Beside the pause itself, before it is pressed, on the controls screen and in the header's dialog.
  await page.goto(`${app.url}/settings/controls`);
  await expect(page.locator("#pause")).toContainText("It does not stop approved ads already running on a platform (1 ad now)");
  await page.getByRole("banner").getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("1 approved ad can keep spending. A pause does not stop ads already running on a platform.");
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await pauseAll(page, true);
  await expect(answer(page)).toContainText("Approved ads already running are not stopped by a pause");
  const banner = page.locator("p.paused");
  await expect(banner).toContainText("Everything is paused.");
  await expect(banner).toContainText("1 approved ad can still spend.");
  await banner.getByRole("link", { name: "See running ads" }).click();
  await expect(running).toContainText("1 approved ad can still spend although everything is paused.");
  await expect(running).toContainText("scheduled waste and cap checks on it wait while everything is paused");
  expect(await fits(page)).toBe(true);
  await accessible(page);

  // The stop it points to: a purchase approver revokes the approval there, while everything is paused.
  await openAs(page, app, "approver", "/spending");
  await running.getByRole("button", { name: "Revoke approval and stop" }).click();
  await expect(answer(page)).toContainText("The campaign is being paused at the platform");
  await expect(running).toContainText("stopping: approval revoked, pausing at the platform");

  await openAs(page, app, "operator", "/settings/controls");
  await pauseAll(page, false);
  await expect(answer(page)).toHaveText("Resumed.");
  await expect(page.locator("p.paused")).toHaveCount(0);
});
