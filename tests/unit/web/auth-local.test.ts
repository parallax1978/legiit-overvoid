import { describe, it, expect } from "vitest";
import { signLocalSession, readLocalSession, localAuthPort } from "../../../src/web/auth-local";
import { readRuntimeConfig, RuntimeNotConfigured } from "../../../src/runtime/production";

const SECRET = "x".repeat(40);

describe("local sign-in", () => {
  it("round-trips a signed identity and rejects tampering", () => {
    const v = signLocalSession({ email: "reviewer@example.test", aal: "aal2" }, SECRET);
    expect(readLocalSession(v, SECRET)).toMatchObject({ email: "reviewer@example.test", aal: "aal2" });
    const [p, s] = v.split(".");
    const forged = Buffer.from(JSON.stringify({ email: "owner@example.test", aal: "aal2" })).toString("base64url");
    expect(readLocalSession(`${forged}.${s}`, SECRET)).toBeNull();
    expect(readLocalSession(`${p}.${s}`, "y".repeat(40))).toBeNull();
  });
  it("is refused outside test and simulation", () => {
    expect(() => localAuthPort("production", undefined, SECRET)).toThrow(/refused/);
    expect(() => localAuthPort("staging", undefined, SECRET)).toThrow(/refused/);
    expect(localAuthPort("test", undefined, SECRET).kind).toBe("local");
  });
});

describe("runtime settings", () => {
  it("needs a database, an environment and a project reference", () => {
    expect(() => readRuntimeConfig({})).toThrow(RuntimeNotConfigured);
    expect(() => readRuntimeConfig({ OV_DATABASE_URL: "postgres://x", OV_ENV: "prod", OV_PROJECT_REF: "p" })).toThrow(/OV_ENV/);
    expect(() => readRuntimeConfig({ OV_DATABASE_URL: "postgres://x", OV_ENV: "production", OV_PROJECT_REF: "p", OV_MODEL_PROVIDER: "other" })).toThrow(/no adapter/);
    expect(readRuntimeConfig({ OV_DATABASE_URL: "postgres://x", OV_ENV: "production", OV_PROJECT_REF: "p" })).toMatchObject({ env: "production", modelProvider: null });
  });
});
