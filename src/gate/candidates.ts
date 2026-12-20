/**
 * The model candidates the gate tries, as the owner's deploy configuration gives them (OV_MODEL_CANDIDATES, written to
 * the model.candidates setting by the gate's own database role). Chris chooses the model provider and its models
 * (owner decision 25); the gate decides which candidate each capability uses.
 */
import { GATE_ORDER } from "./runner";

/** Parse OV_MODEL_CANDIDATES into the setting's shape; refuses anything that is not a list of model ids. */
export function parseCandidates(raw: string): string[] | Record<string, string[]> {
  const t = raw.trim();
  const ids = (v: unknown, where: string): string[] => {
    if (!Array.isArray(v) || !v.every((m) => typeof m === "string" && m.trim().length > 0)) throw new Error(`OV_MODEL_CANDIDATES: ${where} must be a list of model ids`);
    return v.map((m: string) => m.trim());
  };
  if (t.startsWith("[")) return ids(JSON.parse(t), "the list");
  if (t.startsWith("{")) {
    const o = JSON.parse(t) as Record<string, unknown>;
    const allowed = new Set<string>(["default", ...GATE_ORDER]);
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(o)) {
      if (!allowed.has(k)) throw new Error(`OV_MODEL_CANDIDATES: unknown capability ${k} (expected default or one of ${GATE_ORDER.join(", ")})`);
      out[k] = ids(v, k);
    }
    return out;
  }
  return ids(t.split(",").map((s) => s.trim()).filter(Boolean), "the list");
}
