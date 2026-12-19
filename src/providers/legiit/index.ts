export { legiitAdapter, createLegiitAdapter, LEGIIT_OPERATIONS, SOURCES as LEGIIT_SOURCES, pageIssues, PUBLIC_ORIGIN as LEGIIT_PUBLIC_ORIGIN } from "./adapter";
export type { RenderIssue } from "./adapter";
/** hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local */
export const HOSTS: Record<string, string> = { legiit: "https://legiit.com" };
