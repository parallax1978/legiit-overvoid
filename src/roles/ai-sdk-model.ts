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

/**
 * Settings the configured provider reads from a call, keyed by provider name; a provider ignores keys that are not its
 * own, so they are passed with every call.
 */
export type ProviderCallOptions = Record<string, Record<string, string | number | boolean | null>>;

/**
 * The provider takes only so many requests at once from one account, and turns the rest away unanswered and uncharged
 * ("Too many requests in progress"; production, 28 December 2026: about eight at a time). That is a queue, not a
 * fault: the same request is asked again shortly, with the same model, for at most this long.
 */
export interface WaitTurn {
  forMs: number;
  sleep: (ms: number) => Promise<void>;
  random: () => number;
}
const allBusy = (e: unknown): boolean => e instanceof ModelUnavailable && e.reason === "rate_limit" && /in progress|concurren/i.test(e.message);

export function createAiSdkModel(resolve: (modelId: string) => LanguageModel, opts: { providerOptions?: ProviderCallOptions; waitTurn?: WaitTurn } = {}): ModelPort {
  return {
    kind: "live",
    async generate<T>(call: ModelCall<T>): Promise<ModelResult<T>> {
      const ask = () =>
        generateText({
          model: resolve(call.modelId),
          system: call.system,
          prompt: call.prompt,
          temperature: call.temperature,
          output: Output.object({ schema: call.schema as any }),
          abortSignal: AbortSignal.timeout(call.timeoutMs),
          maxRetries: 0,
          // The SDK's own call setting (LanguageModelV4CallOptions.reasoning); the gateway passes it to the provider.
          ...(call.reasoning ? { reasoning: call.reasoning } : {}),
          ...(opts.providerOptions ? { providerOptions: opts.providerOptions } : {}),
        });
      let res: Awaited<ReturnType<typeof ask>>;
      for (let waited = 0; ; ) {
        try {
          res = await ask();
          break;
        } catch (e) {
          const why = classifyProviderError(e);
          const turn = opts.waitTurn;
          if (!turn || !allBusy(why) || waited >= turn.forMs) throw why;
          const ms = 5_000 + Math.round(turn.random() * 10_000);
          waited += ms;
          await turn.sleep(ms);
        }
      }
      const reported = res.response?.modelId;
      return {
        output: res.output as T,
        servedModelId: typeof reported === "string" && reported.trim() ? reported.trim() : null,
        usage: { inputTokens: res.usage?.inputTokens ?? null, outputTokens: res.usage?.outputTokens ?? null, ...chargeOf(res.providerMetadata) },
      };
    },
  };
}

/** What the provider reports it charged for a call, and its id for it (AI Gateway: providerMetadata.gateway). */
export function chargeOf(meta: unknown): { costUsd: number | null; generationId: string | null } {
  const g = (meta as { gateway?: { cost?: unknown; generationId?: unknown } } | undefined)?.gateway;
  const n = g?.cost === undefined || g?.cost === null || g?.cost === "" ? NaN : Number(g.cost);
  return { costUsd: Number.isFinite(n) && n >= 0 ? n : null, generationId: typeof g?.generationId === "string" ? g.generationId : null };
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
/**
 * Which fields of an answer broke which rule of the schema, for the defect a failed answer records. Only paths, issue
 * codes and the schema's own messages are kept: the SDK's own error messages quote the answer itself, which can carry
 * draft text and contact names, so they are never copied.
 */
export function schemaIssues(cause: unknown): string {
  let c: unknown = cause;
  for (let depth = 0; c && typeof c === "object" && depth < 4; depth++) {
    const issues = (c as { issues?: unknown }).issues;
    if (Array.isArray(issues) && issues.length) {
      const list = issues.slice(0, 5).map((i: { path?: unknown[]; code?: string; message?: string }) => `${(i.path ?? []).join(".") || "(root)"}: ${i.code ?? "invalid"}${i.message ? ` (${String(i.message).slice(0, 120)})` : ""}`);
      return ` [${list.join("; ")}${issues.length > 5 ? `; ${issues.length - 5} more` : ""}]`;
    }
    c = (c as { cause?: unknown }).cause;
  }
  const name = cause && typeof cause === "object" ? (cause as { name?: string }).name : undefined;
  return name ? ` [${name}]` : "";
}

export function classifyProviderError(e: unknown): unknown {
  const err = e as { name?: string; statusCode?: number; message?: string; cause?: unknown; lastError?: unknown };
  const msg = String(err?.message ?? e).slice(0, 300);
  if (NoObjectGeneratedError.isInstance(e)) {
    const reported = e.response?.modelId;
    return new ModelOutputInvalid(`${msg}${schemaIssues(e.cause)}`.slice(0, 700), typeof reported === "string" && reported.trim() ? reported.trim() : null, { inputTokens: e.usage?.inputTokens ?? null, outputTokens: e.usage?.outputTokens ?? null });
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
