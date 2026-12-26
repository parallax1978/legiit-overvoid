/**
 * A campaign's research reaches the writer as numbered lines its text can point at ("statement 1"). Such a label
 * means something only beside the brief, so a piece that shows one fails the copywriter's own check and is sent back
 * (src/roles/specs.ts, D-092).
 */
import { describe, expect, it } from "vitest";
import { GATE_CASES } from "../../../src/gate/cases";
import { ROLE_SPECS, researchLabels, type RoleInput } from "../../../src/roles/specs";

const research = [
  "Statement 1: “Looking to buy guest posts on home improvement blogs.” · a site owner · forum.example · said or last seen 2026-12-23",
  "Search figure 5: People search for “buy backlinks”: shown 5,147 times, clicked 71 times, average position 2 (search console)",
  "Fact 61: Every listing shows its price and delivery time (checked against legiit.com)",
];
const base = GATE_CASES.find((gc) => gc.id === "write.post-with-tracked-link")!.steps[0]!.input as RoleInput<"copywriter">;
const input = (lines: string[] | undefined) => ({ brief: { ...base.brief, channel: "legiit_blog", form: "post", maxChars: null, lengthRule: "chars", creative: { campaign: { title: "T", concept: "C", role: "R", audience: "A", positioning: "P", ...(lines ? { research: lines } : {}) } } } });
const codes = (text: string, lines: string[] | null = research, title: string | null = null) =>
  ROLE_SPECS.copywriter.validate!({ title, text, factIds: [] } as never, input(lines ?? undefined) as never).filter((d) => d.code === "reference_label");

describe("the labels of a brief's research lines", () => {
  it("are read from the lines themselves", () => {
    expect(researchLabels(research)).toEqual(["statement 1", "search figure 5", "fact 61"]);
    expect(researchLabels(["No label here", "Statement: no number", ...research.slice(0, 1), research[0]!])).toEqual(["statement 1"]);
    expect(researchLabels(undefined)).toEqual([]);
  });

  it("fail a piece that shows one, in its text or its title", () => {
    expect(codes("Take the request in statement 1: one niche, one place.")).toEqual([{ code: "reference_label", detail: "statement 1" }]);
    expect(codes("As Search Figure 5 and fact 61 show, buyers look for this.")).toEqual([{ code: "reference_label", detail: "search figure 5, fact 61" }]);
    expect(codes("One niche, one place.", research, "What statement 1 teaches")).toEqual([{ code: "reference_label", detail: "statement 1" }]);
  });

  it("leave every other piece alone", () => {
    // The buyer's situation in the writer's own words, another number, and a brief with no research.
    expect(codes("Say you want guest posts on home improvement blogs in New Jersey. Write that down first.")).toEqual([]);
    expect(codes("Our statement 12 and fact 610 are other things; a restatement 1 is no label.")).toEqual([]);
    expect(codes("Take the request in statement 1.", null)).toEqual([]);
  });
});
