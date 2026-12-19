export { instagramAdapter, INSTAGRAM_OPERATIONS, INSTAGRAM_CONTAINER_POLL, SOURCES as INSTAGRAM_SOURCES } from "./adapter";
/** hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local
 * Instagram API with Unified Login (recommended) and with Facebook Login both use graph.facebook.com; Instagram
 * API with Instagram Login uses graph.instagram.com and is not wired. */
export const HOSTS: Record<string, string> = { instagram: "https://graph.facebook.com/v27.0" };
