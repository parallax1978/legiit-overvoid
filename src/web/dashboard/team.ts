/**
 * Team tasks as the dashboard shows them: the assignments Overvoid wrote for people (src/engine/pipeline/team-tasks.ts),
 * grouped by who should do each one, the most valuable first, with what a person did with it and what Overvoid's own
 * check found. Reading only: what a person may change is in team-write.ts.
 */
import type pg from "pg";
import { all } from "../../db/pool";
import { DEPARTMENTS, type Department, type TaskState, type TeamTaskBody } from "../../engine/team-tasks";
import { blockerTaskKey } from "./blockers";
import { citedItems, citedText, type CitedRefs } from "./cited";

export interface TaskCheck {
  at: string | null;
  ok: boolean;
  detail: string;
  /** Overvoid has not been able to look yet (the page has not been read again since the task was marked done). */
  pending: boolean;
  /** Overvoid closed the task itself because nothing waits for it any more. */
  withdrawn: boolean;
}

export interface TeamTask {
  id: string;
  key: string;
  title: string;
  department: Department;
  state: TaskState;
  /** The name of whoever has it, as it was typed. */
  assignee: string | null;
  value: number | null;
  valueBasis: string;
  body: TeamTaskBody;
  sourceKind: string;
  /** Whether Overvoid can check by itself that it was done. */
  checkable: boolean;
  check: TaskCheck | null;
  completedBy: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Who each group of tasks is for, in the order the screen shows them. */
export const DEPARTMENT_NAMES: Record<Department, { heading: string; who: string; short: string }> = {
  owner: { heading: "For you", who: "You", short: "you" },
  developer: { heading: "For Legiit's developers", who: "Legiit's developers", short: "developers" },
  marketer: { heading: "For marketers", who: "A marketer", short: "marketers" },
  writer: { heading: "For writers", who: "A writer", short: "writers" },
  designer: { heading: "For designers", who: "A designer", short: "designers" },
  other: { heading: "For other staff", who: "Another member of staff", short: "other staff" },
};

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0) : []);
const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** What a task says, whatever wrote it: a missing part reads as empty, never as an error on the screen. */
function bodyOf(v: unknown): TeamTaskBody {
  const b = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return {
    problem: text(b.problem),
    evidence: (Array.isArray(b.evidence) ? b.evidence : []).filter((e): e is { text: string; url?: string | null } => !!e && typeof e === "object" && typeof (e as { text?: unknown }).text === "string").map((e) => ({ text: e.text, url: typeof e.url === "string" ? e.url : null })),
    importance: text(b.importance),
    instructions: strings(b.instructions),
    urls: (Array.isArray(b.urls) ? b.urls : []).filter((u): u is { label: string; url: string } => !!u && typeof u === "object" && typeof (u as { url?: unknown }).url === "string").map((u) => ({ label: text(u.label) || u.url, url: u.url })),
    expected: text(b.expected),
    criteria: strings(b.criteria),
    unlocks: text(b.unlocks),
    meanwhile: text(b.meanwhile),
  };
}

/** A task that holds back work Overvoid has already prepared comes before one that does not. */
const holdsWork = (t: TeamTask) => t.sourceKind === "blocker" || t.sourceKind === "handoff";
/** Most valuable first: what holds back prepared work, then by the figure each task states, then the oldest. */
export const byValue = (a: TeamTask, b: TeamTask) =>
  Number(holdsWork(b)) - Number(holdsWork(a)) || Number(b.value !== null) - Number(a.value !== null) || (b.value ?? 0) - (a.value ?? 0) || a.createdAt.localeCompare(b.createdAt) || a.key.localeCompare(b.key);
export const ORDER_BASIS = "In each group, a task that holds back work Overvoid has already prepared comes first. The rest follow by the figure each one states under “How it is ranked”.";

/**
 * An assignment written from a strategy's need or a campaign's plan carries that document's sentences, which cite what
 * the document was given by short ids ("s5 shows 'buy backlinks' at position 2"). To the person doing the task the id
 * means nothing, and the item itself is the evidence they need. So the wording is given in a reader's words ("search
 * figure 5"), and each cited item is added to what Overvoid saw, with what it says and its address, from what was
 * stored beside that strategy or campaign. The stored task is not changed.
 */
function inWords(body: TeamTaskBody, title: string, refs: CitedRefs | undefined): { body: TeamTaskBody; title: string } {
  if (!refs) return { body, title };
  const w = (t: string) => citedText(t, refs);
  const cited = citedItems([title, body.problem, body.importance, ...body.instructions, body.expected, ...body.criteria, body.unlocks], refs).map((x) => ({ text: `${x.label}: ${x.line}`, url: x.url }));
  const had = new Set(body.evidence.map((e) => e.text));
  return {
    title: w(title),
    body: {
      ...body,
      problem: w(body.problem),
      importance: w(body.importance),
      instructions: body.instructions.map(w),
      expected: w(body.expected),
      criteria: body.criteria.map(w),
      unlocks: w(body.unlocks),
      evidence: [...body.evidence.map((e) => ({ ...e, text: w(e.text) })), ...cited.filter((x) => !had.has(x.text))],
    },
  };
}

/** What the strategies and campaigns behind these tasks were given to cite, by the task's source. */
async function taskRefs(c: pg.PoolClient, rows: ReadonlyArray<Record<string, any>>): Promise<(source: Record<string, unknown> | null) => CitedRefs | undefined> {
  const id = (v: unknown) => (typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null);
  const strategies = [...new Set(rows.map((r) => id(r.source?.strategyId)).filter((x): x is string => !!x))];
  const campaigns = [...new Set(rows.map((r) => id(r.source?.campaignId)).filter((x): x is string => !!x))];
  const refs = new Map<string, CitedRefs>();
  const load = async (table: "strategies" | "campaigns", ids: string[]) => {
    if (!ids.length) return;
    for (const r of await all(c, `select id, inputs->'evidence' as evidence, inputs->'search' as search, inputs->'facts' as facts from ov.${table} where id = any($1::uuid[])`, [ids]))
      refs.set(`${table}:${String(r.id)}`, { evidence: r.evidence ?? [], search: r.search ?? [], facts: r.facts ?? [] });
  };
  await load("strategies", strategies);
  await load("campaigns", campaigns);
  return (source) => (id(source?.strategyId) ? refs.get(`strategies:${String(source!.strategyId)}`) : id(source?.campaignId) ? refs.get(`campaigns:${String(source!.campaignId)}`) : undefined);
}

export async function teamTasks(c: pg.PoolClient): Promise<TeamTask[]> {
  const rows = await all<Record<string, any>>(
    c,
    `select t.id, t.key, t.title, t.department, t.state, t.assignee, t.value::float8 as value, t.value_basis, t.body, t.source, t.verify, t.verification, t.completed_at, t.created_at, t.updated_at,
            u.display_name as assignee_name, d.display_name as completed_name
       from ov.team_tasks t left join ov.users u on u.id = t.assignee_user left join ov.users d on d.id = t.completed_by
      order by t.created_at, t.id`,
  );
  const refsFor = await taskRefs(c, rows);
  return rows
    .map((r): TeamTask => {
      const v = (r.verification ?? null) as Record<string, unknown> | null;
      const said = inWords(bodyOf(r.body), String(r.title), refsFor((r.source ?? null) as Record<string, unknown> | null));
      return {
        id: String(r.id),
        key: String(r.key),
        title: said.title,
        department: (DEPARTMENTS as readonly string[]).includes(r.department) ? (r.department as Department) : "other",
        state: r.state as TaskState,
        assignee: (r.assignee as string | null) || (r.assignee_name as string | null) || null,
        value: r.value === null || r.value === undefined ? null : Number(r.value),
        valueBasis: text(r.value_basis),
        body: said.body,
        sourceKind: text((r.source as Record<string, unknown> | null)?.kind),
        checkable: !!r.verify && text((r.verify as Record<string, unknown>).kind) !== "" && (r.verify as Record<string, unknown>).kind !== "none",
        check: v && typeof v.detail === "string" ? { at: typeof v.at === "string" ? v.at : null, ok: v.ok === true, detail: v.detail, pending: v.pending === true, withdrawn: v.withdrawn === true } : null,
        completedBy: (r.completed_name as string | null) ?? null,
        completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : null,
        createdAt: new Date(r.created_at).toISOString(),
        updatedAt: new Date(r.updated_at).toISOString(),
      };
    })
    .sort(byValue);
}

/** Still for someone to do: not handed out, with someone, or marked done while Overvoid's own check still finds the problem. */
export const isToDo = (t: TeamTask): boolean => t.state === "open" || t.state === "assigned" || (t.state === "done" && !!t.check && !t.check.ok && !t.check.pending);
export const taskHref = (t: TeamTask): string => `${isToDo(t) ? "/attention" : "/team?show=finished"}#task-${t.id}`;

/** The task that carries a blocker group's assignment: the newest one written for it, an open one first. */
export function taskForBlocker(tasks: TeamTask[], groupKey: string): TeamTask | null {
  const base = blockerTaskKey(groupKey);
  const generation = (key: string) => Number(/#(\d+)$/.exec(key)?.[1] ?? 1);
  const mine = tasks.filter((t) => t.key === base || (t.key.startsWith(`${base}#`) && /^\d+$/.test(t.key.slice(base.length + 1))));
  return mine.sort((a, b) => Number(isToDo(b)) - Number(isToDo(a)) || generation(b.key) - generation(a.key))[0] ?? null;
}

export interface TaskStatus {
  tone: "good" | "warn" | "idle" | "info";
  label: string;
  /** One sentence on where it stands, with what Overvoid's check found where there is one. */
  line: string | null;
}

/** Where a task stands, in a person's words. */
export function taskStatus(t: TeamTask): TaskStatus {
  if (t.state === "open") return { tone: "warn", label: "Not handed out", line: null };
  if (t.state === "assigned") return { tone: "info", label: t.assignee ? `With ${t.assignee}` : "Handed out", line: null };
  if (t.state === "verified") return { tone: "good", label: "Checked by Overvoid", line: t.check?.detail ?? null };
  if (t.state === "dismissed") return t.check?.withdrawn ? { tone: "idle", label: "Withdrawn by Overvoid", line: "Nothing waits for this any more, so Overvoid closed it." } : { tone: "idle", label: "Dismissed", line: null };
  if (!t.checkable) return { tone: "good", label: "Marked done", line: "Only a person can tell whether this one is finished. Overvoid cannot check it by itself." };
  if (!t.check || t.check.ok) return { tone: "info", label: "Marked done, check to come", line: "Overvoid checks it by itself within the hour." };
  if (t.check.pending) return { tone: "info", label: "Marked done, check to come", line: t.check.detail };
  return { tone: "warn", label: "Marked done, not finished yet", line: t.check.detail };
}

/** A link a person outside the dashboard can follow: screens of Overvoid get its address in front; a file path stays as it is. */
const linkFor = (url: string, origin: string): string => (url.startsWith("/") ? `${origin.replace(/\/$/, "")}${url}` : url);

/**
 * The assignment as plain text to paste into Slack: the eight parts in order, no markup, complete addresses. It is
 * only text for the clipboard. Nothing here posts anywhere.
 */
export function slackText(t: TeamTask, origin: string): string {
  const b = t.body;
  const part = (title: string, lines: string[]) => (lines.length ? [`${title}`, ...lines, ""] : []);
  const out = [
    t.title,
    `For: ${DEPARTMENT_NAMES[t.department].who}${t.assignee ? ` (${t.assignee})` : ""}`,
    "",
    ...part("The problem", b.problem ? [b.problem] : []),
    ...part("What Overvoid saw", b.evidence.map((e) => `- ${e.text}${e.url ? ` ${linkFor(e.url, origin)}` : ""}`)),
    ...part("Why it matters", b.importance ? [b.importance] : []),
    ...part("What to do", b.instructions.map((s, i) => `${i + 1}. ${s}`)),
    ...part("Links and files", b.urls.map((u) => `- ${u.label}: ${linkFor(u.url, origin)}`)),
    ...part("Expected outcome", b.expected ? [b.expected] : []),
    ...part("Done when", b.criteria.map((s) => `- ${s}`)),
    ...part("What it unlocks", b.unlocks ? [b.unlocks] : []),
    `From Legiit Overvoid, Team tasks: ${linkFor(`/team#task-${t.id}`, origin)}`,
  ];
  return out.join("\n");
}

/** Names a task can be handed to from the People list: active members, by name. */
export async function assignableNames(c: pg.PoolClient): Promise<string[]> {
  return (await all<{ display_name: string }>(c, `select display_name from ov.users where active and display_name <> ''`)).map((r) => r.display_name).sort((a, b) => a.localeCompare(b, "en"));
}

export interface TeamSummary {
  /** Tasks still for someone to do, by who should do them, in the screen's order. */
  byDepartment: Array<{ department: Department; heading: string; short: string; count: number; unassigned: number }>;
  toDo: number;
  /** Marked done and waiting for Overvoid's check, or checked. */
  checked: number;
  top: TeamTask[];
}

/** What the Overview says about the team's tasks: how many wait with whom, and the ones worth doing first. */
export function teamSummary(tasks: TeamTask[], top = 3): TeamSummary {
  const todo = tasks.filter(isToDo);
  const byDepartment = DEPARTMENTS.map((d) => {
    const mine = todo.filter((t) => t.department === d);
    return { department: d, heading: DEPARTMENT_NAMES[d].heading, short: DEPARTMENT_NAMES[d].short, count: mine.length, unassigned: mine.filter((t) => t.state === "open").length };
  }).filter((x) => x.count > 0);
  // The first task of each group of staff, one that holds back prepared work before the others, then whatever is next.
  // The figures of different groups count different things, so groups are never ordered against each other by them.
  const staff = todo.filter((t) => t.department !== "owner");
  const firsts = DEPARTMENTS.map((d) => staff.find((t) => t.department === d)).filter((t): t is TeamTask => !!t).sort((a, b) => Number(holdsWork(b)) - Number(holdsWork(a)));
  const rest = staff.filter((t) => !firsts.includes(t));
  return { byDepartment, toDo: todo.length, checked: tasks.filter((t) => t.state === "verified").length, top: [...firsts, ...rest].slice(0, top) };
}
