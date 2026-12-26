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
import { carriedCites, citedItems, citedText, type CitedRefs } from "../../web/dashboard/cited";
import { plannedPage } from "./planned-page";

export interface Taught {
  guidance: string[];
  examples: { good: string[]; bad: string[] };
  feedback: string[];
}

export interface BriefContext {
  taught: Taught;
  strategy: { positioning: string; audience: string; theme: string } | null;
  /**
   * The campaign as the piece's writers are given it. Its plan cites what it rests on by short ids (e1, s5, f61) that
   * only the planner was given: here each one reads as on the campaign's screen ("statement 1"), and `research` holds
   * the items so cited, one line each, so the words point at something the writer can read (D-092).
   */
  campaign: { title: string; concept: string; role: string; audience: string; positioning: string; research?: string[] } | null;
  /** The piece's own angle in the same words, when it belongs to a campaign. */
  angle: string | null;
  /** The label of each statement among `campaign.research` ("statement 1"), by the finding it was read from. */
  statements: Record<string, string>;
  /**
   * What the campaign's plan fixed for this piece; the strategist's brief is brought in line with it in code. `page`
   * is the verified page the plan names for the piece (strategy-campaign.ts plannedPage), or null.
   */
  planned: { approach: Approach | null; sell: "none" | "soft" | "direct" | null; register: "serious" | "dry" | "playful" | null; page: string | null } | null;
  /** The strategy version and campaign the piece was briefed under, for its record. */
  refs: { strategyVersion: number | null; campaignId: string | null; assetKey: string | null };
}

/** How many cited items a piece's writers are given: what the texts handed to them point at, never the whole research. */
const RESEARCH_LINES = 8;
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
  wo: { products?: string[] | null; evidence_class?: string | null; angle?: string | null },
  opp: { meta?: Record<string, any> | null } | null,
): Promise<Pick<BriefContext, "strategy" | "campaign" | "angle" | "statements" | "planned" | "refs">> {
  const product = (wo.products?.[0] as string | undefined) ?? null;
  const s = await one(c, `select version, body, inputs->'evidence' as evidence, inputs->'search' as search, inputs->'facts' as facts from ov.strategies where evidence_class = $1 and state = 'approved' order by version desc limit 1`, [wo.evidence_class ?? "live"]);
  const body = (s?.body ?? null) as null | { positioning?: any[]; audiences?: any[]; themes?: any[] };
  const themeId = typeof opp?.meta?.themeId === "string" ? opp.meta.themeId : null;
  const theme = body?.themes?.find((t) => (themeId ? t.id === themeId : t.product === product && t.status === "pursue")) ?? null;
  const audience = body?.audiences?.find((a) => (theme ? a.id === theme.audienceId : a.product === product)) ?? null;
  const positioning = body?.positioning?.find((p) => p.product === product) ?? null;
  const campaignId = typeof opp?.meta?.campaignId === "string" ? opp.meta.campaignId : null;
  const assetKey = typeof opp?.meta?.assetKey === "string" ? opp.meta.assetKey : null;
  const row = campaignId ? await one(c, `select title, proposal, inputs from ov.campaigns where id = $1`, [campaignId]) : null;
  const p = (row?.proposal ?? null) as null | Record<string, any>;
  const asset = p?.assets?.find((a: any) => a.key === assetKey) ?? null;
  // What the plan was written from, stored beside it: the ids in its wording are read against these and no others.
  const cited: CitedRefs = { evidence: row?.inputs?.evidence ?? [], search: row?.inputs?.search ?? [], facts: row?.inputs?.facts ?? [] };
  // The strategy's sentences cite the strategy's own list ("as in e7"). A writer is given no such list, and a
  // campaign's piece is given the plan's, numbered on its own. So for a campaign's piece each id is carried over to
  // the plan's numbering, the one its research lines carry; for any other piece it is put in the strategy's own
  // words. Either way a writer reads "statement 1", never an id, and never a number that means another line (D-093).
  const theirs: CitedRefs = { evidence: s?.evidence ?? [], search: s?.search ?? [], facts: s?.facts ?? [] };
  const carried = (text: string): string => (p ? carriedCites(text, theirs, cited) : text);
  const told = {
    positioning: carried(String(positioning?.statement ?? "")),
    audience: carried(audience ? `${audience.who}. Their problem: ${audience.problem}. What they want: ${audience.motivation}` : ""),
    theme: carried(theme ? `${theme.title}: ${theme.insight}` : ""),
  };
  const inWords = (text: string): string => citedText(text, p ? cited : theirs);
  const strategy = positioning || audience || theme ? { positioning: clean(inWords(told.positioning), 600), audience: clean(inWords(told.audience), 600), theme: clean(inWords(told.theme), 400) } : null;
  const said = p
    ? {
        title: String(row!.title ?? ""),
        concept: `${p.concept?.idea ?? ""}${p.concept?.line ? ` Working line: ${p.concept.line}` : ""}`,
        role: String(asset?.purpose ?? ""),
        audience: `${p.customer ?? ""}. Their problem: ${p.problem ?? ""}`,
        positioning: String(p.positioning?.statement ?? ""),
      }
    : null;
  // What the plan's own text cites comes first; what the strategy's sentences cite follows while there is room.
  const planCites = said ? citedItems([...Object.values(said), wo.angle], cited) : [];
  const items = said ? [...planCites, ...citedItems(Object.values(told), cited).filter((x) => !planCites.some((y) => y.id === x.id))].slice(0, RESEARCH_LINES) : [];
  const research = items.map((x) => clean(`${x.label}: ${x.line}`, 500));
  const statements: Record<string, string> = {};
  for (const x of items) {
    const findingId = x.kind === "statement" ? (cited.evidence ?? []).find((e) => e.id === x.id)?.findingId : null;
    if (findingId) statements[String(findingId)] = x.label.toLowerCase();
  }
  const campaign = said
    ? {
        title: clean(citedText(said.title, cited), 200),
        concept: clean(citedText(said.concept, cited), 600),
        role: clean(citedText(said.role, cited), 300),
        audience: clean(citedText(said.audience, cited), 400),
        positioning: clean(citedText(said.positioning, cited), 600),
        ...(research.length ? { research } : {}),
      }
    : null;
  // The verified page the plan names for the piece, among the product's healthy buyer pages in the directory.
  const pages = p && product ? (await all(c, `select url from ov.destinations where status = 'healthy' and destination_class in ('buyer', 'neutral') and product = $1`, [product])).map((d) => String(d.url)) : [];
  const planned = p
    ? { approach: (asset?.approach ?? p.concept?.approach ?? null) as Approach | null, sell: (asset?.sell ?? null) as "none" | "soft" | "direct" | null, register: (p.concept?.register ?? null) as "serious" | "dry" | "playful" | null, page: plannedPage(pages, p, assetKey) }
    : null;
  return { strategy, campaign, angle: p && wo.angle ? citedText(wo.angle, cited) : null, statements, planned, refs: { strategyVersion: s ? Number(s.version) : null, campaignId, assetKey } };
}

export async function briefContextFor(
  c: pg.PoolClient,
  wo: { family: string; channel: string; form: string; products?: string[] | null; evidence_class?: string | null; angle?: string | null; meta?: Record<string, any> | null },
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
