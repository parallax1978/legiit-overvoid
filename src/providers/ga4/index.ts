export { ga4Adapter, GA4_OPERATIONS, SOURCES as GA4_SOURCES } from "./adapter";
/** hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local */
export const HOSTS: Record<string, string> = { ga4: "https://analyticsdata.googleapis.com" };
