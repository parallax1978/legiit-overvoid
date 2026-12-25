/**
 * What production knows beyond the opportunity when it briefs a writer (D-070): what people taught Overvoid (standing
 * instructions, pieces they praised or rejected, what somebody asked to change in this piece), the current marketing
 * strategy's reading of the product and its buyers, and the campaign the piece belongs to.
 *
 * Everything here is typed text written by Legiit's own people or by Overvoid's own roles. What people in public
 * wrote reaches the strategist only as evidence quotes (produce.ts), never as guidance.
 */
import type pg from "pg";
import { all, one } from "../../db/pool";
import { findRecruitmentWording } from "../../core/policy/seller-rule";
import type { Approach } from "../../core/editorial";

export interface Taught {
  guidance: string[];
  examples: { good: string[]; bad: string[] };
  feedback: string[];
}

export interface BriefContext {
  taught: Taught;
  strategy: { positioning: string; audience: string; theme: string } | null;
  campaign: { title: string; concept: string; role: string; audience: string; positioning: string } | null;
  /** What the campaign's plan fixed for this piece; the strategist's brief is brought in line with it in code. */
  planned: { approach: Approach | null; sell: "none" | "soft" | "direct" | null; register: "serious" | "dry" | "playful" | null } | null;
  /** The strategy version and campaign the piece was briefed under, for its record. */
  refs: { strategyVersion: number | null; campaignId: string | null; assetKey: string | null };
}

/** The scope of editorial preferences and examples in ov.shared_instructions. */
export const EDITORIAL_SCOPE = "editorial";
const clean = (t: unknown, max: number): string => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, max);
/** An instruction worded as recruitment is never shown to a model (OD-09, OD-10), whoever stored it. */
const safe = (t: string): boolean => t.length > 0 && findRecruitmentWording({ instruction: t }).length === 0;

/**
 * What people taught Overvoid that applies to this piece: shared instructions for everything, for its family or its
 * channel, editorial preferences, examples (those of the same form first), and what somebody asked to change in it.
 */
export async function taughtFor(c: pg.PoolClient, wo: { family: string; channel: string; form: string; meta?: Record<string, any> | null }): Promise<Taught> {
  const rows = await all(
    c,
    `select scope, text, structured from ov.shared_instructions where active and scope = any($1) order by created_at desc limit 80`,
    [["global", EDITORIAL_SCOPE, `family:${wo.family}`, `channel:${wo.channel}`]],
  );
  const kindOf = (r: any): string => (r.scope === EDITORIAL_SCOPE ? String(r.structured?.kind ?? "preference") : "instruction");
  const guidance = rows.filter((r) => ["instruction", "preference"].includes(kindOf(r))).map((r) => clean(r.text, 600)).filter(safe).slice(0, 12);
  const examples = (kind: string) =>
    rows
      .filter((r) => kindOf(r) === kind)
      // Same form first: a praised article says more about the next article than a praised post does.
      .sort((a, b) => Number(b.structured?.origin?.form === wo.form) - Number(a.structured?.origin?.form === wo.form))
      .map((r) => clean(r.text, 800))
      .filter(safe)
      .slice(0, 3);
  // What a person asked to change in this piece (rework.ts): a request to write it again or to take another angle.
  // An approval, a rejection or their own wording asks the writer for nothing, so those are not passed on.
  const asked = (f: any): string => {
    const note = clean(f?.note, 760);
    if (f?.kind === "angle") return note ? `Take a different angle: ${note}` : "Take a different angle from the last version.";
    if (f?.kind === "rewrite") return note || "Write it again: the last version did not work.";
    return f?.kind ? "" : note;
  };
  const feedback = (Array.isArray(wo.meta?.feedback) ? wo.meta!.feedback : []).map(asked).filter(safe).slice(-5);
  return { guidance, examples: { good: examples("example_good"), bad: examples("example_bad") }, feedback };
}

/** The current strategy's reading for this piece, and its campaign when it belongs to one. */
export async function strategyFor(
  c: pg.PoolClient,
  wo: { products?: string[] | null; evidence_class?: string | null },
  opp: { meta?: Record<string, any> | null } | null,
): Promise<Pick<BriefContext, "strategy" | "campaign" | "planned" | "refs">> {
  const product = (wo.products?.[0] as string | undefined) ?? null;
  const s = await one(c, `select version, body from ov.strategies where evidence_class = $1 order by version desc limit 1`, [wo.evidence_class ?? "live"]);
  const body = (s?.body ?? null) as null | { positioning?: any[]; audiences?: any[]; themes?: any[] };
  const themeId = typeof opp?.meta?.themeId === "string" ? opp.meta.themeId : null;
  const theme = body?.themes?.find((t) => (themeId ? t.id === themeId : t.product === product && t.status === "pursue")) ?? null;
  const audience = body?.audiences?.find((a) => (theme ? a.id === theme.audienceId : a.product === product)) ?? null;
  const positioning = body?.positioning?.find((p) => p.product === product) ?? null;
  const strategy = positioning || audience || theme
    ? {
        positioning: clean(positioning?.statement, 600),
        audience: clean(audience ? `${audience.who}. Their problem: ${audience.problem}. What they want: ${audience.motivation}` : "", 600),
        theme: clean(theme ? `${theme.title}: ${theme.insight}` : "", 400),
      }
    : null;
  const campaignId = typeof opp?.meta?.campaignId === "string" ? opp.meta.campaignId : null;
  const assetKey = typeof opp?.meta?.assetKey === "string" ? opp.meta.assetKey : null;
  const row = campaignId ? await one(c, `select title, proposal from ov.campaigns where id = $1`, [campaignId]) : null;
  const p = (row?.proposal ?? null) as null | Record<string, any>;
  const asset = p?.assets?.find((a: any) => a.key === assetKey) ?? null;
  const campaign = p
    ? {
        title: clean(row!.title, 200),
        concept: clean(`${p.concept?.idea ?? ""}${p.concept?.line ? ` Working line: ${p.concept.line}` : ""}`, 600),
        role: clean(asset?.purpose ?? "", 300),
        audience: clean(`${p.customer ?? ""}. Their problem: ${p.problem ?? ""}`, 400),
        positioning: clean(p.positioning?.statement ?? "", 600),
      }
    : null;
  const planned = p ? { approach: (asset?.approach ?? p.concept?.approach ?? null) as Approach | null, sell: (asset?.sell ?? null) as "none" | "soft" | "direct" | null, register: (p.concept?.register ?? null) as "serious" | "dry" | "playful" | null } : null;
  return { strategy, campaign, planned, refs: { strategyVersion: s ? Number(s.version) : null, campaignId, assetKey } };
}

export async function briefContextFor(
  c: pg.PoolClient,
  wo: { family: string; channel: string; form: string; products?: string[] | null; evidence_class?: string | null; meta?: Record<string, any> | null },
  opp: { meta?: Record<string, any> | null } | null,
): Promise<BriefContext> {
  return { taught: await taughtFor(c, wo), ...(await strategyFor(c, wo, opp)) };
}

/** `taught` as a role is given it: empty parts are left out, so a piece nobody taught anything for costs no tokens. */
export function taughtInput(t: Taught): { guidance?: string[]; examples?: { good: string[]; bad: string[] }; feedback?: string[] } | undefined {
  const out = {
    ...(t.guidance.length ? { guidance: t.guidance } : {}),
    ...(t.examples.good.length || t.examples.bad.length ? { examples: t.examples } : {}),
    ...(t.feedback.length ? { feedback: t.feedback } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}
