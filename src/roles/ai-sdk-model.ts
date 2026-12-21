/**
 * Live model port on the AI SDK. The provider instance comes from configuration (AI Gateway is one option;
 * any AI SDK provider Chris configures works). No credentials are read here: the provider instance carries them.
 *
 * The served model id is passed on exactly as the provider reports it (null when it reports none); the harness checks
 * it against the model requested and the documented aliases (identity.ts). The SDK's own automatic retries are off
 * (maxRetries: 0): each call here is one request, counted and priced, and a failed one is handed to the selector,
 * which tries a qualified alternative once or leaves the retry to the job's recorded retry choices. Two layers of
 * retries would multiply calls nobody counted.
 */
import { generateText, NoObjectGeneratedError, Output, type LanguageModel } from "ai";
import type { ModelCall, ModelPort, ModelResult } from "./model";
import { ModelOutputInvalid, ModelRequestRejected, ModelUnavailable } from "./model";

export function createAiSdkModel(resolve: (modelId: string) => LanguageModel): ModelPort {
  return {
    kind: "live",
    async generate<T>(call: ModelCall<T>): Promise<ModelResult<T>> {
      let res;
      try {
        res = await generateText({
          model: resolve(call.modelId),
          system: call.system,
          prompt: call.prompt,
          temperature: call.temperature,
          output: Output.object({ schema: call.schema as any }),
          abortSignal: AbortSignal.timeout(call.timeoutMs),
          maxRetries: 0,
        });
      } catch (e) {
        throw classifyProviderError(e);
      }
      const reported = res.response?.modelId;
      return {
        output: res.output as T,
        servedModelId: typeof reported === "string" && reported.trim() ? reported.trim() : null,
        usage: { inputTokens: res.usage?.inputTokens ?? null, outputTokens: res.usage?.outputTokens ?? null },
      };
    },
  };
}

/**
 * Sort a provider failure into what the selector may do about it. Only faults of availability become ModelUnavailable
 * (timeouts, 408, 429, 5xx, network failures, a model the provider does not serve); an authentication or account
 * refusal is the whole provider's. A request the provider refuses as invalid for the model (400 or 422, such as an
 * output schema the model cannot serve) becomes ModelRequestRejected: deterministic, so never retried, and in the gate
 * a failed case for that candidate rather than an outage. An answer the SDK could not turn into the schema's object
 * becomes ModelOutputInvalid, carrying the served model id and the tokens charged: it is the model's answer failing,
 * never a reason to look for another model. Anything else is returned as it was thrown.
 */
export function classifyProviderError(e: unknown): unknown {
  const err = e as { name?: string; statusCode?: number; message?: string; cause?: unknown; lastError?: unknown };
  const msg = String(err?.message ?? e).slice(0, 300);
  if (NoObjectGeneratedError.isInstance(e)) {
    const reported = e.response?.modelId;
    return new ModelOutputInvalid(msg, typeof reported === "string" && reported.trim() ? reported.trim() : null, { inputTokens: e.usage?.inputTokens ?? null, outputTokens: e.usage?.outputTokens ?? null });
  }
  if (err?.name === "TimeoutError" || err?.name === "AbortError") return new ModelUnavailable("timeout", msg);
  const inner = err && typeof err === "object" && "lastError" in err && err.lastError ? (err.lastError as typeof err) : err;
  const status = typeof inner?.statusCode === "number" ? inner.statusCode : null;
  if (status === 429) return new ModelUnavailable("rate_limit", msg);
  if (status === 408) return new ModelUnavailable("timeout", msg);
  if (status !== null && status >= 500) return new ModelUnavailable("server", msg);
  if (status === 401 || status === 402 || status === 403) return new ModelUnavailable("provider_refused", msg);
  if (status === 404) return new ModelUnavailable("model_not_served", msg);
  if (status === 400 || status === 422) return new ModelRequestRejected(msg);
  const code = String((inner as { code?: string })?.code ?? (inner?.cause as { code?: string } | undefined)?.code ?? "");
  if (/^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR_)/.test(code) || inner?.name === "FetchError" || (status === null && (inner as { isRetryable?: boolean })?.isRetryable === true)) return new ModelUnavailable("network", msg);
  return e;
}
