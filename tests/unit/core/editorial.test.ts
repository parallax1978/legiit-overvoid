/**
 * Editorial rules in code (D-070): wording no piece should carry is found without a model, and what happens to a piece
 * is decided from the editor's answer by a rule, not by the editor's word alone.
 */
import { describe, expect, it } from "vitest";
import { EDITOR_BAR, editorialDecision, editorRepairs, fillerDefects, type EditorVerdict } from "../../../src/core/editorial";

const verdict = (over: Partial<EditorVerdict> = {}, score = 0.85): EditorVerdict => ({
  verdict: "publish",
  scores: { interesting: score, relevant: score, commercial: score, credible: score, distinctive: score, fit: score },
  swap: { generic: false, why: "" },
  best: "It says one specific thing",
  problems: [],
  note: "",
  ...over,
});

describe("stock wording and requests for engagement (D-070)", () => {
  it("names the exact stock phrase so the writer can fix that line", () => {
    const d = fillerDefects("In today's fast-paced digital world, a local bakery needs SEO. Unlock your full potential with a game-changing audit.", "article");
    expect(d.map((x) => x.code)).toEqual(["filler_phrase", "filler_phrase", "filler_phrase"]);
    expect(d[0]!.detail).toContain(`"In today's fast-paced digital world"`);
    expect(d.map((x) => x.detail).join(" ")).toMatch(/Unlock your full potential/);
    expect(d.map((x) => x.detail).join(" ")).toMatch(/game-changing/);
  });

  it("leaves specific copy alone and never reads an address", () => {
    expect(fillerDefects("A local SEO audit lists what is wrong with a bakery's site and what each fix costs. https://legiit.com/best-in-class/game-changer", "post")).toEqual([]);
  });

  it("finds the request for replies in the production draft that asked for them", () => {
    const before = "The goal: a faster Shopify store with the same features and design.\n\nIf you pulled it off, reply with what you changed, how you measured speed before and after, and what you made a point of keeping.\n\nhttps://legiit.com/marketplace";
    expect(fillerDefects(before, "post")).toEqual([{ code: "engagement_bait", detail: `"reply with what" asks for engagement: end on the point instead` }]);
    for (const bait of ["Like and share if this helped.", "Tag a friend who needs this.", "Follow us for more tips.", "Drop a comment below.", "Slow site again? Sound familiar?"]) {
      expect(fillerDefects(bait, "post").map((x) => x.code), bait).toContain("engagement_bait");
    }
  });

  it("lets a forum topic or an email ask a real question", () => {
    expect(fillerDefects("We moved our store to a lighter theme last month. Reply with what you would check first.", "topic")).toEqual([]);
    expect(fillerDefects("Reply with your site address and we will send the audit.", "newsletter")).toEqual([]);
  });
});

describe("what code makes of the editor's answer (D-070)", () => {
  it("lets a publish stand only above the recorded bar", () => {
    expect(EDITOR_BAR).toEqual({ minEach: 0.6, minMean: 0.7 });
    expect(editorialDecision(verdict(), "soft")).toMatchObject({ outcome: "publish" });
    // One weak score: the editor said publish, code sends it back and says which score.
    const low = editorialDecision(verdict({ scores: { interesting: 0.9, relevant: 0.9, commercial: 0.9, credible: 0.55, distinctive: 0.9, fit: 0.9 } }), "soft");
    expect(low.outcome).toBe("revise");
    expect(low.why).toMatch(/credible below 0\.6/);
    expect(low.min).toBeCloseTo(0.55);
    // Every score clears the floor but the piece is middling overall.
    const middling = editorialDecision(verdict({}, 0.65), "soft");
    expect(middling.outcome).toBe("revise");
    expect(middling.why).toMatch(/average 0\.65, below 0\.7/);
  });

  it("sends back a piece that sells and would read the same under a competitor's name", () => {
    const generic = verdict({ swap: { generic: true, why: "Nothing in it is true of Legiit alone." } });
    expect(editorialDecision(generic, "soft")).toMatchObject({ outcome: "revise", why: "it would work as well under a competitor's name" });
    expect(editorialDecision(generic, "direct").outcome).toBe("revise");
    expect(editorialDecision(generic, null).outcome).toBe("revise");
    // A piece that is not about Legiit at all (it teaches, it sells nothing) has no brand to swap.
    expect(editorialDecision(generic, "none").outcome).toBe("publish");
  });

  it("always lets a rejection stand, whatever the scores, and treats anything else as a rewrite", () => {
    expect(editorialDecision(verdict({ verdict: "reject", note: "Legiit cannot help this reader." }, 0.95), "soft")).toMatchObject({ outcome: "reject", why: "Legiit cannot help this reader." });
    expect(editorialDecision(verdict({ verdict: "revise", note: "Cut the second paragraph." }, 0.95), "soft")).toMatchObject({ outcome: "revise", why: "Cut the second paragraph." });
  });

  it("turns the editor's problems into repair requests that carry the fix", () => {
    const v = verdict({ verdict: "revise", problems: [{ code: "teaches_nothing", detail: "It never says what to look at.", fix: "Add one worked example." }], swap: { generic: true, why: "A directory could say it." } });
    const d = editorialDecision(v, "soft");
    expect(editorRepairs(v, d)).toEqual([
      { code: "editor_teaches_nothing", detail: "editor: It never says what to look at. Fix: Add one worked example." },
      { code: "editor_swap_brand", detail: "editor: it would work as well under a competitor's name. A directory could say it." },
    ]);
    // A publish that code sent back has no problems of the editor's: the reason code gave is the request.
    const weak = verdict({}, 0.65);
    expect(editorRepairs(weak, editorialDecision(weak, "soft"))).toEqual([{ code: "editor_other", detail: "editor: the editor passed it but its scores average 0.65, below 0.7" }]);
  });
});
