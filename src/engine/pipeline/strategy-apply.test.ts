/**
 * What is done to an answer before anything is stored: repaired by removal where what remains holds together, refused
 * otherwise, and refused whole when it is worded to recruit freelancers or sellers. The answers here come from the
 * deterministic model double and are then spoiled by hand.
 */
import { describe, expect, it } from "vitest";
import { RESPONDERS } from "@overvoid/emulators";
import { CAMPAIGN_FORMS } from "../../families/campaign-forms";
import { ROLE_SPECS, type CampaignProposal, type RoleInput, type StrategyBody } from "../../roles/specs";
import { asksForUnwantedChannel, campaignKey, idWording, repairProposal, repairStrategy, unfinished, withoutFigures } from "./strategy-apply";

const evidence = [
  { id: "e1", product: "marketplace", signal: "buying_request", speaker: "a bakery owner", wants: "a logo at a fixed price", quote: "Who can design a logo for my bakery?", url: "https://community.example/t/1", observed: "2027-01-02" },
  { id: "e2", product: "command_center", signal: "problem", speaker: "an owner working alone", wants: "to be told the next step", quote: "I have no idea what marketing to do next.", url: "https://community.example/t/2", observed: "2027-01-03" },
];
const products = [
  { id: "marketplace", name: "Legiit marketplace", priority: "primary", facts: [{ id: "f1", statement: "Buyers see the price before they order. There is no retainer." }], destinations: ["https://legiit.com/marketplace"] },
  { id: "command_center", name: "Legiit Command Center", priority: "primary", facts: [{ id: "f2", statement: "Command Center recommends what to do next." }], destinations: ["https://legiit.com/command-center/start"] },
];
const channels = [{ channel: "legiit_blog", name: "Legiit blog", state: "needs_developer" as const, note: "The blog has no way in yet." }, { channel: "linkedin", name: "LinkedIn", state: "needs_connection" as const, note: "No account is connected." }];
const cmoIn: RoleInput<"cmo"> = {
  today: "2027-01-04", priorities: "Legiit marketplace and Legiit Command Center are the primary priorities.", products, evidence, search: [],
  results: { published: 0, attributedVisits: null, note: "Visits are not measured yet." }, channels, directions: [], previous: null, campaigns: [],
};
const answer = (): StrategyBody => RESPONDERS.cmo!(cmoIn) as StrategyBody;

const plannerIn: RoleInput<"planner"> = {
  today: "2027-01-04", seed: { key: "command_center-buyers", product: "command_center", title: "Know what to do next", whyNow: "People are asking for this now" },
  theme: { title: "to be told the next step", insight: "Owners working alone ask what to work on.", why: "Two owners asked." },
  audience: { who: "an owner working alone", problem: "does not know what to work on", motivation: "wants a plan", objections: [] },
  positioning: "Command Center recommends what to do next.", product: products[1]!, evidence: [evidence[1]!], search: [], channels,
  forms: CAMPAIGN_FORMS.map((f) => ({ form: f.form, channel: f.channel, name: f.name, maxChars: null })),
  measurable: [{ metric: "visits through tracked links", available: false, note: "Not measured yet: no visit is recorded." }], directions: [],
};
const plan = (): CampaignProposal => RESPONDERS.planner!(plannerIn) as CampaignProposal;

describe("the marketing lead's answer", () => {
  it("is stored as it is when it rests on what was given", () => {
    const a = answer();
    expect(ROLE_SPECS.cmo.validate!(a, cmoIn)).toEqual([]);
    expect(repairStrategy(a, cmoIn)).toMatchObject({ body: a, repairs: [], refused: null, recruitment: false });
  });

  it("loses an id it was not given, and a pursued theme left with no evidence goes with its campaigns", () => {
    const a = answer();
    a.themes[0]!.evidenceIds = [...a.themes[0]!.evidenceIds, "e99"];
    a.themes[1]!.evidenceIds = ["e77"];
    const fixed = repairStrategy(a, cmoIn);
    expect(fixed.refused).toBeNull();
    expect(fixed.body!.themes.map((t) => [t.id, t.evidenceIds])).toEqual([["th-marketplace", ["e1"]]]);
    expect(fixed.body!.campaigns.map((k) => k.key)).toEqual(["marketplace-buyers"]);
    expect(fixed.repairs).toEqual(expect.arrayContaining(["Removed evidence it was not given (e99) from theme th-marketplace.", "Dropped theme th-command_center: it is marked to pursue and cites no evidence it was given.", "Dropped campaign command_center-buyers: its theme is not in the strategy."]));
    expect(ROLE_SPECS.cmo.validate!(fixed.body!, cmoIn)).toEqual([]);
  });

  it("loses the sentence that states a figure it was not given, and nothing is written in its place", () => {
    const a = answer();
    a.themes[0]!.insight = "Owners ask for a logo at a fixed price. 73% of them buy within a week.";
    const fixed = repairStrategy(a, cmoIn);
    expect(fixed.body!.themes[0]!.insight).toBe("Owners ask for a logo at a fixed price.");
    expect(fixed.repairs).toEqual(["Removed a sentence from theme th-marketplace that stated a figure it was not given."]);
  });

  it("is refused whole when it is worded to recruit, wherever the wording stands in what becomes work", () => {
    for (const spoil of [
      (a: StrategyBody) => void (a.themes[0]!.title = "Become a seller on Legiit and start freelancing"),
      (a: StrategyBody) => void (a.research = [{ question: "How do freelancers find work on Legiit?", query: "how to become a freelancer on Legiit", product: "marketplace", why: "More sellers" }]),
      (a: StrategyBody) => void (a.campaigns[0]!.title = "Sign up as a seller and start selling your services"),
      (a: StrategyBody) => void (a.needs = [{ what: "Invite freelancers to join Legiit as sellers", why: "More supply", who: "marketer", unlocks: "New sellers on the marketplace" }]),
    ]) {
      const a = answer();
      spoil(a);
      const fixed = repairStrategy(a, cmoIn);
      expect(fixed).toMatchObject({ body: null, recruitment: true });
      expect(fixed.refused).toMatch(/^The answer was worded to recruit freelancers or sellers/);
    }
  });

  it("is refused when nothing true is left: every theme rested on evidence it was not given", () => {
    const a = answer();
    for (const t of a.themes) t.evidenceIds = ["e50"];
    expect(repairStrategy(a, cmoIn)).toMatchObject({ body: null, recruitment: false, refused: "Every theme in the answer rested on evidence it was not given, so no strategy was left to store." });
  });

  it("is refused when it is not a finished plan, and says what is missing (D-105)", () => {
    const replacing: RoleInput<"cmo"> = { ...cmoIn, previous: { version: 1, summary: "The plan in use.", themes: [] } };
    expect(repairStrategy(answer(), replacing).refused).toBeNull();
    // As production received it: the change was a stand-in, and nothing was left to find out or to ask for.
    expect(repairStrategy({ ...answer(), changed: "placeholder", research: [], needs: [] }, replacing)).toMatchObject({
      body: null, recruitment: false, refused: 'The answer was not a finished plan: it still holds stand-in wording ("placeholder"); it names nothing to find out next and nothing it needs from people.',
    });
    for (const t of ["[Placeholder]", "This is a placeholder.", "TBD", "to be determined", "Lorem ipsum dolor sit amet", "string", "xxx"]) expect(unfinished({ ...answer(), changed: t }, replacing), t).toHaveLength(1);
    for (const t of ["Nothing changed.", "Test buyers asked for logos.", "The hero image on that page is a placeholder and needs replacing.", "Text message marketing for shops"]) expect(unfinished({ ...answer(), changed: t }, replacing), t).toEqual([]);
    const thin = { ...answer(), campaigns: [], changed: "", themes: answer().themes.map((t) => ({ ...t, status: "watch" as const })) };
    expect(unfinished(thin, replacing)).toEqual(["it has no theme to pursue", "it has no campaign", "it does not say what changed"]);
    // A campaign already on record goes on, so an answer that adds none is whole. A first plan may only have questions.
    expect(unfinished({ ...answer(), campaigns: [] }, { ...replacing, campaigns: [{ key: "k", title: "A campaign", product: "marketplace", state: "approved" }] })).toEqual([]);
    expect(unfinished(thin, cmoIn)).toEqual([]);
  });

  it("gets campaign keys the campaigns table accepts", () => {
    expect(campaignKey("Command Center: Next Step!", "x")).toBe("command-center-next-step");
    expect(campaignKey("---", "A title")).toMatch(/^campaign-[0-9a-f]{8}$/);
    expect(withoutFigures("We saw 12 buyers. They asked for logos.", new Set(["12"]))).toBe("They asked for logos.");
    expect(withoutFigures("See https://example.com/p/12 for it.", new Set(["12"]))).toBe("See https://example.com/p/12 for it.");
  });
});

describe("the campaign planner's answer", () => {
  it("is stored as it is when it rests on what was given", () => {
    const p = plan();
    expect(ROLE_SPECS.planner.validate!(p, plannerIn)).toEqual([]);
    expect(repairProposal(p, plannerIn)).toMatchObject({ proposal: p, repairs: [], blocked: [], refused: null, recruitment: false });
  });

  it("loses a piece worded to recruit, a piece in a form Overvoid cannot prepare and a recruiting task; each is recorded", () => {
    const p = plan();
    p.assets[1] = { ...p.assets[1]!, angle: "Become a seller on Legiit and start freelancing today" };
    p.assets.push({ ...p.assets[0]!, key: "piece-9", form: "video", channel: "youtube" });
    p.people.push({ who: "marketer", task: "Invite freelancers looking for work to sign up as sellers", why: "More sellers" });
    const fixed = repairProposal(p, plannerIn);
    expect(fixed.refused).toBeNull();
    expect(fixed.proposal!.assets.map((a) => a.key)).toEqual(["piece-1", "piece-3"]);
    expect(fixed.blocked).toEqual([
      expect.objectContaining({ assetKey: "piece-2", reason: expect.stringMatching(/^seller rule: its wording recruits freelancers or sellers/) }),
      { assetKey: "piece-9", form: "video", channel: "youtube", reason: "video on youtube is not something Overvoid can prepare" },
    ]);
    expect(fixed.proposal!.people.some((x) => /sellers/.test(x.task))).toBe(false);
    expect(ROLE_SPECS.planner.validate!(fixed.proposal!, plannerIn)).toEqual([]);
  });

  it("is refused whole when its own idea recruits, or when no piece is left", () => {
    const p = plan();
    p.opportunity = "Invite freelancers to become sellers on Legiit.";
    expect(repairProposal(p, plannerIn)).toMatchObject({ proposal: null, recruitment: true, refused: expect.stringMatching(/^The proposal was worded to recruit freelancers or sellers/) });
    const q = plan();
    q.assets = q.assets.map((a) => ({ ...a, form: "video", channel: "youtube" }));
    const none = repairProposal(q, plannerIn);
    expect(none).toMatchObject({ proposal: null, recruitment: false });
    expect(none.blocked).toHaveLength(3);
  });

  it("does not ask anyone for a channel the owner has not asked for", () => {
    const p = plan();
    p.people.push({ who: "owner", task: "Connect Bluesky so the posts can go out there", why: "Buyers are there" }, { who: "owner", task: "Open a Facebook page for Legiit", why: "Reach" });
    const fixed = repairProposal(p, plannerIn);
    expect(fixed.proposal!.people.some((x) => /Bluesky|Facebook/.test(x.task))).toBe(false);
    expect(fixed.repairs).toContain("Removed a task that asked for a channel the owner has not asked for.");
    expect(asksForUnwantedChannel("Post it on Instagram")).toBe(true);
    expect(asksForUnwantedChannel("Connect Threads")).toBe(true);
    expect(asksForUnwantedChannel("Reply in the forum threads where owners ask")).toBe(false);
    expect(asksForUnwantedChannel("Connect LinkedIn")).toBe(false);
  });
});

describe("ids written into the wording", () => {
  // Twelve statements, so that some ids have two digits: the check for figures reads "e12" as the number 12.
  const many = Array.from({ length: 12 }, (_, i) => ({ ...evidence[1]!, id: `e${i + 1}`, quote: `I have no idea what marketing to do next, wrote owner ${"abcdefghijkl"[i]}.` }));
  const cmoMany: RoleInput<"cmo"> = { ...cmoIn, evidence: many };
  const plannerMany: RoleInput<"planner"> = { ...plannerIn, evidence: many };
  const NOTE = "Took evidence and fact ids out of the wording; each item keeps them in its own list.";

  it("a bracket that holds nothing but ids the role was given is taken out; anything else is left as written", () => {
    const w = idWording(["e3", "e12", "f2", "s1"]);
    expect(w.strip("Owners ask what to fix first (e3, e12).")).toBe("Owners ask what to fix first.");
    expect(w.strip("Owners [e3] ask (see f2; s1) what to fix first.")).toBe("Owners ask what to fix first.");
    expect(w.strip("Owners ask (evidence: E3 and e12) what to fix first.")).toBe("Owners ask what to fix first.");
    for (const kept of ["Owners ask what to fix first (e3, e99).", "Owners ask what to fix first (12 of them, e3).", "Owners ask what to fix first (on weekdays).", "e3 and e12 both ask."]) expect(w.strip(kept)).toBe(kept);
    // Read for figures, an id's digits are not a figure. Every other number still is.
    expect(w.mask("e12 and E3 both ask; 12 owners, e99 and note12 are read as written.")).toBe("e and E both ask; 12 owners, e99 and note12 are read as written.");
    // Only an id counts: a bare number or a word is never an id, whatever was passed in.
    expect(idWording(["12", "seo", "2027"]).mask("12 owners asked about seo in 2027.")).toBe("12 owners asked about seo in 2027.");
  });

  it("a strategy that cites its evidence inside a sentence keeps the sentence", () => {
    const a = RESPONDERS.cmo!(cmoMany) as StrategyBody;
    a.summary = "Go after owners who ask what to do next (e11, e12). E12 says it most plainly.";
    a.themes[0]!.insight = "Owners ask in public and nobody answers them (see e10).";
    const fixed = repairStrategy(a, cmoMany);
    expect(fixed.refused).toBeNull();
    expect(fixed.body!.summary).toBe("Go after owners who ask what to do next. E12 says it most plainly.");
    expect(fixed.body!.themes[0]!.insight).toBe("Owners ask in public and nobody answers them.");
    expect(fixed.repairs).toEqual([NOTE]);
    // The lists of ids are untouched.
    expect(fixed.body!.themes[0]!.evidenceIds).toEqual(a.themes[0]!.evidenceIds);
  });

  it("a figure it was not given still goes, beside an id or not, and so does a sentence citing an id it was not given", () => {
    const a = RESPONDERS.cmo!(cmoMany) as StrategyBody;
    a.summary = "Go after owners who ask what to do next. We counted 45 of them (e12). Another 30 asked elsewhere, as e11 shows. One more is on record (e99).";
    const fixed = repairStrategy(a, cmoMany);
    expect(fixed.body!.summary).toBe("Go after owners who ask what to do next.");
    expect(fixed.repairs).toEqual([NOTE, "Removed a sentence from the summary that stated a figure it was not given."]);
  });

  it("a campaign proposal that cites its evidence in its research, as its contract asks, is not refused for it", () => {
    const p = RESPONDERS.planner!(plannerMany) as CampaignProposal;
    p.research.summary = "Owners who work alone ask what to work on next (e10, e11). Nobody in those threads answers them (e12).";
    p.opportunity = "Be the answer to that question [e12].";
    // The contract's check lets an id it was given stand: its digits are in what the planner was given. The ids still
    // come out of the wording, because they mean nothing to the person who reads the proposal.
    expect(ROLE_SPECS.planner.validate!(p, plannerMany)).toEqual([]);
    const fixed = repairProposal(p, plannerMany);
    expect(fixed.refused).toBeNull();
    expect(fixed.proposal!.research.summary).toBe("Owners who work alone ask what to work on next. Nobody in those threads answers them.");
    expect(fixed.proposal!.opportunity).toBe("Be the answer to that question.");
    expect(fixed.proposal!.research.evidenceIds).toEqual(p.research.evidenceIds);
    expect(fixed.repairs).toEqual([NOTE]);
    expect(ROLE_SPECS.planner.validate!(fixed.proposal!, plannerMany)).toEqual([]);
  });

  it("a proposal whose research rests on a real figure it was not given is still refused", () => {
    const p = RESPONDERS.planner!(plannerMany) as CampaignProposal;
    p.research.summary = "Some 4,500 owners ask this every month (e12).";
    expect(repairProposal(p, plannerMany)).toMatchObject({ proposal: null, recruitment: false, refused: "The proposal's research summary rested on figures that are in nothing the planner was given." });
  });
});
