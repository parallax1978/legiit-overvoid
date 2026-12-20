/**
 * A capacity pool's key: its kind, then its parts, each URI-encoded so a part holding ":" stays one part. Every account
 * bound through a sign-in or a pasted key is named `<provider>:<external id>` (connections/service.ts bindAsset), so
 * splitting a raw key at ":" would read another account's (or no) limits. Selection writes these keys into each waiting
 * opportunity's decision and learning counts the days a pool held work back by the same key, so both build it here.
 */
export const poolKey = (kind: string, ...parts: unknown[]): string => [kind, ...parts.map((p) => encodeURIComponent(String(p)))].join(":");

/** The kind and parts of a pool key built by poolKey. */
export function poolParts(pool: string): string[] {
  const [kind, ...parts] = pool.split(":");
  return [kind ?? "", ...parts.map((p) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return p;
    }
  })];
}
