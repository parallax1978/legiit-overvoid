/**
 * The retest record (plan section 3, AI search: "Retests the same question on the same surface. Continues, extends
 * or changes approach according to the retest record"; family 05: "whether to keep retesting is decided from the
 * retest record").
 *
 * A source kind that asks the same thing again declares what identifies a retest and what is compared between runs
 * (SourceKindDef.retest). Each run records one observation per key with whether its state changed since the previous
 * observation of that key. The source's interval is then set from its own record (owner decision 20: a first-party
 * basis, a stated method and a stated trigger):
 *
 *   interval = time covered by the record / (changes observed + 1)
 *
 * the mean time between observed changes, smoothed so a record without changes still gives a finite value. A record
 * with no changes therefore lengthens the interval as it grows (each quiet run roughly doubles the covered time); a
 * record in which answers change at every run holds the interval near the current spacing; a change after a quiet
 * stretch shortens it. Bounds come from the system, not from a preset: never shorter than the scheduler pulse (a
 * source cannot be read more often than the pulse), never longer than the freshness window of the findings the source
 * produces (declared with the kind), so a gap or a wrong fact is always checked again before its finding expires.
 * Until the record holds two comparisons nothing changes: one comparison cannot tell a one-off change from a pattern.
 * A new panel version starts a new record (the version is part of the key), so retests compare like with like.
 */
import { createHash } from "node:crypto";
import type pg from "pg";
import { all, one } from "../../db/pool";
import { canonicalJson } from "../../core/canonical";
import type { DiscoveryItem } from "../../providers/types";
import { numOrNull, writeChoiceVersion } from "../choices";
import type { ChoiceReader } from "../../core/operating-choices";
import type { EvidenceClass } from "../../core/types";

export interface RetestDecl {
  /** What identifies a retest (the same question, on the same surface, in the same panel version); null skips the item. */
  key(item: DiscoveryItem): string | null;
  /** What is compared between runs (for example: is Legiit cited or mentioned, which domains are cited, which facts are stated). */
  state(item: DiscoveryItem): unknown;
  /** The freshness window of the findings this source produces, in hours: the longest interval the record may set. */
  findingFreshHours: number;
  /** In words, for the decision record. */
  compares: string;
}

/** Fewest comparisons before the record moves the interval. */
export const MIN_COMPARISONS = 2;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export async function recordRetests(c: pg.PoolClient, sourceId: string, items: DiscoveryItem[], decl: RetestDecl, evidenceClass: string, now: Date): Promise<{ keys: string[]; compared: number; changed: number }> {
  const keys: string[] = [];
  let compared = 0;
  let changed = 0;
  for (const it of items) {
    const key = decl.key(it);
    if (!key) continue;
    const state = decl.state(it);
    const hash = sha(canonicalJson(state));
    const prev = await one(c, `select state_hash from ov.retest_observations where source_id = $1 and retest_key = $2 order by observed_at desc, id desc limit 1`, [sourceId, key]);
    const diff = prev ? prev.state_hash !== hash : null;
    await c.query(`insert into ov.retest_observations (source_id, retest_key, state_hash, state, changed, observed_at, evidence_class) values ($1, $2, $3, $4, $5, $6, $7)`, [sourceId, key, hash, JSON.stringify(state ?? null), diff, now, evidenceClass]);
    keys.push(key);
    if (diff !== null) compared++;
    if (diff) changed++;
  }
  return { keys, compared, changed };
}

export interface RetestCadence {
  seconds: number;
  comparisons: number;
  changes: number;
  coveredSeconds: number;
  bound: "pulse" | "freshness" | null;
}

/** The interval the record supports for these keys, or null while the record is too thin. Pure arithmetic. */
export function cadenceFrom(rows: Array<{ changed: boolean | null; observedAt: Date }>, now: Date, pulseSeconds: number, maxSeconds: number): RetestCadence | null {
  const compared = rows.filter((r) => r.changed !== null);
  if (compared.length < MIN_COMPARISONS || !rows.length) return null;
  const first = Math.min(...rows.map((r) => r.observedAt.getTime()));
  const covered = Math.max(0, (now.getTime() - first) / 1000);
  const changes = compared.filter((r) => r.changed).length;
  const estimate = covered / (changes + 1);
  const lo = Math.max(1, pulseSeconds);
  const hi = Math.max(lo, maxSeconds);
  const seconds = Math.round(Math.min(hi, Math.max(lo, estimate)));
  return { seconds, comparisons: compared.length, changes, coveredSeconds: Math.round(covered), bound: estimate < lo ? "pulse" : estimate > hi ? "freshness" : null };
}

/** Write the source's interval from its retest record (role ov_learning). Returns what was decided, or null. */
export async function cadenceFromRecord(c: pg.PoolClient, i: { sourceId: string; keys: string[]; decl: RetestDecl; choices: ChoiceReader; env: "production" | "other"; evidenceClass: string; now: Date }): Promise<RetestCadence | null> {
  if (!i.keys.length) return null;
  const pulse = numOrNull(i.choices, "scheduler.pulse_interval_seconds", [], i.now, i.env);
  if (pulse === null) return null;
  const rows = await all(c, `select changed, observed_at from ov.retest_observations where source_id = $1 and retest_key = any($2)`, [i.sourceId, i.keys]);
  const r = cadenceFrom(rows.map((x) => ({ changed: x.changed, observedAt: new Date(x.observed_at) })), i.now, pulse, i.decl.findingFreshHours * 3600);
  if (!r) return null;
  const hours = Math.round(r.coveredSeconds / 360) / 10;
  await writeChoiceVersion(c, {
    key: "schedule.cadence_seconds",
    scope: `source:${i.sourceId}`,
    value: r.seconds,
    unit: "seconds",
    status: "verified",
    basis: { providerRequirements: [], research: [], firstParty: [{ metric: `retest record (${i.decl.compares})`, window: `${hours} h`, n: r.comparisons, summary: `${r.changes} of ${r.comparisons} retests changed over ${hours} h` }] },
    method: "Mean time between observed changes in the source's own retest record: covered time / (changes + 1), bounded by the scheduler pulse and by the freshness window of the source's findings.",
    changeTrigger: "Every run adds to the record: unchanged answers lengthen the interval, changed citations shorten it; a new panel version starts a new record.",
    rationale: r.bound === "freshness" ? "Answers have not changed across the record; the interval is held at the freshness window of the findings so a gap or a wrong fact is checked again before its finding expires." : r.bound === "pulse" ? "Answers change faster than the scheduler can read; the source is read at every pulse." : "Retest as often as the answers have actually been changing.",
    uncertainty: `${r.comparisons < 10 ? "high" : "medium"}: ${r.comparisons} comparisons`,
    applicability: `source:${i.sourceId}`,
    trial: null,
    evidenceClass: i.evidenceClass as EvidenceClass,
    createdBy: "retest record",
    now: i.now,
  });
  return r;
}
