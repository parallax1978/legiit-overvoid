/**
 * Unattended operation (plan sections 14 and 19), proven from what the scheduler and the monitor recorded, and kept
 * apart from current health.
 *
 * Proof: two distinct scheduled cycles, each a pulse from the host scheduler whose claimed jobs ran to a stored result
 * under the lease that pulse gave them, and the missed-run check: the monitor asked for recovery of a late pulse and
 * the recovery route ran it, or an alert about the missing pulse was confirmed by its destination. A heartbeat proves
 * nothing (anyone with database access can write one), a pulse called by hand is logged as manual and is no scheduled
 * cycle, and two jobs that ran in one cycle are one cycle. The proof carries the environment's evidence class: sandbox
 * on staging, live only in production. Once proven it is recorded with its evidence, so pruning the pulse log or a
 * later stale heartbeat changes current health, never the proof.
 *
 * Current health: how long ago the pulse and the monitor last ran against the thresholds the monitor itself uses.
 */
import type pg from "pg";
import { all, one } from "../db/pool";
import { evidenceClassOfEnv, type EvidenceClass } from "../core/types";

/** Sent with a pulse called by hand (the deploy command's installation proof, or a person with the token). */
export const MANUAL_PULSE_HEADER = "x-overvoid-manual-pulse";

export interface UnattendedProof {
  done: boolean;
  evidenceClass: EvidenceClass;
  evidence: string | null;
  waitingOn: string | null;
  provenAt: string | null;
  recorded: boolean;
}

const iso = (d: unknown) => new Date(d as string).toISOString();

/** A current global operating choice in seconds, read as the monitor reads it (ov.choice_seconds). */
async function choiceSeconds(c: pg.PoolClient, key: string): Promise<number | null> {
  const r = await one(c, `select (value #>> '{}')::numeric as v from ov.operating_choices where key = $1 and scope = 'global' and superseded_at is null order by version desc limit 1`, [key]);
  return r?.v === null || r?.v === undefined ? null : Number(r.v);
}

async function envClassOf(c: pg.PoolClient): Promise<EvidenceClass> {
  return evidenceClassOfEnv((await one(c, `select name from ov.env_identity where id = 1`))?.name ?? null);
}

/** Proof of unattended operation for this environment's evidence class: the recorded proof, else what the records show now. */
export async function unattendedProof(c: pg.PoolClient): Promise<UnattendedProof> {
  const evidenceClass = await envClassOf(c);
  const rec = await one(c, `select proven_at, evidence from ov.operating_proofs where stage = 'unattended' and evidence_class = $1`, [evidenceClass]);
  if (rec) return { done: true, evidenceClass, evidence: String(rec.evidence?.text ?? ""), waitingOn: null, provenAt: iso(rec.proven_at), recorded: true };
  return { ...(await computeUnattended(c, evidenceClass)), recorded: false };
}

async function computeUnattended(c: pg.PoolClient, evidenceClass: EvidenceClass): Promise<Omit<UnattendedProof, "recorded"> & { detail: Record<string, unknown> | null }> {
  // Two calls of the host scheduler are at least one registered period apart; half of it is the jitter the pulse gate
  // already allows (src/engine/tick.ts pulseDue), so duplicate deliveries of one call are not two cycles.
  const reg = await one(c, `select value from ov.settings where key = 'scheduler.registered_pulse_seconds'`);
  const period = Number(reg?.value) > 0 ? Number(reg!.value) : await choiceSeconds(c, "scheduler.pulse_interval_seconds");
  const minGapMs = period && period > 0 ? (period / 2) * 1000 : 1;
  const cycles = await all(
    c,
    `select p.at from ov.pulse_log p
      where p.via = 'pulse' and exists (
        select 1 from jsonb_to_recordset(case when jsonb_typeof(p.jobs) = 'array' then p.jobs else '[]'::jsonb end) as j(id uuid, lease int)
          join ov.job_runs r on r.job_id = j.id and r.lease_no = j.lease
         where r.outcome = 'done' and r.finished_at is not null)
      order by p.at`,
  );
  const first = cycles[0] ? new Date(cycles[0].at) : null;
  const second = first ? cycles.map((r) => new Date(r.at)).find((d) => d.getTime() - first.getTime() >= minGapMs) ?? null : null;
  const recovery = await one(
    c,
    `select r.requested_at, (select min(p.at) from ov.pulse_log p where p.via = 'recovery' and p.at >= r.requested_at) as recovered_at
       from ov.recovery_requests r
      where exists (select 1 from ov.pulse_log p where p.via = 'recovery' and p.at >= r.requested_at)
      order by r.requested_at limit 1`,
  );
  const alert = recovery
    ? null
    : await one(
        c,
        `select o.destination, o.confirmed_at from ov.alert_outbox o join ov.incidents i on i.id = o.incident_id
          where i.kind = 'pulse_missing' and o.state = 'confirmed' order by o.confirmed_at nulls last limit 1`,
      );
  const check = recovery
    ? { kind: "recovery", text: `the monitor's recovery request at ${iso(recovery.requested_at)} was run by the recovery route at ${iso(recovery.recovered_at)}`, at: iso(recovery.recovered_at) }
    : alert
      ? { kind: "alert", text: `a pulse_missing alert confirmed by its destination (${alert.destination})${alert.confirmed_at ? ` at ${iso(alert.confirmed_at)}` : ""}`, at: alert.confirmed_at ? iso(alert.confirmed_at) : null }
      : null;
  const waiting: string[] = [];
  if (!first) waiting.push("the first scheduled cycle with stored results (a manual call or a heartbeat does not count)");
  else if (!second) waiting.push("a second scheduled cycle with stored results");
  if (!check) {
    const unconfigured = (await choiceSeconds(c, "monitor.pulse_late_after_seconds")) === null || (await choiceSeconds(c, "monitor.incident_after_seconds")) === null;
    waiting.push(`the missed-run check: the monitor's recovery of a missed pulse, or an alert the destination confirmed${unconfigured ? " (the monitor has no recorded thresholds, so it can ask for neither)" : ""}`);
  }
  if (waiting.length) return { done: false, evidenceClass, evidence: null, waitingOn: waiting.join("; "), provenAt: null, detail: null };
  const times = [first!, second!].map((d) => d.toISOString());
  const provenAt = [times[1]!, check!.at].filter((x): x is string => !!x).sort().at(-1)!;
  const text = `2 scheduled cycles with stored results (${times.join(", ")}); missed-run check: ${check!.text}`;
  return { done: true, evidenceClass, evidence: text, waitingOn: null, provenAt, detail: { text, cycles: times, check } };
}

/**
 * Record the proof once it holds (the pulse calls this every cycle). Idempotent: the first proof for an evidence class
 * stays as it was recorded.
 */
export async function recordUnattendedProof(c: pg.PoolClient): Promise<boolean> {
  const evidenceClass = await envClassOf(c);
  if (await one(c, `select 1 from ov.operating_proofs where stage = 'unattended' and evidence_class = $1`, [evidenceClass])) return false;
  const p = await computeUnattended(c, evidenceClass);
  if (!p.done || !p.detail) return false;
  const r = await c.query(`insert into ov.operating_proofs (stage, evidence_class, proven_at, evidence) values ('unattended', $1, $2, $3) on conflict do nothing`, [evidenceClass, p.provenAt, p.detail]);
  return !!r.rowCount;
}

export interface Health {
  pulse: { state: "current" | "late" | "never" | "unknown"; at: string | null; ageSeconds: number | null; lateAfterSeconds: number | null; via: string | null };
  monitor: { state: "current" | "stale" | "never" | "unconfigured"; at: string | null; ageSeconds: number | null; staleAfterSeconds: number | null };
}

/**
 * Current health, never proof: the pulse is late past the monitor's own late threshold; the monitor is stale past the
 * age at which the pulse raises monitor_missing (src/engine/tick.ts); a monitor without its thresholds is unconfigured
 * however recently it ran.
 */
export async function currentHealth(c: pg.PoolClient, now: Date): Promise<Health> {
  const beats = await all(c, `select name, at, detail from ov.heartbeats where name in ('tick', 'monitor')`);
  const age = (at: unknown) => Math.round((now.getTime() - new Date(at as string).getTime()) / 1000);
  const late = await choiceSeconds(c, "monitor.pulse_late_after_seconds");
  const stale = await choiceSeconds(c, "monitor.incident_after_seconds");
  const tick = beats.find((b) => b.name === "tick");
  const mon = beats.find((b) => b.name === "monitor");
  const unconfigured = late === null || stale === null || !!(await one(c, `select 1 from ov.incidents where kind = 'monitor_unconfigured' and closed_at is null`));
  const pulseAge = tick ? age(tick.at) : null;
  const monAge = mon ? age(mon.at) : null;
  return {
    pulse: {
      state: pulseAge === null ? "never" : late === null ? "unknown" : pulseAge > late ? "late" : "current",
      at: tick ? iso(tick.at) : null, ageSeconds: pulseAge, lateAfterSeconds: late, via: tick?.detail?.via ?? null,
    },
    monitor: {
      state: unconfigured ? "unconfigured" : monAge === null ? "never" : monAge > stale! ? "stale" : "current",
      at: mon ? iso(mon.at) : null, ageSeconds: monAge, staleAfterSeconds: stale,
    },
  };
}
