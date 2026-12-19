export { tiktokAdapter, TIKTOK_OPERATIONS, PRIVACY_LEVELS as TIKTOK_PRIVACY_LEVELS, SOURCES as TIKTOK_SOURCES } from "./adapter";
/** hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local */
export const HOSTS: Record<string, string> = { tiktok: "https://open.tiktokapis.com" };
