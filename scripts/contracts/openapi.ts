/**
 * Small OpenAPI 3.1 toolkit for Overvoid's machine-readable contracts (docs/contracts/openapi/*.openapi.json): JSON
 * pointer resolution, a structural check of a document, path matching, and validation of bodies and headers against
 * the document's schemas with Ajv (JSON Schema 2020-12, the dialect OpenAPI 3.1 uses).
 *
 * Used by the contract tests, the build script and the standalone checker (scripts/contract-check.ts), so it must stay
 * free of imports from src/: the checker is bundled for Legiit's developers with nothing else.
 */
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import addFormatsImport from "ajv-formats";

// ajv-formats is CommonJS; depending on the loader its default export arrives wrapped once more.
const addFormats = ((addFormatsImport as unknown as { default?: unknown }).default ?? addFormatsImport) as (ajv: Ajv2020) => Ajv2020;

export type OpenApiDoc = {
  openapi: string;
  info: { title: string; version: string; description?: string };
  servers?: Array<{ url: string; description?: string }>;
  paths: Record<string, Record<string, any>>;
  components?: Record<string, Record<string, any>>;
  [k: string]: unknown;
};

export const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);

/** Resolve a local JSON pointer ("#/components/schemas/Post") inside the document; undefined when it does not resolve. */
export function resolvePointer(doc: unknown, ref: string): unknown {
  if (!ref.startsWith("#")) return undefined;
  const parts = ref
    .slice(1)
    .split("/")
    .slice(1)
    .map((p) => decodeURIComponent(p).replace(/~1/g, "/").replace(/~0/g, "~"));
  let cur: unknown = doc;
  for (const p of parts) {
    if (Array.isArray(cur) && /^\d+$/.test(p)) cur = cur[Number(p)];
    else if (isObj(cur) && Object.hasOwn(cur, p)) cur = cur[p];
    else return undefined;
  }
  return cur;
}

/** Follow `$ref` (responses, parameters, examples, headers, request bodies) until a concrete object is reached. */
export function deref<T = any>(doc: unknown, obj: T): T {
  let cur: any = obj;
  for (let i = 0; i < 20 && isObj(cur) && typeof cur.$ref === "string"; i++) {
    const next = resolvePointer(doc, cur.$ref);
    if (next === undefined) throw new Error(`unresolved $ref ${cur.$ref}`);
    cur = next;
  }
  return cur as T;
}

/** Every `$ref` in the document with its location. */
export function collectRefs(doc: unknown): Array<{ at: string; ref: string }> {
  const out: Array<{ at: string; ref: string }> = [];
  const walk = (v: unknown, at: string) => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${at}/${i}`));
    else if (isObj(v)) {
      for (const [k, x] of Object.entries(v)) {
        if (k === "$ref" && typeof x === "string") out.push({ at, ref: x });
        else walk(x, `${at}/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`);
      }
    }
  };
  walk(doc, "#");
  return out;
}

export interface OperationRef {
  template: string;
  method: string;
  operation: Record<string, any>;
  pathItem: Record<string, any>;
}

export function listOperations(doc: OpenApiDoc): OperationRef[] {
  const out: OperationRef[] = [];
  for (const [template, item] of Object.entries(doc.paths ?? {})) {
    for (const m of HTTP_METHODS) if (isObj(item[m])) out.push({ template, method: m.toUpperCase(), operation: item[m], pathItem: item });
  }
  return out;
}

const templateRegex = (template: string) => new RegExp(`^${template.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{[^/}]+\}/g, "[^/]+")}$`);

/** The operation a concrete request path (relative to the server URL) and method belong to. */
export function findOperation(doc: OpenApiDoc, method: string, path: string): OperationRef | null {
  const p = path.split("?")[0]!.replace(/\/+$/, "") || "/";
  const ops = listOperations(doc).filter((o) => o.method === method.toUpperCase());
  // Literal templates win over templated ones (/posts before /posts/{id}).
  return ops.find((o) => o.template === p) ?? ops.find((o) => templateRegex(o.template).test(p)) ?? null;
}

/** Parameters of an operation (path item and operation level), dereferenced. */
export function parametersOf(doc: OpenApiDoc, op: OperationRef): Array<Record<string, any>> {
  const all = [...(op.pathItem.parameters ?? []), ...(op.operation.parameters ?? [])].map((p) => deref(doc, p));
  const byKey = new Map<string, Record<string, any>>();
  for (const p of all) byKey.set(`${p.in}:${String(p.name).toLowerCase()}`, p);
  return [...byKey.values()];
}

/** The response object for a status: exact code, then the range ("4XX"), then "default". */
export function responseFor(doc: OpenApiDoc, op: OperationRef, status: number): { key: string; response: Record<string, any> } | null {
  const r = op.operation.responses ?? {};
  for (const key of [String(status), `${String(status)[0]}XX`, "default"]) if (r[key]) return { key, response: deref(doc, r[key]) };
  return null;
}

// ------------------------------------------------------------------------------------------------
// Schema validation

export interface Validator {
  doc: OpenApiDoc;
  /** Validate data against a schema taken from the document (it may use $ref into components.schemas). */
  validate(schema: unknown, data: unknown): string[];
}

/**
 * Ajv over the document's component schemas. `#/components/schemas/X` references are rewritten to an absolute URI so
 * a schema found anywhere in the document compiles on its own. Strict mode is on: an unknown keyword or format in a
 * schema is an error, which catches OpenAPI 3.0 leftovers such as `nullable`.
 */
export function createValidator(doc: OpenApiDoc): Validator {
  const base = `urn:overvoid:contract:${(doc.info?.title ?? "doc").toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true, validateFormats: true });
  addFormats(ajv);
  const rewrite = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(rewrite);
    if (!isObj(v)) return v;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      out[k] = k === "$ref" && typeof x === "string" && x.startsWith("#/components/schemas/") ? `${base}#/$defs/${x.slice("#/components/schemas/".length)}` : rewrite(x);
    }
    return out;
  };
  ajv.addSchema({ $id: base, $defs: rewrite(doc.components?.schemas ?? {}) as Record<string, unknown> });
  const cache = new WeakMap<object, ValidateFunction>();
  return {
    doc,
    validate(schema, data) {
      if (!isObj(schema)) return ["no schema"];
      let fn = cache.get(schema);
      if (!fn) {
        fn = ajv.compile(rewrite(schema) as Record<string, unknown>);
        cache.set(schema, fn);
      }
      if (fn(data)) return [];
      return (fn.errors ?? []).map((e) => `${e.instancePath || "(body)"} ${e.message ?? "is invalid"}${e.params && "allowedValues" in e.params ? ` (${(e.params.allowedValues as unknown[]).join(", ")})` : ""}${e.params && "additionalProperty" in e.params ? ` (${String(e.params.additionalProperty)})` : ""}`);
    },
  };
}

/** Header values are strings; a header schema of type integer accepts a string of digits. */
function headerValue(schema: Record<string, any>, raw: string): unknown {
  if ((schema.type === "integer" || schema.type === "number") && /^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  return raw;
}

export interface HttpExchange {
  method: string;
  /** Path relative to the server URL, with or without a query string. */
  path: string;
  status: number;
  headers: Headers | Record<string, string>;
  /** Parsed JSON body (undefined when there is none). */
  body: unknown;
}

const headerGet = (h: Headers | Record<string, string>, name: string): string | null => {
  if (h instanceof Headers) return h.get(name);
  const k = Object.keys(h).find((x) => x.toLowerCase() === name.toLowerCase());
  return k === undefined ? null : h[k]!;
};

/**
 * Validate a response against the document: an operation exists for the method and path, the status is documented,
 * required response headers are present and match their schemas, and the JSON body matches the response schema.
 * Returns the problems found (empty when the response conforms).
 */
export function validateResponse(v: Validator, x: HttpExchange): string[] {
  const doc = v.doc;
  const op = findOperation(doc, x.method, x.path);
  if (!op) return [`no ${x.method} operation for ${x.path.split("?")[0]} in the contract`];
  const found = responseFor(doc, op, x.status);
  if (!found) return [`status ${x.status} is not documented for ${x.method} ${op.template}`];
  const problems: string[] = [];
  for (const [name, h0] of Object.entries(found.response.headers ?? {})) {
    const h = deref(doc, h0) as Record<string, any>;
    const raw = headerGet(x.headers, name);
    if (raw === null) {
      if (h.required) problems.push(`header ${name} is required`);
      continue;
    }
    if (h.schema) for (const p of v.validate(h.schema, headerValue(h.schema, raw))) problems.push(`header ${name}: ${p.replace(/^\(body\) /, "")}`);
  }
  const content = found.response.content as Record<string, any> | undefined;
  if (content) {
    const media = content["application/json"];
    if (media?.schema) {
      if (x.body === undefined) problems.push("a JSON body is required");
      else for (const p of v.validate(media.schema, x.body)) problems.push(`body ${p}`);
    }
  }
  return problems;
}

/** Validate a request body against the operation's request body schema. */
export function validateRequestBody(v: Validator, method: string, path: string, body: unknown): string[] {
  const op = findOperation(v.doc, method, path);
  if (!op) return [`no ${method} operation for ${path}`];
  const rb = op.operation.requestBody ? deref(v.doc, op.operation.requestBody) : null;
  const schema = rb?.content?.["application/json"]?.schema;
  if (!schema) return body === undefined ? [] : ["the operation takes no request body"];
  return v.validate(schema, body).map((p) => `request ${p}`);
}

// ------------------------------------------------------------------------------------------------
// Structure

/**
 * Structural check of an OpenAPI 3.1 document: version, info, paths, operations with responses, unique operation ids,
 * declared path parameters, resolvable references and Overvoid's `x-status` marker on every path.
 */
export function structuralProblems(doc: unknown): string[] {
  const p: string[] = [];
  if (!isObj(doc)) return ["the document is not a JSON object"];
  if (typeof doc.openapi !== "string" || !/^3\.1\.\d+$/.test(doc.openapi)) p.push(`openapi must be 3.1.x (got ${String(doc.openapi)})`);
  if (!isObj(doc.info) || typeof doc.info.title !== "string" || typeof doc.info.version !== "string") p.push("info.title and info.version are required strings");
  if (!isObj(doc.paths) || !Object.keys(doc.paths).length) p.push("paths must be a non-empty object");
  for (const { at, ref } of collectRefs(doc)) if (resolvePointer(doc, ref) === undefined) p.push(`${at}: $ref ${ref} does not resolve`);
  const ids = new Set<string>();
  for (const [template, item] of Object.entries((doc.paths ?? {}) as Record<string, any>)) {
    if (!template.startsWith("/")) p.push(`path ${template} must start with /`);
    if (item["x-status"] !== "proposed") p.push(`path ${template} must carry x-status: proposed`);
    const names = [...template.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!);
    for (const m of HTTP_METHODS) {
      const op = item[m];
      if (!isObj(op)) continue;
      const where = `${m.toUpperCase()} ${template}`;
      if (typeof op.operationId !== "string") p.push(`${where}: operationId is required`);
      else if (ids.has(op.operationId)) p.push(`${where}: duplicate operationId ${op.operationId}`);
      else ids.add(op.operationId);
      if (!isObj(op.responses) || !Object.keys(op.responses).length) p.push(`${where}: responses are required`);
      for (const k of Object.keys(op.responses ?? {})) if (!/^(?:[1-5](?:\d\d|XX)|default)$/.test(k)) p.push(`${where}: response key ${k} is not a status code`);
      let params: Array<Record<string, any>> = [];
      try {
        params = parametersOf(doc as OpenApiDoc, { template, method: m.toUpperCase(), operation: op, pathItem: item });
      } catch (e) {
        p.push(`${where}: ${(e as Error).message}`);
      }
      for (const n of names) if (!params.some((x) => x.in === "path" && x.name === n && x.required === true)) p.push(`${where}: path parameter ${n} must be declared with required: true`);
      for (const x of params) {
        if (!["query", "header", "path", "cookie"].includes(x.in)) p.push(`${where}: parameter ${x.name} has an invalid "in"`);
        if (!x.schema && !x.content) p.push(`${where}: parameter ${x.name} needs a schema`);
      }
    }
  }
  return p;
}
