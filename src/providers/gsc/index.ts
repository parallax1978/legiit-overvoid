export { gscAdapter, GSC_OPERATIONS, SOURCES as GSC_SOURCES } from "./adapter";
/** hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local */
export const HOSTS: Record<string, string> = { gsc: "https://www.googleapis.com" };
