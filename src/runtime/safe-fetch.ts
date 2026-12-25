/**
 * Outbound fetcher for production (plan section 9, item 17: "a fetcher limited to public addresses with redirect
 * rechecks"). Page content and provider answers are data; this layer only decides where a request may go.
 *
 * - Only http and https, no credentials in the URL, default ports only (80 and 443).
 * - Every address a hostname resolves to must be public; the check runs in the connection's own DNS lookup, so a
 *   name cannot resolve to a public address for the check and a private one for the connection.
 * - Redirects are followed by hand, each hop checked the same way, up to a fixed hop limit.
 */
import { Agent, fetch as undiciFetch } from "undici";
import dns from "node:dns";
import net from "node:net";
import type { Fetch } from "../providers/types";

const BLOCKED = new net.BlockList();
for (const [a, p] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) BLOCKED.addSubnet(a, p, "ipv4");
for (const [a, p] of [
  ["::", 128], ["::1", 128], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 32], ["2001:db8::", 32], ["2002::", 16],
  ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
] as const) BLOCKED.addSubnet(a, p, "ipv6");

/** True only for globally routable unicast addresses. IPv4-mapped IPv6 is judged by its IPv4 address. */
export function isPublicAddress(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return !BLOCKED.check(ip, "ipv4");
  if (family === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    if (mapped) return isPublicAddress(mapped[1]!);
    if (/^::ffff:/i.test(ip)) return false;
    return !BLOCKED.check(ip, "ipv6");
  }
  return false;
}

export class UnsafeDestination extends Error {}

export function checkUrl(u: URL): void {
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new UnsafeDestination(`scheme ${u.protocol} is not allowed`);
  if (u.username || u.password) throw new UnsafeDestination("credentials in the URL are not allowed");
  if (u.port && u.port !== "80" && u.port !== "443") throw new UnsafeDestination(`port ${u.port} is not allowed`);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) && !isPublicAddress(host)) throw new UnsafeDestination("the address is not public");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) throw new UnsafeDestination("the host is not public");
}

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void;

/** DNS lookup for the connection itself: every resolved address must be public. */
export function publicOnlyLookup(hostname: string, options: dns.LookupOptions, cb: LookupCb): void {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return cb(err, []);
    const list = addresses as dns.LookupAddress[];
    const bad = list.find((a) => !isPublicAddress(a.address));
    if (bad || !list.length) return cb(Object.assign(new UnsafeDestination(`${hostname} resolves to a non-public address`), { code: "EUNSAFE" }), []);
    if (options.all) return cb(null, list);
    cb(null, list[0]!.address, list[0]!.family);
  });
}

export interface SafeFetchOptions {
  maxRedirects?: number;
  /** For tests: inject the transport and the lookup. */
  transport?: Fetch;
}

export function createSafeFetch(opts: SafeFetchOptions = {}): Fetch {
  const maxRedirects = opts.maxRedirects ?? 5;
  const agent = opts.transport ? null : new Agent({ connect: { lookup: publicOnlyLookup as any } });
  const transport: Fetch = opts.transport ?? (((input: string | URL, init?: RequestInit) => undiciFetch(input as any, { ...(init as any), dispatcher: agent! })) as unknown as Fetch);
  return async (input, init) => {
    let url = new URL(typeof input === "string" ? input : input.toString());
    let reqInit: RequestInit = { ...init, redirect: "manual" };
    for (let hop = 0; ; hop++) {
      checkUrl(url);
      const res = await transport(url, reqInit);
      if (res.status < 300 || res.status > 399 || res.status === 304) return res;
      const loc = res.headers.get("location");
      // A caller that asked not to follow redirects gets the redirect itself: its body goes nowhere else.
      if (!loc || init?.redirect === "manual") return res;
      if (hop >= maxRedirects) throw new UnsafeDestination(`more than ${maxRedirects} redirects`);
      const next = new URL(loc, url);
      // A redirect never carries credentials to another origin.
      if (next.origin !== url.origin && reqInit.headers) {
        const h = new Headers(reqInit.headers);
        h.delete("authorization");
        h.delete("cookie");
        reqInit = { ...reqInit, headers: h };
      }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && reqInit.method && reqInit.method !== "GET" && reqInit.method !== "HEAD")) {
        reqInit = { ...reqInit, method: "GET", body: undefined };
      }
      await res.body?.cancel().catch(() => undefined);
      url = next;
    }
  };
}
