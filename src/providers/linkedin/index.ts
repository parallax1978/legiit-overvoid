export { linkedinAdapter, LINKEDIN_OPERATIONS, LINKEDIN_VERSION, SOURCES as LINKEDIN_SOURCES } from "./adapter";
/** hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local */
export const HOSTS: Record<string, string> = { linkedin: "https://api.linkedin.com" };
