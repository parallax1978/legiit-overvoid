/**
 * Opportunities in plain words: what kind of statement a finding is, whether it is buyer demand and why not, what each
 * filter of the Opportunities screen counts, and what a recorded reason for waiting means. Wording only. Whether a
 * finding is a prospective customer speaking is decided by the engine (src/families/qualify.ts) and read from the
 * records by the opportunity readers (src/web/dashboard/overview.ts); nothing here decides it again.
 */
import { DEMAND_SIGNALS, NOT_DEMAND } from "../../families/qualify";
import type { Signal } from "../../roles/specs";
import type { OpportunityFilter, OpportunityGroup, OpportunityNeeds } from "../../web/dashboard/overview";
import { ACTION_KIND, channel, FRESHNESS, piece, product, reasonFor, words } from "./words";

/** What the writer of an item is doing, as the reader recorded it (SIGNALS in src/roles/specs.ts). */
const SIGNAL_WORDS: Record<Signal, { label: string; means: string }> = {
  buying_request: { label: "Asking to buy or hire", means: "They want to hire, buy or be recommended a provider, a service or a tool for a need of their own." },
  problem: { label: "Describing their own problem", means: "They describe a business problem they have, without asking to hire anyone." },
  question: { label: "Asking a question", means: "They ask how to do something." },
  job_post: { label: "Job advertisement", means: "An employer advertising a job or an ongoing role." },
  vendor_promotion: { label: "A provider's own pitch", means: "A provider offering or advertising their own services." },
  partner_recruitment: { label: "Partner recruitment", means: "An invitation to join someone else's partner, reseller or affiliate programme." },
  partnership_opening: { label: "Invitation to collaborate", means: "An invitation to contribute, appear, sponsor or collaborate." },
  discussion: { label: "General discussion", means: "Opinion or talk about a topic, with no need stated." },
  research: { label: "Market research", means: "Data, a benchmark, a trend or news about the market." },
  own_claim: { label: "Legiit's own statement", means: "Something one of Legiit's own pages says about a Legiit product." },
  other: { label: "Something else", means: "It fits none of the other kinds." },
};

/** Why a kind of statement is not buyer demand, where the engine records no reason of its own for it. */
const NOT_A_BUYER: Partial<Record<Signal, string>> = {
  partnership_opening: "An invitation to collaborate is an opening for Legiit, not a customer asking to buy.",
  discussion: "Nobody in it states a need of their own, so it is background and not a request.",
  research: "It is information about the market, not a person asking for something.",
  own_claim: "It is a statement on one of Legiit's own pages: a fact to check, not a request.",
  other: "It is not a person stating a need of their own.",
};
const sentence = (s: string): string => `${s.replace(/^./, (c) => c.toUpperCase())}${/[.!?]$/.test(s) ? "" : "."}`;

/** The kind of statement in a few words; null when the reader recorded none. */
export const statementKind = (signal: string | null | undefined): string | null => (signal ? (SIGNAL_WORDS[signal as Signal]?.label ?? words(signal)) : null);
export const statementMeans = (signal: string | null | undefined): string | null => (signal ? (SIGNAL_WORDS[signal as Signal]?.means ?? null) : null);

export interface Speaking {
  /** Who is writing, as the reader described them from the text. */
  who: string;
  /** What they want, in the reader's words. */
  wants: string;
  /** The kind of statement, in a few words. */
  kind: string;
  /** Whether it is buyer demand, as one sentence, with the reason when it is not or when that is not known. */
  verdict: string;
}

/**
 * Who is speaking, what they want and what kind of statement it is, for one piece of evidence. `demand` is what the
 * records say about whether a prospective customer is speaking; a reading made before these were recorded says so and
 * claims nothing.
 */
export function speaking(e: { who: string | null; wants: string | null; signal: string | null; buyerIntent: string | null; notDemand: string | null; demand: "yes" | "no" | "unknown" | null }): Speaking {
  const read = !!e.signal;
  const kind = statementKind(e.signal);
  const verdict =
    e.demand === "yes"
      ? "A prospective customer is speaking. Overvoid counts this as buyer demand."
      : e.demand === "no"
        ? `Not buyer demand. ${
            e.notDemand
              ? sentence(e.notDemand)
              : e.signal && NOT_DEMAND[e.signal as Signal]
                ? sentence(NOT_DEMAND[e.signal as Signal]!)
                : e.signal && !DEMAND_SIGNALS.includes(e.signal as Signal)
                  ? (NOT_A_BUYER[e.signal as Signal] ?? "It is not a person stating a need of their own.")
                  : "The reader found that the writer is not a prospective customer."
          }`
        : read
          ? "Not counted as buyer demand: the text does not show whether the writer is a prospective customer."
          : "Not counted as buyer demand: the records do not say who is speaking.";
  return {
    who: e.who ? sentence(e.who).slice(0, -1) : read ? "The text does not show who is writing" : "Not recorded",
    wants: e.wants ? sentence(e.wants).slice(0, -1) : read ? "They ask for nothing" : "Not recorded",
    kind: kind ?? "Not recorded",
    verdict,
  };
}

/** The groups of open items: the name, exactly what the count holds, what an empty group says, and the badge on a row. */
export const GROUP: Record<OpportunityGroup, { label: string; one: string; counts: string; empty: string; means: string; tone: "brand" | "idle" | "warn" | "info" }> = {
  demand: {
    label: "Buyer demand", one: "Buyer demand", tone: "brand",
    counts: "Open items whose strongest evidence is a prospective customer speaking now: asking to buy or hire, describing a problem of their own, or asking a question, in a source that is not an older, closed or undated discussion.",
    means: "Its strongest evidence is a prospective customer speaking now, so Overvoid counts it as buyer demand.",
    empty: "No open item rests on a current request from a prospective customer. Overvoid keeps looking and publishes nothing just to fill a gap.",
  },
  older: {
    label: "Lasting topics", one: "Lasting topic", tone: "idle",
    counts: "Open items whose strongest evidence is a prospective customer speaking in an older, closed or undated discussion. They are subjects worth writing about, not requests someone is making now.",
    means: "Its strongest evidence is a prospective customer speaking in an older, closed or undated discussion. It is a subject worth writing about, not a request someone is making now.",
    empty: "No open item rests on an older discussion.",
  },
  other: {
    label: "Not buyer demand", one: "Not buyer demand", tone: "warn",
    counts: "Open items whose strongest evidence is not a prospective customer speaking: a job advertisement, a provider's own pitch, partner recruitment, an invitation to collaborate, general discussion, market research or a statement on Legiit's own page. Each says which, and why.",
    means: "Its strongest evidence is not a prospective customer speaking, so it is not buyer demand. The evidence below says what it is.",
    empty: "No open item rests on anything but a prospective customer's own words.",
  },
  unclear: {
    label: "Unclear", one: "Unclear who is speaking", tone: "idle",
    counts: "Open items where the records do not show whether the writer is a prospective customer: the text does not say, it was read before Overvoid recorded who is speaking, or the evidence no longer stands. They are not counted as buyer demand.",
    means: "The records do not show whether a prospective customer is speaking, so it is not counted as buyer demand.",
    empty: "Every open item says who is speaking.",
  },
  campaign: {
    label: "Campaign pieces", one: "Campaign piece", tone: "info",
    counts: "Open pieces that a campaign's plan calls for. Overvoid planned them itself; each links to its campaign. They are counted here and in no other group.",
    means: "It is a piece that a campaign's plan calls for. Overvoid planned it itself.",
    empty: "No campaign piece is open.",
  },
  own: {
    label: "From Legiit's records", one: "From Legiit's own records", tone: "idle",
    counts: "Open items that cite no statement from outside: they come from Legiit's own records, such as its calendar, its lists and its results.",
    means: "It cites no statement from outside: it comes from Legiit's own records.",
    empty: "No open item comes from Legiit's own records alone.",
  },
  pages: {
    label: "Page updates", one: "Page update", tone: "idle",
    counts: "Open proposals to change something that is already published: a page, an article or a video. They are counted here and in no other group.",
    means: "It is a proposal to change something that is already published.",
    empty: "No change to published content is being considered.",
  },
};
export const GROUP_ORDER: OpportunityGroup[] = ["demand", "older", "other", "unclear", "campaign", "own", "pages"];

export const FILTER: Record<OpportunityFilter, { label: string; counts: string; empty: string }> = {
  ...GROUP,
  open: { label: "All open", counts: "Everything Overvoid is still considering or has chosen. Every open item is in exactly one of the other groups, so their counts add up to this one.", empty: "Nothing is open right now. Overvoid checks its sources through the day." },
  declined: { label: "Turned down", counts: "Items Overvoid turned down, set aside or let expire, each with the reason. Items it acted on are under Content and Activity.", empty: "Nothing has been turned down." },
  all: { label: "Everything", counts: "Every item on record, open or not.", empty: "Nothing has been found yet." },
};

/** The badge beside an item's title: its group, and for a lasting topic how its discussion stands. */
export function groupBadge(o: { group: OpportunityGroup; freshness: string | null }): { label: string; tone: "brand" | "idle" | "warn" | "info" } {
  if (o.group === "older" && o.freshness && FRESHNESS[o.freshness] && o.freshness !== "current") return { label: FRESHNESS[o.freshness]!.label, tone: "idle" };
  return { label: GROUP[o.group].one, tone: GROUP[o.group].tone };
}

/** One kind of piece an account would have to be allowed to publish or send, in a few words. */
const pieceOf = (n: { channel: string; kind: string }): string => (n.kind === "original" ? piece(n.channel) : `${ACTION_KIND[n.kind] ?? words(n.kind)} on ${channel(n.channel)}`);

/** What an item waits for, from what selection recorded exactly (decision.needs). */
export function needsWords(n: OpportunityNeeds): string {
  const pieces = [...new Set(n.operations.map(pieceOf))];
  const as = pieces.length ? ` It could go out as: ${pieces.join(", ")}.` : "";
  if (pieces.length && n.destination) return `It waits for two things. No account has been given permission to publish or send it.${as} And no verified page exists to send people to. Nothing is sent meanwhile.`;
  if (n.destination) return "It waits for a verified page to send people to. Overvoid checks the pages again by itself, and nothing is sent meanwhile.";
  return `It waits for permission: no account has been given permission to publish or send it.${as} Nothing is sent meanwhile. A private draft can still be written.`;
}

/**
 * A recorded reason in words that say what is true. The record says "no granted channel or verified destination" when
 * one of two things is missing and does not say which, so this says both. Returns null for a reason it has no better
 * words for than the shared ones.
 */
export function waitingFor(reason: string | null | undefined): string | null {
  const r = (reason ?? "").trim();
  if (!r) return null;
  if (/no granted channel or verified destination/.test(r)) return "It waits for one of two things: no account has been given permission to publish or send this kind of piece, or no verified page exists to send people to. Nothing is sent meanwhile. A private draft can still be written.";
  if (/no granted channel/.test(r)) return "No account has been given permission to publish or send this kind of piece. Nothing is sent meanwhile. A private draft can still be written.";
  const page = /^not ready: waiting for a healthy destination for (.+)$/.exec(r);
  if (page) return `It waits for a page to send people to: no page recorded for ${page[1]!.split(/,\s*/).map((p) => product(p)).join(", ")} is verified as working right now. Overvoid checks them again by itself.`;
  if (r.startsWith("not ready: no verified page to send readers to, or a form Overvoid does not write itself")) return "This piece cannot be written yet, for one of two reasons: no verified page exists to send readers to, or it is a kind of piece Overvoid does not write itself.";
  const kept = /^kept as evidence: one person's request on (\S+?),/.exec(r);
  if (kept) return `Kept as evidence, on purpose. This is one person's request on ${kept[1]}, and Overvoid cannot answer there. It does not turn one person's thread into a public post about them. The strategy reads the request with the rest of the evidence.`;
  if (r.startsWith("written as a private draft: its campaign is a proposal")) return "Written as a private draft, because its campaign is still a proposal. The draft can never be sent. Once a person approves the campaign, Overvoid can prepare this piece for publishing.";
  if (r === "its campaign was declined" || r === "campaign declined") return "Its campaign was declined, so this piece was set aside.";
  if (r === "its campaign was closed") return "Its campaign was closed, so this piece was set aside.";
  return null;
}

/** Why an item has not moved: what it waits for exactly when the records say, else the reason in plain words. */
export function whyWaiting(o: { reason: string | null; state: string; needs: OpportunityNeeds | null }): string | null {
  const open = ["detected", "scored", "selected"].includes(o.state);
  if (open && o.needs) return needsWords(o.needs);
  return waitingFor(o.reason) ?? reasonFor(o.reason, o.state);
}

/** The recorded reason as it was stored, with the one internal phrase spelled out. */
export function recordedReason(reason: string | null | undefined): string {
  return (reason ?? "")
    .trim()
    .replace(/no granted channel or verified destination/g, "no account has been given permission to publish or send this kind of piece, or no verified page exists to send people to")
    .replace(/no granted channel/g, "no account has been given permission to publish or send this kind of piece");
}
