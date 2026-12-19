export { gmailAdapter, GMAIL_OPERATIONS, SOURCES as GMAIL_SOURCES } from "./adapter";

/** Production base URL for the Gmail API; request paths start with /gmail/v1/users/me. */
export const HOSTS: Record<string, string> = { gmail: "https://gmail.googleapis.com" };
