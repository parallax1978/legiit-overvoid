/**
 * The OpenAPI documents Legiit's developers receive (docs/contracts/openapi/*.openapi.json): structurally valid
 * OpenAPI 3.1, every $ref resolves, every path marked proposed, every schema compiles in Ajv's strict mode, and every
 * example validates against its schema (request bodies, parameters, response bodies and response headers). Request
 * examples that break the schema on purpose (x-invalid) must be refused by it.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AUDIENCE_INTENTS } from "@/core/policy/seller-rule";
import { collectRefs, createValidator, deref, findOperation, listOperations, parametersOf, resolvePointer, structuralProblems, type OpenApiDoc } from "../../../scripts/contracts/openapi";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const FILES = { catalog: "catalog-feed.openapi.json", blog: "blog-api.openapi.json", placements: "placements-api.openapi.json" } as const;
const load = (f: string) => JSON.parse(readFileSync(path.join(ROOT, "docs/contracts/openapi", f), "utf8")) as OpenApiDoc;

/** Header and query values are strings; an integer schema accepts a string of digits. */
const coerce = (schema: any, raw: string): unknown => (schema?.type === "integer" && /^-?\d+$/.test(raw) ? Number(raw) : raw);

describe.each(Object.entries(FILES))("%s OpenAPI document", (iface, file) => {
  const doc = load(file);
  const v = createValidator(doc);

  it("is structurally valid OpenAPI 3.1 with every $ref resolving and every path marked proposed", () => {
    expect(structuralProblems(doc)).toEqual([]);
    expect(doc.openapi).toMatch(/^3\.1\.\d+$/);
    expect(doc.info.title).toMatch(/proposed by Overvoid/);
    expect(doc.info.description).toMatch(/Proposed by Overvoid\. This interface does not exist on Legiit today\./);
    expect(doc.info.description).toContain(`docs/contracts/${file.replace(".openapi.json", ".md")}`);
    expect(doc.info.description).toContain(`--interface ${iface}`);
    for (const item of Object.values(doc.paths)) expect(item["x-status"]).toBe("proposed");
    const refs = collectRefs(doc);
    expect(refs.length).toBeGreaterThan(10);
    for (const r of refs) expect(resolvePointer(doc, r.ref), `${r.at} -> ${r.ref}`).toBeDefined();
    expect(doc.servers?.[0]?.url).toBe(`https://legiit.com/api/overvoid/${iface}/v1`);
  });

  it("declares bearer auth with the prose's scopes on every operation, 401 with the realm's challenge, and 429 with Retry-After", () => {
    expect(doc.components?.securitySchemes?.bearerAuth).toMatchObject({ type: "http", scheme: "bearer" });
    for (const op of listOperations(doc)) {
      const sec = op.operation.security ?? (doc as any).security;
      expect(sec?.[0]?.bearerAuth?.length, `${op.method} ${op.template}`).toBeGreaterThan(0);
      const r401 = deref(doc, op.operation.responses["401"]);
      expect(Object.keys(r401.headers ?? {}), `${op.method} ${op.template}`).toContain("WWW-Authenticate");
      expect(deref(doc, r401.headers["WWW-Authenticate"]).required).toBe(true);
      const r429 = deref(doc, op.operation.responses["429"]);
      expect(deref(doc, r429.headers["Retry-After"]).required).toBe(true);
      expect(op.operation.responses["5XX"]).toBeDefined();
    }
  });

  it("every component schema compiles in Ajv's strict mode", () => {
    for (const [name, schema] of Object.entries(doc.components?.schemas ?? {})) expect(() => v.validate(schema, null), name).not.toThrow();
  });

  it("every response example validates against its response schema and headers, and names a request the document defines", () => {
    let n = 0;
    const responses: Array<{ where: string; response: any; op: ReturnType<typeof listOperations>[number] | null }> = [];
    for (const op of listOperations(doc)) for (const [k, r] of Object.entries(op.operation.responses)) responses.push({ where: `${op.method} ${op.template} ${k}`, response: deref(doc, r), op });
    for (const [name, r] of Object.entries(doc.components?.responses ?? {})) responses.push({ where: `components.responses.${name}`, response: deref(doc, r), op: null });
    for (const { where, response, op } of responses) {
      const media = response.content?.["application/json"];
      expect(media?.schema, where).toBeDefined();
      const examples = Object.entries(media.examples ?? {});
      expect(examples.length, `${where} has examples`).toBeGreaterThan(0);
      for (const [name, ex0] of examples) {
        const ex = deref(doc, ex0 as any) as any;
        const at = `${where} example ${name}`;
        expect(v.validate(media.schema, ex.value), at).toEqual([]);
        const sent = ex["x-response-headers"] ?? {};
        for (const [h, def0] of Object.entries(response.headers ?? {})) {
          const def = deref(doc, def0 as any) as any;
          const value = Object.entries(sent).find(([k]) => k.toLowerCase() === h.toLowerCase())?.[1] as string | undefined;
          if (def.required) expect(value, `${at}: required header ${h}`).toBeDefined();
          if (value !== undefined) expect(v.validate(def.schema, value), `${at}: header ${h}`).toEqual([]);
        }
        expect(sent["Content-Type"], at).toBe("application/json; charset=utf-8");
        const req = ex["x-request"];
        expect(req, `${at} has x-request`).toBeDefined();
        const method = req.method ?? op?.method;
        const reqPath = req.path ?? op?.template;
        if (!op) expect(method && reqPath, at).toBeTruthy();
        // A shared response's example names its own request, which may belong to another operation.
        const target = findOperation(doc, method, reqPath);
        // Shared responses may name a request outside the document only for the route and method errors.
        if (!target) expect(where, at).toMatch(/NotFound|MethodNotAllowed/);
        if (req.body) {
          const rb = deref(doc, target!.operation.requestBody);
          expect(rb.content["application/json"].examples[req.body], `${at}: request body example ${req.body}`).toBeDefined();
        }
        n++;
      }
    }
    expect(n).toBeGreaterThan(10);
  });

  it("successful examples send valid requests: required headers, valid query and path values, a schema-valid body", () => {
    for (const op of listOperations(doc)) {
      const params = parametersOf(doc, op);
      for (const [k, r] of Object.entries(op.operation.responses)) {
        if (!k.startsWith("2")) continue;
        for (const [name, ex0] of Object.entries(deref(doc, r as any).content["application/json"].examples)) {
          const ex = deref(doc, ex0 as any) as any;
          const req = ex["x-request"] ?? {};
          const at = `${op.method} ${op.template} ${k} ${name}`;
          for (const p of params) {
            const raw = p.in === "query" ? req.query?.[p.name] : p.in === "header" ? Object.entries(req.headers ?? {}).find(([h]) => h.toLowerCase() === p.name.toLowerCase())?.[1] : p.in === "path" ? p.example : undefined;
            if (p.required) expect(raw, `${at}: ${p.in} parameter ${p.name}`).toBeDefined();
            if (raw !== undefined) expect(v.validate(p.schema, coerce(p.schema, String(raw))), `${at}: ${p.name}`).toEqual([]);
          }
          for (const q of Object.keys(req.query ?? {})) expect(params.some((p) => p.in === "query" && p.name === q), `${at}: query ${q} is declared`).toBe(true);
          if (op.operation.requestBody) {
            expect(req.body, `${at} sends a body`).toBeDefined();
            const media = deref(doc, op.operation.requestBody).content["application/json"];
            expect(v.validate(media.schema, media.examples[req.body].value), at).toEqual([]);
          }
        }
      }
    }
  });

  it("request body examples validate, except the ones marked x-invalid, which the schema refuses", () => {
    for (const op of listOperations(doc)) {
      if (!op.operation.requestBody) continue;
      const media = deref(doc, op.operation.requestBody).content["application/json"];
      for (const [name, ex] of Object.entries(media.examples) as Array<[string, any]>) {
        const problems = v.validate(media.schema, ex.value);
        if (ex["x-invalid"]) expect(problems.length, `${op.method} ${op.template} ${name} should be refused (${ex["x-invalid"]})`).toBeGreaterThan(0);
        else expect(problems, `${op.method} ${op.template} ${name}`).toEqual([]);
      }
    }
  });

  it("parameter examples validate against their schemas", () => {
    for (const op of listOperations(doc)) for (const p of parametersOf(doc, op)) if (p.example !== undefined) expect(v.validate(p.schema, p.example), `${op.method} ${op.template} ${p.name}`).toEqual([]);
  });
});

describe("faithful to the prose", () => {
  it("the catalog feed is GET only; the blog writes need Idempotency-Key, and PUT and rollback need If-Match", () => {
    expect(listOperations(load(FILES.catalog)).map((o) => o.method)).toEqual(["GET", "GET"]);
    const blog = load(FILES.blog);
    for (const op of listOperations(blog)) {
      const names = parametersOf(blog, op).filter((p) => p.in === "header" && p.required).map((p) => p.name);
      if (op.method === "GET") expect(names, op.template).toEqual([]);
      else expect(names, `${op.method} ${op.template}`).toContain("Idempotency-Key");
      if (op.method === "PUT" || op.template.endsWith("/rollback")) expect(names).toContain("If-Match");
    }
  });

  it("the placements audience intents are exactly Overvoid's closed list (AUDIENCE_INTENTS)", () => {
    expect((load(FILES.placements).components!.schemas!.AudienceIntent as any).enum).toEqual([...AUDIENCE_INTENTS]);
  });

  it("the schemas refuse what the prose refuses", () => {
    const blog = createValidator(load(FILES.blog));
    const post = (over: Record<string, unknown>) => ({ id: "1", status: "draft", slug: "s", url: null, canonicalUrl: "https://legiit.com/blog/s", title: "T", body: "B", format: "html", revision: "r1", createdAt: "2026-12-19T15:04:05Z", updatedAt: "2026-12-19T15:04:05Z", publishedAt: null, ...over });
    const P = { $ref: "#/components/schemas/Post" };
    expect(blog.validate(P, post({}))).toEqual([]);
    expect(blog.validate(P, post({ url: "https://legiit.com/blog/s" })).length).toBeGreaterThan(0); // a draft has no public URL
    expect(blog.validate(P, post({ status: "published" })).length).toBeGreaterThan(0); // a published post has one
    expect(blog.validate(P, post({ title: "x".repeat(201) })).length).toBeGreaterThan(0);
    expect(blog.validate(P, post({ createdAt: "2026-12-19T15:04:05+02:00" })).length).toBeGreaterThan(0); // times are UTC
    expect(blog.validate({ $ref: "#/components/schemas/UnprocessableError" }, { error: { code: "validation_failed", message: "x" } }).length).toBeGreaterThan(0); // needs field

    const catalog = createValidator(load(FILES.catalog));
    const S = { $ref: "#/components/schemas/Service" };
    const svc = (load(FILES.catalog).paths["/services"]!.get.responses["200"].content["application/json"].examples.firstPage.value as any).services[0];
    expect(catalog.validate(S, svc)).toEqual([]);
    expect(catalog.validate(S, { ...svc, url: "http://legiit.com/x" }).length).toBeGreaterThan(0);
    expect(catalog.validate(S, { ...svc, url: "https://legiit.com.evil.example/x" }).length).toBeGreaterThan(0);
    expect(catalog.validate(S, { ...svc, seller: { ...svc.seller, verifiedSeller: "true" } }).length).toBeGreaterThan(0);
    expect(catalog.validate(S, { ...svc, seller: { ...svc.seller, contact: { email: "owner@example.com", consent: "marketing" } } }).length).toBeGreaterThan(0);

    const placements = createValidator(load(FILES.placements));
    const seg = { id: "s", name: "n", platform: "web", subscribers: 1, intents: ["buyers_of_services"], sellerOnly: true, record: "first_party_customer_record", limits: { titleMaxChars: 50, bodyMaxChars: 120 } };
    expect(placements.validate({ $ref: "#/components/schemas/Segment" }, seg).length).toBeGreaterThan(0); // seller-only needs the seller record
    expect(placements.validate({ $ref: "#/components/schemas/Segment" }, { ...seg, intents: ["future_sellers"] }).length).toBeGreaterThan(0);
    expect(placements.validate({ $ref: "#/components/schemas/Placement" }, { id: "p", externalRef: "r", status: "rejected", surfaces: [], startsAt: "2026-12-20T10:00:00Z", endsAt: "2026-12-27T10:00:00Z" }).length).toBeGreaterThan(0); // rejected needs a reason
  });
});
