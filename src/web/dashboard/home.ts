/**
 * The Overview: five answers on one screen. Is Overvoid working, what has it done, what did that bring, what is it
 * doing now, and does anything need the reader in person. Every figure is a count from the records. Nothing here
 * explains: each figure opens the screen that does.
 *
 * What reaches the owner is only what the owner alone can do: add credit at a provider, start a paid model test, and
 * decide what no member of staff may decide. Everything else a person has to do is the team's and is shown as a count.
 *
 * `standing` is the part every screen shares: the one state in words and what needs the reader. The frame around each
 * screen shows it (the state in the top bar, the count in the menu), so it agrees with the Overview.
 */
import type pg from "pg";
import { all, one } from "../../db/pool";
import { rolesWithAuthority } from "../../core/policy/approvals";
import type { RequirementKind, Role } from "../../core/types";
import type { IntegrationView } from "./integrations";
import { figures, trackingOn, type Figures, type Period, type ShellState } from "./overview";
import { workWithoutModel } from "./ai";
import { creditRefused, modelWaits, PIECE_WORK } from "./work-blockers";
import { activationProof, decisionTitle, emailsToReview, originals, peopleAsking, status } from "./read";
import { DEPARTMENT_NAMES, isToDo, teamTasks } from "./team";

export type HomeTone = "good" | "warn" | "bad" | "idle";

export interface HomeStage {
  id: "find" | "plan" | "create" | "publish" | "measure";
  label: string;
  tone: HomeTone;
  /** The figure or the one word that says where the stage stands. */
  value: string;
  note: string;
  href: string;
}

export interface HomeNeed {
  id: string;
  icon: "wallet" | "inbox" | "megaphone" | "flask" | "mail";
  tone: "warn" | "bad";
  title: string;
  note: string;
  link: { href: string; label: string; external?: boolean };
}

export interface StandingInput {
  frame: ShellState;
  views: IntegrationView[];
  isOwner: boolean;
  roles: readonly Role[];
  /** The balance at the model provider in cents, when it was read for this screen and reported in time. */
  creditMinor: number | null;
}

export interface Standing {
  status: { tone: HomeTone; label: string; note: string; href: string; lastCheckAt: string | null };
  /** What only the reader can do, and that holds work back now. */
  needs: HomeNeed[];
  /** What the Overview's stages and its team count are drawn from. */
  facts: {
    paused: boolean;
    /** Why planned pieces are not being written now, in two words; null while they are. */
    held: string | null;
    /** Credit came back a moment ago: the waiting work goes on at the next run. */
    resuming: boolean;
    making: number;
    ready: number;
    strategy: number | null;
    campaigns: number;
    /** Accounts allowed to act whose own provider refuses for want of credit there. */
    unpaid: Array<{ id: string; title: string }>;
    sendingNeedsTest: boolean;
    /** Decisions and campaign plans that staff may settle. */
    teamReviews: number;
  };
}

export interface Home extends Omit<Standing, "facts"> {
  stages: HomeStage[];
  figures: Figures;
  /** Pieces finished and ready to read, whatever the period. */
  ready: number;
  team: { total: number; by: Array<{ id: string; label: string; count: number }> };
  latest: string | null;
}

export interface HomeInput extends StandingInput {
  period: Period;
}

/** The provider's own page for credit: the same one the models screen links to. */
export const CREDIT_PAGE = "https://vercel.com/dashboard/ai-gateway";

const n = (x: number): string => x.toLocaleString("en-US");
const short = (x: number): string => (x >= 10_000 ? `${(x / 1000).toFixed(x >= 100_000 ? 0 : 1)}k` : n(x));
const plural = (x: number, one_: string, many = `${one_}s`): string => (x === 1 ? one_ : many);
const dollars = (minor: number): string => `${minor < 0 ? "−" : ""}$${(Math.abs(minor) / 100).toFixed(2)}`;

const holds = (k: string, roles: ReadonlySet<string>): boolean => rolesWithAuthority(k as RequirementKind).some((r) => roles.has(r));
/** Whether people with these roles can settle a waiting decision between them, and whether they have any part in it. */
const settles = (kinds: string[], roles: ReadonlySet<string>): boolean => kinds.every((k) => holds(k, roles));
const hasPart = (kinds: string[], roles: ReadonlySet<string>): boolean => kinds.some((k) => holds(k, roles));

/** The one state in words, and what needs the reader in person. */
export async function standing(c: pg.PoolClient, now: Date, x: StandingInput): Promise<Standing> {
  const { frame: f, views } = x;
  const st = await status(c, now);
  // Work that has no tested model, each kind with why: its test stopped for credit, ended in a problem or is under way.
  // With none of those it waits for a test nobody has started, and only the owner starts one: a test is paid.
  const waits = new Map((await modelWaits(c)).waits.map((w) => [w.capability, w.why]));
  const untested = (await workWithoutModel(c)).map((w) => ({ id: w.id, chosen: w.models > 0, why: waits.get(w.id) ?? ("unstarted" as const) }));
  const acts = (w: { why: string }) => w.why === "unstarted" || w.why === "problem";
  /** What stops a draft from being finished, and what stops a finished piece from being sent. */
  const drafting = untested.filter((w) => PIECE_WORK.has(w.id));
  const sending = untested.filter((w) => !PIECE_WORK.has(w.id));
  const refused = await creditRefused(c);
  const testStopped = untested.some((w) => w.why === "credit");
  // The provider reports credit again while its refusal is still on record: the next run clears the record and the
  // waiting work goes on. Until then nothing is asked of the owner a second time.
  const resuming = x.creditMinor !== null && x.creditMinor > 0 && refused.length > 0 && !testStopped;
  const noCredit = !resuming && (refused.length > 0 || testStopped || (x.creditMinor !== null && x.creditMinor <= 0));
  const draftsNeedTest = !noCredit && drafting.some(acts);
  const plan = (await one<{ strategy: number | null; campaigns: number; ready: number }>(
    c,
    `select (select max(version) from ov.strategies) as strategy, count(*) filter (where state in ('proposed', 'ready', 'approved'))::int as campaigns,
            count(*) filter (where state = 'ready')::int as ready from ov.campaigns`,
  ))!;
  // A plan waits for the owner when the newest version is undecided (D-103). Each campaign that waits is named.
  const planWaiting = await one<{ version: number }>(c, `select version from (select version, state from ov.strategies order by version desc limit 1) s where state = 'waiting'`);
  const readyCampaigns = await all<{ key: string; title: string }>(c, `select key, coalesce(nullif(proposal->>'title', ''), title) as title from ov.campaigns where state = 'ready' order by updated_at`);
  const work = (await one<{ making: number; ready: number }>(
    c,
    `select count(*) filter (where state in ('queued', 'producing', 'checking', 'repairing'))::int as making, count(*) filter (where state = 'preview')::int as ready from ov.work_orders`,
  ))!;
  // A granted account its own provider refuses for lack of credit: nothing goes out through it until credit is added there.
  const unpaid = views.filter((v) => v.capabilities.some((k) => !k.read && k.state === "waiting" && k.failure === "credits_exhausted"));
  // Everything else for publishing is in place, and what is sent has no tested model.
  const proof = f.publishing.tone === "warn" && !st.orgPaused ? await activationProof(c, now) : null;
  const sendingNeedsTest = !!proof && !proof.done && /^models certified\b/.test(proof.waitingOn ?? "") && !noCredit && (sending.some(acts) || drafting.some(acts));

  // ---- Is it working ------------------------------------------------------------------------------------------------
  const lastCheckAt = st.pulse.last?.at ?? null;
  const stopped = !st.pulse.last || st.pulse.last.ageSeconds >= Math.max(900, (st.pulse.intervalSeconds ?? 300) * 4);
  const status_: Standing["status"] = st.orgPaused
    ? { tone: "warn", label: "Paused", note: "Nothing runs until you resume", href: "/settings/controls", lastCheckAt }
    : stopped
      ? { tone: "bad", label: st.pulse.last ? "Stopped" : "Not started", note: st.pulse.last ? "It is trying to recover by itself" : "The first run has not happened yet", href: "/settings/diagnostics", lastCheckAt }
      : st.openIncidents.length
        ? { tone: "bad", label: "Problem found", note: "It is trying to recover by itself", href: "/attention?view=problems", lastCheckAt }
        : noCredit
          ? { tone: "warn", label: "Waiting for AI credit", note: "Research continues. Writing resumes by itself.", href: "/accounts/ai", lastCheckAt }
          : draftsNeedTest
            ? { tone: "warn", label: drafting.some((w) => !w.chosen) ? "Waiting for an AI model" : "Waiting for a model test", note: "Research continues. Writing waits.", href: "/accounts/ai", lastCheckAt }
            : { tone: "good", label: "Working", note: resuming ? "Credit received. Writing resumes within minutes." : "Running by itself", href: "/activity", lastCheckAt };
  const held = st.orgPaused ? "paused" : noCredit ? "needs credit" : draftsNeedTest ? (drafting.some((w) => !w.chosen) ? "needs a model" : "needs a test") : drafting.length ? "testing models" : null;

  // ---- What needs the reader in person -----------------------------------------------------------------------------
  // What each waiting decision still needs, by kind. One that names none is an ordinary review.
  const waitingItems = (
    await all<{ id: string; title: string; kinds: string[] | null; action: string | null; kind: string | null; channel: string | null }>(
      c,
      `select d.id, d.title, a.id as action, a.kind, a.channel, (select array_agg(r.kind) from ov.action_requirements r where r.action_id = d.current_action_id and r.state = 'open') as kinds
         from ov.decision_items d left join ov.actions a on a.id = d.current_action_id where d.state = 'waiting' order by d.requested_at`,
    )
  ).map((d) => ({ ...d, kinds: d.kinds?.length ? d.kinds : ["review_a"] }));
  const answered = await originals(c, waitingItems.map((d) => d.action).filter((id): id is string => !!id));
  for (const d of waitingItems) d.title = decisionTitle(d.title, d.kind, d.channel, answered.get(d.action ?? "")?.who ?? null);
  // Finished email drafts wait for a person's answer too (D-119): one line for all of them, for whoever may answer.
  const emails = x.isOwner || x.roles.includes("reviewer") ? (await emailsToReview(c)).length : 0;
  const asking = x.isOwner || x.roles.includes("reviewer") ? (await peopleAsking(c)).length : 0;
  const staffRoles = new Set((await all<{ role: string }>(c, `select distinct r.role from ov.user_roles r join ov.users u on u.id = r.user_id where u.active and not u.is_owner`)).map((r) => r.role));
  // A decision is the owner's alone when no active member of staff may decide it: rule C always, a purchase until someone approves purchases.
  const ownersAlone = waitingItems.filter((d) => !settles(d.kinds, staffRoles));
  // A written campaign plan is decided by a reviewer; with no reviewer on staff it is the owner's.
  const campaignsForOwner = plan.ready > 0 && !staffRoles.has("reviewer");
  const teamReviews = waitingItems.filter((d) => hasPart(d.kinds, staffRoles)).length + (campaignsForOwner ? 0 : plan.ready);

  const bigWaiting = Number((await one(c, `select count(*)::int as n from ov.big_campaigns where state = 'proposed'`))?.n ?? 0);
  const needs: HomeNeed[] = [];
  if (x.isOwner) {
    if (noCredit) {
      needs.push({
        id: "credit", icon: "wallet", tone: "bad", title: "Add AI credit",
        note: [x.creditMinor !== null ? `Balance ${dollars(x.creditMinor)}` : null, work.making ? `${n(work.making)} ${plural(work.making, "piece")} waiting` : "writing is waiting"].filter(Boolean).join(" · "),
        link: { href: CREDIT_PAGE, label: "Add credit", external: true },
      });
    }
    for (const v of unpaid) needs.push({ id: `credit-${v.spec.id}`, icon: "wallet", tone: "warn", title: `Add ${v.spec.title} credit`, note: `Posting on ${v.spec.title} is paused`, link: { href: `/accounts/${v.spec.id}`, label: "Open" } });
    if (draftsNeedTest || (sendingNeedsTest && !unpaid.length)) {
      const what = (draftsNeedTest ? drafting : [...sending, ...drafting]).filter(acts);
      needs.push({
        id: "model-test", icon: "flask", tone: "warn",
        title: what.some((w) => !w.chosen) ? "Choose an AI model" : what.some((w) => w.why === "problem") ? "A model did not pass its test" : "Start the model test",
        note: draftsNeedTest ? "Writing waits for it" : "Needed once before Overvoid publishes by itself",
        link: { href: "/accounts/ai", label: "Open" },
      });
    }
    // One line per thing waiting for a click, each leading straight to it.
    if (planWaiting) needs.push({ id: "plan", icon: "megaphone", tone: "warn", title: "A new plan is waiting for your approval", note: `Version ${planWaiting.version} · nothing changes until you approve it`, link: { href: "/strategy", label: "Open" } });
    if (bigWaiting) needs.push({ id: "campaign-pick", icon: "megaphone", tone: "warn", title: "Pick this week's big campaign", note: `${n(bigWaiting)} to choose from · the biggest is built after 24 hours without an answer`, link: { href: "/attention#pick", label: "Open" } });
    for (const d of ownersAlone) needs.push({ id: `decision-${d.id}`, icon: "inbox", tone: "warn", title: d.title, note: "Waiting for your approval", link: { href: `/attention#item-${d.id}`, label: "Open" } });
    if (campaignsForOwner) for (const k of readyCampaigns) needs.push({ id: `campaign-${k.key}`, icon: "megaphone", tone: "warn", title: `Campaign waiting: ${k.title}`, note: "Run it or leave it out", link: { href: `/strategy#campaign-${k.key}`, label: "Open" } });
  } else {
    const mine = waitingItems.filter((d) => hasPart(d.kinds, new Set<string>(x.roles)));
    for (const d of mine) needs.push({ id: `decision-${d.id}`, icon: "inbox", tone: "warn", title: d.title, note: "Waiting for a review", link: { href: `/attention#item-${d.id}`, label: "Open" } });
    if (x.roles.includes("reviewer")) for (const k of readyCampaigns) needs.push({ id: `campaign-${k.key}`, icon: "megaphone", tone: "warn", title: `Campaign waiting: ${k.title}`, note: "Run it or leave it out", link: { href: `/strategy#campaign-${k.key}`, label: "Open" } });
  }

  if (asking) needs.unshift({ id: "asking", icon: "megaphone", tone: "warn", title: `${n(asking)} ${plural(asking, "person", "people")} on X asking for work Legiit does`, note: "The reply is written; you post it", link: { href: "/attention#asking", label: "Open" } });
  if (emails) needs.push({ id: "emails", icon: "mail", tone: "warn", title: `${n(emails)} ${plural(emails, "email")} to review`, note: "Approving sends nothing", link: { href: "/attention#emails", label: "Open" } });

  return {
    status: status_,
    needs,
    facts: {
      paused: st.orgPaused, held, resuming, making: work.making, ready: work.ready, strategy: plan.strategy, campaigns: plan.campaigns,
      unpaid: unpaid.map((v) => ({ id: v.spec.id, title: v.spec.title })), sendingNeedsTest, teamReviews,
    },
  };
}

export async function home(c: pg.PoolClient, now: Date, x: HomeInput): Promise<Home> {
  const { period, frame: f } = x;
  const { status: status_, needs, facts: k } = await standing(c, now, x);
  const fig = await figures(c, now, period);
  const src = (await one<{ working: number }>(c, `select count(*) filter (where active and last_outcome in ('read', 'unchanged'))::int as working from ov.sources`))!;
  const tracked = await trackingOn(c);
  const latest = await one<{ id: string }>(
    c,
    `select w.id from ov.work_orders w join ov.assets a on a.work_order_id = w.id join ov.asset_versions v on v.asset_id = a.id where w.state = 'preview' order by v.created_at desc limit 1`,
  );

  // ---- What it is doing: the five stages of the work ---------------------------------------------------------------
  const publish: Pick<HomeStage, "tone" | "value" | "note" | "href"> =
    f.publishing.tone === "idle"
      ? { tone: "idle", value: "Off", note: "by your team", href: "/content" }
      : f.publishing.tone === "good"
        ? { tone: "good", value: n(fig.verified), note: "published", href: "/activity?view=delivered" }
        : k.paused
          ? { tone: "warn", value: n(fig.verified), note: "paused", href: "/settings/controls" }
          : k.unpaid.length
            ? { tone: "warn", value: n(fig.verified), note: `no ${k.unpaid[0]!.title} credit`, href: `/accounts/${k.unpaid[0]!.id}` }
            : { tone: "warn", value: n(fig.verified), note: k.sendingNeedsTest ? "needs a test" : "getting ready", href: k.sendingNeedsTest ? "/accounts/ai" : f.publishing.href };
  const stages: HomeStage[] = [
    { id: "find", label: "Find", tone: f.discovery.tone, value: n(src.working), note: plural(src.working, "source"), href: "/opportunities?view=sources" },
    { id: "plan", label: "Plan", tone: k.strategy === null ? "idle" : "good", value: n(k.campaigns), note: plural(k.campaigns, "campaign"), href: "/strategy" },
    {
      id: "create", label: "Create", tone: k.making ? (k.held ? "warn" : "good") : k.ready ? "good" : "idle",
      value: n(k.making || k.ready), note: k.making ? (k.held ?? (k.resuming ? "resuming" : "being written")) : k.ready ? "ready" : "nothing queued",
      href: "/content",
    },
    { id: "publish", label: "Publish", ...publish },
    {
      id: "measure", label: "Measure", tone: tracked ? "good" : "idle",
      value: tracked ? (fig.siteTraffic.value === null ? "On" : short(fig.siteTraffic.value)) : "Off", note: tracked ? (fig.siteTraffic.value === null ? "tracking" : "site visits") : "not tracked",
      href: tracked ? `/results?period=${period}` : "/accounts?show=tracking",
    },
  ];

  // ---- The team's share --------------------------------------------------------------------------------------------
  const tasks = (await teamTasks(c)).filter((t) => isToDo(t) && t.department !== "owner");
  const by = Object.entries(DEPARTMENT_NAMES)
    .filter(([id]) => id !== "owner")
    .map(([id, names]) => ({ id, label: names.short.replace(/^./, (ch) => ch.toUpperCase()), count: tasks.filter((t) => t.department === id).length }))
    .filter((d) => d.count > 0);
  if (k.teamReviews > 0) by.unshift({ id: "review", label: "To review", count: k.teamReviews });

  return { status: status_, stages, figures: fig, ready: k.ready, needs, team: { total: tasks.length + k.teamReviews, by }, latest: latest?.id ?? null };
}
