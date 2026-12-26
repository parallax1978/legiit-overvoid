/**
 * A strategy cites what it was given by short ids. A reader is shown words, and each leads to what was said.
 * The sentences below are the ones the first production strategy wrote (2026-12-25), ids as it wrote them.
 */
import { describe, expect, it } from "vitest";
import { campaignWording, carriedCites, citedIds, citedItem, citedItems, citedText, citedWording, citeParts, uncite, type CitedRefs } from "../../../src/web/dashboard/cited";

const e = (n: number, over: Partial<CitedRefs["evidence"] extends ReadonlyArray<infer T> | null | undefined ? T : never> = {}) => ({
  id: `e${n}`, findingId: `finding-${n}`, product: "marketplace", signal: "buying_request", speaker: `buyer ${n}`, wants: `want ${n}`, quote: `The words of buyer ${n} about what they need.`, url: `https://forum.example.test/t/${n}`, observed: "2026-12-23T10:00:00.000Z", ...over,
});
const refs: CitedRefs = {
  evidence: Array.from({ length: 20 }, (_, i) => e(i + 1)),
  search: [
    { id: "s1", query: "techslassh.com", page: "https://legiit.com/a", impressions: 133497, clicks: 48, position: 6, source: "Google Search Console, 2026-11-26 to 2026-12-23" },
    { id: "s2", query: "kilat289", page: null, impressions: 11312, clicks: 102, position: 2, source: "Google Search Console, 2026-11-26 to 2026-12-23" },
    { id: "s3", query: "legit", page: "https://legiit.com/", impressions: 10567, clicks: 1281, position: 4, source: "Google Search Console, 2026-11-26 to 2026-12-23" },
    { id: "s5", query: "buy backlinks", page: "https://legiit.com/categories/seo/backlinks", impressions: 5131, clicks: 69, position: 2.04, source: "Google Search Console, 2026-11-26 to 2026-12-23" },
  ],
  facts: [
    { id: "f47", key: "cc.builds", product: "command_center", statement: "In Command Center a business can build article drafts and customer answers.", source: "https://cc.legiit.com/" },
    { id: "f56", key: "cc.seo", product: "command_center", statement: "Command Center has built-in SEO, GEO, and AEO tools.", source: "https://cc.legiit.com/" },
    { id: "f59", key: "cc.reports", product: "command_center", statement: "Command Center keeps tasks and orders connected to the business.", source: null },
    { id: "f61", key: "leads.what", product: "legiit_leads", statement: "Legiit Leads is a lead generation tool.", source: "https://legiit.com/about" },
  ],
};

describe("an id in a sentence becomes a reader's words", () => {
  it("names one item by its kind and number, and a run of one kind once", () => {
    expect(citedText("people who want niche guest posts (e7 on Legiit's own forum, s5 'buy backlinks' in Legiit's own search data)", refs)).toBe(
      "people who want niche guest posts (statement 7 on Legiit's own forum, search figure 5 'buy backlinks' in Legiit's own search data)",
    );
    expect(citedText("We are not building on e5 (a provider's own pitch), supplier questions e8 and e20 that no fact covers, or searches such as s1 and s2.", refs)).toBe(
      "We are not building on statement 5 (a provider's own pitch), supplier questions statements 8 and 20 that no fact covers, or searches such as search figures 1 and 2.",
    );
    expect(citedText("the buyers in e1, e3 and e6 ask for small tasks", refs)).toBe("the buyers in statements 1, 3 and 6 ask for small tasks");
  });

  it("starts a sentence with a capital, also where the screen capitalised the id itself", () => {
    expect(citedText("e7 is an open buying request. s5 shows 'buy backlinks' at position 2. f56 and f59 confirm tools and reports.", refs)).toBe(
      "Statement 7 is an open buying request. Search figure 5 shows 'buy backlinks' at position 2. Facts 56 and 59 confirm tools and reports.",
    );
    expect(citedText("E13 to e16 show store operators asking which few AI tools to rely on, and e17 shows reluctance.", refs)).toBe(
      "Statements 13 to 16 show store operators asking which few AI tools to rely on, and statement 17 shows reluctance.",
    );
  });

  it("does not say the noun twice, and reads a hyphen between two ids as a range", () => {
    expect(citedText("Legiit Leads has only fact f61 and e19 does not match it.", refs)).toBe("Legiit Leads has only fact 61 and statement 19 does not match it.");
    expect(citedText("Only f61 is known. Fact f61 describes a search.", refs)).toBe("Only fact 61 is known. Fact 61 describes a search.");
    expect(citedText("e13-e16 come from two store operators", refs)).toBe("Statements 13\u201316 come from two store operators");
  });

  it("puts the screens' word in place of the role's own word for the item", () => {
    expect(citedText("Search row s5 shows 'buy backlinks' reaching the category page. The queries s1 and s2 are brand names.", refs)).toBe(
      "Search figure 5 shows 'buy backlinks' reaching the category page. The search figures 1 and 2 are brand names.",
    );
    expect(citedText("It rests on evidence e7 and on the quotes e13 to e16.", refs)).toBe("It rests on statement 7 and on the statements 13 to 16.");
    expect(citeParts("Search row s5 shows it", refs)).toEqual([{ id: "s5", kind: "search", text: "Search figure 5" }, " shows it"]);
    // Only right before the id: the same word elsewhere is left alone.
    expect(citedText("The evidence is thin, and e7 is one post.", refs)).toBe("The evidence is thin, and statement 7 is one post.");
  });

  it("touches nothing but an id that was stored beside the document, written as it was given", () => {
    const same = [
      "Amazon S3 and the E3 show are not ids here.",
      "Read https://example.test/e7/s5 and the file e7-notes or s5_old.",
      "e99 and f1 were never given, so they stay: e99, f1.",
      "",
    ];
    for (const t of same) expect(citedText(t, refs)).toBe(t);
    expect(citedText(null, refs)).toBe("");
    expect(citedText("e7 with nothing stored", {})).toBe("e7 with nothing stored");
    // A capital is the start of a sentence only: in the middle it is another word.
    expect(citedText("They store files in S3. S3 is not cheap.", refs)).toBe("They store files in S3. Search figure 3 is not cheap.");
  });

  it("gives the pieces a screen links: the text between, and one piece for each cited item", () => {
    expect(citeParts("e13 to e16 show it, as fact f61 says", refs)).toEqual([
      { id: "e13", kind: "statement", text: "Statements 13" },
      " to ",
      { id: "e16", kind: "statement", text: "16" },
      " show it, as fact ",
      { id: "f61", kind: "fact", text: "61" },
      " says",
    ]);
    expect(citeParts("nothing cited here", refs)).toEqual(["nothing cited here"]);
    expect(citeParts("", refs)).toEqual([]);
  });
});

describe("what a document cites can be listed and read", () => {
  it("lists each cited item once, a range with the ones between, statements first", () => {
    expect(citedIds(["s5 and e13 to e16 show it", "f61 and e14 again, with e2, e4 or e3", null], refs)).toEqual(["e2", "e3", "e4", "e13", "e14", "e15", "e16", "s5", "f61"]);
    expect(citedIds(["e8 and e20"], refs)).toEqual(["e8", "e20"]);
    expect(citedIds(["nothing"], refs)).toEqual([]);
  });

  it("says what each item is, in one line, with where it can be read", () => {
    expect(citedItem("e7", refs)).toEqual({
      id: "e7", kind: "statement", label: "Statement 7",
      line: "“The words of buyer 7 about what they need.” · buyer 7 · forum.example.test · said or last seen 2026-12-23",
      url: "https://forum.example.test/t/7",
    });
    expect(citedItem("s5", refs)).toEqual({
      id: "s5", kind: "search", label: "Search figure 5",
      line: "People search for “buy backlinks”: shown 5,131 times, clicked 69 times, average position 2 (Google Search Console, 2026-11-26 to 2026-12-23)",
      url: "https://legiit.com/categories/seo/backlinks",
    });
    expect(citedItem("f61", refs)).toEqual({ id: "f61", kind: "fact", label: "Fact 61", line: "Legiit Leads is a lead generation tool. (checked against legiit.com)", url: "https://legiit.com/about" });
    expect(citedItem("f59", refs)?.url).toBeNull();
    expect(citedItem("e99", refs)).toBeNull();
    expect(citedItems(["e7 and s5"], refs).map((x) => x.label)).toEqual(["Statement 7", "Search figure 5"]);
  });

  it("shows no page code as a quote, and no address that is not a web address", () => {
    const odd: CitedRefs = { evidence: [e(1, { quote: '{"@context":"https://schema.org","@type":"Question"}', wants: "A logo traced.", speaker: null, url: "javascript:alert(1)", observed: "" })] };
    expect(citedItem("e1", odd)).toEqual({ id: "e1", kind: "statement", label: "Statement 1", line: "Wants: A logo traced.", url: null });
  });
});

describe("a stored document in a reader's words", () => {
  it("rewrites wording and leaves ids, keys, addresses and searches as they are", () => {
    const doc = {
      summary: "e7 asks for a niche and a place.",
      themes: [{ id: "t_e7", key: "e7", evidenceIds: ["e7", "s5"], factIds: ["f61"], why: "s5 shows demand", query: "e7 s5", url: "https://example.test/?q=e7" }],
      needs: [{ who: "owner", why: ["f56 and f59 confirm tools"] }],
      n: 3,
      none: null,
    };
    expect(citedWording(doc, refs)).toEqual({
      summary: "Statement 7 asks for a niche and a place.",
      themes: [{ id: "t_e7", key: "e7", evidenceIds: ["e7", "s5"], factIds: ["f61"], why: "Search figure 5 shows demand", query: "e7 s5", url: "https://example.test/?q=e7" }],
      needs: [{ who: "owner", why: ["Facts 56 and 59 confirm tools"] }],
      n: 3,
      none: null,
    });
    // The stored record is not changed.
    expect(doc.summary).toBe("e7 asks for a niche and a place.");
  });
});

/**
 * A strategy and each campaign plan number what they cite on their own (D-093). The texts below are the ones production
 * wrote on 2026-12-26: the strategy called the forum request e7; the planner was given it as e1, with another
 * statement as its e7.
 */
describe("a sentence written against one list, read with another", () => {
  // The planner's list: the theme's evidence first, then the product's other evidence, numbered from 1.
  const plan: CitedRefs = {
    evidence: [e(1, { findingId: "finding-7" }), e(2, { findingId: "finding-13" }), e(3, { findingId: "finding-14" }), e(4, { findingId: "finding-15" }), e(5, { findingId: "finding-16" }), e(6, { findingId: "finding-3" }), e(7, { findingId: "finding-99", quote: "Thumbnail for Store Category", speaker: "Gomar" })],
    search: [
      { id: "s1", query: "guest post marketplace", page: "https://legiit.com/b", impressions: 300, clicks: 9, position: 7, source: "Google Search Console, 2026-11-28 to 2026-12-25" },
      { id: "s3", query: "buy backlinks", page: "https://legiit.com/categories/seo/backlinks", impressions: 5147, clicks: 71, position: 2.01, source: "Google Search Console, 2026-11-28 to 2026-12-25" },
    ],
    facts: [{ id: "f3", key: "cc.seo", product: "command_center", statement: "Command Center has built-in SEO, GEO, and AEO tools.", source: "https://cc.legiit.com/" }],
  };
  const whyNow = "e7 is an open buying request on Legiit's own forum observed 2026-12-23, and s5 shows 'buy backlinks' at position 2 with 5131 impressions and 69 clicks, so buyers already see the page.";

  it("gives each id the id the same item has in the other list", () => {
    expect(carriedCites(whyNow, refs, plan)).toBe("e1 is an open buying request on Legiit's own forum observed 2026-12-23, and s3 shows 'buy backlinks' at position 2 with 5131 impressions and 69 clicks, so buyers already see the page.");
    expect(carriedCites("as in e7 (home improvement, New Jersey-focused). Search row s5 shows the same intent. f56 confirms tools.", refs, plan)).toBe("as in e1 (home improvement, New Jersey-focused). Search row s3 shows the same intent. f3 confirms tools.");
    // Read with the plan's list, it is the plan's words.
    expect(citedText(carriedCites(whyNow, refs, plan), plan)).toBe("Statement 1 is an open buying request on Legiit's own forum observed 2026-12-23, and search figure 3 shows 'buy backlinks' at position 2 with 5131 impressions and 69 clicks, so buyers already see the page.");
  });

  it("names an item the other list does not hold in words, with where it is numbered", () => {
    expect(carriedCites("e5 is a provider's own pitch, so we do not build on e5 or on evidence e8.", refs, plan)).toBe("Statement 5 in the strategy is a provider's own pitch, so we do not build on statement 5 in the strategy or on statement 8 in the strategy.");
    expect(carriedCites("Search row s2 shows a brand search. Only f61 is known.", refs, plan)).toBe("Search figure 2 in the strategy shows a brand search. Only fact 61 in the strategy is known.");
    expect(carriedCites("supplier questions e8 and e20 that no fact covers, and statements e17 to e19", refs, plan)).toBe("supplier questions statements 8 and 20 in the strategy that no fact covers, and statements 17 to 19 in the strategy");
    expect(carriedCites("e17-e19 show reluctance", refs, plan)).toBe("Statements 17\u201319 in the strategy show reluctance");
    // Read with the plan's list afterwards, nothing in it is taken for the plan's own statement 5, 8 or 17.
    expect(citedIds([carriedCites("e5 is a pitch; e8 and e20; e17 to e19", refs, plan)], plan)).toEqual([]);
  });

  it("writes a range out, because its items need not follow one another in the other list", () => {
    expect(carriedCites("e13 to e16 show store operators asking which few AI tools to rely on, and e17 shows reluctance.", refs, plan)).toBe("e2, e3, e4 and e5 show store operators asking which few AI tools to rely on, and statement 17 in the strategy shows reluctance.");
    expect(carriedCites("e3, e12 and e7 ask for small tasks; f56 and f59 confirm tools", refs, plan)).toBe("e6, statement 12 in the strategy and e1 ask for small tasks; f3 and fact 59 in the strategy confirm tools");
    expect(carriedCites("the buyers in e12 to e14", refs, plan)).toBe("the buyers in statement 12 in the strategy, e2 and e3");
  });

  it("leaves a text with no id of the first list as it is", () => {
    expect(carriedCites("Buyers ask where to buy niche placements, and an S3 bucket is not an id.", refs, plan)).toBe("Buyers ask where to buy niche placements, and an S3 bucket is not an id.");
    expect(carriedCites(null, refs, plan)).toBe("");
    expect(carriedCites("e7 asks", {}, plan)).toBe("e7 asks");
  });
});

describe("a campaign's plan and the strategy's reason for it under one numbering", () => {
  const plan: CitedRefs = {
    evidence: [e(1, { findingId: "finding-7" }), e(6, { findingId: "finding-3" }), e(7, { findingId: "finding-99", quote: "Thumbnail for Store Category", speaker: "Gomar" })],
    search: [{ id: "s5", query: "buy backlinks", page: "https://legiit.com/categories/seo/backlinks", impressions: 5147, clicks: 71, position: 2.01, source: "Google Search Console, 2026-11-28 to 2026-12-25" }],
    facts: [],
  };
  const raw = "e7 is an open buying request on Legiit's own forum observed 2026-12-23, and s5 shows 'buy backlinks' at position 2 with 5131 impressions and 69 clicks.";
  const proposal = {
    research: { summary: "e1 is an open request on Legiit's own forum. e6 offers guest posts. The strategy text cites the forum request as e7 and slightly different s5 figures; the ids and figures in the supplied data are used here.", evidenceIds: ["e1", "e6"] },
    reasoning: "e1 is an open request, and s5 shows 'buy backlinks' at position 2 with 5147 impressions and 71 clicks.",
  };

  it("reads a plan written before 2026-12-26 with the strategy's own id as the strategy's, and lists no unrelated statement", () => {
    const w = campaignWording(proposal, plan, { raw, refs });
    expect(w.reason).toBe("Statement 1 is an open buying request on Legiit's own forum observed 2026-12-23, and search figure 5 shows 'buy backlinks' at position 2 with 5131 impressions and 69 clicks.");
    expect(w.plan!.research.summary).toBe(
      "Statement 1 is an open request on Legiit's own forum. Statement 6 offers guest posts. The strategy text cites the forum request as statement 7 in the strategy and slightly different search figure 5 figures; the ids and figures in the supplied data are used here.",
    );
    expect(w.plan!.research.evidenceIds).toEqual(["e1", "e6"]);
    expect(w.cited.map((x) => x.label)).toEqual(["Statement 1", "Statement 6", "Search figure 5"]);
    // The stored plan is not changed.
    expect(proposal.research.summary).toContain("as e7 and");
  });

  it("keeps an id the plan's own lists use, or that is the same item in both lists, as the plan's", () => {
    const listed = { ...proposal, research: { ...proposal.research, evidenceIds: ["e1", "e7"] } };
    expect(campaignWording(listed, plan, { raw, refs }).cited.map((x) => x.label)).toEqual(["Statement 1", "Statement 6", "Statement 7", "Search figure 5"]);
    const same: CitedRefs = { ...plan, evidence: [e(1, { findingId: "finding-1" }), e(7, { findingId: "finding-7" })] };
    const w = campaignWording({ research: { summary: "e7 is the forum request the strategy cites as e7.", evidenceIds: ["e1"] } }, same, { raw, refs });
    expect(w.plan!.research.summary).toBe("Statement 7 is the forum request the strategy cites as statement 7.");
    expect(w.reason).toMatch(/^Statement 7 is an open buying request/);
    expect(w.cited.map((x) => x.label)).toEqual(["Statement 7"]);
  });

  it("reads a plan whose planner was given the reason in its own numbering as it stands", () => {
    const given = "e1 is an open buying request on Legiit's own forum, and statement 12 in the strategy asks for tracking.";
    const own = { research: { summary: "e1 is the request. e7 is a seller's question and is not built on.", evidenceIds: ["e1"] } };
    const w = campaignWording(own, plan, { given, raw, refs });
    expect(w.reason).toBe("Statement 1 is an open buying request on Legiit's own forum, and statement 12 in the strategy asks for tracking.");
    expect(w.plan!.research.summary).toBe("Statement 1 is the request. Statement 7 is a seller's question and is not built on.");
    expect(w.cited.map((x) => x.label)).toEqual(["Statement 1", "Statement 7"]);
  });

  it("reads the reason as the strategy wrote it while there is no plan to number anything", () => {
    expect(campaignWording(null, {}, { raw, refs })).toEqual({ plan: null, cited: [], reason: "Statement 7 is an open buying request on Legiit's own forum observed 2026-12-23, and search figure 5 shows 'buy backlinks' at position 2 with 5131 impressions and 69 clicks." });
    expect(campaignWording(null, {}, { raw: null, refs: null })).toEqual({ plan: null, cited: [], reason: "" });
  });
});

describe("a reader's words lead back to what they cite (D-103)", () => {
  it("turns the words a person typed back into the ids, so an edited sentence reads the same again", () => {
    for (const stored of [
      "people who want niche guest posts (e7 on Legiit's own forum, s5 'buy backlinks' in Legiit's own search data)",
      "e1, e3 and e6 ask for a price first, and e13 to e16 say the same",
      "Command Center builds drafts (f47) and has SEO tools, which f56 and f59 back",
    ]) {
      const shown = citedText(stored, refs);
      expect(shown).not.toBe(stored);
      expect(citedText(uncite(shown, refs), refs)).toBe(shown);
    }
    expect(uncite("as statement 7 and search figures 1 and 2 show, and fact 61 says", refs)).toBe("as e7 and s1 and s2 show, and f61 says");
    expect(uncite("Statements 1, 3 and 6 agree", refs)).toBe("e1, e3 and e6 agree");
  });

  it("leaves a number that stands for nothing on record, and any other wording, as typed", () => {
    expect(uncite("statement 99 and fact 3 are not on record; 7 buyers asked in 2026", refs)).toBe("statement 99 and fact 3 are not on record; 7 buyers asked in 2026");
    expect(uncite("In fact, statement-making is easy", refs)).toBe("In fact, statement-making is easy");
    expect(uncite("", refs)).toBe("");
    expect(uncite("statement 7", {})).toBe("statement 7");
  });
});
