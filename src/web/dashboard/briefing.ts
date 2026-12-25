/**
 * The Overview's briefing: what Overvoid did since the reader's last visit, what it is doing and will do next, its
 * strategy, its most valuable recommendations, what is blocked, what it has measurably produced, and the state of
 * each of the 22 marketing activities. Every sentence is built from current records. A figure that cannot be measured
 * is null with its reason, never zero. Read-only, apart from noting the reader's own visit.
 */
import type pg from "pg";
import { all, one } from "../../db/pool";
import { PROVIDER_SILENT, WAKE_EVIDENCE, WAKE_MODEL, WAKE_PROVIDER, WAKE_RESEARCH } from "../../engine/pipeline/strategy-wake";
import { FAMILIES } from "../../families/all";
import { integrationRanking, productName, type BlockerGroup, type Blockers, type IntegrationUnlock } from "./blockers";
import { publishingAccounts, type IntegrationView } from "./integrations";
import { PERIODS, startOf, trackingOn, type Period } from "./overview";
import { citedText, type CitedRefs } from "./cited";
import { currentStrategy } from "./strategy";
import { isToDo, taskForBlocker, taskHref, type TeamTask } from "./team";
import { creditRefused, modelWaits, testingLine } from "./work-blockers";

/** The kinds of model work a written piece passes through: while one has no tested model, no piece is finished. */
const PIECE_WORK: ReadonlySet<string> = new Set(["strategy", "write", "classify", "review", "editorial"]);

/**
 * Minutes without opening the Overview after which the next opening counts as a new visit. Thirty is the length of
 * inactivity after which web analytics end a session by convention. It only decides which earlier opening the
 * briefing counts from; it governs no marketing work.
 */
export const VISIT_GAP_MINUTES = 30;

/** Notes the signed-in person's visit and returns when their previous visit ended; null when none is on record. */
export async function noteVisit(c: pg.PoolClient, now: Date): Promise<string | null> {
  const r = await one<{ at: Date | null }>(c, `select ov.web_note_visit($1, make_interval(mins => $2::int)) as at`, [now, VISIT_GAP_MINUTES]);
  return r?.at ? new Date(r.at).toISOString() : null;
}

const count = (n: number, one_: string, many = `${one_}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one_ : many}`;
const list = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const upper = (s: string) => s.replace(/^./, (ch) => ch.toUpperCase());
const lower = (s: string) => (/^[A-Z][a-z]/.test(s) && !/^(Legiit|Overvoid|Command|Google|Bing|YouTube|LinkedIn|Reddit|GetResponse|Clicky|Matomo|X\b)/.test(s) ? s.replace(/^./, (ch) => ch.toLowerCase()) : s);
const iso = (d: unknown): string | null => (d ? new Date(d as string).toISOString() : null);
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** The first sentences of a text, whole: a summary is never cut in the middle of one. */
export function sentences(text: string, max: number): string {
  const parts = text.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+(?=[A-Z“"'(0-9])/);
  return parts.slice(0, max).join(" ");
}

export interface Line {
  key: string;
  /** What the line is about, in a word or two ("Found"). */
  label: string;
  text: string;
  /** A time the sentence ends with, when it has one ("… the next goes out" and when). */
  at?: string | null;
  link: { href: string; label: string } | null;
}

export interface Recommendation {
  key: string;
  title: string;
  text: string;
  action: { href: string; label: string };
}

export interface VisitFigure {
  value: number | null;
  qualified: number | null;
  /** Why there is no figure, when there is none. */
  why: string | null;
}

export type ActivityState = "operating" | "awaiting_approval" | "blocked" | "preparing" | "off";
export const ACTIVITY_STATES: Array<{ id: ActivityState; label: string; means: string }> = [
  { id: "operating", label: "Operating", means: "Its work reaches people: a piece was confirmed published or sent in the last 30 days, or one is scheduled or on its way." },
  { id: "awaiting_approval", label: "Awaiting approval", means: "Nothing of it is going out, and at least one of its pieces waits for a person's decision." },
  { id: "blocked", label: "Blocked", means: "Nothing of it is going out or waiting for approval, and at least one of its pieces cannot go ahead, or none of its sources can be read." },
  { id: "preparing", label: "Preparing work", means: "It reads its sources, writes, or holds finished drafts, and nothing stands in its way yet." },
  { id: "off", label: "Intentionally off", means: "A person paused it, or paused everything." },
];
export interface ActivityView {
  id: string;
  name: string;
  state: ActivityState;
  why: string;
  href: string;
}

export interface ActivityFacts {
  family: string;
  orgPaused: boolean;
  paused: { by: string | null; reason: string | null } | null;
  sources: number;
  /** Sources whose last read worked. */
  reading: number;
  /** Sources switched on that have not been read yet. */
  unread: number;
  /** What the last source that could not be read said. */
  stuckWhy: string | null;
  making: number;
  drafts: number;
  /** Pieces that wait for a person's approval. */
  waiting: number;
  /** Pieces of a campaign whose plan is written and that waits for a person's decision. */
  proposed: number;
  /** Scheduled, being sent or being confirmed. */
  going: number;
  /** Confirmed published or sent in the last 30 days. */
  delivered: number;
  blocked: number;
  blockedBy: string | null;
  blockedKey: string | null;
  /** Open notes about Legiit's own pages that this activity filed. */
  problems: number;
  /** The marketing strategy's version, for the activity that writes it. */
  strategy: number | null;
}

const blockerHref = (key: string) => `/team/blockers?open=${encodeURIComponent(key)}#blocker-${key}`;

/** One of the five states for an activity, with the one line of why, from its records alone. */
export function activityState(x: ActivityFacts): { state: ActivityState; why: string; href: string } {
  if (x.orgPaused) return { state: "off", why: "You paused everything.", href: "/settings/controls" };
  if (x.paused) return { state: "off", why: `Paused${x.paused.by ? ` by ${x.paused.by}` : ""}${x.paused.reason ? `: ${x.paused.reason}` : ""}.`.replace(/\.\.$/, "."), href: "/settings/controls" };
  const waiting = x.waiting + x.proposed;
  const held = x.blocked ? ` ${count(x.blocked, "more piece")} cannot go ahead: ${lower(x.blockedBy ?? "something is missing")}.` : "";
  const noted = x.problems ? ` It has noted ${count(x.problems, "open problem")} on Legiit's pages.` : "";
  const wrote = x.strategy ? `The marketing strategy is at version ${x.strategy}. ` : "";
  if (x.delivered + x.going > 0) {
    const parts = [x.delivered ? `${count(x.delivered, "piece")} confirmed in the last 30 days` : "", x.going ? `${count(x.going, "piece")} scheduled or on ${x.going === 1 ? "its" : "their"} way` : ""].filter(Boolean);
    return { state: "operating", why: `${upper(list(parts))}.${waiting ? ` ${count(waiting, "more piece")} ${waiting === 1 ? "waits" : "wait"} for approval.` : ""}${held}`, href: "/activity" };
  }
  if (waiting > 0) {
    const a = x.waiting ? `${count(x.waiting, "piece")} ${x.waiting === 1 ? "waits" : "wait"} for a person's approval.` : "";
    const b = x.proposed ? `${count(x.proposed, "piece")} ${x.proposed === 1 ? "belongs" : "belong"} to a campaign that waits for your decision.` : "";
    return { state: "awaiting_approval", why: `${[a, b].filter(Boolean).join(" ")}${held}`, href: x.waiting ? "/attention" : "/strategy" };
  }
  if (x.blocked > 0) {
    const still = !x.reading ? "" : x.reading < x.sources ? ` It keeps reading ${x.reading} of its ${x.sources} sources.` : ` It keeps reading its ${x.reading === 1 ? "source" : `${x.reading} sources`}.`;
    return { state: "blocked", why: `${count(x.blocked, "piece")} cannot go ahead: ${lower(x.blockedBy ?? "something is missing")}.${still}`, href: x.blockedKey ? blockerHref(x.blockedKey) : "/team/blockers" };
  }
  if (x.making + x.drafts > 0) {
    const parts = [x.making ? `Writing ${count(x.making, "piece")}.` : "", x.drafts ? `${count(x.drafts, "private draft")} ${x.drafts === 1 ? "is" : "are"} finished.` : ""].filter(Boolean);
    return { state: "preparing", why: `${wrote}${parts.join(" ")}${noted}`, href: "/content" };
  }
  if (x.sources > 0 && x.reading === 0 && x.unread === 0) {
    return { state: "blocked", why: `${x.sources === 1 ? "Its one source cannot" : `None of its ${x.sources} sources can`} be read${x.stuckWhy ? `: ${x.stuckWhy.replace(/\.$/, "")}` : ""}.${noted}`, href: "/opportunities?view=sources" };
  }
  if (x.reading > 0) return { state: "preparing", why: `${wrote}Reading ${count(x.reading, "source")}. Nothing it found needs a piece right now.${noted}`, href: "/opportunities?view=sources" };
  if (x.unread > 0) return { state: "preparing", why: `${wrote}Its ${x.unread === 1 ? "source has" : "sources have"} not been read yet.${noted}`, href: "/opportunities?view=sources" };
  // The strategist reads no source of its own: its work is the strategy, written from what the others find.
  if (x.strategy) return { state: "preparing", why: `It wrote version ${x.strategy} of the marketing strategy from what the other activities found, and reviews it on a schedule.${noted}`, href: "/strategy" };
  return { state: "preparing", why: `Nothing to do yet. It reads no sources of its own, and no piece has been asked of it.${noted}`, href: "/opportunities?view=sources" };
}

export interface Briefing {
  /** The time the first section counts from: the reader's previous visit, or the start of the selected period. */
  since: { from: string; previousVisit: string | null; period: string };
  accomplished: Line[];
  working: Line[];
  next: Line[];
  strategy: { version: number; writtenAt: string; summary: string; themes: Array<{ title: string; product: string; why: string }>; more: number } | null;
  /** When the strategy is written or reviewed next, where the schedule says. */
  strategyDue: string | null;
  /** While no strategy exists: what its latest run waits for or found, from that run's own record. Null when it gave none. */
  strategyWait: string | null;
  recommendations: Recommendation[];
  recommendationBasis: string;
  /** Campaigns whose plan is written and that wait for a person's decision, the newest first. */
  campaigns: Array<{ key: string; title: string; text: string; href: string }>;
  blocked: { top: Array<{ group: BlockerGroup; task: TeamTask | null }>; groups: number; pieces: number };
  results: { period: string; site: VisitFigure; own: VisitFigure; delivered: number; credited: number | null };
  activities: ActivityView[];
}

/** What a person can act on to release prepared work, as an instruction. */
function unlockTitle(u: IntegrationUnlock): string {
  if (u.kind === "developer") return `Hand the ${u.title} assignment to Legiit's developers`;
  const m = /^(No account|None of your own accounts) may (.+)$/.exec(u.headline);
  if (m) return `${m[1] === "No account" ? "Allow an account to" : "Allow one of your own accounts to"} ${m[2]}`;
  return u.kind === "connection" ? `Connect ${u.title}` : u.headline;
}

export async function briefing(
  c: pg.PoolClient,
  now: Date,
  o: { views: IntegrationView[]; period: Period; previousVisit: string | null; blockers: Blockers; tasks: TeamTask[]; orgPaused: boolean; pulsed: boolean; pauses: Array<{ scopeKind: string; scopeId: string; reason: string | null; by: string | null }> },
): Promise<Briefing> {
  const b = o.blockers;
  const from = o.previousVisit ? new Date(o.previousVisit) : startOf(o.period, now);
  const mayPublish = publishingAccounts(o.views).allowed > 0;

  // 1. Since the last visit: found, prepared, sent, learned.
  const a = (await one<Record<string, any>>(
    c,
    `with o as (
       select o.work_kind = 'modify_published' as page,
              exists (select 1 from ov.findings x where x.id = any(o.finding_ids) and not (x.meta ? 'withdrawn') and x.meta->>'freshness' = 'current') as buyer
         from ov.opportunities o where o.created_at > $1 and o.created_at <= $2)
     select (select count(*) from o)::int as found, (select count(*) from o where page)::int as pages, (select count(*) from o where buyer and not page)::int as buyers,
            (select count(*) from ov.source_reads where at > $1 and at <= $2 and outcome in ('read', 'unchanged'))::int as reads,
            (select count(*) from ov.tickets where created_at > $1 and created_at <= $2)::int as problems,
            (select count(distinct s.work_order_id) from ov.asset_versions v join ov.assets s on s.id = v.asset_id where v.created_at > $1 and v.created_at <= $2)::int as written,
            (select count(distinct s.work_order_id) from ov.asset_versions v join ov.assets s on s.id = v.asset_id join ov.work_orders w on w.id = s.work_order_id where w.preview and v.created_at > $1 and v.created_at <= $2)::int as private,
            (select count(*) from ov.campaigns where created_at > $1 and created_at <= $2)::int as campaigns,
            (select max(version) from ov.strategies where created_at > $1 and created_at <= $2)::int as strategy,
            (select count(*) from ov.team_tasks where created_at > $1 and created_at <= $2 and state <> 'dismissed')::int as tasks,
            (select count(*) from ov.actions where state in ('verified', 'delivered_not_public') and verified_at > $1 and verified_at <= $2)::int as sent,
            (select count(*) from ov.actions where state in ('verified', 'delivered_not_public'))::int as sent_ever,
            (select count(*) from ov.lessons where created_at > $1 and created_at <= $2)::int as lessons,
            (select statement from ov.lessons where created_at > $1 and created_at <= $2 order by created_at desc limit 1) as lesson`,
    [from, now],
  ))!;
  const others = a.found - a.buyers - a.pages;
  const kinds = [a.buyers ? count(a.buyers, "buyer request") : "", a.pages ? `${count(a.pages, "improvement")} to Legiit's own pages` : "", others > 0 && (a.buyers || a.pages) ? count(others, "other") : ""].filter(Boolean);
  const foundText = a.found
    ? others === 0 && kinds.length === 1
      ? `${upper(kinds[0]!)}.`
      : `${count(a.found, "opportunity", "opportunities")}${kinds.length ? `: ${list(kinds)}` : ""}.`
    : a.reads
      ? `Nothing new. Its sources were read ${count(a.reads, "time")}.`
      : o.orgPaused
        ? "Nothing: everything is paused."
        : "Nothing: no source was read in this time.";
  const prepared = [
    a.written ? `${count(a.written, "piece")}${a.private === a.written ? ` as ${a.written === 1 ? "a private draft" : "private drafts"}, which can never be sent` : a.private ? `, ${a.private} of them private drafts` : ""}` : "",
    a.strategy ? `version ${a.strategy} of the marketing strategy` : "",
    a.campaigns ? count(a.campaigns, "campaign proposal") : "",
    a.tasks ? `${count(a.tasks, "assignment")} for people` : "",
  ].filter(Boolean);
  const accomplished: Line[] = [
    { key: "found", label: "Found", text: `${foundText}${a.problems ? ` It also noted ${count(a.problems, "problem")} on Legiit's own pages.` : ""}`, link: { href: "/opportunities", label: "See what it found" } },
    {
      key: "prepared", label: "Prepared", text: prepared.length ? `${upper(list(prepared))}.` : "Nothing new.",
      link: a.written ? { href: "/content", label: "See the drafts" } : a.strategy || a.campaigns ? { href: "/strategy", label: "Open the strategy" } : a.tasks ? { href: "/team", label: "Open team tasks" } : null,
    },
    a.sent
      ? { key: "sent", label: "Sent", text: `${count(a.sent, "piece")}, ${a.sent === 1 ? "confirmed" : "each confirmed"}.`, link: { href: "/activity?view=delivered", label: "See what went out" } }
      : { key: "sent", label: "Sent", text: o.orgPaused ? "Nothing: everything is paused." : mayPublish ? "Nothing. Nothing was due." : "Nothing. No account may publish or send yet.", link: mayPublish || o.orgPaused ? null : { href: "/team/blockers", label: "See why" } },
    a.lessons
      ? { key: "learned", label: "Learned", text: `${count(a.lessons, "lesson")} from verified results. The latest: “${clip(String(a.lesson), 200)}”`, link: { href: "/learning", label: "See what it learned" } }
      : { key: "learned", label: "Learned", text: a.sent_ever ? "No new lesson in this time." : "Nothing new. Overvoid learns only from verified real results, and nothing has gone out yet.", link: null },
  ];

  // 2 and 3. Now and next.
  const w = (await one<Record<string, any>>(
    c,
    `select (select count(*) from ov.work_orders where state in ('queued', 'producing', 'checking', 'repairing'))::int as making,
            (select count(*) from ov.actions where state in ('submitted', 'uncertain', 'dispatching'))::int as confirming,
            (select count(*) from ov.sources where active)::int as sources,
            (select count(*) from ov.sources where active and last_outcome in ('read', 'unchanged'))::int as reading,
            (select min(next_run_at) from ov.sources where active and next_run_at > $1) as next_read,
            (select count(*) from ov.campaigns where state = 'proposed')::int as planning,
            (select count(*) from ov.campaigns where state = 'proposed' and proposal = 'null'::jsonb)::int as unplanned,
            (select count(*) from ov.actions where state in ('scheduled', 'eligible', 'deferred'))::int as upcoming,
            (select min(wake_at) from ov.actions where state in ('scheduled', 'eligible', 'deferred') and wake_at > $1) as next_out,
            (select next_due_at from ov.schedules where id = 'strategy' and active) as strategy_due`,
    [now],
  ))!;
  const checking = o.tasks.filter((t) => t.state === "done" && (!t.check || t.check.pending) && t.checkable).length;
  const working: Line[] = [];
  let waitsNow: Awaited<ReturnType<typeof modelWaits>> | null = null;
  if (o.orgPaused) working.push({ key: "paused", label: "Paused", text: "Everything is paused. Nothing is worked on until you resume.", link: { href: "/settings/controls", label: "Open the controls" } });
  else if (!o.pulsed) working.push({ key: "idle", label: "Not started", text: "The scheduler has not run yet, so nothing has started.", link: { href: "/settings/diagnostics", label: "See diagnostics" } });
  else {
    // While the models for a kind of work are tested, or their test waits for credit, that work is not being done:
    // the lines below say that it waits, and for what.
    const mw = await modelWaits(c);
    waitsNow = mw;
    const CREDIT = "AI credit: see “Blocked, and why”";
    const forWhat = (xs: typeof mw.waits) => (xs.some((x) => x.why === "credit") ? CREDIT : xs.some((x) => x.why === "testing") ? "the models being tested" : "a model that has passed its test");
    // The provider refuses every request while the account has no credit: work with a tested model waits all the same.
    const refused = await creditRefused(c);
    const unread = mw.waits.filter((x) => x.capability === "extract");
    working.push({
      key: "reading", label: "Reading",
      text:
        (!w.sources ? "No source is set up to be read yet." : !w.reading ? `None of its ${count(w.sources, "source")} has answered yet.` : w.reading === w.sources ? (w.sources === 1 ? "Its one source." : `All ${w.sources} of its sources.`) : `${w.reading} of its ${w.sources} sources.`) +
        (unread.length && w.sources ? ` What they return is kept, and read later: reading it waits for ${forWhat(unread)}.` : refused.length && w.sources ? ` What they return is kept, and read later: reading it waits for ${CREDIT}.` : ""),
      link: { href: "/opportunities?view=sources", label: "See the sources" },
    });
    const held = mw.waits.filter((x) => PIECE_WORK.has(x.capability));
    const waitsFor = forWhat(held);
    if (w.making) {
      working.push({
        key: "writing", label: "Writing",
        text: held.length ? `${count(w.making, "piece")} in line. ${w.making === 1 ? "It waits" : "They wait"} for ${waitsFor}.` : `${count(w.making, "piece")}.`,
        link: { href: "/content?show=making", label: "See them" },
      });
    }
    const testing = testingLine(mw);
    if (testing) working.push({ key: "testing", label: "Testing", text: testing, link: { href: "/accounts/ai", label: "See which model does what" } });
    // A campaign the strategy proposed has no plan at first. Once planned it can be read, while its pieces are written.
    const planless = Number(w.unplanned);
    const drafting = Number(w.planning) - planless;
    if (planless) {
      const lead = mw.waits.filter((x) => x.capability === "strategy");
      working.push({
        key: "planning", label: "Planning",
        text: `${count(planless, "campaign")} the strategy proposed. ${planless === 1 ? "Its plan" : "Their plans"} ${
          lead.length ? `${planless === 1 ? "waits" : "wait"} for ${forWhat(lead)}` : refused.includes("campaign plans") ? `${planless === 1 ? "waits" : "wait"} for ${CREDIT}` : `${planless === 1 ? "is" : "are"} being written`
        }.`,
        link: { href: "/strategy", label: "Open the strategy" },
      });
    }
    if (drafting) {
      const single = drafting === 1;
      working.push({
        key: "campaigns", label: "Campaigns",
        text: `${count(drafting, "campaign")} ${single ? "is" : "are"} planned, and you can read ${single ? "its plan" : "their plans"} now. ${single ? "Its" : "Their"} pieces ${held.length ? `wait for ${waitsFor}` : "are being written"}. ${single ? "It comes" : "Each comes"} to you for a decision once they are written.`,
        link: { href: "/strategy", label: single ? "Read the plan" : "Read the plans" },
      });
    }
    if (w.confirming) working.push({ key: "confirming", label: "Confirming", text: `${count(w.confirming, "piece")} it sent.`, link: { href: "/activity?view=checking", label: "See them" } });
    if (checking) working.push({ key: "checking", label: "Checking", text: `${count(checking, "task")} a person marked done.`, link: { href: "/team?show=finished", label: "See them" } });
    if (!w.making && !w.planning && !w.confirming && !checking) working.push({ key: "quiet", label: "Writing", text: "Nothing right now.", link: null });
  }
  const strat = await currentStrategy(c);
  // A due time that has passed means the next run of the scheduler: no time is shown for it.
  const strategyDue = w.strategy_due && new Date(w.strategy_due).getTime() > now.getTime() ? iso(w.strategy_due) : null;
  const next: Line[] = [];
  if (o.orgPaused) next.push({ key: "paused", label: "Paused", text: "Nothing is planned while everything is paused.", link: { href: "/settings/controls", label: "Open the controls" } });
  else {
    next.push(
      w.upcoming
        ? { key: "out", label: "Going out", text: `${count(w.upcoming, "piece")} ${w.upcoming === 1 ? "is" : "are"} scheduled.${w.next_out ? " The next goes out" : ""}`, at: iso(w.next_out), link: { href: "/activity?view=upcoming", label: "See the schedule" } }
        : { key: "out", label: "Going out", text: mayPublish ? "Nothing is scheduled." : "Nothing is scheduled: no account may publish or send yet.", link: null },
    );
    if (b.queued) next.push({ key: "queue", label: "In line", text: `${count(b.queued, "piece")} ${b.queued === 1 ? "waits" : "wait"} only for ${b.queued === 1 ? "its" : "their"} turn.`, link: { href: "/opportunities", label: "See them" } });
    if (w.next_read) next.push({ key: "read", label: "Reading", text: "Its sources are read again", at: iso(w.next_read), link: null });
    if (w.strategy_due) next.push({ key: "strategy", label: "Strategy", text: `${strat ? "The marketing strategy is reviewed" : "The first marketing strategy is written"}${strategyDue ? "" : " at the next run."}`, at: strategyDue, link: { href: "/strategy", label: "Open the strategy" } });
    if (b.blocked) next.push({ key: "recheck", label: "After a fix", text: "When something blocked is resolved, each waiting piece is checked again for relevance, quality and permission before anything goes out.", link: { href: "/team/blockers", label: "See what is blocked" } });
  }

  // While no strategy exists, its latest run says why: the run still under way if there is one, else the last one.
  let strategyWait: string | null = null;
  if (!strat && !o.orgPaused) {
    // A run that is being written or waits is how things stand now, also when a later scheduled run ended because of it.
    const run = await one<{ state: string; wake_condition: string | null; defer_reason: string | null; result: Record<string, any> | null }>(
      c,
      `select state, wake_condition, defer_reason, result from ov.jobs where class = 'strategy' and state in ('queued', 'running', 'deferred', 'succeeded')
        order by (state in ('running', 'deferred')) desc, (state <> 'succeeded') desc, updated_at desc limit 1`,
    );
    const lead = (waitsNow?.waits ?? []).filter((x) => x.capability === "strategy");
    const silent = "The model provider did not answer when the first strategy was asked for. Overvoid asks again by itself.";
    if (run?.state === "running") strategyWait = "The first strategy is being written now.";
    else if (run?.state === "deferred" && (run.wake_condition === WAKE_PROVIDER || String(run.defer_reason ?? "").startsWith(PROVIDER_SILENT))) strategyWait = silent;
    else if (run?.state === "deferred" && run.wake_condition === WAKE_EVIDENCE) strategyWait = "Overvoid is first reading its earlier findings again under the current evidence rule, and will withdraw the ones that do not hold. The first strategy is written from what stands, as soon as that reading is complete.";
    else if (run?.state === "deferred" && run.wake_condition === WAKE_RESEARCH) strategyWait = "Overvoid is first reading the pages its research has found, so the first strategy is built on what buyers are saying now. It is written when they have been read, within a few hours at most.";
    else if (run?.state === "deferred" && run.wake_condition === WAKE_MODEL) {
      strategyWait = lead.some((x) => x.why === "credit")
        ? "The first strategy waits for AI credit: see “Blocked, and why”."
        : lead.some((x) => x.why === "testing")
          ? "The model you chose for strategy is being tested on Legiit's own cases. The first strategy is written as soon as it has passed."
          : lead.length
            ? "The first strategy waits for a model that has passed its test: see “Needs attention”."
            : "The first strategy waits for a tested model for this work, and is written once there is one.";
    } else if (run?.state === "succeeded" && typeof run.result?.skipped === "string") strategyWait = `The latest strategy run wrote none: ${run.result.skipped}.`;
    else if (run?.state === "succeeded" && run.result?.stored === false && typeof run.result?.reason === "string") strategyWait = `The latest strategy run stored none. ${run.result.reason}`;
  }

  // 4. The strategy, in its own words.
  const themes = strat ? [...strat.body.themes].sort((x, y) => Number(y.status === "pursue") - Number(x.status === "pursue")).filter((t) => t.status !== "drop") : [];
  // It cites what it read by short ids ("e7"): a reader is given the words for them ("statement 7"), as on the Strategy screen.
  const cites: CitedRefs = { evidence: strat?.inputs.evidence ?? [], search: strat?.inputs.search ?? [], facts: strat?.inputs.facts ?? [] };
  const said = (t: string, max: number) => sentences(citedText(t, cites), max);
  const strategy = strat ? { version: strat.version, writtenAt: strat.createdAt, summary: said(strat.body.summary, 3), themes: themes.slice(0, 3).map((t) => ({ title: t.title, product: upper(productName(t.product)), why: said(t.why || t.insight, 1) })), more: Math.max(0, themes.length - 3) } : null;

  // 5. Recommendations: what releases prepared work, then campaigns that wait for a decision, then the first job for each group of staff.
  const ranking = integrationRanking(b).filter((u) => u.kind === "developer" || u.kind === "permission" || u.kind === "connection");
  const unlocks: Recommendation[] = ranking.slice(0, 2).map((u) => {
    const task = u.kind === "developer" ? taskForBlocker(o.tasks, u.groups[0]!) : null;
    return { key: `unlock-${u.integration}`, title: unlockTitle(u), text: u.text, action: task && isToDo(task) ? { href: taskHref(task), label: "Open the assignment" } : { href: blockerHref(u.groups[0]!), label: "Why, and what to do" } };
  });
  const pieces = new Map(b.proposed.map((k) => [k.key, k.pieces]));
  const waiting = (await all<{ key: string; title: string }>(c, `select key, title from ov.campaigns where state = 'ready' order by created_at desc limit 12`)).map((k) => {
    const n = pieces.get(k.key) ?? 0;
    return {
      key: k.key, title: k.title,
      text: `Its plan is written${n ? `, and ${count(n, "piece")} ${n === 1 ? "is" : "are"} prepared for it as ${n === 1 ? "a private draft" : "private drafts"}` : ""}. Approving it publishes nothing by itself: every piece still needs each approval that applies.`,
      href: `/strategy/${encodeURIComponent(k.key)}`,
    };
  });
  const campaigns: Recommendation[] = waiting.slice(0, 2).map((k) => ({ key: `campaign-${k.key}`, title: `Decide the campaign “${k.title}”`, text: k.text, action: { href: k.href, label: "Read the proposal" } }));
  const staff = o.tasks.filter((t) => isToDo(t) && t.department !== "owner" && t.sourceKind !== "blocker" && t.sourceKind !== "handoff");
  const firsts = [...new Set(staff.map((t) => t.department))].map((d) => staff.find((t) => t.department === d)!);
  const jobs: Recommendation[] = firsts.slice(0, 2).map((t) => ({ key: `task-${t.id}`, title: t.title, text: clip(t.valueBasis, 220), action: { href: taskHref(t), label: "Open the assignment" } }));
  const recommendations = [...unlocks, ...campaigns, ...jobs].slice(0, 5);

  // 9. Results in the selected period: all traffic to Legiit's sites, and apart from it what came through Overvoid's own links.
  const start = startOf(o.period, now);
  const tracking = await trackingOn(c);
  const v = tracking
    ? await one<{ n: number; q: number; ours: number; ours_q: number }>(
        c,
        `select count(*)::int as n, count(*) filter (where qualified)::int as q, count(*) filter (where action_id is not null)::int as ours, count(*) filter (where action_id is not null and qualified)::int as ours_q
           from ov.visits where counted and filter_reason is null and occurred_at > $1 and occurred_at <= $2`,
        [start, now],
      )
    : null;
  const r = (await one<{ delivered: number; credited: number }>(
    c,
    `select (select count(*) from ov.actions where state in ('verified', 'delivered_not_public') and verified_at > $1 and verified_at <= $2)::int as delivered,
            (select count(*) from ov.outcomes where not excluded and action_id is not null and occurred_at > $1 and occurred_at <= $2)::int as credited`,
    [start, now],
  ))!;
  const off: VisitFigure = { value: null, qualified: null, why: "Tracking off" };

  // 10. Every marketing activity, from its own records.
  const ids = FAMILIES.map((f) => f.id as string);
  const rows = await all<Record<string, any>>(
    c,
    `select f.family,
            (select count(*) from ov.sources s where s.family = f.family)::int as sources,
            (select count(*) from ov.sources s where s.family = f.family and s.active and s.last_outcome in ('read', 'unchanged'))::int as reading,
            (select count(*) from ov.sources s where s.family = f.family and s.active and s.last_outcome is null)::int as unread,
            (select coalesce(s.last_outcome_detail, s.last_error) from ov.sources s where s.family = f.family and (not s.active or s.last_outcome in ('failed', 'held')) order by s.last_run_at desc nulls last limit 1) as stuck_why,
            (select count(*) from ov.work_orders w where w.family = f.family and w.state in ('queued', 'producing', 'checking', 'repairing'))::int as making,
            (select count(*) from ov.work_orders w where w.family = f.family and w.preview and w.state = 'preview')::int as drafts,
            (select count(*) from ov.actions x join ov.work_orders w on w.id = x.work_order_id where w.family = f.family and x.state = 'pending_review')::int as waiting,
            (select count(*) from ov.actions x join ov.work_orders w on w.id = x.work_order_id where w.family = f.family and x.state in ('eligible', 'scheduled', 'deferred', 'dispatching', 'submitted', 'uncertain'))::int as going,
            (select count(*) from ov.actions x join ov.work_orders w on w.id = x.work_order_id where w.family = f.family and x.state in ('verified', 'delivered_not_public') and x.verified_at > $2)::int as delivered,
            (select count(*) from ov.opportunities p join ov.campaigns k on k.id::text = p.meta->>'campaignId' where p.family = f.family and k.state = 'ready' and p.state in ('detected', 'scored', 'selected'))::int as proposed,
            (select count(*) from ov.tickets t where t.family = f.family and t.state = 'open')::int as problems
       from unnest($1::text[]) as f(family)`,
    [ids, startOf("30d", now)],
  );
  const held = new Map<string, { n: number; by: string; key: string }>();
  for (const g of b.groups) for (const p of g.pieces) held.set(p.family, { n: (held.get(p.family)?.n ?? 0) + 1, by: held.get(p.family)?.by ?? g.title, key: held.get(p.family)?.key ?? g.key });
  const activities: ActivityView[] = FAMILIES.map((f) => {
    const x = rows.find((k) => k.family === f.id) ?? {};
    const pause = o.pauses.find((p) => p.scopeKind === "family" && p.scopeId === f.id);
    const h = held.get(f.id);
    const s = activityState({
      family: f.id, orgPaused: o.orgPaused, paused: pause ? { by: pause.by, reason: pause.reason } : null, sources: x.sources ?? 0, reading: x.reading ?? 0, unread: x.unread ?? 0, stuckWhy: x.stuck_why ?? null, making: x.making ?? 0, drafts: x.drafts ?? 0,
      waiting: x.waiting ?? 0, proposed: x.proposed ?? 0, going: x.going ?? 0, delivered: x.delivered ?? 0, blocked: h?.n ?? 0, blockedBy: h?.by ?? null, blockedKey: h?.key ?? null, problems: x.problems ?? 0, strategy: f.id === "01-virtual-cmo" ? (strat?.version ?? null) : null,
    });
    return { id: f.id, name: f.name, ...s };
  });

  return {
    since: { from: from.toISOString(), previousVisit: o.previousVisit, period: PERIODS[o.period].label },
    accomplished, working, next, strategy, strategyDue, strategyWait,
    recommendations,
    recommendationBasis: "First what would let the most valuable prepared work go ahead, counting each waiting piece by the score Overvoid recorded for it and by your product priorities. Then campaigns that wait for your decision, then the first job for each group of staff.",
    campaigns: waiting,
    blocked: { top: b.groups.slice(0, 3).map((group) => ({ group, task: taskForBlocker(o.tasks, group.key) })), groups: b.groups.length, pieces: b.blocked },
    results: {
      period: PERIODS[o.period].label,
      site: v ? { value: v.n, qualified: v.q, why: null } : off,
      own: v ? { value: v.ours, qualified: v.ours_q, why: null } : off,
      delivered: r.delivered, credited: tracking ? r.credited : null,
    },
    activities,
  };
}
