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
