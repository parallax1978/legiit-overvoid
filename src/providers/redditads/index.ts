export { redditadsAdapter, REDDITADS_OPERATIONS, SOURCES as REDDITADS_SOURCES } from "./adapter";
/** hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local */
export const HOSTS: Record<string, string> = { redditads: "https://ads-api.reddit.com" };
