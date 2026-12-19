export { getresponseAdapter, GETRESPONSE_OPERATIONS, SOURCES as GETRESPONSE_SOURCES, PLAN_CHANGE_MESSAGE } from "./adapter";
/**
 * hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local.
 * GetResponse MAX accounts use https://api3.getresponse360.com/v3 or https://api3.getresponse360.pl/v3 instead (their
 * account manager says which) and also send X-Domain; configure the "getresponse" base URL per environment.
 */
export const HOSTS: Record<string, string> = { getresponse: "https://api.getresponse.com/v3" };
