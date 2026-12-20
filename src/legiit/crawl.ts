/**
 * Polite public fetcher shared by the Legiit public-surface adapter, the blog connector, the feed reader and the
 * public web fetcher. Every request goes through `ctx.fetch` (emulators in tests, the network in production).
 *
 * What it guarantees:
 * - Only public http(s) URLs: IP literals in private, loopback, link-local (cloud metadata), shared, multicast and
 *   reserved ranges are refused, as are single-label names and *.local, *.internal, *.localhost and similar
 *   non-public suffixes, embedded credentials and non-default ports. Origins mapped to a provider host key (for
 *   example legiit.com to ctx.baseUrl("legiit")) are trusted configuration and are fetched through the mapping.
 *   Limitation: a public name that resolves to a private address is not detected here, because the connection
 *   belongs to ctx.fetch; the production egress (proxy or firewall) must refuse private destinations.
 * - Redirects are followed by hand, at most five, and every hop is checked again (safety and robots.txt).
 * - robots.txt is fetched once per origin per call and honoured (RFC 9309, see robots.ts).
 * - Bodies are read up to a byte limit; anything beyond is cut and the result says so.
 * - Requests identify the crawler with a generic User-Agent ("LegiitOvervoid/0.1"), optionally with the
 *   operator's contact page URL; never a person's name or address.
 */
import type { FailureInfo } from "../core/recovery";
import { failureOf, type HttpResult } from "../providers/http";
import type { ProviderContext } from "../providers/types";
import { parseRobots, robotsAllows, ROBOTS_MAX_BYTES, type RobotsRules } from "./robots";

export const CRAWLER_TOKEN = "LegiitOvervoid";
export const CRAWLER_VERSION = "0.1";
export const READ_AT = "2026-12-19";

/** Size and redirect limits, each with the published basis it follows. */
export const LIMITS = {
  /** Googlebot fetches the first 2MB of a supported file type (uncompressed) and stops there. */
  htmlBytes: { value: 2 * 1024 * 1024, source: { url: "https://developers.google.com/search/docs/crawling-indexing/googlebot", readAt: READ_AT } },
  /** A sitemap may be at most 50MB uncompressed and 50,000 URLs (sitemaps.org protocol; Google says the same). */
  sitemapBytes: { value: 50 * 1024 * 1024, source: { url: "https://www.sitemaps.org/protocol.html", readAt: READ_AT } },
  sitemapUrls: { value: 50_000, source: { url: "https://www.sitemaps.org/protocol.html", readAt: READ_AT } },
  /** RFC 9309: parse at least 500 KiB of robots.txt; follow at least five consecutive redirects. */
  robotsBytes: { value: ROBOTS_MAX_BYTES, source: { url: "https://www.rfc-editor.org/rfc/rfc9309.html", readAt: READ_AT } },
  maxRedirects: { value: 5, source: { url: "https://www.rfc-editor.org/rfc/rfc9309.html", readAt: READ_AT } },
} as const;

/** Generic crawler identity. Only an http(s) contact page URL may be added (never an e-mail address or a name). */
export function crawlerUserAgent(contactUrl?: unknown): string {
  const base = `${CRAWLER_TOKEN}/${CRAWLER_VERSION}`;
  if (typeof contactUrl !== "string" || !contactUrl.trim()) return base;
  try {
    const u = new URL(contactUrl.trim());
    if ((u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password && !urlRefusal(u.toString())) return `${base} (+${u.origin}${u.pathname})`;
  } catch {
    /* not a URL: ignored */
  }
  return base;
}

// ------------------------------------------------------------------------------------------------
// Public-address checks

function v4Num(ip: string): number | null {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return null;
  return ((p[0]! << 24) >>> 0) + (p[1]! << 16) + (p[2]! << 8) + p[3]!;
}
const V4_BLOCKED: Array<[string, number, string]> = [
  ["0.0.0.0", 8, "this network"],
  ["10.0.0.0", 8, "private"],
  ["100.64.0.0", 10, "shared address space"],
  ["127.0.0.0", 8, "loopback"],
  ["169.254.0.0", 16, "link-local (cloud metadata)"],
  ["172.16.0.0", 12, "private"],
  ["192.0.0.0", 24, "IETF protocol assignments"],
  ["192.0.2.0", 24, "documentation"],
  ["192.168.0.0", 16, "private"],
  ["198.18.0.0", 15, "benchmarking"],
  ["198.51.100.0", 24, "documentation"],
  ["203.0.113.0", 24, "documentation"],
  ["224.0.0.0", 4, "multicast"],
  ["240.0.0.0", 4, "reserved"],
];
function v4Refusal(ip: string): string | null {
  const n = v4Num(ip);
  if (n === null) return "malformed IPv4 address";
  for (const [net, bits, why] of V4_BLOCKED) {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    if ((n & mask) >>> 0 === (v4Num(net)! & mask) >>> 0) return `IPv4 ${ip} is ${why}, not a public address`;
  }
  return null;
}
function v6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const tail: number[] = [];
  const dotted = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (dotted) {
    const n = v4Num(dotted[2]!);
    if (n === null) return null;
    tail.push(n >>> 16, n & 0xffff);
    s = dotted[1]!;
    if (s.endsWith(":") && !s.endsWith("::")) s = s.slice(0, -1);
  }
  const dbl = s.indexOf("::");
  if (dbl !== s.lastIndexOf("::")) return null;
  const parts = (x: string) => (x ? x.split(":") : []);
  let groups: string[];
  if (dbl >= 0) {
    const a = parts(s.slice(0, dbl));
    const b = parts(s.slice(dbl + 2));
    const fill = 8 - tail.length - a.length - b.length;
    if (fill < 0) return null;
    groups = [...a, ...Array<string>(fill).fill("0"), ...b];
  } else {
    groups = parts(s);
  }
  const all = [...groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : Number.NaN)), ...tail];
  return all.length === 8 && all.every((g) => Number.isInteger(g)) ? all : null;
}
function v6Refusal(ip: string): string | null {
  const g = v6Groups(ip);
  if (!g) return "malformed IPv6 address";
  const isZero = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  if (isZero(0, 8)) return "IPv6 unspecified address";
  if (isZero(0, 7) && g[7] === 1) return "IPv6 loopback";
  if ((g[0]! & 0xfe00) === 0xfc00) return "IPv6 unique local address";
  if ((g[0]! & 0xffc0) === 0xfe80) return "IPv6 link-local address";
  if ((g[0]! & 0xff00) === 0xff00) return "IPv6 multicast address";
  if (g[0] === 0x2001 && g[1] === 0x0db8) return "IPv6 documentation address";
  // IPv4-mapped (::ffff:a.b.c.d) and NAT64 (64:ff9b::a.b.c.d): judge the embedded IPv4 address.
  const embedded = (isZero(0, 5) && g[5] === 0xffff) || (g[0] === 0x64 && g[1] === 0xff9b && isZero(2, 6));
  if (embedded) return v4Refusal(`${g[6]! >> 8}.${g[6]! & 255}.${g[7]! >> 8}.${g[7]! & 255}`);
  return null;
}

const NON_PUBLIC_SUFFIX = /(^|\.)(localhost|local|internal|intranet|lan|localdomain|home\.arpa|invalid)$/;

/** Why a URL may not be fetched as a public page, or null when it may. */
export function urlRefusal(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "not a valid URL";
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return `scheme ${u.protocol} is refused (http and https only)`;
  if (u.username || u.password) return "URLs with embedded credentials are refused";
  if (u.port && u.port !== "80" && u.port !== "443") return `port ${u.port} is refused (default web ports only)`;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return "no host";
  if (host.startsWith("[")) return v6Refusal(host.slice(1, -1));
  if (/^[\d.]+$/.test(host)) return v4Refusal(host);
  if (!host.includes(".")) return `single-label host ${host} is not public`;
  if (NON_PUBLIC_SUFFIX.test(host)) return `host ${host} is not public`;
  return null;
}

// ------------------------------------------------------------------------------------------------
// Fetching

export interface HostMap {
  /** Provider host key resolved through ctx.baseUrl (emulator in tests, the documented host in production). */
  hostKey: string;
  /** The public origin whose URLs are fetched through that host key, e.g. "https://legiit.com". */
  publicOrigin: string;
}

/** legiit.com (and www) fetched through the "legiit" host key. */
export const LEGIIT_PUBLIC_ORIGIN = "https://legiit.com";
export const LEGIIT_HOST_MAPS: HostMap[] = [
  { hostKey: "legiit", publicOrigin: LEGIIT_PUBLIC_ORIGIN },
  { hostKey: "legiit", publicOrigin: "https://www.legiit.com" },
];
export const isLegiitUrl = (u: string): boolean => {
  try {
    return /(?:^|\.)legiit\.com$/i.test(new URL(u).hostname);
  } catch {
    return false;
  }
};

export type CrawlResult =
  | { kind: "ok"; url: string; finalUrl: string; redirectChain: string[]; status: number; headers: Headers; contentType: string; text: string; bytes: number; truncated: boolean }
  | { kind: "skipped"; url: string; reason: string; finalUrl: string; redirectChain: string[] }
  | { kind: "transport"; url: string; error: "timeout" | "network"; detail: string; redirectChain: string[] };

const REDIRECT = new Set([301, 302, 303, 307, 308]);
/** How long one request may take before it is abandoned as a timeout (robots.txt and each page alike). */
export const FETCH_TIMEOUT_MS = 30_000;

export class Crawler {
  private robots = new Map<string, Promise<RobotsRules>>();
  readonly userAgent: string;
  readonly timeoutMs: number;
  /** Requests made (robots.txt included), for usage reporting. */
  requests = 0;

  constructor(
    private readonly ctx: ProviderContext,
    private readonly opts: { userAgent: string; maps?: HostMap[]; timeoutMs?: number; respectRobots?: boolean },
  ) {
    this.userAgent = opts.userAgent;
    this.timeoutMs = opts.timeoutMs ?? FETCH_TIMEOUT_MS;
  }

  private mapFor(u: URL): { publicOrigin: string; base: URL } | null {
    for (const m of this.opts.maps ?? []) {
      if (new URL(m.publicOrigin).origin === u.origin) return { publicOrigin: new URL(m.publicOrigin).origin, base: new URL(this.ctx.baseUrl(m.hostKey)) };
    }
    return null;
  }

  /** The URL actually requested for a public URL (origin-only mapping; identity in production). */
  toFetchUrl(publicUrl: string): string {
    const u = new URL(publicUrl);
    const m = this.mapFor(u);
    return m ? `${m.base.origin}${u.pathname}${u.search}${u.hash}` : u.toString();
  }

  /** The public URL for a fetched URL (inverse of toFetchUrl; used for Location headers). */
  toPublicUrl(fetchedUrl: string): string {
    const u = new URL(fetchedUrl);
    for (const m of this.opts.maps ?? []) {
      const base = new URL(this.ctx.baseUrl(m.hostKey));
      if (base.origin === u.origin) return `${new URL(m.publicOrigin).origin}${u.pathname}${u.search}${u.hash}`;
    }
    return u.toString();
  }

  /** Why the public URL may not be fetched (safety), or null. Mapped origins are trusted configuration. */
  refusal(publicUrl: string): string | null {
    let u: URL;
    try {
      u = new URL(publicUrl);
    } catch {
      return "not a valid URL";
    }
    if (this.mapFor(u)) return u.protocol === "https:" || u.protocol === "http:" ? null : `scheme ${u.protocol} is refused`;
    return urlRefusal(publicUrl);
  }

  /** robots.txt for the URL's origin, fetched once per crawler. */
  robotsFor(publicUrl: string): Promise<RobotsRules> {
    const origin = new URL(publicUrl).origin;
    let p = this.robots.get(origin);
    if (!p) {
      p = this.loadRobots(origin);
      this.robots.set(origin, p);
    }
    return p;
  }

  private async loadRobots(origin: string): Promise<RobotsRules> {
    const empty = (kind: RobotsRules["kind"], basis: string): RobotsRules => ({ kind, basis, groups: [], sitemaps: [] });
    const r = await this.raw(`${origin}/robots.txt`, { maxBytes: LIMITS.robotsBytes.value, accept: "text/plain,*/*;q=0.5", checkRobots: false });
    if (r.kind === "transport") return empty("disallow_all", `unreachable (${r.error})`);
    if (r.kind === "skipped") return /redirects/.test(r.reason) ? empty("allow_all", "unavailable (more than five redirects)") : empty("disallow_all", `unreachable (${r.reason})`);
    if (r.status >= 200 && r.status < 300) return parseRobots(r.text);
    // RFC 9309: 4xx is "unavailable" (anything may be accessed). 429 is read conservatively as "unreachable":
    // the site asked for fewer requests, so nothing is fetched until it answers normally.
    if (r.status === 429) return empty("disallow_all", "unreachable (429)");
    if (r.status >= 400 && r.status < 500) return empty("allow_all", `unavailable (${r.status})`);
    return empty("disallow_all", `unreachable (${r.status})`);
  }

  async robotsAllows(publicUrl: string): Promise<{ allowed: boolean; rule: string | null }> {
    if (this.opts.respectRobots === false) return { allowed: true, rule: null };
    const u = new URL(publicUrl);
    return robotsAllows(await this.robotsFor(publicUrl), CRAWLER_TOKEN, `${u.pathname}${u.search}`);
  }

  /** GET a public URL: safety and robots.txt checked on every hop, redirects followed by hand (at most five). */
  get(publicUrl: string, o: { maxBytes: number; accept?: string; headers?: Record<string, string> }): Promise<CrawlResult> {
    return this.raw(publicUrl, { ...o, checkRobots: this.opts.respectRobots !== false });
  }

  private async raw(publicUrl: string, o: { maxBytes: number; accept?: string; headers?: Record<string, string>; checkRobots: boolean }): Promise<CrawlResult> {
    const chain: string[] = [];
    let current = publicUrl;
    for (let hop = 0; ; hop++) {
      const refused = this.refusal(current);
      if (refused) return { kind: "skipped", url: publicUrl, reason: refused, finalUrl: current, redirectChain: chain };
      if (o.checkRobots) {
        const rb = await this.robotsAllows(current);
        if (!rb.allowed) return { kind: "skipped", url: publicUrl, reason: `robots.txt disallows ${new URL(current).pathname} (${rb.rule})`, finalUrl: current, redirectChain: chain };
      }
      const fetchUrl = this.toFetchUrl(current);
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(new DOMException("timeout", "TimeoutError")), this.timeoutMs);
      try {
        this.requests++;
        const res = await this.ctx.fetch(fetchUrl, { method: "GET", redirect: "manual", signal: ac.signal, headers: { "user-agent": this.userAgent, accept: o.accept ?? "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", ...o.headers } });
        const loc = res.headers.get("location");
        if (REDIRECT.has(res.status) && loc) {
          await res.body?.cancel().catch(() => {});
          if (hop >= LIMITS.maxRedirects.value) return { kind: "skipped", url: publicUrl, reason: `more than ${LIMITS.maxRedirects.value} redirects`, finalUrl: current, redirectChain: chain };
          current = this.toPublicUrl(new URL(loc, fetchUrl).toString());
          chain.push(current);
          continue;
        }
        const body = await readLimited(res, o.maxBytes);
        return { kind: "ok", url: publicUrl, finalUrl: current, redirectChain: chain, status: res.status, headers: res.headers, contentType: res.headers.get("content-type") ?? "", ...body };
      } catch (e) {
        const name = (e as Error)?.name;
        return { kind: "transport", url: publicUrl, error: name === "AbortError" || name === "TimeoutError" ? "timeout" : "network", detail: String((e as Error)?.message ?? e).slice(0, 200), redirectChain: chain };
      } finally {
        clearTimeout(timer);
      }
    }
  }
}

/** Failure for a crawl that did not return a usable 2xx body (same classes as provider HTTP failures). */
export function crawlFailure(ctx: ProviderContext, r: CrawlResult): FailureInfo {
  if (r.kind === "transport") return failureOf(ctx, { kind: "transport", error: r.error, detail: r.detail });
  if (r.kind === "skipped") return { class: "hard_refusal", message: r.reason };
  const asHttp: HttpResult = { kind: "response", status: r.status, body: r.text.slice(0, 300), text: r.text.slice(0, 300), headers: r.headers };
  return failureOf(ctx, asHttp);
}

/** Read a response body up to `max` bytes, decoding with the declared charset (UTF-8 otherwise). */
export async function readLimited(res: Response, max: number): Promise<{ text: string; bytes: number; truncated: boolean }> {
  const charset = /charset=["']?([^;"'\s]+)/i.exec(res.headers.get("content-type") ?? "")?.[1] ?? "utf-8";
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(charset);
  } catch {
    decoder = new TextDecoder("utf-8");
  }
  if (!res.body) return { text: "", bytes: 0, truncated: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (bytes + value.byteLength > max) {
      chunks.push(value.subarray(0, max - bytes));
      bytes = max;
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
    bytes += value.byteLength;
  }
  const all = new Uint8Array(bytes);
  let off = 0;
  for (const c of chunks) {
    all.set(c, off);
    off += c.byteLength;
  }
  return { text: decoder.decode(all), bytes, truncated };
}
