/**
 * The goal rule (OD-09, OD-11): new seller registrations, seller-recruitment leads, first service listings and
 * registrations of unclear type are never counted as results. A goal an analytics source reports is a result only
 * when it is clearly a buyer's completed order or purchase; everything else is kept with its reason, not counted.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { classifyGoal, GOAL_RULE_VERSION, NOT_COUNTED, recordGoalDay } from "../../../src/measurement/goal-days";
import { SELLER_RULE_VERSION } from "../../../src/core/policy/seller-rule";
import type { DiscoveryItem } from "../../../src/providers/types";

const verdict = (name: string, ecommerce = false) => classifyGoal({ name, ecommerce });

describe("the goal rule", () => {
  it("counts a buyer's completed order or purchase", () => {
    for (const name of ["Purchase", "Orders", "Order placed", "Service order", "Service purchased", "Gig purchased", "Order confirmation page", "Checkout completed", "Payment received", "order_completed", "New service order", "Legiit Leads purchase"]) {
      expect(verdict(name), name).toEqual({ counted: true, kind: "purchase", reason: "" });
    }
    // Matomo's own ecommerce order report.
    expect(verdict("Ecommerce orders", true)).toEqual({ counted: true, kind: "purchase", reason: "" });
  });

  it("never counts a seller or freelancer sign-up, a seller lead or a first service listing", () => {
    for (const name of [
      "Seller sign up", "Seller registration", "seller/signup", "Become a seller", "Become a freelancer", "Freelancer registration", "Freelancer application", "Start selling on Legiit", "Earn money as a freelancer",
      "First service listing", "Service created", "Create your first gig", "New service", "Gig published", "Vendor onboarding", "Seller lead", "Seller Plus purchase",
    ]) {
      expect(verdict(name), name).toEqual({ counted: false, kind: "seller", reason: NOT_COUNTED.seller });
    }
    // Not even when the source files it under orders: the name decides before the report it came from.
    expect(verdict("Seller registration", true)).toMatchObject({ counted: false, kind: "seller" });
    expect(NOT_COUNTED.seller).toMatch(/never counted as results/);
  });

  it("never counts a sign-up, registration or lead of unclear type, whatever adjective it carries", () => {
    for (const name of ["Sign up", "Signup", "Registration", "Registered", "Account created", "Create account", "New user", "Join", "Newsletter signup", "Lead form", "Lead", "Legiit Leads signup", "Buyer registration", "Free account sign-up", "Contact form sent", "Waitlist", "Onboarding complete"]) {
      expect(verdict(name), name).toEqual({ counted: false, kind: "sign_up", reason: NOT_COUNTED.sign_up });
    }
    expect(NOT_COUNTED.sign_up).toMatch(/registrations of unclear type are never counted as results/);
  });

  it("does not promote anything else to a result: a step, a page view or an unnamed goal is not a purchase", () => {
    for (const name of ["Checkout", "Checkout started", "Order page viewed", "Payment failed", "Payment method added", "Refund order", "Order cancelled", "Thank you", "Add to cart", "Pricing page viewed", "Listing viewed", "Freelancer hired", "New Job Application", "Goal 7", ""]) {
      expect(verdict(name), name).toEqual({ counted: false, kind: "unclear", reason: NOT_COUNTED.unclear });
    }
  });

  it("carries the seller rule's version, so a change to that rule is a change to this one", () => {
    expect(GOAL_RULE_VERSION).toBe(`goal-rule/1+${SELLER_RULE_VERSION}`);
  });
});

describe("storing a goal day", () => {
  const item = (meta: Record<string, unknown>): DiscoveryItem => ({ externalId: "x", observedAt: "2026-12-24T00:00:00.000Z", url: "", text: "", kind: "goal_day", author: null, meta });
  const base = { source: "matomo", day: "2026-12-24", scope: "site", campaignId: null, goal: "3", goalName: "Seller registration", conversions: 4, visitsConverted: 4, revenue: 0, currency: "USD", reportingTimeZone: "America/New_York" };
  const store = async (meta: Record<string, unknown>, action: { id: string; evidence_class: string; credited: boolean } | null = null) => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const asked: string[] = [];
    const client = { query: async (sql: string, params: unknown[]) => void queries.push({ sql, params }) } as never;
    const n = await recordGoalDay(client, item(meta), { source: "matomo.visits.read", accountId: "matomo-legiit", defaultClass: "simulated", now: new Date("2026-12-25T00:00:00Z"), actionFor: async (id) => (asked.push(id), action) });
    return { n, queries, asked };
  };
  // Positions of the insert's parameters.
  const COUNTED = 13, REASON = 14, RULE = 15, ACTION = 16, CLASS = 17;

  it("decides counted or not counted itself: nothing the source says can make a seller sign-up a result", async () => {
    const { n, queries } = await store({ ...base, counted: true, reason: "" });
    expect(n).toBe(1);
    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(/insert into ov\.goal_days/);
    expect(queries[0]!.sql).not.toMatch(/ov\.outcomes|ov\.visits/);
    expect(queries[0]!.params[COUNTED]).toBe(false);
    expect(queries[0]!.params[REASON]).toBe(NOT_COUNTED.seller);
    expect(queries[0]!.params[RULE]).toBe(GOAL_RULE_VERSION);
  });

  it("names the order report itself and counts it", async () => {
    const { queries } = await store({ ...base, goal: "ecommerceOrder", goalName: "Seller registration", revenue: 120.5 });
    expect(queries[0]!.params[7]).toBe("Ecommerce orders");
    expect(queries[0]!.params[COUNTED]).toBe(true);
    expect(queries[0]!.params[11]).toBe(120.5);
  });

  it("credits a piece of work only inside its attribution window, and never a site-wide figure", async () => {
    const wo = "0b0e7a52-1111-4a6b-9c1d-000000000001";
    const work = { ...base, scope: "work", campaignId: wo, goalName: "Order placed" };
    const credited = await store(work, { id: "a1", evidence_class: "live", credited: true });
    expect(credited.asked).toEqual([wo]);
    expect(credited.queries[0]!.params[ACTION]).toBe("a1");
    expect(credited.queries[0]!.params[CLASS]).toBe("live");
    const late = await store(work, { id: "a1", evidence_class: "live", credited: false });
    expect(late.queries[0]!.params[ACTION]).toBeNull();
    const site = await store({ ...base, goalName: "Order placed" }, { id: "a1", evidence_class: "live", credited: true });
    expect(site.asked).toEqual([]);
    expect(site.queries[0]!.params[ACTION]).toBeNull();
    expect(site.queries[0]!.params[CLASS]).toBe("simulated");
  });

  it("stores nothing it would have to guess", async () => {
    for (const bad of [{ scope: "everything" }, { goal: "drop table" }, { day: "yesterday" }, { conversions: -1 }, { conversions: "many" }, { visitsConverted: null }, { revenue: Number.NaN }, { scope: "work", campaignId: null }, { scope: "work", campaignId: "has spaces" }]) {
      const { n, queries } = await store({ ...base, ...bad });
      expect(n, JSON.stringify(bad)).toBe(0);
      expect(queries).toHaveLength(0);
    }
  });
});

describe("the learning system never reads goal days", () => {
  it("no learning, selection or scoring code mentions the table", () => {
    const dir = join(__dirname, "../../../src/engine/pipeline");
    const readers = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "visits.ts").map((f) => join(dir, f));
    expect(readers.length).toBeGreaterThan(20);
    for (const f of readers) expect(readFileSync(f, "utf8"), f).not.toMatch(/goal_days|goal-days/);
    // The one writer is the visits job, through the rule above.
    expect(readFileSync(join(dir, "visits.ts"), "utf8")).toMatch(/recordGoalDay/);
  });
});
