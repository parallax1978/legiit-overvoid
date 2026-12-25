/** The model settings as the lines a person edits, and model records in plain words: display only, nothing here reads or writes. */
import { parseAliases } from "../../roles/identity";

/** "model = name it answers with, another; where that is documented", one line per model. */
export function aliasLines(v: unknown): string {
  return Object.entries(parseAliases(v)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([m, a]) => `${m} = ${a.served.join(", ")}; ${a.source}`).join("\n");
}
/** One model id per line for every task, or "task = model id, model id" to choose the models of one task. */
export function candidateLines(v: unknown): string {
  if (Array.isArray(v)) return v.map(String).join("\n");
  if (!v || typeof v !== "object") return "";
  // The database keeps no order of its own, so the list always reads the same way: every task first, then by task.
  const rows = Object.entries(v as Record<string, string[]>).sort(([a], [b]) => (a === "default" ? -1 : b === "default" ? 1 : a < b ? -1 : 1));
  return rows.map(([k, xs]) => (k === "default" ? xs.join("\n") : `${k} = ${xs.join(", ")}`)).join("\n");
}

/** A model's id in the words its maker uses, for example "Claude Haiku 5.5". The exact id is always shown beside it. */
export function modelName(id: string): string {
  const name = id.split("/").pop()!.replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, "");
  return name
    .split("-")
    .map((w) => (/^gpt$/i.test(w) ? "GPT" : /^\d/.test(w) ? w : w.replace(/^./, (c) => c.toUpperCase())))
    .join(" ")
    .replace(/^GPT (\d)/, "GPT-$1");
}

/** What a run records when a model other than the first choice did the work (src/roles/harness.ts, the `selection` of a run). */
export interface StoodIn {
  /** The owner's first choice for quality-first work, when this run was not done by it, and the recorded reason. */
  fallbackFor?: string | null;
  fallbackWhy?: string | null;
  /** A model that was asked for this task first and did not answer. */
  failoverFrom?: string | null;
  /** A model whose answer did not fit, so the task went once to a model qualified for harder work. */
  escalatedFrom?: string | null;
}

/**
 * Why another model did the work, in plain words: each reason names the model it is about. Empty when the run records
 * no fallback. The recorded reasons are the ones selection writes (src/roles/select.ts); one it does not know is read as
 * "not qualified for this task", never dropped.
 */
export function fallbackWords(x: StoodIn): string[] {
  const out: string[] = [];
  const first = x.fallbackFor ?? null;
  if (first) {
    const why = String(x.fallbackWhy ?? "");
    const n = modelName(first);
    if (/no valid certificate/.test(why)) out.push(`${n} has not passed its private test for this work`);
    else if (/routine work only/.test(why)) out.push(`${n} is qualified for routine work only, and this was a harder task`);
    else if (/already tried/.test(why)) {
      // What happened to it is recorded beside it: it did not answer, or its answer could not be used.
      if (x.failoverFrom !== first && x.escalatedFrom !== first) out.push(`${n} was tried first and gave no usable answer`);
    } else out.push(`${n} is not qualified for this task`);
  }
  if (x.failoverFrom) out.push(`${modelName(x.failoverFrom)} did not answer`);
  if (x.escalatedFrom) out.push(`${modelName(x.escalatedFrom)} gave an answer that could not be used`);
  return out;
}
