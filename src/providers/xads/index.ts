export { xadsAdapter, XADS_OPERATIONS, SOURCES as XADS_SOURCES } from "./adapter";
/** hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local */
export const HOSTS: Record<string, string> = { xads: "https://ads-api.x.com" };
