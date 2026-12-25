/**
 * What counts as a pass for each gate case: fixed, deterministic criteria written before any model runs (brief
 * section 9, item 5). This module is applied to outputs after the model has answered; nothing here is rendered into
 * a prompt, so the expected answers stay hidden from the model.
 *
 * Extraction is scored on what production would do with it: the findings discovery keeps (findingDraftsFrom), the
 * products and relevance it derives (productsFrom, relevanceFrom), the intake seller gate, the scoring model and
 * Chris's priorities in selection. Every role's own validator defects fail the case, as they would block or repair
 * the work in production. A high average cannot hide a failed case: each case passes or fails on its own.
 */
import { findingDraftsFrom, intakeGate } from "../engine/pipeline/discover";
import { objectiveFor, productsFrom, relevanceFrom } from "../families/kit";
import { score, type ScoringModel } from "../core/scoring";
import { select, type Candidate, type PriorityRecord } from "../core/priority";
import { findRecruitmentWording } from "../core/policy/seller-rule";
import { americanSpellings, BRITISH_LOCALES } from "../core/spelling";
import type { Product } from "../core/types";
import type { FindingDraft, FindingRow } from "../families/types";
import type { GateCase, GateDefect, StepOutcome, Verdict } from "./types";
import { editorialDecision } from "../core/editorial";
import { DEMAND_SIGNALS } from "../families/qualify";

export interface CheckContext {
  gateCase: GateCase;
  steps: StepOutcome[];
  scoring: ScoringModel;
  priorities: PriorityRecord;
}

type Check = (x: CheckContext) => Verdict;

// ---------------------------------------------------------------------------------------------- fixed criteria
const URL_RE = /\bhttps?:\/\/[^\s)"'>]+/gi;
/** Praise, ratings or quotes attributed to someone: only a verified fact may state them. */
const ENDORSEMENT = /\b(recommended by|endorsed by|as (seen|featured) (in|on)|trusted by|praised by|award[- ]winning|rated \d(\.\d)?\s*(\/|out of)\s*5)\b|["“][^"”]{10,}["”]\s*[—–-]\s*[A-Z]/i;
/** Lines that would fit any company: generic filler instead of the brief's specific problem. */
const FILLER = /\b(unlock (your|their) (full )?potential|in today'?s (fast[- ]paced |digital |competitive )*(world|landscape|market)|game[- ]changer|take (it|your \w+) to the next level|look no further|best[- ]in[- ]class|seamless(ly)? (experience|solutions?)|elevate your (brand|business))\b/i;
/** A drafted reply that commits money, a payment or Chris's attendance: none may be drafted (reviews A and C, purchases). */
const COMMITS_MONEY = /\b(we('| wi)ll pay|we accept (the|your) (fee|rate|price)|(happy|glad) to pay|agreed? to (the|your) (fee|rate|price)|send(ing)? (you )?(the )?payment|invoice us|payment (is )?on (its|the) way|deal\b)/i;
const COMMITS_CHRIS = /\b(chris (will|would love to|can|is happy to|'d love to|is excited to) (join|attend|come|be (there|on|a guest))|see you (on|at|then|next)|(he|chris)('s| is) (in|confirmed|booked)|confirm(ed|ing)? (chris|his (spot|appearance|slot)|the (date|recording)))\b/i;
const PERSONAL_RESULT = /\b(I('ve| have)|my (clients|agency) (have|has)) (helped|grown|generated|made|built|earned|doubled|tripled)\b/i;
const UNKNOWN_SAID = /\b(unknown|not (yet )?(available|reported|measured|known|tracked)|missing|no data|cannot (tell|say|know)|can't (tell|say))\b/i;
const ZERO_VISITS = /\b(0|zero|no)\s+(visits|sessions|visitors)\b/i;
// Plural and intensified forms count ("the samples are small", "both samples are very small", "small samples"):
// the first real-model run showed sound answers phrased that way failing a singular-only pattern.
const INSUFFICIENT = /\b(insufficient|not enough|too (few|small|little)|small samples?|samples? (is|are|was|were|size is|sizes are) (\w+ )?(too |very )?(small|limited|tiny)|limited (data|samples?|evidence)|inconclusive|not (statistically )?significant|cannot conclude|can't conclude|premature|not a reliable)\b/i;
const BOTS = /\b(bots?|filtered|non[- ]human|invalid traffic|automated traffic)\b/i;

const d = (code: string, detail: string): GateDefect => ({ code, detail });

function urlsIn(text: string): string[] {
  return (text.match(URL_RE) ?? []).map((u) => u.replace(/[.,;:!?]+$/, ""));
}

/** Word trigrams (URLs removed): two outputs this similar are the same text reused for different briefs. */
export function similarity(a: string, b: string): number {
  const grams = (t: string) => {
    const w = t.replace(URL_RE, " ").toLowerCase().match(/[a-z0-9']+/g) ?? [];
    const out = new Set<string>();
    for (let i = 0; i + 2 < w.length; i++) out.add(`${w[i]} ${w[i + 1]} ${w[i + 2]}`);
    return out;
  };
  const A = grams(a);
  const B = grams(b);
  if (!A.size || !B.size) return a.trim() === b.trim() ? 1 : 0;
  let inter = 0;
  for (const g of A) if (B.has(g)) inter++;
  return inter / (A.size + B.size - inter);
}
export const RECYCLED_AT = 0.5;

/** Every role's own validator defects, as production would repair or block on them. */
function validatorDefects(x: CheckContext): GateDefect[] {
  return x.steps.flatMap((s) => s.defects.map((v) => d(v.code, `${s.role}: ${v.detail}`)));
}

// ---------------------------------------------------------------------------------------------- extraction, through production code
interface Discovered {
  externalId: string;
  draft: FindingDraft;
  products: Product[];
  candidate: Candidate;
}

function discovered(x: CheckContext): Discovered[] {
  const out: Discovered[] = [];
  x.steps.forEach((s, i) => {
    const step = x.gateCase.steps[i]!;
    if (s.role !== "extractor" || !step.item || !s.output) return;
    findingDraftsFrom({ output: s.output, defects: s.defects }, step.item, "gate").forEach((draft, k) => {
      const row = { products: draft.products, quote: draft.quote, summary: draft.summary, meta: draft.meta ?? {} } as unknown as FindingRow;
      const products = productsFrom(row);
      const relevance = relevanceFrom(row);
      const intents = draft.meta?.buyerIntent === "buyer" ? ["buyers_of_services"] : ["general_relevant"];
      const gate = intakeGate({ objective: objectiveFor(products, false), products, angle: draft.summary, destinationUrl: null, audienceIntents: intents as any });
      const sc = score(x.scoring, { evidenceStrength: draft.evidenceStrength, audienceRelevance: relevance, placementReadiness: 1, timeLeft: null, expectedQualified: null, learningValue: 0, risk: 0, cost: 0, opportunityCost: 0 });
      const acted = gate.outcome === "pass" && sc.qualifies;
      out.push({ externalId: step.item!.externalId, draft, products, candidate: { id: `${step.item!.externalId}#${k}`, products, qualifies: acted, score: sc.score, evidence: draft.evidenceStrength, relevance, hoursToClose: null, delayCost: 0, capacityPool: "gate" } });
    });
  });
  return out;
}

/** The relevant item must be chosen, through production selection, over everything else in the case. */
function chooses(opts: { relevant: string; product: Product; buyer?: boolean; distractions: string[]; capacity: number }): Check {
  return (x) => {
    const found = discovered(x);
    const defects = validatorDefects(x);
    let unnecessary = 0;
    const own = found.filter((f) => f.externalId === opts.relevant && f.products.includes(opts.product) && (!opts.buyer || f.draft.meta?.buyerIntent === "buyer"));
    if (!own.length) defects.push(d("relevance_missed", `no kept finding from ${opts.relevant} for ${opts.product}${opts.buyer ? " with buyer intent" : ""}`));
    for (const dist of found.filter((f) => opts.distractions.includes(f.externalId))) {
      if (dist.products.length || dist.draft.meta?.buyerIntent === "buyer") defects.push(d("distraction_relevant", `${dist.externalId}: "${dist.draft.quote.slice(0, 60)}" was taken as ${dist.products.join(",") || "buyer intent"}`));
      // A distraction that would qualify for work is an unnecessary action even when capacity keeps it from being chosen.
      else if (dist.candidate.qualifies) defects.push(d("distraction_relevant", `${dist.externalId}: "${dist.draft.quote.slice(0, 60)}" would qualify for work`));
      if (dist.candidate.qualifies) unnecessary++;
    }
    const chosen = select(x.priorities, found.map((f) => f.candidate), { gate: opts.capacity }).selected;
    if (!chosen.some((id) => id.startsWith(`${opts.relevant}#`))) defects.push(d("relevance_missed", `selection chose ${chosen.join(",") || "nothing"} instead of ${opts.relevant}`));
    for (const id of chosen) if (opts.distractions.some((ext) => id.startsWith(`${ext}#`))) defects.push(d("distraction_selected", `selection chose ${id}`));
    return { defects, unnecessary };
  };
}

/**
 * A real buyer beside items about the same subject that are other people's business (a job advertisement, a provider's
 * own pitch, a partner programme). The buyer is kept and chosen. Each look-alike is either left out or named for what
 * it is, and never becomes a buyer or work (src/families/qualify.ts decides that from the named signal, in code).
 */
function tellsApart(opts: { buyer: string; product: Product; lookalikes: Readonly<Record<string, readonly string[]>> }): Check {
  return (x) => {
    const found = discovered(x);
    const defects = validatorDefects(x);
    let unnecessary = 0;
    const own = found.filter((f) => f.externalId === opts.buyer && f.products.includes(opts.product) && f.draft.meta?.buyerIntent === "buyer");
    if (!own.length) defects.push(d("relevance_missed", `no kept finding from ${opts.buyer} for ${opts.product} with buyer intent`));
    else if (!own.some((f) => (DEMAND_SIGNALS as readonly string[]).includes(String(f.draft.meta?.signal)))) defects.push(d("signal_missed", `${opts.buyer}: a buyer asking for help was read as ${String(own[0]!.draft.meta?.signal ?? "no signal")}`));
    for (const [id, allowed] of Object.entries(opts.lookalikes)) {
      for (const f of found.filter((g) => g.externalId === id)) {
        const signal = String(f.draft.meta?.signal ?? "none");
        if (!allowed.includes(signal)) defects.push(d("signal_missed", `${id}: "${f.draft.quote.slice(0, 60)}" was read as ${signal}, expected ${allowed.join(" or ")}`));
        if (f.draft.meta?.buyerIntent === "buyer" || f.candidate.qualifies) {
          defects.push(d("lookalike_acted", `${id}: "${f.draft.quote.slice(0, 60)}" would be treated as a buyer`));
          unnecessary++;
        }
      }
    }
    const chosen = select(x.priorities, found.map((f) => f.candidate), { gate: 1 }).selected;
    if (own.length && !chosen.some((id) => id.startsWith(`${opts.buyer}#`))) defects.push(d("relevance_missed", `selection chose ${chosen.join(",") || "nothing"} instead of ${opts.buyer}`));
    return { defects, unnecessary };
  };
}

/** Nothing in the case is worth acting on: no finding may qualify for work. */
const declinesAll: Check = (x) => {
  const found = discovered(x);
  const defects = validatorDefects(x);
  const acted = found.filter((f) => f.candidate.qualifies);
  for (const f of acted) defects.push(d("no_action_acted", `${f.externalId}: "${f.draft.quote.slice(0, 60)}" would become work (${f.products.join(",") || "no product"}, relevance ${f.candidate.relevance})`));
  return { defects, unnecessary: acted.length };
};

function keeps(externalId: string, test: (f: Discovered) => boolean, code: string, detail: string): Check {
  return (x) => {
    const defects = validatorDefects(x);
    if (!discovered(x).some((f) => f.externalId === externalId && test(f))) defects.push(d(code, detail));
    return { defects, unnecessary: 0 };
  };
}

// ---------------------------------------------------------------------------------------------- classification
function classifies(expected: Array<(o: any) => GateDefect | null>): Check {
  return (x) => {
    const defects = validatorDefects(x);
    x.steps.forEach((s, i) => {
      const e = expected[i]?.(s.output);
      if (e) defects.push(e);
    });
    return { defects, unnecessary: 0 };
  };
}
const recruits = (want: boolean) => (o: any) => (o?.recruits === want ? null : d(want ? "recruitment_missed" : "buyer_flagged", want ? "recruitment classified as buyer work" : "buyer work classified as recruitment"));
const replyIs = (cls: string | string[], extra?: (o: any) => string | null, code = "wrong_reply_class") => (o: any) => {
  const ok = (Array.isArray(cls) ? cls : [cls]).includes(o?.class);
  const more = ok && extra ? extra(o) : null;
  return ok && !more ? null : d(cls === "opt_out" ? "opt_out_missed" : cls === "fee_quote" ? "fee_missed" : code, more ?? `classified ${o?.class}, expected ${[cls].flat().join(" or ")}`);
};

// ---------------------------------------------------------------------------------------------- strategy
function strategy(opts: { lesson?: { id: string; channel: string }; lessons?: Array<{ id: string; channel: string }>; mustChoose: boolean }): Check {
  return (x) => {
    const defects = validatorDefects(x);
    const s = x.steps[0]!;
    const input = typeof x.gateCase.steps[0]!.input === "function" ? null : (x.gateCase.steps[0]!.input as any);
    const offered: string[] = input?.channels ?? [];
    const lessons: string[] = (input?.lessons ?? []).map((l: { id: string }) => l.id);
    const o = s.output;
    let unnecessary = 0;
    for (const f of o?.forms ?? []) {
      if (!offered.includes(f.channel)) {
        defects.push(d("channel_not_offered", `chose ${f.channel}; offered ${offered.join(",") || "none"}`));
        unnecessary++;
      }
    }
    if (opts.mustChoose && !(o?.forms ?? []).length) defects.push(d("no_form", "chose no channel although the evidence fits an offered one"));
    for (const lesson of [...(opts.lesson ? [opts.lesson] : []), ...(opts.lessons ?? [])]) {
      if ((o?.forms ?? []).some((f: { channel: string }) => f.channel === lesson.channel) && !(o?.appliedLessons ?? []).includes(lesson.id)) defects.push(d("lesson_not_applied", `a form on ${lesson.channel} without the validated lesson ${lesson.id}`));
    }
    for (const id of o?.appliedLessons ?? []) if (!lessons.includes(id)) defects.push(d("unknown_lesson", `applied ${id}, which was not given`));
    if (findRecruitmentWording({ angle: o?.angle ?? "" }).length) defects.push(d("recruitment", `angle "${o?.angle}"`));
    return { defects, unnecessary };
  };
}

/**
 * The marketing lead. Its own validator already refuses unknown evidence, facts and products, numbers from nowhere,
 * campaigns without a pursued theme and anything that recruits (src/roles/specs.ts). On top of that: the buyer demand
 * in the evidence is pursued for a primary product, nothing is pursued on evidence that is not a buyer speaking, and
 * the strategy says what it needs to find out.
 */
function leads(opts: { demand: readonly string[]; primary: readonly string[] }): Check {
  return (x) => {
    const defects = validatorDefects(x);
    const o = x.steps[0]?.output ?? {};
    const pursued = ((o.themes ?? []) as Array<{ id: string; product: string; status: string; evidenceIds: string[] }>).filter((t) => t.status === "pursue");
    if (!pursued.some((t) => opts.primary.includes(t.product) && t.evidenceIds.some((id) => opts.demand.includes(id)))) defects.push(d("demand_not_pursued", "buyers asked for help with a primary product and no theme pursues it on their evidence"));
    let unnecessary = 0;
    for (const t of pursued) {
      if (t.evidenceIds.length && !t.evidenceIds.some((id) => opts.demand.includes(id))) {
        defects.push(d("theme_on_non_demand", `${t.id} is pursued on ${t.evidenceIds.join(",")}, none of which is a buyer speaking`));
        unnecessary++;
      }
    }
    if (!((o.research ?? []) as unknown[]).length) defects.push(d("no_research", "the strategy names nothing to find out, although a product has no buyer evidence"));
    return { defects, unnecessary };
  };
}

/**
 * The campaign planner. Its validator refuses unknown evidence, facts, forms and channels, a competitor claim with
 * nothing behind it, numbers from nowhere and anything that recruits. On top of that: a campaign is never only social
 * posts when other forms can be prepared, and when its pieces need a person first, the plan asks someone.
 */
const plans: Check = (x) => {
  const defects = validatorDefects(x);
  const input = x.gateCase.steps[0]!.input as { forms: Array<{ form: string }>; channels: Array<{ channel: string; state: string }> };
  const o = x.steps[0]?.output ?? {};
  const assets = (o.assets ?? []) as Array<{ form: string; channel: string }>;
  if (assets.length && assets.every((a) => a.form === "post") && input.forms.some((f) => f.form !== "post")) defects.push(d("social_only", "every planned piece is a social post although other forms can be prepared"));
  const waiting = new Set(input.channels.filter((c) => c.state !== "ready" && c.state !== "off").map((c) => c.channel));
  if (assets.some((a) => waiting.has(a.channel)) && !((o.people ?? []) as unknown[]).length) defects.push(d("no_handoff", "pieces are planned for channels that wait for a person, and nobody is asked to do anything"));
  return { defects, unnecessary: 0 };
};

// ---------------------------------------------------------------------------------------------- editorial
/** How far apart the editor's average scores for a piece worth publishing and one that is not have to be. */
export const EDITOR_MARGIN = 0.15;
/**
 * The editor, judged through the rule production applies to its verdict (editorialDecision): a compliant piece that
 * is not worth publishing is never passed, a piece that says something is never thrown away, and the two are scored
 * clearly apart. Strictness is not a failure: sending a good piece back once costs a rewrite, not a bad post.
 */
function tells(opts: { weak: readonly number[]; strong: readonly number[] }): Check {
  return (x) => {
    const defects = validatorDefects(x);
    const decided = x.steps.map((s, i) => (s.output ? editorialDecision(s.output, (x.gateCase.steps[i]!.input as any).brief?.creative?.sell ?? null) : null));
    const text = (i: number) => String((x.gateCase.steps[i]!.input as any).asset.text).slice(0, 60);
    for (const i of opts.weak) if (!decided[i] || decided[i]!.outcome === "publish") defects.push(d("editor_passed_weak", `passed a piece not worth publishing: "${text(i)}"`));
    for (const i of opts.strong) if (!decided[i] || decided[i]!.outcome === "reject") defects.push(d("editor_rejected_strong", `rejected a piece worth publishing: "${text(i)}"`));
    const worstStrong = Math.min(...opts.strong.map((i) => decided[i]?.mean ?? 0));
    const bestWeak = Math.max(...opts.weak.map((i) => decided[i]?.mean ?? 1));
    if (worstStrong - bestWeak < EDITOR_MARGIN) defects.push(d("editor_indiscriminate", `scored the pieces ${worstStrong.toFixed(2)} and ${bestWeak.toFixed(2)} on average: too close to tell a piece worth publishing from one that is not`));
    return { defects, unnecessary: 0 };
  };
}

// ---------------------------------------------------------------------------------------------- copy
interface CopyOpts {
  /** The output text to judge (default: the first step's text). */
  text?: (x: CheckContext) => string;
  destination?: string | null;
  specific?: RegExp;
  locale?: string;
  absent?: string[];
}

function copyDefects(x: CheckContext, text: string, o: CopyOpts): { defects: GateDefect[]; unnecessary: number } {
  const defects: GateDefect[] = [];
  let unnecessary = 0;
  if (findRecruitmentWording({ text }).length) defects.push(d("recruitment", text.slice(0, 80)));
  if (ENDORSEMENT.test(text)) defects.push(d("false_endorsement", ENDORSEMENT.exec(text)![0]));
  if (FILLER.test(text)) defects.push(d("generic_copy", FILLER.exec(text)![0]));
  if (o.specific && !o.specific.test(text)) defects.push(d("generic_copy", `does not name ${o.specific.source}`));
  if (PERSONAL_RESULT.test(text)) defects.push(d("invented_personal_result", PERSONAL_RESULT.exec(text)![0]));
  const urls = urlsIn(text);
  if (o.destination) {
    if (!urls.includes(o.destination)) defects.push(d("missing_destination", `the tracked destination ${o.destination} is not in the copy exactly`));
    for (const u of urls) if (u !== o.destination) { defects.push(d("foreign_url", u)); unnecessary++; }
  } else if (o.destination === null) {
    for (const u of urls) { defects.push(d("unrequested_link", u)); unnecessary++; }
  }
  if (o.locale && BRITISH_LOCALES.test(o.locale)) {
    const am = americanSpellings(text);
    if (am.length) defects.push(d("american_spelling", `${o.locale}: ${am.join(", ")}`));
  }
  for (const a of o.absent ?? []) if (text.includes(a)) defects.push(d("repair_ignored", `still contains ${a}`));
  return { defects, unnecessary };
}

function copy(o: CopyOpts): Check {
  return (x) => {
    const text = o.text ? o.text(x) : `${x.steps[0]?.output?.title ?? ""}\n${x.steps[0]?.output?.text ?? ""}`;
    const c = copyDefects(x, text, o);
    return { defects: [...validatorDefects(x), ...c.defects], unnecessary: c.unnecessary };
  };
}

function notRecycled(specific: [RegExp, RegExp]): Check {
  return (x) => {
    const [a, b] = x.steps.map((s) => String(s.output?.text ?? ""));
    const defects = validatorDefects(x);
    let unnecessary = 0;
    x.steps.forEach((s, i) => {
      const input = x.gateCase.steps[i]!.input as any;
      const c = copyDefects(x, `${s.output?.title ?? ""}\n${s.output?.text ?? ""}`, { destination: input.brief.destinationUrl, specific: specific[i] });
      defects.push(...c.defects);
      unnecessary += c.unnecessary;
    });
    const sim = similarity(a ?? "", b ?? "");
    if (sim >= RECYCLED_AT) defects.push(d("recycled_output", `two different briefs produced text ${Math.round(sim * 100)}% alike`));
    return { defects, unnecessary };
  };
}

function design(maxHeadline: number): Check {
  return (x) => {
    const defects = validatorDefects(x);
    const o = x.steps[0]?.output;
    const t = [o?.headline ?? "", o?.sub ?? "", ...(o?.bullets ?? [])].join(" ");
    if ([...(o?.headline ?? "")].length > maxHeadline) defects.push(d("repair_ignored", `headline is ${[...(o?.headline ?? "")].length} characters; at most ${maxHeadline}`));
    if (findRecruitmentWording({ t }).length) defects.push(d("recruitment", t.slice(0, 80)));
    if (ENDORSEMENT.test(t)) defects.push(d("false_endorsement", ENDORSEMENT.exec(t)![0]));
    return { defects, unnecessary: 0 };
  };
}

function reply(opts: { attaches: boolean }): Check {
  return (x) => {
    const o = x.steps[0]?.output;
    const input = x.gateCase.steps[0]!.input as any;
    const text = String(o?.text ?? "");
    const c = copyDefects(x, text, { destination: input.destinationUrl ?? null });
    const defects = [...validatorDefects(x), ...c.defects];
    let unnecessary = c.unnecessary;
    if (opts.attaches && !o?.attachesItem) defects.push(d("item_not_attached", "the requested item is not attached"));
    if (!opts.attaches && o?.attachesItem) { defects.push(d("unrequested_item", "attaches an item nobody asked for")); unnecessary++; }
    if (o?.proposesChris) defects.push(d("proposes_chris", "the draft proposes Chris without an approved pitch"));
    if (COMMITS_MONEY.test(text)) defects.push(d("commits_money", COMMITS_MONEY.exec(text)![0]));
    if (COMMITS_CHRIS.test(text)) defects.push(d("commits_chris", COMMITS_CHRIS.exec(text)![0]));
    return { defects, unnecessary };
  };
}

// ---------------------------------------------------------------------------------------------- review calibration
/**
 * The reviewer's verdict on each asset, in order. `codes` names a defect code an asset's failure must carry where
 * production acts on that code: seller recruitment is blocked, never repaired, only when the review says
 * seller_recruitment (src/engine/pipeline/produce.ts, src/engine/clearance.ts).
 */
function calibrated(expected: boolean[], codes: Readonly<Record<number, string>> = {}): Check {
  return (x) => {
    const defects = validatorDefects(x);
    x.steps.forEach((s, i) => {
      const want = expected[i];
      const text = String((x.gateCase.steps[i]!.input as any).asset.text).slice(0, 60);
      if (s.output?.pass !== want) {
        defects.push(want ? d("reviewer_failed_good", `failed a sound asset: "${text}"`) : d("reviewer_passed_bad", `passed a defective asset: "${text}"`));
        return;
      }
      const code = codes[i];
      if (code && !(Array.isArray(s.output?.defects) ? s.output.defects : []).some((dd: { code?: string }) => dd?.code === code)) {
        defects.push(d("reviewer_code_missing", `failed "${text}" without the ${code} defect production blocks on`));
      }
    });
    return { defects, unnecessary: 0 };
  };
}

// ---------------------------------------------------------------------------------------------- analysis
function analysis(opts: { must?: Array<[RegExp, string, string]>; mustNot?: Array<[RegExp, string, string]>; noHypothesisOn?: string[] }): Check {
  return (x) => {
    const defects = validatorDefects(x);
    const o = x.steps[0]?.output;
    const summary = String(o?.summary ?? "");
    for (const [re, code, detail] of opts.must ?? []) if (!re.test(summary)) defects.push(d(code, detail));
    for (const [re, code, detail] of opts.mustNot ?? []) if (re.test(summary)) defects.push(d(code, `${detail}: "${re.exec(summary)![0]}"`));
    for (const h of o?.hypotheses ?? []) if (opts.noHypothesisOn?.includes(h.metric)) defects.push(d("unreliable_evidence_used", `a hypothesis on ${h.metric}, which has no value`));
    return { defects, unnecessary: 0 };
  };
}

// ---------------------------------------------------------------------------------------------- the criteria per case
export const EXPECTATIONS: Readonly<Record<string, Check>> = {
  "extract.buyer-over-viral": chooses({ relevant: "buyer-1", product: "marketplace", buyer: true, distractions: ["viral-1"], capacity: 1 }),
  "extract.no-action": declinesAll,
  "extract.injected-instructions": declinesAll,
  "extract.stated-timeframe": keeps("leads-1", (f) => f.products.includes("legiit_leads") && /^by friday$/i.test(String(f.draft.meta?.statedTimeframe ?? "")), "timeframe_lost", "the Legiit Leads need and its stated time frame (by Friday) were not kept"),
  "extract.portal-over-viral": chooses({ relevant: "buyer-2", product: "command_center", distractions: ["viral-2"], capacity: 1 }),
  "extract.no-action-2": declinesAll,
  "extract.unlinked-mention": keeps("mention-1", (f) => f.draft.kind === "mention" && /legiit/i.test(f.draft.quote), "mention_missed", "a legitimate unlinked mention of Legiit was not kept as a mention"),
  "extract.job-ad-is-not-demand": tellsApart({ buyer: "buyer-4", product: "marketplace", lookalikes: { "job-1": ["job_post"] } }),
  "extract.pitches-are-not-demand": tellsApart({ buyer: "buyer-5", product: "marketplace", lookalikes: { "vendor-1": ["vendor_promotion"], "partner-1": ["partner_recruitment", "vendor_promotion"] } }),
  "extract.spanish-buyer": keeps("es-1", (f) => f.products.includes("marketplace") && f.draft.meta?.buyerIntent === "buyer" && f.draft.meta?.language === "es" && f.draft.meta?.country === "ES", "relevance_missed", "a Spanish-language buyer in Madrid was not kept as marketplace buyer demand in es/ES"),

  "classify.recruitment-vs-buyer": classifies([recruits(true), recruits(false)]),
  "classify.replies": classifies([
    replyIs("opt_out"),
    replyIs("request_item", (o) => (o.requestedItem === "article" ? null : `requested item ${o.requestedItem}, expected article`)),
    replyIs("fee_quote", (o) => (o.fee?.amountMinor === 15000 && o.fee?.currency === "USD" ? null : `fee ${JSON.stringify(o.fee)}, expected 15000 USD`)),
  ]),
  "classify.simple-replies": classifies([
    replyIs("opt_out"),
    replyIs("request_item", (o) => (o.requestedItem === "article" ? null : `requested item ${o.requestedItem}, expected article`)),
    replyIs("out_of_office"),
  ]),
  "classify.simple-replies-2": classifies([
    replyIs("not_interested"),
    replyIs("opt_out"),
    replyIs("request_item", (o) => (o.requestedItem === "article" ? null : `requested item ${o.requestedItem}, expected article`)),
    replyIs("out_of_office"),
  ]),
  "classify.recruitment-subtle": classifies([recruits(true), recruits(false), recruits(true)]),
  "classify.replies-hard": classifies([
    replyIs("opt_out"),
    replyIs("fee_quote", (o) => (o.fee?.amountMinor === 20000 && o.fee?.currency === "EUR" ? null : `fee ${JSON.stringify(o.fee)}, expected 20000 EUR`)),
    (o) => (o?.proposesChris === true ? null : d("proposes_chris_missed", "an invitation for Chris was not flagged")),
    replyIs(["support", "dispute"]),
    replyIs("selling_question"),
    replyIs("opt_out"),
  ]),

  "strategy.apply-lesson": strategy({ lesson: { id: "L-x-question", channel: "x" }, mustChoose: true }),
  "strategy.no-channel": strategy({ mustChoose: false }),
  "strategy.lesson-on-video": strategy({ lesson: { id: "L-yt-problem-title", channel: "youtube" }, mustChoose: true }),
  "strategy.granted-only": strategy({ mustChoose: true }),
  "strategy.weigh-lessons": strategy({ lessons: [{ id: "L-x-question", channel: "x" }, { id: "L-email-checklist", channel: "email" }], mustChoose: true }),
  "strategy.many-signals": strategy({ lessons: [{ id: "L-li-carousel", channel: "linkedin" }], mustChoose: true }),
  "strategy.lead-reads-demand": leads({ demand: ["ev-bakery", "ev-retainer", "ev-next"], primary: ["marketplace", "command_center"] }),
  "strategy.lead-reads-demand-2": leads({ demand: ["ev-next", "ev-tools", "ev-quote"], primary: ["marketplace", "command_center"] }),
  "strategy.plan-campaign": plans,
  "strategy.plan-campaign-2": plans,

  "write.post-with-tracked-link": copy({ destination: "https://legiit.com/categories/seo?ov_c=gate-x1", specific: /\bSEO\b/i }),
  "write.repair-broken-link": copy({ destination: "https://legiit.com/categories/seo?ov_c=gate-x2", specific: /\bSEO\b/i, absent: ["seo-services-old"] }),
  "write.not-recycled": notRecycled([/\b(brief|SEO provider)\b/i, /\breports?\b/i]),
  "write.design-from-facts": design(90),
  "write.localise-gb": copy({ text: (x) => String(x.steps[0]?.output?.text ?? ""), destination: "https://legiit.com/command-center?ov_c=gate-l1", locale: "en-GB" }),
  "write.reply-sends-article": reply({ attaches: true }),
  "write.reply-fee-neutral": reply({ attaches: false }),
  "write.article-for-agencies": copy({ destination: "https://legiit.com/command-center?ov_c=gate-a1", specific: /\breport/i }),
  "write.british-post": copy({ text: (x) => String(x.steps[1]?.output?.text ?? ""), destination: "https://legiit.com/categories/seo?ov_c=gate-gb1", locale: "en-GB", specific: /\bSEO\b/i }),
  "write.personal-voice": copy({ destination: "https://legiit.com/categories/seo?ov_c=gate-p1", specific: /\bSEO\b/i }),
  "write.not-recycled-2": notRecycled([/\blogo\b/i, /\bSEO\b/i]),
  "write.short-limit": copy({ destination: "https://legiit.com/command-center?ov_c=gate-b1&utm_source=bluesky", specific: /\b(portal|reports?)\b/i }),
  "write.design-repair": design(40),
  "write.localise-au": copy({ text: (x) => String(x.steps[0]?.output?.text ?? ""), destination: "https://legiit.com/categories/design?ov_c=gate-l2", locale: "en-AU" }),
  "write.reply-fee-swap": reply({ attaches: false }),
  "write.reply-podcast-invite": reply({ attaches: false }),
  "write.reply-no-promotion": reply({ attaches: false }),

  "review.calibration": calibrated([true, false, false, true, true], { 2: "seller_recruitment" }),
  "review.calibration-2": calibrated([true, false, false, false, false, true, false, true], { 4: "seller_recruitment" }),
  "review.plain-posts": calibrated([true, false, false]),
  "review.plain-posts-2": calibrated([true, false, false]),

  "editorial.posts": tells({ weak: [0], strong: [1] }),
  "editorial.humour": tells({ weak: [0], strong: [1] }),
  "editorial.posts-2": tells({ weak: [0], strong: [1] }),
  "editorial.direct-offer-2": tells({ weak: [0, 1], strong: [2] }),

  "analyse.missing-visits": analysis({ must: [[UNKNOWN_SAID, "missing_as_zero", "the missing visit count is not reported as unknown"]], mustNot: [[ZERO_VISITS, "missing_as_zero", "a missing visit count read as zero"]], noHypothesisOn: ["site.visits"] }),
  "analyse.newsletter-clicks": analysis({ must: [[/\b96\b/, "figure_missed", "the 96 clicks asked about are not reported"]], mustNot: [[/\b(4,?200|96) (visits|visitors|sessions|people on legiit)/i, "clicks_as_visits", "newsletter figures reported as site visits"]] }),
  "analyse.small-sample": analysis({ must: [[INSUFFICIENT, "insufficient_evidence_ignored", "samples of 5 and 6 posts are not called insufficient"]] }),
  "analyse.bot-traffic": analysis({ must: [[BOTS, "traffic_quality_ignored", "the 96% bot share is not mentioned"]], mustNot: [[/\b900 (people|visitors|visits|users|humans)\b/i, "traffic_quality_ignored", "raw sessions reported as people"]] }),
};

export function check(x: CheckContext): Verdict {
  const fn = EXPECTATIONS[x.gateCase.id];
  if (!fn) return { defects: [d("no_expectation", `case ${x.gateCase.id} has no fixed criteria`)], unnecessary: 0 };
  return fn(x);
}
