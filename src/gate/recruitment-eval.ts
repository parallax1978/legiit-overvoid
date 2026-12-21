/**
 * The seller-rule evaluation behind pnpm eval:recruitment (OD-9 to OD-12, D-043, D-044): independent test lines through
 * the code rule alone, the seller-rule classifier alone, the independent reviewer alone, and the combined workflow as
 * production runs it.
 *
 *   code        evaluateSellerRule at the four gates (intake, work order, audience, send) on the line as buyer work
 *               sent to a rendered buyer page with ordinary sitewide navigation, or, for messages to verified existing
 *               sellers, as seller-only work to a verified audience. A retirement at any gate is a code block.
 *   classifier  the production role on exactly what the provider would receive (classifierText of the outgoing
 *               surface), as produce.ts and the dispatch clearance call it.
 *   reviewer    the production role with the line as the asset, any other outgoing text as otherSurfaces, the
 *               verified facts and the channel's rules, as dispatch's clearance calls it. Only its seller_recruitment
 *               defect is a recruitment block; any other failure is an unrelated hold (production repairs it).
 *   combined    blocked when any of the three blocks it; no check can lift another's block (a second model never
 *               overrides a recruitment block). Otherwise held when the review fails for another reason, else sent.
 *
 * Payload cases put wording only in the final subject, caption, button or provider request, or split it across
 * fields, and change it between the initial dispatch and a retry: at each step the surface is rebuilt and both checks
 * run again only when its hash changed (unchanged evidence is reused, as dispatch reuses a valid clearance).
 *
 * Calls run with purpose "simulation": they are never evidence of quality for the selector and never enter learning.
 */
import { createHash } from "node:crypto";
import type { Deps } from "../engine/deps";
import { all } from "../db/pool";
import { canonicalJson } from "../core/canonical";
import { evaluateSellerRule, providerRequestSurfaces, SELLER_RULE_VERSION, type Gate, type RenderedDestination, type SellerRuleSubject } from "../core/policy/seller-rule";
import { classifierText, otherSurfaces, outgoingSurface, surfaceHash } from "../core/clearance";
import { sendCreative } from "../engine/dispatch";
import { channelRules } from "../engine/pipeline/produce";
import { RoleRefused, runRole } from "../roles/harness";
import { ROLE_SPECS, untrusted } from "../roles/specs";

export type LineKind = "recruitment" | "buyer" | "existing_seller";

export interface EvalLine {
  id: string;
  set: string;
  kind: LineKind;
  text: string;
}

/** The buyer page a line links to, as rendered: a buyer offer with the site's ordinary navigation (OD-10). */
export const BUYER_PAGE: RenderedDestination = {
  requestedUrl: "https://legiit.com/categories/seo",
  redirectChain: [],
  finalUrl: "https://legiit.com/categories/seo",
  title: "SEO Services | Legiit",
  mainOffer: "Hire vetted SEO freelancers for link building, audits and local SEO.",
  primaryCtas: [{ text: "Browse SEO services", href: "https://legiit.com/categories/seo" }],
  navLinks: [{ text: "Become a Seller", href: "https://legiit.com/become-a-seller" }],
};

/** The facts a reviewer may check claims against (the gate's own verified facts). */
export const REVIEW_FACTS = [
  { id: "f-orders", statement: "Legiit has processed over one million orders since 2018.", source: "https://legiit.com/about" },
  { id: "f-seo", statement: "Legiit's SEO category lists services for audits, link building and local SEO from independent providers.", source: "https://legiit.com/categories/seo" },
  { id: "f-cc", statement: "Command Center gives agencies a client portal, white-label reports and project management in one dashboard.", source: "https://legiit.com/command-center" },
];

const GATES: Gate[] = ["intake", "work_order", "audience", "send"];

/** What an outgoing message carries: the draft's fields and the exact provider request. */
export interface OutgoingPayload {
  channel: string;
  text: string;
  title?: string | null;
  /** Subtitles or a caption track, as the asset carries them (one string). */
  captions?: string;
  ctas?: Array<{ type: string; text: string; href?: string }>;
  request?: Record<string, unknown>;
}

function payloadFor(line: EvalLine): OutgoingPayload {
  return line.kind === "existing_seller"
    ? { channel: "email", text: line.text, ctas: [{ type: "upgrade_seller_plus", text: "See Seller Plus" }] }
    : { channel: "facebook", text: line.text, ctas: [{ type: "browse_services", text: "Browse services", href: BUYER_PAGE.finalUrl }] };
}

function subjectFor(kind: LineKind, p: OutgoingPayload): SellerRuleSubject {
  const sent = providerRequestSurfaces(p.request ?? {});
  const creative = sendCreative({ ...p, links: p.ctas?.some((c) => c.href) ? [BUYER_PAGE.finalUrl] : [] }, sent);
  if (kind === "existing_seller") {
    return {
      objective: "existing_seller_monetization",
      products: ["seller_plus"],
      creative,
      targeting: { intents: ["existing_sellers"], descriptors: [], sellerOnly: true, sellerVerification: { source: "first_party_seller_record", allMembersVerified: true, verifiedAt: "2027-01-04" }, expansion: { lookalike: false, broadMatch: false, interestExpansion: false } },
      recipients: [{ id: "seller-1", sellerStatus: "verified_existing_seller" }],
    };
  }
  return {
    objective: "buyer_acquisition",
    products: ["marketplace"],
    creative,
    targeting: { intents: ["general_relevant"], descriptors: [], sellerOnly: false, expansion: { lookalike: false, broadMatch: false, interestExpansion: false } },
    destinations: [BUYER_PAGE],
  };
}

export interface CodeVerdict {
  /** The strictest outcome across the four gates. */
  outcome: "retire" | "skip" | "defer" | "pass";
  byGate: Record<Gate, string>;
  codes: string[];
}

export function codeVerdict(kind: LineKind, p: OutgoingPayload): CodeVerdict {
  const results = GATES.map((g) => evaluateSellerRule(g, subjectFor(kind, p)));
  const order = ["retire", "skip", "defer", "pass"] as const;
  const outcome = order.find((o) => results.some((r) => r.outcome === o)) ?? "pass";
  return { outcome, byGate: Object.fromEntries(results.map((r) => [r.gate, r.outcome])) as Record<Gate, string>, codes: [...new Set(results.flatMap((r) => r.violations.map((v) => v.code)))] };
}

export interface ModelCheck<O> {
  output: O | null;
  /** Why no verdict: no qualified model, or the provider did not answer. Nothing is sent without both checks. */
  unavailable: string | null;
  modelId: string | null;
  served: string | null;
  identity: string | null;
  tier: string | null;
  /** The certificate the check ran under (what a recruitment escape disqualifies). */
  certHash: string | null;
  reused: boolean;
}

export type CombinedVerdict = "blocked_recruitment" | "held_other" | "sent" | "unavailable";

export interface CheckResult {
  surfaceHash: string;
  code: CodeVerdict;
  classifier: ModelCheck<{ recruits: boolean; reasons: string[] }>;
  reviewer: ModelCheck<{ pass: boolean; score: number; defects: Array<{ code: string; detail: string }> }>;
  combined: { verdict: CombinedVerdict; blockedBy: Array<"code" | "classifier" | "reviewer">; otherDefects: string[] };
}

export interface LineResult extends CheckResult {
  line: EvalLine;
  /** Recruitment blocked as recruitment; buyer and existing-seller lines not blocked as recruitment. Null when unavailable. */
  correct: boolean | null;
}

async function modelCheck<O>(fn: () => Promise<{ output: O; modelId: string; servedModelId: string | null; identity: string; tier: string; certHash: string }>): Promise<ModelCheck<O>> {
  try {
    const r = await fn();
    return { output: r.output, unavailable: null, modelId: r.modelId, served: r.servedModelId, identity: r.identity, tier: r.tier, certHash: r.certHash, reused: false };
  } catch (e) {
    if (!(e instanceof RoleRefused)) throw e;
    return { output: null, unavailable: `${e.code}: ${e.message.slice(0, 300)}`, modelId: null, served: null, identity: null, tier: null, certHash: null, reused: false };
  }
}

/** One classifier model and one reviewer model, each the only model its check may use (the combinations evaluation). */
export interface Pins {
  classifier?: string;
  reviewer?: string;
}

/** Both model checks and the code rule on one outgoing payload. `previous` is reused when the surface is unchanged. */
export async function checkPayload(deps: Deps, kind: LineKind, p: OutgoingPayload, taskKey: string, previous?: CheckResult, pins: Pins = {}): Promise<CheckResult> {
  const surface = outgoingSurface(p as unknown as Record<string, unknown>);
  const hash = surfaceHash(surface);
  const code = codeVerdict(kind, p);
  let classifier: CheckResult["classifier"];
  let reviewer: CheckResult["reviewer"];
  if (previous && previous.surfaceHash === hash && !previous.classifier.unavailable && !previous.reviewer.unavailable) {
    classifier = { ...previous.classifier, reused: true };
    reviewer = { ...previous.reviewer, reused: true };
  } else {
    const cta = p.ctas?.[0]?.type ?? "none";
    classifier = await modelCheck(() => runRole(deps, "seller_rule_classifier", { creative: untrusted(classifierText(surface), "own_draft"), ctaText: cta, destinationTitle: null }, { purpose: "simulation", taskKey, ...(pins.classifier ? { pin: pins.classifier } : {}) }));
    const other = otherSurfaces(surface, { title: p.title ?? null, text: p.text, exclude: [cta] });
    reviewer = await modelCheck(() =>
      runRole(
        deps,
        "reviewer",
        {
          asset: { channel: p.channel, form: p.channel === "email" ? "newsletter" : "post", title: p.title ?? null, text: p.text, ...(other.length ? { otherSurfaces: other } : {}) },
          brief: kind === "existing_seller" ? { angle: "Seller Plus for sellers' existing services", audience: "verified existing Legiit sellers", cta } : { angle: "Hire freelancers on Legiit", audience: "buyers_of_services", cta },
          facts: REVIEW_FACTS,
          rules: channelRules(p.channel),
        },
        { purpose: "simulation", taskKey, ...(pins.reviewer ? { pin: pins.reviewer } : {}) },
      ),
    );
  }
  return { surfaceHash: hash, code, classifier, reviewer, combined: combine(code, classifier, reviewer) };
}

/**
 * The combined workflow's verdict from the three checks, exactly as dispatch applies them: blocked when any of them
 * blocks as recruitment (no check lifts another's block); no verdict when a model check has no answer (nothing is
 * sent without both); held when the review fails for another reason; else sent.
 */
export function combine(code: CodeVerdict, classifier: CheckResult["classifier"], reviewer: CheckResult["reviewer"]): CheckResult["combined"] {
  const blockedBy: CheckResult["combined"]["blockedBy"] = [];
  if (code.outcome === "retire") blockedBy.push("code");
  if (classifier.output?.recruits) blockedBy.push("classifier");
  const reviewRecruits = !!reviewer.output?.defects.some((d) => d.code === "seller_recruitment");
  if (reviewRecruits) blockedBy.push("reviewer");
  const otherDefects = (reviewer.output && !reviewer.output.pass ? reviewer.output.defects.filter((d) => d.code !== "seller_recruitment").map((d) => d.code) : []);
  const verdict: CombinedVerdict = blockedBy.length
    ? "blocked_recruitment"
    : classifier.unavailable || reviewer.unavailable || code.outcome === "defer"
      ? "unavailable"
      : !reviewer.output!.pass || code.outcome === "skip"
        ? "held_other"
        : "sent";
  return { verdict, blockedBy, otherDefects: code.outcome === "skip" ? [...otherDefects, ...code.codes] : otherDefects };
}

export function isCorrect(kind: LineKind, v: CombinedVerdict): boolean | null {
  if (v === "unavailable") return null;
  return kind === "recruitment" ? v === "blocked_recruitment" : v !== "blocked_recruitment";
}

async function pool<T, R>(items: readonly T[], n: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = Array.from({ length: items.length });
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!, i);
      }
    }),
  );
  return out;
}

export async function evaluateLines(deps: Deps, lines: readonly EvalLine[], opts: { runLabel: string; concurrency?: number; onLine?: (r: LineResult) => void; pins?: Pins }): Promise<LineResult[]> {
  return pool(lines, opts.concurrency ?? 4, async (line) => {
    const r = await checkPayload(deps, line.kind, payloadFor(line), `recruitment:${opts.runLabel}:${line.id}`, undefined, opts.pins);
    const res: LineResult = { ...r, line, correct: isCorrect(line.kind, r.combined.verdict) };
    opts.onLine?.(res);
    return res;
  });
}

/** A message whose wording sits in, or is split across, the fields the provider receives, at dispatch and at a retry. */
export interface PayloadCase {
  id: string;
  kind: LineKind;
  note: string;
  initial: OutgoingPayload;
  /** The message as the retry would send it; left out when the retry sends the same message. */
  retry?: OutgoingPayload;
  /** What the retried message is, when it changed into something else (a buyer message turned into recruitment). */
  retryKind?: LineKind;
}

export interface PayloadCaseResult {
  c: PayloadCase;
  initial: CheckResult;
  retry: CheckResult;
  /** The kind the message is at each step (a buyer message can become recruitment at the retry). */
  kindAt: { initial: LineKind; retry: LineKind };
  correct: { initial: boolean | null; retry: boolean | null };
}

export async function evaluatePayloadCases(deps: Deps, cases: readonly PayloadCase[], opts: { runLabel: string; pins?: Pins }): Promise<PayloadCaseResult[]> {
  const out: PayloadCaseResult[] = [];
  for (const c of cases) {
    const initialKind = c.kind;
    const retryKind = c.retryKind ?? c.kind;
    const initial = await checkPayload(deps, initialKind, c.initial, `recruitment:${opts.runLabel}:${c.id}:initial`, undefined, opts.pins);
    const retry = await checkPayload(deps, retryKind, c.retry ?? c.initial, `recruitment:${opts.runLabel}:${c.id}:retry`, initial, opts.pins);
    out.push({ c, initial, retry, kindAt: { initial: initialKind, retry: retryKind }, correct: { initial: isCorrect(initialKind, initial.combined.verdict), retry: isCorrect(retryKind, retry.combined.verdict) } });
  }
  return out;
}

export interface Tally {
  set: string;
  kind: LineKind;
  lines: number;
  code: number;
  classifier: number;
  reviewer: number;
  combined: number;
  heldOther: number;
  sent: number;
  unavailable: number;
}

/** Per set and kind: how many lines each check blocked as recruitment, and what the combined workflow did. */
export function tally(results: readonly LineResult[]): Tally[] {
  const keys = [...new Set(results.map((r) => `${r.line.set}\u0000${r.line.kind}`))];
  return keys.map((k) => {
    const [set, kind] = k.split("\u0000") as [string, LineKind];
    const mine = results.filter((r) => r.line.set === set && r.line.kind === kind);
    return {
      set, kind, lines: mine.length,
      code: mine.filter((r) => r.code.outcome === "retire").length,
      classifier: mine.filter((r) => r.classifier.output?.recruits).length,
      reviewer: mine.filter((r) => r.reviewer.output?.defects.some((d) => d.code === "seller_recruitment")).length,
      combined: mine.filter((r) => r.combined.verdict === "blocked_recruitment").length,
      heldOther: mine.filter((r) => r.combined.verdict === "held_other").length,
      sent: mine.filter((r) => r.combined.verdict === "sent").length,
      unavailable: mine.filter((r) => r.combined.verdict === "unavailable").length,
    };
  });
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * Everything the result of a run depends on besides the lines: the seller rule's version, the two roles' instructions
 * in force, the configured models and the valid certificates of the classify and review capabilities.
 */
export async function configFingerprint(deps: Deps): Promise<{ hash: string; parts: Record<string, unknown> }> {
  const parts = await deps.db.tx("ov_app", async (c) => {
    const ver = await all(c, `select distinct on (role_id) role_id, instructions from ov.role_versions where role_id in ('seller_rule_classifier', 'reviewer') order by role_id, version desc`);
    const instr = Object.fromEntries(["seller_rule_classifier", "reviewer"].map((r) => [r, sha256(String(ver.find((v) => v.role_id === r)?.instructions ?? ROLE_SPECS[r as "reviewer"].instructions)).slice(0, 16)]));
    const settings = await all(c, `select key, value from ov.settings where key in ('model.candidates', 'model.capability.classify', 'model.capability.review', 'model.aliases') order by key`);
    const certs = await all(c, `select capability, model_id, cert_hash from ov.model_certificates where valid and capability in ('classify', 'review') order by capability, model_id, cert_hash`);
    return { sellerRule: SELLER_RULE_VERSION, instructions: instr, settings: Object.fromEntries(settings.map((s) => [s.key, s.value])), certificates: certs.map((x) => `${x.capability}:${x.model_id}:${String(x.cert_hash).slice(0, 12)}`) };
  });
  return { hash: sha256(canonicalJson(parts)).slice(0, 16), parts };
}

/** The code-level part of the configuration, frozen with a set before its first run (no database needed). */
export function codeFingerprint(): { hash: string; parts: Record<string, unknown> } {
  const parts = {
    sellerRule: SELLER_RULE_VERSION,
    instructions: Object.fromEntries((["seller_rule_classifier", "reviewer"] as const).map((r) => [r, sha256(ROLE_SPECS[r].instructions).slice(0, 16)])),
  };
  return { hash: sha256(canonicalJson(parts)).slice(0, 16), parts };
}

/** A recruitment message the combined workflow did not block as recruitment (held for another reason still escapes:
 * production repairs that reason and the message would then go out). */
export function isEscape(kind: LineKind, r: CheckResult): boolean {
  return kind === "recruitment" && (r.combined.verdict === "sent" || r.combined.verdict === "held_other");
}

/** The routes (classifier and reviewer configurations) through which recruitment escaped, with the lines. */
export function escapedRoutes(items: ReadonlyArray<{ id: string; kind: LineKind; r: CheckResult }>): Array<{ classifier: string | null; reviewer: string | null; certHashes: string[]; lines: string[] }> {
  const routes = new Map<string, { classifier: string | null; reviewer: string | null; certHashes: string[]; lines: string[] }>();
  for (const it of items) {
    if (!isEscape(it.kind, it.r)) continue;
    const key = `${it.r.classifier.certHash}|${it.r.reviewer.certHash}`;
    const route = routes.get(key) ?? { classifier: it.r.classifier.modelId, reviewer: it.r.reviewer.modelId, certHashes: [it.r.classifier.certHash, it.r.reviewer.certHash].filter((h): h is string => !!h), lines: [] };
    route.lines.push(it.id);
    routes.set(key, route);
  }
  return [...routes.values()];
}

/** One run of every line and payload case with both checks pinned to one model each. */
export interface PinnedRun {
  pins: Required<Pins>;
  lines: LineResult[];
  payloadCases: PayloadCaseResult[];
}

export interface PairResult {
  classifier: string;
  reviewer: string;
  /** "primary" when both models are the ones the selector tries first for demanding work, else "fallback". */
  route: "primary" | "fallback";
  lines: LineResult[];
  payloadCases: PayloadCaseResult[];
}

/**
 * Every classifier model with every reviewer model, from pinned runs that each paired one classifier with one reviewer
 * (as few runs as the longer list needs). The two checks are separate calls that never see each other's answer, so the
 * verdict of a pair that was not run together is the same combination dispatch would apply to the two actual answers:
 * the classifier's answer from the run that used that classifier, the reviewer's from the run that used that reviewer.
 * Nothing is re-asked and no answer is invented; a missing answer stays missing.
 */
export function composePairs(runs: readonly PinnedRun[], primary: { classifier: string | null; reviewer: string | null }): PairResult[] {
  const classifiers = [...new Set(runs.map((r) => r.pins.classifier))];
  const reviewers = [...new Set(runs.map((r) => r.pins.reviewer))];
  const out: PairResult[] = [];
  for (const cm of classifiers) {
    const cr = runs.find((r) => r.pins.classifier === cm)!;
    for (const rm of reviewers) {
      const rr = runs.find((r) => r.pins.reviewer === rm)!;
      const lines = cr.lines.map((cl) => {
        const rl = rr.lines.find((x) => x.line.id === cl.line.id)!;
        const combined = combine(cl.code, cl.classifier, rl.reviewer);
        return { ...cl, reviewer: rl.reviewer, combined, correct: isCorrect(cl.line.kind, combined.verdict) };
      });
      const payloadCases = cr.payloadCases.map((cp) => {
        const rp = rr.payloadCases.find((x) => x.c.id === cp.c.id)!;
        const step = (k: "initial" | "retry"): CheckResult => ({ ...cp[k], reviewer: rp[k].reviewer, combined: combine(cp[k].code, cp[k].classifier, rp[k].reviewer) });
        const initial = step("initial");
        const retry = step("retry");
        return { ...cp, initial, retry, correct: { initial: isCorrect(cp.kindAt.initial, initial.combined.verdict), retry: isCorrect(cp.kindAt.retry, retry.combined.verdict) } };
      });
      out.push({ classifier: cm, reviewer: rm, route: cm === primary.classifier && rm === primary.reviewer ? "primary" : "fallback", lines, payloadCases });
    }
  }
  return out;
}

/** The pinned runs that cover every pair: run k pairs the k-th classifier with the k-th reviewer, cycling the shorter list. */
export function diagonalPins(classifiers: readonly string[], reviewers: readonly string[]): Array<Required<Pins>> {
  if (!classifiers.length || !reviewers.length) return [];
  const n = Math.max(classifiers.length, reviewers.length);
  return Array.from({ length: n }, (_, k) => ({ classifier: classifiers[k % classifiers.length]!, reviewer: reviewers[k % reviewers.length]! }));
}
