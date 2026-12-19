export { webAdapter, WEB_OPERATIONS, SOURCES as WEB_SOURCES } from "./adapter";
/** hostKey -> production base URL. The fetcher reads each page's own public URL, so it has no host key. */
export const HOSTS: Record<string, string> = {};
