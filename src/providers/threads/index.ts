export { threadsAdapter, THREADS_OPERATIONS, THREADS_CONTAINER_POLL, threadsTextLength, threadsLinkCount, SOURCES as THREADS_SOURCES } from "./adapter";
/** hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local
 * The Threads API answers on graph.threads.com and graph.threads.net; the documentation's examples use .com. */
export const HOSTS: Record<string, string> = { threads: "https://graph.threads.com/v1.0" };
