/**
 * Marketing-site settings (names only; values live in the host's environment). Dependency-free so the request proxy
 * can read it too.
 *
 * - OV_SITE_ORIGIN: the https origin of the Legiit-branded host whose DNS record points at this deployment, for
 *   example https://tools.legiit.com. Public pages are served only on that host. Until it is set, the site API refuses
 *   to publish (with the fix below) and the site operations' capability stays needs_connection; short links and QR
 *   codes work without it.
 */

export interface SiteConfig {
  /** The marketing origin (scheme, host and port), or null while it is not configured. */
  origin: string | null;
  /** Why it is not usable, with the fix; null when configured. */
  problem: string | null;
}

export const SITE_ORIGIN_FIX =
  "Point a DNS record for a Legiit-branded host (for example tools.legiit.com) at this deployment, add that host to the deployment's domains, then set OV_SITE_ORIGIN to its https origin (for example https://tools.legiit.com). Until then only short links and QR codes work; public pages wait.";

export function readSiteConfig(env: Record<string, string | undefined> = process.env): SiteConfig {
  const raw = (env.OV_SITE_ORIGIN ?? "").trim();
  if (!raw) return { origin: null, problem: `The marketing host is not configured. ${SITE_ORIGIN_FIX}` };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { origin: null, problem: `OV_SITE_ORIGIN is not a URL. ${SITE_ORIGIN_FIX}` };
  }
  if (u.protocol !== "https:" || (u.pathname !== "/" && u.pathname !== "") || u.search || u.hash || u.username || u.password) {
    return { origin: null, problem: `OV_SITE_ORIGIN must be an https origin with no path, for example https://tools.legiit.com. ${SITE_ORIGIN_FIX}` };
  }
  const app = (env.OV_PUBLIC_URL ?? "").trim();
  if (app) {
    try {
      if (new URL(app).host === u.host) return { origin: null, problem: "OV_SITE_ORIGIN must be a host of its own, not the dashboard's host (OV_PUBLIC_URL): every path on the marketing host serves the site." };
    } catch {
      /* OV_PUBLIC_URL is checked by the deploy preflight */
    }
  }
  return { origin: u.origin, problem: null };
}

/** The host (with port) public pages are served on, or null. */
export function marketingHost(env: Record<string, string | undefined> = process.env): string | null {
  const o = readSiteConfig(env).origin;
  return o ? new URL(o).host : null;
}

/** The host a request was addressed to, lower-cased (the Host header; the platform sets it from the request line). */
export function requestHost(headers: Headers): string | null {
  const h = headers.get("host");
  return h ? h.trim().toLowerCase() : null;
}
