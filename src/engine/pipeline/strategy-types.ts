/**
 * What is stored beside a strategy and a campaign so a person can follow every claim back to what it rests on. The
 * model sees short ids (e1, f3, s2); these records keep what each id stood for at the time.
 */
import type { ChannelStateT } from "../../roles/specs";

export interface EvidenceRef {
  /** The id the model was given and cites. */
  id: string;
  findingId: string;
  product: string;
  /** What kind of statement it is (buying_request, problem, question, …), or null when the reader did not say. */
  signal: string | null;
  /** Who is speaking, in the reader's words. */
  speaker: string | null;
  /** What they want, in the reader's words. */
  wants: string | null;
  quote: string;
  url: string;
  /** ISO date the statement was made or last seen. */
  observed: string;
}
export interface FactRef {
  id: string;
  /** The key of the verified fact in ov.facts. */
  key: string;
  product: string;
  statement: string;
  /** The page the fact was verified against, when one is recorded. */
  source: string | null;
}
export interface SearchRef {
  id: string;
  query: string;
  page: string | null;
  impressions: number | null;
  clicks: number | null;
  position: number | null;
  /** Where the figure came from, e.g. "Google Search Console, last 28 days". */
  source: string;
}

/** ov.strategies.inputs */
export interface StrategyInputs {
  evidence: EvidenceRef[];
  facts: FactRef[];
  search: SearchRef[];
  channels: ChannelStateT[];
  /** The owner's directions in force when it was written. */
  directions: string[];
  /** How much qualified evidence existed per product, read or not: shows what the strategy could not see. */
  evidenceAvailable: Record<string, number>;
  /** Why it was written now: "first", "weekly", "new_evidence", "direction", "channels", "owner". */
  trigger: string;
}

/** ov.campaigns.inputs */
export interface CampaignInputs {
  evidence: EvidenceRef[];
  facts: FactRef[];
  search: SearchRef[];
  channels: ChannelStateT[];
  /** The forms offered to the planner. */
  forms: Array<{ form: string; channel: string; name: string; maxChars: number | null }>;
  measurable: Array<{ metric: string; available: boolean; note: string }>;
  /**
   * Why the strategy proposed the campaign, as the planner was given it: in the plan's own numbering (D-093). Absent on
   * a plan written before 2026-12-26, whose planner was handed the strategy's sentence with the strategy's ids.
   */
  reason?: string;
}

/** What links a piece of work to its campaign: stored in the opportunity's and the work order's meta. */
export interface CampaignLink {
  campaignId: string;
  campaignKey: string;
  /** The asset's key in the campaign's proposal. */
  assetKey: string;
  themeId: string | null;
}
