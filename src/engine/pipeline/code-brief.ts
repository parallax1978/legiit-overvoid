/**
 * The writer's brief made in code, for a piece no agent wrote (a reply, a follow-up) when no tested strategist may be
 * asked. It says only what is on record: who asked for what in their own words, and the verified facts it may use.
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
  const answering = (x.meta?.answering ?? null) as { service?: string } | null;
  const pitch = x.channel === "outreach";
  const said = x.evidence.map((e) => ({ ...e, quote: plain(e.quote) })).filter((e) => e.quote);
  const linked = !!x.destinationUrl;
  const sell: CreativeBriefT["sell"] = linked ? "soft" : "none";
  const angle = answering?.service ? `A reply to one person who just wrote on X that they need ${answering.service}: answer exactly what they asked for in one or two short, friendly sentences and point them to the page where they can compare people who do it` : x.angle;
  const reader = pitch ? `The person who runs the site` : answering ? "One person asking for help right now" : "A business owner, agency owner or marketer who may buy this work";
  const problem = pitch
    ? cut(`Their page says: ${said[0]?.quote || "it takes contributions, guests or partners"}`, 600)
    : cut(said[0] ? `${said[0].wants ? `${said[0].wants}. ` : ""}${said[0].quote}` : `They are deciding about this work and want to spend their money well`, 600);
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
      approach: answering || pitch ? "plain" : "teach",
      concept: cut(angle, 600),
      register: "serious",
      sell,
    },
    guidance: [],
  };
}
