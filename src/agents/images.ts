/** Pictures agents make with an image model on the AI provider the owner configured. Stored privately, like any draft. */
import { createGateway } from "@ai-sdk/gateway";
import { generateImage } from "ai";
import type { Deps } from "../engine/deps";
import { recordCharge } from "../runtime/production";
import { chargeOf } from "../roles/ai-sdk-model";
import type { MediaEntry } from "../media/entry";
import type { AgentRun } from "./store";
import { one } from "../db/pool";

/** Plain pictures, and pictures with words on them (a model that spells). */
const PICTURE = "bfl/flux-3.1-image";
const WITH_WORDS = "openai/gpt-image-2.6-flare";
const SIZES = { square: [1024, 1024], wide: [1536, 1024], tall: [1024, 1536] } as const;

export async function makeImage(deps: Deps, run: AgentRun, i: { description: string; shape: keyof typeof SIZES; words_on_it: boolean }): Promise<unknown> {
  if (!deps.media?.store) return { problem: "There is nowhere to keep pictures. Describe the picture in the piece instead." };
  const env = deps.settings ?? process.env;
  const gateway = createGateway(env.AI_GATEWAY_API_KEY ? { apiKey: env.AI_GATEWAY_API_KEY } : {});
  const id = i.words_on_it ? WITH_WORDS : PICTURE;
  const [width, height] = SIZES[i.shape];
  const r = await generateImage({ model: gateway.image(id as never), prompt: i.description, size: `${width}x${height}`, n: 1, maxRetries: 2, abortSignal: AbortSignal.timeout(180_000) });
  const charge = chargeOf(r.providerMetadata);
  await recordCharge(deps.db, { provider: "ai_gateway", kind: "media", modelId: id, reference: charge.generationId, costUsd: charge.costUsd, ok: true, usage: { images: 1 }, detail: null });
  const body = Buffer.from(r.image.uint8Array);
  const stored = await deps.media.store.put(body, r.image.mediaType);
  const entry: MediaEntry = {
    url: stored.url, type: "image", width, height, contentType: stored.contentType, mimeType: stored.contentType, sha256: stored.sha256, bytes: stored.bytes,
    rights: [{ id: stored.sha256, licensed: true, kind: "own_render", holder: "Legiit", basis: `made for Legiit with ${id}` }], form: "agent_image", store: deps.media.store.kind, key: stored.key, origin: "layout", imageText: [], kit: { id: "agent", neutralDefault: true },
  };
  const row = await deps.db.tx("ov_app", (c) => one(c, `insert into ov.agent_images (run_id, prompt, model_id, entry) values ($1, $2, $3, $4) returning id`, [run.id, i.description, id, JSON.stringify(entry)]));
  return { id: row?.id, width, height };
}
