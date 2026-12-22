/**
 * Lasting lessons (D-047): the history of every conclusion learning reaches.
 *
 * A lesson is never ended by time. Each learning pass (on its recorded cadence) re-evaluates every active lesson
 * against the verified results in its scope, and the evidence state it finds is kept on the lesson (`review`) and, when
 * it changes, in the lesson's append-only history (`ov.lesson_events`):
 * - confirmed: a comparison meeting the recorded minimum sample still supports the lesson;
 * - not_contradicted: the work that applied it is not significantly below the arm it replaced;
 * - inconclusive: a comparison meeting the sample finds no significant difference between the arms, and the
 *   difference it measures is consistent with the one the lesson was learned from (effectContradicted, D-050);
 * - insufficient: new evidence exists but is below the recorded sample, so nothing can be concluded from it;
 * - no_recent_evidence: no verified result in the lesson's scope within the results window.
 * None of these five changes the lesson: it stays in force. A conclusion changes only on adequate evidence (D-050):
 * - contradicted: later results at the sample measure a difference significantly smaller than the one it rests on
 *   (for an audience-fit lesson this clears the fit, recorded as fit_cleared with those grounds);
 * - invalidated: the results it was learned from, read again, no longer show it (a corrected or late reading, or
 *   results since found not delivered);
 * - replaced or reversed: a later comparison prefers another arm significantly; rolled back: the work that applied
 *   it fell significantly below the arm it replaced.
 * Each change is recorded with its reason and the aggregate figures behind it ('withdrawn' remains only for history
 * recorded before D-050). The history holds aggregates only (arms, means, samples, z), never content.
 */
import type pg from "pg";
import { all, one } from "../../db/pool";

export type ReviewOutcome = "confirmed" | "not_contradicted" | "inconclusive" | "insufficient" | "no_recent_evidence";
export type LessonEventKind = ReviewOutcome | "learned" | "promoted" | "rolled_back" | "withdrawn" | "contradicted" | "invalidated" | "replaced" | "reversed" | "fit_cleared" | "reinstated";

/** How strongly a re-evaluation spoke: a stronger finding in one step of a pass is not overwritten by a weaker one. */
const STRENGTH: Record<ReviewOutcome, number> = { no_recent_evidence: 0, insufficient: 1, inconclusive: 2, not_contradicted: 3, confirmed: 4 };

export interface Review {
  outcome: ReviewOutcome;
  detail: string;
  /** Aggregates behind the finding (sample sizes, means, z), where a comparison ran. */
  figures?: Record<string, unknown>;
}

/** The findings of one learning pass, per lesson, keeping the strongest. */
export class Reviews {
  private readonly found = new Map<string, Review>();
  note(lessonId: string, r: Review): void {
    const prev = this.found.get(lessonId);
    if (!prev || STRENGTH[r.outcome] > STRENGTH[prev.outcome]) this.found.set(lessonId, r);
  }
  get(lessonId: string): Review | undefined {
    return this.found.get(lessonId);
  }
}

export async function lessonEvent(
  c: pg.PoolClient,
  e: { lessonId: string; kind: LessonEventKind; before: string | null; after: string; detail: Record<string, unknown>; evidenceClass: string; at: Date },
): Promise<void> {
  await c.query(`insert into ov.lesson_events (lesson_id, at, kind, status_before, status_after, detail, evidence_class) values ($1, $2, $3, $4, $5, $6, $7)`, [e.lessonId, e.at, e.kind, e.before, e.after, e.detail, e.evidenceClass]);
}

/** Change a lesson's status on evidence, keeping the reason on the lesson and in its history. */
export async function changeLesson(
  c: pg.PoolClient,
  l: { id: string; status?: string; evidence_class: string },
  to: string,
  kind: Extract<LessonEventKind, "rolled_back" | "contradicted" | "invalidated" | "replaced" | "reversed" | "fit_cleared">,
  detail: Record<string, unknown>,
  now: Date,
): Promise<void> {
  const before = l.status ?? "active";
  await c.query(`update ov.lessons set status = $2, evidence = evidence || $3 where id = $1`, [l.id, to, { [kind]: detail.why ?? kind, at: now.toISOString() }]);
  await lessonEvent(c, { lessonId: l.id, kind, before, after: to, detail, evidenceClass: l.evidence_class, at: now });
}

/** The latest earlier lesson on the same question (scope and dimension), whatever its status: the one a new lesson follows. */
export async function previousOnQuestion(c: pg.PoolClient, scope: string, dimension: string): Promise<{ id: string; status: string; prefer: any; rollback_trigger: any; baseline: any } | null> {
  return (await one(c, `select id, status, prefer, rollback_trigger, baseline from ov.lessons where scope = $1 and dimension = $2 order by created_at desc, id desc limit 1`, [scope, dimension])) ?? null;
}

/** The arm a variant lesson set aside (the one its comparison found worse). */
export function setAsideArm(l: { rollback_trigger?: any; baseline?: any } | null): string | null {
  return l?.rollback_trigger?.belowArm ?? l?.baseline?.loser?.arm ?? null;
}

/**
 * Record the pass's findings on every active lesson it may judge: the evidence state goes on the lesson, and into its
 * history when it differs from the state recorded before. A lesson the pass found nothing about is either without any
 * verified result in its scope in the window (no recent evidence) or with results that reached no comparison on its
 * question (insufficient).
 */
export async function recordReviews(c: pg.PoolClient, reviews: Reviews, classes: ReadonlyArray<string>, scopesWithResults: ReadonlySet<string>, windowDays: number, now: Date): Promise<Record<ReviewOutcome, number>> {
  const counts: Record<ReviewOutcome, number> = { confirmed: 0, not_contradicted: 0, inconclusive: 0, insufficient: 0, no_recent_evidence: 0 };
  const active = await all(c, `select id, scope, dimension, review, evidence_class from ov.lessons where status = 'active' and evidence_class = any($1)`, [classes]);
  for (const l of active) {
    const r: Review =
      reviews.get(l.id) ??
      (scopesWithResults.has(l.scope)
        ? { outcome: "insufficient", detail: `verified results exist in ${l.scope} within the last ${windowDays} days, but no comparison on ${l.dimension ?? "this question"} reached the recorded minimum sample; the lesson stays in force` }
        : { outcome: "no_recent_evidence", detail: `no verified result in ${l.scope} within the last ${windowDays} days; absence of evidence is not evidence that it stopped working, so the lesson stays in force` });
    counts[r.outcome]++;
    const review = { outcome: r.outcome, detail: r.detail, ...(r.figures ? { figures: r.figures } : {}), at: now.toISOString() };
    await c.query(`update ov.lessons set review = $2, reviewed_at = $3 where id = $1`, [l.id, review, now]);
    if (l.review?.outcome !== r.outcome) await lessonEvent(c, { lessonId: l.id, kind: r.outcome, before: "active", after: "active", detail: { why: r.detail, ...(r.figures ? { figures: r.figures } : {}), previously: l.review?.outcome ?? null }, evidenceClass: l.evidence_class, at: now });
  }
  return counts;
}
