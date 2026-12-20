import type pg from "pg";
import { requireChoice, type ChoiceKey, type ChoiceReader, type OperatingChoice } from "../core/operating-choices";
import { all } from "../db/pool";

export async function loadChoices(c: pg.PoolClient): Promise<ChoiceReader> {
  const rows = await all(c, "select * from ov.operating_choices where superseded_at is null");
  const m = new Map<string, OperatingChoice>();
  for (const r of rows) {
    m.set(`${r.key}@${r.scope}`, {
      key: r.key, scope: r.scope, version: r.version, value: r.value, unit: r.unit, status: r.status, basis: r.basis, method: r.method,
      changeTrigger: r.change_trigger, rationale: r.rationale, uncertainty: r.uncertainty, applicability: r.applicability, trial: r.trial,
      evidenceClass: r.evidence_class, createdAt: r.created_at, createdBy: r.created_by,
    });
  }
  return { get: <V>(key: ChoiceKey, scope: string) => m.get(`${key}@${scope}`) as OperatingChoice<V> | undefined };
}

export function num(reader: ChoiceReader, key: ChoiceKey, scopes: string[], now: Date, env: "production" | "other"): number {
  return Number(requireChoice<number>(reader, key, [...scopes, "global"], now, env).value);
}

export function numOrNull(reader: ChoiceReader, key: ChoiceKey, scopes: string[], now: Date, env: "production" | "other"): number | null {
  try {
    return num(reader, key, scopes, now, env);
  } catch {
    return null;
  }
}

/**
 * Write a new version of an operating choice (calibration and learning). The record is validated: a value without
 * basis, method, trigger and rationale is refused. The previous version is superseded in the same transaction.
 */
export async function writeChoiceVersion(c: pg.PoolClient, ch: Omit<OperatingChoice, "version" | "createdAt"> & { now: Date }): Promise<{ written: boolean; version: number; errors: string[] }> {
  const { validateChoice } = await import("../core/operating-choices");
  // Writers of the same (key, scope) take turns until commit. Without this, two jobs that both find no current version
  // (or lock the same one, which the first then supersedes) both compute the same next version, and the second fails
  // on the unique key.
  await c.query(`select pg_advisory_xact_lock(hashtext($1))`, [`choice:${ch.key}:${ch.scope}`]);
  const cur = await c.query(`select version, value, status, trial from ov.operating_choices where key = $1 and scope = $2 and superseded_at is null for update`, [ch.key, ch.scope]);
  const prev = cur.rows[0];
  const version = (prev?.version ?? 0) + 1;
  const record: OperatingChoice = { ...ch, version, createdAt: ch.now.toISOString() } as OperatingChoice;
  const errors = validateChoice(record);
  if (errors.length) return { written: false, version: prev?.version ?? 0, errors };
  if (prev && JSON.stringify(prev.value) === JSON.stringify(ch.value) && prev.status === ch.status && JSON.stringify(prev.trial ?? null) === JSON.stringify(ch.trial ?? null)) return { written: false, version: prev.version, errors: [] };
  if (prev) await c.query(`update ov.operating_choices set superseded_at = $3 where key = $1 and scope = $2 and superseded_at is null`, [ch.key, ch.scope, ch.now]);
  await c.query(
    `insert into ov.operating_choices (key, scope, version, value, unit, status, basis, method, change_trigger, rationale, uncertainty, applicability, trial, evidence_class, created_at, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [ch.key, ch.scope, version, JSON.stringify(ch.value), ch.unit, ch.status, ch.basis, ch.method, ch.changeTrigger, ch.rationale, ch.uncertainty, ch.applicability, ch.trial ?? null, ch.evidenceClass, ch.now, ch.createdBy],
  );
  return { written: true, version, errors: [] };
}

/** Raw value in force for a key at the first scope that has a usable record (no fallback to global). */
export function valueOrNull<V>(reader: ChoiceReader, key: ChoiceKey, scopes: string[], now: Date, env: "production" | "other"): V | null {
  try {
    return requireChoice<V>(reader, key, scopes, now, env).value;
  } catch {
    return null;
  }
}
