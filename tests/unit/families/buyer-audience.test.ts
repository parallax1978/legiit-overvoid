/**
 * Whom work for a buyer finding addresses follows whom the product is sold to (D-048). Legiit Leads is bought by
 * agencies and freelancers who sell to local businesses: the closed list's software buyers, who are customers
 * (OD-12). Every other product's buyers are buyers of services. A finding with no buyer intent is aimed at the
 * account's own relevant audience, as before.
 */
import { describe, expect, it } from "vitest";
import { buyerAudience, opportunityFromFinding } from "../../../src/families/kit";
import type { FamilyContext, FindingRow } from "../../../src/families/types";
import { AUDIENCE_INTENTS } from "../../../src/core/policy/seller-rule";

const now = new Date("2026-12-22T12:00:00Z");
const ctx: FamilyContext = {
  now,
  granted: [],
  destinations: [
    { url: "https://legiitleads.com", product: "legiit_leads", group: "legiit_leads", status: "healthy", destinationClass: "buyer", title: "Legiit Leads" },
    { url: "https://legiit.com/marketplace", product: "marketplace", group: "legiit_com", status: "healthy", destinationClass: "buyer", title: "Marketplace" },
  ],
};
const finding = (products: string[], buyerIntent: string): FindingRow => ({
  id: "f1", family: "02-research-listening", kind: "question", summary: "s", quote: "q", url: "https://x.com/a/status/1", observed_at: now, products,
  evidence_strength: 0.7, fresh_until: null, baseline: {}, meta: { buyerIntent }, source_id: null,
});
const intents = (products: string[], buyerIntent: string) => opportunityFromFinding(ctx, finding(products, buyerIntent), { family: "02-research-listening", origin: "listening" }).audienceIntents;

describe("buyer audience by product", () => {
  it("addresses Legiit Leads work to software buyers and the other products' work to buyers of services", () => {
    expect(intents(["legiit_leads"], "buyer")).toEqual(["software_buyers"]);
    expect(intents(["marketplace"], "buyer")).toEqual(["buyers_of_services"]);
    expect(intents(["command_center"], "buyer")).toEqual(["buyers_of_services"]);
    expect(intents(["marketplace", "legiit_leads"], "buyer")).toEqual(["buyers_of_services", "software_buyers"]);
    expect(intents(["legiit_leads"], "unknown")).toEqual(["general_relevant"]);
    expect(buyerAudience([])).toEqual(["buyers_of_services"]);
  });

  it("names only members of the closed audience list, none of them seller-side", () => {
    for (const p of ["marketplace", "command_center", "legiit_leads", "courses", "other_verified"] as const) {
      for (const a of buyerAudience([p])) {
        expect(AUDIENCE_INTENTS).toContain(a);
        expect(a).not.toBe("existing_sellers");
      }
    }
  });
});
