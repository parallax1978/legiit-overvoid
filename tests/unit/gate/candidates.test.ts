import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { parseCandidates } from "../../../src/gate/candidates";

describe("model candidates from the deploy configuration", () => {
  it("reads a JSON list, a per-capability object and a comma-separated list", () => {
    expect(parseCandidates(' ["a/one", "b/two "] ')).toEqual(["a/one", "b/two"]);
    expect(parseCandidates('{"default": ["a/one"], "write": ["b/two", "a/one"]}')).toEqual({ default: ["a/one"], write: ["b/two", "a/one"] });
    expect(parseCandidates("a/one, b/two")).toEqual(["a/one", "b/two"]);
  });

  it("refuses an unknown capability, an empty id or a value that is not a list", () => {
    expect(() => parseCandidates('{"writer": ["a"]}')).toThrow(/unknown capability writer/);
    expect(() => parseCandidates('["a", ""]')).toThrow(/list of model ids/);
    expect(() => parseCandidates('{"default": "a"}')).toThrow(/list of model ids/);
    expect(() => parseCandidates(" , ")).not.toThrow();
  });

  it("eval:gate reports not run, and exits 0, with no database or model provider configured", () => {
    const env = { ...process.env };
    for (const k of ["OV_DATABASE_URL", "OV_ENV", "OV_PROJECT_REF", "OV_MODEL_PROVIDER", "OV_MODEL_CANDIDATES"]) delete env[k];
    const r = spawnSync("pnpm", ["-s", "exec", "tsx", "scripts/eval-gate.ts"], { env, encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/Model gate: not run\. OV_DATABASE_URL is not set\./);
    expect(r.stdout).toMatch(/Reproduce: .*pnpm eval:gate/);
    const noModel = spawnSync("pnpm", ["-s", "exec", "tsx", "scripts/eval-gate.ts"], { env: { ...env, OV_DATABASE_URL: "postgres://unused", OV_ENV: "staging", OV_PROJECT_REF: "x" }, encoding: "utf8" });
    expect(noModel.status).toBe(0);
    expect(noModel.stdout).toMatch(/not run\. No model provider is configured/);
  }, 60_000);
});
