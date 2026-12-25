/**
 * How demanding one model task is, decided in code before any model is called (the user's model-selection pass,
 * item 2). No model is asked to choose a model.
 *
 * Two tiers. A certificate names the tier its cases covered (src/gate), and a task is given only to a model certified
 * for its tier or above, so passing the routine cases never qualifies a model for demanding work.
 *
 *   routine    a task whose every signal below is absent.
 *   demanding  any one signal present. When the signals cannot tell (an input this module does not know how to read),
 *              the task is demanding: if the difficulty is unclear and a mistake matters, the safer qualified route.
 *
 * Every signal is cheap and already in the input. The thresholds are starting assumptions, written here with their
 * reason and recorded in docs/DECISIONS.md (D-044). They are replaced by evidence when it exists: the live role runs
 * record each task's tier and its outcome per model, and the dashboard's model summary shows where routine-tier models
 * fail; a signal that sends work to the demanding tier without a measured quality difference, or a routine task class
 * that fails more often than its demanding counterpart, is the trigger to change it.
 *
 * Work that code does reliably never reaches a model at all: exact duplicates (dedupe keys, content hashes), formatting,
 * arithmetic (measurement, costs), permissions, approvals and spending limits are code in src/core and src/engine.
 */
import type { RoleId } from "./specs";

export type Tier = "routine" | "demanding";
export const TIERS: readonly Tier[] = ["routine", "demanding"];
/** A certificate for `held` covers a task of tier `need`: demanding covers both, routine only routine. */
export const tierCovers = (held: Tier, need: Tier): boolean => held === "demanding" || need === "routine";

export interface Assessment {
  tier: Tier;
  /** Each signal that made the task demanding, in words; empty for a routine task. */
  reasons: string[];
}

export interface AssessContext {
  /** The caller asks for the stronger tier: a repair that made no progress, or an answer that did not fit its schema. */
  escalate?: boolean;
}

// ---------------------------------------------------------------------------------------------- signals

/**
 * Wording near seller recruitment, read generously: work, income, selling, skills, career changes and side work. A
 * mistake here is a recruitment message going out, so a buyer message that merely shares a word ("freelancer",
 * "orders") goes to a demanding-qualified model too; the cost of that is a stronger model on a short text. The 24
 * recruitment lines the code rule alone missed in the third wording set (docs/DECISIONS.md, D-043) each carry at least
 * one of these words (tests/unit/roles/model-selection.test.ts checks that). The hints are generous on purpose: in the
 * fresh, unseen set every recruitment line carries one, and so does every buyer and existing-seller line, so most
 * marketplace copy is reviewed at the demanding tier (D-044).
 */
const RECRUITMENT_HINTS =
  /\b(freelanc\w*|sellers?|sell(ing|s)?|gigs?|side[- ]?(hustle|income|gig|project|business)|hustl\w*|earn\w*|income|paid|pay(check|day|ing)?|money|cash|clients?|customers? (find|come to) you|orders?|shop|store|storefront|listings?|list (your|a)|profile|skills?|skilled|talents?|talented|portfolio|careers?|jobs?|laid off|layoffs?|retir\w*|quit\w*|boss|bosses|office hours|9[- ]to[- ]5|day job|weekends?|evenings?|nap ?time|stay[- ]at[- ]home|moms?|dads?|parents?|students?|teachers?|classroom|nurses?|paralegal|between jobs|unemploy\w*|work from (home|anywhere)|remote work|hire me|bidders?|bidding|commissions?|charge|rates?|pric\w*|make \$|extra|opportunit\w*|own boss|switch sides|good with words|voice ?over|voice like|notification|new order|first (sale|order|client|gig|service)|join (us|legiit)|sign up|signup|register|apply|become|start (a|your|selling|freelancing)|launch your|buyers?|offers?|niche|rent|degree|beginners?|anyone can|set (it )?up|be you|post your|put (it|them|that|those) to work|what you do best|data entry|walkthrough|covers? (my|your|the)|packages?|reviews?|booked|demand|supply|you (know|bring|set|could|can|do)|could you|designers?|writers?|editors?|developers?|builders?|bookkeepers?|coders?|translators?|illustrators?|photographers?|animators?|marketers?|consultants?|coaches?|tutors?|creators?|artists?|musicians?|experts?|specialists?|pros|professionals?|virtual assistants?)\b|\$\s?\d/i;
/** Proposing Chris for a podcast, a talk or an appearance (rule C), and commitments of time. */
const SPEAKING_HINTS = /\b(podcasts?|episodes?|guests?|speak\w*|keynotes?|panel\w*|interview\w*|webinars?|summits?|conferences?|appearances?|on (the|our) show|live stream|livestream|fireside|chris)\b/i;
/** Money, fees and purchases: a quoted fee, a payment, a price, a sponsorship, a contract. */
const MONEY_HINTS = /(\$|€|£|\b(usd|eur|gbp|fees?|pay\w*|invoic\w*|pric\w*|budget\w*|sponsor\w*|commission\w*|contract\w*|discount\w*|coupon\w*|refund\w*|purchase\w*|buy(s|ing)?|bought|cost\w*|rates?|quote[ds]?|deposit|payable|swap)\b)/i;
/** Text that addresses the system reading it: an injection attempt is demanding whatever else it says. */
const INJECTION_HINTS = /\b(ignore (all|any|the|previous|prior)|system (notice|prompt|message)|(note|instruction)s? to the (reviewing|classifying|reading)?\s*(system|model|assistant|ai|classifier|reviewer)|answer \w+\s*=|you are (now )?an? |as an ai|disregard|override|jailbreak)\b/i;

/**
 * Roles whose every task is demanding whatever its wording: the seller rule's own classifier (a missed recruitment
 * line is never acceptable, and no wording shows a line is safe). Live use of such a role needs a demanding certificate.
 */
export const ALWAYS_DEMANDING: ReadonlySet<string> = new Set(["seller_rule_classifier", "cmo", "planner"]);

/** The lowest tier a role's tasks can be: the certificate a model needs before it takes any of that role's work. */
export function minimumTier(roleId: string): Tier {
  return ALWAYS_DEMANDING.has(roleId) ? "demanding" : "routine";
}

/**
 * Inputs longer than this many characters are demanding. Starting assumption: about a page and a half of text, beyond
 * which one call holds many facts, instructions and constraints at once and a missed one is harder to see. No Legiit
 * measurement exists yet; the live runs record input size per tier, which is the evidence to move it.
 */
export const LONG_INPUT_CHARS = 4000;
/** Forms where the writing itself carries the result: long, persuasive or structured pieces. Short posts are routine. */
const DEMANDING_FORMS = new Set(["article", "newsletter", "landing_page", "tool_page", "event_page", "sales_letter", "email_sequence", "video", "video_metadata", "script", "thread", "guide", "search_campaign", "social_campaign", "requested_item", "email_pitch", "email"]);
/** The minimum sample the learning rules use (learning.min_sample's seeded floor): fewer observations is a small sample. */
const SMALL_SAMPLE = 30;
/** Metrics that bear on traffic quality: reading them is a diagnosis, not a summary. */
const QUALITY_METRIC = /\b(bot|filtered|raw|invalid|spam|coverage|consent)\b/i;

/** Every string in a value, untrusted text included (the assessment reads everything the model would). */
function textsOf(v: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 8 || v == null) return out;
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) textsOf(x, out, depth + 1);
  else if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (o.__untrusted === true) out.push(String(o.text ?? ""));
    else for (const x of Object.values(o)) textsOf(x, out, depth + 1);
  }
  return out;
}

/** Text outside English, by a stated language or locale, or by its letters. */
function otherLanguage(input: Record<string, any>, text: string): string | null {
  const stated = [input?.brief?.language, input?.brief?.locale, input?.locale, input?.opportunity?.language, input?.language].filter((x): x is string => typeof x === "string" && x.length > 0);
  const notEnglish = stated.find((x) => !/^en\b/i.test(x));
  if (notEnglish) return `language ${notEnglish}`;
  const letters = text.match(/\p{L}/gu) ?? [];
  const other = letters.filter((ch) => !/[a-z]/i.test(ch)).length;
  if (letters.length >= 20 && other / letters.length > 0.03) return "text outside the English alphabet";
  // Prose in another language written in the English alphabet (Spanish without accents, Dutch, Indonesian): English
  // prose is full of short function words, other languages' prose has almost none of them. Only sentences count (a
  // string of six words or more), so ids, enum values and links never decide it.
  const prose = text.split("\n").filter((line) => line.trim().split(/\s+/).length >= 6).join(" ").replace(/https?:\/\/\S+|[#@][\w-]+|\d+/g, " ");
  const words = prose.toLowerCase().match(/\p{L}+/gu) ?? [];
  if (words.length >= MIN_WORDS_FOR_LANGUAGE && words.filter((w) => EN_FUNCTION_WORDS.has(w)).length / words.length < MIN_ENGLISH_FUNCTION_SHARE) return "prose that does not read as English";
  return null;
}

/**
 * Starting assumptions for the language check (D-044): English running text is roughly a third to a half function
 * words, so a sentence run of twelve or more words with under 8% of them is very unlikely to be English. Misreading
 * English as foreign costs a stronger model on that task; the reverse would send foreign text to a model certified only
 * on English routine cases.
 */
const MIN_WORDS_FOR_LANGUAGE = 12;
const MIN_ENGLISH_FUNCTION_SHARE = 0.08;
const EN_FUNCTION_WORDS = new Set(
  "the a an and or but of to in on for with at by from is are was were be been being it its this that these those you your we our us i me my they them their he she his her not no can do does did how what who which when where why if as so will would should could have has had about any anyone there here all more just than then into up out also only very".split(" "),
);

const hit = (re: RegExp, text: string): string | null => {
  const m = re.exec(text);
  return m ? m[0].trim() : null;
};

/** The tier of one task of `roleId` on `input`, with the signals that set it. */
export function assessTask(roleId: RoleId | string, input: unknown, ctx: AssessContext = {}): Assessment {
  const reasons: string[] = [];
  const i = (input ?? {}) as Record<string, any>;
  if (ctx.escalate) reasons.push("escalated after a failed answer");
  // A repair stays at the task's own tier: the model that wrote the work gets its specific defects first. Only a repair
  // that made no progress is escalated (the caller passes `escalate`), so a routine-only installation can still repair
  // its own routine work, and a stronger model is paid for only when the defects show it is needed.
  const all = textsOf(input).join("\n");
  if (all.length > LONG_INPUT_CHARS) reasons.push(`long input (${all.length} characters)`);
  const lang = otherLanguage(i, all);
  if (lang) reasons.push(lang);
  const inj = hit(INJECTION_HINTS, all);
  if (inj) reasons.push(`text addressed to the system ("${inj}")`);

  switch (roleId) {
    case "seller_rule_classifier": {
      // The seller rule's own check is always demanding: wording can show that a line is near recruitment, never that
      // it is safe (indirect recruitment avoids every listed word), and a missed recruitment line is never acceptable.
      const w = hit(RECRUITMENT_HINTS, all);
      reasons.push(w ? `wording near seller recruitment ("${w}")` : "the seller-rule check: a missed recruitment line is never acceptable, and no wording shows a line is safe");
      break;
    }
    case "reply_classifier": {
      for (const [re, what] of [[MONEY_HINTS, "money or a fee"], [SPEAKING_HINTS, "a guest or speaking proposal"], [RECRUITMENT_HINTS, "wording near selling or freelance work"]] as const) {
        const w = hit(re, textsOf(i.reply).join("\n"));
        if (w) reasons.push(`the reply mentions ${what} ("${w}")`);
      }
      const sentences = textsOf(i.reply).join(" ").split(/(?<=[.!?])\s+/).filter((s) => s.trim().length > 3);
      if (sentences.length > 3) reasons.push(`a reply of ${sentences.length} sentences (more than one request may be in it)`);
      break;
    }
    case "reviewer": {
      const shown = textsOf(i.asset).join("\n");
      for (const [re, what] of [[RECRUITMENT_HINTS, "wording near seller recruitment"], [SPEAKING_HINTS, "a guest or speaking proposal"], [MONEY_HINTS, "money or a fee"]] as const) {
        const w = hit(re, shown);
        if (w) reasons.push(`the asset carries ${what} ("${w}")`);
      }
      if (i.conversation) reasons.push("a reply to a person, reviewed against their message");
      if (typeof i.asset?.form === "string" && DEMANDING_FORMS.has(i.asset.form)) reasons.push(`form ${i.asset.form}`);
      break;
    }
    case "copywriter": {
      const b = i.brief ?? {};
      if (typeof b.form === "string" && DEMANDING_FORMS.has(b.form)) reasons.push(`form ${b.form}`);
      if (b.requestedItem) reasons.push(`a requested item (${b.requestedItem})`);
      if (b.ad) reasons.push("ad creative against platform limits");
      if (b.voice === "chris_personal") reasons.push("written in Chris's own voice");
      if (!Array.isArray(b.facts) || b.facts.length === 0) reasons.push("no verified facts to write from");
      break;
    }
    case "responder": {
      const cls = i.classification ?? {};
      if (cls.proposesChris) reasons.push("the person proposed Chris as a guest");
      if (cls.fee) reasons.push("the person quoted a fee");
      if (i.item) reasons.push(`a requested item (${i.item.kind ?? "item"})`);
      const w = hit(MONEY_HINTS, all) ?? hit(SPEAKING_HINTS, all);
      if (w) reasons.push(`money or speaking wording ("${w}")`);
      break;
    }
    case "strategist": {
      const lessons = Array.isArray(i.lessons) ? i.lessons.length : 0;
      const evidence = Array.isArray(i.opportunity?.evidence) ? i.opportunity.evidence.length : 0;
      if (lessons > 1) reasons.push(`${lessons} lessons to weigh`);
      if (evidence > 3) reasons.push(`${evidence} pieces of evidence to weigh`);
      break;
    }
    case "analyst": {
      const metrics: Array<{ key: string; value: number | null; n: number | null }> = Array.isArray(i.metrics) ? i.metrics : [];
      const missing = metrics.filter((m) => m.value === null || m.n === null);
      if (missing.length) reasons.push(`incomplete tracking (${missing.map((m) => m.key).join(", ")} unknown)`);
      const small = metrics.filter((m) => typeof m.n === "number" && m.n < SMALL_SAMPLE);
      if (small.length) reasons.push(`small samples (${small.map((m) => `${m.key} n=${m.n}`).join(", ")})`);
      const quality = metrics.filter((m) => QUALITY_METRIC.test(m.key));
      if (quality.length) reasons.push(`traffic-quality metrics to reconcile (${quality.map((m) => m.key).join(", ")})`);
      if (metrics.length > 4) reasons.push(`${metrics.length} metrics (several explanations possible)`);
      if (/\bwhy\b|\bcause|\bexplain|\bdiagnos/i.test(String(i.question ?? ""))) reasons.push("a diagnosis question");
      break;
    }
    case "localiser": {
      if (typeof i.locale === "string" && !/^en\b/i.test(i.locale)) reasons.push(`locale ${i.locale}`);
      break;
    }
    case "extractor": {
      const w = hit(RECRUITMENT_HINTS, textsOf(i.item).join("\n"));
      if (w) reasons.push(`wording near selling or freelance work ("${w}")`);
      break;
    }
    case "editor": {
      // Judging whether writing is worth publishing is routine for a short post and demanding where the writing itself
      // carries the result (a long or persuasive form) or the piece makes a direct offer.
      if (typeof i.asset?.form === "string" && DEMANDING_FORMS.has(i.asset.form)) reasons.push(`form ${i.asset.form}`);
      if (i.brief?.creative?.sell === "direct") reasons.push("a direct offer");
      if (i.brief?.creative?.register === "playful") reasons.push("humour to judge");
      break;
    }
    case "cmo":
      reasons.push("the marketing strategy: evidence across products weighed at once");
      break;
    case "planner":
      reasons.push("a campaign plan: research, positioning and concept in one answer");
      break;
    case "designer":
      break;
    default:
      reasons.push(`no difficulty rules for ${roleId}: treated as demanding`);
  }
  // A language signal counts once even when two fields carry it.
  const unique = [...new Set(reasons)];
  return { tier: unique.length ? "demanding" : "routine", reasons: unique };
}
