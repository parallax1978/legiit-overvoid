/**
 * What the products are, from the first day (D-061): a deployment installs Legiit's own statements about its products
 * unverified, with the page and the exact words. Nothing uses one before the app has read the page and found them. A
 * page Legiit fills in with the browser is read as a visitor sees it. The writers get every claim and the
 * subcategories the work has to do with, not the whole directory.
 */
import { afterEach, describe, expect, it } from "vitest";
import { asInstaller, harness, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { CLAIMS_SEED, seedClaims } from "../../src/db/bootstrap";
import { subcategoryConcerns, verifiedFactsFor } from "../../src/engine/pipeline/produce";
import type { ProviderAdapter } from "../../src/providers/types";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const RESTRICTION = { summary: "test double", automated: "allowed" as const, conditions: [], sources: [{ url: "https://emulator.local/docs", readAt: "2026-12-22" }] };
function pageReader(op: string, provider: string, answer: (url: string) => Record<string, unknown> | null) {
  const reads: string[] = [];
  const adapter = {
    provider: `${provider}-double`,
    operations: [{ id: op, provider, channel: "web", title: op, spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery", restriction: RESTRICTION, endpoint: { method: "GET", url: `https://${provider}.emulator.local/` } }],
    async read(ctx: { now(): Date }, r: { params: { urls?: string[] } }) {
      const urls = r.params.urls ?? [];
      reads.push(...urls);
      return { items: urls.flatMap((url) => { const a = answer(url); return a ? [{ externalId: url, observedAt: ctx.now().toISOString(), url, text: String(a.text ?? ""), author: null, kind: "page", metrics: {}, meta: { finalUrl: url, title: "", ...a } }] : []; }), cursor: {} };
    },
    async probe() {
      return { ok: true, detail: "ok" };
    },
  } as unknown as ProviderAdapter;
  return { adapter, reads };
}
const ABOUT = CLAIMS_SEED.filter((c) => c.url.endsWith("/about")).map((c) => c.excerpt);
/** Command Center's own page, which serves its words in plain HTML. */
const OWN_PAGE = "https://cc.legiit.com/";
const COMMAND_CENTER = CLAIMS_SEED.filter((c) => c.url === OWN_PAGE);
const page = (about: string) => (u: string) => ({ text: u.endsWith("/about") ? about : u === OWN_PAGE ? COMMAND_CENTER.map((c) => c.excerpt).join("\n") : "Your payment is being processed" });
const claims = async () => Object.fromEntries((await h!.su(`select key, status from ov.facts where key like 'claim.%' order by key`)).map((r: any) => [r.key, r.status]));
const settle = async (n = 3) => {
  for (let i = 0; i < n; i++) {
    await h!.tick();
    h!.clock.advance(300);
  }
};

describe("Legiit's own statements about its products", () => {
  it("are unverified until the app reads the page, in a browser where the plain page does not show them, and are withdrawn when the page changes", async () => {
    let about = ABOUT.join(" ");
    const plain = pageReader("web.page.fetch", "web", (u) => page(about)(u));
    const browser = pageReader("legiit.pages.render", "legiit", (u) => ({ mainOffer: u.endsWith("/pricing") ? "Try Command Center Free For 7 Days\nCommand Center pricing" : "About Legiit", mainText: "About Legiit" }));
    h = await harness({ adapters: [plain.adapter, browser.adapter], handlers: coreHandlers, model: null });
    await asInstaller(h, (c) => seedClaims(c, h!.clock.now()));
    expect(new Set(Object.values(await claims()))).toEqual(new Set(["unverified"]));
    const facts = () => h!.deps.db.tx("ov_app", (c) => verifiedFactsFor(c, {}, h!.clock.now()));
    expect((await facts()).facts).toEqual([]);
    await settle();
    expect(await claims()).toEqual(Object.fromEntries(CLAIMS_SEED.map((c) => [c.key, "verified"])));
    // Only the page whose plain HTML did not show the words was opened in the browser.
    expect(new Set(browser.reads)).toEqual(new Set(["https://legiit.com/pricing"]));
    expect((await facts()).facts.map((f) => f.id)).toContain("claim.command-center");
    // What Command Center's own page says it does is among them: more than the one older example on the About page.
    expect(COMMAND_CENTER.length).toBeGreaterThan(10);
    expect((await facts()).facts.map((f) => f.id)).toEqual(expect.arrayContaining(COMMAND_CENTER.map((c) => c.key)));
    // The page a statement was read on stays in the record; a writer gets the words, not an address to link.
    expect(JSON.stringify((await facts()).facts)).not.toMatch(/https?:/);
    // A redeploy adds nothing and asks for no other reading.
    await asInstaller(h, (c) => seedClaims(c, h!.clock.now()));
    expect((await h.su(`select count(*)::int n from ov.jobs where class = 'fact_verify' and payload->>'via' = 'install'`))[0].n).toBe(1);
    // The page drops a statement: the next daily read withdraws exactly that one.
    about = ABOUT.filter((t) => !t.startsWith("Command Center")).join(" ");
    h.clock.advance(25 * 3600);
    await settle();
    expect((await claims())["claim.command-center"]).toBe("unverified");
    expect((await claims())["claim.marketplace"]).toBe("verified");
    // What its own page still says stands.
    expect((await claims())["claim.command-center-next-step"]).toBe("verified");
  });

  it("a page that cannot be rendered now leaves the claim as it was, never verified on a guess", async () => {
    const plain = pageReader("web.page.fetch", "web", () => ({ text: "Your payment is being processed" }));
    const browser = pageReader("legiit.pages.render", "legiit", () => null);
    h = await harness({ adapters: [plain.adapter, browser.adapter], handlers: coreHandlers, model: null });
    await asInstaller(h, (c) => seedClaims(c, h!.clock.now()));
    await settle(1);
    expect(new Set(Object.values(await claims()))).toEqual(new Set(["unverified"]));
    expect((await h.su(`select note from ov.facts where key = 'claim.marketplace'`))[0].note).toMatch(/could not be read|retried/);
  });
});

describe("the directory a writer is given", () => {
  it("is every top-level category and the subcategories the work has to do with; the checks in code still see all of it", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, model: null });
    const sub = (name: string, parent: string) => [`category:${parent}/${name.replace(/ /g, "-")}`, { name, level: "subcategory", parent, url: `https://legiit.com/categories/${parent}/${name.replace(/ /g, "-")}` }] as const;
    for (const [k, v] of [["category:ecommerce", { name: "ecommerce", level: "category", parent: null }], ["category:audio", { name: "audio", level: "category", parent: null }], sub("product photo editing", "ecommerce"), sub("voice overs", "audio"), sub("link building", "seo"), ["claim.marketplace", { statement: "x" }]] as const) {
      await h.su(`insert into ov.facts (key, value, status, sources, verified_at) values ($1, $2, 'verified', '[]', now())`, [k, JSON.stringify(v)]);
    }
    const r = await h.deps.db.tx("ov_app", (c) => verifiedFactsFor(c, { angle: "Model photography alternatives for an apparel store" }, h!.clock.now()));
    expect(r.facts.map((f) => f.id).sort()).toEqual(["category:audio", "category:ecommerce", "category:ecommerce/product-photo-editing", "claim.marketplace"]);
    expect(r.factRows).toHaveLength(6);
  });
  it("matches on the subcategory's own words, not on words every service shares", () => {
    expect(subcategoryConcerns("local seo", ["local", "plumber"])).toBe(true);
    expect(subcategoryConcerns("general virtual assistant services", ["services", "logo"])).toBe(false);
    expect(subcategoryConcerns("logo design", ["logos"])).toBe(true);
    expect(subcategoryConcerns("ai art", ["article"])).toBe(false);
  });
});
