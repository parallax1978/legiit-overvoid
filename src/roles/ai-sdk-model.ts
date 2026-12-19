/**
 * Live model port on the AI SDK. The provider instance comes from configuration (AI Gateway is one option;
 * any AI SDK provider Chris configures works). No credentials are read here: the provider instance carries them.
 */
import { generateText, Output, type LanguageModel } from "ai";
import type { ModelCall, ModelPort, ModelResult } from "./model";
import { ModelMismatch } from "./model";

export function createAiSdkModel(resolve: (modelId: string) => LanguageModel): ModelPort {
  return {
    kind: "live",
    async generate<T>(call: ModelCall<T>): Promise<ModelResult<T>> {
      const res = await generateText({
        model: resolve(call.modelId),
        system: call.system,
        prompt: call.prompt,
        temperature: call.temperature,
        output: Output.object({ schema: call.schema as any }),
        abortSignal: AbortSignal.timeout(call.timeoutMs),
      });
      const served = res.response?.modelId ?? call.modelId;
      if (!sameModel(served, call.modelId)) throw new ModelMismatch(`requested ${call.modelId}, served ${served}`);
      return {
        output: res.output as T,
        servedModelId: served,
        usage: { inputTokens: res.usage?.inputTokens ?? null, outputTokens: res.usage?.outputTokens ?? null },
      };
    },
  };
}

/** Gateways prefix provider names ("anthropic/model"); compare the model part. */
export function sameModel(served: string, requested: string): boolean {
  const tail = (s: string) => s.split("/").pop()!.toLowerCase();
  return tail(served) === tail(requested) || tail(served).startsWith(tail(requested));
}
