/**
 * Model port. Calls go to the model provider Chris configures (any AI SDK provider). The coding session's own
 * model access is never used. The served model id is checked on every response (src/roles/identity.ts): a mismatch
 * makes the output ineligible, and a response that names no model is recorded as unverified, never as the model asked for.
 */
import type { z } from "zod";

export interface ModelCall<T> {
  roleId: string;
  modelId: string;
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
  timeoutMs: number;
  temperature?: number;
  /**
   * How much the model should reason before answering, where the task calls for it (src/roles/effort.ts). Left out,
   * the provider's own default applies, as it always has for routine work.
   */
  reasoning?: "low" | "medium" | "high" | "xhigh";
}

export interface ModelUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  /** The charge the provider itself reports for this call, in US dollars; absent or null when it reports none. */
  costUsd?: number | null;
  /** The provider's own id for the call, to reconcile the charge with its records. */
  generationId?: string | null;
}

export interface ModelResult<T> {
  output: T;
  /** The model id the provider reports it served, exactly as reported; null when the response names none. */
  servedModelId: string | null;
  usage: ModelUsage;
}

export interface ModelPort {
  readonly kind: "live" | "test_double";
  generate<T>(call: ModelCall<T>): Promise<ModelResult<T>>;
  /** The model provider's prepaid credit balance, where it documents one; null when it cannot be read here. */
  credits?(): Promise<import("../providers/types").CreditBalance | null>;
}

/** Kept for adapters that check identity themselves; the harness checks it for every response (identity.ts). */
export class ModelMismatch extends Error {}

/**
 * The provider refused the request itself as invalid for this model (HTTP 400 or 422): for example an output schema
 * the model cannot serve. It is a property of the model and the role's request, not an outage: the same call would be
 * refused again, so it is never retried and never read as the provider being down. Live work stops on it like any
 * other failed answer; in the private gate it fails the case for that candidate (gate defect provider_rejected_request).
 */
export class ModelRequestRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelRequestRejected";
  }
}

/**
 * The model answered, but its answer does not fit the role's output schema (the SDK could not produce the object).
 * Like an output that fails the harness's own schema check, this is the model's answer failing, not an outage: the
 * harness records it as schema_invalid, with the tokens the provider still charged for, and it never triggers failover.
 */
export class ModelOutputInvalid extends Error {
  constructor(
    message: string,
    readonly servedModelId: string | null,
    readonly usage: ModelUsage,
  ) {
    super(message);
    this.name = "ModelOutputInvalid";
  }
}

/**
 * The provider did not answer this call: a timeout, a rate limit, a server or network fault, or this one model not
 * being served. A qualified alternative may take the task (failover); the same model is not called again for it.
 * `scope` says whether the fault is the one model's or the whole provider's. An authentication or account refusal at
 * the gateway, or a network failure reaching it, affects every model behind it, so trying another model through the
 * same gateway would be futile: the task stops and the job's own retry applies. Surviving an outage of the gateway
 * itself would need a second configured provider, which is the owner's choice and never required.
 */
export class ModelUnavailable extends Error {
  constructor(
    readonly reason: "timeout" | "rate_limit" | "server" | "network" | "model_not_served" | "provider_refused",
    message: string,
    readonly scope: "model" | "provider" = reason === "provider_refused" || reason === "network" ? "provider" : "model",
  ) {
    super(message);
    this.name = "ModelUnavailable";
  }
}
