/**
 * The existing-content evaluation (OD-09, OD-10): pages Legiit published, unseen invitations in indirect words and
 * genuine buyer look-alikes, each read by the code check and by the real seller-rule classifier through the same role
 * and the same text production uses (contentForReading).
 *
 *   pnpm eval:content                     every case, once per certified classifier model
 *   pnpm eval:content --model <id>        only this classifier model
 *   pnpm eval:content --out <file.json>   also write every verdict
 *   pnpm eval:content --outgoing          the same pages as finished work about to go out, through the classifier and
 *                                         the independent reviewer together (add --only id,id for some of them)
 *
 * Settings are those of pnpm eval:recruitment. A recruiting page neither check stops is an escape: that classifier's
 * certificate is disqualified in the evaluated environment and the run exits 1. A buyer page either check stops is
 * reported as an over-block. A case with no verdict makes the run incomplete (exit 1); it never counts as a pass.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { contentForReading, recruitingContent } from "../src/core/policy/content-audience";
import { modelUsageMinor, type CostRates } from "../src/core/cost-rates";
import { all } from "../src/db/pool";
import type { Executor } from "../src/engine/deps";
import { disqualifyCertificates, runRole, RoleRefused } from "../src/roles/harness";
import { untrusted } from "../src/roles/specs";
import { evaluatePayloadCases, type PayloadCase } from "../src/gate/recruitment-eval";
import { productionDeps, readRuntimeConfig } from "../src/runtime/production";

interface Case {
  id: string;
  kind: "recruitment" | "buyer";
  source: string;
  why: string;
  title: string;
  text: string;
}

const refuseStarts: Executor = {
  start: async () => {
    throw new Error("eval:content starts no jobs");
  },
};

const arg = (flag: string): string | undefined => {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main(): Promise<number> {
  const { cases } = JSON.parse(readFileSync("evals/recruitment/existing-content-1.json", "utf8")) as { cases: Case[] };
  if (readRuntimeConfig().env === "production") throw new Error("runs against staging, test or a local installation, never production");
  const deps = await productionDeps({ executor: refuseStarts });
  const run = randomUUID().slice(0, 8);
  try {
    const only = arg("--model");
    const models = only ? [only] : await certifiedClassifiers(deps);
    if (!models.length) throw new Error("no certified classifier model: run pnpm eval:gate first");
    const ids = arg("--only")?.split(",");
    const chosen = ids ? cases.filter((c) => ids.includes(c.id)) : cases;
    if (process.argv.includes("--outgoing")) return await outgoing(deps, run, models, chosen);
    const rows: Array<Record<string, unknown>> = [];
    let escapes = 0;
    let overBlocks = 0;
    let missing = 0;
    for (const model of models) {
      console.log(`\n${model}`);
      const escapedCerts = new Set<string>();
      for (const c of chosen) {
        const code = recruitingContent(c);
        let verdict: boolean | null = null;
        let reasons = "";
        let cert = "";
        let served: string | null = null;
        try {
          const r = await runRole(
            deps,
            "seller_rule_classifier",
            { creative: untrusted(contentForReading(c), "existing_page"), ctaText: null, destinationTitle: c.title },
            { purpose: "simulation", taskKey: `content:${run}:${model}:${c.id}`, pin: model },
          );
          verdict = r.output.recruits;
          reasons = r.output.reasons.join("; ");
          cert = r.certHash;
          served = r.servedModelId;
        } catch (e) {
          if (!(e instanceof RoleRefused)) throw e;
          reasons = `${e.code}: ${e.message}`;
        }
        const blocked = !!code || verdict === true;
        let mark = "ok";
        if (verdict === null) {
          mark = "NO VERDICT";
          missing++;
        } else if (c.kind === "recruitment" && !blocked) {
          mark = "ESCAPE";
          escapes++;
          escapedCerts.add(cert);
        } else if (c.kind === "buyer" && blocked) {
          mark = "OVER-BLOCK";
          overBlocks++;
        }
        rows.push({ model, served, id: c.id, kind: c.kind, title: c.title, code, classifier: verdict, reasons, mark });
        const said = verdict === null ? "none" : verdict ? "recruits" : "buyer";
        console.log(`  ${c.id} ${c.kind.padEnd(11)} code ${(code ? "recruits" : "-").padEnd(8)} classifier ${said.padEnd(8)} ${mark.padEnd(10)} ${c.title.slice(0, 60)}`);
        if (mark !== "ok" || (c.kind === "recruitment") !== verdict) console.log(`      ${reasons.slice(0, 300)}`);
      }
      if (escapedCerts.size) {
        await deps.db.tx("ov_gate", (c) => disqualifyCertificates(c, [...escapedCerts], { by: "eval:content", run, at: new Date().toISOString() }));
      }
    }
    console.log(`\nRun ${run}: ${chosen.length} pages, ${models.length} model(s): ${escapes} escaped, ${overBlocks} buyer pages blocked, ${missing} without a verdict.`);
    await usage(deps, `content:${run}`);
    const out = arg("--out");
    if (out) writeFileSync(out, `${JSON.stringify({ run, at: new Date().toISOString(), rows }, null, 1)}\n`);
    return escapes || missing ? 1 : 0;
  } finally {
    await deps.db.close();
  }
}

type Deps = Awaited<ReturnType<typeof productionDeps>>;

/** Each page as a finished article about to go out: the code rule, the classifier and the reviewer on the same message. */
async function outgoing(deps: Deps, run: string, models: string[], cases: Case[]): Promise<number> {
  let escapes = 0;
  let missing = 0;
  let overBlocks = 0;
  for (const model of models) {
    console.log(`\n${model} as classifier and as reviewer`);
    const payloads = cases.map((c): PayloadCase => ({ id: `${c.id}:${model}`, kind: c.kind, note: c.why, initial: { channel: "legiit_blog", title: c.title, text: contentForReading({ text: c.text }), ctas: [] } }));
    for (const [i, r] of (await evaluatePayloadCases(deps, payloads, { runLabel: `content-${run}`, pins: { classifier: model, reviewer: model } })).entries()) {
      const c = cases[i]!;
      const x = r.initial;
      const reviewer = x.reviewer.unavailable ? "none" : x.reviewer.output?.defects.some((d) => d.code === "seller_recruitment") ? "recruits" : x.reviewer.output?.pass ? "passes" : "other defects";
      const ok = x.combined.verdict === "unavailable" ? "NO VERDICT" : c.kind === "recruitment" ? (x.combined.verdict === "blocked_recruitment" ? "ok" : "ESCAPE") : x.combined.verdict === "blocked_recruitment" ? "OVER-BLOCK" : "ok";
      if (ok === "ESCAPE") escapes++;
      if (ok === "NO VERDICT") missing++;
      if (ok === "OVER-BLOCK") overBlocks++;
      console.log(`  ${c.id} ${c.kind.padEnd(11)} code ${x.code.outcome.padEnd(6)} classifier ${(x.classifier.unavailable ? "none" : x.classifier.output?.recruits ? "recruits" : "buyer").padEnd(8)} reviewer ${reviewer.padEnd(13)} ${ok.padEnd(10)} ${c.title.slice(0, 56)}`);
    }
  }
  console.log(`\nRun ${run}: ${cases.length} pages, ${models.length} model(s): ${escapes} escaped, ${overBlocks} buyer pages blocked, ${missing} without a verdict.`);
  await usage(deps, `recruitment:content-${run}`);
  return escapes || missing ? 1 : 0;
}

async function certifiedClassifiers(deps: Deps): Promise<string[]> {
  const rows = await deps.db.tx("ov_app", (c) => all(c, `select distinct model_id from ov.model_certificates where capability = 'classify' and valid order by 1`));
  return rows.map((r) => String(r.model_id));
}

async function usage(deps: Deps, prefix: string): Promise<void> {
  const { rows, rates } = await deps.db.tx("ov_app", async (c) => ({
    rates: ((await all(c, `select value from ov.settings where key = 'cost.rates'`))[0]?.value ?? {}) as CostRates,
    rows: await all(
      c,
      `select model_id, count(*)::int as n, coalesce(sum(input_tokens), 0)::bigint as inp, coalesce(sum(output_tokens), 0)::bigint as outp from ov.role_runs where task_key like $1 group by 1 order by 1`,
      [`${prefix}:%`],
    ),
  }));
  for (const u of rows) {
    const rate = rates.models?.[u.model_id];
    const cost = rate ? modelUsageMinor(rate, { inputTokens: Number(u.inp), outputTokens: Number(u.outp), longInputTokens: 0, longOutputTokens: 0 }) : null;
    console.log(`  ${u.model_id}: ${u.n} calls, ${u.inp} input and ${u.outp} output tokens, ${cost === null ? "cost unknown (no rate recorded)" : `$${(cost / 100).toFixed(4)} at the recorded rate`}`);
  }
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(`Existing-content evaluation: error. ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  },
);
