export { tiktokadsAdapter, TIKTOKADS_OPERATIONS, SOURCES as TIKTOKADS_SOURCES } from "./adapter";
/** hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local */
export const HOSTS: Record<string, string> = { tiktokads: "https://business-api.tiktok.com" };
