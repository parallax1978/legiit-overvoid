/** Puts a piece back through writing when a person asked for a change, and re-reads work made under earlier rules. */
import type { Handler } from "../runner";

export const reworkHandler: Handler = async () => ({ kind: "done", result: { skipped: "not built yet" } });
