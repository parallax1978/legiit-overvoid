/**
 * The requirement ledger (plan section 16): coverage/ledger.json maps every owner decision, word for word, and every
 * brief section to the code that implements it and the tests that prove it. docs/REQUIREMENTS-LEDGER.md is written
 * from it. The check fails when an entry names a path that does not exist, has no code or no test (a process record
 * needs evidence instead), when an owner decision is not word for word in the documents that must carry it, or when
 * the document is out of date.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const ROOT = join(import.meta.dirname, "..", "..");
export const LEDGER_PATH = join(ROOT, "coverage", "ledger.json");
export const DOC_PATH = join(ROOT, "docs", "REQUIREMENTS-LEDGER.md");
/** Documents that carry the owner decisions word for word (plan section 18, item 2). */
export const DECISION_DOCS = ["CLAUDE.md", "BUILD_STATUS.md", "docs/BRIEF.md", "docs/PLAN.md"];

export interface LedgerEntry {
  id: string;
  source: string;
  text: string;
  code: string[];
  tests: string[];
  evidence?: string[];
  status: "tested" | "process record" | "planned";
  /** What cannot be proven here (a live check, a deliverable written at the end), stated rather than hidden. */
  pending?: string;
}
export interface Ledger {
  version: number;
  note: string;
  entries: LedgerEntry[];
}

export function readLedger(path = LEDGER_PATH): Ledger {
  return JSON.parse(readFileSync(path, "utf8")) as Ledger;
}

const TEST_CALL = /\b(?:it|test)(?:\.each\([^)]*\))?\(\s*["'`]/;

/** Every problem with the ledger, as readable lines; empty when it holds. */
export function ledgerProblems(l: Ledger, root = ROOT): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const ods = l.entries.filter((e) => e.id.startsWith("OD-"));
  if (ods.length !== 30) out.push(`expected the 30 owner decisions, found ${ods.length}`);
  ods.forEach((e, i) => {
    if (e.id !== `OD-${String(i + 1).padStart(2, "0")}`) out.push(`owner decisions out of order at ${e.id}`);
  });
  for (const e of l.entries) {
    if (seen.has(e.id)) out.push(`${e.id}: duplicate id`);
    seen.add(e.id);
    if (!e.text?.trim()) out.push(`${e.id}: no requirement text`);
    if (e.status === "process record") {
      if (!e.evidence?.length) out.push(`${e.id}: a process record needs evidence`);
    } else if (e.status === "tested") {
      if (!e.code.length) out.push(`${e.id}: no code`);
      if (!e.tests.length) out.push(`${e.id}: no test`);
    } else {
      out.push(`${e.id}: status ${e.status}: every requirement needs code and a test, or a process record with evidence`);
    }
    for (const [kind, paths] of [["code", e.code], ["test", e.tests], ["evidence", e.evidence ?? []]] as const) {
      for (const p of paths) {
        const abs = join(root, p);
        if (!existsSync(abs)) {
          out.push(`${e.id}: ${kind} path ${p} does not exist`);
          continue;
        }
        if (kind === "test" && statSync(abs).isFile() && !TEST_CALL.test(readFileSync(abs, "utf8"))) out.push(`${e.id}: ${p} holds no test`);
      }
    }
  }
  // The owner decisions are carried word for word.
  for (const doc of DECISION_DOCS) {
    const abs = join(root, doc);
    if (!existsSync(abs)) {
      out.push(`${doc} is missing`);
      continue;
    }
    const body = readFileSync(abs, "utf8");
    for (const e of ods) if (!body.includes(e.text)) out.push(`${e.id} is not word for word in ${doc}`);
  }
  return out;
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n+/g, " ");
const paths = (xs: string[] | undefined) => (xs?.length ? xs.map((x) => `\`${x}\``).join("<br>") : "—");

/** docs/REQUIREMENTS-LEDGER.md, generated. */
export function renderLedger(l: Ledger): string {
  const rows = l.entries.map((e) => {
    const status = [e.status, e.pending ? `pending: ${e.pending}` : ""].filter(Boolean).join("; ");
    const tests = e.status === "process record" ? `evidence: ${paths(e.evidence)}` : paths(e.tests);
    return `| ${e.id} | ${cell(e.text)} | ${paths(e.code)} | ${tests} | ${cell(status)} |`;
  });
  const tested = l.entries.filter((e) => e.status === "tested").length;
  const pending = l.entries.filter((e) => e.pending).length;
  return [
    "# Requirement ledger",
    "",
    "Generated from `coverage/ledger.json` by `pnpm ledger`; do not edit by hand. Each entry maps a requirement to the code that implements it and the tests that prove it. Owner decisions come first, word for word, and control any conflicting brief text. `pnpm ledger --check` and `tests/unit/ledger.test.ts` fail when a path does not exist, an entry has no code or test, an owner decision is not word for word in CLAUDE.md, BUILD_STATUS.md, docs/BRIEF.md and docs/PLAN.md, or this file is out of date.",
    "",
    `${l.entries.length} entries: ${tested} with code and tests, ${l.entries.length - tested} process records; ${pending} name what cannot be proven here.`,
    "",
    "| Id | Requirement | Code | Tests | Status |",
    "|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}
