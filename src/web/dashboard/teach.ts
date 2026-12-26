/**
 * Reading one piece of work the way a person judges it, and reading back what people taught Overvoid.
 *
 * For a piece: the creative brief each version was written from, what the editor thought, the factual and seller-rule
 * checks, every version with what changed it, and what people answered (dealt with, or still being prepared). For the
 * Learning screen: the standing editorial preferences, the examples of good work and of what to avoid, and recent
 * answers on pieces. Everything here is read only and comes from the records; nothing is filled in when a record is
 * missing.
 */
import type pg from "pg";
import { all, one } from "../../db/pool";
import { factStatement } from "../../families/claims";
import { APPROACH_NAMES, EDITOR_BAR, EDITOR_SCORE_NAMES, EDITOR_SCORES, type Approach } from "../../roles/voice";
import { mediaOf } from "./read";
import type { WorkRow } from "./work";

/** The scope of what people teach about writing (src/engine/pipeline/brief-context.ts reads it). */
export const EDITORIAL = "editorial";
/** How much of a preference, an example and a note on a piece the writer is given; longer text is cut when read. */
export const PREFERENCE_LENGTH = 600;
export const EXAMPLE_LENGTH = 800;
export const NOTE_LENGTH = 800;
/** How many of each the writer is given for one piece, newest first (examples of the same kind of piece first). */
export const READ_LIMITS = { preferences: 12, examples: 3, notes: 5 } as const;

export const REWORK_KINDS = ["approve", "reject", "rewrite", "angle", "edit"] as const;
export type ReworkKind = (typeof REWORK_KINDS)[number];
export const TAUGHT_KINDS = ["preference", "example_good", "example_bad"] as const;
export type TaughtKind = (typeof TAUGHT_KINDS)[number];

/** What a person answered, in words: as a label, and as what they did. */
/** `waiting` is what the page says between a person asking and Overvoid having done it. */
export const REQUEST_WORDS: Record<ReworkKind, { label: string; did: string; waiting: string }> = {
  approve: { label: "Approved as written", did: "liked it as written", waiting: "Asked for, being recorded" },
  reject: { label: "Rejected", did: "rejected it", waiting: "Asked for, being set aside" },
  rewrite: { label: "A rewrite", did: "asked for a rewrite", waiting: "Asked for, being prepared" },
  angle: { label: "Another angle", did: "asked for another angle", waiting: "Asked for, being prepared" },
  edit: { label: "Their own wording", did: "wrote it in their own words", waiting: "Asked for, being prepared" },
};
export const TAUGHT_WORDS: Record<TaughtKind, string> = { preference: "Preference", example_good: "Example of good work", example_bad: "Example of what to avoid" };

const APPROACH_MEANS: Record<Approach, string> = {
  proof: "It makes one promise and backs it with facts a reader can check.",
  concept: "It is built on one honest idea, said in a way the reader does not expect.",
  personality: "It sounds like one person with an opinion, not a company statement.",
  insider: "It rests on something only people who do this work would recognise.",
  teach: "It teaches the reader one thing they can use today.",
  plain: "It says what it is, who it is for and what to do next, and nothing else.",
};
const REGISTER_WORDS: Record<string, string> = { serious: "Serious, with no jokes", dry: "Dry and understated", playful: "Playful, meant to be funny" };
const SELL_WORDS: Record<string, string> = { none: "It does not sell: no pitch at all", soft: "Lightly: Legiit is mentioned once, where it is the honest next step", direct: "Directly: it makes the offer and asks for the action" };
const EDITOR_PROBLEM: Record<string, string> = {
  generic: "It could be about any company",
  swap_brand: "It would work as well under a competitor's name",
  weak_opening: "The opening is weak",
  stock_question: "It opens with a stock question",
  filler: "Filler wording",
  no_reader: "It is not written for a particular reader",
  no_idea: "It has no clear idea",
  not_funny: "The joke does not land",
  not_persuasive: "It does not persuade",
  teaches_nothing: "It teaches nothing",
  pitch_out_of_place: "A sales pitch where it does not belong",
  no_proof: "It gives no proof",
  forced_cta: "The request to act feels forced",
  engagement_bait: "It fishes for replies",
  wrong_register: "The tone is wrong",
  repetitive: "It repeats itself",
  too_long: "It is too long",
  off_brief: "It does not follow the brief",
  other: "Something else",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const iso = (d: unknown): string | null => {
  if (!d) return null;
  const t = new Date(d as string);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
};
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const obj = (v: unknown): Record<string, any> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : null);
/** The creative brief a version was written from. It is stored as the version's brief; a brief that carries it one level down is read too. */
const storedBrief = (inputs: unknown): Record<string, any> | null => {
  const b = obj(obj(inputs)?.brief);
  return obj(b?.creative) ?? b;
};
const words = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
/** A recorded phrase as a sentence: its first letter raised and a full stop where it has no ending. */
export const sentence = (s: string): string => {
  const t = s.trim();
  return t ? `${t.replace(/^./, (c) => c.toUpperCase())}${/[.!?…"”’)]$/.test(t) ? "" : "."}` : "";
};
/**
 * A piece as an example for the writer: its heading and its text, no longer than the writer is given. A longer piece
 * is cut at the end of a word.
 */
export function exampleText(p: { title: string | null; subject: string | null; text: string }): string {
  const whole = [p.subject ?? p.title, p.text].map((x) => (x ?? "").trim()).filter(Boolean).join("\n\n");
  if (whole.length <= EXAMPLE_LENGTH) return whole;
  const cut = whole.slice(0, EXAMPLE_LENGTH);
  const at = cut.search(/\s+\S*$/);
  return (at > EXAMPLE_LENGTH * 0.8 ? cut.slice(0, at) : cut).trim();
}
const listOf = (xs: string[]): string => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const isRework = (k: unknown): k is ReworkKind => (REWORK_KINDS as readonly string[]).includes(String(k));
const outOfTen = (v: number) => Math.round(v * 100) / 10;

export interface BriefView {
  reader: string;
  problem: string;
  theirWords: string[];
  motivation: string;
  objections: string[];
  help: string;
  difference: string;
  concept: string;
  approach: { name: string; means: string } | null;
  register: string | null;
  sell: string | null;
  /** The facts it leaned on, in words. A fact no longer on record has no statement. */
  proof: Array<{ key: string; statement: string | null }>;
  action: string;
  whyHere: string;
  /** What people had taught that this version was written with. */
  taught: { guidance: string[]; good: string[]; bad: string[]; feedback: string[] };
  campaign: { title: string; concept: string; role: string; audience: string; positioning: string } | null;
}

export interface EditorView {
  outcome: "publish" | "revise" | "reject";
  /** The decision in one sentence. */
  says: string;
  /** The editor's own note, when it wrote one. */
  note: string;
  best: string;
  scores: Array<{ key: string; name: string; outOfTen: number; low: boolean }>;
  average: number | null;
  problems: Array<{ name: string; detail: string; fix: string }>;
  swap: { generic: boolean; why: string };
}

export interface ChecksView {
  passed: boolean;
  /** The factual and policy review; null when none is recorded for the version. */
  facts: { pass: boolean; problems: string[] } | null;
  /** Whether it reads as recruiting sellers; null when no check is recorded. */
  sellerRule: { recruits: boolean; reason: string } | null;
  /** Rules checked in code that the version still breaks (length, links, claims, platform limits). */
  rules: string[];
  /** The facts the text states, in words. */
  relied: Array<{ key: string; statement: string | null }>;
}

export interface RequestView {
  kind: ReworkKind;
  note: string;
  byId: string | null;
  by: string | null;
  at: string | null;
}
/** An answer the engine has dealt with. `unchanged` is its reason, in its words, when the answer was recorded and nothing else was done. */
export interface DoneView extends RequestView {
  unchanged: string | null;
}
export interface PendingView extends RequestView {
  id: string;
  /** waiting: asked for and being prepared. failed: it could not be carried out. */
  status: "waiting" | "failed";
  saveAs: TaughtKind | null;
}

export type Cause =
  | { kind: "first" }
  /** Written again because a person asked for a rewrite or another angle. */
  | { kind: "request"; request: RequestView }
  /** A person's own wording: checked for facts, policy and the seller rule, not rewritten and not read by the editor. */
  | { kind: "own"; byId: string | null; by: string | null; at: string | null; note: string }
  /** Overvoid wrote it again by itself; `after` says what was wrong with the version before, when the records say. */
  | { kind: "again"; after: "checks" | "editor" | null };

export interface VersionView {
  id: string;
  /** 1 is the first version written; the number comes from the order they were made in. */
  n: number;
  at: string | null;
  kind: string;
  title: string | null;
  subject: string | null;
  text: string;
  passed: boolean;
  brief: BriefView | null;
  /** Why the brief was kept from the writer, when it was. */
  briefWithheld: string[];
  editor: EditorView | null;
  checks: ChecksView;
  /** What the writer was asked to correct before this version was kept, by who asked. */
  corrections: { count: number; editor: string[]; checks: string[] };
  cause: Cause;
}

export interface SavedExample {
  id: string;
  kind: TaughtKind;
  active: boolean;
  by: string | null;
  at: string | null;
}

/** Why a piece was set aside, by who or what ended it. A piece ended by the seller rule or replaced is never reopened. */
export interface SetAside {
  by: "person" | "editor" | "seller_rule" | "replaced" | "other";
  why: string;
}

export interface PieceStory {
  id: string;
  channel: string;
  form: string | null;
  preview: boolean;
  state: string;
  /** Newest first. */
  versions: VersionView[];
  campaign: { key: string; title: string } | null;
  /** What people answered and the engine has dealt with, newest first. */
  requests: DoneView[];
  /** What people answered that has not been dealt with yet, newest first. */
  pending: PendingView[];
  /** The last answer a person gave. */
  answer: RequestView | null;
  examples: SavedExample[];
  setAside: SetAside | null;
}

/**
 * What a person can still do with a private draft. open: answer it in any way. set_aside: it was rejected or turned
 * down and can be opened again with a rewrite, another angle or their own wording. writing: a new version is being
 * written. closed: it is never reopened. empty: nothing has been written yet.
 */
export type DraftStage = "open" | "set_aside" | "writing" | "closed" | "empty";
export function draftStage(s: Pick<PieceStory, "state" | "versions" | "setAside">): DraftStage {
  if (["queued", "producing", "checking", "repairing"].includes(s.state)) return s.versions.length ? "writing" : "empty";
  if (!s.versions.length) return "empty";
  if (s.setAside) return s.setAside.by === "seller_rule" || s.setAside.by === "replaced" ? "closed" : "set_aside";
  return "open";
}

function setAsideOf(state: string, retired: string): SetAside | null {
  if (state !== "retired") return null;
  const rest = (re: RegExp) => sentence(retired.replace(re, ""));
  if (/^editor:/i.test(retired)) return { by: "editor", why: rest(/^editor:\s*/i) };
  if (/^turned down by a person:/i.test(retired)) return { by: "person", why: rest(/^turned down by a person:\s*/i) };
  if (/^seller/i.test(retired)) return { by: "seller_rule", why: "" };
  if (/^evidence read again/i.test(retired)) return { by: "replaced", why: "" };
  return { by: "other", why: sentence(retired) };
}

function briefOf(b: Record<string, any>, facts: Map<string, string>): BriefView {
  const approach = str(b.approach) as Approach;
  const camp = obj(b.campaign);
  const ex = obj(b.examples);
  return {
    reader: str(b.reader), problem: str(b.problem), theirWords: strs(b.theirWords), motivation: str(b.motivation), objections: strs(b.objections), help: str(b.help), difference: str(b.difference), concept: str(b.concept),
    approach: APPROACH_NAMES[approach] ? { name: APPROACH_NAMES[approach], means: APPROACH_MEANS[approach] } : null,
    register: REGISTER_WORDS[str(b.register)] ?? null,
    sell: SELL_WORDS[str(b.sell)] ?? null,
    proof: strs(b.proofFactIds).map((key) => ({ key, statement: facts.get(key) ?? null })),
    action: str(b.action), whyHere: str(b.whyHere),
    taught: { guidance: strs(b.guidance), good: strs(ex?.good), bad: strs(ex?.bad), feedback: strs(b.feedback) },
    campaign: camp ? { title: str(camp.title), concept: str(camp.concept), role: str(camp.role), audience: str(camp.audience), positioning: str(camp.positioning) } : null,
  };
}

function editorOf(e: Record<string, any>): EditorView {
  const d = obj(e.decision);
  const scores = EDITOR_SCORES.filter((k) => typeof e.scores?.[k] === "number").map((k) => ({ key: k, name: EDITOR_SCORE_NAMES[k], outOfTen: outOfTen(Number(e.scores[k])), low: Number(e.scores[k]) < EDITOR_BAR.minEach }));
  const average = scores.length ? Math.round((scores.reduce((n, s) => n + s.outOfTen, 0) / scores.length) * 10) / 10 : null;
  const verdict = str(e.verdict);
  const outcome = (["publish", "revise", "reject"].includes(str(d?.outcome)) ? str(d?.outcome) : ["publish", "revise", "reject"].includes(verdict) ? verdict : "revise") as EditorView["outcome"];
  const swap = { generic: e.swap?.generic === true, why: str(e.swap?.why) };
  const low = scores.filter((s) => s.low).map((s) => s.name.toLowerCase());
  const says =
    outcome === "publish"
      ? "The editor would publish it as written."
      : outcome === "reject"
        ? "The editor turned it down: in its view this piece should not be published in any form."
        : verdict !== "publish"
          ? "The editor asked for changes before it could be published."
          : low.length
            ? `The editor liked it, but it scored too low on ${listOf(low)} to go out without a rewrite.`
            : average !== null && average < EDITOR_BAR.minMean * 10
              ? "The editor liked it, but its scores were too low overall to go out without a rewrite."
              : swap.generic
                ? "The editor liked it, but it would work just as well under a competitor's name."
                : "The editor asked for changes before it could be published.";
  return {
    outcome, says, note: str(e.note), best: str(e.best), scores, average, swap,
    problems: (Array.isArray(e.problems) ? e.problems : []).map((p: any) => ({ name: EDITOR_PROBLEM[str(p?.code)] ?? words(str(p?.code) || "other"), detail: sentence(str(p?.detail)), fix: sentence(str(p?.fix)) })),
  };
}

function checksOf(q: Record<string, any>, passed: boolean, relied: Array<{ key: string; statement: string | null }>): ChecksView {
  const r = obj(q.reviewer);
  const sc = obj(q.sellerClassifier);
  const detail = (d: any) => sentence(str(d?.detail) || words(str(d?.code) || "a problem"));
  return {
    passed,
    facts: r && typeof r.pass === "boolean" ? { pass: r.pass, problems: (Array.isArray(r.defects) ? r.defects : []).map(detail) } : null,
    sellerRule: sc && typeof sc.recruits === "boolean" ? { recruits: sc.recruits, reason: str(sc.reason) } : null,
    // The editor's refusal is a judgement of quality and is shown with the editor, never among the rules.
    rules: (Array.isArray(q.defects) ? q.defects : []).filter((d: any) => str(d?.code) !== "editorial").map(detail),
    relied,
  };
}

function correctionsOf(q: Record<string, any>) {
  const asked: Array<{ code: string; detail: string }> = (Array.isArray(q.repaired) ? q.repaired : []).map((d: any) => ({ code: str(d?.code), detail: str(d?.detail) })).filter((d: { detail: string }) => d.detail);
  // The editor's requests are recorded as "what is wrong Fix: what to do".
  const clean = (t: string) => {
    const [what, ...fix] = t.replace(/^(editor|review|item):\s*/i, "").split(/\s+Fix:\s+/);
    return fix.length ? `${sentence(what!)} How to fix it: ${fix.join(" ").replace(/[.\s]+$/, "")}.` : sentence(what!);
  };
  return {
    count: Number.isFinite(Number(q.repairs)) ? Number(q.repairs) : 0,
    editor: asked.filter((d) => d.code.startsWith("editor_")).map((d) => clean(d.detail)),
    checks: asked.filter((d) => !d.code.startsWith("editor_")).map((d) => clean(d.detail)),
  };
}

async function names(c: pg.PoolClient, ids: Array<string | null>): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x && UUID.test(x)))];
  if (!wanted.length) return new Map();
  const rows = await all<{ id: string; display_name: string }>(c, `select id, display_name from ov.users where id = any($1::uuid[])`, [wanted]);
  return new Map(rows.map((r) => [String(r.id), String(r.display_name)]));
}

/** The answers the engine has recorded on a piece (meta.feedback), oldest first, each with the job that carried it. */
function recorded(meta: Record<string, any> | null): Array<Omit<RequestView, "by"> & { job: string | null }> {
  const list = Array.isArray(meta?.feedback) ? (meta!.feedback as unknown[]) : [];
  return list
    .map(obj)
    .filter((f): f is Record<string, any> => !!f && isRework(f.kind))
    .map((f) => ({ kind: f.kind as ReworkKind, note: str(f.note), byId: str(f.by) || null, at: iso(f.at), job: UUID.test(str(f.job)) ? str(f.job) : null }))
    .sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
}

const PENDING_SQL = `select j.id, j.payload, j.state, j.created_at from ov.jobs j
  where j.class = 'rework' and (j.state in ('queued', 'running', 'deferred') or (j.state in ('dead', 'failed') and j.created_at > $1::timestamptz - interval '30 days'))`;
function pendingOf(r: any, who: Map<string, string>): PendingView | null {
  const p = obj(r.payload);
  if (!p || !isRework(p.kind)) return null;
  const byId = str(p.by) || null;
  const saveAs = str(p.saveAs);
  return {
    id: String(r.id), kind: p.kind, note: str(p.note), byId, by: byId ? (who.get(byId) ?? null) : null, at: iso(r.created_at),
    status: ["dead", "failed"].includes(String(r.state)) ? "failed" : "waiting",
    saveAs: saveAs === "example_good" || saveAs === "example_bad" ? saveAs : null,
  };
}

/** Everything behind one piece of work; null when there is no such piece. */
export async function pieceStory(c: pg.PoolClient, id: string, now: Date): Promise<PieceStory | null> {
  if (!UUID.test(id)) return null;
  const w = await one<any>(c, `select id, channel, form, preview, state, meta from ov.work_orders where id = $1`, [id]);
  if (!w) return null;
  const meta = obj(w.meta);
  const rows = await all<any>(
    c,
    `select v.id, v.content, v.inputs, v.quality, v.quality_passed, v.claims, v.created_at, a.kind
       from ov.asset_versions v join ov.assets a on a.id = v.asset_id where a.work_order_id = $1 order by v.created_at, v.id`,
    [id],
  );
  const keys = [...new Set(rows.flatMap((r) => [...strs(storedBrief(r.inputs)?.proofFactIds), ...strs(r.claims)]))];
  const factRows = keys.length ? await all<{ key: string; value: unknown }>(c, `select key, value from ov.facts where key = any($1::text[])`, [keys]) : [];
  const facts = new Map(factRows.map((f) => [String(f.key), factStatement(String(f.key), f.value)]));
  const jobs = await all<any>(c, `${PENDING_SQL} and j.payload->>'workOrderId' = $2 order by j.created_at desc limit 20`, [now, id]);
  const done = recorded(meta);
  const carried = done.map((d) => d.job).filter((x): x is string => !!x);
  const unchanged = new Map((carried.length ? await all<{ id: string; why: string }>(c, `select id, result->>'unchanged' as why from ov.jobs where id = any($1::uuid[]) and result ? 'unchanged'`, [carried]) : []).map((r) => [String(r.id), String(r.why ?? "").trim()]));
  const answer = obj(meta?.verdict);
  const saved = await all<any>(c, `select id, structured, active, created_by, created_at from ov.shared_instructions where scope = $1 and structured->'origin'->>'workOrderId' = $2 order by created_at desc limit 20`, [EDITORIAL, id]);
  const made = rows.map((r) => ({ request: obj(obj(r.inputs)?.request), person: obj(obj(r.inputs)?.person) }));
  const who = await names(c, [...done.map((d) => d.byId), ...jobs.map((j) => str(obj(j.payload)?.by) || null), str(answer?.by) || null, ...saved.map((x) => String(x.created_by)), ...made.flatMap((m) => [str(m.request?.by) || null, str(m.person?.by) || null])]);
  const name = (byId: string | null) => (byId ? (who.get(byId) ?? null) : null);

  const versions: VersionView[] = rows.map((r, i) => {
    const inputs = obj(r.inputs) ?? {};
    const quality = obj(r.quality) ?? {};
    const content = obj(r.content) ?? {};
    const editor = obj(quality.editor);
    const brief = storedBrief(inputs);
    const { request, person } = made[i]!;
    const before = i > 0 ? rows[i - 1]! : null;
    const cause: Cause = person
      ? { kind: "own", byId: str(person.by) || null, by: name(str(person.by) || null), at: iso(person.at), note: str(request?.note) }
      : request && isRework(request.kind)
        ? { kind: "request", request: { kind: request.kind, note: str(request.note), byId: str(request.by) || null, by: name(str(request.by) || null), at: iso(request.at) } }
        : !before
          ? { kind: "first" }
          : { kind: "again", after: str(obj(obj(before.quality)?.editor)?.decision?.outcome) === "reject" ? "editor" : before.quality_passed === true ? null : "checks" };
    return {
      id: String(r.id), n: i + 1, at: iso(r.created_at), kind: String(r.kind), title: str(content.title) || null, subject: str(content.subject) || null, text: str(content.text) || str(content.body),
      passed: r.quality_passed === true,
      brief: brief ? briefOf(brief, facts) : null,
      briefWithheld: strs(inputs.briefWithheld).map(sentence),
      editor: editor ? editorOf(editor) : null,
      checks: checksOf(quality, r.quality_passed === true, strs(r.claims).map((key) => ({ key, statement: facts.get(key) ?? null }))),
      corrections: correctionsOf(quality),
      cause,
    };
  });

  const campaignId = rows.toReversed().map((r) => str(obj(obj(r.inputs)?.context)?.campaignId)).find((x) => UUID.test(x)) ?? (UUID.test(str(meta?.campaignId)) ? str(meta?.campaignId) : null);
  const camp = campaignId ? await one<{ key: string; title: string }>(c, `select key, title from ov.campaigns where id = $1`, [campaignId]) : null;
  return {
    id: String(w.id), channel: String(w.channel), form: (w.form as string | null) ?? null, preview: w.preview === true, state: String(w.state),
    versions: versions.toReversed(),
    campaign: camp ? { key: String(camp.key), title: String(camp.title) } : null,
    requests: done.map((d) => ({ kind: d.kind, note: d.note, byId: d.byId, by: name(d.byId), at: d.at, unchanged: d.job ? (unchanged.get(d.job) ?? null) : null })).toReversed(),
    pending: jobs.map((j) => pendingOf(j, who)).filter((p): p is PendingView => !!p),
    answer: answer && isRework(answer.kind) ? { kind: answer.kind, note: done.findLast((d) => d.kind === answer.kind && d.at === iso(answer.at))?.note ?? "", byId: str(answer.by) || null, by: name(str(answer.by) || null), at: iso(answer.at) } : null,
    examples: saved.map((x) => ({ id: String(x.id), kind: kindOf(x.structured), active: x.active === true, by: name(String(x.created_by)), at: iso(x.created_at) })).filter((x) => x.kind !== "preference"),
    setAside: setAsideOf(String(w.state), str(meta?.retired)),
  };
}

const kindOf = (structured: unknown): TaughtKind => {
  const k = str(obj(structured)?.kind);
  return k === "example_good" || k === "example_bad" ? k : "preference";
};

export interface TaughtItem {
  id: string;
  kind: TaughtKind;
  text: string;
  active: boolean;
  by: string | null;
  at: string | null;
  /** The piece an example was saved from. */
  origin: { workOrderId: string; channel: string | null; form: string | null } | null;
}
export interface FeedbackItem extends RequestView {
  workOrderId: string;
  channel: string;
  /** The first words of the piece as it stands, to recognise it by. */
  excerpt: string | null;
  status: "done" | "waiting" | "failed";
}

/** What people taught Overvoid about writing: standing preferences, examples, and what they answered on pieces. */
export async function taught(c: pg.PoolClient, now: Date): Promise<{ preferences: TaughtItem[]; good: TaughtItem[]; bad: TaughtItem[]; feedback: FeedbackItem[]; active: number }> {
  const rows = await all<any>(
    c,
    `select i.id, i.text, i.structured, i.active, i.created_at, u.display_name as by from ov.shared_instructions i left join ov.users u on u.id = i.created_by
      where i.scope = $1 order by i.active desc, i.created_at desc limit 300`,
    [EDITORIAL],
  );
  const items: TaughtItem[] = rows.map((r) => {
    const o = obj(obj(r.structured)?.origin);
    return {
      id: String(r.id), kind: kindOf(r.structured), text: String(r.text), active: r.active === true, by: (r.by as string | null) ?? null, at: iso(r.created_at),
      origin: o && UUID.test(str(o.workOrderId)) ? { workOrderId: str(o.workOrderId), channel: str(o.channel) || null, form: str(o.form) || null } : null,
    };
  });
  const excerptSql = `(select coalesce(nullif(v.content->>'title', ''), v.content->>'text') from ov.asset_versions v join ov.assets a on a.id = v.asset_id where a.work_order_id = w.id order by v.created_at desc, v.id desc limit 1)`;
  const said = await all<any>(
    c,
    `select w.id, w.channel, f.value as entry, ${excerptSql} as excerpt
       from ov.work_orders w cross join lateral jsonb_array_elements(case when jsonb_typeof(w.meta->'feedback') = 'array' then w.meta->'feedback' else '[]'::jsonb end) f
      where w.meta ? 'feedback' order by f.value->>'at' desc nulls last limit 40`,
  );
  const jobs = await all<any>(
    c,
    `select j.id, j.payload, j.state, j.created_at, w.id as work_id, w.channel, ${excerptSql} as excerpt
       from (${PENDING_SQL}) j join ov.work_orders w on w.id::text = j.payload->>'workOrderId' order by j.created_at desc limit 40`,
    [now],
  );
  const who = await names(c, [...said.map((r) => str(obj(r.entry)?.by) || null), ...jobs.map((j) => str(obj(j.payload)?.by) || null)]);
  const excerpt = (t: unknown) => (str(t) ? str(t).replace(/\s+/g, " ").slice(0, 140) : null);
  const waiting: FeedbackItem[] = jobs.flatMap((j) => {
    const p = pendingOf(j, who);
    return p ? [{ kind: p.kind, note: p.note, byId: p.byId, by: p.by, at: p.at, workOrderId: String(j.work_id), channel: String(j.channel), excerpt: excerpt(j.excerpt), status: p.status }] : [];
  });
  const done: FeedbackItem[] = said.flatMap((r) => {
    const f = obj(r.entry);
    if (!f || !isRework(f.kind)) return [];
    const byId = str(f.by) || null;
    return [{ kind: f.kind as ReworkKind, note: str(f.note), byId, by: byId ? (who.get(byId) ?? null) : null, at: iso(f.at), workOrderId: String(r.id), channel: String(r.channel), excerpt: excerpt(r.excerpt), status: "done" as const }];
  });
  return {
    preferences: items.filter((i) => i.kind === "preference"), good: items.filter((i) => i.kind === "example_good"), bad: items.filter((i) => i.kind === "example_bad"),
    feedback: [...waiting, ...done].slice(0, 40),
    active: items.filter((i) => i.active).length,
  };
}

/** Whether every new piece waits for a person before it is published; null when the control is not recorded. */
/**
 * A piece that is going out, as the entry it waits in shows it (D-104): that entry, the wording of the version
 * waiting there, and whether wording a person gave is already on its way through the checks.
 */
export async function waitingPiece(c: pg.PoolClient, workOrderId: string): Promise<{ state: string; actionKind: string; role: string | null; editing: boolean; itemId: string | null; title: string; text: string } | null> {
  const w = await one<any>(
    c,
    `select w.state, w.action_kind, w.role, (w.meta ? 'editOf') as editing, d.id as item_id, av.content
       from ov.work_orders w
       left join ov.actions a on a.work_order_id = w.id and a.state = 'pending_review'
       left join ov.decision_items d on d.current_action_id = a.id and d.state = 'waiting'
       left join ov.asset_versions av on av.id = a.asset_version_id
      where w.id = $1 order by d.requested_at desc nulls last limit 1`,
    [workOrderId],
  );
  if (!w) return null;
  const s = (x: unknown) => (typeof x === "string" ? x.trim() : "");
  return { state: String(w.state), actionKind: String(w.action_kind), role: (w.role as string | null) ?? null, editing: w.editing === true, itemId: w.item_id ? String(w.item_id) : null, title: s(w.content?.title), text: s(w.content?.text) || s(w.content?.body) };
}

export async function approveBeforePublishing(c: pg.PoolClient): Promise<boolean | null> {
  const r = await one<{ enabled: boolean }>(c, `select enabled from ov.review_controls where control = 'review_o'`);
  return r ? r.enabled === true : null;
}

// A piece the editor turned down and that has not been written again since: it is set aside with the editor's reason.
const REJECTED = `w.state = 'retired' and w.meta->>'retired' ilike 'editor:%'`;
const REJECTED_WHY = `regexp_replace(w.meta->>'retired', '^editor:\\s*', '', 'i')`;

/** Why the editor turned down each of these pieces; pieces it did not turn down are left out. */
export async function editorRejections(c: pg.PoolClient, ids: readonly string[]): Promise<Map<string, string>> {
  const wanted = ids.filter((x) => UUID.test(x));
  if (!wanted.length) return new Map();
  const rows = await all<{ id: string; why: string }>(c, `select w.id, ${REJECTED_WHY} as why from ov.work_orders w where w.id = any($1::uuid[]) and ${REJECTED}`, [wanted]);
  return new Map(rows.map((r) => [String(r.id), sentence(String(r.why ?? ""))]));
}

/** The pieces the editor turned down, newest first, as rows of the Content list, each with the editor's reason. */
export async function editorRejected(c: pg.PoolClient, limit: number, offset = 0): Promise<{ total: number; rows: Array<WorkRow & { editorWhy: string }> }> {
  const total = (await one<{ n: number }>(c, `select count(*)::int as n from ov.work_orders w where ${REJECTED}`))!.n;
  if (!total || limit <= 0) return { total, rows: [] };
  const rows = await all<any>(
    c,
    `select w.id, w.channel, w.state, w.preview, w.angle, w.destination_url, w.created_at, ${REJECTED_WHY} as why, o.products, f.summary as need, v.content
       from ov.work_orders w
       left join ov.opportunities o on o.id = w.opportunity_id
       left join lateral (select summary from ov.findings where id = any(o.finding_ids) and not (meta ? 'withdrawn') order by evidence_strength desc limit 1) f on true
       left join lateral (select v.content from ov.asset_versions v join ov.assets s on s.id = v.asset_id where s.work_order_id = w.id order by v.created_at desc, v.id desc limit 1) v on true
      where ${REJECTED} order by w.created_at desc, w.id limit $1 offset $2`,
    [limit, offset],
  );
  const media = await mediaOf(c, rows.map((r) => String(r.id)));
  const s = (x: unknown) => (typeof x === "string" && x ? x : null);
  return {
    total,
    rows: rows.map((r) => ({
      id: String(r.id), channel: String(r.channel), state: String(r.state), preview: r.preview === true, title: s(r.content?.title), subject: s(r.content?.subject), text: s(r.content?.text) ?? s(r.content?.body), angle: String(r.angle), need: (r.need as string | null) ?? null,
      products: (r.products as string[] | null) ?? [], destination: (r.destination_url as string | null) ?? null, account: null, madeAt: iso(r.created_at)!, reason: null, action: null, media: media.get(String(r.id)) ?? [],
      editorWhy: sentence(String(r.why ?? "")),
    })),
  };
}
