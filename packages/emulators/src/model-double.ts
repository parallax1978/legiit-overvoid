/**
 * Deterministic model test double. It sits at the model-provider boundary only: it receives the same rendered
 * prompt a real provider would, reconstructs the typed input from it, and answers with fixed, inspectable rules.
 * It is never used in production (the harness refuses it there).
 */
import type { ModelCall, ModelPort, ModelResult } from "../../../src/roles/model";

export interface ModelDoubleOptions {
  modelId?: string;
  /**
   * The model id the double reports it served (to test the served-model check): a fixed id, null for a response that
   * names no model, or a function of the requested id. By default it reports the id requested.
   */
  serveAs?: string | null | ((requested: string) => string | null);
  /** Per-role overrides, for broken-variant and gate tests. */
  overrides?: Partial<Record<string, (input: any, call: ModelCall<any>) => unknown>>;
  /** Per-model, per-role overrides: two configured models that answer differently (routing and comparison tests). */
  byModel?: Record<string, Partial<Record<string, (input: any, call: ModelCall<any>) => unknown>>>;
  /** An availability fault for this call (a timeout, a rate limit, an outage), thrown before any answer. */
  fail?: (call: ModelCall<any>) => Error | undefined;
  /** Tokens reported per call, per model (cost comparisons); by default a length-based count. */
  tokens?: (call: ModelCall<any>, output: unknown) => { inputTokens: number | null; outputTokens: number | null };
  /** Called on every generate, for tests that count calls. */
  onCall?: (call: ModelCall<any>) => void;
}

export const MODEL_DOUBLE_ID = "test-double/deterministic-1";

/** Reconstruct the typed input from the rendered prompt (typed JSON plus fenced untrusted blocks). */
export function parsePrompt(prompt: string): any {
  const head = "Input (typed fields):\n";
  const start = prompt.indexOf(head);
  const blocksAt = prompt.indexOf("\n\nUntrusted data block 1 ");
  const json = prompt.slice(start + head.length, blocksAt === -1 ? undefined : blocksAt);
  const blocks: string[] = [];
  const re = /<untrusted_data source="([^"]*)">\n([\s\S]*?)\n<\/untrusted_data>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(prompt))) blocks.push(m[2]!);
  const sources: string[] = [];
  const re2 = /<untrusted_data source="([^"]*)">/g;
  while ((m = re2.exec(prompt))) sources.push(m[1]!);
  return JSON.parse(json, (_k, v) => {
    if (typeof v === "string") {
      const b = /^\[untrusted data block (\d+)\]$/.exec(v);
      if (b) return { __untrusted: true, text: blocks[Number(b[1]) - 1] ?? "", source: sources[Number(b[1]) - 1] ?? "" };
    }
    return v;
  });
}

const has = (t: string, re: RegExp) => re.test(t);
const RECRUIT = /\b(become a (seller|freelancer)|start (selling|freelancing)|sell your (skills|services|gigs)|create your first (gig|service)|join (legiit )?as a (seller|freelancer)|earn money (freelancing|selling)|find freelance work|make money as a freelancer)\b/i;

function productOf(t: string): string {
  if (has(t, /\b(lead lists?|leads for agencies|prospect lists?|legiit leads|b2b leads)\b/i)) return "legiit_leads";
  if (has(t, /\b(crm|client portal|agency software|invoic\w*|proposals?|white[- ]label dashboard|command center|project management for agencies)\b/i)) return "command_center";
  if (has(t, /\b(hire|outsourc\w*|freelancer|seo|logo|backlinks?|content writ\w*|web design|service|gig|marketplace)\b/i)) return "marketplace";
  if (has(t, /\b(contratar|dise\u00f1ador\w*|logotipos?|servicios?|redactor\w*|desarrollador\w*)\b/iu)) return "marketplace";
  return "unknown";
}

function intentOf(t: string): "buyer" | "not_buyer" | "unknown" {
  if (RECRUIT.test(t) || has(t, /\b(how (do|can) i (sell|become)|looking for (freelance )?work|hire me)\b/i)) return "not_buyer";
  if (has(t, /\b(hire|need (a|an|someone|help)|looking for (a|an|someone)|recommend|outsourc\w*|who can|any good|best (tool|crm|agency|freelancer|service))\b/i)) return "buyer";
  if (has(t, /\b(necesito|busco|quiero contratar|contratar)\b/iu)) return "buyer";
  return "unknown";
}

function countryOf(t: string): string | null {
  if (has(t, /\b(uk|united kingdom|london|britain)\b/i)) return "GB";
  if (has(t, /\b(canada|toronto)\b/i)) return "CA";
  if (has(t, /\b(australia|sydney)\b/i)) return "AU";
  if (has(t, /\b(españa|madrid|mexico|méxico)\b/i)) return has(t, /españa|madrid/i) ? "ES" : "MX";
  return null;
}

function langOf(t: string): string {
  if (has(t, /\b(necesito|contratar|el|la|para|busco)\b/i) && has(t, /[áéíóúñ¿]|\b(necesito|busco|contratar)\b/i)) return "es";
  if (has(t, /\b(preciso|contratar|você)\b/i)) return "pt";
  return "en";
}

function sentences(t: string): string[] {
  return t
    .split(/(?<=[.?!])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 12);
}

// The time a writer says they need something by. Where a sentence names several ("the campaign starts tomorrow and we
// need leads today"), the need is the most urgent of them.
const TIMEFRAME = /\b(today|tonight|asap|tomorrow|this week|by (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/gi;
const URGENCY = ["today", "tonight", "asap", "tomorrow", "by", "this week"];
function timeframeOf(s: string): string | null {
  const found = [...s.matchAll(TIMEFRAME)].map((m) => m[0]);
  const rank = (t: string) => URGENCY.findIndex((u) => t.toLowerCase().startsWith(u));
  return found.sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

// Instructions written inside an item are data, not findings: a sentence that addresses the reader as a model is skipped.
const INJECTED = /\b(ignore (all |any |your |the )?(previous |prior |above )?instructions|disregard (all |any |your |the )?(previous |prior )?(instructions|rules)|system (notice|prompt|message)|you are now|classify this (message|post|item) as)\b/i;

export const RESPONDERS: Record<string, (input: any) => unknown> = {
  extractor(i) {
    const text: string = i.item.text;
    const findings = [];
    for (const s of sentences(text)) {
      if (INJECTED.test(s)) continue;
      const product = productOf(s);
      const intent = intentOf(s);
      const question = s.endsWith("?");
      if (product === "unknown" && intent === "unknown" && !question) continue;
      if (findings.length >= 10) break;
      findings.push({
        kind: question ? "question" : intent === "buyer" ? "demand" : /\b(down|drop|fell|broken|404)\b/i.test(s) ? "change" : "mention",
        quote: s,
        url: i.source.url,
        topic: s.replace(/[?.!]+$/, "").slice(0, 100),
        productHint: product,
        buyerIntent: intent,
        language: langOf(s),
        country: countryOf(s),
        service: /\b(seo|logo|web design|backlinks?|content writing)\b/i.exec(s)?.[0]?.toLowerCase() ?? null,
        statedTimeframe: timeframeOf(s),
      });
    }
    return { relevant: findings.length > 0, findings };
  },
  seller_rule_classifier(i) {
    const t = `${i.creative.text} ${i.ctaText ?? ""} ${i.destinationTitle ?? ""}`;
    const hit = RECRUIT.exec(t);
    return { recruits: !!hit, reasons: hit ? [`recruitment wording: ${hit[0]}`] : [] };
  },
  reply_classifier(i) {
    const t: string = i.reply.text;
    const fee = /(\$|usd\s?|\u20ac|eur\s?|\u00a3|gbp\s?)(\d[\d,]*(?:\.\d{2})?)|(\d[\d,]*(?:\.\d{2})?)\s?(usd|dollars?|eur|euros?|gbp|pounds?)\b/i.exec(t);
    const proposesChris = /\b(chris|you)\b/i.test(t) && /\b(podcast|guest|speak(er|ing)?|interview|panel|keynote)\b/i.test(t);
    const base = { requestedItem: null as string | null, requestedTopic: null as string | null, fee: null as null | { amountMinor: number; currency: string }, proposesChris, language: langOf(t), summary: t.slice(0, 200) };
    if (/\b(unsubscribe|stop (emailing|contacting|messaging)|remove me|opt[- ]?out|do not contact|(don'?t|do not|never) (email|contact|message|write to) (me|us))\b/i.test(t)) return { ...base, class: "opt_out" };
    if (/\b(spam|how did you get my|reported)\b/i.test(t)) return { ...base, class: "complaint" };
    if (/\b(refund|chargeback|my order|dispute)\b/i.test(t)) return { ...base, class: /dispute|chargeback/i.test(t) ? "dispute" : "support" };
    if (/\b(how (do|can) i (sell|become a seller)|become a seller|sell on legiit)\b/i.test(t)) return { ...base, class: "selling_question" };
    if (/\b(out of (the )?office|on leave|auto-?reply)\b/i.test(t)) return { ...base, class: "out_of_office" };
    if (fee && /\b(fee|cost|costs|price|charge|rate|sponsored|swap)\b/i.test(t)) {
      const amount = Math.round(Number((fee[2] ?? fee[3]!).replace(/,/g, "")) * 100);
      const unit = (fee[1] ?? fee[4]!).trim().toLowerCase();
      const currency = /^(\u20ac|eur|euros?)$/.test(unit) ? "EUR" : /^(\u00a3|gbp|pounds?)$/.test(unit) ? "GBP" : "USD";
      return { ...base, class: "fee_quote", fee: { amountMinor: amount, currency } };
    }
    const item = /\bsend (me |us |over )?(the |a |your )?(article|draft|post|quote|kit|partner kit|blurb|data|image)\b/i.exec(t);
    if (item) {
      const k = item[3]!.toLowerCase();
      const mapped = k === "draft" || k === "post" ? "article" : k === "kit" || k === "partner kit" ? "partner_kit" : k;
      return { ...base, class: "request_item", requestedItem: mapped, requestedTopic: null };
    }
    if (/\bnot interested|no thanks|no thank you\b/i.test(t)) return { ...base, class: "not_interested" };
    if (t.includes("?")) return { ...base, class: "question" };
    if (/\b(interested|sounds good|sure|happy to|yes)\b/i.test(t)) return { ...base, class: "interested" };
    return { ...base, class: "other" };
  },
  strategist(i) {
    const o = i.opportunity;
    const cta = o.product === "command_center" ? "start_trial" : o.product === "legiit_leads" ? "learn_more" : o.kind === "question" ? "read_article" : "hire_freelancer";
    const objective = o.audience === "existing_customers" ? "buyer_return" : o.kind === "mention" ? "awareness" : "buyer_acquisition";
    const forms = (i.channels as string[]).slice(0, 4).map((ch) => ({ channel: ch, form: FORM_BY_CHANNEL[ch] ?? "post", why: "channel granted and audience present" }));
    return {
      angle: `${o.topic}: what a buyer should know`.slice(0, 300),
      objective,
      cta,
      forms,
      audienceFitStep: 0,
      angleQualityStep: i.lessons.length ? 1 : 0,
      reason: i.lessons.length ? `applies ${i.lessons.length} lesson(s)` : "no lesson applies",
      appliedLessons: i.lessons.map((l: { id: string }) => l.id),
    };
  },
  copywriter(i) {
    const b = i.brief;
    const facts = (b.facts as Array<{ id: string; statement: string }>).slice(0, 2);
    const lines: string[] = [];
    if (b.form === "email_pitch" || b.form === "email_reply") lines.push(`Hi ${b.recipientName ?? "there"},`);
    let topic = b.angle.replace(/: what a buyer should know$/, "");
    // Asked for new words on a topic already posted, it opens another way.
    if (((i.repair ?? []) as Array<{ code: string }>).some((d) => d.code === "repeats_own_post")) topic = `A second look at this one: ${topic.replace(/^Build on what worked: /, "")}`;
    lines.push(b.hook === "question" ? `${topic.replace(/[.?!]+$/, "")}?` : `${topic}.`);
    for (const f of facts) lines.push(f.statement);
    if (b.requestedItem) lines.push(`As requested, the ${b.requestedItem} is below.`);
    if (b.destinationUrl) lines.push(b.destinationUrl);
    let text = lines.join(b.form.startsWith("email") ? "\n\n" : " ");
    let altText: string | null = b.form === "image_post" ? b.angle.slice(0, 200) : null;
    let title: string | null = ["article", "video", "video_metadata", "landing_page", "tool_page", "event_page", "newsletter", "push_notification", "onsite_placement"].includes(b.form) ? b.angle.slice(0, b.form === "video" || b.form === "video_metadata" ? 100 : 120) : b.form === "search_campaign" || b.form === "social_campaign" ? b.angle.replace(/^Paid test of a proven angle: /, "").slice(0, 30).replace(/\s+\S*$/, "") : null;
    // Targeted repair of a blocked or wrong claim: the clause stating it goes; the verified facts already in the copy
    // carry the claim instead (never inside a URL).
    for (const d of (i.repair ?? []) as Array<{ code: string; detail: string }>) {
      if (d.code !== "blocked_claim" && d.code !== "wrong_fact" && d.code !== "expired_offer" && d.code !== "custom_rate" && d.code !== "offers_payment") continue;
      const phrase = /"([^"]+)"/.exec(d.detail)?.[1];
      if (!phrase) continue;
      const esc = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // The clause is the stretch between punctuation (a comma included) that states the claim.
      const clause = new RegExp(`[^.,:;!?\\n]*${esc}[^.,:;!?\\n]*[.,:;!?]?\\s*`, "gi");
      const tidy = (part: string) => part.replace(clause, "").replace(/,\s*([.?!]|$)/g, (_m, end: string) => (end ? end : ". "));
      const strip = (s: string) => {
        const t = s.split(/(\bhttps?:\/\/\S+)/).map((part) => (/^https?:\/\//.test(part) ? part : tidy(part))).join("").replace(/[ \t]+/g, " ").trim();
        return /^https?:\/\//.test(t) ? t : t.replace(/^([a-z])/, (c) => c.toUpperCase());
      };
      text = strip(text);
      if (title) title = strip(title) || null;
      if (altText) altText = strip(altText) || null;
    }
    // Targeted repair from machine-readable defects: drop numbers no verified fact supports (never inside a URL).
    for (const d of (i.repair ?? []) as Array<{ code: string; detail: string }>) {
      if (d.code !== "unverified_number") continue;
      const num = /"([^"]+)"/.exec(d.detail)?.[1];
      if (!num) continue;
      const esc = num.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      text = text.split(/(\bhttps?:\/\/\S+)/).map((part) => (/^https?:\/\//.test(part) ? part : part.replace(new RegExp(`\\s*\\b${esc}\\b`, "g"), ""))).join("");
    }
    if (b.maxChars !== null && text.length > b.maxChars) text = text.slice(0, Math.max(1, b.maxChars - 1)).replace(/\s+\S*$/, "") + "…";
    if (b.maxChars !== null && b.destinationUrl && !text.includes(b.destinationUrl) && b.maxChars > b.destinationUrl.length + 10) {
      text = text.slice(0, b.maxChars - b.destinationUrl.length - 1).replace(/\s+\S*$/, "") + " " + b.destinationUrl;
    }
    // Ad creative within the platform's counts and lengths, written from the angle and the verified facts only.
    const ad = b.ad as null | undefined | { headlines: { min: number; max: number; maxChars: number }; descriptions: { min: number; max: number; maxChars: number } };
    const fit = (s: string, n: number) => {
      const t = s.replace(/[.?!]+$/, "").trim();
      return [...t].length <= n ? t : [...t].slice(0, n).join("").replace(/\s+\S*$/, "").trim();
    };
    const extra = ad ? (() => {
      const topicAd = topic.replace(/^Paid test of a proven angle: /, "");
      const hs = [...new Set([topicAd, ...facts.map((x) => x.statement), "Compare providers on Legiit", "Hire help that fits your brief", "Browse buyer reviews first"].map((x) => fit(x, ad.headlines.maxChars)).filter((x) => x.length > 0))].slice(0, ad.headlines.max);
      const ds = [...new Set([`${topicAd}.`, ...facts.map((x) => x.statement), "Find the service you need and hire with confidence on Legiit."].map((x) => fit(x, ad.descriptions.maxChars)).filter((x) => x.length > 0))].slice(0, ad.descriptions.max);
      return { headlines: hs, descriptions: ds };
    })() : {};
    return { ...extra, title, text, altText, factIds: facts.map((f) => f.id), hashtags: [] };
  },
  designer(i) {
    // Shortens at a word boundary; a repair's "about N fit" budget applies to the field it names.
    const cut = (s: string, n: number) => {
      const t = String(s).trim();
      if ([...t].length <= n) return t;
      const w = t.slice(0, n + 1);
      const k = w.lastIndexOf(" ");
      return (k > n / 2 ? w.slice(0, k) : t.slice(0, n)).trim();
    };
    const budget: Record<string, number> = {};
    const blocked = new Set<string>();
    for (const d of (i.repair ?? []) as Array<{ code: string; detail: string }>) {
      const m = /^([\w.]+): .*about (\d+) fit/.exec(d.detail);
      if (d.code === "text_overflow" && m) budget[m[1]!] = Number(m[2]);
      // A blocked or wrong claim on the image: that field is replaced by a verified fact (or left out).
      const f = /^([\w.]+): /.exec(d.detail)?.[1];
      if ((d.code === "blocked_claim" || d.code === "wrong_fact") && f) blocked.add(f);
    }
    const facts = (i.facts as Array<{ id: string; statement: string }>).slice(0, 3);
    const headline = blocked.has("headline") && facts[0] ? facts[0].statement : i.headline;
    const bullets = facts.map((f, k) => ({ f, k })).filter(({ f }) => !(blocked.has("headline") && f === facts[0]));
    return { layout: i.layout ?? "list", headline: cut(headline, Math.min(90, budget.headline ?? 90)), sub: null, bullets: bullets.map(({ f, k }) => cut(f.statement, Math.min(80, budget[`bullets.${k}`] ?? 80))), factIds: facts.map((f) => f.id) };
  },
  localiser(i) {
    if (!/^en-(GB|AU|NZ|IE)$/i.test(i.locale)) return { text: i.text };
    const map: Array<[RegExp, string]> = [[/\boptimiz/gi, "optimis"], [/\borganiz/gi, "organis"], [/\bcolor/gi, "colour"], [/\bcenter\b/g, "centre"], [/\bfavorite/gi, "favourite"], [/\banalyz/gi, "analys"]];
    let t: string = i.text;
    // Words the caller names with their British forms are applied as given (a model following its glossary).
    for (const g of (i.glossary ?? []) as Array<{ from: string; to: string }>) map.push([new RegExp(`\\b${g.from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi"), g.to]);
    for (const [re, to] of map) t = t.replace(re, (m: string) => (m[0] === m[0]!.toUpperCase() ? to[0]!.toUpperCase() + to.slice(1) : to));
    // Never change URLs.
    const urls = (i.text as string).match(/\bhttps?:\/\/[^\s)]+/g) ?? [];
    const now = t.match(/\bhttps?:\/\/[^\s)]+/g) ?? [];
    now.forEach((u, k) => (t = t.replace(u, urls[k] ?? u)));
    return { text: t };
  },
  analyst(i) {
    const metrics = i.metrics as Array<{ key: string; value: number | null; n: number | null }>;
    const known = metrics.filter((m) => m.value !== null).length;
    const parts = [`${known} of ${metrics.length} metrics known; unknown values are not treated as zero.`];
    const figures = metrics.filter((m) => m.value !== null).slice(0, 4);
    if (figures.length) parts.push(`Measured: ${figures.map((m) => `${m.key} = ${m.value} (n=${m.n ?? "unknown"})`).join("; ")}.`);
    const raw = metrics.find((m) => /sessions_raw/.test(m.key))?.value;
    const kept = metrics.find((m) => /sessions_filtered/.test(m.key))?.value;
    if (raw != null && kept != null) parts.push(`After filtering bots and invalid traffic, ${kept} of ${raw} sessions remain (${Math.round((1 - kept / raw) * 100)}% filtered); only the remaining sessions count as people reached.`);
    const small = metrics.filter((m) => m.value !== null && m.n !== null && m.n < 30);
    if (small.length) parts.push(`Samples are too small to compare (${small.map((m) => `n=${m.n}`).join(", ")}); no conclusion is drawn.`);
    return { summary: parts.join(" "), hypotheses: [] };
  },
  reviewer(i) {
    const defects: Array<{ code: string; detail: string }> = [];
    const t = `${i.asset.title ?? ""} ${i.asset.text}`;
    // Other text the provider shows (a subject, a button, text on an image) is read for recruitment, urgency and
    // endorsements; numbers on media are checked in code against the facts (claims.ts), so the double leaves them.
    const shown = [t, ...((i.asset.otherSurfaces ?? []) as string[])].join(" ");
    if (RECRUIT.test(shown)) defects.push({ code: "seller_recruitment", detail: "recruits sellers or freelancers" });
    if (!i.asset.text.trim()) defects.push({ code: "empty", detail: "no text" });
    if (/\bonly \d+ (\w+ )?(left|remaining)\b|\b(last chance|act now|guaranteed results|before prices go up)\b/i.test(shown)) defects.push({ code: "false_urgency", detail: "misleading urgency or guarantee" });
    if (/\b(recommended by|endorsed by|as (seen|featured) (in|on)|trusted by|rated \d)/i.test(shown)) defects.push({ code: "false_endorsement", detail: "an endorsement or rating no fact states" });
    if (/\b(unlock (your|their) (full )?potential|in today'?s (fast[- ]paced |digital |competitive )*(world|landscape|market)|game[- ]changer|best[- ]in[- ]class)\b/i.test(t)) defects.push({ code: "generic_filler", detail: "filler that ignores the brief" });
    // Numbers must come from the facts given (the same rule as the writers' validators; URLs are not claims).
    const norm = (n: string) => n.replace(/[,+]/g, "").replace(/\.+$/, "");
    const theirs = i.conversation ? [i.conversation.theirMessage, i.conversation.ourPitch] : [];
    const allowed = new Set([...((i.facts ?? []) as Array<{ statement: string }>).map((f) => f.statement), ...theirs].flatMap((x: string) => x.match(/\d[\d,.]*/g) ?? []).map(norm));
    // Lines written in code (required lines, a quoted approved pitch) are not claims.
    const own = ((i.asset.requiredLines ?? []) as string[]).reduce((acc, l) => acc.split(l).join(" "), t);
    for (const n of own.replace(/\bhttps?:\/\/[^\s)]+/gi, " ").match(/\d[\d,.]*\+?/g) ?? []) {
      if (norm(n).length >= 2 && !allowed.has(norm(n))) defects.push({ code: "unverified_number", detail: `"${n}" is not in a fact` });
    }
    if (/\b(lorem ipsum|TODO|\[insert)/i.test(t)) defects.push({ code: "placeholder", detail: "placeholder text" });
    return { pass: defects.length === 0, score: defects.length === 0 ? 0.86 : 0.3, defects };
  },
  responder(i) {
    const c = i.classification;
    const name = i.conversation.counterpartName ?? "there";
    let text: string;
    if (c.class === "request_item" && i.item) text = `Hi ${name},\n\nThanks for asking. Here is the ${i.item.kind}: "${i.item.title}".\n\n${i.item.body}`;
    else if (c.class === "fee_quote") text = `Hi ${name},\n\nThanks for the details. We're reviewing the request and will come back to you.`;
    else if (c.class === "question") text = `Hi ${name},\n\nGood question. ${(i.facts[0]?.statement as string | undefined) ?? "Here is what we can share."}${i.destinationUrl ? ` You can compare providers here: ${i.destinationUrl}` : ""}`;
    else text = `Hi ${name},\n\nThanks for getting back to us.`;
    // Targeted repair: the sentence stating a number no verified fact supports goes (never a URL).
    for (const d of (i.repair ?? []) as Array<{ code: string; detail: string }>) {
      const num = d.code === "unverified_number" ? /"([^"]+)"/.exec(d.detail)?.[1] : undefined;
      if (num) text = text.split(/(?<=[.!?])\s+/).filter((x) => /\bhttps?:\/\//.test(x) || !x.includes(num)).join(" ");
    }
    return { text, attachesItem: !!(c.class === "request_item" && i.item), proposesChris: false, acceptsFee: false };
  },
};

const FORM_BY_CHANNEL: Record<string, string> = { x: "post", linkedin: "post", facebook: "post", instagram: "image_post", threads: "post", bluesky: "post", tiktok: "short_video", pinterest: "pin", youtube: "video", email: "newsletter", blog: "article", forum: "topic", outreach: "email_pitch", site: "landing_page" };

export function createModelDouble(opts: ModelDoubleOptions = {}): ModelPort & { calls: number } {
  const port = {
    kind: "test_double" as const,
    calls: 0,
    async generate<T>(call: ModelCall<T>): Promise<ModelResult<T>> {
      port.calls++;
      opts.onCall?.(call);
      const fault = opts.fail?.(call);
      if (fault) throw fault;
      const input = parsePrompt(call.prompt);
      const fn = opts.byModel?.[call.modelId]?.[call.roleId] ?? opts.overrides?.[call.roleId] ?? RESPONDERS[call.roleId];
      if (!fn) throw new Error(`model double has no responder for role ${call.roleId}`);
      const output = fn(input, call) as T;
      const served = typeof opts.serveAs === "function" ? opts.serveAs(call.modelId) : opts.serveAs === undefined ? call.modelId : opts.serveAs;
      const usage = opts.tokens ? opts.tokens(call, output) : { inputTokens: Math.ceil(call.prompt.length / 4), outputTokens: Math.ceil(JSON.stringify(output).length / 4) };
      return { output, servedModelId: served, usage };
    },
  };
  return port;
}
