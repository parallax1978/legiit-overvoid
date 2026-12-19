export { blueskyAdapter, BLUESKY_OPERATIONS, SOURCES as BLUESKY_SOURCES } from "./adapter";
/** hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local */
export const HOSTS: Record<string, string> = {
  // The Entryway forwards authenticated requests to the account's PDS; set this to the account's own PDS when it is hosted elsewhere.
  bsky_pds: "https://bsky.social",
  // Public AppView for unauthenticated app.bsky reads.
  bsky_appview: "https://public.api.bsky.app",
};
