/**
 * Who is speaking, and whether that can be a prospective customer (Chris, 2026-12-25; docs/DECISIONS.md, D-072).
 *
 * The extractor names what the writer of an item is doing (SIGNALS in src/roles/specs.ts). Code then decides what that
 * can become. Only a person with a need of their own can be buyer demand: someone asking to buy or hire, someone
 * describing a problem they have, someone asking a question. Everything else is another party's business or material
 * for research, and never counts as a buyer, whatever product or service it mentions and whatever the model made of
 * its intent:
 *   - a job advertisement is an employer hiring staff, not a buyer of a service;
 *   - a provider advertising their own services is a seller;
 *   - an invitation to join someone else's partner or affiliate programme is their recruitment, not a need.
 * A general discussion, a research note or a first-party statement may still be useful evidence about a market, so it
 * is kept as a finding; it is only never read as a request to buy.
 */
import type { Signal } from "../roles/specs";

/** The signals that can be a prospective customer speaking. */
export const DEMAND_SIGNALS: readonly Signal[] = ["buying_request", "problem", "question"];

/** Why a signal is not buyer demand, in words a person can read on the opportunity. */
export const NOT_DEMAND: Partial<Record<Signal, string>> = {
  job_post: "a job advertisement: an employer hiring staff, not a buyer of a service",
  vendor_promotion: "a provider advertising their own services, not a buyer",
  partner_recruitment: "an invitation to join someone else's partner or affiliate programme, not a need Legiit can meet",
};

export const isSignal = (s: unknown): s is Signal => typeof s === "string" && s.length > 0;

/**
 * The buyer intent code keeps for a finding, given what its writer is doing. A model's "buyer" stands only for a demand
 * signal; another party's business is never a buyer; the rest is unknown. With no signal (a reading made before signals
 * existed) the model's intent stands as it did.
 */
export function qualify(signal: Signal | null | undefined, buyerIntent: "buyer" | "not_buyer" | "unknown"): { buyerIntent: "buyer" | "not_buyer" | "unknown"; notDemand: string | null } {
  if (!signal) return { buyerIntent, notDemand: null };
  const why = NOT_DEMAND[signal];
  if (why) return { buyerIntent: "not_buyer", notDemand: why };
  if (!DEMAND_SIGNALS.includes(signal) && buyerIntent === "buyer") return { buyerIntent: "unknown", notDemand: null };
  return { buyerIntent, notDemand: null };
}
