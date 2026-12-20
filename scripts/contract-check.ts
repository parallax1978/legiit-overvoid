/**
 * Overvoid contract checker for Legiit's developers (read-only for Legiit's interfaces).
 *
 *   OV_CONTRACT_TOKEN=<token> pnpm contract:check --interface catalog|blog|placements --base <https url> [options]
 *   pnpm contract:check --interface events --base <overvoid url> --origin <allowed origin>
 *
 * The same program ships as one file that runs with plain `node` and no install:
 * docs/contracts/tools/overvoid-contract-check.mjs (built by `pnpm contract:bundle`).
 *
 * It prints one PASS or FAIL line per check and exits 0 when every check passes, 1 when any fails, 2 on a usage
 * error. The token is read from OV_CONTRACT_TOKEN and never printed.
 */
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { DOCUMENTS, IFACES, TAG_EVENT_SCHEMA, formatLine, runChecks, type Iface } from "./contracts/checker";

export const USAGE = `Overvoid contract checker

Checks Legiit's implementation of an interface Overvoid proposed (read-only: GET requests only, never a write), or
that an Overvoid deployment accepts first-party tag events.

Usage:
  OV_CONTRACT_TOKEN=<token> node overvoid-contract-check.mjs --interface catalog --base https://<host>/api/overvoid/catalog/v1 [--pages N]
  OV_CONTRACT_TOKEN=<token> node overvoid-contract-check.mjs --interface blog --base https://<host>/api/overvoid/blog/v1 [--post-id ID] [--post-url URL]
  OV_CONTRACT_TOKEN=<token> node overvoid-contract-check.mjs --interface placements --base https://<host>/api/overvoid/placements/v1 [--campaign-id ID] [--placement-id ID]
  node overvoid-contract-check.mjs --interface events --base https://<overvoid host> --origin https://legiit.com
  node overvoid-contract-check.mjs --print catalog|blog|placements|tag-event

Options:
  --interface   catalog, blog, placements (Legiit's interfaces) or events (an Overvoid deployment's /api/events)
  --base        base URL: Legiit's base URL for the interface, or the Overvoid deployment for events. https only
                (http is accepted for localhost, 127.0.0.1 and [::1] while developing)
  --origin      events: an origin the deployment lists in OV_EVENT_ORIGINS; the test events are sent from it
  --pages       catalog: most pages of GET /services to follow (default 3)
  --post-id, --post-url          blog: also read an existing post, its revisions and its lookups
  --campaign-id, --placement-id  placements: also read existing objects and their lookups
  --print       print an embedded document (OpenAPI 3.1, or the tag event JSON Schema) and exit

Token: OV_CONTRACT_TOKEN (Legiit's interfaces only). Scopes needed: catalog:read; blog.posts:read; push:read and
placements:read. The token is never printed.

Events: posts the test payloads (fresh event ids, page_url moved to --origin) and checks each receipt: valid events
answer 204 with X-Overvoid-Receipt stored (then duplicate for a repeat), malformed ones 400 {"error":"malformed"}.
The deployment stores these test events as robot traffic, left out of visits.

Exit code: 0 every check passed, 1 a check failed, 2 usage error.`;

export interface Io {
  env: Record<string, string | undefined>;
  out: (line: string) => void;
  err: (line: string) => void;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parseArgs(argv: string[]): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") continue;
    if (!a.startsWith("--")) throw new Error(`unexpected argument ${a}`);
    const eq = a.indexOf("=");
    if (eq > 0) out[a.slice(2, eq)] = a.slice(eq + 1);
    else if (argv[i + 1] !== undefined && !argv[i + 1]!.startsWith("--")) out[a.slice(2)] = argv[++i]!;
    else out[a.slice(2)] = true;
  }
  return out;
}

function baseUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`--base is not a URL: ${raw}`);
  }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && LOOPBACK.has(u.hostname))) throw new Error("--base must be an https URL (http only for localhost)");
  if (u.search || u.hash || u.username || u.password) throw new Error("--base must not carry a query, fragment or credentials");
  return u;
}

function originOf(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`--origin is not an origin: ${raw}`);
  }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || (u.pathname !== "/" && u.pathname !== "") || u.search || u.hash) throw new Error(`--origin must be an origin such as https://legiit.com (got ${raw})`);
  return u.origin;
}

export async function main(argv: string[], io: Io): Promise<number> {
  let args: Record<string, string | true>;
  try {
    args = parseArgs(argv);
  } catch (e) {
    io.err(`${(e as Error).message}\n\n${USAGE}`);
    return 2;
  }
  if (args.help || args.h || !argv.length) {
    io.out(USAGE);
    return args.help || args.h ? 0 : 2;
  }
  if (typeof args.print === "string") {
    const doc = args.print === "tag-event" ? TAG_EVENT_SCHEMA : (DOCUMENTS as Record<string, { doc: unknown }>)[args.print]?.doc;
    if (!doc) {
      io.err(`--print takes catalog, blog, placements or tag-event`);
      return 2;
    }
    io.out(JSON.stringify(doc, null, 2));
    return 0;
  }
  const iface = args.interface as Iface;
  if (typeof iface !== "string" || !IFACES.includes(iface)) {
    io.err(`--interface must be one of ${IFACES.join(", ")}\n\n${USAGE}`);
    return 2;
  }
  if (typeof args.base !== "string") {
    io.err("--base is required");
    return 2;
  }
  let base: URL;
  let origin: string | null = null;
  try {
    base = baseUrl(args.base);
    if (iface === "events") {
      if (typeof args.origin !== "string") throw new Error("--origin is required for --interface events (an origin listed in the deployment's OV_EVENT_ORIGINS)");
      origin = originOf(args.origin);
    }
  } catch (e) {
    io.err((e as Error).message);
    return 2;
  }
  const token = iface === "events" ? null : (io.env.OV_CONTRACT_TOKEN ?? "").trim() || null;
  if (iface !== "events" && !token) {
    io.err("set OV_CONTRACT_TOKEN to the token Legiit issued for this interface (it is read from the environment and never printed)");
    return 2;
  }
  const num = (k: string) => (typeof args[k] === "string" && /^\d+$/.test(args[k] as string) ? Number(args[k]) : undefined);
  const str = (k: string) => (typeof args[k] === "string" ? (args[k] as string) : null);
  const docNote = iface === "events" ? "event contract v1, docs/contracts/schemas/tag-event-v1.schema.json" : `${DOCUMENTS[iface].file}; read-only: GET requests only`;
  io.out(`Overvoid contract check: ${iface} at ${base.href.replace(/\/$/, "")} (${docNote})`);
  const lines = await runChecks({
    iface,
    base: base.href.replace(/\/+$/, ""),
    token,
    origin,
    pages: num("pages"),
    postId: str("post-id"),
    postUrl: str("post-url"),
    campaignId: str("campaign-id"),
    placementId: str("placement-id"),
    fetch: io.fetch,
    sleep: io.sleep,
    uuid: randomUUID,
  });
  for (const l of lines) io.out(formatLine(l));
  const failed = lines.filter((l) => !l.ok).length;
  io.out(`${failed ? "FAILED" : "OK"}: ${lines.length} checks, ${lines.length - failed} passed, ${failed} failed`);
  return failed ? 1 : 0;
}

// Also the bundle's entry: run when this file (or the bundle made from it) is the program node was started with.
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2), { env: process.env, out: (l) => console.log(l), err: (l) => console.error(l) });
}
