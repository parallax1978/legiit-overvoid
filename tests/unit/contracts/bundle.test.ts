/**
 * The checker Legiit's developers run (docs/contracts/tools/overvoid-contract-check.mjs) is current, self-contained
 * and works with plain `node`: it equals a fresh bundle of scripts/contract-check.ts (pnpm contract:bundle --check),
 * imports only Node's built-in modules, embeds the committed documents, and passes against an emulator served on the
 * loopback interface (the only place it accepts http) without printing the token.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createLegiitEmulator } from "../../../packages/emulators/src/legiit";
import { BUNDLE_FILE, buildBundle } from "../../../scripts/contracts/bundle";
import { memoryEventsDb } from "../../../scripts/contracts/build";
import { provideMeasurementPort, readMeasurementConfig } from "../../../src/measurement/port";
import { OPTIONS, POST } from "../../../src/app/api/events/route";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const TOKEN = "bundle-check-secret-token";
const committed = readFileSync(BUNDLE_FILE, "utf8");

/** Run the bundle with plain node and a minimal environment (no proxy settings, no repository on the module path). */
function runBundle(args: string[], env: Record<string, string> = {}): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BUNDLE_FILE, ...args], { cwd: path.dirname(BUNDLE_FILE), env: { NODE_ENV: "production", PATH: process.env.PATH ?? "", NO_PROXY: "127.0.0.1,localhost", ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d));
    child.stderr.on("data", (d: Buffer) => (stderr += d));
    child.on("error", reject);
    child.on("close", (code: number | null) => resolve({ code, stdout, stderr }));
  });
}

describe("the committed checker bundle", () => {
  it("equals a fresh bundle of scripts/contract-check.ts (pnpm contract:bundle --check)", async () => {
    const started = Date.now();
    const fresh = await buildBundle();
    expect(fresh === committed, "docs/contracts/tools/overvoid-contract-check.mjs is out of date: run pnpm contract:bundle").toBe(true);
    expect(Date.now() - started).toBeLessThan(20_000);
  }, 60_000);

  it("imports nothing but Node's built-in modules and starts with a node shebang", () => {
    expect(committed.startsWith("#!/usr/bin/env node\n")).toBe(true);
    // Static imports and dynamic import() calls in code (comment lines, such as JSDoc types {import('x').T}, are left out).
    const code = committed.split("\n").filter((l) => !/^\s*(?:\*|\/\/|\/\*)/.test(l)).join("\n");
    const specifiers = [...code.matchAll(/^\s*import\s[^;]*?from\s+["']([^"']+)["']/gm), ...code.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]!);
    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers.filter((s) => !s.startsWith("node:"))).toEqual([]);
    // Ajv's code generator writes require("ajv/...") into source it emits for standalone use (a template literal,
    // never called here); a real require call would not sit right after a backtick.
    expect(code).not.toMatch(/(?<![`\w.$])require\(["'](?!node:)[^"']+["']\)/);
  });

  it("embeds the committed OpenAPI documents and the tag event schema", async () => {
    for (const [name, file] of [["catalog", "openapi/catalog-feed.openapi.json"], ["blog", "openapi/blog-api.openapi.json"], ["placements", "openapi/placements-api.openapi.json"], ["tag-event", "schemas/tag-event-v1.schema.json"]] as const) {
      const r = await runBundle(["--print", name]);
      expect(r.code, r.stderr).toBe(0);
      expect(JSON.parse(r.stdout), name).toEqual(JSON.parse(readFileSync(path.join(ROOT, "docs/contracts", file), "utf8")));
    }
  }, 60_000);

  it("prints its usage with --help and refuses a missing token with exit code 2", async () => {
    const help = await runBundle(["--help"]);
    expect(help.code).toBe(0);
    expect(help.stdout).toMatch(/^Overvoid contract checker/);
    const noToken = await runBundle(["--interface", "catalog", "--base", "https://legiit.com/api/overvoid/catalog/v1"]);
    expect(noToken.code).toBe(2);
    expect(noToken.stderr).toMatch(/OV_CONTRACT_TOKEN/);
  }, 60_000);
});

describe("the bundle against emulators on the loopback interface", () => {
  let server: Server;
  let base: string;
  let router: Router;
  const mem = memoryEventsDb();

  beforeAll(async () => {
    const now = new Date("2026-12-20T10:00:00Z");
    router = createRouter();
    const site = createLegiitEmulator({ now: () => now });
    router.register("catalog.emulator.local", site.handle);
    site.catalogTokens.set(TOKEN, ["catalog:read"]);
    site.seedService({ id: "svc-1", title: "Technical SEO audit", category: "SEO", seller: { id: "usr-1", username: "seo-pro" } });
    site.seedService({ id: "svc-2", title: "Local SEO citations", category: "SEO", seller: { id: "usr-1", username: "seo-pro" } });
    site.seedService({ id: "svc-3", title: "Blog article writing", category: null, seller: { id: "usr-2", username: "writer" } });
    provideMeasurementPort(async () => ({ db: mem.db, now: () => now, config: readMeasurementConfig({ OV_EVENT_ORIGINS: "https://legiit.com" }) }));
    // /catalog/* is the catalog feed emulator; /api/events is Overvoid's real route handler.
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = chunks.length ? Buffer.concat(chunks).toString("utf8") : undefined;
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([, v]) => typeof v === "string") as Array<[string, string]>);
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      let out: Response;
      if (url.pathname === "/api/events") {
        const r = new Request(`https://overvoid.example/api/events`, { method: req.method, headers, body });
        out = req.method === "OPTIONS" ? await OPTIONS(r) : await POST(r);
      } else if (url.pathname.startsWith("/catalog/")) {
        out = await router.fetch(`https://catalog.emulator.local${url.pathname.slice("/catalog".length)}${url.search}`, { method: req.method, headers, body });
      } else out = new Response("not found", { status: 404 });
      res.writeHead(out.status, Object.fromEntries(out.headers.entries()));
      res.end(Buffer.from(await out.arrayBuffer()));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    provideMeasurementPort(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("catalog: every check passes, only GET is sent, and the token never appears in the output", async () => {
    const r = await runBundle(["--interface", "catalog", "--base", `${base}/catalog`], { OV_CONTRACT_TOKEN: TOKEN });
    expect(r.stdout).not.toMatch(/^FAIL/m);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^OK: 10 checks, 10 passed, 0 failed$/m);
    expect(r.stdout + r.stderr).not.toContain(TOKEN);
    expect(router.ledger.length).toBeGreaterThan(0);
    expect(router.ledger.every((e) => e.method === "GET")).toBe(true);
  }, 60_000);

  it("events: every test payload is answered as the contract says", async () => {
    const r = await runBundle(["--interface", "events", "--base", base, "--origin", "https://legiit.com"]);
    expect(r.stdout).not.toMatch(/^FAIL/m);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^OK: 17 checks, 17 passed, 0 failed$/m);
    expect(mem.raw.size).toBe(3);
  }, 60_000);
});
