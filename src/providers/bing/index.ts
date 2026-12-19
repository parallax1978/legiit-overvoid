export { bingAdapter, BING_OPERATIONS, SOURCES as BING_SOURCES } from "./adapter";
/** hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local */
export const HOSTS: Record<string, string> = { bing: "https://ssl.bing.com" };
