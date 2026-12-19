export { metaAdsAdapter, META_ADS_OPERATIONS, SOURCES as META_ADS_SOURCES } from "./adapter";
/** Production base URL; the Marketing API version is part of it (v27.0, see adapter.ts). */
export const HOSTS: Record<string, string> = { metaads: "https://graph.facebook.com/v27.0" };
