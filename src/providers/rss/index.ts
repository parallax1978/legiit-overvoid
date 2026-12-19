export { rssAdapter, RSS_OPERATIONS, SOURCES as RSS_SOURCES, FEED_MAX_BYTES } from "./adapter";
/** hostKey -> production base URL. The feed reader fetches each feed's own public URL, so it has no host key. */
export const HOSTS: Record<string, string> = {};
