/**
 * Shared domain vocabulary. Plain TypeScript, no I/O.
 * Owner decisions referenced as OD-nn (see docs/BRIEF.md, "Owner decisions in force").
 */

/** Products Overvoid markets. Classification of an item comes from its content and destination, never from the account or channel (OD-08). */
export const PRODUCTS = [
  "marketplace", // Legiit.com marketplace (buyers hiring services)
  "command_center", // Legiit Command Center software
  "legiit_leads", // Legiit Leads (separate domain)
  "courses", // other verified product: Legiit courses
  "seller_plus", // existing-seller monetization (seller-only)
  "seller_advertising", // existing-seller monetization (seller-only)
  "other_verified", // any other product verified in the directory
] as const;
export type Product = (typeof PRODUCTS)[number];
export type ProductOrUnknown = Product | "unknown";

/** Seller-only products may be offered only to verified existing Legiit sellers (OD-12). */
export const SELLER_ONLY_PRODUCTS: ReadonlySet<Product> = new Set(["seller_plus", "seller_advertising"]);

export type Identity = "legiit" | "chris_personal";

/** Four separate classification dimensions (OD-08). Each can be unknown. */
export type BuyerIntent = "buyer" | "not_buyer" | "unknown";
export type SellerStatus = "verified_existing_seller" | "not_seller" | "unknown";
export type VisitorStatus = "new" | "returning" | "unknown";

/** Reporting split for visits (OD-06). */
export type DestinationGroup = "legiit_com" | "legiit_leads" | "other";

/** Evidence class on every receipt and metric. Only `live` may reach production learning or operating choices (OD-23). */
export type EvidenceClass = "live" | "sandbox" | "simulated" | "assisted";

/** The evidence class of what an environment records: live in production, sandbox in staging, simulated elsewhere. */
export function evidenceClassOfEnv(name: string | null | undefined): EvidenceClass {
  return name === "production" ? "live" : name === "staging" ? "sandbox" : "simulated";
}

export const CHANNELS = [
  "legiit_destinations",
  "legiit_blog",
  "overvoid_site",
  "forum",
  "search_console",
  "bing",
  "ai_search",
  "x",
  "linkedin",
  "facebook",
  "instagram",
  "threads",
  "bluesky",
  "tiktok",
  "pinterest",
  "youtube",
  "podcasts",
  "reddit",
  "quora",
  "discord",
  "email",
  "outreach",
  "google_ads",
  "meta_ads",
  "microsoft_ads",
  "linkedin_ads",
  "x_ads",
  "tiktok_ads",
  "reddit_ads",
  "pinterest_ads",
  "sponsorships",
  "push",
  "events",
  "affiliates",
  "analytics",
] as const;
export type ChannelId = (typeof CHANNELS)[number];

/**
 * What an outbound action is. Drives which approvals can apply.
 * - original: ordinary original content (runs automatically, OD-13)
 * - newsletter, return_campaign, cold_outreach, follow_up: run automatically (OD-13)
 * - reply, requested_item: review A (OD-14)
 * - modify_published (incl. rollback, redirect, live variant, metadata): review B (OD-15)
 * - paid_*: purchase path (OD-27)
 * - internal: no external effect
 */
export const ACTION_KINDS = [
  "original",
  "newsletter",
  "return_campaign",
  "cold_outreach",
  "follow_up",
  "reply",
  "requested_item",
  "modify_published",
  "paid_launch",
  "paid_reduce",
  "paid_pause",
  "purchase",
  "read",
  "internal",
] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

/** Spend effect every provider operation must declare. An untagged operation is treated as the most restricted. */
export type SpendEffect = "none" | "reduce_or_stop" | "may_commit_or_increase" | "provider_plan_or_billing";

/** Staff and owner roles (OD-18). Owner is Chris alone. */
export const ROLES = ["owner", "reviewer", "instruction_editor", "purchase_approver", "operator", "viewer"] as const;
export type Role = (typeof ROLES)[number];

/** Requirement kinds an action can carry. Several may apply at once (OD-19). */
export type ExceptionKind =
  | "new_access"
  | "contract"
  | "rights_transfer"
  | "crisis_statement"
  | "destructive_change"
  | "out_of_scope";
export type RequirementKind = "review_a" | "review_b" | "review_o" | "rule_c" | "purchase" | `exception:${ExceptionKind}`;

/** review_o: the owner's option to approve every original piece before it is published (Chris, 2026-12-25; D-073). */
export type ReviewControl = "review_a" | "review_b" | "review_o";
export const REVIEW_CONTROLS: readonly ReviewControl[] = ["review_a", "review_b", "review_o"];

export interface Money {
  amountMinor: number; // integer minor units (cents)
  currency: string; // ISO 4217
}

export interface SourceRef {
  url: string;
  title: string;
  readAt: string; // ISO date the source was read
  applicability: string;
}

export type Clock = { now(): Date };
export const systemClock: Clock = { now: () => new Date() };
