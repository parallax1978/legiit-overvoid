/**
 * Writes coverage/manifest.json and coverage/manifest.schema.json from the code and the tests.
 *   pnpm coverage:manifest           regenerate both files
 *   pnpm coverage:manifest --check   exit 1 when either committed file differs from a fresh build (used by CI)
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { buildManifest, manifestJsonSchema, MANIFEST_PATH, SCHEMA_PATH, serialize } from "./coverage/manifest";

const manifest = serialize(buildManifest());
const schema = serialize(manifestJsonSchema());

if (process.argv.includes("--check")) {
  const stale = [
    [MANIFEST_PATH, manifest],
    [SCHEMA_PATH, schema],
  ].filter(([p, want]) => !existsSync(p!) || readFileSync(p!, "utf8") !== want);
  if (stale.length) {
    console.error(`coverage manifest out of date: ${stale.map(([p]) => p).join(", ")}. Run pnpm coverage:manifest and commit the result.`);
    process.exit(1);
  }
  console.log("coverage manifest is current");
} else {
  writeFileSync(MANIFEST_PATH, manifest);
  writeFileSync(SCHEMA_PATH, schema);
  const m = JSON.parse(manifest);
  console.log(`wrote ${MANIFEST_PATH}: ${m.summary.families} families, ${m.summary.networks} networks, ${m.summary.operations.write} write and ${m.summary.operations.read} read operations; ${m.summary.provenOnFixtures} proven on fixtures`);
}
