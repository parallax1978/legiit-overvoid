/**
 * The conversational CMO's tools (plan section 9, item 12), as plain functions over the same services the dashboard
 * uses. agent/tools/*.ts are thin eve wrappers around these, so the behaviour is tested against a real database
 * without a model (tests/db/cmo.test.ts) and the model only chooses which to call.
 *
 * What the chat can and cannot do is enforced here and again by the database, not by the instructions:
 * - Every call runs as the signed-in person (the same invited account as the dashboard), with their current roles,
 *   and is recorded as acting "via chat".
 * - Writes are limited to recording a direction and pausing or resuming. The database accepts chat writes only on
 *   pause controls, shared instructions and directions (migration 0015), so a decision, a review switch, Chris's
 *   priorities, a grant or a purchase cannot be made from the chat even if a tool tried.
 * - Nothing waiting for a person can be approved here: decisions are made in "Decisions waiting" on the dashboard,
 *   with the second sign-in step where a purchase needs it. The chat session never carries that step.
 */
import type pg from "pg";
import { z } from "zod";
import type { Db } from "../db/pool";
import { all } from "../db/pool";
import type { AuthIdentity, WebSession } from "../web/session";
import { AuthRequired, resolveSession, webTx } from "../web/session";
import * as read from "../web/dashboard/read";
import { citedWording, type CitedRefs } from "../web/dashboard/cited";
import { campaignList, currentStrategy } from "../web/dashboard/strategy";
import { addDirection, InvalidInput, setPause } from "../web/dashboard/write";
import { humanTouch } from "../engine/pipeline/reports";
import { visitSourceAvailable } from "../engine/pipeline/learn";

const DAY = 86_400_000;

/** JSON-safe copy: dates become ISO strings, bigints numbers. Tool outputs must be serializable. */
function plain<T>(v: T): unknown {
  return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? Number(x) : x)));
}

const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);

// ---------------------------------------------------------------------------------------------
// Who is asking
// ---------------------------------------------------------------------------------------------

/** The chat channel's verified caller: the dashboard sign-in, carried by eve as the session principal. */
export interface ChatPrincipal {
  authenticator: string;
  principalId: string;
  attributes: Readonly<Record<string, string | readonly string[]>>;
}

export const CHAT_AUTHENTICATOR = "overvoid-dashboard";

/**
 * Resolve the person behind a chat call, fresh on every call so a removed role or a deactivated account takes effect
 * at once. Only principals the dashboard authenticator admitted count; a development stand-in has no person and
 * gets nothing. The chat never carries the second sign-in step.
 */
export async function chatSession(db: Db, p: ChatPrincipal | null | undefined): Promise<WebSession> {
  if (!p || p.authenticator !== CHAT_AUTHENTICATOR) throw new AuthRequired();
  const email = p.attributes.email;
  if (typeof email !== "string" || !email) throw new AuthRequired();
  const identity: AuthIdentity = { authUserId: String(p.attributes.authUserId ?? p.principalId), email, aal: "aal1" };
  const s = await resolveSession(db, identity);
  if (!s || s.userId !== p.principalId) throw new AuthRequired();
  return { ...s, stepUp: false, via: "chat" };
}

const tx = <T>(db: Db, s: WebSession, fn: (c: pg.PoolClient) => Promise<T>) => webTx(db, s, fn);

// ---------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------

/** Where things stand: operating stages, the pulse, pauses, review switches, open incidents, decisions waiting. */
export async function overview(db: Db, s: WebSession, now: Date) {
  return tx(db, s, async (c) => {
    // One client runs one query at a time, so the reads go in sequence.
    const st = await read.status(c, now);
    const stages = await read.stages(c, now);
    const waiting = await read.decisionsWaiting(c, s);
    const exceptions = await read.exceptions(c);
    return plain({
      stages,
      status: st,
      decisionsWaiting: { count: waiting.length, decideOn: "the dashboard, under Decisions waiting" },
      exceptions,
      asOf: now.toISOString(),
    });
  });
}

const ChannelFilter = z.object({ channel: z.string().regex(/^[a-z0-9_.-]{1,40}$/).optional() });

/** What was delivered, checked, not delivered, missed, upcoming, and the current opportunities, over the last week. */
export async function activity(db: Db, s: WebSession, now: Date, input: unknown) {
  const { channel } = parse(ChannelFilter, input);
  return tx(db, s, async (c) => {
    const a = await read.activity(c, now);
    const keep = <T extends { channel?: string | null }>(xs: T[]) => (channel ? xs.filter((x) => x.channel === channel) : xs);
    return plain({
      period: { from: new Date(now.getTime() - 7 * DAY).toISOString(), to: now.toISOString() },
      channel: channel ?? "all",
      delivered: keep(a.delivered),
      waitingForProviderConfirmation: keep(a.pendingChecks),
      notDelivered: keep(a.notDelivered),
      missedOpportunities: a.missedOpportunities,
      upcoming: keep(a.upcoming),
      opportunities: keep(a.opportunities),
      declined: a.declined,
      note: "Only verified or delivered-not-public items count as delivered. Unconfirmed items stay unverified and are never retried automatically.",
    });
  });
}

/** Reach, visits by destination and visitor status, awareness and costs for the last day and week, plus human touches. */
export async function results(db: Db, s: WebSession, now: Date) {
  return tx(db, s, async (c) => {
    const r = await read.results(c, now);
    const touches = await humanTouch(c, new Date(now.getTime() - 7 * DAY), now);
    return plain({ ...r, humanTouchesThisWeek: touches, note: "Legiit.com, Legiit Leads and other destinations are separate; new, returning and unknown visitors are separate; awareness is never counted as visits; unknown is not zero." });
  });
}

const EvidenceInput = z.object({ channel: z.string().regex(/^[a-z0-9_.-]{1,40}$/).optional(), days: z.number().int().min(1).max(120).default(30) });

/**
 * For each delivered item: what the platform reported (views, impressions...) and, separately, the visits that can be
 * proven to have come from it, by destination and visitor status. "proven" is false when no visit source covers it:
 * reach without proven visits is attention, not traffic.
 */
export async function contentEvidence(db: Db, s: WebSession, now: Date, input: unknown) {
  const { channel, days } = parse(EvidenceInput, input);
  const since = new Date(now.getTime() - days * DAY);
  return tx(db, s, async (c) => {
    const items = await all(
      c,
      `select a.id, a.channel, a.kind, a.public_url, a.verified_at, a.state, a.evidence_class, w.id as work_order_id, w.angle, acc.display_name as account, acc.identity
         from ov.actions a left join ov.work_orders w on w.id = a.work_order_id left join ov.accounts acc on acc.id = a.account_id
        where a.state in ('verified', 'delivered_not_public') and a.verified_at > $1 and ($2::text is null or a.channel = $2)
        order by a.verified_at desc limit 60`,
      [since, channel ?? null],
    );
    const ids = items.map((i) => i.id);
    const metrics = ids.length
      ? await all(
          c,
          `select distinct on (action_id, metric) action_id, metric, value, observed_at, age_hours from ov.action_metrics
            where action_id = any($1) order by action_id, metric, observed_at desc`,
          [ids],
        )
      : [];
    const visits = ids.length
      ? await all(
          c,
          `select action_id, destination_group, visitor_status, count(*)::int n, count(*) filter (where qualified)::int qualified
             from ov.visits where action_id = any($1) and filter_reason is null and counted group by 1, 2, 3`,
          [ids],
        )
      : [];
    const visitSources = (await visitSourceAvailable(c)) ? 1 : 0;
    return plain({
      period: { from: since.toISOString(), to: now.toISOString() },
      channel: channel ?? "all",
      visitSourceConnected: visitSources > 0,
      items: items.map((i) => {
        const m = metrics.filter((x) => x.action_id === i.id);
        const v = visits.filter((x) => x.action_id === i.id);
        return {
          actionId: i.id,
          workOrderId: i.work_order_id,
          channel: i.channel,
          account: i.account,
          identity: i.identity,
          kind: i.kind,
          url: i.public_url,
          verifiedAt: iso(i.verified_at),
          evidenceClass: i.evidence_class,
          angle: i.angle,
          platformReported: Object.fromEntries(m.map((x) => [x.metric, x.value === null ? "not reported" : Number(x.value)])),
          visits: v.length
            ? v.map((x) => ({ destination: x.destination_group, visitorStatus: x.visitor_status, visits: x.n, qualified: x.qualified }))
            : visitSources > 0
              ? []
              : "unknown: no visit source is connected",
          proven: v.length > 0 ? "visits proven" : visitSources > 0 ? "no visits recorded" : "unknown",
        };
      }),
    });
  });
}

/** Lessons and where they were applied, experiments, playbook versions and operating choices with their basis. */
export async function learning(db: Db, s: WebSession) {
  return tx(db, s, async (c) => plain(await read.learning(c)));
}

/** A campaign's state in plain words. */
const CAMPAIGN_STATE: Record<string, string> = {
  proposed: "being prepared: its plan or its pieces are still being written, as private drafts",
  ready: "ready for a person to read and decide",
  approved: "approved by a person",
  declined: "declined by a person",
  closed: "closed",
};

/** How the latest strategy run stands, when its record gives no reason of its own. */
const RUN_STATE: Record<string, string> = { queued: "waiting to run", running: "running now", succeeded: "finished", failed: "failed and will be tried again", dead: "failed", cancelled: "cancelled" };

/**
 * Why a strategy run or a campaign's planning was put off, as the job recorded it. The one reason that names roles and
 * model ids (no configured model may take the work, src/roles/harness.ts) is said in plain words, as the Strategy
 * screen says it. Every other reason is a plain clause already: the model provider did not answer, or earlier findings
 * are still to be read again.
 */
function waitingFor(reason: unknown): string {
  const r = String(reason ?? "").trim();
  if (/no configured model is certified/.test(r)) return "no model has passed its private test for strategy work yet. It starts by itself when one has";
  if (/no model provider is configured/.test(r)) return "no AI provider is connected";
  return r || "it recorded no reason";
}

/**
 * The marketing strategy in force and its campaigns, from the stored records: what it says, why it was written, the
 * buyer statements and verified facts behind what it cites, what it asks of people, and where each campaign stands.
 * Read only: a campaign is approved or declined on the dashboard, never here. Nothing is summarised by a model on the
 * way: every line is the stored record.
 */
export async function strategy(db: Db, s: WebSession) {
  return tx(db, s, async (c) => {
    const current = await currentStrategy(c);
    const campaigns = await campaignList(c);
    // A run that waits is how things stand now, also when a later scheduled run ended because of it.
    const lastRun = (await all(c, `select state, result, defer_reason, updated_at from ov.jobs where class = 'strategy' order by (state = 'deferred') desc, updated_at desc limit 1`))[0];
    const result = (lastRun?.result ?? {}) as Record<string, unknown>;
    // Why a campaign that has no plan yet is waiting for one, as its planning job recorded it.
    const planWaits = new Map(
      (await all<{ id: string; reason: string | null }>(c, `select payload->>'campaignId' as id, defer_reason as reason from ov.jobs where class = 'campaign_plan' and state = 'deferred' and payload->>'check' is null and payload->>'closed' is null order by updated_at`)).map((j) => [String(j.id), String(j.reason ?? "")]),
    );
    const said = (ids: readonly string[], from: ReadonlyArray<{ id: string; quote: string; url: string; observed: string; speaker: string | null }>) =>
      ids.flatMap((id) => from.filter((e) => e.id === id)).map((e) => ({ quote: e.quote, url: e.url, said: e.observed, speaker: e.speaker }));
    const facts = (ids: readonly string[], from: ReadonlyArray<{ id: string; statement: string; source: string | null }>) =>
      ids.flatMap((id) => from.filter((f) => f.id === id)).map((f) => ({ statement: f.statement, source: f.source }));
    const inputs = current?.inputs;
    const evidence = inputs?.evidence ?? [];
    // The stored wording cites by short ids ("e7"). An answer uses the words the Strategy screen lists them under ("statement 7").
    const cites: CitedRefs = { evidence, search: inputs?.search ?? [], facts: inputs?.facts ?? [] };
    const body = current ? citedWording(current.body, cites) : undefined;
    // A campaign's plan cites what the planner was given, stored beside the campaign.
    const planInWords = (k: (typeof campaigns)[number]): (typeof campaigns)[number] =>
      k.proposal ? { ...k, proposal: citedWording(k.proposal, { evidence: k.inputs?.evidence ?? [], search: k.inputs?.search ?? [], facts: k.inputs?.facts ?? [] }) } : k;
    return plain({
      strategy: current && body
        ? {
            version: current.version,
            writtenAt: current.createdAt,
            whyItWasWritten: current.reason,
            summary: body.summary,
            whatChanged: body.changed,
            positioning: body.positioning.map((p) => ({ product: p.product, statement: p.statement, restsOnVerifiedFacts: facts(p.factIds, inputs?.facts ?? []) })),
            audiences: body.audiences.map((a) => ({ product: a.product, who: a.who, problem: a.problem, motivation: a.motivation, objections: a.objections, buyerStatements: said(a.evidenceIds, evidence) })),
            themes: body.themes.map((t) => ({
              product: t.product, title: t.title, insight: t.insight, status: t.status, why: t.why, responses: t.responses,
              audience: body.audiences.find((a) => a.id === t.audienceId)?.who ?? null, buyerStatements: said(t.evidenceIds, evidence),
            })),
            researchQuestions: body.research.map((r) => ({ question: r.question, searchedAs: r.query, product: r.product, why: r.why })),
            neededFromPeople: body.needs,
            writtenFrom: {
              buyerStatementsRead: evidence.length,
              buyerStatementsOnRecordByProduct: inputs?.evidenceAvailable ?? {},
              verifiedFacts: (inputs?.facts ?? []).length,
              searchRows: (inputs?.search ?? []).length,
              ownerDirections: inputs?.directions ?? [],
              channels: (inputs?.channels ?? []).map((ch) => ({ name: ch.name, state: ch.state, note: ch.note })),
            },
          }
        : null,
      note: current ? null : "No marketing strategy has been written yet. One is written only from verified product facts and what prospective buyers said; see lastRun for what the latest attempt found, or what it waits for.",
      lastRun: lastRun
        ? { at: iso(lastRun.updated_at), outcome: lastRun.state === "deferred" ? `waiting: ${waitingFor(lastRun.defer_reason)}` : String(result.skipped ?? result.reason ?? (result.version ? `wrote version ${String(result.version)}` : (RUN_STATE[String(lastRun.state)] ?? lastRun.state))) }
        : null,
      campaigns: campaigns.map(planInWords).map((k) => ({
        key: k.key,
        title: k.title,
        product: k.product,
        state: CAMPAIGN_STATE[k.state] ?? k.state,
        whyNow: k.seed?.whyNow ?? null,
        planWaitsFor: !k.proposal && planWaits.has(k.id) ? waitingFor(planWaits.get(k.id)) : null,
        fromStrategyVersion: k.strategyVersion,
        decidedBy: k.decidedBy,
        decidedAt: k.decidedAt,
        decisionNote: k.decisionNote,
        plan: k.proposal
          ? {
              opportunity: k.proposal.opportunity,
              customer: k.proposal.customer,
              problem: k.proposal.problem,
              motivation: k.proposal.motivation,
              reasoning: k.proposal.reasoning,
              research: { summary: k.proposal.research.summary, buyerStatements: said(k.proposal.research.evidenceIds, k.inputs?.evidence ?? []) },
              positioning: k.proposal.positioning.statement,
              alternatives: k.proposal.positioning.alternatives.map((a) => ({ name: a.name, weakness: a.weakness, answer: a.answer, restsOnVerifiedFacts: facts(a.factIds, k.inputs?.facts ?? []) })),
              concept: k.proposal.concept,
              channels: k.proposal.channels,
              pieces: k.proposal.assets.map((a) => ({ form: a.form, channel: a.channel, purpose: a.purpose, angle: a.angle })),
              measurement: k.proposal.measurement,
              neededFromPeople: k.proposal.people,
              piecesNotWritten: ((k.inputs as { blocked?: Array<{ assetKey: string; form: string; channel: string; reason: string }> } | null)?.blocked ?? []).map((b) => ({ form: b.form, channel: b.channel, reason: b.reason })),
            }
          : null,
      })),
      decideOn: "the dashboard's Strategy screen. The chat cannot approve or decline a campaign, and nothing in a campaign is published before a person approves it.",
    });
  });
}

/** Decisions waiting for a person: what, why, and who can decide. Read only: the chat cannot decide them. */
export async function decisionsWaiting(db: Db, s: WebSession) {
  return tx(db, s, async (c) => {
    const items = await read.decisionsWaiting(c, s);
    const values = await read.proposalsNeedingValues(c);
    return plain({
      decideOn: "the dashboard, under Decisions waiting. The chat cannot approve, reject or release anything.",
      items: items.map((d) => ({ ...d, youCanDecideOnTheDashboard: d.requirements.some((r) => r.youCanDecide) })),
      paidProposalsNeedingValues: values,
    });
  });
}

/** Operating costs for the last 30 days by provider and category, ad spend apart, with approved purchases. */
export async function costs(db: Db, s: WebSession, now: Date) {
  return tx(db, s, async (c) => plain({ costs: await read.costs(c, now), approvedPurchases: await read.purchases(c) }));
}

/** Paid work: managed campaigns with spend and state, and open proposals. Nothing here spends or approves. */
export async function paid(db: Db, s: WebSession) {
  return tx(db, s, async (c) => {
    const campaigns = await read.purchases(c);
    const proposals = await all(
      c,
      `select p.id, p.platform, p.state, p.created_at, v.version, v.max_total_minor, v.reserve_minor, v.currency, v.starts_at, v.ends_at, v.evidence
         from ov.paid_proposals p left join lateral (select * from ov.paid_proposal_versions x where x.proposal_id = p.id order by version desc limit 1) v on true
        where p.state in ('draft', 'waiting', 'approved') and p.merged_into is null order by p.created_at desc limit 30`,
    );
    return plain({
      managedCampaigns: campaigns,
      openProposals: proposals.map((p) => ({ id: p.id, platform: p.platform, state: p.state, version: p.version, maxTotalMinor: p.max_total_minor === null ? null : Number(p.max_total_minor), reserveMinor: p.reserve_minor === null ? null : Number(p.reserve_minor), currency: p.currency, startsAt: iso(p.starts_at), endsAt: iso(p.ends_at), evidence: p.evidence })),
      rules: "On campaigns it manages the system reduces or pauses waste only where that cannot move spend elsewhere. Launches, restarts, increases, extensions and reallocations each need a person's approval of the exact version on the dashboard.",
    });
  });
}

const OppInput = z.object({
  family: z.string().regex(/^[0-9]{2}$/).optional(),
  product: z.enum(["marketplace", "command_center", "legiit_leads", "other"]).optional(),
  state: z.enum(["detected", "scored", "selected", "declined", "expired", "acted", "retired"]).optional(),
  limit: z.number().int().min(1).max(50).default(20),
});

/** Opportunities with their evidence (quote, URL, date) and the decision taken on each. */
export async function opportunities(db: Db, s: WebSession, input: unknown) {
  const v = parse(OppInput, input);
  return tx(db, s, async (c) => {
    const rows = await all(
      c,
      `select o.id, o.family, o.origin, o.products, o.objective, o.angle, o.channel, o.state, o.score_value, o.deadline, o.decision, o.trial_candidate, o.updated_at,
              (select coalesce(jsonb_agg(jsonb_build_object('kind', f.kind, 'summary', f.summary, 'quote', f.quote, 'url', f.url, 'observedAt', f.observed_at, 'baseline', f.baseline)), '[]')
                 from ov.findings f where f.id = any(o.finding_ids) and not (f.meta ? 'withdrawn')) as evidence
         from ov.opportunities o
        where ($1::text is null or o.family = $1) and ($2::text is null or $2 = any(o.products)) and ($3::text is null or o.state = $3)
        order by o.updated_at desc limit $4`,
      [v.family ?? null, v.product ?? null, v.state ?? null, v.limit],
    );
    return plain(rows.map((o) => ({ id: o.id, family: o.family, origin: o.origin, products: o.products, objective: o.objective, angle: o.angle, channel: o.channel, state: o.state, score: o.score_value === null ? null : Number(o.score_value), trialCandidate: o.trial_candidate, deadline: iso(o.deadline), decision: o.decision, updatedAt: iso(o.updated_at), evidence: o.evidence })));
  });
}

/** Open developer tickets (URL-level SEO defects and Legiit-side requests). */
export async function developerTickets(db: Db, s: WebSession) {
  return tx(db, s, async (c) => plain(await read.tickets(c)));
}

/** Connected accounts, their grants, connections and per-operation readiness. */
export async function connections(db: Db, s: WebSession) {
  return tx(db, s, async (c) => plain(await read.connections(c)));
}

/** One campaign (work order): opportunity, assets, actions, receipts and visits. */
export async function inspectWork(db: Db, s: WebSession, input: unknown) {
  const { workOrderId } = parse(z.object({ workOrderId: z.string().uuid() }), input);
  return tx(db, s, async (c) => {
    const w = await read.workOrder(c, workOrderId);
    if (!w) throw new InvalidInput("no such campaign");
    return plain(w);
  });
}

/**
 * Everything on one channel, sorted into what was sent and is live, what was sent but is not public, what is held by
 * a pause, what waits for a person, and what failed. A pause holds work; it does not cancel it.
 */
export async function channelSchedule(db: Db, s: WebSession, now: Date, input: unknown) {
  const { channel } = parse(z.object({ channel: z.string().regex(/^[a-z0-9_.-]{1,40}$/) }), input);
  return tx(db, s, async (c) => {
    const pauses = await all(c, `select scope_kind, scope_id, paused, reason, changed_at from ov.pause_controls where paused and ((scope_kind = 'channel' and scope_id = $1) or scope_kind = 'org')`, [channel]);
    const rows = await all(
      c,
      `select a.id, a.kind, a.state, a.public_url, a.wake_at, a.verified_at, a.state_reason, a.updated_at, acc.display_name as account,
              exists (select 1 from ov.pause_controls p where p.paused and p.scope_kind = 'account' and p.scope_id = a.account_id) as account_paused
         from ov.actions a left join ov.accounts acc on acc.id = a.account_id
        where a.channel = $1 and (a.state in ('eligible', 'scheduled', 'deferred', 'pending_review', 'dispatching', 'submitted', 'uncertain')
              or a.updated_at > $2 or a.verified_at > $2) order by coalesce(a.verified_at, a.updated_at) desc limit 200`,
      [channel, new Date(now.getTime() - 7 * DAY)],
    );
    const channelPaused = pauses.length > 0;
    const item = (r: any) => ({ id: r.id, kind: r.kind, account: r.account, url: r.public_url, at: iso(r.verified_at ?? r.wake_at ?? r.updated_at), reason: r.state_reason });
    const queued = rows.filter((r) => ["eligible", "scheduled", "deferred"].includes(r.state));
    return plain({
      channel,
      paused: channelPaused ? pauses.map((p) => ({ scope: `${p.scope_kind}:${p.scope_id}`, reason: p.reason, since: iso(p.changed_at) })) : false,
      sentAndPublic: rows.filter((r) => r.state === "verified").map(item),
      sentNotPublic: rows.filter((r) => r.state === "delivered_not_public").map(item),
      inFlight: rows.filter((r) => ["dispatching", "submitted", "uncertain"].includes(r.state)).map(item),
      heldByPause: queued.filter((r) => channelPaused || r.account_paused).map(item),
      scheduled: queued.filter((r) => !(channelPaused || r.account_paused)).map(item),
      waitingForAPerson: rows.filter((r) => r.state === "pending_review").map(item),
      notDelivered: rows.filter((r) => ["failed", "unverified"].includes(r.state)).map(item),
      cancelledOrRetired: rows.filter((r) => ["declined", "expired", "voided", "retired", "skipped"].includes(r.state)).map((r) => ({ ...item(r), state: r.state })),
      note: "A pause holds queued work at once and recovery never undoes it; held items are not cancelled and go out only after a resume, unless they expire first. Items already sent stay published: removing a published post is a change to published content and needs review B.",
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Writes: a direction, and pause or resume
// ---------------------------------------------------------------------------------------------

const DirectionInput = z.object({
  text: z.string().min(1).max(4000),
  products: z.array(z.enum(["marketplace", "command_center", "legiit_leads", "other"])).max(4).optional(),
  channels: z.array(z.string().regex(/^[a-z0-9_.-]{1,40}$/)).max(20).optional(),
  horizonDays: z.number().int().min(1).max(365).optional(),
  paidTestsSeparately: z.boolean().optional(),
});

/**
 * Record a direction from the signed-in person. Workers read the recorded row, never the conversation. A direction
 * steers work inside the owner decisions: it is not an approval to advertise or buy, and it cannot recruit sellers.
 */
export async function recordDirection(db: Db, s: WebSession, input: unknown) {
  const v = parse(DirectionInput, input);
  // The seller rule is checked, refused and recorded where every direction is written (addDirection).
  const structured = { products: v.products ?? null, channels: v.channels ?? null, horizonDays: v.horizonDays ?? null, paidTestsSeparately: v.paidTestsSeparately ?? null, approvesSpending: false };
  const id = await addDirection(db, s, v.text, structured);
  return { recorded: true, directionId: id, note: "Recorded as a direction. It steers future work and approves no spending or purchase." };
}

const PauseInput = z.object({
  scopeKind: z.enum(["org", "campaign", "account", "channel", "spend_category", "family"]),
  scopeId: z.string().min(1).max(200),
  paused: z.boolean(),
  reason: z.string().max(1000).optional(),
});

/** Pause or resume at one scope. Needs the operator role or the owner. A resume never restarts a paused paid campaign. */
export async function pauseOrResume(db: Db, s: WebSession, now: Date, input: unknown) {
  const v = parse(PauseInput, input);
  await setPause(db, s, v);
  const after = v.scopeKind === "channel" ? await channelSchedule(db, s, now, { channel: v.scopeId }) : null;
  return plain({
    done: v.paused ? "paused" : "resumed",
    scope: `${v.scopeKind}:${v.scopeKind === "org" ? "*" : v.scopeId}`,
    channel: after,
    note: v.paused
      ? "Queued work at this scope is held at once. Nothing already sent was removed. A pause does not stop approved ads already running on a platform: they keep spending up to their platform cap until their end date. To stop one, a purchase approver or the owner uses Revoke approval and stop on the dashboard."
      : "Held work at this scope becomes eligible again under every other rule. A paid campaign the system paused still needs a fresh approval to restart.",
  });
}

function parse<T>(schema: z.ZodType<T>, v: unknown): T {
  const r = schema.safeParse(v ?? {});
  if (!r.success) throw new InvalidInput(r.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
  return r.data;
}
