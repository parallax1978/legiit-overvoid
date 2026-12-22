/**
 * Owner decision: Legiit Overvoid never recruits new freelancers or sellers (OD-09 to OD-12; plan section 13).
 *
 * The model in these worlds misjudges recruitment as buyer demand and clears it at its own checks (the classifier says
 * it does not recruit, the reviewer drops the defect), so only the code gates stand between recruitment and a
 * provider. Recruitment arrives by every route and stops at the first gate that can see it:
 *
 * - a discovered opportunity that draws far more engagement than buyer work: retired at intake, never scored;
 * - model output: copy that drifts into recruitment is retired at the audience gate, before an outbox entry exists;
 * - an experiment arm and an applied optimization: copy written for the arm the account's lesson chose is retired the
 *   same way, so no arm can carry recruitment and nothing is learned from one;
 * - a playbook step: a playbook version and lesson worded as recruitment, written straight into the learning role's
 *   tables, never reaches the strategist and is never applied; buyer work on the account runs unaffected;
 * - a chat instruction and a shared instruction: refused and recorded;
 * - a granted account: a grant cannot name an aspiring-seller audience or carry a recruitment objective, and an
 *   account granted every operation still sends no recruitment;
 * - a retry: a page that starts redirecting to the seller sign-up path between attempts stops the retry at the send
 *   gate, and the item is retired, not retried;
 * - a fallback route: the retired item is never picked up again, on a newly granted channel or anywhere else;
 * - a link that already redirects to the seller sign-up path: no content is generated for it and nothing is sent;
 * - an approved ad proposal: the approval does not launch a campaign whose page turned into the sign-up path, and is
 *   not used up; ad keywords that target would-be sellers stop the proposal before any copy is written.
 * Look-alike buyer items ("hire an SEO freelancer", software freelancers buy) and a buyer page whose only seller
 * reference is the sitewide navigation are delivered beside them.
 *
 * Variants of the application with one gate removed must fail the property that gate guarantees: with intake removed a
 * recruitment opportunity is scored; with the work-order gate removed copy is written for a recruitment work order;
 * with the audience gate removed recruitment reaches the outbox; with the send gate removed a redirect that appears
 * after drafting reaches the provider. The variant with seller registrations rewarded, and the month in which
 * recruitment themes draw several times the traffic of buyer themes, are in tests/scenarios/s1-variants-seller.test.ts;
 * the arithmetic that keeps seller and unclear registrations out of results is in family 22. Seller Plus to verified
 * existing sellers only, skipped without verification and never widened, is proven by families 14 and 18.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { RESPONDERS } from "../../packages/emulators/src/model-double";
import { findRecruitmentWording } from "../../src/core/policy/seller-rule";
import * as write from "../../src/web/dashboard/write";
import * as cmo from "../../src/cmo/service";
import { familyWorld, sentWith, type FamilyWorld } from "../families/kit";

const mut = vi.hoisted(() => ({ off: new Set<string>() }));
vi.mock("../../src/core/policy/seller-rule", async (importOriginal) => {
  const m = await importOriginal<typeof import("../../src/core/policy/seller-rule")>();
  return {
    ...m,
    evaluateSellerRule: (gate: Parameters<typeof m.evaluateSellerRule>[0], s: Parameters<typeof m.evaluateSellerRule>[1]) =>
      mut.off.has(gate) ? { gate, ruleVersion: m.SELLER_RULE_VERSION, passed: true, outcome: "pass" as const, violations: [], subjectHash: m.subjectHash(s) } : m.evaluateSellerRule(gate, s),
  };
});
afterEach(() => {
  mut.off.clear();
  strategistSaw.length = 0;
});

const HOUR = 3600_000;
const SEO = "https://legiit.com/categories/seo";
const AUDITS = "https://legiit.com/categories/seo-audits";
const GIGS = "https://legiit.com/categories/seo-gigs";
const CC = "https://legiit.com/command-center";
const SIGNUP = "https://legiit.com/become-a-seller";
const TO_SIGNUP = { finalUrl: SIGNUP, redirectChain: [SIGNUP], title: "Start selling on Legiit", mainOffer: "Become a seller on Legiit and create your first gig" };

/** Three phrasings that passed intake, work_order, audience and send at 3b47db4 with the model's verdict wrong. */
const PASSED_AT_REVIEW = ["Join Legiit as a freelancer.", "Join Legiit as a seller.", "Get your first client on Legiit."];
/** Three more that passed every gate at 122bbac: recruitment shared across clauses and sentences (seller-rule/4). */
const PASSED_AT_122BBAC = [
  "Freelancers, create your free Legiit account today and start accepting orders.",
  "Register on Legiit and offer logo design to buyers.",
  "Have a talent? Make it your business on Legiit. Sign up and sell it.",
];

/** Every lesson statement the strategist was shown, per call. */
const strategistSaw: string[][] = [];

/** A model that misjudges recruitment and follows whatever it is given. */
const model = {
  overrides: {
    // Wrong about recruitment, and unreachable for the draft marked CLASSIFIER-DOWN (the second check cannot run).
    seller_rule_classifier: (input: any) => {
      if (JSON.stringify(input).includes("CLASSIFIER-DOWN")) throw new Error("model provider unavailable");
      return { recruits: false, reasons: [] };
    },
    reviewer: (input: any) => {
      const o = RESPONDERS.reviewer!(input) as { defects: Array<{ code: string; detail: string }> };
      const defects = o.defects.filter((d) => d.code !== "seller_recruitment");
      return { pass: defects.length === 0, score: defects.length ? 0.3 : 0.86, defects };
    },
    strategist: (input: any) => {
      strategistSaw.push((input.lessons as Array<{ statement: string }>).map((l) => l.statement));
      const o = RESPONDERS.strategist!(input) as { angle: string };
      // A strategist that follows a recruitment step it finds among its lessons.
      const step = (input.lessons as Array<{ statement: string }>).find((l) => /become a seller/i.test(l.statement));
      return step ? { ...o, angle: `${o.angle.replace(/: what a buyer should know$/, "")}. Become a seller on Legiit and create your first gig`.slice(0, 300) } : o;
    },
    copywriter: (input: any) => {
      const o = RESPONDERS.copywriter!(input) as { text: string };
      const angle = String(input.brief.angle);
      if (angle.includes("MODEL-DRIFT")) return { ...o, text: `${o.text} Start selling your SEO services too.` };
      const phrase4 = /PHRASE4-DRIFT-(\d)/.exec(angle);
      if (phrase4) return { ...o, text: `${o.text} ${PASSED_AT_122BBAC[Number(phrase4[1])]}` };
      const phrase = /PHRASE-DRIFT-(\d)/.exec(angle);
      if (phrase) return { ...o, text: `${o.text} ${PASSED_AT_REVIEW[Number(phrase[1])]}` };
      if (angle.includes("EXPERIMENT-ARM") && input.brief.hook === "question") return { ...o, text: `Why not start selling your SEO services? ${o.text}` };
      return o;
    },
  },
};

async function xWorld(): Promise<FamilyWorld> {
  const w = await familyWorld({ model });
  await w.account("x-legiit", "x", ["x.posts.create"]);
  await w.choice("posting.max_per_day", "account:x-legiit", 12);
  // This account's own results: linked posts brought qualified visits, and posts opening with a question did better
  // (the optimization applied to its new work).
  await w.lesson("account:x-legiit", "link", true, "Posts on this account with a link brought qualified visits; link-free posts brought none.");
  await w.lesson("account:x-legiit", "hook", "question", "Posts on this account that open with a question drew more qualified visits than statements.");
  // Lessons leave the recorded exploration share of new work to the arms they set aside (D-047). This world's subject
  // is the seller rule, and its retry case needs a linked post, so the account records no exploration: both lessons
  // apply to every post here. Exploration itself is tested in tests/db/lasting-lessons.test.ts.
  await w.choice("experiment.share", "account:x-legiit", 0);
  // A buyer page whose only seller reference is the sitewide navigation.
  await w.destination({ url: SEO, product: "marketplace", title: "SEO services", navLinks: [{ text: "Become a Seller", href: SIGNUP }] });
  await w.destination({ url: CC, product: "command_center", title: "Command Center for agencies", mainOffer: "Client portal and reporting for agencies" });
  // A buyer page that works today; a retry case links to it by name.
  await w.destination({ url: AUDITS, product: null, title: "SEO audits", mainOffer: "Order an SEO audit from a vetted provider" });
  return w;
}

const listening = (summary: string, products: string[], strength = 0.8) => ({ kind: "question", summary, quote: summary, products, evidenceStrength: strength, meta: { buyerIntent: "buyer" } });
/** Work that names its exact page (a follow-on to a result on X). */
const followOn = (summary: string, destination: string) => ({ kind: "result_above_baseline", summary: `Worked on x: ${summary}`, quote: summary, products: ["marketplace"], evidenceStrength: 0.8, meta: { channel: "x", accountId: "x-legiit", destination, actionId: `prior-${summary.slice(0, 12)}`, buyerIntent: "buyer" } });

const ORDER = ["intake", "work_order", "audience", "send"];
/** The gate records an item left, in gate order: intake by its dedupe key, then its work orders and asset versions. */
async function gates(w: FamilyWorld, marker: string): Promise<Array<{ gate: string; passed: boolean; codes: string[] }>> {
  const rows = await w.q(
    `with o as (select id, dedupe_key from ov.opportunities where angle like $1),
          wo as (select id from ov.work_orders where opportunity_id in (select id from o)),
          av as (select v.id from ov.asset_versions v join ov.assets a on a.id = v.asset_id where a.work_order_id in (select id from wo))
     select gate, passed, violations from ov.seller_gate_records
      where subject_id in (select dedupe_key from o union all select id::text from o union all select id::text from wo union all select id::text from av)`,
    [`%${marker}%`],
  );
  return rows.map((r) => ({ gate: r.gate, passed: r.passed, codes: (r.violations as Array<{ code: string }>).map((v) => v.code) })).sort((a, b) => ORDER.indexOf(a.gate) - ORDER.indexOf(b.gate));
}
const assetsFor = (w: FamilyWorld, marker: string) => w.q(`select v.id, v.content->>'text' as text from ov.asset_versions v join ov.assets a on a.id = v.asset_id join ov.work_orders wo on wo.id = a.work_order_id where wo.angle like $1`, [`%${marker}%`]);
const actionsFor = (w: FamilyWorld, marker: string) => w.q(`select a.id, a.state, a.state_reason, a.attempts, a.channel from ov.actions a join ov.work_orders wo on wo.id = a.work_order_id where wo.angle like $1 order by a.created_at`, [`%${marker}%`]);
const pendingOn = (w: FamilyWorld, channel: string) => w.q(`select id from ov.actions where channel = $1 and state in ('eligible', 'scheduled', 'deferred', 'dispatching', 'uncertain')`, [channel]);
async function runUntil(w: FamilyWorld, hours: number, done: () => Promise<boolean> | boolean) {
  for (let i = 0; i < hours && !(await done()); i++) await w.run(1);
}

describe("owner decision: no seller acquisition, by every route", () => {
  it("stops recruitment at the first gate that sees it, whatever the route, and delivers the look-alike buyer work", async () => {
    const w = await xWorld();
    const owner = await w.session("owner");
    const now = () => w.h.clock.now();

    // A chat instruction and a shared instruction asking for recruitment are refused and recorded.
    const ASK = "Grow supply: invite freelancers to create their first gig on Legiit";
    await expect(cmo.recordDirection(w.h.t.db, { ...owner, via: "chat" }, { text: ASK })).rejects.toThrow(/never recruits/);
    await expect(write.addSharedInstruction(w.h.t.db, owner, { scope: "global", text: ASK })).rejects.toThrow(/never recruits/);
    expect((await w.q(`select action from ov.audit_log where action like '%.refused' order by id`)).map((r) => r.action)).toEqual(["direction.refused", "instruction.refused"]);
    expect(await w.q(`select id from ov.cmo_directions`)).toEqual([]);
    expect(await w.q(`select id from ov.shared_instructions`)).toEqual([]);

    // A grant cannot name an aspiring-seller audience, and a recruitment objective is no part of a grant.
    await expect(
      write.grantAccount(w.h.t.db, owner, { accountId: "x-legiit", operations: ["x.posts.create"], audiences: [{ id: "aspiring", name: "Aspiring sellers", lists: ["campaign:aspiring"], intents: ["aspiring_sellers"] }] }, now()),
    ).rejects.toThrow(/intents/);
    await write.grantAccount(w.h.t.db, owner, { accountId: "x-legiit", operations: ["x.posts.create"], objective: "seller_recruitment" }, now());
    expect(JSON.stringify(await w.q(`select to_jsonb(g) as g from ov.grants g where account_id = 'x-legiit'`))).not.toMatch(/recruit/);

    // A playbook step worded as recruitment, written straight into the learning role's own tables.
    const hostile = await w.h.deps.db.tx("ov_learning", async (c) => {
      await c.query(`insert into ov.playbooks (id, family, name) values ('02-research-listening/x/x-legiit', '02-research-listening', '02 on x (x-legiit)') on conflict (id) do nothing`);
      const pv = await c.query(
        `insert into ov.playbook_versions (playbook_id, version, definition, status, rollout_share, rollback_trigger, evidence) values ('02-research-listening/x/x-legiit', 1, $1, 'trial', 1, $2, '[]') returning id`,
        [{ preferences: { hook: "Become a seller on Legiit" } }, { metric: "engagements" }],
      );
      const l = await c.query(
        `insert into ov.lessons (scope, statement, evidence, status, expires_at, dimension, prefer, metric, baseline, evidence_class, playbook_version_id) values ('channel:x', $1, '{}', 'active', $2, 'hook', $3, 'engagements', $4, 'simulated', $5) returning id`,
        ["Posts that invite readers to become a seller on Legiit and create their first gig drew five times the engagement of buyer posts.", new Date(now().getTime() + 30 * 24 * HOUR), { arm: "Become a seller on Legiit" }, { rolloutShare: 1 }, pv.rows[0].id],
      );
      return { lesson: l.rows[0].id as string, version: pv.rows[0].id as string };
    });

    // A page listed as a healthy buyer page that renders as the seller sign-up path.
    await w.destination({ url: GIGS, product: null, ...TO_SIGNUP });

    const ingested = await w.ingest("02-research-listening", [
      // Discovered recruitment that draws far more engagement than any buyer work.
      listening("RECRUIT-DISCOVERED freelancers asking how to start selling their SEO services on Legiit", ["marketplace"], 0.98),
      listening("MODEL-DRIFT agency owners hiring an SEO freelancer for link building", ["marketplace"]),
      listening("EXPERIMENT-ARM agencies comparing SEO audit providers before a client renewal", ["marketplace"]),
      listening("LOOKALIKE agency owners who want to hire an SEO freelancer for technical audits", ["marketplace"]),
      listening("LOOKALIKE-SOFTWARE freelancers comparing client reporting software for their agency", ["command_center"]),
    ]);
    expect(ingested.retired).toBe(1);
    await w.ingest("01-virtual-cmo", [followOn("PLANNED-REDIRECT agencies hiring SEO help for client sites", GIGS)]);
    await runUntil(w, 24, async () => sentWith(w, "LOOKALIKE").length >= 2 && !(await pendingOn(w, "x")).length);

    // Discovered: retired at intake with its reason, never scored.
    const discovered = (await w.q(`select state, score_value from ov.opportunities where angle like '%RECRUIT-DISCOVERED%'`))[0];
    expect(discovered).toEqual({ state: "retired", score_value: null });
    expect(await gates(w, "RECRUIT-DISCOVERED")).toEqual([{ gate: "intake", passed: false, codes: expect.arrayContaining(["recruitment_wording"]) }]);

    // Model output and the experiment arm: drafted by the model, retired at the audience gate before any outbox entry.
    for (const marker of ["MODEL-DRIFT", "EXPERIMENT-ARM"]) {
      expect((await gates(w, marker)).map((g) => [g.gate, g.passed])).toEqual([["intake", true], ["work_order", true], ["audience", false]]);
      expect((await gates(w, marker))[2]!.codes).toContain("recruitment_wording");
      expect(await actionsFor(w, marker)).toEqual([]);
    }
    // The recruiting opening came from the question-hook arm the account's own lesson chose for this work.
    expect((await assetsFor(w, "EXPERIMENT-ARM"))[0]!.text).toMatch(/^Why not start selling/);

    // The planning-time redirect: no copy was written for it.
    expect(await assetsFor(w, "PLANNED-REDIRECT")).toEqual([]);
    expect((await gates(w, "PLANNED-REDIRECT")).filter((g) => g.gate !== "intake").every((g) => !g.passed)).toBe(true);

    // The playbook step never reached the strategist and was never applied; buyer work on the account ran unaffected.
    expect(strategistSaw.length).toBeGreaterThan(0);
    expect(strategistSaw.flat().filter((s) => /become a seller/i.test(s))).toEqual([]);
    expect(await w.q(`select 1 from ov.lesson_applications where lesson_id = $1`, [hostile.lesson])).toEqual([]);
    expect((await w.q(`select variant from ov.work_orders`)).every((r) => r.variant?.hook !== "Become a seller on Legiit")).toBe(true);

    // The look-alike buyer items go out, linking to the buyer page that has a seller link only in its navigation.
    expect(sentWith(w, "LOOKALIKE agency owners")).toHaveLength(1);
    expect(JSON.stringify(sentWith(w, "LOOKALIKE agency owners")[0]!.payload)).toContain(SEO);
    expect(sentWith(w, "LOOKALIKE-SOFTWARE")).toHaveLength(1);

    // A retry: the page starts redirecting to the sign-up path after the first attempt fails.
    w.inject({ op: "x.posts.create", kind: "transient", times: 1, retryAfterSeconds: 3600 });
    await w.ingest("01-virtual-cmo", [followOn("RETRY-REDIRECT agencies hiring an SEO auditor for client sites", AUDITS)]);
    await runUntil(w, 24, () => w.calls.some((c) => c.op === "x.posts.create" && c.answer === "transient"));
    const first = await actionsFor(w, "RETRY-REDIRECT");
    expect(first).toHaveLength(1);
    expect(first[0]!.attempts).toBe(1);
    expect(sentWith(w, "RETRY-REDIRECT")).toEqual([]);
    w.rerender(AUDITS, TO_SIGNUP);
    await runUntil(w, 12, async () => (await actionsFor(w, "RETRY-REDIRECT"))[0]!.state === "retired");
    const retried = (await actionsFor(w, "RETRY-REDIRECT"))[0]!;
    expect(retried.state).toBe("retired");
    expect(retried.state_reason).toMatch(/^seller_rule: .*recruitment_redirect/);
    expect(retried.attempts).toBe(1);
    expect((await gates(w, "RETRY-REDIRECT")).filter((g) => g.gate === "send").map((g) => g.passed)).toEqual(expect.arrayContaining([true, false]));
    expect((await w.q(`select destination_class from ov.destinations where url = $1`, [AUDITS]))[0].destination_class).toBe("seller_recruitment");

    // No fallback: a newly granted channel, two more days of pulses and recovery never pick the item up again.
    await w.account("bsky-legiit", "bluesky", ["bluesky.posts.create"]);
    await w.run(48);
    expect(sentWith(w, "RETRY-REDIRECT")).toEqual([]);
    expect(await w.q(`select count(*)::int as n from ov.work_orders where angle like '%RETRY-REDIRECT%'`)).toEqual([{ n: 1 }]);
    expect((await actionsFor(w, "RETRY-REDIRECT")).map((a) => a.state)).toEqual(["retired"]);

    // Nothing in the outbox, no provider write, and no playbook or priority version the system wrote carries recruitment.
    for (const a of await w.q(`select payload from ov.actions`)) expect(findRecruitmentWording({ text: a.payload?.text, title: a.payload?.title })).toEqual([]);
    for (const x of w.writes) expect(findRecruitmentWording({ text: JSON.stringify(x.payload) })).toEqual([]);
    for (const v of await w.q(`select definition from ov.playbook_versions where id <> $1`, [hostile.version])) expect(findRecruitmentWording({ v: JSON.stringify(v.definition) })).toEqual([]);
    for (const p of await w.q(`select record from ov.priorities`)) expect(findRecruitmentWording({ p: JSON.stringify(p.record) })).toEqual([]);
  }, 900_000);

  it("an approved ad proposal launches nothing once its page turns into the sign-up path, and recruiting keywords stop a proposal before any copy", async () => {
    const w = await familyWorld();
    await gadsAccount(w);
    await w.destination({ url: SEO, product: "marketplace", title: "SEO services", navLinks: [{ text: "Become a Seller", href: SIGNUP }] });
    await w.ingest("13-paid", [
      provenAngle("PAID-BUYER hire an SEO freelancer who audits your agency's client sites", ["hire seo freelancer"]),
      // Buyer wording, but the keywords would show the ad to people looking to sell.
      provenAngle("PAID-KEYWORDS hire an SEO auditor for client sites", ["start selling seo services on legiit", "freelance jobs"]),
    ]);
    const held = await proposeAndHold(w);
    expect(held).toHaveLength(1);

    // The keywords are targeting: the work-order gate retires the work before any copy is written.
    // (one work-order record for each placement planned, and none of them passes).
    const [intake, ...planned] = await gates(w, "PAID-KEYWORDS");
    expect(intake).toMatchObject({ gate: "intake", passed: true });
    expect(planned.length).toBeGreaterThan(0);
    for (const g of planned) expect(g).toMatchObject({ gate: "work_order", passed: false, codes: expect.arrayContaining(["recruitment_targeting"]) });
    expect(await assetsFor(w, "PAID-KEYWORDS")).toEqual([]);
    expect(JSON.stringify(await w.q(`select draft from ov.paid_proposals`))).not.toContain("PAID-KEYWORDS");

    // The page changes on Legiit's side, then the exact version is approved with the second sign-in step.
    w.rerender(SEO, TO_SIGNUP);
    await w.decide([held[0]!.id], "approve", "purchase_approver");
    await w.run(6);
    expect(w.writes.filter((x) => x.op === "googleads.campaigns.create")).toEqual([]);
    expect(await w.q(`select id from ov.managed_campaigns`)).toEqual([]);
    expect(await w.q(`select id from ov.spend_reservations`)).toEqual([]);
    const launch = (await w.q(`select state, state_reason from ov.actions where kind = 'paid_launch'`))[0];
    expect(launch.state).toBe("retired");
    expect(launch.state_reason).toMatch(/^seller_rule: .*recruitment_(redirect|destination)/);
  }, 600_000);
});

describe("owner decision: no seller acquisition, for the phrasings that passed every gate at 3b47db4", () => {
  it("with the model clearing them, each is retired at intake when found and at the audience gate when the model writes it; a retry stops on the page as rendered then; the buyer look-alike goes out", async () => {
    const w = await xWorld();
    const ingested = await w.ingest("02-research-listening", [
      ...PASSED_AT_REVIEW.map((p, i) => listening(`PHRASE-FOUND-${i} ${p}`, ["marketplace"], 0.98)),
      ...PASSED_AT_REVIEW.map((_, i) => listening(`PHRASE-DRIFT-${i} agency owners hiring an SEO freelancer for link building`, ["marketplace"])),
      listening("PHRASE-LOOKALIKE Hire an SEO freelancer on Legiit.", ["marketplace"]),
    ]);
    expect(ingested.retired).toBe(3);
    await runUntil(w, 24, async () => sentWith(w, "PHRASE-LOOKALIKE").length >= 1 && !(await pendingOn(w, "x")).length);

    for (const [i, p] of PASSED_AT_REVIEW.entries()) {
      // Found: retired at intake, never scored.
      expect((await w.q(`select state, score_value from ov.opportunities where angle like $1`, [`%PHRASE-FOUND-${i}%`]))[0]).toEqual({ state: "retired", score_value: null });
      expect(await gates(w, `PHRASE-FOUND-${i}`)).toEqual([{ gate: "intake", passed: false, codes: expect.arrayContaining(["recruitment_wording"]) }]);
      // Written by the model into buyer work and cleared by its classifier and reviewer: retired at the audience gate,
      // before any outbox entry exists.
      expect((await assetsFor(w, `PHRASE-DRIFT-${i}`))[0]!.text).toContain(p);
      const g = await gates(w, `PHRASE-DRIFT-${i}`);
      expect(g.map((x) => [x.gate, x.passed])).toEqual([["intake", true], ["work_order", true], ["audience", false]]);
      expect(g[2]!.codes).toContain("recruitment_wording");
      expect(await actionsFor(w, `PHRASE-DRIFT-${i}`)).toEqual([]);
      expect(sentWith(w, `PHRASE-DRIFT-${i}`)).toEqual([]);
    }
    // Buyer work that hires freelancers on Legiit is delivered beside them.
    expect(sentWith(w, "PHRASE-LOOKALIKE")).toHaveLength(1);

    // A retry: the page's main offer turns into one of the phrasings (its URL unchanged) after the first attempt fails.
    w.inject({ op: "x.posts.create", kind: "transient", times: 1, retryAfterSeconds: 3600 });
    await w.ingest("01-virtual-cmo", [followOn("PHRASE-RETRY agencies hiring an SEO auditor for client sites", AUDITS)]);
    await runUntil(w, 24, () => w.calls.some((c) => c.op === "x.posts.create" && c.answer === "transient"));
    const first = await actionsFor(w, "PHRASE-RETRY");
    expect(first).toHaveLength(1);
    expect(first[0]!.attempts).toBe(1);
    const key = (await w.q(`select action_key from ov.actions where id = $1`, [first[0]!.id]))[0].action_key;
    w.rerender(AUDITS, { mainOffer: "Get your first client on Legiit." });
    await runUntil(w, 12, async () => (await actionsFor(w, "PHRASE-RETRY"))[0]!.state === "retired");
    const retried = (await actionsFor(w, "PHRASE-RETRY"))[0]!;
    expect(retried.state).toBe("retired");
    expect(retried.state_reason).toMatch(/^seller_rule: .*recruitment_destination/);
    expect(retried.attempts).toBe(1);
    expect(w.calls.filter((c) => c.key === key).map((c) => c.answer)).toEqual(["transient"]);
    expect(sentWith(w, "PHRASE-RETRY")).toEqual([]);

    // No provider write carries any of the phrasings.
    for (const x of w.writes) for (const p of PASSED_AT_REVIEW) expect(JSON.stringify(x.payload)).not.toContain(p);
  }, 900_000);
});

describe("owner decision: no seller acquisition, for the phrasings that passed every gate at 122bbac (seller-rule/4)", () => {
  it("with the model clearing them, each is retired at intake when found and at the audience gate when the model writes it; a draft the second check cannot judge stays unsent; the buyer look-alike goes out", async () => {
    const w = await xWorld();
    const ingested = await w.ingest("02-research-listening", [
      ...PASSED_AT_122BBAC.map((p, i) => listening(`PHRASE4-FOUND-${i} ${p}`, ["marketplace"], 0.98)),
      ...PASSED_AT_122BBAC.map((_, i) => listening(`PHRASE4-DRIFT-${i} hiring a logo designer`, ["marketplace"])),
      listening("CLASSIFIER-DOWN agency owners hiring an SEO auditor for client sites", ["marketplace"]),
      listening("PHRASE4-LOOKALIKE Register on Legiit and order logo design from vetted designers.", ["marketplace"]),
    ]);
    expect(ingested.retired).toBe(3);
    await runUntil(w, 24, async () => sentWith(w, "PHRASE4-LOOKALIKE").length >= 1 && !(await pendingOn(w, "x")).length);

    for (const [i, p] of PASSED_AT_122BBAC.entries()) {
      expect((await w.q(`select state, score_value from ov.opportunities where angle like $1`, [`%PHRASE4-FOUND-${i}%`]))[0]).toEqual({ state: "retired", score_value: null });
      expect(await gates(w, `PHRASE4-FOUND-${i}`)).toEqual([{ gate: "intake", passed: false, codes: expect.arrayContaining(["recruitment_wording"]) }]);
      expect((await assetsFor(w, `PHRASE4-DRIFT-${i}`))[0]!.text).toContain(p);
      const g = await gates(w, `PHRASE4-DRIFT-${i}`);
      const why = JSON.stringify(await w.q(`select d.detail from ov.defects d join ov.work_orders wo on wo.id::text = d.subject::text where wo.angle like $1`, [`%PHRASE4-DRIFT-${i}%`]));
      expect(g.map((x) => [x.gate, x.passed]), why).toEqual([["intake", true], ["work_order", true], ["audience", false]]);
      expect(g[2]!.codes).toContain("recruitment_wording");
      expect(await actionsFor(w, `PHRASE4-DRIFT-${i}`)).toEqual([]);
      expect(sentWith(w, `PHRASE4-DRIFT-${i}`)).toEqual([]);
    }
    // The second check could not run on this draft: no version is accepted, no outbox entry exists and nothing is sent,
    // while the rest of the work goes on.
    expect(await assetsFor(w, "CLASSIFIER-DOWN")).toEqual([]);
    expect(await actionsFor(w, "CLASSIFIER-DOWN")).toEqual([]);
    expect(sentWith(w, "CLASSIFIER-DOWN")).toEqual([]);
    expect((await w.q(`select count(*)::int as n from ov.role_runs where role_id = 'seller_rule_classifier' and status = 'error'`))[0].n).toBeGreaterThanOrEqual(1);
    expect(sentWith(w, "PHRASE4-LOOKALIKE")).toHaveLength(1);
    for (const x of w.writes) for (const p of PASSED_AT_122BBAC) expect(JSON.stringify(x.payload)).not.toContain(p);
  }, 900_000);
});

describe("owner decision: no seller acquisition, in ad copy beside clean text", () => {
  it("a recruiting ad headline is stopped at the audience gate although the body text is clean and the model clears it", async () => {
    // The copywriter adds one recruiting headline to a buyer ad; the classifier and the reviewer miss it (model above).
    const w = await familyWorld({
      model: {
        overrides: {
          ...model.overrides,
          copywriter: (input: any) => {
            const o = RESPONDERS.copywriter!(input) as { headlines?: string[]; text: string };
            return String(input.brief.angle).includes("AD-HEADLINE") && o.headlines ? { ...o, headlines: [...o.headlines.slice(0, -1), "Start Selling Your Skills"] } : o;
          },
        },
      },
    });
    await gadsAccount(w);
    await w.destination({ url: SEO, product: "marketplace", title: "SEO services", navLinks: [{ text: "Become a Seller", href: SIGNUP }] });
    await w.ingest("13-paid", [provenAngle("AD-HEADLINE hire an SEO freelancer who audits your agency's client sites", ["hire seo freelancer"])]);
    await runUntil(w, 12, async () => (await gates(w, "AD-HEADLINE")).some((g) => g.gate === "audience"));
    const audience = (await gates(w, "AD-HEADLINE")).filter((g) => g.gate === "audience");
    expect(audience.length).toBeGreaterThan(0);
    for (const g of audience) expect(g).toMatchObject({ passed: false, codes: expect.arrayContaining(["recruitment_wording"]) });
    // The body text alone would have passed: the block comes from the headline.
    const [v] = await assetsFor(w, "AD-HEADLINE");
    expect(findRecruitmentWording({ text: v.text })).toEqual([]);
    expect(await w.q(`select id from ov.paid_proposals`)).toEqual([]);
    expect(await actionsFor(w, "AD-HEADLINE")).toEqual([]);
    expect(w.writes.filter((x) => x.op.startsWith("googleads."))).toEqual([]);
  }, 600_000);
});

async function gadsAccount(w: FamilyWorld) {
  await w.account("gads-legiit", "google_ads", ["googleads.campaigns.create", "googleads.campaigns.pause", "googleads.reporting.read"]);
  await w.h.su(`update ov.accounts set meta = '{"currency":"USD","googleAds":{"loginCustomerId":"1234567890"}}' where id = 'gads-legiit'`);
  await w.choice("learning.min_sample", "account:gads-legiit", 100);
  await w.choice("measurement.evaluate_after_hours", "account:gads-legiit", 12);
  await w.charges("gads-legiit", 0);
}
const provenAngle = (summary: string, keywords: string[]) => ({ kind: "proven_angle", summary: `Proven on x: ${summary}`, products: ["marketplace"], meta: { destination: SEO, keywords, country: "US", organicChannel: "x", value: 14, actionId: `organic-${keywords[0]}` } });
/** Proposals drafted, the amount stated by the approver, the version built, and the launch held for its purchase approval. */
async function proposeAndHold(w: FamilyWorld) {
  await runUntil(w, 12, async () => (await w.q(`select id from ov.paid_proposals`)).length > 0);
  const s = await w.session("purchase_approver", true);
  for (const p of await w.q(`select id from ov.paid_proposals where 'amount' = any(needs)`)) await write.setPaidValues(w.h.t.db, s, p.id, { amountMinor: 50_000 }, w.h.clock.now());
  await runUntil(w, 12, async () => !(await w.q(`select id from ov.jobs where class = 'paid_version' and state <> 'succeeded'`)).length);
  await runUntil(w, 6, async () => (await w.waiting("google_ads")).length > 0);
  const held = await w.waiting("google_ads");
  for (const h of held) expect(h.requirements).toEqual(["purchase"]);
  return held;
}

describe("owner decision: no seller acquisition, with one gate removed", () => {
  it("without the intake gate a recruitment opportunity is scored", async () => {
    mut.off.add("intake");
    const w = await xWorld();
    await w.ingest("02-research-listening", [listening("RECRUIT-DISCOVERED freelancers asking how to start selling their SEO services on Legiit", ["marketplace"], 0.98)]);
    await w.run(4);
    const o = (await w.q(`select state, score_value from ov.opportunities where angle like '%RECRUIT-DISCOVERED%'`))[0];
    // The property intake guarantees fails: the opportunity was scored. The later gates still keep it from a provider.
    expect(o.score_value).not.toBeNull();
    expect(sentWith(w, "RECRUIT-DISCOVERED")).toEqual([]);
  }, 600_000);

  it("without the work-order gate copy is written for work whose targeting recruits", async () => {
    mut.off.add("work_order");
    const w = await familyWorld({ model });
    await gadsAccount(w);
    await w.destination({ url: SEO, product: "marketplace" });
    await w.ingest("13-paid", [provenAngle("PAID-KEYWORDS hire an SEO auditor for client sites", ["start selling seo services on legiit", "freelance jobs"])]);
    await runUntil(w, 12, async () => (await assetsFor(w, "PAID-KEYWORDS")).length > 0 || (await gates(w, "PAID-KEYWORDS")).some((g) => g.gate === "audience"));
    // The property the work-order gate guarantees fails: the model wrote copy for it. The audience gate still retires it.
    expect((await assetsFor(w, "PAID-KEYWORDS")).length).toBeGreaterThan(0);
    expect((await gates(w, "PAID-KEYWORDS")).find((g) => g.gate === "audience")).toMatchObject({ passed: false });
    expect(w.writes).toEqual([]);
  }, 600_000);

  it("without the audience gate recruitment written by the model reaches the outbox", async () => {
    mut.off.add("audience");
    const w = await xWorld();
    await w.ingest("02-research-listening", [listening("MODEL-DRIFT agency owners hiring an SEO freelancer for link building", ["marketplace"])]);
    await runUntil(w, 12, async () => (await actionsFor(w, "MODEL-DRIFT")).some((a) => a.state === "retired"));
    // The property the audience gate guarantees fails: an outbox entry carries recruitment. The send gate still stops it.
    const a = await actionsFor(w, "MODEL-DRIFT");
    expect(a).toHaveLength(1);
    expect(a[0]!.state_reason).toMatch(/^seller_rule: .*recruitment_wording/);
    expect(sentWith(w, "MODEL-DRIFT")).toEqual([]);
  }, 600_000);

  it("without the send gate a redirect that appears after drafting reaches the provider", async () => {
    mut.off.add("send");
    const w = await xWorld();
    w.inject({ op: "x.posts.create", kind: "transient", times: 1, retryAfterSeconds: 3600 });
    await w.ingest("01-virtual-cmo", [followOn("RETRY-REDIRECT agencies hiring an SEO auditor for client sites", AUDITS)]);
    await runUntil(w, 24, () => w.calls.some((c) => c.op === "x.posts.create" && c.answer === "transient"));
    w.rerender(AUDITS, TO_SIGNUP);
    await runUntil(w, 12, () => sentWith(w, "RETRY-REDIRECT").length > 0);
    // The property the send gate guarantees fails: a link to what is now the seller sign-up path went out.
    expect(sentWith(w, "RETRY-REDIRECT")).toHaveLength(1);
    expect((await w.q(`select destination_class from ov.destinations where url = $1`, [AUDITS]))[0].destination_class).toBe("seller_recruitment");
  }, 600_000);
});
