/**
 * The requirement ledger.
 *   pnpm ledger           write docs/REQUIREMENTS-LEDGER.md from coverage/ledger.json (refuses while the ledger has problems)
 *   pnpm ledger --check   exit 1 on any ledger problem or when the committed document differs (used by CI)
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { DOC_PATH, ledgerProblems, readLedger, renderLedger } from "./ledger/ledger";

const l = readLedger();
const problems = ledgerProblems(l);
const doc = renderLedger(l);
if (problems.length) {
  console.error(`requirement ledger has ${problems.length} problem(s):\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  process.exit(1);
}
if (process.argv.includes("--check")) {
  if (!existsSync(DOC_PATH) || readFileSync(DOC_PATH, "utf8") !== doc) {
    console.error("docs/REQUIREMENTS-LEDGER.md is out of date. Run pnpm ledger and commit the result.");
    process.exit(1);
  }
  console.log(`requirement ledger holds: ${l.entries.length} entries`);
} else {
  writeFileSync(DOC_PATH, doc);
  console.log(`wrote docs/REQUIREMENTS-LEDGER.md: ${l.entries.length} entries`);
}
