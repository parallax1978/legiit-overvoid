export { linkedinadsAdapter, LINKEDINADS_OPERATIONS, SOURCES as LINKEDINADS_SOURCES } from "./adapter";
/** hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local */
export const HOSTS: Record<string, string> = { linkedinads: "https://api.linkedin.com" };
