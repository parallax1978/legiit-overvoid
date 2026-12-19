export { facebookAdapter, FACEBOOK_OPERATIONS, FACEBOOK_GROUPS_RESTRICTION, GRAPH_VERSION, SOURCES as FACEBOOK_SOURCES } from "./adapter";
/** hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local */
export const HOSTS: Record<string, string> = { graph: "https://graph.facebook.com/v27.0" };
