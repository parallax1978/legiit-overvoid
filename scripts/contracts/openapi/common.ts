/**
 * Building blocks for Overvoid's OpenAPI documents. The documents are written here in TypeScript (so the shared
 * pieces are written once) and emitted as JSON by `pnpm contracts:build` into docs/contracts/openapi/.
 *
 * Example extensions (OpenAPI allows `x-` fields on Example Objects); the build turns each response example into a
 * request/response fixture under docs/contracts/fixtures/<interface>/:
 * - `x-request`: the request that produces this response: `method` and `path` (defaults: the operation's, with path
 *   parameters filled from their `example`), `query`, `headers`, `auth` (false: no Authorization header) and `body`
 *   (the name of the operation's request body example).
 * - `x-response-headers`: the response headers the example carries.
 * - `x-response-status`: the concrete status for a range key such as `5XX`.
 *
 * Request body examples that break the schema on purpose (to show an error response) carry `x-invalid` with the reason.
 */

export const OPENAPI_VERSION = "3.1.1";

export interface RequestSpec {
  method?: string;
  path?: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  /** false: the request carries no Authorization header. */
  auth?: boolean;
  /** Name of the request body example sent. */
  body?: string;
}

export interface ExampleSpec {
  summary: string;
  description?: string;
  value: unknown;
  request?: RequestSpec;
  headers?: Record<string, string>;
  status?: number;
}

export function example(e: ExampleSpec): Record<string, unknown> {
  return {
    summary: e.summary,
    ...(e.description ? { description: e.description } : {}),
    value: e.value,
    ...(e.request ? { "x-request": e.request } : {}),
    ...(e.headers ? { "x-response-headers": e.headers } : {}),
    ...(e.status ? { "x-response-status": e.status } : {}),
  };
}

export const ref = (kind: "schemas" | "responses" | "parameters" | "headers" | "examples" | "requestBodies", name: string) => ({ $ref: `#/components/${kind}/${name}` });
export const schemaRef = (name: string) => ref("schemas", name);

/** A JSON response with its schema and named examples. */
export function jsonResponse(description: string, schema: unknown, examples: Record<string, Record<string, unknown>>, headers?: Record<string, unknown>): Record<string, unknown> {
  return { description, ...(headers ? { headers } : {}), content: { "application/json": { schema, examples } } };
}

/** A JSON request body with its schema and named examples. */
export function jsonBody(description: string, schema: unknown, examples: Record<string, Record<string, unknown>>): Record<string, unknown> {
  return { required: true, description, content: { "application/json": { schema, examples } } };
}

/** A JSON Schema conditional: `if` the data matches `condition`, `then` applies, otherwise `otherwise` (when given). */
export function when(condition: unknown, then: unknown, otherwise?: unknown): Record<string, unknown> {
  // `then` here is the JSON Schema keyword in a plain data object that is never awaited.
  // oxlint-disable-next-line unicorn/no-thenable
  return { if: condition, then, ...(otherwise === undefined ? {} : { else: otherwise }) };
}

/** Error body narrowed to some codes (null: any code), with optional extra required fields. */
export function errorWith(codes: string[] | null, extra: { properties?: Record<string, unknown>; required?: string[]; allOf?: unknown[] } = {}): Record<string, unknown> {
  const inner: Record<string, unknown> = { type: "object", properties: { ...(codes ? { code: { enum: codes } } : {}), ...extra.properties } };
  if (extra.required?.length) inner.required = extra.required;
  if (extra.allOf?.length) inner.allOf = extra.allOf;
  return { allOf: [schemaRef("Error"), { type: "object", properties: { error: inner } }] };
}

export const errorValue = (code: string, message: string, extra: Record<string, unknown> = {}) => ({ error: { code, message, ...extra } });

/** The common error shape of every Legiit interface Overvoid defines. */
export const ERROR_SCHEMA = {
  type: "object",
  description: "Every error has this shape, with an HTTP status that matches. The prose contract's examples carry `message`; its shorthand for some errors shows `code` alone, so only `code` is required here.",
  required: ["error"],
  properties: {
    error: {
      type: "object",
      required: ["code"],
      properties: {
        code: { type: "string", description: "Machine-readable error code from the contract's error table." },
        message: { type: "string", description: "Human-readable explanation." },
      },
    },
  },
};

/** RFC 3339 time in UTC ("Times are RFC 3339 in UTC"). */
export const TIMESTAMP_SCHEMA = { type: "string", format: "date-time", pattern: "(?:[Zz]|[+-]00:00)$", description: "RFC 3339 date-time in UTC." };

export const HEADERS = {
  retryAfter: { description: "Seconds to wait before the next request.", required: true, schema: { type: "string", pattern: "^[0-9]+$" } },
  wwwAuthenticate: (realm: string) => ({ description: `Bearer challenge for realm \`${realm}\`.`, required: true, schema: { type: "string", pattern: `^Bearer realm="${realm}"(?:,.*)?$` } }),
};

export const AUTH_HEADER = "Bearer <token>";

/** The `info.description` opening shared by every document. */
export function proposedIntro(o: { prose: string; source: string; iface: string; base: string; tokenNote: string }): string {
  return [
    "**Proposed by Overvoid. This interface does not exist on Legiit today.** Every path is marked `x-status: proposed`. Legiit's developers implement it; until their implementation passes the checker below, Overvoid treats the operations that use it as unverified.",
    "",
    `Source of truth: the prose contract \`${o.prose}\`. This document is generated from \`${o.source}\` by \`pnpm contracts:build\` and states nothing the prose does not. Where the prose is silent (for example rate-limit numbers or a maximum page size, which Legiit chooses), this document is silent too.`,
    "",
    "Conventions: fields shown in the prose contract's examples and field tables are required; `null` is allowed only where the prose allows it; servers may add fields unless the prose says unknown fields are refused. Transport is HTTPS only; bodies are JSON (`Content-Type: application/json; charset=utf-8`); times are RFC 3339 in UTC.",
    "",
    "Rate limits: Legiit chooses them and must answer `429` with `Retry-After` (seconds) so that Overvoid waits exactly as long as asked.",
    "",
    `Authentication: \`Authorization: Bearer <token>\` on every request. ${o.tokenNote}`,
    "",
    "Validation:",
    `- Fixtures (one file per example exchange, request and expected response): \`docs/contracts/fixtures/${o.iface}/\`.`,
    `- Read-only checker, Node 18 or later and nothing else: \`OV_CONTRACT_TOKEN=<token> node docs/contracts/tools/overvoid-contract-check.mjs --interface ${o.iface} --base ${o.base}\`. It prints one PASS or FAIL line per check and exits 0 when every check passes, 1 when any fails, 2 on a usage error. The token is read from the environment and never printed.`,
    "- In Overvoid's repository: `pnpm contracts:build --check` (this document matches its source), `pnpm vitest run --project unit tests/unit/contracts` (examples validate, emulator and connector agree).",
  ].join("\n");
}
