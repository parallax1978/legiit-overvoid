/** The model settings as the lines a person edits: display only, nothing here reads or writes. */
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
