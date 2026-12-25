/** Keeps the Team tasks list current from the records that show a person is needed, and checks finished tasks. */
import type { Handler } from "../runner";

export const teamTasksHandler: Handler = async () => ({ kind: "done", result: { skipped: "not built yet" } });
