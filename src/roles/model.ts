/**
 * Model port. Calls go to the model provider Chris configures (any AI SDK provider). The coding session's own
 * model access is never used. The served model id is checked on every response; a mismatch makes the output ineligible.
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
}

export interface ModelUsage {
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface ModelResult<T> {
  output: T;
  servedModelId: string;
  usage: ModelUsage;
}

export interface ModelPort {
  readonly kind: "live" | "test_double";
  generate<T>(call: ModelCall<T>): Promise<ModelResult<T>>;
  /** The model provider's prepaid credit balance, where it documents one; null when it cannot be read here. */
  credits?(): Promise<import("../providers/types").CreditBalance | null>;
}

export class ModelMismatch extends Error {}
