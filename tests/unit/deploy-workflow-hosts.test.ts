/**
 * The "Deploy and activate" GitHub Action passes only the secrets it names (.github/workflows/deploy.yml), and
 * `pnpm overvoid:deploy` installs what it receives (src/deploy/runtime-env.ts). Outside production every provider host
 * must be an emulator named in OV_HOST_<KEY> (src/providers/registry.ts). This checks, offline and without deploying,
 * that a host an owner sets for staging reaches the runtime, that the X, Gmail and GA4 emulators used for the staging
 * checks resolve there, and that a live provider host in staging is still refused.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runtimeEnvFrom } from "../../src/deploy/runtime-env";
import { allHostKeys, hostIssues, productionBaseUrl, RealHostOutsideProduction } from "../../src/providers/registry";

const root = path.resolve(import.meta.dirname, "../..");
const workflow = readFileSync(path.join(root, ".github/workflows/deploy.yml"), "utf8");

/** The deploy job's env block: variable name → the secret it is read from. */
function jobEnv(yml: string): Map<string, string> {
  const lines = yml.split("\n");
  const start = lines.findIndex((l) => /^ {4}env:\s*$/.test(l));
  expect(start, "the deploy job has an env block").toBeGreaterThan(-1);
  const out = new Map<string, string>();
  for (const l of lines.slice(start + 1)) {
    if (/^ {4}\S/.test(l)) break; // the next key of the job (steps:)
    const m = /^ {6}([A-Z0-9_]+): \$\{\{ secrets\.([A-Z0-9_]+) \}\}\s*$/.exec(l);
    if (m) out.set(m[1]!, m[2]!);
  }
  return out;
}

/** What the runner's process sees: every named secret, an empty string when the environment does not set it. */
function runnerEnv(secrets: Record<string, string>, yml = workflow): Record<string, string> {
  return Object.fromEntries([...jobEnv(yml)].map(([name, secret]) => [name, secrets[secret] ?? ""]));
}

const envKey = (hostKey: string) => hostKey.replace(/[^a-z0-9]/gi, "_").toUpperCase();

/** Emulator URLs an owner would store in the "staging" GitHub environment (names only; never real provider hosts). */
const STAGING = {
  OV_HOST_X: "https://x.emulator.overvoid.test",
  OV_HOST_GMAIL: "https://gmail.emulator.overvoid.test/",
  OV_HOST_GA4: "https://ga4.emulator.overvoid.test",
};

describe("deploy workflow: staging emulator hosts reach the runtime", () => {
  it("names OV_HOST_<KEY> for every host key a shipped adapter uses, each read from the secret of the same name", () => {
    const env = jobEnv(workflow);
    const missing = allHostKeys().map((k) => `OV_HOST_${envKey(k)}`).filter((n) => env.get(n) !== n);
    expect(missing, "host settings the workflow never passes to the deploy command").toEqual([]);
  });

  it("resolves the X, Gmail and GA4 emulators in staging from the owner's environment secrets", () => {
    const runtime = runtimeEnvFrom(runnerEnv(STAGING));
    expect(productionBaseUrl("x", runtime, "emulator")).toBe("https://x.emulator.overvoid.test");
    expect(productionBaseUrl("gmail", runtime, "emulator")).toBe("https://gmail.emulator.overvoid.test");
    expect(productionBaseUrl("ga4", runtime, "emulator")).toBe("https://ga4.emulator.overvoid.test");
    const open = hostIssues(runtime, "emulator").map((h) => h.hostKey);
    expect(open).not.toContain("x");
    expect(open).not.toContain("gmail");
    expect(open).not.toContain("ga4");
  });

  it("installs no unset secret: a host the owner has not set stays reported as needing an emulator", () => {
    const runtime = runtimeEnvFrom(runnerEnv(STAGING));
    expect(Object.values(runtime)).not.toContain("");
    expect(runtime.OV_HOST_YOUTUBE).toBeUndefined();
    expect(hostIssues(runtime, "emulator").find((h) => h.hostKey === "youtube")?.fix).toMatch(/set OV_HOST_YOUTUBE to the emulator's https URL/);
  });

  it("still refuses a live provider or Legiit host in staging, however it is supplied", () => {
    for (const [name, url, key] of [["OV_HOST_X", "https://api.x.com", "x"], ["OV_HOST_GMAIL", "https://gmail.googleapis.com", "gmail"], ["OV_HOST_GA4", "https://analyticsdata.googleapis.com", "ga4"], ["OV_HOST_LEGIIT", "https://legiit.com", "legiit"]] as const) {
      const runtime = runtimeEnvFrom(runnerEnv({ ...STAGING, [name]: url }));
      expect(() => productionBaseUrl(key, runtime, "emulator")).toThrow(RealHostOutsideProduction);
      expect(hostIssues(runtime, "emulator").find((h) => h.hostKey === key)?.fix).toMatch(/a real provider or Legiit host: outside production every provider host is an emulator/);
    }
  });

  it("never installs the deploy command's own settings on the host", () => {
    const runtime = runtimeEnvFrom(runnerEnv({ ...STAGING, OV_AUTHORIZED_TARGET: "{}", OV_DEPLOY_DATABASE_URL: "postgres://deploy", OV_DATABASE_URL: "postgres://app" }));
    expect(runtime.OV_AUTHORIZED_TARGET).toBeUndefined();
    expect(runtime.OV_DEPLOY_DATABASE_URL).toBeUndefined();
    expect(runtime.OV_DATABASE_URL).toBeUndefined();
  });
});
