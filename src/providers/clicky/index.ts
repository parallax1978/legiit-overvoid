export { clickyAdapter, CLICKY_OPERATIONS, SOURCES as CLICKY_SOURCES } from "./adapter";
/** hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local */
export const HOSTS: Record<string, string> = { clicky: "https://api.clicky.com" };
