export { googleAdsAdapter, GOOGLE_ADS_OPERATIONS, SOURCES as GOOGLE_ADS_SOURCES } from "./adapter";
/** Production base URL; the API version is part of it (v26, see adapter.ts). */
export const HOSTS: Record<string, string> = { googleads: "https://googleads.googleapis.com/v26" };
