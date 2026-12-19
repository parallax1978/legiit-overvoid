import { describe, expect, it } from "vitest";
import { americanSpellings, britishForm } from "./spelling";

describe("British spelling check", () => {
  it("finds American forms where the spellings reliably differ, ignoring URLs and shared words", () => {
    expect(americanSpellings("Optimize your organization's color scheme at the center. https://legiit.com/optimize-color")).toEqual(["optimize", "organization", "color", "center"]);
    expect(americanSpellings("Optimise your organisation's colour scheme; size, prize and seize stay as they are. Fulfilled orders, a catalogue.")).toEqual([]);
    expect(americanSpellings("We prioritized, analyzed and canceled; she fulfills it.")).toEqual(["prioritized", "analyzed", "canceled", "fulfills"]);
  });
  it("gives the British form", () => {
    expect(["optimize", "organization", "color", "center", "prioritized", "analyzed", "canceled", "fulfills", "catalog"].map(britishForm)).toEqual(["optimise", "organisation", "colour", "centre", "prioritised", "analysed", "cancelled", "fulfils", "catalogue"]);
  });
});
