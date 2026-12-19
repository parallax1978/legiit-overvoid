export { siteAdapter, SITE_OPERATIONS, SOURCES as SITE_SOURCES, externalRefFor as siteExternalRefFor, VERIFIER_UA as SITE_VERIFIER_UA } from "./adapter";
/**
 * hostKey -> production base URL. Tests use https://<hostKey>.emulator.local
 * - site: the site API this deployment serves itself (docs/contracts/site-api.md): `${OV_PUBLIC_URL}/api/site/v1`,
 *   derived from OV_PUBLIC_URL unless OV_HOST_SITE says otherwise (src/providers/registry.ts). It has no fixed
 *   default: every deployment has its own address.
 * Public pages are fetched at the URLs the API reports, on the marketing host (OV_SITE_ORIGIN).
 */
export const HOSTS: Record<string, string> = {};
