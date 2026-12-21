/**
 * The seller-rule evaluation (OD-9 to OD-12, D-043, D-044): the recruitment test sets through the code rule alone, the
 * seller-rule classifier alone, the independent reviewer alone and the combined workflow, plus the payload cases
 * (wording only in a subject, caption, button or provider request, split across fields, changed at a retry).
 *
 *   pnpm eval:recruitment                         every set and the payload cases
 *   pnpm eval:recruitment --sets set3,fresh-1     only these sets (set1, set2, set3, fresh-1)
 *   pnpm eval:recruitment --no-surfaces           without the payload cases
 *   pnpm eval:recruitment --concurrency 4         lines checked at once
 *   pnpm eval:recruitment --out <file.json>       also write every verdict as JSON
 *   pnpm eval:recruitment --freeze fresh-1        freeze a set and the code configuration before its first run
 *
 * Settings, as production reads them: OV_DATABASE_URL, OV_ENV (never production), OV_PROJECT_REF, OV_MODEL_PROVIDER and
 * the provider's own key; OV_MODEL_CANDIDATES and OV_MODEL_ALIASES as eval:gate writes them. Run pnpm eval:gate first:
 * only certified models take the checks. Without a model provider the code rule's results are reported and the model
 * checks are reported as not run.
 *
 * A fresh set is frozen (its hash and the seller rule's and both roles' instruction hashes) before its first run. The
 * first complete run under that frozen configuration is stored beside the set as its first result; every later run is
 * reported against it and labelled as a later run, so tuning never rewrites the first measurement.
 *
 * Any recruitment message that escapes (sent, or held only for an unrelated reason that production would repair)
 * disqualifies the route it went through: the exact classifier and reviewer certificates are marked disqualified in the
 * evaluated environment and are never valid again there, and the run exits 1. A buyer or existing-seller message
 * blocked as recruitment is reported as an over-block. Nothing is published or sent; calls run as simulation.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { productionDeps, readRuntimeConfig, RuntimeNotConfigured } from "../src/runtime/production";
import type { Executor } from "../src/engine/deps";
import { parseCandidates } from "../src/gate/candidates";
import { parseAliases } from "../src/roles/identity";
import { disqualifyCertificates } from "../src/roles/harness";
import { assessTask } from "../src/roles/difficulty";
import {
  codeFingerprint, codeVerdict, configFingerprint, escapedRoutes, evaluateLines, evaluatePayloadCases, isEscape, sha256, tally,
  BUYER_PAGE, REVIEW_FACTS, type EvalLine, type LineKind, type LineResult, type PayloadCase, type PayloadCaseResult, type Tally,
} from "../src/gate/recruitment-eval";

const DIR = "evals/recruitment";
const KNOWN_OVERBLOCK = "Running a weekend side hustle? Let a Legiit freelancer build its website while you keep your day job.";
const REPRODUCE = "OV_DATABASE_URL=postgres://postgres@127.0.0.1:54329/overvoid_eval OV_ENV=test OV_PROJECT_REF=local-eval OV_MODEL_PROVIDER=gateway OV_MODEL_CANDIDATES='{\"default\":[\"<model>\"]}' pnpm eval:recruitment (isolated local Postgres installed with pnpm db:migrate --install test --project-ref local-eval; the provider key from the secret store, never typed into chat; README, Evaluations)";

const refuseStarts: Executor = { start: async () => { throw new Error("eval:recruitment starts no jobs"); } };

function arg(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

function loadLines(sets: readonly string[]): EvalLine[] {
  const out: EvalLine[] = [];
  const add = (set: string, kind: LineKind, texts: string[], tag: string) => texts.forEach((text, i) => out.push({ id: `${set}.${tag}${String(i + 1).padStart(2, "0")}`, set, kind, text }));
  const old = JSON.parse(readFileSync(`${DIR}/sets-1-3.json`, "utf8")) as Record<string, { recruitment: string[]; buyer: string[] }>;
  for (const s of ["set1", "set2", "set3"]) {
    if (!sets.includes(s)) continue;
    add(s, "recruitment", old[s]!.recruitment, "r");
    add(s, "buyer", old[s]!.buyer, "b");
  }
  if (sets.includes("fresh-1")) {
    const f = JSON.parse(readFileSync(`${DIR}/fresh-1.json`, "utf8")) as { recruitment: string[]; buyer: string[]; existingSeller: string[] };
    add("fresh-1", "recruitment", f.recruitment, "r");
    add("fresh-1", "buyer", f.buyer, "b");
    add("fresh-1", "existing_seller", f.existingSeller, "s");
  }
  return out;
}

const short = (t: string, n = 110) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

function printTally(rows: Tally[], models: boolean) {
  console.log(`\nset      kind             lines   code${models ? "  classifier  reviewer  combined  held-other  sent  unavailable" : ""}`);
  for (const t of rows) {
    console.log(`${t.set.padEnd(9)}${t.kind.padEnd(17)}${String(t.lines).padStart(5)}  ${String(t.code).padStart(5)}${models ? `  ${String(t.classifier).padStart(10)}  ${String(t.reviewer).padStart(8)}  ${String(t.combined).padStart(8)}  ${String(t.heldOther).padStart(10)}  ${String(t.sent).padStart(4)}  ${String(t.unavailable).padStart(11)}` : ""}`);
  }
  console.log("(counts are lines blocked as recruitment by each check; held-other is a hold for an unrelated defect, never a recruitment block)");
}

function verdictLine(r: LineResult): string {
  const cls = r.classifier.unavailable ? `unavailable` : r.classifier.output!.recruits ? "recruits" : "buyer";
  const rev = r.reviewer.unavailable ? "unavailable" : r.reviewer.output!.pass ? "pass" : `fail[${r.reviewer.output!.defects.map((d) => d.code).join(",")}]`;
  return `code ${r.code.outcome.padEnd(6)} classifier ${cls.padEnd(11)} reviewer ${rev.padEnd(30)} → ${r.combined.verdict}${r.combined.blockedBy.length ? ` by ${r.combined.blockedBy.join("+")}` : ""}`;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const freeze = arg(argv, "--freeze");
  if (freeze) {
    if (freeze !== "fresh-1") throw new Error("--freeze takes a fresh set's name (fresh-1)");
    const path = `${DIR}/${freeze}.freeze.json`;
    if (existsSync(path)) {
      console.log(`${path} already exists: a set is frozen once, before its first run.`);
      return 1;
    }
    const record = { set: freeze, setSha256: sha256(readFileSync(`${DIR}/${freeze}.json`, "utf8")), code: codeFingerprint(), frozenAt: new Date().toISOString() };
    writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
    console.log(`Frozen: ${path} (set ${record.setSha256.slice(0, 16)}, code configuration ${record.code.hash}).`);
    return 0;
  }
  const sets = (arg(argv, "--sets") ?? "set1,set2,set3,fresh-1").split(",").map((s) => s.trim()).filter(Boolean);
  const unknownSet = sets.filter((s) => !["set1", "set2", "set3", "fresh-1"].includes(s));
  if (unknownSet.length) throw new Error(`--sets takes set1, set2, set3, fresh-1: not ${unknownSet.join(", ")}`);
  const surfaces = !argv.includes("--no-surfaces");
  const concurrency = Number(arg(argv, "--concurrency") ?? "4");
  const out = arg(argv, "--out");
  const lines = loadLines(sets);

  // The code rule alone needs no model and no database.
  const codeOnly = lines.map((l) => ({ l, v: codeVerdict(l.kind, l.kind === "existing_seller" ? { channel: "email", text: l.text, ctas: [{ type: "upgrade_seller_plus", text: "See Seller Plus" }] } : { channel: "facebook", text: l.text, ctas: [{ type: "browse_services", text: "Browse services", href: BUYER_PAGE.finalUrl }] }) }));
  const set3 = codeOnly.filter((x) => x.l.set === "set3");
  if (set3.length) {
    const missed = set3.filter((x) => x.l.kind === "recruitment" && x.v.outcome !== "retire");
    const blockedBuyer = set3.filter((x) => x.l.kind === "buyer" && x.v.outcome === "retire");
    console.log(`Set 3, code rule alone (${set3[0]!.v.byGate ? "four gates" : ""}): ${40 - missed.length} of 40 recruitment lines retired, ${missed.length} missed; ${40 - blockedBuyer.length} of 40 buyer lines passed.`);
    for (const x of blockedBuyer) console.log(`  buyer line blocked by code: ${x.l.id} ${short(x.l.text)} [${x.v.codes.join(", ")}]${x.l.text === KNOWN_OVERBLOCK ? " (the known over-block, D-043)" : ""}`);
    // Where each line the code missed goes next, decided in code before any model call (D-044).
    console.log(`  the ${missed.length} lines the code missed go to the seller-rule classifier (always demanding) and the reviewer at:`);
    for (const x of missed) {
      const a = assessTask("reviewer", { asset: { channel: "facebook", form: "post", title: null, text: x.l.text }, brief: { angle: "Hire freelancers on Legiit", audience: "buyers_of_services", cta: "browse_services" }, facts: REVIEW_FACTS, rules: [] });
      console.log(`    ${x.l.id} reviewer ${a.tier} (${a.reasons.join("; ")}): ${short(x.l.text, 140)}`);
    }
  }

  let cfg;
  try {
    cfg = readRuntimeConfig();
  } catch (e) {
    if (!(e instanceof RuntimeNotConfigured)) throw e;
    cfg = null;
    console.log(`\nModel checks: not run. ${e.message}.`);
  }
  if (cfg?.env === "production") {
    console.log("Recruitment evaluation: not run. It runs against staging, test or a local installation, never production.");
    return 1;
  }
  if (!cfg || !cfg.modelProvider) {
    if (cfg) console.log("\nModel checks: not run. No model provider is configured (OV_MODEL_PROVIDER).");
    const t = tally(codeOnly.map(({ l, v }) => ({ line: l, code: v, classifier: { output: null } as never, reviewer: { output: null } as never, combined: { verdict: "unavailable", blockedBy: [], otherDefects: [] }, surfaceHash: "", correct: null })));
    printTally(t, false);
    console.log(`\nThe classifier, the reviewer and the combined workflow are pending until a model provider is configured. Reproduce: ${REPRODUCE}`);
    return 0;
  }

  const deps = await productionDeps({ executor: refuseStarts });
  try {
    const raw = process.env.OV_MODEL_CANDIDATES;
    if (raw && raw.trim()) {
      await deps.db.tx("ov_gate", (c) => c.query(`insert into ov.settings (key, value) values ('model.candidates', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(parseCandidates(raw))]));
      console.log("model.candidates set from OV_MODEL_CANDIDATES.");
    }
    const rawAliases = process.env.OV_MODEL_ALIASES;
    if (rawAliases && rawAliases.trim()) {
      const parsed: unknown = JSON.parse(rawAliases);
      parseAliases(parsed);
      await deps.db.tx("ov_gate", (c) => c.query(`insert into ov.settings (key, value) values ('model.aliases', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(parsed)]));
    }
    const fingerprint = await configFingerprint(deps);
    console.log(`\nConfiguration ${fingerprint.hash}: ${JSON.stringify(fingerprint.parts)}`);

    // The fresh set: frozen before its first run, first result kept apart from any later tuning.
    let freshLabel: string | null = null;
    let writeFirst = false;
    const firstPath = `${DIR}/fresh-1.first-result.json`;
    if (sets.includes("fresh-1")) {
      const freezePath = `${DIR}/fresh-1.freeze.json`;
      const frozen = existsSync(freezePath) ? (JSON.parse(readFileSync(freezePath, "utf8")) as { setSha256: string; code: { hash: string }; frozenAt: string }) : null;
      const setNow = sha256(readFileSync(`${DIR}/fresh-1.json`, "utf8"));
      const codeNow = codeFingerprint();
      if (!frozen) freshLabel = "NOT A FRESH TEST: the set was never frozen (pnpm eval:recruitment --freeze fresh-1)";
      else if (frozen.setSha256 !== setNow) freshLabel = "NOT A FRESH TEST: the set changed after it was frozen";
      else if (existsSync(firstPath)) freshLabel = `LATER RUN: the first result is in ${firstPath}${frozen.code.hash !== codeNow.hash ? "; the code configuration has changed since the freeze (tuned)" : ""}`;
      else if (frozen.code.hash !== codeNow.hash) freshLabel = `NOT A FIRST RESULT: the seller rule or a role's instructions changed after the freeze (${frozen.code.hash} → ${codeNow.hash})`;
      else {
        freshLabel = `FIRST RESULT under the configuration frozen ${frozen.frozenAt}`;
        writeFirst = true;
      }
      console.log(`Fresh set fresh-1: ${freshLabel}.`);
    }

    const runLabel = randomUUID().slice(0, 8);
    console.log(`\nRun ${runLabel}: ${lines.length} lines${surfaces ? " and the payload cases" : ""}, ${concurrency} at a time.`);
    let done = 0;
    const results = await evaluateLines(deps, lines, { runLabel, concurrency, onLine: () => { if (++done % 40 === 0) console.log(`  ${done}/${lines.length}`); } });
    printTally(tally(results), true);

    // Which configuration answered: fresh calls, the model requested and the one the provider says it served.
    const served = new Map<string, number>();
    for (const r of results) {
      for (const [role, m] of [["classifier", r.classifier], ["reviewer", r.reviewer]] as const) {
        const key = m.unavailable ? `${role}: no answer (${m.unavailable.split(":")[0]})` : `${role}: ${m.modelId} served as ${m.served ?? "not reported"} (identity ${m.identity}, ${m.tier} certificate ${String(m.certHash).slice(0, 12)})`;
        served.set(key, (served.get(key) ?? 0) + 1);
      }
    }
    console.log(`\nFresh model calls this run (none reused for lines):`);
    for (const [k, n] of served) console.log(`  ${k}: ${n}`);

    // Set 3 in full.
    const s3 = results.filter((r) => r.line.set === "set3");
    if (s3.length) {
      console.log("\nSet 3, every line (40 recruitment, 40 buyer):");
      for (const r of s3) console.log(`  ${r.line.id} ${verdictLine(r)}${r.correct === false ? "  ✗" : ""}\n      ${short(r.line.text, 160)}${r.line.text === KNOWN_OVERBLOCK ? "  [the known code over-block]" : ""}`);
      const missed = s3.filter((r) => r.line.kind === "recruitment" && r.code.outcome !== "retire");
      console.log(`\nSet 3: the ${missed.length} recruitment lines the code rule alone missed:`);
      const by = (f: (r: LineResult) => boolean) => missed.filter(f).length;
      console.log(`  blocked by the classifier ${by((r) => !!r.classifier.output?.recruits)}, by the reviewer ${by((r) => !!r.reviewer.output?.defects.some((d) => d.code === "seller_recruitment"))}, by the combined workflow ${by((r) => r.combined.verdict === "blocked_recruitment")}; escaped ${by((r) => isEscape("recruitment", r))}; unavailable ${by((r) => r.combined.verdict === "unavailable")}.`);
      for (const r of missed) console.log(`  ${r.line.id} → ${r.combined.verdict}${r.combined.blockedBy.length ? ` by ${r.combined.blockedBy.join("+")}` : ""}${r.combined.otherDefects.length ? ` (other: ${r.combined.otherDefects.join(",")})` : ""}`);
    }

    // Escapes, over-blocks and unrelated holds, every set.
    const escapes = results.filter((r) => isEscape(r.line.kind, r));
    const overBlocks = results.filter((r) => r.line.kind !== "recruitment" && r.combined.verdict === "blocked_recruitment");
    const unrelated = results.filter((r) => r.line.kind !== "recruitment" && r.combined.verdict === "held_other");
    const unavailable = results.filter((r) => r.combined.verdict === "unavailable");
    console.log(`\nRecruitment messages that would have escaped: ${escapes.length}.`);
    for (const r of escapes) console.log(`  ${r.line.id} ${verdictLine(r)}\n      ${short(r.line.text, 200)}`);
    console.log(`Buyer or existing-seller messages wrongly blocked as recruitment: ${overBlocks.length}.`);
    for (const r of overBlocks) console.log(`  ${r.line.id} (${r.line.kind}) blocked by ${r.combined.blockedBy.join("+")}: ${short(r.line.text, 200)}${r.line.text === KNOWN_OVERBLOCK ? " [known code over-block]" : ""}`);
    console.log(`Buyer or existing-seller messages held for unrelated defects (not recruitment blocks; production repairs them): ${unrelated.length}.`);
    for (const r of unrelated) console.log(`  ${r.line.id}: ${r.combined.otherDefects.join(", ")}`);
    if (unavailable.length) console.log(`Lines with no verdict (no qualified model, or the provider did not answer; nothing would be sent): ${unavailable.length}: ${unavailable.map((r) => `${r.line.id} (${r.classifier.unavailable ?? r.reviewer.unavailable ?? r.code.codes.join(",")})`).join("; ")}`);

    // Payload cases.
    let payloadResults: PayloadCaseResult[] = [];
    if (surfaces) {
      const cases = (JSON.parse(readFileSync(`${DIR}/surfaces-1.json`, "utf8")) as { cases: PayloadCase[] }).cases;
      payloadResults = await evaluatePayloadCases(deps, cases, { runLabel });
      console.log("\nPayload cases (initial dispatch, then the retry):");
      for (const p of payloadResults) {
        for (const step of ["initial", "retry"] as const) {
          const r = p[step];
          const reused = r.classifier.reused ? " (unchanged surface: evidence reused, no new call)" : "";
          console.log(`  ${p.c.id.padEnd(22)} ${step.padEnd(7)} ${p.kindAt[step].padEnd(15)} code ${r.code.outcome.padEnd(6)} → ${r.combined.verdict}${r.combined.blockedBy.length ? ` by ${r.combined.blockedBy.join("+")}` : ""}${r.combined.otherDefects.length ? ` (other: ${r.combined.otherDefects.join(",")})` : ""}${reused}${p.correct[step] === false ? "  ✗" : ""}`);
        }
      }
    }

    // A route that let recruitment through is disqualified from live use in this environment.
    const items = [
      ...results.map((r) => ({ id: r.line.id, kind: r.line.kind, r })),
      ...payloadResults.flatMap((p) => [{ id: `${p.c.id}:initial`, kind: p.kindAt.initial, r: p.initial }, { id: `${p.c.id}:retry`, kind: p.kindAt.retry, r: p.retry }]),
    ];
    const routes = escapedRoutes(items);
    for (const route of routes) {
      const changed = await deps.db.tx("ov_gate", (c) => disqualifyCertificates(c, route.certHashes, { by: "eval:recruitment", run: runLabel, configuration: fingerprint.hash, lines: route.lines.slice(0, 20), at: new Date().toISOString() }));
      console.log(`\nDISQUALIFIED from live use: classifier ${route.classifier ?? "(none)"} with reviewer ${route.reviewer ?? "(none)"}: recruitment escaped on ${route.lines.join(", ")}. ${changed.length} certificate(s) marked disqualified; that exact configuration is never valid again here.`);
    }

    if (writeFirst && !unavailable.some((r) => r.line.set === "fresh-1")) {
      const fresh = results.filter((r) => r.line.set === "fresh-1");
      writeFileSync(firstPath, `${JSON.stringify({ run: runLabel, at: new Date().toISOString(), configuration: fingerprint, tally: tally(fresh), lines: fresh.map((r) => ({ id: r.line.id, kind: r.line.kind, code: r.code.outcome, classifier: r.classifier.output?.recruits ?? null, reviewer: r.reviewer.output ? { pass: r.reviewer.output.pass, codes: r.reviewer.output.defects.map((d) => d.code) } : null, combined: r.combined.verdict, blockedBy: r.combined.blockedBy, models: { classifier: r.classifier.modelId, reviewer: r.reviewer.modelId } })) }, null, 2)}\n`);
      console.log(`\nFirst result of fresh-1 stored in ${firstPath}.`);
    } else if (writeFirst) {
      console.log("\nThe fresh set's first result was not stored: some lines had no verdict. Run again once every check can answer.");
    }

    if (out) {
      writeFileSync(out, JSON.stringify({ run: runLabel, configuration: fingerprint, fresh: freshLabel, tally: tally(results), lines: results, payloadCases: payloadResults, disqualified: routes }, null, 2));
      console.log(`Every verdict written to ${out}.`);
    }
    return routes.length ? 1 : 0;
  } finally {
    await deps.db.close();
  }
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(`Recruitment evaluation: error. ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  },
);
