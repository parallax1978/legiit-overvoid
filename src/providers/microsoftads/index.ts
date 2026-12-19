export { microsoftadsAdapter, MICROSOFTADS_OPERATIONS, SOURCES as MICROSOFTADS_SOURCES, bulkFile, type MicrosoftBulkProposal, type BulkFileResult } from "./adapter";
/** hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local */
export const HOSTS: Record<string, string> = { microsoftads: "https://reporting.api.bingads.microsoft.com" };
