/**
 * Editorial checks in code, beside the editor's judgement (src/roles/voice.ts).
 *
 * Two things live here. First, wording no piece should carry whoever wrote it: stock filler and requests for
 * engagement. They are found in code so a writer is asked to fix exactly that line, and so a piece never depends on a
 * model noticing them. Second, the decision made from the editor's scores: the editor can say "publish", but a piece
 * goes on only when its scores clear the recorded bar and it would not read the same under a competitor's name.
 * A compliance pass alone never makes a piece publishable.
 */
/** How a piece goes about its job. The strategist picks one per piece, with a reason; the writer follows it. */
export const APPROACHES = ["proof", "concept", "personality", "insider", "teach", "plain"] as const;
export type Approach = (typeof APPROACHES)[number];
export const REGISTERS = ["serious", "dry", "playful"] as const;
/** How much of a pitch the piece is: nothing at all, one honest mention, or a direct offer. */
export const SELL_LEVELS = ["none", "soft", "direct"] as const;
/** What the editor may report. Each is repaired by the writer or, when the piece should not exist, ends it. */
export const EDITOR_CODES = [
  "generic", "swap_brand", "weak_opening", "stock_question", "filler", "no_reader", "no_idea", "not_funny", "not_persuasive", "teaches_nothing",
  "pitch_out_of_place", "no_proof", "forced_cta", "engagement_bait", "wrong_register", "repetitive", "too_long", "off_brief", "other",
] as const;
export type EditorCode = (typeof EDITOR_CODES)[number];
export const EDITOR_SCORES = ["interesting", "relevant", "commercial", "credible", "distinctive", "fit"] as const;
export type EditorScore = (typeof EDITOR_SCORES)[number];
/** The bar a piece must clear to go on without a rewrite, read by code after the editor has scored it. */
export const EDITOR_BAR = { minEach: 0.6, minMean: 0.7 } as const;

export interface EditorialDefect {
  code: string;
  detail: string;
}

/** Lines that would fit any company. Each carries the words to show the writer. */
const FILLER: ReadonlyArray<RegExp> = [
  /\bin today'?s (?:fast[- ]paced |digital |competitive |ever[- ]changing |modern )*(?:world|landscape|market|age|economy)\b/i,
  /\bin the (?:ever[- ]evolving|ever[- ]changing|fast[- ]paced) (?:world|landscape) of\b/i,
  /\bunlock (?:your|their|the) (?:full |true )?(?:potential|power|growth)\b/i,
  /\bgame[- ]chang(?:er|ing)\b/i,
  /\btake (?:it|your \w+(?: \w+)?) to the next level\b/i,
  /\blook no further\b/i,
  /\bbest[- ]in[- ]class\b/i,
  /\bseamless(?:ly)? (?:experience|solutions?|integration|process)\b/i,
  /\belevate your (?:brand|business|marketing|content|game)\b/i,
  /\bsupercharge your\b/i,
  /\brevolutioni[sz]e (?:your|the way)\b/i,
  /\bwhether you(?:'re| are) (?:a|an) [^.?!]{3,60} or (?:a|an) [^.?!]{3,60},/i,
  /\b(?:let'?s|let us) dive (?:in|into)\b/i,
  /\bone[- ]stop[- ]shop\b/i,
  /\bcutting[- ]edge\b/i,
];

/** Asking the audience to perform for the algorithm. A real question in a forum topic is not this. */
const ENGAGEMENT: ReadonlyArray<RegExp> = [
  /\b(?:like|share|retweet|repost) (?:and|&|or) (?:share|follow|comment|retweet|repost)\b/i,
  /\btag (?:a|someone|a friend|your)\b/i,
  /\bfollow (?:us |me )?for more\b/i,
  /\b(?:drop|leave) (?:a|your) (?:comment|thoughts?|emoji|🔥|👇)/iu,
  /\bcomment ["'“‘]?\w+["'”’]? (?:below|to get|for)\b/i,
  /\b(?:retweet|repost|like) if you\b/i,
  /\breply with (?:what|your|a|the)\b/i,
  /(?:^|[.!?]\s+)(?:agree|thoughts|what do you think|sound familiar|who else)\?\s*$/i,
];

const quoteOf = (m: RegExpExecArray) => m[0].trim().replace(/\s+/g, " ").slice(0, 80);
/** Networks where a request for engagement is bait; a forum topic or an email may ask a real question. */
const SOCIAL_FORMS = new Set(["post", "thread", "image_post", "short_video", "pin", "carousel"]);

/** Stock wording found in code. URLs are not read. */
export function fillerDefects(text: string, form: string): EditorialDefect[] {
  const body = text.replace(/\bhttps?:\/\/\S+/gi, " ");
  const out: EditorialDefect[] = [];
  for (const re of FILLER) {
    const m = re.exec(body);
    if (m) out.push({ code: "filler_phrase", detail: `"${quoteOf(m)}" is stock wording that could sit in any company's copy: say the specific thing instead` });
  }
  if (SOCIAL_FORMS.has(form)) {
    for (const re of ENGAGEMENT) {
      const m = re.exec(body.trim());
      if (m) out.push({ code: "engagement_bait", detail: `"${quoteOf(m)}" asks for engagement: end on the point instead` });
    }
  }
  return out;
}

export interface EditorVerdict {
  verdict: "publish" | "revise" | "reject";
  scores: Record<EditorScore, number>;
  swap: { generic: boolean; why: string };
  best: string;
  problems: Array<{ code: EditorCode; detail: string; fix: string }>;
  note: string;
}

export type EditorialOutcome = "publish" | "revise" | "reject";

export interface EditorialDecision {
  outcome: EditorialOutcome;
  /** Why code decided so, in words a person can read. */
  why: string;
  min: number;
  mean: number;
}

/**
 * What happens to the piece. The editor's own "publish" stands only when every score clears the bar and, for a piece
 * that sells, it passes the swap test. Its "reject" always stands. Everything else is a rewrite.
 */
export function editorialDecision(v: EditorVerdict, sell: "none" | "soft" | "direct" | null | undefined, bar: { minEach: number; minMean: number } = EDITOR_BAR): EditorialDecision {
  const values = EDITOR_SCORES.map((k) => v.scores[k]);
  const min = Math.min(...values);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  if (v.verdict === "reject") return { outcome: "reject", why: v.note || "the editor rejected the piece", min, mean };
  if (v.verdict === "publish") {
    const low = EDITOR_SCORES.filter((k) => v.scores[k] < bar.minEach);
    if (low.length) return { outcome: "revise", why: `the editor passed it but scored ${low.join(", ")} below ${bar.minEach}`, min, mean };
    if (mean < bar.minMean) return { outcome: "revise", why: `the editor passed it but its scores average ${mean.toFixed(2)}, below ${bar.minMean}`, min, mean };
    if (v.swap.generic && sell !== "none") return { outcome: "revise", why: "it would work as well under a competitor's name", min, mean };
    return { outcome: "publish", why: v.note || "the editor would publish it unchanged", min, mean };
  }
  return { outcome: "revise", why: v.note || "the editor asked for changes", min, mean };
}

/** The editor's problems as repair requests for the writer, with the fix it named. */
export function editorRepairs(v: EditorVerdict, d: EditorialDecision): EditorialDefect[] {
  const out = v.problems.map((p) => ({ code: `editor_${p.code}`, detail: `editor: ${p.detail}${p.fix ? ` Fix: ${p.fix}` : ""}` }));
  if (!out.length) out.push({ code: "editor_other", detail: `editor: ${d.why}` });
  if (v.swap.generic && !out.some((x) => x.code === "editor_swap_brand")) out.push({ code: "editor_swap_brand", detail: `editor: it would work as well under a competitor's name. ${v.swap.why}`.trim() });
  return out;
}
