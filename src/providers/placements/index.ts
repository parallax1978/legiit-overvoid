export { placementsAdapter, PLACEMENTS_OPERATIONS, SOURCES as PLACEMENTS_SOURCES, CONTRACT_STATUS as PLACEMENTS_CONTRACT_STATUS, externalRefFor as placementsExternalRefFor } from "./adapter";
/**
 * hostKey -> production base URL. Tests use https://<hostKey>.emulator.local
 * - placements: PROPOSED base URL of docs/contracts/placements-api.md, defined by Overvoid and awaiting Legiit's
 *   implementation. It is listed as a configured host in the registry, so it fails closed until OV_HOST_PLACEMENTS is set.
 */
export const HOSTS: Record<string, string> = { placements: "https://legiit.com/api/overvoid/placements/v1" };
