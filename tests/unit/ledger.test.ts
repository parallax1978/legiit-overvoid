/**
 * The requirement ledger (plan section 16; brief 0): every owner decision, word for word, and every brief section maps
 * to code and tests that exist, and the generated document is current. CI fails when a decision has no test.
 */
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DOC_PATH, ledgerProblems, readLedger, renderLedger, type Ledger } from "../../scripts/ledger/ledger";

const ledger = readLedger();

describe("requirement ledger", () => {
  it("maps all 30 owner decisions and every brief section to existing code and tests, with the decisions word for word in every document that carries them", () => {
    expect(ledgerProblems(ledger)).toEqual([]);
    expect(ledger.entries.filter((e) => e.id.startsWith("OD-")).map((e) => e.id)).toHaveLength(30);
    expect(ledger.entries.filter((e) => e.id.startsWith("B-")).map((e) => e.id)).toEqual(["B-00", "B-01", "B-01a", "B-02", "B-03", "B-04", "B-05", "B-06", "B-07", "B-08", "B-09", "B-10"]);
  });

  it("the committed document equals a fresh rendering (pnpm ledger)", () => {
    expect(readFileSync(DOC_PATH, "utf8")).toBe(renderLedger(ledger));
  });

  it("fails an entry with no test, a path that does not exist, a test file with no test, or a decision not carried word for word", () => {
    const root = mkdtempSync(join(tmpdir(), "ledger-"));
    mkdirSync(join(root, "src"));
    mkdirSync(join(root, "tests"));
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
    writeFileSync(join(root, "tests", "empty.test.ts"), "// nothing here\n");
    writeFileSync(join(root, "tests", "a.test.ts"), 'it("works", () => {});\n');
    const ods = Array.from({ length: 30 }, (_, i) => ({ id: `OD-${String(i + 1).padStart(2, "0")}`, source: "x", text: `Decision ${i + 1}.`, code: ["src/a.ts"], tests: ["tests/a.test.ts"], status: "tested" as const }));
    const all = ods.map((e) => e.text).join("\n");
    for (const d of ["CLAUDE.md", "BUILD_STATUS.md", "docs/BRIEF.md", "docs/PLAN.md"]) writeFileSync(join(root, d), all);
    const good: Ledger = { version: 1, note: "", entries: ods };
    expect(ledgerProblems(good, root)).toEqual([]);

    const bad: Ledger = structuredClone(good);
    bad.entries[0]!.tests = [];
    bad.entries[1]!.code = ["src/missing.ts"];
    bad.entries[2]!.tests = ["tests/empty.test.ts"];
    bad.entries[3]!.text = "Decision four, reworded.";
    bad.entries[4]!.status = "process record";
    expect(ledgerProblems(bad, root)).toEqual([
      "OD-01: no test",
      "OD-02: code path src/missing.ts does not exist",
      "OD-03: tests/empty.test.ts holds no test",
      "OD-05: a process record needs evidence",
      "OD-04 is not word for word in CLAUDE.md",
      "OD-04 is not word for word in BUILD_STATUS.md",
      "OD-04 is not word for word in docs/BRIEF.md",
      "OD-04 is not word for word in docs/PLAN.md",
    ]);
  });
});
