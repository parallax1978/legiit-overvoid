/**
 * What happens to an answer from the marketing lead or the campaign planner before anything is stored: checked in
 * code, repaired where what remains is coherent, refused otherwise. And what a stored strategy changes: its needs
 * become assignments for people, its campaign seeds become campaigns to plan, and its research questions join the
 * searches (sources-sync.ts reads them from the current strategy).
 *
 * Repair only removes. A theme, a sentence or an id the answer could not have taken from what it was given is taken
 * out; nothing is written in its place.
 */
import { createHash } from "node:crypto";
import type pg from "pg";
import { one } from "../../db/pool";
import type { EvidenceClass } from "../../core/types";
import { ROLE_SPECS, type CampaignProposal, type ChannelStateT, type RoleInput, type StrategyBody } from "../../roles/specs";
import { campaignForm } from "../../families/campaign-forms";
import { NOT_ASKED_CHANNELS } from "../channel-states";
import { enqueue } from "../jobs";
import { upsertTeamTask, type Department } from "../team-tasks";
import type { StoredStrategyInputs } from "./strategy-inputs";

type Defect = { code: string; detail: string };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const clean = (t: unknown, max: number): string => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const PASSES = 4;

// ---- Figures the answer was not given -----------------------------------------------------------------------------

const URLS = /\bhttps?:\/\/[^\s)]+/gi;
const NUMBERS = /\d[\d,.]*\+?/g;
const figure = (n: string) => n.replace(/[,+]/g, "").replace(/\.+$/, "");

/** The figures a validator found in nothing the role was given, as it compares them (separators and a closing stop removed). */
export function ungrounded(defects: readonly Defect[]): Set<string> {
  const out = new Set<string>();
  for (const d of defects) {
    const m = d.code === "ungrounded_number" ? /^"(.*)" is in nothing you were given$/.exec(d.detail) : null;
    if (m) out.add(figure(m[1]!));
  }
  return out;
}

/**
 * The text without the sentences that state one of those figures. Nothing is written in their place. `read` gives a
 * sentence as the check for figures reads it (see idWording): by default, as written.
 */
export function withoutFigures(text: string, figures: ReadonlySet<string>, read: (s: string) => string = (s) => s): string {
  if (!text || !figures.size) return text;
  const stated = (s: string) => (read(s).replace(URLS, " ").match(NUMBERS) ?? []).some((n) => figures.has(figure(n)));
  return text.split(/(?<=[.!?])\s+/).filter((s) => !stated(s)).join(" ").trim();
}

// ---- Ids written into the wording --------------------------------------------------------------------------------

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Words that introduce ids inside a bracket: "(see e3)", "(evidence: e3, e12)". */
const ID_LABELS = "(?:(?:see|per|from|evidence|facts?|ids?|sources?|search(?:es)?|quotes?|findings?|statements?)\\b[\\s:]*)*";

/**
 * A role is given short ids (e12, f3, s7) and cites them in lists of their own. Many answers also write them into a
 * sentence ("... what to fix first (e3, e12)."), and the planner's contract asks for it. An id is not a figure, but
 * the contracts' check for figures reads the digits of "e12" as the number 12, and a sentence that states a figure the
 * role was not given is removed: a proposal could lose its research, and be refused, for citing its evidence.
 *
 * So, for the ids the role was given (never for an id it made up itself, and never for any other token):
 * - `strip` takes a bracket that holds nothing but such ids out of the wording. The ids stay in the item's own list,
 *   where the app resolves them to the quote or the fact; in a sentence they mean nothing to a reader.
 * - `mask` gives a text as the check for figures should read it, with the digits of such an id elsewhere in a
 *   sentence left out. What is stored keeps the id as written. Every other number is checked as before.
 */
export function idWording(ids: Iterable<string>): { strip: (t: string) => string; mask: (t: string) => string } {
  const known = [...new Set([...ids].filter((id) => /^[A-Za-z][A-Za-z0-9_-]*$/.test(id) && /\d/.test(id)))].sort((a, b) => b.length - a.length);
  if (!known.length) return { strip: (t) => t, mask: (t) => t };
  const anId = `(?:${known.map(escapeRe).join("|")})`;
  const token = new RegExp(`(?<![A-Za-z0-9_-])${anId}(?![A-Za-z0-9_-])`, "gi");
  const bracket = new RegExp(`\\s*[(\\[]\\s*${ID_LABELS}${anId}(?:\\s*(?:,|;|/|&|and|to|-|\u2013)\\s*${anId})*\\s*[)\\]]`, "gi");
  return {
    strip: (t) => {
      const out = t.replace(bracket, "");
      return out === t ? t : out.replace(/\s+([.,;:!?])/g, "$1").replace(/\s{2,}/g, " ").trim();
    },
    mask: (t) => t.replace(token, (m) => m.replace(/\d/g, "")),
  };
}

/** Where an answer holds ids and keys themselves, not wording about them. */
const ID_FIELDS: ReadonlySet<string> = new Set(["id", "key", "audienceId", "themeId", "evidenceIds", "factIds"]);

/** Every piece of wording in an answer passed through `f`. The fields that hold ids and keys are left as they are. */
function mapWording<T>(v: T, f: (t: string) => string): T {
  if (typeof v === "string") return f(v) as unknown as T;
  if (Array.isArray(v)) return v.map((x) => mapWording(x, f)) as unknown as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, ID_FIELDS.has(k) ? x : mapWording(x, f)])) as T;
  return v;
}
const ID_NOTE = "Took evidence and fact ids out of the wording; each item keeps them in its own list.";

/** A campaign key as the campaigns table accepts it (lower-case letters, digits, hyphens and underscores). */
export function campaignKey(key: string, title: string): string {
  const k = key.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[^a-z0-9]+/, "").replace(/-+$/, "").slice(0, 60);
  return k || `campaign-${sha(title).slice(0, 8)}`;
}

// ---- The strategy ----------------------------------------------------------------------------------------------------

export interface StrategyRepair {
  /** The strategy to store, or null when nothing may be stored. */
  body: StrategyBody | null;
  /** What was taken out, in plain words. */
  repairs: string[];
  /** Why nothing is stored. */
  refused: string | null;
  /** The answer recruits freelancers or sellers (OD-09): a problem to record, never a strategy. */
  recruitment: boolean;
}

/** Wording a model leaves where a real sentence belongs: the whole text is a stand-in, not a sentence that mentions one. */
const STAND_IN = /^\W*(?:(?:this is )?(?:just )?(?:a )?placeholder(?: (?:text|value|summary|content|here|for\b.{0,60}))?|tbd|tba|to-?do|string|text|test|example|x{3,}|lorem ipsum\b.*|to be (?:written|determined|decided|added|confirmed|completed|filled in))\W*$/i;

/**
 * What makes an answer unfinished, in plain words; none when it is a whole plan (D-105). A plan has no stand-in wording
 * and says what to find out next or what it needs from people. One that would take the place of a plan also has a
 * theme to pursue, a campaign (its own, or one already on record that goes on) and says what changed. A first plan may
 * do without those three: where the evidence is thin, its research is what brings more.
 */
export function unfinished(answer: StrategyBody, input: Pick<RoleInput<"cmo">, "previous" | "campaigns">): string[] {
  const out: string[] = [];
  const left = new Set<string>();
  mapWording(answer, (t) => {
    if (STAND_IN.test(t)) left.add(t.trim().slice(0, 60));
    return t;
  });
  if (left.size) out.push(`it still holds stand-in wording (${[...left].slice(0, 3).map((t) => `"${t}"`).join(", ")})`);
  if (!answer.research.length && !answer.needs.length) out.push("it names nothing to find out next and nothing it needs from people");
  if (input.previous) {
    if (!answer.themes.some((t) => t.status === "pursue")) out.push("it has no theme to pursue");
    if (!answer.campaigns.length && !input.campaigns.length) out.push("it has no campaign");
    if (!answer.changed.trim()) out.push("it does not say what changed");
  }
  return out;
}

/**
 * The marketing lead's answer, made to rest only on what it was given. Recruitment wording anywhere refuses the whole
 * answer. An id it was not given is dropped from its list; a theme marked pursue that is left with no evidence is
 * dropped with its campaigns; a sentence stating a figure it was not given is removed. When the summary or every
 * theme goes that way, nothing is stored. An answer that is not a finished plan is never stored (`unfinished`).
 */
export function repairStrategy(answer: StrategyBody, input: RoleInput<"cmo">): StrategyRepair {
  const validate = ROLE_SPECS.cmo.validate;
  const repairs: string[] = [];
  const note = (t: string) => void (repairs.includes(t) || repairs.push(t));
  const products = new Set(input.products.map((p) => p.id));
  const known = new Set([...input.evidence.map((e) => e.id), ...input.search.map((s) => s.id)]);
  const ids = idWording([...known, ...input.products.flatMap((p) => p.facts.map((f) => f.id))]);
  const check = (x: StrategyBody) => validate(mapWording(x, ids.mask), input);
  let b = mapWording(clone(answer), ids.strip);
  if (JSON.stringify(b) !== JSON.stringify(answer)) note(ID_NOTE);
  b.campaigns = b.campaigns.map((k) => ({ ...k, key: campaignKey(k.key, k.title) }));
  let defects: Defect[] = [];
  for (let pass = 0; pass < PASSES; pass++) {
    defects = check(b);
    if (!defects.length) break;
    const recruits = defects.filter((d) => d.code === "recruitment");
    if (recruits.length) return { body: null, repairs, recruitment: true, refused: `The answer was worded to recruit freelancers or sellers (${recruits.map((d) => d.detail).join("; ").slice(0, 300)}).` };

    const figures = ungrounded(defects);
    const said = (t: string, where: string) => {
      const kept = withoutFigures(t, figures, ids.mask);
      if (kept !== t) note(`Removed a sentence from ${where} that stated a figure it was not given.`);
      return kept;
    };
    const keepIds = (list: string[], where: string) => {
      const kept = list.filter((id) => known.has(id));
      if (kept.length < list.length) note(`Removed evidence it was not given (${list.filter((id) => !known.has(id)).join(", ")}) from ${where}.`);
      return kept;
    };
    const ofProduct = <T extends { product: string }>(list: T[], what: (x: T) => string) =>
      list.filter((x) => {
        if (!products.has(x.product)) note(`Dropped ${what(x)}: "${x.product}" is not a product it was given.`);
        return products.has(x.product);
      });

    const summary = said(b.summary, "the summary");
    const positioning = ofProduct(b.positioning, (p) => `the positioning for ${p.product}`).flatMap((p) => {
      const facts = input.products.find((x) => x.id === p.product)?.facts ?? [];
      const factIds = p.factIds.filter((f) => facts.some((x) => x.id === f));
      const statement = said(p.statement, `the positioning for ${p.product}`);
      if (factIds.length < p.factIds.length) note(`Removed facts it was not given (${p.factIds.filter((f) => !factIds.includes(f)).join(", ")}) from the positioning for ${p.product}.`);
      if (!statement || (p.factIds.length > 0 && !factIds.length)) {
        note(`Dropped the positioning for ${p.product}: it rested on nothing it was given.`);
        return [];
      }
      return [{ ...p, statement, factIds }];
    });
    const audiences = ofProduct(b.audiences, (a) => `audience ${a.id}`).flatMap((a) => {
      const who = said(a.who, `audience ${a.id}`);
      if (!who) {
        note(`Dropped audience ${a.id}: its description rested on a figure it was not given.`);
        return [];
      }
      return [{ ...a, who, problem: said(a.problem, `audience ${a.id}`), motivation: said(a.motivation, `audience ${a.id}`), objections: a.objections.map((o) => said(o, `audience ${a.id}`)).filter(Boolean), evidenceIds: keepIds(a.evidenceIds, `audience ${a.id}`) }];
    });
    const themes = ofProduct(b.themes, (t) => `theme ${t.id}`).flatMap((t) => {
      const title = said(t.title, `theme ${t.id}`);
      const evidenceIds = keepIds(t.evidenceIds, `theme ${t.id}`);
      const why = !title ? "its title rested on a figure it was not given" : !audiences.some((a) => a.id === t.audienceId) ? "its audience is not in the strategy" : t.status === "pursue" && !evidenceIds.length ? "it is marked to pursue and cites no evidence it was given" : null;
      if (why) {
        note(`Dropped theme ${t.id}: ${why}.`);
        return [];
      }
      return [{ ...t, title, insight: said(t.insight, `theme ${t.id}`), why: said(t.why, `theme ${t.id}`), evidenceIds }];
    });
    const keys = new Set<string>();
    const campaigns = ofProduct(b.campaigns, (k) => `campaign ${k.key}`).flatMap((k) => {
      const theme = themes.find((t) => t.id === k.themeId);
      const title = said(k.title, `campaign ${k.key}`);
      const why = !title ? "its title rested on a figure it was not given" : !theme ? "its theme is not in the strategy" : theme.status !== "pursue" ? "its theme is not marked to pursue" : theme.product !== k.product ? `its theme is about ${theme.product}` : keys.has(k.key) || input.campaigns.some((x) => x.key === k.key) ? "a campaign with this key already exists" : null;
      keys.add(k.key);
      if (why) {
        note(`Dropped campaign ${k.key}: ${why}.`);
        return [];
      }
      return [{ ...k, title, whyNow: said(k.whyNow, `campaign ${k.key}`) }];
    });
    const needs = b.needs.flatMap((n, i) => {
      const what = said(n.what, `need ${i + 1}`);
      if (!what) {
        note(`Dropped need ${i + 1}: it rested on a figure it was not given.`);
        return [];
      }
      return [{ ...n, what, why: said(n.why, `need ${i + 1}`), unlocks: said(n.unlocks, `need ${i + 1}`) }];
    });
    b = { ...b, summary, changed: said(b.changed, "what changed"), positioning, audiences, themes, research: ofProduct(b.research, (r) => `the research question "${r.query}"`), needs, campaigns };
    if (!b.summary) return { body: null, repairs, recruitment: false, refused: "The summary rested on figures that are in nothing it was given, so nothing true was left to store." };
  }
  if (defects.length && (defects = check(b)).length) return { body: null, repairs, recruitment: defects.some((d) => d.code === "recruitment"), refused: `The answer could not be made to rest on what it was given (${[...new Set(defects.map((d) => d.code))].join(", ")}).` };
  if (answer.themes.length && !b.themes.length) return { body: null, repairs, recruitment: false, refused: "Every theme in the answer rested on evidence it was not given, so no strategy was left to store." };
  const missing = unfinished({ ...b, changed: answer.changed }, input);
  if (missing.length) return { body: null, repairs, recruitment: false, refused: `The answer was not a finished plan: ${missing.join("; ")}.` };
  return { body: b, repairs, refused: null, recruitment: false };
}

// ---- A campaign proposal -------------------------------------------------------------------------------------------

export interface BlockedPiece {
  assetKey: string;
  form: string;
  channel: string;
  reason: string;
}

export interface ProposalRepair {
  proposal: CampaignProposal | null;
  repairs: string[];
  /** Pieces the plan named that are not made, each with the reason. */
  blocked: BlockedPiece[];
  refused: string | null;
  recruitment: boolean;
}

const NOT_ASKED = new RegExp(`\\b(${NOT_ASKED_CHANNELS.map((c) => c[0]!.toUpperCase() + c.slice(1)).filter((c) => c !== "Threads" && c !== "Overvoid_site").join("|")})\\b|\\b(on|to|for|a|an|the|connect|Connect) Threads\\b|\\bMeta(’s|'s)? (networks?|accounts?|platforms?|apps?)\\b|\\bDNS record\\b`);
/** An ask to connect or use a channel the owner has said is not wanted (Bluesky, Meta's networks, an address for pages of Overvoid's own). */
export const asksForUnwantedChannel = (text: string): boolean => NOT_ASKED.test(text);

/**
 * The planner's answer, made to rest only on what it was given. A piece worded to recruit is removed and recorded as
 * blocked, and a task worded that way is removed; recruitment in the campaign's own title, opportunity or concept
 * refuses the whole proposal. Ids, forms and channels it was not given are dropped, as are sentences stating a figure
 * it was not given. With no piece or no research left, nothing is stored.
 */
export function repairProposal(answer: CampaignProposal, input: RoleInput<"planner">): ProposalRepair {
  const validate = ROLE_SPECS.planner.validate;
  const repairs: string[] = [];
  const blocked: BlockedPiece[] = [];
  const note = (t: string) => void (repairs.includes(t) || repairs.push(t));
  const refuse = (refused: string, recruitment = false): ProposalRepair => ({ proposal: null, repairs, blocked, refused, recruitment });
  const block = (a: { key: string; form: string; channel: string }, reason: string) => void (blocked.some((x) => x.assetKey === a.key && x.reason === reason) || blocked.push({ assetKey: a.key, form: a.form, channel: a.channel, reason }));
  const known = new Set([...input.evidence.map((e) => e.id), ...input.search.map((s) => s.id)]);
  const ids = idWording([...known, ...input.product.facts.map((f) => f.id)]);
  const check = (x: CampaignProposal) => validate(mapWording(x, ids.mask), input);
  let p = mapWording(clone(answer), ids.strip);
  if (JSON.stringify(p) !== JSON.stringify(answer)) note(ID_NOTE);
  const before = p.people.length;
  p.people = p.people.filter((x) => !asksForUnwantedChannel(`${x.task} ${x.why}`));
  if (p.people.length < before) note("Removed a task that asked for a channel the owner has not asked for.");
  let defects: Defect[] = [];
  for (let pass = 0; pass < PASSES; pass++) {
    defects = check(p);
    if (!defects.length) break;
    const recruits = defects.filter((d) => d.code === "recruitment").map((d) => ({ field: d.detail.split(":")[0]!, detail: d.detail }));
    const whole = recruits.filter((r) => !r.field.startsWith("asset ") && !r.field.startsWith("task "));
    if (whole.length) return refuse(`The proposal was worded to recruit freelancers or sellers (${whole.map((r) => r.detail).join("; ").slice(0, 300)}).`, true);
    const badAssets = new Map(recruits.filter((r) => r.field.startsWith("asset ")).map((r) => [r.field.slice(6), r.detail]));
    const badTasks = new Set(recruits.filter((r) => r.field.startsWith("task ")).map((r) => Number(r.field.slice(5)) - 1));

    const figures = ungrounded(defects);
    const said = (t: string, where: string) => {
      const kept = withoutFigures(t, figures, ids.mask);
      if (kept !== t) note(`Removed a sentence from ${where} that stated a figure it was not given.`);
      return kept;
    };
    const keepIds = (list: string[], where: string) => {
      const kept = list.filter((id) => known.has(id));
      if (kept.length < list.length) note(`Removed evidence it was not given (${list.filter((id) => !known.has(id)).join(", ")}) from ${where}.`);
      return kept;
    };
    const keys = new Set<string>();
    const assets = p.assets.flatMap((a) => {
      const angle = said(a.angle, `piece ${a.key}`);
      const why = badAssets.has(a.key) ? `seller rule: its wording recruits freelancers or sellers (${badAssets.get(a.key)!.slice(0, 200)})`
        : !input.forms.some((f) => f.form === a.form && f.channel === a.channel) || !campaignForm(a.form, a.channel) ? `${a.form} on ${a.channel} is not something Overvoid can prepare`
        : keys.has(a.key) ? "another piece in the plan has the same key"
        : !angle ? "its angle rested on a figure the planner was not given" : null;
      keys.add(a.key);
      if (why) {
        block(a, why);
        note(`Left out piece ${a.key}: ${why}.`);
        return [];
      }
      return [{ ...a, angle, purpose: said(a.purpose, `piece ${a.key}`) }];
    });
    const people = p.people.flatMap((x, i) => {
      const task = badTasks.has(i) ? "" : said(x.task, `task ${i + 1}`);
      if (!task) {
        note(badTasks.has(i) ? `Removed task ${i + 1}: its wording recruits freelancers or sellers.` : `Removed task ${i + 1}: it rested on a figure the planner was not given.`);
        return [];
      }
      return [{ ...x, task, why: said(x.why, `task ${i + 1}`) }];
    });
    const alternatives = p.positioning.alternatives.flatMap((a) => {
      const evidenceIds = keepIds(a.evidenceIds, `the alternative "${a.name}"`);
      const factIds = a.factIds.filter((f) => input.product.facts.some((x) => x.id === f));
      if (factIds.length < a.factIds.length) note(`Removed facts it was not given from the alternative "${a.name}".`);
      if (!evidenceIds.length && !factIds.length) {
        note(`Dropped the alternative "${a.name}": nothing it was given supports it.`);
        return [];
      }
      return [{ ...a, evidenceIds, factIds, weakness: said(a.weakness, `the alternative "${a.name}"`), answer: said(a.answer, `the alternative "${a.name}"`) }];
    });
    const channels = p.channels.filter((x) => {
      const ok = input.channels.some((c) => c.channel === x.channel);
      if (!ok) note(`Dropped the channel "${x.channel}": it is not one Overvoid knows.`);
      return ok;
    }).map((x) => ({ ...x, role: said(x.role, `channel ${x.channel}`), why: said(x.why, `channel ${x.channel}`) }));
    const measurement = p.measurement.map((m) => ({ metric: said(m.metric, "the measurement"), how: said(m.how, "the measurement") })).filter((m) => m.metric);
    p = {
      ...p,
      title: said(p.title, "the title"),
      research: { summary: said(p.research.summary, "the research summary"), evidenceIds: keepIds(p.research.evidenceIds, "the research") },
      opportunity: said(p.opportunity, "the opportunity"), customer: said(p.customer, "the customer"), problem: said(p.problem, "the problem"), motivation: said(p.motivation, "the motivation"), reasoning: said(p.reasoning, "the reasoning"),
      positioning: { statement: said(p.positioning.statement, "the positioning"), alternatives },
      concept: { ...p.concept, idea: said(p.concept.idea, "the concept"), line: said(p.concept.line, "the working line") },
      channels, assets, measurement, people,
    };
    const empty = !p.title ? "title" : !p.research.summary ? "research summary" : !p.opportunity ? "opportunity" : !p.customer ? "customer" : !p.problem ? "problem" : !p.reasoning ? "reasoning" : !p.concept.idea ? "concept" : null;
    if (empty) return refuse(`The proposal's ${empty} rested on figures that are in nothing the planner was given.`);
    if (!p.research.evidenceIds.length) return refuse("The proposal's research cited no evidence the planner was given.");
    if (!p.assets.length) return refuse("No piece was left in the proposal that Overvoid can prepare.");
    if (!p.channels.length) return refuse("The proposal named no channel Overvoid knows.");
    if (!p.measurement.length) return refuse("The proposal's measurement rested on figures that are in nothing the planner was given.");
  }
  if (defects.length && (defects = check(p)).length) return refuse(`The proposal could not be made to rest on what the planner was given (${[...new Set(defects.map((d) => d.code))].join(", ")}).`, defects.some((d) => d.code === "recruitment"));
  return { proposal: p, repairs, blocked, refused: null, recruitment: false };
}

// ---- Storing a strategy and making it matter ---------------------------------------------------------------------

const STRATEGY_LOCK = "ov.strategies:write";

/**
 * Store the next version, unless another run stored one while this one was being written (then nothing is stored and
 * null is returned). One writer at a time: versions are taken under a transaction lock.
 *
 * A new version waits for the owner (D-103): it is stored as "waiting" and sets nothing in motion. An earlier version
 * that was still waiting is replaced by it, so one plan at most waits for a decision.
 */
export async function storeStrategy(
  c: pg.PoolClient,
  s: { body: StrategyBody; inputs: StoredStrategyInputs; hash: string; reason: string; roleRunId: string | null; evidenceClass: EvidenceClass; previousVersion: number | null },
  now: Date,
): Promise<{ id: string; version: number } | null> {
  await c.query(`select pg_advisory_xact_lock(hashtext($1))`, [STRATEGY_LOCK]);
  const latest = await one<{ version: number }>(c, `select version from ov.strategies order by version desc limit 1`);
  if ((latest ? Number(latest.version) : null) !== s.previousVersion) return null;
  const version = (s.previousVersion ?? 0) + 1;
  await c.query(`update ov.strategies set state = 'replaced' where state = 'waiting'`);
  const row = await one<{ id: string }>(
    c,
    `insert into ov.strategies (version, body, inputs, input_hash, reason, role_run_id, evidence_class, created_at) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
    [version, JSON.stringify(s.body), JSON.stringify(s.inputs), s.hash, s.reason.slice(0, 400), s.roleRunId, s.evidenceClass, now],
  );
  return { id: row!.id, version };
}

const MEANWHILE = "Overvoid keeps researching and preparing the work that does not depend on this.";

/** The department a need or a task is for. */
const department = (who: string): Department => (["owner", "developer", "marketer", "writer", "designer"].includes(who) ? (who as Department) : "other");

/**
 * The marketing lead addresses questions about the products and requests for figures to the owner. Staff can answer
 * those, so they are the marketers' work. The owner keeps what is his alone: a permission, a purchase, a decision or
 * his own word. Anything that is not plainly a request for information stays where the lead put it.
 * (Migration 0059 applies the same two patterns to the tasks that existed before this rule.)
 */
const ASKS_FOR_FACTS =
  /^(?:an answer|answers?\b|(?:more )?(?:verified )?facts?\b|(?:before publication, )?confirm (?:whether|if)\b|(?:share|provide|supply|send)\b.{0,80}\b(?:figures?|numbers?|data|counts?|statistics|stats|results|facts?|lists?|exports?|reports?|starts|sign-?ups|metrics)\b)/i;
const OWNERS_ALONE =
  /\b(?:(?:allow|permi|authori[sz]|grant|approv|sign[- ]in|log[- ]in|purchas|budget|contract|deci[ds]|personal|yourself)|(?:pay|pays|paying|payments?|paid|buy|buys|buying|your own|in person|on camera)\b)/i;
export function departmentFor(who: string, what: string): Department {
  const d = department(who);
  return d === "owner" && ASKS_FOR_FACTS.test(what.trim()) && !OWNERS_ALONE.test(what) ? "marketer" : d;
}

/**
 * What an approved plan sets in motion (D-103: nothing before the owner approves it).
 * - Each need becomes one assignment under a key made from who it is for and what it asks, so the same need in the
 *   next strategy is the same assignment. The strategy gives no step-by-step, so the assignment says what is asked,
 *   why and what it unlocks, and states no steps or figures of its own. A need to connect a channel the owner has not
 *   asked for is not handed to anyone.
 * - Each campaign seed the owner did not leave out becomes a campaign to plan (one planning job each); a key that
 *   exists is left as it is. Approving the plan approved these campaigns, so each carries that decision from the start
 *   and runs once its pieces are written, with no second decision (strategy-campaign.ts).
 * - The searches are rebuilt, so the strategy's research questions are asked at the sources' next turn.
 */
export async function applyStrategy(
  c: pg.PoolClient,
  s: { id: string; version: number; body: StrategyBody },
  x: { channels: readonly ChannelStateT[]; evidenceClass: EvidenceClass; leftOut?: readonly string[]; decidedBy?: string | null; decidedAt?: Date | null },
  now: Date,
): Promise<{ tasks: number; needsNotAsked: number; campaigns: string[]; leftOut: string[] }> {
  let tasks = 0;
  let needsNotAsked = 0;
  for (const n of s.body.needs) {
    const text = `${n.what} ${n.unlocks}`;
    if (asksForUnwantedChannel(text)) {
      needsNotAsked++;
      continue;
    }
    // The channels the need names (whole words: "X" is not found inside "next").
    const about = x.channels.filter((ch) => new RegExp(`(^|[^A-Za-z0-9])${ch.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9]|$)`, "i").test(text));
    const r = await upsertTeamTask(
      c,
      {
        key: `strategy:need:${sha(`${n.who}|${n.what.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}`).slice(0, 20)}`,
        title: clean(n.what, 200),
        department: departmentFor(n.who, n.what),
        value: null,
        valueBasis: "",
        body: {
          problem: n.what,
          evidence: about.map((ch) => ({ text: `${ch.name}: ${ch.note}` })),
          importance: n.why,
          // The strategy names the ask, not the steps: none are invented here.
          instructions: [n.what],
          urls: [],
          expected: "",
          criteria: [],
          unlocks: n.unlocks,
          meanwhile: MEANWHILE,
        },
        source: { kind: "strategy", strategyId: s.id, version: s.version },
        verify: { kind: "none" },
        evidenceClass: x.evidenceClass,
      },
      now,
    );
    if (r.created) tasks++;
  }
  const campaigns: string[] = [];
  const leftOut: string[] = [];
  const out = new Set(x.leftOut ?? []);
  for (const k of s.body.campaigns) {
    if (out.has(k.key)) {
      leftOut.push(k.key);
      continue;
    }
    const row = await one<{ id: string }>(
      c,
      `insert into ov.campaigns (key, strategy_id, product, title, state, seed, proposal, inputs, evidence_class, decided_by, decided_at, created_at, updated_at)
       values ($1, $2, $3, $4, 'proposed', $5, 'null'::jsonb, 'null'::jsonb, $6, $8, $9, $7, $7) on conflict (key) do nothing returning id`,
      [k.key, s.id, k.product, clean(k.title, 200) || k.key, JSON.stringify({ key: k.key, product: k.product, themeId: k.themeId, title: k.title, whyNow: k.whyNow }), x.evidenceClass, now, x.decidedAt ? (x.decidedBy ?? null) : null, x.decidedAt ?? null],
    );
    if (!row) continue;
    campaigns.push(k.key);
    await enqueue(c, { key: `campaign_plan:${row.id}`, class: "campaign_plan", payload: { campaignId: row.id }, dueAt: now, fairnessKey: "campaign_plan", evidenceClass: x.evidenceClass });
  }
  await enqueue(c, { key: `sources_sync:strategy:${s.version}`, class: "sources_sync", payload: { reason: "strategy" }, dueAt: now, fairnessKey: "sources_sync" });
  return { tasks, needsNotAsked, campaigns, leftOut };
}

/** A task the campaign's plan gives a person, under the campaign's key and the task's place in the plan. */
export async function campaignTasks(c: pg.PoolClient, k: { id: string; key: string; title: string }, proposal: CampaignProposal, evidenceClass: EvidenceClass, now: Date): Promise<number> {
  let n = 0;
  for (const [i, t] of proposal.people.entries()) {
    const r = await upsertTeamTask(
      c,
      {
        key: `campaign:${k.key}:${i + 1}`,
        title: clean(t.task, 200),
        department: departmentFor(t.who, t.task),
        value: null,
        valueBasis: "",
        body: {
          problem: t.task,
          evidence: [{ text: `Part of the campaign "${proposal.title}": ${proposal.opportunity}` }],
          importance: t.why,
          instructions: [t.task],
          urls: [],
          expected: "",
          criteria: [],
          unlocks: "",
          meanwhile: "Overvoid keeps preparing the campaign's own pieces as private drafts.",
        },
        source: { kind: "campaign", campaignId: k.id, campaignKey: k.key, task: i + 1 },
        verify: { kind: "none" },
        evidenceClass,
      },
      now,
    );
    if (r.created) n++;
  }
  return n;
}
