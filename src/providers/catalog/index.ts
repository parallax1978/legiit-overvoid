export { catalogAdapter, CATALOG_OPERATIONS, SOURCES as CATALOG_SOURCES, CONTRACT_STATUS as CATALOG_CONTRACT_STATUS } from "./adapter";
export type { CatalogCursor } from "./adapter";
/**
 * hostKey -> production base URL. Tests use https://<hostKey>.emulator.local
 * - catalog: PROPOSED base URL of the catalog feed contract (docs/contracts/catalog-feed.md), defined by Overvoid and
 *   awaiting Legiit's implementation; Legiit's developers may choose another, which is then configured
 *   (OV_HOST_CATALOG). Until then the host is listed in CONFIGURED_HOSTS and stays unresolved.
 */
export const HOSTS: Record<string, string> = { catalog: "https://legiit.com/api/overvoid/catalog/v1" };
