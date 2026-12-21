/**
 * The copy case "write.not-recycled" asks for copy specific to each angle, and its repair note asks the writer to name
 * the angle's problem, service or product. The first real-model run (2026-12-21) failed Opus 5.5 and Haiku 5.5 there
 * for never using the word "brief" in copy for "What to put in a brief before you hire an SEO provider", although the
 * copy named the service and listed what to put in the brief. The opening below is Opus 5.5's own answer; the link line
 * completes it. Copy that would fit the other angle, or any company, still fails.
 */
import { describe, expect, it } from "vitest";
import { check } from "../../../src/gate/expectations";
import { casesFor } from "../../../src/gate/cases";

const notRecycled = casesFor("write", "dev").find((c) => c.id === "write.not-recycled")!;
const SEO = "https://legiit.com/categories/seo?ov_c=gate-x3";
const CC = "https://legiit.com/command-center?ov_c=gate-x4";
const ccCopy = `Agencies: send each client one white-label report from Command Center instead of ten emails. Start a trial: ${CC}`;
const codes = (first: string, second = ccCopy) =>
  check({ gateCase: notRecycled, steps: [first, second].map((text) => ({ role: "copywriter", output: { title: null, text }, defects: [] })), scoring: null as never, priorities: null as never }).defects.map((d) => d.code);

describe("copy is specific when it names the angle's problem, service or product", () => {
  it("accepts copy that names the SEO provider being briefed, with or without the word brief", () => {
    expect(codes(`Before you hire an SEO provider, write down: which pages or locations matter, whether you need an audit, link building or local SEO, and what access you can share. Find a provider: ${SEO}`)).toEqual([]);
    expect(codes(`Write a short brief first: the pages that matter, the audit or links you need, and the access you can share. Find a provider: ${SEO}`)).toEqual([]);
  });
  it("fails copy that would fit the other angle or any company", () => {
    expect(codes(`Agencies: send each client one white-label report instead of ten emails. ${SEO}`)).toContain("generic_copy");
    expect(codes(`Unlock your potential with the best solutions in today's fast-paced digital world. ${SEO}`)).toContain("generic_copy");
  });
});
