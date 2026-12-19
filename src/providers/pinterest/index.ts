export { pinterestAdapter, createPinterestAdapter, PINTEREST_OPERATIONS, SOURCES as PINTEREST_SOURCES, type PinterestAccessTier } from "./adapter";
/** hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local */
export const HOSTS: Record<string, string> = { pinterest: "https://api.pinterest.com/v5" };
