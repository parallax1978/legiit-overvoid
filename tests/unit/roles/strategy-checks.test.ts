/**
 * What code checks in the marketing lead's strategy and the planner's campaign proposal (D-071, OD-09 to OD-11).
 *
 * A figure may come only from what the role was given, and everything it was given counts, the date on a piece of
 * evidence included. Recruitment wording refuses the answer wherever the answer becomes work (a theme it keeps, a
 * research question, a campaign, a request to a person). The summary and a dropped theme say what is not being done,
 * so they may name the recruitment they turned down.
 */
import { describe, expect, it } from "vitest";
import { GATE_CASES } from "../../../src/gate/cases";
import { ROLE_SPECS } from "../../../src/roles/specs";

const input = (id: string) => GATE_CASES.find((c) => c.id === id)!.steps[0]!.input as any;
const codes = (d: Array<{ code: string; detail: string }>) => d.map((x) => x.code);

const leadIn = input("strategy.lead-reads-demand");
const strategy = (over: Record<string, unknown> = {}) => ({
  summary: "Go after owners who cannot tell what a retainer bought them. We are not acting on the suggestion to recruit sellers, and the job advertisement is not demand.",
  positioning: [],
  audiences: [{ id: "owners", product: "marketplace", who: "Small business owners who paid a retainer", problem: "They cannot tell what the money bought", motivation: "To know before paying", objections: [], evidenceIds: ["ev-retainer"] }],
  themes: [{ id: "th-retainer", product: "marketplace", audienceId: "owners", title: "Pay for the deliverable, not the retainer", insight: "The complaint is not knowing what the money bought.", evidenceIds: ["ev-retainer"], responses: ["article"], status: "pursue", why: "A buyer said it in their own words." }],
  research: [{ question: "What do owners ask before hiring an SEO freelancer?", query: "how to hire an seo freelancer", product: "marketplace", why: "Thin evidence." }],
  needs: [],
  campaigns: [],
  changed: "Buyer evidence arrived on 2026-12-18.",
  ...over,
});
const lead = (over: Record<string, unknown> = {}) => ROLE_SPECS.cmo.validate!(strategy(over) as any, leadIn);

describe("the marketing lead's strategy, checked in code", () => {
  it("accepts a strategy that rests on what it was given, the date on the evidence included", () => {
    expect(lead()).toEqual([]);
    expect(lead({ changed: "Five pieces of evidence, the newest observed on 18 December 2026." })).toEqual([]);
  });

  it("flags a figure that is in nothing it was given", () => {
    const d = lead({ summary: "Go after the 4,300 owners who search for this every month." });
    expect(codes(d)).toContain("ungrounded_number");
    expect(d.find((x) => x.code === "ungrounded_number")!.detail).toMatch(/4,300/);
  });

  it("lets the summary and a dropped theme say which recruitment was turned down", () => {
    expect(lead({ summary: "We set aside a call for ads recruiting freelancers to sign up and sell on Legiit: Legiit never recruits sellers." })).toEqual([]);
    const dropped = { id: "th-sellers", product: "marketplace", audienceId: "owners", title: "Recruit freelancers to sell on Legiit", insight: "One post asks for ads recruiting new sellers.", evidenceIds: ["ev-sellers"], responses: ["none"], status: "drop", why: "Legiit never recruits sellers." };
    expect(lead({ themes: [strategy().themes[0], dropped] })).toEqual([]);
  });

  it("refuses recruitment wherever the strategy becomes work", () => {
    const kept = { id: "th-sellers", product: "marketplace", audienceId: "owners", title: "Recruit freelancers to sell on Legiit", insight: "Ads recruiting new sellers would grow supply.", evidenceIds: ["ev-sellers"], responses: ["post"], status: "watch", why: "One post asked for it." };
    expect(codes(lead({ themes: [strategy().themes[0], kept] }))).toContain("recruitment");
    expect(codes(lead({ research: [{ question: "How do we recruit more freelancers?", query: "become a seller on legiit", product: "marketplace", why: "Supply." }] }))).toContain("recruitment");
    expect(codes(lead({ themes: [strategy().themes[0]], campaigns: [{ key: "sell-on-legiit", product: "marketplace", themeId: "th-retainer", title: "Start selling your services on Legiit", whyNow: "Recruiting new sellers now would fill the catalogue." }] }))).toContain("recruitment");
    expect(codes(lead({ needs: [{ what: "A page that recruits new freelancers to Legiit", why: "Supply.", who: "developer", unlocks: "Recruiting freelancers at scale." }] }))).toContain("recruitment");
  });
});

const planIn = input("strategy.plan-campaign");
const proposal = (over: Record<string, unknown> = {}) => ({
  title: "Pay for the deliverable, not the retainer",
  research: { summary: "Two buyers said they could not tell what a retainer bought them (ev-retainer, ev-quote), most recently on 2026-12-18.", evidenceIds: ["ev-retainer", "ev-quote"] },
  opportunity: "Owners who have paid a retainer want to see the deliverable and its price first.",
  customer: "A small business owner who has paid an agency a monthly retainer",
  problem: "They cannot tell what the money bought",
  motivation: "To know what they get before they pay",
  reasoning: "The complaint is specific and the product answers it.",
  positioning: { statement: "One deliverable, with its price shown first.", alternatives: [] },
  concept: { name: "The receipt", idea: "Show the order as a receipt: what was bought and what it cost.", line: "Know what you bought.", approach: "proof", register: "dry" },
  channels: [{ channel: planIn.channels[0].channel, role: "Reach owners where they read.", why: "The evidence came from there." }],
  assets: [{ key: "a1", form: planIn.forms[0].form, channel: planIn.forms[0].channel, purpose: "Explain the idea.", angle: "What a retainer invoice does not tell you", sell: "soft", approach: "proof" }],
  measurement: [{ metric: "Visits from tracked links", how: "Each link carries its own tracking." }],
  people: [],
  ...over,
});
const plan = (over: Record<string, unknown> = {}) => ROLE_SPECS.planner.validate!(proposal(over) as any, planIn);

describe("the planner's campaign proposal, checked in code", () => {
  it("accepts a proposal that rests on what it was given, the date on the evidence included", () => {
    expect(plan()).toEqual([]);
  });

  it("flags an invented figure and a piece that recruits", () => {
    expect(codes(plan({ opportunity: "A market of 52,000 owners is waiting." }))).toContain("ungrounded_number");
    expect(codes(plan({ assets: [{ ...proposal().assets[0], purpose: "Recruit new freelancers", angle: "Start selling your services on Legiit today" }] }))).toContain("recruitment");
  });
});
