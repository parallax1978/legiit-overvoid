/**
 * Family lead modules (plan section 12). Each family owns its sources, turns findings into evidence-bearing
 * opportunities, plans channel work for a selected opportunity and validates its network-specific outputs.
 * Everything else (scoring with Chris's priorities, the seller gates, production, review holds, dispatch,
 * verification, measurement and learning) is the shared engine.
 */
import type { ChoiceKey } from "../core/operating-choices";
import type { ActionKind, ChannelId, Product } from "../core/types";
import type { ScoreComponents } from "../core/scoring";
import type { Objective } from "../core/policy/seller-rule";

export const FAMILY_IDS = [
  "01-virtual-cmo",
  "02-research-listening",
  "03-product-marketing",
  "04-seo",
  "05-ai-search",
  "06-editorial",
  "07-free-tools",
  "08-landing-measurement",
  "09-organic-social",
  "10-video-podcasts",
  "11-brand-creative",
  "12-community",
  "13-paid",
  "14-email",
  "15-outreach",
  "16-digital-pr",
  "17-partnerships",
  "18-affiliate-existing-sellers",
  "19-creators",
  "20-events",
  "21-international-experiments",
  "22-operations-qa",
] as const;
export type FamilyId = (typeof FAMILY_IDS)[number];

export type WorkKind = "original" | "newsletter" | "return_campaign" | "cold_outreach" | "follow_up" | "reply" | "requested_item" | "modify_published" | "paid_launch" | "paid_reduce" | "paid_pause" | "purchase" | "internal" | "ticket";

export interface FindingRow {
  id: string;
  family: string;
  kind: string;
  summary: string;
  quote: string;
  url: string;
  observed_at: string | Date;
  products: string[];
  evidence_strength: number;
  fresh_until: string | Date | null;
  baseline: Record<string, unknown>;
  meta: Record<string, any>;
  source_id: string | null;
}

export interface OpportunityDraft {
  family: FamilyId;
  origin: string; // e.g. "listening", "search_console", "forum", "sitemap", "calendar_roll"
  findingIds: string[];
  products: Product[];
  objective: Objective;
  audienceIntents: string[];
  angle: string;
  workKind: WorkKind;
  channel?: ChannelId | null;
  accountId?: string | null;
  destinationUrl?: string | null;
  mentionTarget?: string | null;
  locale?: string | null;
  deadline?: Date | null;
  nextCheckAt: Date;
  ownerRole: string;
  dedupeKey: string;
  /** Components the family can state from its evidence; the engine fills readiness, expected results and costs. */
  components: Partial<Pick<ScoreComponents, "evidenceStrength" | "audienceRelevance" | "learningValue" | "risk" | "cost">>;
  meta?: Record<string, unknown>;
  /** Pages the work links to exactly (a seller's own service page with their parameter) that the directory does not
   * hold yet: added unrendered, so the next destination check renders them before any work can link to them. The
   * product is what the evidence names; null when it names none (unknown stays unknown). */
  registerDestinations?: Array<{ url: string; product: Product | null; destinationClass: "buyer" }>;
}

export interface GrantedOperation {
  accountId: string;
  identity: "legiit" | "chris_personal";
  channel: ChannelId;
  operation: string;
  status: string; // capability status
  /** Restrictions recorded on the account's grant (OD-21), as stored; planning leaves a covered account out. */
  exclusions?: unknown;
}

export interface OpportunityRow {
  id: string;
  family: FamilyId;
  origin: string;
  finding_ids: string[];
  products: Product[];
  objective: Objective;
  audience_intents: string[];
  angle: string;
  work_kind: WorkKind;
  channel: ChannelId | null;
  account_id: string | null;
  destination_url: string | null;
  mention_target: string | null;
  locale: string | null;
  deadline: Date | null;
  meta: Record<string, any>;
  evidence_class: string;
}

export interface WorkOrderDraft {
  channel: ChannelId;
  accountId: string | null;
  operation: string;
  form: string;
  actionKind: ActionKind;
  audience: { intents: string[]; descriptors: string[]; sellerOnly: boolean; segment?: string | null };
  destinationUrl: string | null;
  mentionTarget: string | null;
  /** Metrics this work is judged on, and the decisions they feed (decisions declare their dependencies). */
  measurement: { metrics: string[]; dependsOn: string[] };
  role: "copywriter" | "designer" | "responder" | "analyst";
  recipients?: Array<{ id: string; address: string; sellerStatus?: string }>;
  conversationId?: string | null;
  liveTarget?: { assetId: string; url: string; stateHash: string } | null;
  variant?: Record<string, string | number | boolean>;
  meta?: Record<string, unknown>;
}

export interface TicketDraft {
  url: string;
  kind: string;
  detail: Record<string, unknown>;
  dedupeKey: string;
}

export interface Defect {
  code: string;
  detail: string;
}

export interface AssetDraftContent {
  channel: ChannelId;
  form: string;
  title: string | null;
  text: string;
  links: string[];
  imageText?: string[];
  altText?: string | null;
  /** Ad headlines and descriptions, where the operation's platform requires them. */
  headlines?: string[];
  descriptions?: string[];
  /** Rendered media attached to the asset (src/media), and the captions burned into a video. */
  media?: import("../media/entry").MediaEntry[];
  captions?: string;
}

export interface FamilyContext {
  now: Date;
  /** Operations granted and with a usable capability status, per account. */
  granted: GrantedOperation[];
  /** Verified healthy buyer destinations by product (from the directory). */
  destinations: Array<{ url: string; product: string | null; group: string; status: string; destinationClass: string; title: string | null }>;
  /** Products with buyer or neutral pages in the directory in any health (a product here with no healthy page above
   * has pages that are all failing now). */
  directoryProducts?: string[];
  /** Accounts whose own verified results show a poor audience fit for a product (an active lesson, kept until evidence
   * changes it). */
  poorFit?: Array<{ accountId: string; product: string; lessonId: string; explored?: number; needed?: number | null }>;
  /** The recorded exploration share (experiment.share): the share of a product's work a poor-fit account still takes
   * where other accounts fit, so the results that can change the lesson keep arriving. Null where none is recorded.
   * On a poor-fit entry, `explored` is the product's work on that account since the lesson inside the results window
   * learning compares, and `needed` what one re-evaluation needs (learning.min_sample, D-048): exploration stops at it. */
  exploreShare?: number | null;
  /** The latest read of each published asset a change is being planned for (by URL): its revision and what it shows.
   * A change to published content is prepared against this state, and its approval covers it. */
  live?: Map<string, LiveState>;
  /** Legiit's verified category pages, by the name buyers would use (facts `category:<slug>`). */
  servicePages?: Array<{ name: string; url: string; level: string }>;
  /** The names of the individual services legiit.com lists now, from its services sitemap (legiit/listed-services.ts). */
  servicesListed?: ReadonlyArray<string>;
  /** Verified Legiit catalogue prices (facts `price:seo:<service>` with their sources), for the cost calculator. */
  prices?: Array<{ key: string; value: Record<string, unknown>; sources: Array<Record<string, unknown>> }>;
  /** Pages live on Overvoid's own site, with the state hash a change to them binds to. */
  sitePages?: SitePageSummary[];
  /** Redirects set on Overvoid's own site (a removed redirect is absent). */
  siteRedirects?: Array<{ path: string; accountId: string; target: string; status: number; stateHash: string }>;
}

export interface LiveState {
  stateHash: string;
  before: Record<string, unknown>;
  observedAt: string;
}

export interface SitePageSummary {
  slug: string;
  kind: string;
  /** The site account that owns the page (a change goes through that account only). */
  accountId: string;
  title: string;
  stateHash: string;
  /** The control's calculator spec and its content hash (null for a page without a tool). */
  tool: Record<string, unknown> | null;
  toolHash: string | null;
  ctaHref: string | null;
  variant: { share: number; ctaHref: string | null } | null;
}

/** A finding produced by code from structured readings (no model call), e.g. a video above its same-age baseline. */
export interface FindingDraft {
  kind: string;
  summary: string;
  quote: string;
  url: string;
  observedAt: Date;
  products: string[];
  evidenceStrength: number;
  freshUntil: Date | null;
  baseline?: Record<string, unknown>;
  meta?: Record<string, unknown>;
  dedupeKey: string;
}

export interface SourceKindDef {
  id: string;
  /** Provider read operation used (null for sources computed from Overvoid's own tables). */
  operation: string | null;
  needsAccount: boolean;
  /** "model": raw external text goes to the tool-less extractor. "code": structured readings become findings by code. */
  extraction: "model" | "code";
  /** Read parameters. `choice` resolves a numeric operating choice for this source and account (null when none is
   * recorded, in which case the adapter refuses the read rather than assume a value). */
  params?: (source: { config: Record<string, any>; cursor: Record<string, any>; choice: (key: ChoiceKey) => number | null }) => Record<string, unknown>;
  toFindings?: (items: import("../providers/types").DiscoveryItem[], source: { id: string; config: Record<string, any> }, now: Date) => FindingDraft[];
  /** For model-extracted sources: why an item is not worth a model's reading, in words, told by code from the item
   * itself (D-118); null when it is. A skipped item is kept as read, with no finding and no model call. */
  skip?: (item: import("../providers/types").DiscoveryItem) => string | null;
  /** For model-extracted sources: code that checks and completes each extracted finding against the raw item and the
   * source's recorded configuration (for example a reply address allowlisted by the owner). Returning null drops it. */
  refine?: (draft: FindingDraft, item: import("../providers/types").DiscoveryItem, source: { id: string; config: Record<string, any> }) => FindingDraft | null;
  /** For sources that are a first-party record Overvoid keeps current (the Legiit catalog feed's seller status):
   * applied to every new reading, in its own transaction, before findings are made from it. `reading` is everything
   * the read returned this cycle (new or not), so a record can also notice what is no longer there. */
  apply?: (c: import("pg").PoolClient, items: import("../providers/types").DiscoveryItem[], source: { id: string; config: Record<string, any> }, now: Date, reading: import("../providers/types").DiscoveryItem[]) => Promise<void>;
  /** For computed sources: read Overvoid's own tables (read-only) and return findings. `choice` resolves an operating
   * choice's recorded value for this source (null when none is recorded: the source then makes nothing that needs it). */
  compute?: (c: import("pg").PoolClient, source: { id: string; config: Record<string, any> }, now: Date, choice: (key: ChoiceKey) => unknown) => Promise<FindingDraft[]>;
  /** For sources that ask the same thing again: what identifies a retest and what is compared. The source's interval
   * is then set from its own retest record (src/engine/pipeline/retest.ts). */
  retest?: import("../engine/pipeline/retest").RetestDecl;
  /** Public pages a new reading points to that a page reader should read (the pages an answer engine cited, a prospect
   * page that invites guests). Discovery queues each once per reader of that kind (src/engine/pipeline/found-pages.ts). */
  pages?: (item: import("../providers/types").DiscoveryItem) => PageLead[];
  /** A page reader: besides the pages a staff list gives it (config.urls, optional), it reads the pages discovery found
   * for it, each once. Such a page's item carries `meta.found` and `meta.relevance`. */
  readsFoundPages?: boolean;
  /** Its found pages are discussions: one whose title asks for something is read before the rest, an offer last. */
  asksFirst?: boolean;
  /** The pages the source should read now, worked out from Overvoid's own records at every run (passed to the read as
   * `urls`). With none it is held, for the reason in `heldWithoutUrls`. */
  pagesToRead?: (c: import("pg").PoolClient, source: { id: string; cursor: Record<string, any> }, limit: number, now: Date) => Promise<string[]>;
  /** The source reads only the pages in its configuration (config.urls). With none it is held, for this reason. */
  heldWithoutUrls?: string;
}

/** A public page found in a reading, for the page reader of kind `for`, with how and under what words it was found. */
export interface PageLead {
  url: string;
  for: string;
  via: string;
  context: string;
  /** What the finder knows of the page before it is read: its title and the date it gives. */
  title?: string | null;
  publishedAt?: string | null;
}

export interface FamilyModule {
  id: FamilyId;
  name: string;
  /** Source kinds the lead module owns. */
  sourceKinds: SourceKindDef[];
  /** When the family acts with nobody assigning work (plan section 12), in words, for the coverage manifest. */
  triggers: string[];
  successEvent: string;
  fromFindings(ctx: FamilyContext, findings: FindingRow[]): OpportunityDraft[];
  /** URL-level tickets for Legiit developers (SEO defects, tracking loss, llms.txt drift). */
  tickets?(ctx: FamilyContext, findings: FindingRow[]): TicketDraft[];
  plan(ctx: FamilyContext, opp: OpportunityRow): WorkOrderDraft[];
  /** Network and claims checks; `facts` holds the verified facts by key (a reconciled claim may be stated as verified). */
  validate(content: AssetDraftContent, wo: WorkOrderDraft, facts: ReadonlyMap<string, unknown>): Defect[];
}
