/**
 * The only address Matomo's token is ever sent to in production: Legiit's existing Matomo installation (owner
 * instruction, 2026-12-25). The setting that names the address (src/connections/settings.ts) and the host registry
 * (src/providers/registry.ts) both refuse any other host.
 */
export const MATOMO_HOSTNAME = "analytics.legiit.com";
export const MATOMO_ADDRESS = `https://${MATOMO_HOSTNAME}`;
