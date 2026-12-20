/**
 * Scenario 2 (plan section 13): the coverage manifest maps every family and every named network to code, triggers,
 * executable path, receipt type, metrics, next decision and tests. The committed copy must equal a fresh build, so
 * the manifest cannot drift from the code, and every gap is either covered or stated.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildManifest, manifestJsonSchema, MANIFEST_PATH, SCHEMA_PATH, serialize, WITHOUT_OWN_OPERATIONS } from "../../scripts/coverage/manifest";
import { FAMILY_IDS } from "../../src/families/types";
import { CHANNELS } from "../../src/core/types";
import { ADAPTERS } from "../../src/providers/registry";

const ROOT = join(import.meta.dirname, "..", "..");
const m = buildManifest();
const opIds = new Set(ADAPTERS.flatMap((a) => a.operations.map((o) => o.id)));

describe("coverage manifest", () => {
  it("the committed manifest and schema equal a fresh build (pnpm coverage:manifest)", () => {
    expect(readFileSync(MANIFEST_PATH, "utf8")).toBe(serialize(m));
    expect(readFileSync(SCHEMA_PATH, "utf8")).toBe(serialize(manifestJsonSchema()));
  });

  it("maps all 22 families, each with triggers, success event, executable path, receipts, metrics, next decision and an acceptance case", () => {
    expect(m.families.map((f) => f.id)).toEqual([...FAMILY_IDS]);
    for (const f of m.families) {
      expect(f.triggers.length, f.id).toBeGreaterThan(0);
      expect(f.successEvent, f.id).not.toBe("");
      expect(f.executablePath, f.id).toEqual(m.executablePath.map((s) => s.step));
      expect(f.writes.length + f.reads.length, `${f.id} reaches no operation`).toBeGreaterThan(0);
      expect(f.receipts.length, `${f.id} has no receipt type`).toBe(new Set(f.writes.map((w) => m.operations.find((o) => o.id === w)!.receipt.verification)).size);
      expect(f.metrics.length > 0 || !!f.metricsNote, `${f.id} names no metric and says nothing about measurement`).toBe(true);
      expect(f.nextDecision, f.id).not.toBe("");
      expect(existsSync(join(ROOT, f.acceptance.file)), f.acceptance.file).toBe(true);
      expect(f.acceptance.cases.length, f.id).toBeGreaterThan(0);
      for (const id of [...f.writes, ...f.reads, ...f.acceptance.operationsExercised]) expect(opIds.has(id), `${f.id}: ${id}`).toBe(true);
    }
    for (const s of [...m.executablePath, ...m.sharedReads]) expect(existsSync(join(ROOT, s.file)), s.file).toBe(true);
  });

  it("every operation is coded and proven on fixtures, and every operation is used by a family or a shared step", () => {
    expect(m.operations.map((o) => o.id).sort()).toEqual([...opIds].sort());
    const unproven = m.operations.filter((o) => !o.status.provenOnFixtures).map((o) => o.id);
    expect(unproven).toEqual([]);
    const usedWrites = new Set(m.families.flatMap((f) => f.writes));
    expect(m.operations.filter((o) => o.kind === "write" && !usedWrites.has(o.id)).map((o) => o.id)).toEqual([]);
    const usedReads = new Set([...m.families.flatMap((f) => f.reads), ...m.sharedReads.flatMap((r) => r.operations)]);
    expect(m.operations.filter((o) => o.kind === "read" && !usedReads.has(o.id)).map((o) => o.id)).toEqual([]);
    for (const o of m.operations) {
      if (o.kind === "write") expect(o.receipt.verification, o.id).not.toBe("none");
      expect(existsSync(join(ROOT, o.code.split(" ")[0]!)), o.code).toBe(true);
    }
  });

  it("every named network has its own operations, or states what serves it and what cannot be done", () => {
    expect(m.networks.map((n) => n.channel)).toEqual([...CHANNELS]);
    for (const n of m.networks) {
      if (n.operations.length) continue;
      expect(n.limitation, `${n.channel} has no operations and no stated limitation`).toBeTruthy();
      for (const id of n.coveredBy) expect(opIds.has(id), `${n.channel}: ${id}`).toBe(true);
    }
    for (const channel of Object.keys(WITHOUT_OWN_OPERATIONS)) expect((CHANNELS as readonly string[]).includes(channel), channel).toBe(true);
  });

  it("reports coded, proven on fixtures, accepted by a sandbox and verified live separately, and claims nothing live from the build", () => {
    expect(Object.keys(m.statusKinds)).toEqual(["coded", "provenOnFixtures", "acceptedBySandbox", "verifiedLive"]);
    expect(m.summary.coded).toBe(m.operations.length);
    expect(m.summary.provenOnFixtures).toBe(m.operations.filter((o) => o.status.provenOnFixtures).length);
    expect(m.summary.acceptedBySandbox).toBe(0);
    expect(m.summary.verifiedLive).toBe(0);
    expect(m.summary.operations.write + m.summary.operations.read).toBe(m.operations.length);
  });
});
