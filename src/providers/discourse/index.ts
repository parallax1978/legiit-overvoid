export { discourseAdapter, DISCOURSE_OPERATIONS, SOURCES as DISCOURSE_SOURCES, externalIdFor as discourseExternalIdFor } from "./adapter";
/**
 * hostKey -> production base URL. Tests use https://<hostKey>.emulator.local
 * The forum's own address: Legiit's forum is forum.legiit.com ("Powered by Discourse", checked 2026-12-19).
 */
export const HOSTS: Record<string, string> = { discourse: "https://forum.legiit.com" };
