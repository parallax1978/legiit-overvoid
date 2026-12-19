export { redditAdapter, createRedditAdapter, REDDIT_OPERATIONS, SOURCES as REDDIT_SOURCES, UNREAD_SOURCES as REDDIT_UNREAD_SOURCES, userAgent as redditUserAgent } from "./adapter";
/** hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local */
export const HOSTS: Record<string, string> = { reddit: "https://oauth.reddit.com" };
