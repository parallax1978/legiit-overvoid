/**
 * Who is speaking decides what a finding can become (D-072): only a person with a need of their own can be buyer
 * demand, whatever a model made of the intent.
 */
import { describe, expect, it } from "vitest";
import { DEMAND_SIGNALS, NOT_DEMAND, qualify } from "../../../src/families/qualify";
import { SIGNALS } from "../../../src/roles/specs";

describe("who is speaking (D-072)", () => {
  it("counts only a request to buy, a problem and a question as demand", () => {
    expect([...DEMAND_SIGNALS]).toEqual(["buying_request", "problem", "question"]);
    for (const s of DEMAND_SIGNALS) expect(SIGNALS).toContain(s);
    for (const s of DEMAND_SIGNALS) expect(qualify(s, "buyer")).toEqual({ buyerIntent: "buyer", notDemand: null });
  });

  it("never reads a job advertisement, a provider's pitch or a partner programme as a buyer, and says why", () => {
    expect(qualify("job_post", "buyer")).toEqual({ buyerIntent: "not_buyer", notDemand: "a job advertisement: an employer hiring staff, not a buyer of a service" });
    expect(qualify("vendor_promotion", "buyer")).toMatchObject({ buyerIntent: "not_buyer", notDemand: expect.stringMatching(/advertising their own services/) });
    expect(qualify("partner_recruitment", "unknown")).toMatchObject({ buyerIntent: "not_buyer", notDemand: expect.stringMatching(/partner or affiliate programme/) });
    expect(Object.keys(NOT_DEMAND).sort()).toEqual(["job_post", "partner_recruitment", "vendor_promotion"]);
  });

  it("keeps a discussion, research or Legiit's own claim as evidence without calling anyone a buyer", () => {
    for (const s of ["partnership_opening", "discussion", "research", "own_claim", "other"] as const) {
      expect(qualify(s, "buyer"), s).toEqual({ buyerIntent: "unknown", notDemand: null });
      expect(qualify(s, "not_buyer"), s).toEqual({ buyerIntent: "not_buyer", notDemand: null });
    }
  });

  it("does not upgrade a demand signal the reader did not call a buyer, and leaves readings made before signals as they were", () => {
    expect(qualify("question", "unknown")).toEqual({ buyerIntent: "unknown", notDemand: null });
    expect(qualify("problem", "not_buyer")).toEqual({ buyerIntent: "not_buyer", notDemand: null });
    expect(qualify(null, "buyer")).toEqual({ buyerIntent: "buyer", notDemand: null });
    expect(qualify(undefined, "unknown")).toEqual({ buyerIntent: "unknown", notDemand: null });
  });
});
