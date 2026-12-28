/**
 * Provider adapter contract. Adapters are real code against each provider's documented API. In test and
 * simulation the injected `fetch` routes to emulators that implement the same API shapes; production uses the
 * network. Every operation declares its spend effect and the kinds of action it can carry; an untagged operation
 * fails CI and is treated as the most restricted.
 */
import type { LengthRule } from "./text-length";
import type { ActionKind, ChannelId, SpendEffect } from "../core/types";
import type { FailureInfo } from "../core/recovery";

export type VerificationMethod =
  | "public_fetch" // signed-out fetch of a public URL
  | "provider_read" // provider read of the created object (status, privacy)
  | "private_evidence" // provider send records, delivery statistics, thread records
  | "none"; // reads only

export interface Restriction {
  /** What the platform permits for this operation today, verified per operation while the adapter was built. */
  summary: string;
  automated: "allowed" | "allowed_with_conditions" | "not_allowed" | "unverified";
  conditions: string[];
  sources: Array<{ url: string; readAt: string }>;
  /** Permitted alternative where direct automation is unavailable (never used to get around a review). */
  alternative?: string;
}

export interface OperationSpec {
  id: string; // e.g. "x.posts.create"
  provider: string;
  channel: ChannelId;
  title: string;
  spendEffect: SpendEffect;
  actionKinds: ActionKind[];
  verification: VerificationMethod;
  /** Reads used by discovery and listening. */
  isRead: boolean;
  restriction: Restriction;
  /** Documented endpoint, for the coverage manifest and contract tests. */
  endpoint: { method: string; url: string; docs: string };
  /** Provider-published limits for this operation, with source and date (inputs to operating choices, not choices). */
  limits?: OperationLimits;
  /** Text limits the platform enforces for this operation (a provider fact, used by validators). */
  textLimit?: { maxChars: number; source: { url: string; readAt: string }; rule?: LengthRule; ruleSource?: { url: string; readAt: string } };
  /** For reads: what the read is for. Discovery feeds findings; inbound feeds conversations; history feeds
   * calibration of operating choices; metrics feed measurement; visits feed the visit ledger. */
  readKind?: "discovery" | "inbound" | "history" | "metrics" | "visits" | "contacts";
  /** Documented delay before the provider reports metrics for a new object (a provider fact). */
  metricsDelayHours?: { value: number; source: { url: string; readAt: string } };
  /** Ad creative the platform requires for this operation (a provider fact): counts and lengths, never truncated. */
  creativeLimits?: CreativeLimits;
}

/** Whether an operation has to know who is on a list: it sends to one by itself, or adds people to one (D-117). */
export const needsMembership = (o: OperationSpec | undefined): boolean =>
  !!o && !o.isRead && (o.actionKinds.some((k) => k === "newsletter" || k === "return_campaign") || o.id.endsWith(".contacts.import"));

export interface CreativeLimits {
  headlines: { min: number; max: number; maxChars: number };
  descriptions: { min: number; max: number; maxChars: number };
  source: { url: string; readAt: string };
}

export interface OperationLimits {
  perDay?: number;
  perHour?: number;
  per15Min?: number;
  perMonth?: number;
  /** Operations that draw on one provider quota name the same bucket: discovery is sized across all their sources. */
  bucket?: string;
  note?: string;
  source: { url: string; readAt: string };
}

/** A normalised item returned by discovery and listening reads. */
export interface DiscoveryItem {
  externalId: string;
  observedAt: string;
  url: string;
  text: string;
  kind: string; // post, reply, comment, topic, query, page, video, mention, message
  author?: string | null;
  metrics?: Record<string, number | null>;
  meta?: Record<string, unknown>;
}

/** A metric reading for one delivered object. `value: null` means the provider did not report it (unknown, never zero). */
export interface MetricItem {
  externalId: string;
  metric: string;
  value: number | null;
  observedAt: string;
}

export type Fetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface ProviderContext {
  fetch: Fetch;
  /** Base URLs per provider host key, resolved from the environment identity (real or emulator). */
  baseUrl(hostKey: string): string;
  /** Access token or key for the account, from the vault. Never logged. */
  credential(accountId: string): Promise<string | null>;
  now(): Date;
  /** General web search, where one is configured (src/runtime/web-search.ts). Absent: a search is refused, never empty. */
  search?: WebSearchPort | null;
}

export interface WebSearchQuery {
  query: string;
  maxResults: number;
  recency?: "day" | "week" | "month" | "year" | null;
  /** Two-letter country the results are for. */
  country?: string | null;
  /** At most 20 domains, one list or the other (the engine takes either). */
  includeDomains?: readonly string[];
  excludeDomains?: readonly string[];
}

export interface WebSearchHit {
  url: string;
  title: string;
  snippet: string;
  /** When the engine dates the page (published or last updated); null when it gives no date. */
  publishedAt: string | null;
}

export interface WebSearchPort {
  search(q: WebSearchQuery): Promise<{ askedAs: string; engine: string; modelId: string | null; reference: string | null; costUsd: number | null; hits: WebSearchHit[] }>;
}

export interface ExecuteInput {
  operation: string;
  accountId: string;
  externalAccountId: string;
  actionKey: string; // embedded where the provider allows, for reconciliation
  payload: Record<string, any>;
}

export type ExecuteResult =
  | { outcome: "submitted"; externalId: string; publicUrl?: string | null; raw?: unknown }
  | { outcome: "unknown"; reason: string } // timeout or lost response after the request may have taken effect
  | { outcome: "failed"; failure: FailureInfo };

export type ReconcileResult =
  | { state: "verified"; evidence: Record<string, unknown>; publicUrl?: string | null; externalId?: string }
  | { state: "delivered_not_public"; evidence: Record<string, unknown> }
  | { state: "submitted"; evidence: Record<string, unknown> } // provider confirmed, public check pending
  | { state: "not_found"; evidence: Record<string, unknown> }
  | { state: "failed"; evidence: Record<string, unknown> }
  | { state: "unknown"; evidence: Record<string, unknown> };

/**
 * What a successful read of a visits source proves it read completely: every session of the account in this interval
 * is in the items (or was in an earlier reading). Reporting days for a source that dates sessions by day in its own
 * calendar (inclusive, up to the time of the read), or instants. A read that cannot state this states nothing, and its
 * interval stays unknown (src/measurement/visit-sources.ts).
 */
export type CoverageStatement = { days: [from: string, to: string]; calendar: string | null } | { from: string; to: string };

export interface ReadResult<T = unknown> {
  items: T[];
  cursor: Record<string, unknown>;
  usage: { reads: number };
  /** Visits reads only: the interval this read covered completely. */
  covered?: CoverageStatement;
}

export interface ProviderAdapter {
  id: string;
  hostKeys: string[];
  operations: OperationSpec[];
  execute(ctx: ProviderContext, input: ExecuteInput): Promise<ExecuteResult>;
  /** Match by external id, embedded key, content hash or tracking id. Never resends. */
  reconcile(ctx: ProviderContext, input: { operation: string; accountId: string; externalAccountId: string; actionKey: string; externalId: string | null; contentHash: string; publicUrl: string | null; payload: Record<string, any> }): Promise<ReconcileResult>;
  read?(ctx: ProviderContext, input: { operation: string; accountId: string | null; externalAccountId: string | null; cursor: Record<string, unknown>; params: Record<string, unknown> }): Promise<ReadResult>;
  /** Metric readings for delivered objects. A metric the provider does not report comes back as `value: null`. */
  metrics?(ctx: ProviderContext, input: { operation: string; accountId: string; externalAccountId: string; externalIds: string[] }): Promise<{ items: MetricItem[] }>;
  /** A local check of an execute request against the platform's own rules, with no network call. Paid proposals
   * run it before a version reaches the approval list, so an approval is never spent on terms that cannot launch. */
  preflight?(input: { operation: string; payload: Record<string, any>; actionKey: string; now: Date }): Promise<FailureInfo | null>;
  /** Read-only per-operation probe: no test posts or emails. `status: "needs_connection"` on a failed probe says the
   * operation is waiting for setup (a key or a configured host), not degraded. */
  probe?(ctx: ProviderContext, input: { operation: string; accountId: string; externalAccountId: string }): Promise<{ ok: boolean; detail: string; status?: "needs_connection" }>;
  /** The payer's prepaid credit balance, where the provider documents an endpoint for it; null when no credential is
   *  configured. Read once per cost collection to warn before the credits run out (plan section 4). */
  balance?(ctx: ProviderContext): Promise<CreditBalance | null>;
  /** Declared where the provider counts a refused credential towards a lockout: a credential it refused is never
   * sent again by a scheduled job, and the operation waits for a person (src/engine/refused-credential.ts). `fix` is
   * what that person does, in plain words. */
  refusedCredential?: { fix: string };
}

/** A prepaid credit balance as the provider reported it, in minor units. */
export interface CreditBalance {
  amountMinor: number;
  currency: string;
  /** Where the figure came from (endpoint and field). */
  detail: string;
}

export async function httpJson(ctx: ProviderContext, url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<{ status: number; body: any; headers: Headers } | { status: 0; error: "timeout" | "network"; detail: string }> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), init.timeoutMs ?? 30_000);
  try {
    const res = await ctx.fetch(url, { ...init, signal: ac.signal });
    const text = await res.text();
    let body: any = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      /* non-JSON body */
    }
    return { status: res.status, body, headers: res.headers };
  } catch (e) {
    const name = (e as Error).name;
    return { status: 0, error: name === "AbortError" || name === "TimeoutError" ? "timeout" : "network", detail: (e as Error).message };
  } finally {
    clearTimeout(t);
  }
}

/**
 * The capability status a platform's own rule imposes on an operation, whatever a probe reports: an operation the
 * platform does not allow to be automated is blocked, and one whose rules could not be verified waits for a person
 * to confirm them. Returns null when the platform permits automation (with or without conditions).
 */
export function restrictedCapability(spec: Pick<OperationSpec, "restriction">): { status: "blocked" | "needs_review"; fix: string } | null {
  const r = spec.restriction;
  if (r.automated === "not_allowed") return { status: "blocked", fix: `the platform does not allow this to be automated: ${r.summary}${r.alternative ? ` Permitted alternative: ${r.alternative}` : ""}` };
  if (r.automated === "unverified") return { status: "needs_review", fix: `the platform's current rules for this operation could not be verified: ${r.summary}` };
  return null;
}
