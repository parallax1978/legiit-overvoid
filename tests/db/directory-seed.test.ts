/**
 * A deployment's directory starts from each product's own page, unrendered, so the first destination check renders
 * them before any work links to them (plan section 5, first hour). Tests and simulations build their own worlds.
 */
import { afterAll, describe, expect, it } from "vitest";
import { freshDb, type TestDb } from "../support/db";
import { bootstrap, CLAIMS_SEED, DIRECTORY_SEED } from "../../src/db/bootstrap";
import { findRecruitmentWording } from "../../src/core/policy/seller-rule";
import { TEST_HOST } from "../support/harness";

const dbs: TestDb[] = [];
afterAll(async () => {
  for (const t of dbs) await t.drop();
});

async function installed(env: "staging" | "test") {
  const t = await freshDb();
  dbs.push(t);
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env, projectRef: t.name, host: TEST_HOST, now: new Date("2027-01-04T12:00:00Z") });
    await bootstrap(c, { env, projectRef: t.name, host: TEST_HOST, now: new Date("2027-01-04T12:00:00Z") });
  } finally {
    c.release();
  }
  return (await t.su.query(`select url, product, destination_class, destination_group, status from ov.destinations order by url`)).rows;
}

describe("directory seed", () => {
  it("a deployment registers each product's own page once, unrendered, seller-only pages as seller-only", async () => {
    const rows = await installed("staging");
    expect(rows).toHaveLength(DIRECTORY_SEED.length);
    expect(rows.every((r) => r.status === "unknown")).toBe(true);
    expect(rows.find((r) => r.url === "https://legiitleads.com")).toMatchObject({ product: "legiit_leads", destination_group: "legiit_leads", destination_class: "buyer" });
    expect(rows.find((r) => r.url === "https://legiit.com/sellerplus/subscription")).toMatchObject({ product: "seller_plus", destination_class: "seller_only" });
    // The pages Legiit names in its llms.txt; the old /command-center and /seller-plus paths render Legiit's not-found page.
    expect(rows.find((r) => r.url === "https://legiit.com/command-center/start")).toMatchObject({ product: "command_center", destination_class: "buyer" });
    expect(rows.find((r) => r.url === "https://legiit.com/marketplace")).toMatchObject({ product: "marketplace", destination_class: "buyer" });
    // Not the earlier pages: two now render Legiit's not-found page, and the home page's main content asks visitors to
    // become sellers (D-048).
    expect(rows.some((r) => ["https://legiit.com", "https://legiit.com/command-center", "https://legiit.com/seller-plus"].includes(r.url))).toBe(false);
    expect(rows.filter((r) => r.destination_class === "buyer").map((r) => r.product).sort()).toEqual(["command_center", "courses", "legiit_leads", "marketplace"]);
  });
  it("a deployment installs Legiit's own product statements unverified, each with its page and the exact words", async () => {
    await installed("staging");
    const rows = (await dbs.at(-1)!.su.query(`select key, status, sources->0->>'url' as url, sources->0->>'excerpt' as excerpt from ov.facts order by key`)).rows;
    expect(rows.map((r) => r.key)).toEqual(CLAIMS_SEED.map((c) => c.key).sort());
    // Each is read on a page of Legiit's own: legiit.com, or Command Center's page at cc.legiit.com.
    expect(rows.every((r) => r.status === "unverified" && /^https:\/\/(?:cc\.)?legiit\.com\//.test(r.url) && r.excerpt.length > 20)).toBe(true);
    expect(rows.filter((r) => r.url.startsWith("https://cc.legiit.com/")).every((r) => r.key.startsWith("claim.command-center-"))).toBe(true);
    // The Legiit Leads trial is stated differently on two of Legiit's own pages, so no claim gives its length (plan section 2).
    expect(CLAIMS_SEED.filter((c) => /leads/i.test(c.statement)).some((c) => /\bdays?\b|trial/i.test(c.statement))).toBe(false);
    expect(CLAIMS_SEED.flatMap((c) => findRecruitmentWording({ statement: c.statement }))).toEqual([]);
  });
  it("a test install starts with an empty directory", async () => {
    expect(await installed("test")).toEqual([]);
  });
});
