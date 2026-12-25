export { matomoAdapter, MATOMO_OPERATIONS, SOURCES as MATOMO_SOURCES } from "./adapter";
export { MATOMO_ADDRESS, MATOMO_HOSTNAME } from "./host";
import { MATOMO_ADDRESS } from "./host";
/** hostKey -> production base URL: Legiit's existing Matomo installation. Tests use https://<hostKey>.emulator.local */
export const HOSTS: Record<string, string> = { matomo: MATOMO_ADDRESS };
