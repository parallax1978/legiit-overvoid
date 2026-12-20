/**
 * The committed contract files are current, and the tag event contract they publish matches the code:
 * - every generated file (OpenAPI JSON, tag schema, fixtures, recorded receipts) equals a fresh build, with no stale files;
 * - the fixtures carry the OpenAPI examples verbatim;
 * - the tag event JSON Schema equals a fresh z.toJSONSchema of eventV1 and agrees with parseEvent on every payload;
 * - the consent-denied payload is accepted with session_key and visitor removed before storage;
 * - malformed payloads are refused by the contract (or, for the other-origin case, by the route) and quarantined;
 * - the recorded receipt is what the route answers.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { beforeAll, describe, expect, it } from "vitest";
import { buildContracts, driftOf, INTERFACES, runEventCases, tagEventSchema, TAG_EVENT_SCHEMA_ID } from "../../../scripts/contracts/build";
import { EVENT_CASES } from "../../../scripts/contracts/events";
import { deref, findOperation, type OpenApiDoc } from "../../../scripts/contracts/openapi";
import { parseEvent } from "../../../src/measurement/contract";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const readJson = (rel: string) => JSON.parse(read(rel)) as any;
const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ?? addFormatsModule) as (a: Ajv2020) => Ajv2020;

describe("committed contract files equal a fresh build", () => {
  let files: Map<string, string>;
  beforeAll(async () => {
    files = await buildContracts();
  });

  it("no generated file is missing, out of date or stale (pnpm contracts:build --check)", () => {
    expect(files.size).toBeGreaterThan(90);
    expect(driftOf(files)).toEqual([]);
  });

  it("every exchange fixture carries an OpenAPI example verbatim, with the request that produces it", () => {
    let checked = 0;
    for (const { iface, file } of INTERFACES) {
      const doc = readJson(`docs/contracts/openapi/${file}`) as OpenApiDoc;
      const dir = `docs/contracts/fixtures/${iface}`;
      for (const name of readdirSync(path.join(ROOT, dir))) {
        const fx = readJson(`${dir}/${name}`);
        expect(fx.interface).toBe(iface);
        const source = String(fx.source);
        let response: any;
        if (source.startsWith("#/")) response = deref(doc, { $ref: source });
        else {
          const [method, template, key] = source.split(" ") as [string, string, string];
          response = deref(doc, doc.paths[template]![method.toLowerCase()].responses[key]);
        }
        const ex = deref(doc, response?.content?.["application/json"]?.examples?.[fx.example]);
        expect(ex, `${name}: ${fx.source}`).toBeTruthy();
        expect(fx.response.body, name).toEqual(ex.value);
        expect(fx.response.status, name).toBeGreaterThanOrEqual(100);
        const reqPath = String(fx.request.path);
        const op = findOperation(doc, fx.request.method, reqPath);
        if (!/NotFound|MethodNotAllowed/.test(name)) expect(op, `${name}: ${fx.request.method} ${reqPath}`).not.toBeNull();
        if (fx.request.headers?.Authorization !== undefined) expect(fx.request.headers.Authorization).toBe("Bearer <token>");
        checked++;
      }
    }
    expect(checked).toBe(15 + 36 + 28);
  });

  it("no fixture or document holds anything that looks like a credential", () => {
    for (const [rel, content] of files) {
      expect(content, rel).not.toMatch(/Bearer (?!<token>|realm=)[A-Za-z0-9._~+/-]{20,}/);
      expect(content, rel).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/);
    }
  });
});

describe("tag event contract v1", () => {
  const committed = readJson("docs/contracts/schemas/tag-event-v1.schema.json");
  const ajv = addFormats(new Ajv2020({ strict: true, allErrors: true, allowUnionTypes: true }));
  const validate = ajv.compile(committed);

  it("the committed JSON Schema equals a fresh generation from eventV1 (draft 2020-12)", () => {
    expect(committed).toEqual(tagEventSchema());
    expect(committed.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(committed.$id).toBe(TAG_EVENT_SCHEMA_ID);
  });

  it("the valid fixtures pass parseEvent and the JSON Schema", () => {
    for (const file of ["page-view.json", "engagement.json", "consent-denied-with-identifiers.json"]) {
      const payload = readJson(`docs/contracts/fixtures/events/${file}`);
      expect(parseEvent(payload).ok, file).toBe(true);
      expect(validate(payload), `${file}: ${JSON.stringify(validate.errors)}`).toBe(true);
    }
  });

  it("the consent-denied fixture is accepted with session_key and visitor removed", () => {
    const payload = readJson("docs/contracts/fixtures/events/consent-denied-with-identifiers.json");
    expect(payload.consent).toBe("denied");
    expect(payload).toHaveProperty("session_key");
    expect(payload).toHaveProperty("visitor");
    const r = parseEvent(payload);
    if (!r.ok) throw new Error(r.reason);
    expect(r.stripped).toEqual(["session_key", "visitor"]);
    expect(r.event).not.toHaveProperty("session_key");
    expect(r.event).not.toHaveProperty("visitor");
    expect(parseEvent(readJson("docs/contracts/fixtures/events/page-view.json"))).toMatchObject({ ok: true, stripped: [] });
  });

  it("the malformed fixtures are refused by parseEvent and the JSON Schema; the other-origin one is refused by the route", () => {
    const malformed = readdirSync(path.join(ROOT, "docs/contracts/fixtures/events")).filter((f) => f.startsWith("malformed."));
    expect(malformed).toHaveLength(10);
    for (const file of malformed) {
      const text = read(`docs/contracts/fixtures/events/${file}`);
      if (file.endsWith(".txt")) {
        expect(() => JSON.parse(text)).toThrow();
        continue;
      }
      const payload = JSON.parse(text);
      if (file === "malformed.page-url-other-origin.json") {
        expect(parseEvent(payload).ok).toBe(true);
        continue;
      }
      const r = parseEvent(payload);
      expect(r.ok, file).toBe(false);
      // The schema cannot express the http(s) refinement on page_url; everything else it refuses too.
      if (file !== "malformed.page-url-not-http.json") expect(validate(payload), file).toBe(false);
    }
  });
});

describe("the route's answers to the test payloads (recorded, and run again here)", () => {
  let run: Awaited<ReturnType<typeof runEventCases>>;
  beforeAll(async () => {
    run = await runEventCases();
  });

  it("stores the valid events, strips identifiers without consent, quarantines the rest with a reason", () => {
    for (const c of run.cases) {
      if (c.expect === "quarantined") {
        expect(c.response.status, c.file).toBe(400);
        expect(c.response.body, c.file).toMatchObject({ error: "malformed", reason: expect.any(String) });
      } else {
        expect([c.file, c.response.status, c.response.headers["x-overvoid-receipt"], c.response.headers["x-overvoid-filter"]]).toEqual([c.file, 204, "stored", "none"]);
        const stored = run.stored.get(String(c.payload!.event_id))!;
        expect(stored, c.file).toBeTruthy();
        if (c.expect === "stored_identifiers_stripped") {
          expect(stored).not.toHaveProperty("session_key");
          expect(stored).not.toHaveProperty("visitor");
          expect(stored.ingest.stripped).toEqual(["session_key", "visitor"]);
        } else {
          expect(stored.session_key).toBe(c.payload!.session_key);
          expect(stored.ingest).not.toHaveProperty("stripped");
        }
      }
    }
    expect(run.stored.size).toBe(EVENT_CASES.filter((c) => c.expect !== "quarantined").length);
    // Every malformed case, plus the oversized body (quarantined without its body).
    expect(run.quarantine).toHaveLength(EVENT_CASES.filter((c) => c.expect === "quarantined").length + 1);
    expect(run.quarantine.at(-1)).toMatchObject({ reason: "body over 32768 bytes", body: null });
    expect(run.cases.find((c) => c.file === "malformed.page-url-other-origin.json")!.response.body).toMatchObject({ reason: "page_url is not on the sending origin" });
  });

  it("the committed receipt and expectations are the route's own output", () => {
    const receipt = readJson("docs/contracts/fixtures/events/receipt.sample.json");
    expect(receipt.response).toEqual(run.cases[0]!.response);
    expect(receipt.response.status).toBe(204);
    expect(receipt.response.headers["x-overvoid-receipt"]).toBe("stored");
    expect(receipt.duplicate.headers["x-overvoid-receipt"]).toBe("duplicate");
    const expected = readJson("docs/contracts/fixtures/events/expected.json");
    expect(expected.cases.map((c: any) => [c.file, c.response.status])).toEqual(run.cases.map((c) => [c.file, c.response.status]));
    expect(expected.exchanges.preflight.response.status).toBe(204);
    expect(expected.exchanges.originNotAllowed.response.status).toBe(403);
    expect(expected.exchanges.tooLarge.response.status).toBe(413);
  });

  it("a script's requests are stored as bot traffic (the checker's user agent)", async () => {
    const bot = await runEventCases({ userAgent: "OvervoidContractCheck/1.0 (read-only contract test bot)" });
    expect(bot.cases[0]!.response.headers["x-overvoid-filter"]).toBe("bot");
  });
});
