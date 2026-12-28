/**
 * The writer's brief made in code (D-123): for the daily production, whose subject, reader and form are already
 * decided, and for any piece when no tested strategist may be asked. No piece waits for a brief. It says only what is
 * on record: who asked for what in their own words, what the page is about, and the verified facts it may use.
 */
import type { CtaType, Objective } from "../../core/policy/seller-rule";
import type { CreativeBriefT } from "../../roles/specs";

interface BriefInput {
  angle: string;
  objective: string | null;
  form: string;
  channel: string;
  destinationUrl: string | null;
  meta: Record<string, any> | null | undefined;
  evidence: Array<{ quote: string; url: string; signal?: string; wants?: string }>;
  facts: Array<{ id: string; statement: string }>;
}

export interface CodeBrief {
  angle: string;
  objective: Objective;
  cta: CtaType;
  brief: CreativeBriefT;
  guidance: string[];
}

const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/\s+\S*$/, "")}…`);
const plain = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();
const PEOPLE = new Set(["buying_request", "problem", "question", "complaint", "comparison"]);

export function codeBrief(x: BriefInput): CodeBrief {
  const daily = (x.meta?.daily ?? null) as { line?: string; approach?: CreativeBriefT["approach"]; register?: CreativeBriefT["register"]; sell?: CreativeBriefT["sell"]; subject?: string; says?: string; how?: string; searches?: string[] } | null;
  const answering = (x.meta?.answering ?? null) as { service?: string } | null;
  const pitch = x.channel === "outreach";
  const said = x.evidence.map((e) => ({ ...e, quote: plain(e.quote) })).filter((e) => e.quote);
  const linked = !!x.destinationUrl;
  const sell: CreativeBriefT["sell"] = daily?.sell ?? (linked ? "soft" : "none");
  const angle = answering?.service ? `A reply to one person who just wrote on X that they need ${answering.service}: answer exactly what they asked for in one or two short, friendly sentences and point them to the page where they can compare people who do it` : x.angle;
  const reader = pitch ? `The person who runs ${daily?.subject ?? "the site"}` : answering ? "One person asking for help right now" : daily?.searches?.length ? `Somebody who just searched "${daily.searches[0]}" and is close to paying for it` : daily?.line === "email" ? "Somebody who bought on Legiit before" : "A business owner, agency owner or marketer who may buy this work";
  const problem = pitch
    ? cut(`Their page says: ${plain(daily?.says) || said[0]?.quote || "it takes contributions, guests or partners"}`, 600)
    : daily?.searches?.length
      ? cut(`People type these searches and this piece answers them in their words: ${daily.searches.join("; ")}`, 600)
      : cut(said[0] ? `${said[0].wants ? `${said[0].wants}. ` : ""}${said[0].quote}` : `They are deciding about ${daily?.subject ?? "this work"} and want to spend their money well`, 600);
  const facts = x.facts.map((f) => f.statement);
  return {
    angle: cut(angle, 400),
    objective: (x.objective ?? "awareness") as Objective,
    cta: linked ? "browse_services" : "none",
    brief: {
      reader: cut(reader, 400),
      problem,
      theirWords: pitch ? [] : said.filter((e) => PEOPLE.has(String(e.signal))).slice(0, 3).map((e) => cut(e.quote, 400)).filter((q) => !q.endsWith("…")),
      motivation: pitch ? "Something useful for their own readers, listeners or customers" : "A good result without wasting money or time",
      objections: [],
      help: sell === "none" ? "" : cut(facts.slice(0, 3).join(" "), 600),
      difference: "",
      proofFactIds: x.facts.slice(0, 4).map((f) => f.id),
      action: pitch ? "Answer the one question the email asks" : linked ? "Open the linked page" : "none",
      whyHere: "",
      approach: daily?.approach ?? (answering || pitch ? "plain" : "teach"),
      concept: cut(angle, 600),
      register: daily?.register ?? "serious",
      sell,
    },
    guidance: daily?.how ? [cut(daily.how, 600)] : [],
  };
}
