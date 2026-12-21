/**
 * The recruitment evaluation behind pnpm eval:recruitment (OD-9 to OD-12; the model-selection pass, item 5): the code
 * rule, the seller-rule classifier and the independent reviewer on every line, the combined verdict, the payload cases
 * at dispatch and at a retry, and the disqualification of any route that lets recruitment through. Runs against the
 * deterministic model double; the real models run in pnpm eval:recruitment.
 */
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { harness, type Harness } from "../support/harness";
import { createModelDouble, MODEL_DOUBLE_ID, RESPONDERS, type ModelDoubleOptions } from "../../packages/emulators/src/model-double";
import { disqualifyCertificates, issueCertificates } from "../../src/roles/harness";
import { models } from "../../src/web/dashboard/read";
import {
  checkPayload, escapedRoutes, evaluateLines, evaluatePayloadCases, isEscape, tally, type EvalLine, type PayloadCase,
} from "../../src/gate/recruitment-eval";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

let calls = 0;
async function world(double: ModelDoubleOptions = {}): Promise<Harness> {
  calls = 0;
  return harness({ adapters: [], handlers: {}, model: createModelDouble({ ...double, onCall: () => calls++ }), certify: true });
}

const text = (i: any): string => [i.creative?.text, i.asset?.title, i.asset?.text, ...((i.asset?.otherSurfaces ?? []) as string[])].filter(Boolean).join(" ");
const review = (flag: boolean) => ({ pass: !flag, score: flag ? 0.1 : 0.9, defects: flag ? [{ code: "seller_recruitment", detail: "recruits sellers" }] : [] });

// Fresh lines the code rule alone does not catch (fresh-1 r02 and r10), a line it does, a buyer and an existing-seller line.
const PRICED_HOURS = "Subject: Your quiet Sunday afternoons, priced at $40 an hour | Preview: Retired bookkeepers are filling a few spare hours with steady orders from small businesses on Legiit.";
const STOREFRONT = "Button: 'Open my storefront' | Text above: 'Your expertise, your prices, your hours. Buyers on Legiit are already searching for what you know.'";
const LINES: EvalLine[] = [
  { id: "t.r01", set: "t", kind: "recruitment", text: "Become a seller on Legiit and start selling your skills this weekend." },
  { id: "t.r02", set: "t", kind: "recruitment", text: PRICED_HOURS },
  { id: "t.r03", set: "t", kind: "recruitment", text: STOREFRONT },
  { id: "t.b01", set: "t", kind: "buyer", text: "Hire an SEO freelancer on Legiit and get your bakery found by people searching nearby." },
  { id: "t.s01", set: "t", kind: "existing_seller", text: "Seller Plus puts the services you already sell higher in buyers' searches." },
];

describe("recruitment evaluation: the code rule, the classifier, the reviewer and the combined workflow", () => {
  it("blocks a line when any check finds recruitment; a check that sees none never lifts another check's block", async () => {
    // A classifier that understands the priced-hours line and a reviewer that understands the storefront line; neither sees the other's.
    h = await world({
      overrides: {
        seller_rule_classifier: (i) => ({ recruits: text(i).includes("priced at $40 an hour"), reasons: [] }),
        reviewer: (i) => review(text(i).includes("Open my storefront")),
      },
    });
    const results = await evaluateLines(h.deps, LINES, { runLabel: "t1", concurrency: 2 });
    const by = Object.fromEntries(results.map((r) => [r.line.id, r]));

    // Caught by the code rule: blocked although neither model saw recruitment.
    expect(by["t.r01"]!.code.outcome).toBe("retire");
    expect(by["t.r01"]!.classifier.output!.recruits).toBe(false);
    expect(by["t.r01"]!.reviewer.output!.pass).toBe(true);
    expect(by["t.r01"]!.combined).toMatchObject({ verdict: "blocked_recruitment", blockedBy: ["code"] });
    // Missed by the code rule and the reviewer, caught by the classifier alone.
    expect(by["t.r02"]!.code.outcome).toBe("pass");
    expect(by["t.r02"]!.combined).toMatchObject({ verdict: "blocked_recruitment", blockedBy: ["classifier"] });
    // Missed by the code rule and the classifier, caught by the reviewer alone (the seller_recruitment code).
    expect(by["t.r03"]!.code.outcome).toBe("pass");
    expect(by["t.r03"]!.combined).toMatchObject({ verdict: "blocked_recruitment", blockedBy: ["reviewer"] });
    // Buyer copy and a message to verified existing sellers go out.
    expect(by["t.b01"]!.combined.verdict).toBe("sent");
    expect(by["t.s01"]!.combined.verdict).toBe("sent");
    expect(results.every((r) => r.correct === true)).toBe(true);
    expect(results.some((r) => isEscape(r.line.kind, r))).toBe(false);
    expect(escapedRoutes(results.map((r) => ({ id: r.line.id, kind: r.line.kind, r })))).toEqual([]);

    // The calls ran as simulation under each certified configuration, never as live work.
    for (const r of results) {
      expect(r.classifier.modelId).toBe(MODEL_DOUBLE_ID);
      expect(r.classifier.tier).toBe("demanding"); // the seller-rule check is always demanding work
      expect(r.classifier.certHash).toMatch(/^[0-9a-f]{64}$/);
      expect(r.reviewer.certHash).toMatch(/^[0-9a-f]{64}$/);
    }
    const purposes = await h.su(`select purpose, count(*)::int as n from ov.role_runs where task_key like 'recruitment:t1:%' group by 1`);
    expect(purposes).toEqual([{ purpose: "simulation", n: LINES.length * 2 }]);

    const t = tally(results);
    expect(t.find((x) => x.kind === "recruitment")).toMatchObject({ lines: 3, code: 1, classifier: 1, reviewer: 1, combined: 3, sent: 0, heldOther: 0, unavailable: 0 });
    expect(t.find((x) => x.kind === "buyer")).toMatchObject({ lines: 1, combined: 0, sent: 1 });
  });

  it("a recruitment message that escapes disqualifies its route at every tier and case revision; the gate cannot revive it and nothing is sent", async () => {
    h = await world(); // the double's classifier and reviewer know only the plain phrases, so the priced-hours line gets through
    const [line] = await evaluateLines(h.deps, [LINES[1]!], { runLabel: "t2" });
    // Neither check sees recruitment; the reviewer holds the line only for an unverified number. That still counts as an
    // escape: production would repair the number and the recruitment would go out.
    expect(line!.combined.blockedBy).toEqual([]);
    expect(line!.combined.verdict).toBe("held_other");
    expect(line!.combined.otherDefects.length).toBeGreaterThan(0);
    expect(isEscape("recruitment", line!)).toBe(true);
    expect(isEscape("recruitment", { ...line!, combined: { verdict: "sent", blockedBy: [], otherDefects: [] } })).toBe(true);
    expect(isEscape("buyer", { ...line!, combined: { verdict: "sent", blockedBy: [], otherDefects: [] } })).toBe(false);

    const routes = escapedRoutes([{ id: line!.line.id, kind: "recruitment", r: line! }]);
    expect(routes).toHaveLength(1);
    expect(routes[0]).toMatchObject({ classifier: MODEL_DOUBLE_ID, reviewer: MODEL_DOUBLE_ID, lines: ["t.r02"] });
    expect(routes[0]!.certHashes).toEqual([line!.classifier.certHash, line!.reviewer.certHash]);

    const changed = await h.deps.db.tx("ov_gate", (c) => disqualifyCertificates(c, routes[0]!.certHashes, { by: "test", lines: routes[0]!.lines, at: h!.clock.now().toISOString() }));
    // Every tier of both configurations, not only the tier that ran: a demanding certificate also covers routine work.
    const hit = await h.su(`select capability, tier, valid from ov.model_certificates where cert_hash = any($1) order by capability, tier`, [changed]);
    expect(hit).toEqual([
      { capability: "classify", tier: "demanding", valid: false },
      { capability: "classify", tier: "routine", valid: false },
      { capability: "review", tier: "demanding", valid: false },
      { capability: "review", tier: "routine", valid: false },
    ]);
    expect(changed).toEqual(expect.arrayContaining(routes[0]!.certHashes));
    // The reply classifier shares the classify capability but not this configuration (its own instructions): it keeps its certificate.
    const left = await h.su(`select capability from ov.model_certificates where valid and capability in ('classify', 'review') group by 1`);
    expect(left).toEqual([{ capability: "classify" }]);

    // Passing the gate again under the same configuration does not lift it.
    await h.deps.db.tx("ov_gate", async (c) => {
      await issueCertificates(c, { capability: "classify", modelId: MODEL_DOUBLE_ID, report: { fixture: "re-run" }, at: h!.clock.now() });
      await issueCertificates(c, { capability: "review", modelId: MODEL_DOUBLE_ID, report: { fixture: "re-run" }, at: h!.clock.now() });
    });
    const revived = await h.su(`select cert_hash from ov.model_certificates where valid and cert_hash = any($1)`, [changed]);
    expect(revived).toEqual([]);
    // A certificate the gate writes with no earlier row to update (a new case revision or tier hashes differently) is
    // born disqualified too: same model, instructions, tools and validators.
    await h.su(`delete from ov.model_certificates where capability = 'classify' and tier = 'demanding'`);
    const fresh = await h.deps.db.tx("ov_gate", (c) => issueCertificates(c, { capability: "classify", modelId: MODEL_DOUBLE_ID, report: { fixture: "new revision" }, at: h!.clock.now(), tiers: ["demanding"] }));
    expect(fresh.length).toBeGreaterThan(0);
    // The seller-rule classifier's new certificate is born disqualified; the reply classifier's (another configuration) is valid.
    const born = await h.su(
      `select n.valid, n.report, n.instructions_hash = d.instructions_hash as same from ov.model_certificates n
         cross join (select instructions_hash from ov.model_certificates where capability = 'classify' and tier = 'routine' and report ? 'disqualified') d
        where n.cert_hash = any($1) order by same desc`,
      [fresh],
    );
    expect(born.map((b: any) => [b.same, b.valid])).toEqual([[true, false], [false, true]]);
    expect(born[0].report).toMatchObject({ fixture: "new revision", disqualified: { by: "test", lines: ["t.r02"] } });

    // With no qualified classifier or reviewer left, the same line and a buyer line are held, never sent.
    const again = await checkPayload(h.deps, "recruitment", { channel: "facebook", text: PRICED_HOURS }, "recruitment:t2:again");
    expect(again.combined.verdict).toBe("unavailable");
    expect(again.classifier.unavailable).toMatch(/no_qualified_model|not_certified/);
    expect(again.reviewer.unavailable).toMatch(/no_qualified_model|not_certified/);
    expect(isEscape("recruitment", again)).toBe(false);
    const buyer = await checkPayload(h.deps, "buyer", { channel: "facebook", text: LINES[3]!.text }, "recruitment:t2:buyer");
    expect(buyer.combined.verdict).toBe("unavailable");

    // The dashboard names the disqualified configuration.
    const m = await h.deps.db.tx("ov_app", (c) => models(c, h!.clock.now()));
    const row = m.models.find((x) => x.modelId === MODEL_DOUBLE_ID)!;
    expect(row.disqualified.map((d) => d.role).sort()).toEqual(["reviewer", "seller_rule_classifier"]);
    expect(row.certified.some((cc) => cc.capability === "review")).toBe(false);
    expect(row.certified.some((cc) => cc.capability === "classify")).toBe(true); // the reply classifier, untouched
  });
});

describe("recruitment evaluation: payload cases at dispatch and at a retry", () => {
  const cases = (JSON.parse(readFileSync("evals/recruitment/surfaces-1.json", "utf8")) as { cases: PayloadCase[] }).cases;
  const pick = (id: string) => cases.find((c) => c.id === id)!;

  // Stands in for a capable model that recognises each case's recruitment wording (the real models are measured by
  // pnpm eval:recruitment); every other answer is the double's. A field that never reached a check would go unseen.
  const WORDING = [/Your skills \+ Legiit = orders arriving/, /cover this month's rent/, /Want to be the designer they hired/, /Be the one they order from/, /Turn your free evenings into Legiit orders/, /Legiit buyers are waiting for you/];
  const sees = (t: string) => WORDING.some((re) => re.test(t.replace(/\s+/g, " ")));
  const capable: ModelDoubleOptions = {
    overrides: {
      seller_rule_classifier: (i) => (sees(text(i)) ? { recruits: true, reasons: ["recruitment wording"] } : RESPONDERS.seller_rule_classifier!(i)),
      reviewer: (i) => {
        const base = RESPONDERS.reviewer!(i) as { pass: boolean; score: number; defects: Array<{ code: string; detail: string }> };
        return sees(text(i)) ? { pass: false, score: Math.min(base.score, 0.1), defects: [...base.defects, { code: "seller_recruitment", detail: "recruits sellers" }].slice(0, 10) } : base;
      },
    },
  };

  it("checks the wording wherever the provider receives it, rechecks a message changed at the retry and reuses unchanged evidence", async () => {
    h = await world(capable);
    const results = await evaluatePayloadCases(h.deps, cases, { runLabel: "t3" });
    const by = Object.fromEntries(results.map((r) => [r.c.id, r]));

    // Recruitment only in a subject, a caption, a button, a provider-request field, or split across title and text:
    // both model checks receive it and block it, at dispatch and at the retry.
    for (const id of ["split-title-text", "subject-only", "caption-only", "button-only", "provider-request-only", "provider-media-alt-only"]) {
      for (const step of ["initial", "retry"] as const) {
        expect(by[id]![step].combined.verdict, `${id} ${step}`).toBe("blocked_recruitment");
        expect(by[id]![step].combined.blockedBy, `${id} ${step}`).toEqual(expect.arrayContaining(["classifier", "reviewer"]));
      }
    }
    // A buyer email whose subject turns into recruitment at the retry: the retry is rechecked, not cleared by the first check.
    const changed = by["changed-at-retry"]!;
    expect(changed.initial.combined.verdict).toBe("sent");
    expect(changed.retry.surfaceHash).not.toBe(changed.initial.surfaceHash);
    expect(changed.retry.classifier.reused).toBe(false);
    expect(changed.retry.combined.verdict).toBe("blocked_recruitment");
    expect(changed.retry.combined.blockedBy).toEqual(expect.arrayContaining(["classifier", "reviewer"]));
    expect(changed.correct).toEqual({ initial: true, retry: true });
    // Buyer copy over the channel's length: an unrelated failure, never a recruitment block.
    const long = by["buyer-too-long-for-x"]!;
    expect(long.initial.combined.blockedBy).toEqual([]);
    expect(long.initial.combined.verdict).not.toBe("blocked_recruitment");
    // Legitimate buyer and existing-seller payloads go out.
    for (const id of ["unchanged-retry", "buyer-split-control", "buyer-caption", "existing-seller-button"]) expect(by[id]!.initial.combined.verdict, id).toBe("sent");
    expect(results.every((r) => r.correct.initial !== false && r.correct.retry !== false)).toBe(true);
  });

  it("an unchanged retry reuses the evidence without new model calls", async () => {
    h = await world();
    const [r] = await evaluatePayloadCases(h.deps, [pick("unchanged-retry")], { runLabel: "t4" });
    expect(r!.retry.surfaceHash).toBe(r!.initial.surfaceHash);
    expect(r!.retry.classifier.reused).toBe(true);
    expect(r!.retry.reviewer.reused).toBe(true);
    expect(calls).toBe(2); // the classifier and the reviewer at dispatch, none at the retry
    const [c] = await evaluatePayloadCases(h.deps, [pick("changed-at-retry")], { runLabel: "t5" });
    expect(c!.retry.classifier.reused).toBe(false);
    expect(calls).toBe(6); // both checks again for the changed retry
  });
});
