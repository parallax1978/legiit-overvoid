export { pinterestadsAdapter, PINTERESTADS_OPERATIONS, SOURCES as PINTERESTADS_SOURCES } from "./adapter";
/** hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local */
export const HOSTS: Record<string, string> = { pinterestads: "https://api.pinterest.com" };
