export { blogAdapter, BLOG_OPERATIONS, SOURCES as BLOG_SOURCES, CONTRACT_STATUS as BLOG_CONTRACT_STATUS, externalRefFor as blogExternalRefFor, bodyWords as blogBodyWords } from "./adapter";
/**
 * hostKey -> production base URL. Tests use https://<hostKey>.emulator.local
 * - blog: PROPOSED base URL of the blog API contract (docs/contracts/blog-api.md), defined by Overvoid and awaiting
 *   Legiit's implementation; Legiit's developers may choose another, which is then configured here.
 * - legiit: the public site (verification fetches and the blog feed).
 */
export const HOSTS: Record<string, string> = { blog: "https://legiit.com/api/overvoid/blog/v1", legiit: "https://legiit.com" };
