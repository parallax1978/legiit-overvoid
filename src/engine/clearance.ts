/**
 * Model clearance of the exact outgoing message (D-044).
 *
 * Production records, for every asset version, the seller-rule classifier's and the reviewer's verdicts on the texts
 * and links the provider will receive, bound by the hash of that surface (src/core/clearance.ts) and by the
 * certificates they ran under. Dispatch, at the send and at every retry:
 *
 * - reuses a clearance of the action's current surface whose two certificates are still valid: no model call;
 * - otherwise (the message changed after review, a classifier or reviewer qualification was revoked) runs both checks
 *   again on exactly what now goes out, before the action is evaluated, and records that clearance;
 * - blocks the version for good when any clearance of it found recruitment (no later verdict lifts it, OD-10);
 * - writes the work again when the reviewer fails the message as it now goes out, or when a model whose output is in
 *   the version (strategist, writer, localiser, designer) is no longer qualified.
 *
 * A version no model wrote or cleared needs none: production always runs both checks, so every version it makes has
 * certificates; versions without any are test fixtures, judged by the code checks alone, as with the certificate.
 */
import type pg from "pg";
import { MODEL_REVIEWS } from "./model-review";
import { all, one } from "../db/pool";
import type { JobCtx } from "./runner";
import type { ActionRow } from "./action-model";
import { runRole, RoleRefused, type RoleRun } from "../roles/harness";
import { ROLE_SPECS, untrusted } from "../roles/specs";
import { WRITING_TEST } from "../roles/writing-test";
import { classifierText, otherSurfaces, outgoingSurface, surfaceHash, type OutgoingSurface } from "../core/clearance";
import { channelRules, conversationForReview, reviewAudience, verifiedFactsFor } from "./pipeline/produce";

/** Kinds that carry no creative: nothing is shown to anyone, so there is nothing to clear. */
const NO_CREATIVE = new Set(["read", "internal", "paid_pause", "paid_reduce"]);
/** Capabilities whose certificates clear a message rather than write it. */
const CLEARING = new Set(["classify", "review"]);
/** Refusals that mean no configured model may take the check at its tier: the action waits, never on a weaker model. */
export const NO_MODEL_CODES = ["no_model", "no_model_choice", "not_certified", "no_qualified_model", "test_double_in_production"];

export interface ClearanceState {
  hash: string;
  surface: OutgoingSurface;
  /** A clearance of this version found recruitment (the classifier, or the reviewer's seller_recruitment defect). */
  recruits: { reason: string } | null;
  /** A clearance of the current surface whose two certificates are valid and that passed. */
  cleared: boolean;
  /** The latest valid clearance of the current surface failed review (and none passed). */
  reviewFailed: { defects: Array<{ code: string; detail: string }> } | null;
  /** Certificates of the models whose output is in the version that are no longer valid (or were never issued). */
  revokedWriters: string[];
}

type VersionRow = { id: string; model_cert_hash: string | null; inputs: Record<string, any> | null };

/** Every certificate hash a version records, with the designer runs' read from their run records. */
async function recordedCertificates(c: pg.PoolClient, av: VersionRow): Promise<string[]> {
  const i = av.inputs ?? {};
  const designer: string[] = Array.isArray(i.designer) ? i.designer.map(String) : [];
  const fromRuns = designer.length ? (await all(c, `select cert_hash from ov.role_runs where id = any($1) and cert_hash is not null`, [designer])).map((r) => String(r.cert_hash)) : [];
  const hashes = [av.model_cert_hash, ...(Array.isArray(i.certs) ? i.certs : []), ...(Array.isArray(i.modelRuns) ? i.modelRuns.map((r: { certHash?: unknown }) => r?.certHash) : []), ...fromRuns];
  return [...new Set(hashes.filter((h): h is string => typeof h === "string" && h.length > 0))];
}

/** The certificate hashes a version's writing runs were recorded under: its copy, and any run of a writing role. */
function writerCertificates(av: VersionRow): Set<string> {
  const runs: Array<{ role?: unknown; certHash?: unknown }> = Array.isArray(av.inputs?.modelRuns) ? av.inputs!.modelRuns : [];
  const writing = (role: unknown) => role === "responder" || (ROLE_SPECS as Record<string, { capability?: string }>)[String(role)]?.capability === "write";
  const hashes = [av.model_cert_hash, ...runs.filter((r) => writing(r?.role)).map((r) => r?.certHash)];
  return new Set(hashes.filter((h): h is string => typeof h === "string" && h.length > 0));
}

/** Whether the action's message needs a model clearance, and the state of it. Null when none is needed. */
export async function clearanceState(c: pg.PoolClient, a: Pick<ActionRow, "kind" | "asset_version_id" | "payload">): Promise<ClearanceState | null> {
  if (!a.asset_version_id || NO_CREATIVE.has(a.kind)) return null;
  const av = await one<VersionRow>(c, `select id, model_cert_hash, inputs from ov.asset_versions where id = $1`, [a.asset_version_id]);
  if (!av) return null;
  const hashes = await recordedCertificates(c, av);
  if (!hashes.length) return null;
  const certs = await all(c, `select cert_hash, capability, valid from ov.model_certificates where cert_hash = any($1)`, [hashes]);
  const byHash = new Map(certs.map((r) => [String(r.cert_hash), r]));
  // No writing test decides what goes out (D-100): the certificate a writer's copy was recorded under is not asked
  // for. Every other run in the version is still held to a certificate that stands.
  const writers = WRITING_TEST ? new Set<string>() : writerCertificates(av);
  const revokedWriters = hashes.filter((h) => {
    const r = byHash.get(h);
    if (r && CLEARING.has(String(r.capability))) return false;
    if (writers.has(h)) return false;
    return !r || !r.valid;
  });
  const surface = outgoingSurface(a.payload);
  const hash = surfaceHash(surface);
  const rows = await all(
    c,
    `select k.surface_hash, k.recruits, k.classifier_reason, k.review_pass, k.review, k.created_at,
            coalesce(mc.valid, false) and (k.recruits or k.reviewer_cert_hash is null or coalesce(mr.valid, false)) as certs_valid
       from ov.clearances k
       left join ov.model_certificates mc on mc.cert_hash = k.classifier_cert_hash
       left join ov.model_certificates mr on mr.cert_hash = k.reviewer_cert_hash
      where k.asset_version_id = $1
      order by k.created_at desc`,
    [av.id],
  );
  const recruitmentDefect = (r: any) => (Array.isArray(r.review?.defects) ? r.review.defects : []).find((d: { code?: string }) => d?.code === "seller_recruitment");
  const blocking = rows.find((r) => r.recruits || recruitmentDefect(r));
  const recruits = blocking ? { reason: blocking.recruits ? String(blocking.classifier_reason ?? "the seller-rule classifier found recruitment") : `review: ${recruitmentDefect(blocking)?.detail ?? "seller recruitment"}` } : null;
  const current = rows.filter((r) => r.surface_hash === hash && r.certs_valid);
  // A surface the classifier cleared is cleared when no review ran on it (D-098); an earlier failed review still stands.
  const cleared = current.some((r) => !r.recruits && (r.review_pass === true || (!MODEL_REVIEWS && r.review_pass === null)));
  const failed = !cleared ? current.find((r) => !r.recruits && r.review_pass === false) : undefined;
  return { hash, surface, recruits, cleared, reviewFailed: failed ? { defects: Array.isArray(failed.review?.defects) ? failed.review.defects : [] } : null, revokedWriters };
}

/** Record a clearance: the classifier's verdict and, where it ran, the reviewer's, on one surface. Evidence only. */
export async function recordClearance(
  c: pg.PoolClient,
  i: { assetVersionId: string; surfaceHash: string; classifier: RoleRun<{ recruits: boolean; reasons: string[] }>; review: RoleRun<{ pass: boolean; score: number; defects: Array<{ code: string; detail: string }> }> | null; source: "produce" | "dispatch"; actionId: string | null },
): Promise<void> {
  // A run with no certificate cannot clear anything: nothing is recorded, and dispatch runs the checks again.
  // With no model review (D-098) the classifier's verdict is the whole clearance.
  if (!i.classifier.certHash || (MODEL_REVIEWS && !i.classifier.output.recruits && !i.review?.certHash)) return;
  await c.query(
    `insert into ov.clearances (asset_version_id, surface_hash, classifier_run_id, classifier_cert_hash, recruits, classifier_reason, reviewer_run_id, reviewer_cert_hash, review_pass, review, source, action_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      i.assetVersionId, i.surfaceHash, i.classifier.runId, i.classifier.certHash, i.classifier.output.recruits, i.classifier.output.reasons.join("; ").slice(0, 1000) || null,
      i.review?.runId ?? null, i.review?.certHash ?? null, i.review ? i.review.output.pass : null, i.review ? { score: i.review.output.score, defects: i.review.output.defects } : {},
      i.source, i.actionId,
    ],
  );
}

/**
 * Run both checks on exactly what the action now sends and record the clearance (dispatch, before the action is
 * evaluated). The reviewer is given the brief recorded with the version and the facts as they are verified now. A
 * recruitment verdict needs no review. Throws RoleRefused when no qualified model may run a check, and the provider's
 * error on an outage (the job's retry backoff applies); nothing is sent meanwhile.
 */
export async function clearAtDispatch(ctx: JobCtx, a: ActionRow, state: ClearanceState): Promise<void> {
  const { deps } = ctx;
  const ctxRows = await ctx.tx("ov_app", async (c) => {
    const av = await one(c, `select inputs, content from ov.asset_versions where id = $1`, [a.asset_version_id]);
    const wo = a.work_order_id ? await one(c, `select id, angle, role, form, audience, destination_url, evidence, meta from ov.work_orders where id = $1`, [a.work_order_id]) : null;
    const { facts } = await verifiedFactsFor(c, wo ?? {}, ctx.now);
    return { av, wo, facts };
  });
  const p = a.payload ?? {};
  const recorded = (ctxRows.av?.inputs?.review ?? {}) as { angle?: string; audience?: string; cta?: string; requiredLines?: string[] };
  const cta = recorded.cta ?? (typeof p.ctas?.[0]?.type === "string" ? p.ctas[0].type : "none");
  const taskKey = `clearance:${a.id}:${state.hash}`;
  const classifier = await runRole(deps, "seller_rule_classifier", { creative: untrusted(classifierText(state.surface), "own_draft"), ctaText: cta, destinationTitle: null }, { purpose: "live", jobId: ctx.job.id, usage: ctx.usage, taskKey });
  let review: RoleRun<{ pass: boolean; score: number; defects: Array<{ code: string; detail: string }> }> | null = null;
  if (MODEL_REVIEWS && !classifier.output.recruits) {
    const text = typeof p.text === "string" ? p.text : "";
    const title = typeof p.title === "string" ? p.title : null;
    const headlines: string[] = Array.isArray(p.ad?.headlines) ? p.ad.headlines.map(String) : [];
    const descriptions: string[] = Array.isArray(p.ad?.descriptions) ? p.ad.descriptions.map(String) : [];
    const altText = typeof p.request?.altText === "string" && p.request.altText ? p.request.altText : undefined;
    const other = otherSurfaces(state.surface, { title, text, headlines, descriptions, altText, exclude: [cta] });
    const conversation = ctxRows.wo ? conversationForReview(ctxRows.wo) : null;
    review = await runRole(
      deps,
      "reviewer",
      {
        asset: { channel: a.channel, form: String(ctxRows.wo?.form ?? ctxRows.av?.content?.form ?? "post"), title, text, ...(headlines.length ? { headlines } : {}), ...(descriptions.length ? { descriptions } : {}), ...(altText ? { altText } : {}), ...(recorded.requiredLines?.length ? { requiredLines: recorded.requiredLines } : {}), ...(other.length ? { otherSurfaces: other } : {}) },
        ...(conversation ? { conversation } : {}),
        brief: { angle: recorded.angle ?? String(ctxRows.wo?.angle ?? ""), audience: recorded.audience ?? (ctxRows.wo ? reviewAudience(ctxRows.wo) : ""), cta },
        facts: ctxRows.facts,
        rules: channelRules(a.channel),
      },
      { purpose: "live", jobId: ctx.job.id, usage: ctx.usage, taskKey },
    );
  }
  await ctx.tx("ov_app", (c) => recordClearance(c, { assetVersionId: a.asset_version_id!, surfaceHash: state.hash, classifier, review, source: "dispatch", actionId: a.id }));
}

export function isNoModel(e: unknown): e is RoleRefused {
  return e instanceof RoleRefused && NO_MODEL_CODES.includes(e.code);
}
