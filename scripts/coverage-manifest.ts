/**
 * Writes coverage/manifest.json, coverage/manifest.schema.json, docs/COVERAGE.md and docs/OWNER-CONNECTIONS.md from the
 * code and the tests.
 *   pnpm coverage:manifest           regenerate both files
 *   pnpm coverage:manifest --check   exit 1 when any committed file differs from a fresh build (used by CI)
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildManifest, manifestJsonSchema, MANIFEST_PATH, SCHEMA_PATH, serialize } from "./coverage/manifest";
import { renderCoverage } from "./coverage/render";
import { renderOwnerConnections } from "./connections/render";

const COVERAGE_DOC = join(import.meta.dirname, "..", "docs", "COVERAGE.md");
const CONNECTIONS_DOC = join(import.meta.dirname, "..", "docs", "OWNER-CONNECTIONS.md");

const manifest = serialize(buildManifest());
const schema = serialize(manifestJsonSchema());
const doc = renderCoverage(JSON.parse(manifest));
const connections = renderOwnerConnections();

if (process.argv.includes("--check")) {
  const stale = [
    [MANIFEST_PATH, manifest],
    [SCHEMA_PATH, schema],
    [COVERAGE_DOC, doc],
    [CONNECTIONS_DOC, connections],
  ].filter(([p, want]) => !existsSync(p!) || readFileSync(p!, "utf8") !== want);
  if (stale.length) {
    console.error(`coverage manifest out of date: ${stale.map(([p]) => p).join(", ")}. Run pnpm coverage:manifest and commit the result.`);
    process.exit(1);
  }
  console.log("coverage manifest is current");
} else {
  writeFileSync(MANIFEST_PATH, manifest);
  writeFileSync(SCHEMA_PATH, schema);
  writeFileSync(COVERAGE_DOC, doc);
  writeFileSync(CONNECTIONS_DOC, connections);
  const m = JSON.parse(manifest);
  console.log(`wrote ${MANIFEST_PATH}: ${m.summary.families} families, ${m.summary.networks} networks, ${m.summary.operations.write} write and ${m.summary.operations.read} read operations; ${m.summary.provenOnFixtures} proven on fixtures`);
}
