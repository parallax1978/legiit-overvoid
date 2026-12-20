/**
 * The contract checker's logic (CLI: scripts/contract-check.ts; bundle: docs/contracts/tools/overvoid-contract-check.mjs).
 *
 * For Legiit's interfaces (catalog, blog, placements) it sends only GET requests the prose contracts define, never a
 * write, and validates each answer (status, the headers the contract requires, body) against the OpenAPI document,
 * plus the rules a schema cannot state (ordering, incremental reads, ETag equal to the revision, newest-first
 * revisions). For an Overvoid deployment's /api/events it posts the tag event test payloads from an allowed origin and
 * checks each receipt, so Legiit's developers can see that Overvoid accepts their events.
 *
 * Nothing here imports src/: the documents and payloads are the committed JSON files, embedded when bundled.
 */
import { randomUUID } from "node:crypto";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsImport from "ajv-formats";
import catalogDoc from "../../docs/contracts/openapi/catalog-feed.openapi.json" with { type: "json" };
import blogDoc from "../../docs/contracts/openapi/blog-api.openapi.json" with { type: "json" };
import placementsDoc from "../../docs/contracts/openapi/placements-api.openapi.json" with { type: "json" };
import tagEventSchema from "../../docs/contracts/schemas/tag-event-v1.schema.json" with { type: "json" };
import eventsExpected from "../../docs/contracts/fixtures/events/expected.json" with { type: "json" };
import { createValidator, deref, validateResponse, type OpenApiDoc, type Validator } from "./openapi";

const addFormats = ((addFormatsImport as unknown as { default?: unknown }).default ?? addFormatsImport) as (ajv: Ajv2020) => Ajv2020;

export const DOCUMENTS = {
  catalog: { file: "docs/contracts/openapi/catalog-feed.openapi.json", doc: catalogDoc as unknown as OpenApiDoc },
  blog: { file: "docs/contracts/openapi/blog-api.openapi.json", doc: blogDoc as unknown as OpenApiDoc },
  placements: { file: "docs/contracts/openapi/placements-api.openapi.json", doc: placementsDoc as unknown as OpenApiDoc },
} as const;
export const TAG_EVENT_SCHEMA = tagEventSchema as Record<string, unknown>;
export const EVENTS_EXPECTED = eventsExpected as unknown as {
  cases: Array<{ file: string; summary: string; expect: "stored" | "stored_identifiers_stripped" | "quarantined"; payload?: Record<string, unknown>; raw?: string; keepOrigin?: boolean; response: { status: number; body: unknown } }>;
};

export type Iface = "catalog" | "blog" | "placements" | "events";
export const IFACES: Iface[] = ["catalog", "blog", "placements", "events"];

export const USER_AGENT = "OvervoidContractCheck/1.0 (read-only contract test bot)";
/** A reference in Overvoid's format ("ov-" and 40 hex characters) that no real object carries. */
export const NO_REF = "ov-0000000000000000000000000000000000000000";
export const OTHER_ORIGIN = "https://other-origin.invalid";
const MISSING = "overvoid-contract-check-missing";

export interface CheckOptions {
  iface: Iface;
  /** Base URL of the interface (Legiit's base URL, or the Overvoid deployment for events). */
  base: string;
  /** Bearer token for Legiit's interfaces; never printed. */
  token?: string | null;
  /** Events: an origin the deployment lists in OV_EVENT_ORIGINS. */
  origin?: string | null;
  /** Catalog: most pages of GET /services to follow (default 3). */
  pages?: number;
  postId?: string | null;
  postUrl?: string | null;
  campaignId?: string | null;
  placementId?: string | null;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** A 429 asking to wait up to this many seconds is waited out once (default 60). */
  maxRetryAfterSeconds?: number;
  now?: () => Date;
  uuid?: () => string;
}

export interface CheckLine {
  ok: boolean;
  label: string;
  detail: string;
}

interface Reply {
  status: number;
  headers: Headers;
  text: string;
  body: unknown;
  jsonError: string | null;
}

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const short = (s: string, n = 48) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A label for a request target that stays readable (long cursors are cut). */
const labelOf = (method: string, target: string) => `${method} ${target.replace(/(cursor=)([^&]{12})[^&]*/, "$1$2…")}`;

function mediaTypeProblems(r: Reply): string[] {
  const ct = r.headers.get("content-type");
  if (!ct) return ["no Content-Type (expected application/json; charset=utf-8)"];
  const [type, ...params] = ct.split(";").map((s) => s.trim().toLowerCase());
  if (type !== "application/json") return [`Content-Type is ${ct} (expected application/json; charset=utf-8)`];
  const charset = params.find((p) => p.startsWith("charset="));
  if (charset && charset.replace(/^charset=/, "").replace(/"/g, "") !== "utf-8") return [`Content-Type charset is not utf-8 (${ct})`];
  return [];
}

class Run {
  lines: CheckLine[] = [];
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  constructor(readonly o: CheckOptions) {
    this.fetchFn = o.fetch ?? fetch;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Remove the token from anything printed. */
  clean(s: string): string {
    const t = this.o.token;
    return t && t.length >= 4 ? s.split(t).join("<token>") : s;
  }

  add(ok: boolean, label: string, detail: string) {
    this.lines.push({ ok, label: this.clean(label), detail: this.clean(detail) });
  }

  url(target: string): string {
    return `${this.o.base.replace(/\/+$/, "")}${target}`;
  }

  async send(method: string, target: string, init: { auth?: boolean; headers?: Record<string, string>; body?: string } = {}): Promise<Reply | { error: string }> {
    if (this.o.iface !== "events" && method !== "GET") throw new Error(`the checker is read-only for Legiit's interfaces (refused ${method})`);
    const headers: Record<string, string> = { accept: "application/json", "user-agent": USER_AGENT, ...init.headers };
    if (init.auth !== false && this.o.token) headers.authorization = `Bearer ${this.o.token}`;
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.fetchFn(this.url(target), { method, headers, body: init.body, redirect: "manual", signal: AbortSignal.timeout(30_000) });
      } catch (e) {
        return { error: `request failed: ${(e as Error)?.message ?? String(e)}` };
      }
      const text = await res.text();
      let body: unknown;
      let jsonError: string | null = null;
      if (text !== "") {
        try {
          body = JSON.parse(text);
        } catch (e) {
          jsonError = (e as Error).message;
        }
      }
      const reply: Reply = { status: res.status, headers: res.headers, text, body, jsonError };
      const wait = Number(res.headers.get("retry-after"));
      if (res.status === 429 && attempt === 0 && Number.isFinite(wait) && wait >= 0 && wait <= (this.o.maxRetryAfterSeconds ?? 60)) {
        this.add(true, labelOf(method, target), `429 rate_limited with Retry-After ${wait}: waiting as asked, then retrying once`);
        await this.sleep(wait * 1000);
        continue;
      }
      return reply;
    }
  }

  /**
   * One check of a Legiit interface: send a GET, expect a status, validate against the OpenAPI document (or a named
   * component response for routes outside it), then run `extra` on the body. Returns the reply when it conformed.
   */
  async expect(v: Validator, target: string, status: number, what: string, opts: { auth?: boolean; component?: string; extra?: (body: any, r: Reply) => string[] } = {}): Promise<Reply | null> {
    const label = labelOf("GET", target);
    const r = await this.send("GET", target, { auth: opts.auth });
    if ("error" in r) {
      this.add(false, label, r.error);
      return null;
    }
    const problems: string[] = [];
    if (r.status !== status) {
      const code = isObj(r.body) && isObj(r.body.error) ? ` (${String(r.body.error.code)})` : "";
      problems.push(`expected ${status}, got ${r.status}${code}${r.status === 403 ? ": the token lacks the scope this read needs" : ""}`);
    }
    problems.push(...mediaTypeProblems(r));
    if (r.jsonError) problems.push(`body is not JSON (${r.jsonError})`);
    else if (r.status === status) {
      if (opts.component) {
        const resp = deref(v.doc, { $ref: `#/components/responses/${opts.component}` }) as Record<string, any>;
        problems.push(...v.validate(resp.content["application/json"].schema, r.body).map((p) => `body ${p}`));
      } else {
        problems.push(...validateResponse(v, { method: "GET", path: target, status: r.status, headers: r.headers, body: r.body }));
      }
      if (!problems.length && opts.extra) problems.push(...opts.extra(r.body, r));
    }
    this.add(!problems.length, label, problems.length ? problems.slice(0, 6).join("; ") : `${r.status}: ${what}`);
    return problems.length ? null : r;
  }
}

const enc = encodeURIComponent;
const errorCodeIs = (code: string) => (b: any) => (b?.error?.code === code ? [] : [`error.code is ${String(b?.error?.code)} (expected ${code})`]);

// ------------------------------------------------------------------------------------------------
// Catalog

async function checkCatalog(run: Run) {
  const v = createValidator(DOCUMENTS.catalog.doc);
  await run.expect(v, "/programme", 401, "refused without a token, with the Bearer challenge for realm legiit-catalog", { auth: false });
  await run.expect(v, "/programme", 200, "programme terms match the Programme schema");

  const max = Math.max(1, run.o.pages ?? 3);
  let cursor: string | null = null;
  let lastAt = Number.NEGATIVE_INFINITY;
  let firstServerTime: string | null = null;
  let seen = 0;
  let page = 0;
  let done = false;
  for (; page < max; page++) {
    const target = cursor ? `/services?cursor=${enc(cursor)}` : "/services";
    const r = await run.expect(v, target, 200, "", {
      extra: (b) => {
        const p: string[] = [];
        for (const s of b.services) {
          const at = Date.parse(s.updatedAt);
          if (at < lastAt) p.push(`records are not ordered by updatedAt (${s.id} at ${s.updatedAt} comes after a later record)`);
          lastAt = Math.max(lastAt, at);
        }
        return p;
      },
    });
    if (!r) {
      // The failure is reported; the checks that do not depend on this pass still run.
      done = true;
      break;
    }
    const body = r.body as { services: unknown[]; nextCursor: string | null; serverTime: string };
    firstServerTime ??= body.serverTime;
    seen += body.services.length;
    const line = run.lines.at(-1)!;
    line.detail = `200: page ${page + 1} of the pass, ${body.services.length} record(s), ordered by updatedAt; ${body.nextCursor === null ? "nextCursor null: the pass is complete" : "nextCursor given"}`;
    cursor = body.nextCursor;
    if (cursor === null) {
      done = true;
      break;
    }
  }
  if (!done) run.add(true, "GET /services (paging)", `stopped after ${max} page(s) and ${seen} record(s) with the pass still open (use --pages to read more)`);

  if (firstServerTime) {
    const since = firstServerTime;
    await run.expect(v, `/services?updatedSince=${enc(since)}`, 200, `incremental read: every record's updatedAt is strictly later than ${since}`, {
      extra: (b) => b.services.filter((s: any) => !(Date.parse(s.updatedAt) > Date.parse(since))).map((s: any) => `${s.id} has updatedAt ${s.updatedAt}, not later than updatedSince`),
    });
  }
  await run.expect(v, "/services?limit=1", 200, "limit=1 gives at most one record", { extra: (b) => (b.services.length <= 1 ? [] : [`${b.services.length} records for limit=1`]) });
  await run.expect(v, "/services?limit=0", 400, "limit=0 is invalid_request", { extra: errorCodeIs("invalid_request") });
  await run.expect(v, "/services?updatedSince=not-a-time", 400, "a malformed updatedSince is invalid_request", { extra: errorCodeIs("invalid_request") });
  await run.expect(v, `/services?cursor=${MISSING}`, 400, "an unknown cursor is invalid_cursor", { extra: errorCodeIs("invalid_cursor") });
  await run.expect(v, `/${MISSING}`, 404, "an unknown route is not_found", { component: "NotFound", extra: errorCodeIs("not_found") });
}

// ------------------------------------------------------------------------------------------------
// Blog

async function checkBlog(run: Run) {
  const v = createValidator(DOCUMENTS.blog.doc);
  await run.expect(v, `/posts?externalRef=${NO_REF}`, 401, "refused without a token, with the Bearer challenge for realm legiit-blog", { auth: false });
  const none = (b: any) => (b.posts.length === 0 ? [] : [`${b.posts.length} post(s) for a reference no post carries`]);
  await run.expect(v, `/posts?externalRef=${NO_REF}`, 200, "lookup by an unknown externalRef finds no post", { extra: none });
  await run.expect(v, `/posts?url=${enc(`https://legiit.com/blog/${MISSING}`)}`, 200, "lookup by an unknown URL finds no post", { extra: none });
  await run.expect(v, "/posts", 400, "a lookup without externalRef or url is invalid_request", { extra: errorCodeIs("invalid_request") });
  await run.expect(v, `/posts/${MISSING}`, 404, "an unknown post is not_found", { extra: errorCodeIs("not_found") });
  await run.expect(v, `/posts/${MISSING}/revisions`, 404, "revisions of an unknown post are not_found", { extra: errorCodeIs("not_found") });

  let id = run.o.postId ?? null;
  if (run.o.postUrl) {
    const r = await run.expect(v, `/posts?url=${enc(run.o.postUrl)}`, 200, "lookup by the given public URL finds the post", { extra: (b) => (b.posts.length === 1 ? [] : [`${b.posts.length} posts for ${run.o.postUrl}`]) });
    id ??= r ? (r.body as any).posts[0].id : null;
  }
  if (!id) {
    run.add(true, "GET /posts/{id}", "skipped: pass --post-id or --post-url to read an existing post, its revisions and its lookups");
    return;
  }
  const got = await run.expect(v, `/posts/${enc(id)}`, 200, "the post matches the schema, ETag equals its revision", {
    extra: (b, r) => {
      const p: string[] = [];
      const etag = r.headers.get("etag");
      if (etag !== `"${b.post.revision}"`) p.push(`ETag is ${etag ?? "missing"}, expected "${b.post.revision}"`);
      if (b.post.id !== id) p.push(`post.id is ${b.post.id}, expected ${id}`);
      if (b.post.url !== null && !String(b.post.url).replace(/\/+$/, "").endsWith(`/blog/${b.post.slug}`)) p.push(`url ${b.post.url} does not end with /blog/${b.post.slug}`);
      return p;
    },
  });
  if (!got) return;
  const post = (got.body as any).post as { id: string; url: string | null; revision: string; externalRef?: string | null };
  await run.expect(v, `/posts/${enc(id)}/revisions`, 200, "revisions newest first, the newest is the current revision", {
    extra: (b) => {
      const p: string[] = [];
      if (b.revisions[0]?.revision !== post.revision) p.push(`the newest revision is ${b.revisions[0]?.revision}, the post is at ${post.revision}`);
      for (let i = 1; i < b.revisions.length; i++) if (Date.parse(b.revisions[i].createdAt) > Date.parse(b.revisions[i - 1].createdAt)) p.push(`revisions are not newest first at index ${i}`);
      return p;
    },
  });
  const same = (b: any) => (b.posts.length === 1 && b.posts[0].id === post.id ? [] : [`expected exactly post ${post.id}, got ${b.posts.map((x: any) => x.id).join(", ") || "none"}`]);
  if (post.url) {
    await run.expect(v, `/posts?url=${enc(post.url)}`, 200, "lookup by the post's public URL finds it", { extra: same });
    const variant = `${post.url.replace(/\/+$/, "")}/?utm_source=contract-check#top`;
    await run.expect(v, `/posts?url=${enc(variant)}`, 200, "the URL lookup ignores a trailing slash, a query string and a fragment", { extra: same });
  }
  if (post.externalRef) await run.expect(v, `/posts?externalRef=${enc(post.externalRef)}`, 200, "lookup by the post's externalRef finds it", { extra: same });
}

// ------------------------------------------------------------------------------------------------
// Placements

async function checkPlacements(run: Run) {
  const v = createValidator(DOCUMENTS.placements.doc);
  await run.expect(v, "/push/segments", 401, "refused without a token, with the Bearer challenge for realm legiit-placements", { auth: false });
  await run.expect(v, "/push/segments", 200, "segments match the Segment schema (opted-in counts, intents from Overvoid's list, limits)");
  await run.expect(v, `/push/campaigns?externalRef=${NO_REF}`, 200, "lookup by an unknown externalRef finds no campaign", { extra: (b) => (b.campaigns.length ? [`${b.campaigns.length} campaign(s) for a reference none carries`] : []) });
  await run.expect(v, `/push/campaigns/${MISSING}`, 404, "an unknown campaign is not_found", { extra: errorCodeIs("not_found") });
  await run.expect(v, `/placements?externalRef=${NO_REF}`, 200, "lookup by an unknown externalRef finds no placement", { extra: (b) => (b.placements.length ? [`${b.placements.length} placement(s) for a reference none carries`] : []) });
  await run.expect(v, `/placements/${MISSING}`, 404, "an unknown placement is not_found", { extra: errorCodeIs("not_found") });

  for (const [kind, id] of [["campaign", run.o.campaignId], ["placement", run.o.placementId]] as const) {
    if (!id) continue;
    const base = kind === "campaign" ? "/push/campaigns" : "/placements";
    const r = await run.expect(v, `${base}/${enc(id)}`, 200, `the ${kind} matches the schema`);
    const obj = r ? (r.body as any)[kind] : null;
    if (obj?.externalRef) {
      await run.expect(v, `${base}?externalRef=${enc(obj.externalRef)}`, 200, `lookup by the ${kind}'s externalRef finds it`, {
        extra: (b) => ((b[`${kind}s`] as any[]).some((x) => x.id === obj.id) ? [] : [`${obj.id} is not in the list for its externalRef`]),
      });
    }
  }
  if (!run.o.campaignId && !run.o.placementId) run.add(true, "GET /push/campaigns/{id}, /placements/{id}", "skipped: pass --campaign-id or --placement-id to read existing objects and their lookups");
}

// ------------------------------------------------------------------------------------------------
// Events (an Overvoid deployment)

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function checkEvents(run: Run) {
  const origin = run.o.origin!;
  const uuid = run.o.uuid ?? randomUUID;
  const now = run.o.now ?? (() => new Date());
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  const schemaOk = ajv.compile(TAG_EVENT_SCHEMA);
  const target = new URL(run.o.base).pathname.replace(/\/+$/, "").endsWith("/api/events") ? "" : "/api/events";
  const send = (body: string | undefined, method = "POST", from = origin, headers: Record<string, string> = {}) => run.send(method, target, { headers: { origin: from, ...(body !== undefined ? { "content-type": "text/plain;charset=UTF-8" } : {}), ...headers }, body });
  const label = (what: string) => `POST /api/events ${what}`;

  // Preflight (a site posting JSON itself triggers one; the tag's text/plain beacon does not).
  const pre = await send(undefined, "OPTIONS", origin, { "access-control-request-method": "POST", "access-control-request-headers": "content-type" });
  if ("error" in pre) run.add(false, "OPTIONS /api/events", pre.error);
  else {
    const p: string[] = [];
    if (pre.status !== 204) p.push(`expected 204, got ${pre.status}`);
    if (pre.headers.get("access-control-allow-origin") !== origin) p.push(`Access-Control-Allow-Origin is ${pre.headers.get("access-control-allow-origin") ?? "missing"} (is ${origin} in OV_EVENT_ORIGINS?)`);
    if (!/\bPOST\b/.test(pre.headers.get("access-control-allow-methods") ?? "")) p.push("Access-Control-Allow-Methods does not include POST");
    run.add(!p.length, "OPTIONS /api/events", p.length ? p.join("; ") : `204: preflight from ${origin} allowed`);
  }

  // Fresh ids for this run; page_url moved to the sending origin.
  const pageViewId = uuid();
  const originalPageViewId = (EVENTS_EXPECTED.cases.find((c) => c.payload?.type === "page_view" && c.expect === "stored")?.payload?.event_id as string | undefined) ?? null;
  const prepare = (c: (typeof EVENTS_EXPECTED.cases)[number], first: boolean): string => {
    if (c.raw !== undefined) return c.raw;
    const e = structuredClone(c.payload!) as Record<string, any>;
    if (typeof e.event_id === "string" && UUID_RE.test(e.event_id)) e.event_id = first ? pageViewId : uuid();
    if (typeof e.page_event_id === "string" && e.page_event_id === originalPageViewId) e.page_event_id = pageViewId;
    if (typeof e.occurred_at === "string") e.occurred_at = now().toISOString();
    if (!c.keepOrigin && typeof e.page_url === "string") {
      try {
        const u = new URL(e.page_url);
        e.page_url = `${origin}${u.pathname}${u.search}`;
      } catch {
        /* not a URL: sent as is */
      }
    }
    return JSON.stringify(e);
  };

  let firstBody: string | null = null;
  for (const c of EVENTS_EXPECTED.cases) {
    const first = firstBody === null && c.expect === "stored" && c.payload?.type === "page_view";
    const body = prepare(c, first);
    if (first) firstBody = body;
    if (c.expect !== "quarantined" && !schemaOk(JSON.parse(body))) {
      run.add(false, label(c.file), `the test payload does not match tag-event-v1.schema.json: ${ajv.errorsText(schemaOk.errors)}`);
      continue;
    }
    const r = await send(body);
    if ("error" in r) {
      run.add(false, label(c.file), r.error);
      continue;
    }
    const p: string[] = [];
    if (r.headers.get("access-control-allow-origin") !== origin) p.push(`Access-Control-Allow-Origin is ${r.headers.get("access-control-allow-origin") ?? "missing"}`);
    if (c.expect === "quarantined") {
      if (r.status !== 400) p.push(`expected 400 (quarantined), got ${r.status}${r.status === 403 ? `: is ${origin} in OV_EVENT_ORIGINS?` : ""}`);
      else if (!isObj(r.body) || r.body.error !== "malformed" || typeof r.body.reason !== "string" || !r.body.reason) p.push(`expected {"error":"malformed","reason":"..."}, got ${short(r.text, 120)}`);
      run.add(!p.length, label(c.file), p.length ? p.join("; ") : `400: quarantined (${short(String((r.body as any).reason), 90)})`);
      continue;
    }
    if (r.status !== 204) p.push(`expected 204, got ${r.status}${r.status === 403 ? `: is ${origin} in OV_EVENT_ORIGINS?` : ""}${r.status === 400 ? ` (${short(r.text, 120)})` : ""}`);
    const receipt = r.headers.get("x-overvoid-receipt");
    if (r.status === 204 && receipt !== "stored") p.push(`X-Overvoid-Receipt is ${receipt ?? "missing"} (expected stored for a fresh event_id)`);
    const filter = r.headers.get("x-overvoid-filter");
    if (r.status === 204 && !filter) p.push("X-Overvoid-Filter is missing");
    const note = c.expect === "stored_identifiers_stripped" ? "; the server removes session_key and visitor before storage (not visible in the receipt)" : "";
    run.add(!p.length, label(c.file), p.length ? p.join("; ") : `204: X-Overvoid-Receipt stored, X-Overvoid-Filter ${filter} (this checker's requests are robot traffic, left out of visits)${note}`);
    if (first) {
      const again = await send(body);
      if ("error" in again) run.add(false, label(`${c.file} again`), again.error);
      else {
        const dup = again.headers.get("x-overvoid-receipt");
        const ok = again.status === 204 && dup === "duplicate";
        run.add(ok, label(`${c.file} again`), ok ? "204: X-Overvoid-Receipt duplicate (an event_id is stored once)" : `expected 204 with X-Overvoid-Receipt duplicate, got ${again.status} with ${dup ?? "no receipt"}`);
      }
    }
  }

  if (firstBody) {
    const other = origin === OTHER_ORIGIN ? "https://another-origin.invalid" : OTHER_ORIGIN;
    const r = await send(firstBody, "POST", other);
    if ("error" in r) run.add(false, label(`from ${other}`), r.error);
    else run.add(r.status === 403, label(`from ${other}`), r.status === 403 ? "403: an origin the deployment does not list is refused" : `expected 403 for an origin not in OV_EVENT_ORIGINS, got ${r.status}`);
    const big = JSON.stringify({ ...JSON.parse(firstBody), event_id: uuid(), padding: "x".repeat(32 * 1024) });
    const t = await send(big);
    if ("error" in t) run.add(false, label("over 32 KiB"), t.error);
    else run.add(t.status === 413, label("over 32 KiB"), t.status === 413 ? "413: a body over the contract's size is refused" : `expected 413, got ${t.status}`);
  }
}

// ------------------------------------------------------------------------------------------------

export async function runChecks(o: CheckOptions): Promise<CheckLine[]> {
  const run = new Run(o);
  if (o.iface === "catalog") await checkCatalog(run);
  else if (o.iface === "blog") await checkBlog(run);
  else if (o.iface === "placements") await checkPlacements(run);
  else await checkEvents(run);
  return run.lines;
}

export const formatLine = (l: CheckLine) => `${l.ok ? "PASS" : "FAIL"}  ${l.label}  ${l.detail}`;
