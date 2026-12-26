/**
 * One campaign, from the seed a strategy named to pieces of work: the planner writes the proposal from the theme's
 * evidence, the proposal is checked and stored, the tasks it gives people become assignments, and each piece it plans
 * enters the ordinary intake (seller-rule gate, scoring) as an opportunity that names its campaign, its own key and
 * its form. Selection writes each piece in that form; while the campaign is only proposed, as a private draft.
 *
 * A campaign is "proposed" while its pieces are being written and "ready" once every piece is written, was turned
 * down, or is held with a recorded reason. A person approves or declines it; a declined campaign's unsent pieces are
 * retired.
 */
import type pg from "pg";
import { all, one } from "../../db/pool";
import type { ChannelId, EvidenceClass, Product } from "../../core/types";
import type { CampaignProposal, RoleInput, StrategyBody } from "../../roles/specs";
import { CAMPAIGN_FORMS, campaignForm } from "../../families/campaign-forms";
import { buyerAudience, destinationFor, objectiveFor, relevanceFrom } from "../../families/kit";
import type { FindingRow, OpportunityDraft } from "../../families/types";
import { OPEN_OPPORTUNITY_SQL, retireUnsentWork } from "../content-clearance";
import type { Deps } from "../deps";
import { enqueue } from "../jobs";
import { familyContext } from "./context";
import { insertOpportunity, intakeGate, topicIn } from "./discover";
import { plannedPage } from "./planned-page";
import { campaignTasks, type BlockedPiece } from "./strategy-apply";
import { CMO_FAMILY, evidenceItem, type CampaignRecords } from "./strategy-inputs";
import type { CampaignInputs } from "./strategy-types";
import { carriedCites, type CitedRefs } from "../../web/dashboard/cited";

export interface CampaignRow {
  id: string;
  key: string;
  strategy_id: string;
  product: string;
  title: string;
  state: "proposed" | "ready" | "approved" | "declined" | "closed";
  seed: { key: string; product: string; themeId: string; title: string; whyNow: string };
  proposal: CampaignProposal | null;
  inputs: (CampaignInputs & { blocked?: BlockedPiece[] }) | null;
  evidence_class: EvidenceClass;
  /** When a person decided it. Set while it is still "proposed", the decision was to run it: it was approved with its plan, or ahead of its pieces (D-103). */
  decided_at: Date | null;
  updated_at: Date;
}

export const campaignRow = (c: pg.PoolClient, id: string, lock = false) => one<CampaignRow>(c, `select id, key, strategy_id, product, title, state, seed, proposal, inputs, evidence_class, decided_at, updated_at from ov.campaigns where id = $1${lock ? " for update" : ""}`, [id]);

/** The reason a retired piece and its work carry when a person declined its campaign. */
export const DECLINED = "campaign declined";

/** What Overvoid can write itself for a campaign: the shared table, with each form's length limit where its platform has one. */
export function plannerForms(deps: Pick<Deps, "providers">): RoleInput<"planner">["forms"] {
  return CAMPAIGN_FORMS.map((f) => ({ form: f.form, channel: f.channel, name: `${f.name}: ${f.use}`, maxChars: deps.providers.op(f.operation)?.spec.textLimit?.maxChars ?? null }));
}

/** The theme and audience a campaign's seed points at in the strategy it came from, and that product's positioning. */
export function seedContext(body: StrategyBody, k: Pick<CampaignRow, "seed" | "product">) {
  const theme = body.themes.find((t) => t.id === k.seed.themeId) ?? null;
  const audience = theme ? (body.audiences.find((a) => a.id === theme.audienceId) ?? null) : null;
  return { theme, audience, positioning: body.positioning.find((p) => p.product === k.product)?.statement ?? "" };
}

/**
 * What the planner is asked. The seed, theme, audience and positioning are the strategy's own sentences and cite the
 * strategy's list ("e7"); the planner is given a list of its own, numbered on its own, in which the same statement may
 * be e1 and e7 another one. With `cites` (what the strategy was given to cite) each id in those sentences is carried
 * over to the planner's numbering, and an item the planner's list does not hold is named in words ("statement 7 in the
 * strategy"), so a sentence and the list beside it always mean the same item (D-093).
 */
export function plannerInput(
  now: Date,
  k: CampaignRow,
  x: NonNullable<ReturnType<typeof seedContext>["theme"]>,
  audience: NonNullable<ReturnType<typeof seedContext>["audience"]>,
  positioning: string,
  r: CampaignRecords,
  forms: RoleInput<"planner">["forms"],
  cites: CitedRefs | null = null,
): RoleInput<"planner"> {
  const own: CitedRefs = { evidence: r.evidence, search: r.search, facts: r.facts };
  const said = (text: string): string => (cites ? carriedCites(text, cites, own) : text);
  return {
    today: now.toISOString().slice(0, 10),
    seed: { key: k.key, product: k.product, title: k.seed.title, whyNow: said(k.seed.whyNow) },
    theme: { title: said(x.title), insight: said(x.insight), why: said(x.why) },
    audience: { who: said(audience.who), problem: said(audience.problem), motivation: said(audience.motivation), objections: audience.objections.map(said) },
    positioning: said(positioning).slice(0, 600),
    product: r.product,
    evidence: r.evidence.map(evidenceItem),
    search: r.searchInput,
    channels: r.channels,
    forms,
    measurable: r.measurable,
    directions: r.directions,
    ...(r.taught ? { taught: r.taught } : {}),
  };
}

/** A form whose results are counted in visits or clicks carries a link; a forum topic does not. */
const linksAnywhere = (form: string, channel: string) => !!campaignForm(form, channel)?.metrics.some((m) => m === "qualified_visits" || m === "clicks");

/**
 * Store the proposal and what it was planned from, hand its tasks to people, and turn each planned piece into an
 * opportunity through the ordinary intake. A piece the seller-rule gate blocks is recorded on the campaign and not
 * created. Nothing is stored for a campaign somebody decided, or that was planned already, in the meantime.
 */
export async function storeCampaignPlan(
  c: pg.PoolClient,
  k: CampaignRow,
  x: { proposal: CampaignProposal; records: CampaignRecords; forms: RoleInput<"planner">["forms"]; blocked: BlockedPiece[]; repairs: string[]; roleRunId: string | null; checkAfterSeconds: number; /** The strategy's reason as the planner was given it, in the plan's numbering. */ reason?: string },
  now: Date,
): Promise<{ stored: boolean; pieces: number; blocked: number; tasks: number; ready: boolean }> {
  const cur = await campaignRow(c, k.id, true);
  if (!cur || cur.state !== "proposed" || cur.proposal) return { stored: false, pieces: 0, blocked: 0, tasks: 0, ready: false };
  const product = k.product as Product;
  const ctx = await familyContext(c, now);
  const blocked = [...x.blocked];
  const findingOf = new Map(x.records.evidence.map((e) => [e.id, e.findingId]));
  const cited = x.proposal.research.evidenceIds.map((id) => findingOf.get(id)).filter((id): id is string => !!id);
  // The findings behind the proposal's research; where it cited only search rows, the evidence its theme rests on.
  const findingIds = [...new Set(cited.length ? cited : x.records.evidence.map((e) => e.findingId))].slice(0, 8);
  const verified = ctx.destinations.filter((d) => d.product === product).map((d) => d.url);
  let pieces = 0;
  for (const a of x.proposal.assets) {
    const form = campaignForm(a.form, a.channel);
    if (!form) continue; // repair leaves only forms from the table
    if (!findingIds.length) {
      blocked.push({ assetKey: a.key, form: a.form, channel: a.channel, reason: "no buyer statement that still stands is behind it" });
      continue;
    }
    const linkFree = !linksAnywhere(a.form, a.channel);
    // The verified page the plan names for the piece; the product's own page where it names none (D-092).
    const destination = linkFree ? null : (plannedPage(verified, x.proposal, a.key) ?? destinationFor(ctx, [product], null));
    // The product has pages in the directory and none is healthy now: the piece waits for one, it is not made link-free.
    const awaiting = !linkFree && !destination && !!ctx.directoryProducts?.includes(product);
    const draft: OpportunityDraft = {
      family: CMO_FAMILY, origin: "strategy", findingIds, products: [product],
      objective: objectiveFor([product], linkFree || (!destination && !awaiting)),
      audienceIntents: buyerAudience([product]),
      angle: a.angle, workKind: "original", channel: form.channel as ChannelId, accountId: null, destinationUrl: destination, mentionTarget: null, locale: null, deadline: null,
      nextCheckAt: now, ownerRole: "strategist", dedupeKey: `campaign:${k.key}:${a.key}`,
      // Every finding behind it is a buyer speaking (qualified evidence), so it is as relevant as buyer evidence is.
      components: { evidenceStrength: Math.max(0, ...findingIds.map((id) => x.records.strength[id] ?? 0)), audienceRelevance: relevanceFrom({ meta: { buyerIntent: "buyer" } } as unknown as FindingRow) },
      meta: { campaignId: k.id, campaignKey: k.key, assetKey: a.key, themeId: k.seed.themeId, form: a.form, purpose: a.purpose, campaignAsset: true, ...(awaiting ? { awaitingDestination: [product] } : {}) },
    };
    // The seller rule is checked on everything the piece says it is: its angle and its job in the campaign.
    const gate = intakeGate({ ...draft, angle: `${a.angle}\n${a.purpose}`, topic: topicIn(draft.meta) });
    if (gate.outcome !== "pass") {
      blocked.push({ assetKey: a.key, form: a.form, channel: a.channel, reason: `seller rule: ${gate.violations.map((v) => v.detail).join("; ").slice(0, 300) || gate.outcome}` });
      continue;
    }
    const made = await insertOpportunity(c, draft, k.evidence_class, now);
    if (made === "inserted" || made === "duplicate") pieces++;
    else blocked.push({ assetKey: a.key, form: a.form, channel: a.channel, reason: made === "retired" ? "seller rule: recruitment" : "joined work already open for the same page" });
  }
  const inputs: CampaignInputs & { blocked: BlockedPiece[]; repairs?: string[] } = {
    evidence: x.records.evidence, facts: x.records.facts, search: x.records.search, channels: x.records.channels, forms: x.forms, measurable: x.records.measurable, blocked,
    ...(x.repairs.length ? { repairs: x.repairs } : {}),
    ...(typeof x.reason === "string" ? { reason: x.reason } : {}),
  };
  // With no piece to write the proposal is complete as it stands. One a person already chose to run needs no second
  // decision (D-103).
  const ready = pieces === 0;
  await c.query(`update ov.campaigns set proposal = $2, inputs = $3, role_run_id = $4, state = $5, updated_at = $6 where id = $1`, [k.id, JSON.stringify(x.proposal), JSON.stringify(inputs), x.roleRunId, ready ? (cur.decided_at ? "approved" : "ready") : "proposed", now]);
  const tasks = await campaignTasks(c, k, x.proposal, k.evidence_class, now);
  if (!ready) await enqueueCheck(c, k, 1, new Date(now.getTime() + x.checkAfterSeconds * 1000));
  return { stored: true, pieces, blocked: blocked.length, tasks, ready };
}

/** A later look at whether the campaign's pieces are all settled. */
export const enqueueCheck = (c: pg.PoolClient, k: Pick<CampaignRow, "id" | "evidence_class">, n: number | string, dueAt: Date) =>
  enqueue(c, { key: `campaign_plan:check:${k.id}:${n}`, class: "campaign_plan", payload: { campaignId: k.id, check: n }, dueAt, fairnessKey: "campaign_plan", evidenceClass: k.evidence_class });

const WRITING = ["queued", "producing", "checking", "repairing"];

/**
 * Whether every piece of a proposed campaign is settled, and the campaign made "ready" when so, or "approved" when a
 * person already chose to run it (with its plan, or ahead of its pieces; D-103). A piece is settled
 * when its latest work order is no longer being written (a private draft, retired by the editor, blocked by its
 * checks, or further on), or when nothing will be written for it as things stand: its opportunity was retired,
 * declined or expired, or selection looked at it and recorded why it wrote nothing.
 */
export async function settleCampaign(c: pg.PoolClient, k: Pick<CampaignRow, "id">, now: Date): Promise<{ pieces: number; pending: number; ready: boolean }> {
  const rows = await all<{ state: string; reason: string | null; work: string | null }>(
    c,
    `select o.state, o.decision->>'reason' as reason, w.state as work
       from ov.opportunities o
       left join lateral (select w.state from ov.work_orders w where w.opportunity_id = o.id order by w.created_at desc limit 1) w on true
      where o.meta->>'campaignId' = $1`,
    [k.id],
  );
  const settled = (r: { state: string; reason: string | null; work: string | null }) => (r.work ? !WRITING.includes(r.work) : ["retired", "declined", "expired"].includes(r.state) || !!r.reason);
  const pending = rows.filter((r) => !settled(r)).length;
  if (pending) return { pieces: rows.length, pending, ready: false };
  const r = await c.query(`update ov.campaigns set state = case when decided_at is not null then 'approved' else 'ready' end, updated_at = $2 where id = $1 and state = 'proposed' and proposal <> 'null'::jsonb`, [k.id, now]);
  return { pieces: rows.length, pending: 0, ready: (r.rowCount ?? 0) > 0 };
}

/**
 * A person declined the campaign (or it was closed): everything made for it that has not been sent is retired with
 * that reason. A piece something already went out for keeps its record and its result.
 */
export async function retireCampaignPieces(c: pg.PoolClient, campaignId: string, now: Date): Promise<number> {
  const open = await all<{ id: string }>(c, `select o.id from ov.opportunities o where o.meta->>'campaignId' = $1 and ${OPEN_OPPORTUNITY_SQL} order by o.created_at`, [campaignId]);
  for (const o of open) {
    await retireUnsentWork(c, o.id, DECLINED, now);
    await c.query(
      `update ov.opportunities o set state = 'retired', updated_at = $2, decision = jsonb_strip_nulls(jsonb_build_object('reason', $3::text, 'at', $4::text, 'earlier', decision))
        where o.id = $1 and (o.state in ('detected', 'scored', 'selected') or (o.state = 'acted' and not exists (select 1 from ov.work_orders w where w.opportunity_id = o.id and w.state <> 'retired')))`,
      [o.id, now, DECLINED, now.toISOString()],
    );
  }
  return open.length;
}

/** Close a campaign that cannot be planned, with the reason where a person will read it. Its record stays. */
export async function closeUnplanned(c: pg.PoolClient, id: string, why: string, now: Date): Promise<void> {
  await c.query(`update ov.campaigns set state = 'closed', decision_note = $2, updated_at = $3 where id = $1 and state = 'proposed' and proposal = 'null'::jsonb`, [id, why.slice(0, 2000), now]);
}
