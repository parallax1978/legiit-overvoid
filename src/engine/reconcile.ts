/**
 * The reconciler, running under its own database role, is the only writer of delivery states:
 * submitted → confirmed by a provider read → verified (public: signed-out fetch; private: provider evidence).
 * An action that cannot be confirmed becomes `unverified`: never retried automatically, never counted.
 */
import { afterPaidVerified } from "./pipeline/paid";
import type { Handler } from "./runner";
import { envClass } from "./deps";
import { one } from "../db/pool";
import { enqueue, stopMark } from "./jobs";
import { loadChoices, num, numOrNull } from "./choices";
import type { ActionRow } from "./action-model";
import { linkFree, recordAwareness } from "../measurement/awareness";

/**
 * The capability status a verified action earns for its operation, or null when the run proves nothing about the
 * provider. Only production may call real provider hosts (environment identity, src/core/policy/engine.ts), so only a
 * production delivery is evidence about the provider; an emulator run is evidence about the software.
 */
export function capabilityAfterVerified(env: { name: string; targetKind: "real" | "emulator" }): "verified_live" | null {
  return env.name === "production" && env.targetKind === "real" ? "verified_live" : null;
}

export const reconcileHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const env = envClass(deps);
  const actionId = String(ctx.job.payload.actionId);
  const probeNo = Number(ctx.job.payload.probe ?? 0);
  const a = await deps.db.tx("ov_reconciler", (c) => one<ActionRow & { submitted_at: Date | null }>(c, `select * from ov.actions where id = $1`, [actionId]));
  if (!a || !["submitted", "uncertain", "delivered_not_public"].includes(a.state)) return { kind: "done", result: { skip: a?.state ?? "missing" } };
  const reg = deps.providers.op(a.operation);
  if (!reg) return { kind: "dead", error: "no adapter" };
  const acct = await deps.db.tx("ov_reconciler", (c) => one(c, `select external_id from ov.accounts where id = $1`, [a.account_id]));
  ctx.usage.providerCalls++;
  const r = await reg.adapter.reconcile(deps.providerCtx, { operation: a.operation, accountId: a.account_id ?? "", externalAccountId: acct?.external_id ?? "", actionKey: a.action_key, externalId: a.external_id, contentHash: a.content_hash, publicUrl: a.public_url, payload: a.payload?.request ?? {} });
  return ctx.tx("ov_reconciler", async (c) => {
    const choices = await loadChoices(c);
    const maxProbes = num(choices, "jobs.max_attempts", ["job_class:reconcile"], now, env);
    const probeMin = numOrNull(choices, "reconcile.probe_after_minutes", [`channel:${a.channel}`], now, env) ?? 0;
    const again = async (why: string) => {
      if (probeNo + 1 >= maxProbes) {
        await c.query(`update ov.actions set state = 'unverified', state_reason = $2 where id = $1`, [a.id, `could not be confirmed: ${why}`]);
        await c.query(`insert into ov.receipts (action_id, kind, evidence, evidence_class) values ($1, 'unverified', $2, $3)`, [a.id, { why, probes: probeNo + 1 }, a.evidence_class]);
        return { kind: "done" as const, result: { unverified: why } };
      }
      await c.query(`insert into ov.receipts (action_id, kind, evidence, evidence_class) values ($1, 'reconcile_probe', $2, $3)`, [a.id, { why, probe: probeNo }, a.evidence_class]);
      await enqueue(c, { key: `reconcile:${a.id}:${a.attempts}:p${probeNo + 1}`, class: "reconcile", payload: { actionId: a.id, channel: a.channel, accountId: a.account_id, probe: probeNo + 1, ...stopMark(a) }, dueAt: new Date(now.getTime() + Math.max(1, probeMin) * 60_000 * (probeNo + 1)), fairnessKey: `reconcile:${a.channel}` });
      return { kind: "done" as const, result: { probeAgain: why } };
    };
    switch (r.state) {
      case "verified": {
        await c.query(`update ov.actions set state = 'verified', verified_at = $2, external_id = coalesce($3, external_id), public_url = coalesce($4, public_url), submitted_at = coalesce(submitted_at, $2) where id = $1`, [a.id, now, r.externalId ?? null, r.publicUrl ?? null]);
        const kind = reg.spec.verification === "private_evidence" ? "private_evidence" : "public_verified";
        await c.query(`insert into ov.receipts (action_id, kind, evidence, external_id, evidence_class) values ($1, $2, $3, $4, $5)`, [a.id, kind, r.evidence, r.externalId ?? a.external_id, a.evidence_class]);
        // A public original with no link is link-free awareness, never a visit (a linked post is measured by its visits).
        if (kind === "public_verified" && a.kind === "original" && linkFree(a.payload?.request)) {
          await recordAwareness(c, { actionId: a.id, kind: "own_post", url: r.publicUrl ?? a.public_url ?? `${a.operation}:${r.externalId ?? a.external_id}`, outlet: a.account_id ?? a.channel, now });
        }
        // The first confirmed real action promotes the operation's capability status by itself (plan 9.16). Emulator
        // runs prove nothing about the provider and promote nothing; a blocked, degraded or review-pending status is
        // never lifted here.
        const promoted = capabilityAfterVerified(deps.env);
        if (promoted && a.account_id) {
          await c.query(
            `update ov.capability_status set status = $3, last_check_at = $4
              where operation = $1 and account_id = $2 and status in ('implemented_unverified', 'tested_in_sandbox')`,
            [a.operation, a.account_id, promoted, now],
          );
        }
        if (a.decision_item_id) await c.query(`update ov.decision_items set state = 'sent' where id = $1 and state = 'approved'`, [a.decision_item_id]);
        await enqueue(c, { key: `measure:${a.id}:0`, class: "measure", payload: { actionId: a.id, channel: a.channel, accountId: a.account_id, round: 0 }, dueAt: now, fairnessKey: `measure:${a.channel}` });
        await afterPaidVerified(c, a, now);
        return { kind: "done", result: { verified: true } };
      }
      case "delivered_not_public":
        if (a.state !== "delivered_not_public") {
          await c.query(`update ov.actions set state = 'delivered_not_public' where id = $1`, [a.id]);
          await c.query(`insert into ov.receipts (action_id, kind, evidence, evidence_class) values ($1, 'delivered_not_public', $2, $3)`, [a.id, r.evidence, a.evidence_class]);
        }
        return again("not public");
      case "submitted":
        await c.query(`insert into ov.receipts (action_id, kind, evidence, evidence_class) values ($1, 'provider_confirmed', $2, $3)`, [a.id, r.evidence, a.evidence_class]);
        if (a.state === "uncertain") await c.query(`update ov.actions set state = 'submitted', external_id = coalesce(external_id, $2) where id = $1`, [a.id, (r.evidence as any).externalId ?? null]);
        // The adapter's reason the public check could not run yet (for X, no app-only token) is kept, so an action that
        // ends unverified says what was missing.
        return again(typeof (r.evidence as { publicCheck?: unknown })?.publicCheck === "string" ? `public check pending (${(r.evidence as { publicCheck: string }).publicCheck})` : "public check pending");
      case "not_found":
        if (a.state === "uncertain") {
          // The provider has no record matching the embedded key: the earlier call did not take effect. Still never resend
          // automatically: an unconfirmed action stays unverified and the work order may produce new work.
          return again("no matching record");
        }
        return again("created object not found");
      case "failed":
        await c.query(`update ov.actions set state = 'failed', state_reason = 'provider reports failure' where id = $1`, [a.id]);
        await c.query(`insert into ov.receipts (action_id, kind, evidence, evidence_class) values ($1, 'failed', $2, $3)`, [a.id, r.evidence, a.evidence_class]);
        return { kind: "done", result: { failed: true } };
      default:
        return again("provider read inconclusive");
    }
  });
};
