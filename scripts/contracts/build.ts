/**
 * Builds Overvoid's machine-readable contracts for Legiit's developers:
 * - docs/contracts/openapi/{catalog-feed,blog-api,placements-api}.openapi.json from scripts/contracts/openapi/*.ts;
 * - docs/contracts/schemas/tag-event-v1.schema.json from the zod schema `eventV1` (src/measurement/contract.ts) with
 *   zod's z.toJSONSchema (JSON Schema 2020-12);
 * - docs/contracts/fixtures/<interface>/*.json: one request/response exchange per OpenAPI response example;
 * - docs/contracts/fixtures/events/: tag event test payloads, and what the real /api/events route handler answers to
 *   each (expected.json, receipt.sample.json), recorded by running the handler against an in-memory database.
 *
 *   pnpm contracts:build            write everything (stale generated fixtures are removed)
 *   pnpm contracts:build --check    fail if any committed file differs from a fresh build
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { MAX_BODY_BYTES } from "@overvoid/tracking-tag";
import { eventV1, parseEvent } from "../../src/measurement/contract";
import { provideMeasurementPort, readMeasurementConfig } from "../../src/measurement/port";
import type { Db } from "../../src/db/pool";
import { POST, OPTIONS } from "../../src/app/api/events/route";
import { catalogDocument } from "./openapi/catalog";
import { blogDocument } from "./openapi/blog";
import { placementsDocument } from "./openapi/placements";
import { AUTH_HEADER } from "./openapi/common";
import { deref, findOperation, listOperations, parametersOf, type OpenApiDoc } from "./openapi";
import { EVENT_CASES, FIXTURE_ORIGIN, OTHER_ORIGIN, type EventCase } from "./events";

export const ROOT = path.resolve(import.meta.dirname, "../..");
export const CONTRACTS_DIR = "docs/contracts";

export const INTERFACES = [
  { iface: "catalog", file: "catalog-feed.openapi.json", doc: catalogDocument as unknown as OpenApiDoc },
  { iface: "blog", file: "blog-api.openapi.json", doc: blogDocument as unknown as OpenApiDoc },
  { iface: "placements", file: "placements-api.openapi.json", doc: placementsDocument as unknown as OpenApiDoc },
] as const;

/** Directories whose every file the build owns (stale files there are removed on write and reported on --check). */
export const GENERATED_DIRS = ["docs/contracts/openapi", "docs/contracts/schemas", ...INTERFACES.map((i) => `docs/contracts/fixtures/${i.iface}`), "docs/contracts/fixtures/events"];

const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

// ------------------------------------------------------------------------------------------------
// Tag event schema

export const TAG_EVENT_SCHEMA_ID = "urn:overvoid:contract:tag-event:v1";

export function tagEventSchema(): Record<string, unknown> {
  const generated = z.toJSONSchema(eventV1, {
    target: "draft-2020-12",
    override: (ctx) => {
      // page_url and referrer: an http(s) URL is checked with a refinement, which JSON Schema cannot express.
      const def = (ctx.zodSchema as unknown as { _zod: { def: { type: string; checks?: Array<{ _zod: { def: { check: string } } }> } } })._zod.def;
      if (def.type === "string" && def.checks?.some((c) => c._zod.def.check === "custom")) {
        ctx.jsonSchema.description = "An http(s) URL of at most 8000 characters. The server also requires that it parses as a URL with the http: or https: scheme, which JSON Schema cannot express.";
      }
    },
  }) as Record<string, unknown>;
  const { $schema, ...rest } = generated;
  return {
    $schema,
    $id: TAG_EVENT_SCHEMA_ID,
    title: "Overvoid first-party tag event, contract v1",
    description: [
      "Generated from the zod schema eventV1 (src/measurement/contract.ts) by `pnpm contracts:build`; do not edit by hand.",
      "The tag (packages/tracking-tag) posts one event per request to an Overvoid deployment's /api/events, as text/plain JSON, from an origin listed in the deployment's OV_EVENT_ORIGINS.",
      "Rules the server applies beyond this schema: page_url and referrer must parse as http(s) URLs; page_url must be on the origin that sends the event; the body is at most 32768 bytes; without consent \"granted\", session_key and visitor are removed before storage. A malformed event is quarantined with its reason and answered 400.",
      "Test payloads and the route's own answers: docs/contracts/fixtures/events/. Verify a deployment: node docs/contracts/tools/overvoid-contract-check.mjs --interface events --base <overvoid url> --origin <allowed origin>.",
    ].join(" "),
    ...rest,
  };
}

// ------------------------------------------------------------------------------------------------
// OpenAPI example fixtures

export interface ExchangeFixture {
  interface: string;
  source: string;
  example: string;
  summary: string;
  request: { method: string; path: string; query: Record<string, string>; target: string; headers: Record<string, string>; body?: unknown };
  response: { status: number; headers: Record<string, string>; body: unknown };
}

function fillPath(doc: OpenApiDoc, template: string, method: string): string {
  const op = findOperation(doc, method, template) ?? listOperations(doc).find((o) => o.template === template);
  if (!op) return template;
  const params = parametersOf(doc, op);
  return template.replace(/\{([^}]+)\}/g, (_m, name: string) => {
    const p = params.find((x) => x.in === "path" && x.name === name);
    if (p?.example === undefined) throw new Error(`${method} ${template}: path parameter ${name} has no example`);
    return encodeURIComponent(String(p.example));
  });
}

function exchange(doc: OpenApiDoc, iface: string, source: string, name: string, ex: Record<string, any>, status: number, ctx: { method?: string; template?: string }): ExchangeFixture {
  const x = (ex["x-request"] ?? {}) as { method?: string; path?: string; query?: Record<string, string>; headers?: Record<string, string>; auth?: boolean; body?: string };
  const method = (x.method ?? ctx.method ?? "GET").toUpperCase();
  const reqPath = x.path ?? (ctx.template ? fillPath(doc, ctx.template, method) : undefined);
  if (!reqPath) throw new Error(`${source} ${name}: x-request.path is required outside an operation`);
  const query = x.query ?? {};
  const qs = new URLSearchParams(query).toString();
  let body: unknown;
  if (x.body) {
    const op = findOperation(doc, method, reqPath);
    const rb = op?.operation.requestBody ? deref(doc, op.operation.requestBody) : null;
    const bex = rb?.content?.["application/json"]?.examples?.[x.body];
    if (!bex) throw new Error(`${source} ${name}: request body example ${x.body} not found on ${method} ${reqPath}`);
    body = deref(doc, bex).value;
  }
  const headers: Record<string, string> = { ...(x.auth === false ? {} : { Authorization: AUTH_HEADER }), ...(body !== undefined ? { "Content-Type": "application/json; charset=utf-8" } : {}), ...x.headers };
  return {
    interface: iface,
    source,
    example: name,
    summary: ex.summary,
    request: { method, path: reqPath, query, target: qs ? `${reqPath}?${qs}` : reqPath, headers, ...(body !== undefined ? { body } : {}) },
    response: { status, headers: ex["x-response-headers"] ?? {}, body: ex.value },
  };
}

/** One fixture per response example: inline in operations, and once for each shared component response. */
export function exchangeFixtures(doc: OpenApiDoc, iface: string): Map<string, ExchangeFixture> {
  const out = new Map<string, ExchangeFixture>();
  const componentStatus = new Map<string, string>();
  for (const op of listOperations(doc)) {
    for (const [key, r] of Object.entries(op.operation.responses ?? {}) as Array<[string, any]>) {
      if (typeof r.$ref === "string") {
        componentStatus.set(r.$ref.split("/").pop()!, key);
        continue;
      }
      for (const [name, ex0] of Object.entries(r.content?.["application/json"]?.examples ?? {}) as Array<[string, any]>) {
        const ex = deref(doc, ex0);
        const status = ex["x-response-status"] ?? Number(key);
        if (!Number.isInteger(status)) throw new Error(`${op.operation.operationId} ${key} ${name}: x-response-status is required for a range`);
        out.set(`${op.operation.operationId}.${status}.${name}.json`, exchange(doc, iface, `${op.method} ${op.template} ${key}`, name, ex, status, { method: op.method, template: op.template }));
      }
    }
  }
  for (const [rname, r0] of Object.entries(doc.components?.responses ?? {}) as Array<[string, any]>) {
    const r = deref(doc, r0);
    for (const [name, ex0] of Object.entries(r.content?.["application/json"]?.examples ?? {}) as Array<[string, any]>) {
      const ex = deref(doc, ex0);
      const key = componentStatus.get(rname);
      const status = ex["x-response-status"] ?? (key ? Number(key) : Number.NaN);
      if (!Number.isInteger(status)) throw new Error(`components.responses.${rname} ${name}: x-response-status is required (the response is not used under a status code)`);
      out.set(`${rname}.${status}.${name}.json`, exchange(doc, iface, `#/components/responses/${rname}`, name, ex, status, {}));
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// Tag events against the real route handler

export const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const EVENTS_URL = "https://overvoid.example/api/events";
const CLOCK = new Date("2027-01-04T12:00:05.000Z");

export interface RecordedResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

/** An in-memory stand-in for the two tables the route writes (events_raw de-duplicates by event_id). */
export function memoryEventsDb() {
  const raw = new Map<string, Record<string, any>>();
  const quarantine: Array<{ origin: string; reason: string; body: string | null }> = [];
  const client = {
    async query(sql: string, params: unknown[]) {
      if (/ov\.events_quarantine/.test(sql)) {
        quarantine.push({ origin: String(params[1]), reason: String(params[2]), body: (params[3] as string | null) ?? null });
        return { rowCount: 1, rows: [] };
      }
      if (/ov\.events_raw/.test(sql)) {
        const id = String(params[0]);
        if (raw.has(id)) return { rowCount: 0, rows: [] };
        raw.set(id, params[2] as Record<string, any>);
        return { rowCount: 1, rows: [] };
      }
      throw new Error(`unexpected query: ${sql}`);
    },
  };
  const db = { tx: async (_role: string, fn: (c: unknown) => Promise<unknown>) => fn(client) } as unknown as Db;
  return { db, raw, quarantine };
}

async function record(res: Response): Promise<RecordedResponse> {
  const headers: Record<string, string> = {};
  for (const [k, v] of [...res.headers.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) headers[k] = v;
  const text = await res.text();
  let body: unknown = text === "" ? null : text;
  if (/application\/json/.test(res.headers.get("content-type") ?? "")) body = JSON.parse(text);
  return { status: res.status, headers, body };
}

const bodyOf = (c: EventCase) => (c.raw !== undefined ? c.raw : JSON.stringify(c.payload));

/** Post every case (and the extra exchanges) to the route handler; returns what it answered and what it stored. */
export async function runEventCases(opts: { userAgent?: string } = {}) {
  const mem = memoryEventsDb();
  provideMeasurementPort(async () => ({ db: mem.db, now: () => CLOCK, config: readMeasurementConfig({ OV_EVENT_ORIGINS: FIXTURE_ORIGIN }) }));
  const headers = (origin = FIXTURE_ORIGIN) => ({ origin, "content-type": "text/plain;charset=UTF-8", "user-agent": opts.userAgent ?? BROWSER_UA });
  const post = async (body: string, origin?: string) => record(await POST(new Request(EVENTS_URL, { method: "POST", body, headers: headers(origin) })));
  try {
    const cases: Array<EventCase & { response: RecordedResponse; parse: { ok: true; stripped: string[] } | { ok: false; reason: string } }> = [];
    for (const c of EVENT_CASES) {
      const response = await post(bodyOf(c));
      const p = c.raw !== undefined ? null : parseEvent(c.payload);
      const parse = p === null ? { ok: false as const, reason: "body is not JSON" } : p.ok ? { ok: true as const, stripped: p.stripped } : { ok: false as const, reason: p.reason };
      cases.push({ ...c, parse, response });
    }
    const first = EVENT_CASES[0]!;
    const duplicate = await post(bodyOf(first));
    const preflight = await record(await OPTIONS(new Request(EVENTS_URL, { method: "OPTIONS", headers: { origin: FIXTURE_ORIGIN, "access-control-request-method": "POST", "access-control-request-headers": "content-type" } })));
    const originNotAllowed = await post(bodyOf(first), OTHER_ORIGIN);
    const tooLarge = await post(JSON.stringify({ ...first.payload, padding: "x".repeat(MAX_BODY_BYTES) }));
    return { cases, duplicate, preflight, originNotAllowed, tooLarge, stored: mem.raw, quarantine: mem.quarantine };
  } finally {
    provideMeasurementPort(null);
  }
}

async function eventFiles(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const run = await runEventCases();
  const reqHeaders = { Origin: FIXTURE_ORIGIN, "Content-Type": "text/plain;charset=UTF-8" };
  for (const c of EVENT_CASES) out.set(c.file, c.raw !== undefined ? `${c.raw}\n` : json(c.payload));
  const first = run.cases[0]!;
  out.set(
    "receipt.sample.json",
    json({
      description: "What Overvoid's /api/events route answers when it stores an event (recorded from the route handler by pnpm contracts:build). The receipt is the 204 status with X-Overvoid-Receipt: stored; the same event again answers X-Overvoid-Receipt: duplicate. X-Overvoid-Filter is none for a browser; requests from scripts and robots are stored with a filter (the checker's own requests answer bot) and are left out of visits.",
      request: { method: "POST", path: "/api/events", headers: { ...reqHeaders, "User-Agent": BROWSER_UA }, body: first.payload },
      response: first.response,
      duplicate: run.duplicate,
    }),
  );
  out.set(
    "expected.json",
    json({
      description: "Every test payload in this directory, posted to Overvoid's /api/events from the origin https://legiit.com with a browser user agent, and what the route answered (recorded from the route handler by pnpm contracts:build). parse is what the event contract makes of the payload; stripped lists identifiers removed before storage because consent was not granted.",
      endpoint: "/api/events",
      request: { method: "POST", headers: reqHeaders },
      cases: run.cases.map((c) => ({ file: c.file, summary: c.summary, expect: c.expect, ...(c.keepOrigin ? { keepOrigin: true } : {}), ...(c.raw !== undefined ? { raw: c.raw } : { payload: c.payload }), parse: c.parse, response: c.response })),
      exchanges: {
        duplicate: { summary: "page-view.json sent again: stored once", request: { file: first.file }, response: run.duplicate },
        preflight: { summary: "CORS preflight from an allowed origin", request: { method: "OPTIONS", headers: { Origin: FIXTURE_ORIGIN, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" } }, response: run.preflight },
        originNotAllowed: { summary: "page-view.json from an origin the deployment does not list: refused, nothing stored", request: { file: first.file, headers: { Origin: OTHER_ORIGIN } }, response: run.originNotAllowed },
        tooLarge: { summary: `A body over ${MAX_BODY_BYTES} bytes: refused`, request: { bytes: MAX_BODY_BYTES + 1 }, response: run.tooLarge },
      },
    }),
  );
  return out;
}

// ------------------------------------------------------------------------------------------------

/** Every generated file (repository-relative path -> content). */
export async function buildContracts(): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const i of INTERFACES) {
    files.set(`${CONTRACTS_DIR}/openapi/${i.file}`, json(i.doc));
    for (const [name, fx] of exchangeFixtures(i.doc, i.iface)) files.set(`${CONTRACTS_DIR}/fixtures/${i.iface}/${name}`, json(fx));
  }
  files.set(`${CONTRACTS_DIR}/schemas/tag-event-v1.schema.json`, json(tagEventSchema()));
  for (const [name, content] of await eventFiles()) files.set(`${CONTRACTS_DIR}/fixtures/events/${name}`, content);
  return files;
}

/** Differences between a build and the files on disk: changed or missing files, and stale files in generated dirs. */
export function driftOf(files: Map<string, string>, root = ROOT): string[] {
  const problems: string[] = [];
  for (const [rel, content] of files) {
    const abs = path.join(root, rel);
    if (!existsSync(abs)) problems.push(`missing: ${rel}`);
    else if (readFileSync(abs, "utf8") !== content) problems.push(`out of date: ${rel}`);
  }
  for (const dir of GENERATED_DIRS) {
    const abs = path.join(root, dir);
    if (!existsSync(abs)) continue;
    for (const f of readdirSync(abs)) if (!files.has(`${dir}/${f}`)) problems.push(`stale: ${dir}/${f}`);
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const files = await buildContracts();
  if (process.argv.includes("--check")) {
    const problems = driftOf(files);
    if (problems.length) {
      for (const p of problems) console.error(p);
      console.error(`${problems.length} contract file(s) differ from the source: run pnpm contracts:build`);
      process.exit(1);
    }
    console.log(`${files.size} contract files match their sources`);
  } else {
    for (const dir of GENERATED_DIRS) {
      const abs = path.join(ROOT, dir);
      if (!existsSync(abs)) continue;
      for (const f of readdirSync(abs)) if (!files.has(`${dir}/${f}`)) rmSync(path.join(abs, f));
    }
    for (const [rel, content] of files) {
      mkdirSync(path.dirname(path.join(ROOT, rel)), { recursive: true });
      writeFileSync(path.join(ROOT, rel), content);
    }
    console.log(`wrote ${files.size} contract files under ${CONTRACTS_DIR}/`);
  }
  // The route's imports open nothing, but end explicitly in case a dependency keeps a handle.
  process.exit(0);
}
