/**
 * The settings `pnpm overvoid:deploy` installs on the host come from an explicit allowlist (src/deploy/runtime-env.ts,
 * D-052): a variable reaches the running app only when it is named there, the deploy command's own settings never do,
 * and every OV_HOST_<KEY> a shipped adapter uses can still be set. Outside production every provider host must be an
 * emulator named in OV_HOST_<KEY> (src/providers/registry.ts). This checks, offline and without deploying, that a host
 * an operator sets for staging reaches the runtime, that the X, Gmail and GA4 emulators used for the staging checks
 * resolve there, and that a live provider host in staging is still refused.
 */
import { describe, expect, it } from "vitest";
import { RUNTIME_ALLOWLIST, runtimeEnvFrom, SENSITIVE_RUNTIME } from "../../../src/deploy/runtime-env";
import { allHostKeys, hostIssues, productionBaseUrl, RealHostOutsideProduction } from "../../../src/providers/registry";

const envKey = (hostKey: string) => hostKey.replace(/[^a-z0-9]/gi, "_").toUpperCase();

/** Emulator URLs an operator would set for staging (names only; never real provider hosts). */
const STAGING = {
  OV_HOST_X: "https://x.emulator.overvoid.test",
  OV_HOST_GMAIL: "https://gmail.emulator.overvoid.test/",
  OV_HOST_GA4: "https://ga4.emulator.overvoid.test",
};

describe("runtime settings: an explicit allowlist", () => {
  it("forwards OV_HOST_<KEY> for every host key a shipped adapter uses", () => {
    const all = Object.fromEntries(allHostKeys().map((k) => [`OV_HOST_${envKey(k)}`, `https://${k}.emulator.overvoid.test`]));
    const runtime = runtimeEnvFrom(all);
    expect(Object.keys(all).filter((n) => runtime[n] !== all[n]), "host settings the deploy would not install").toEqual([]);
  });

  it("forwards nothing it does not name: an unlisted OV_ variable, a shell variable or a management token stays behind", () => {
    const runtime = runtimeEnvFrom({ ...STAGING, OV_SOMETHING_NEW: "x", OV_HOST_NOT_A_PROVIDER: "https://nowhere.test", PATH: "/usr/bin", HOME: "/root", VERCEL_TOKEN: "t", SUPABASE_ACCESS_TOKEN: "t" });
    expect(Object.keys(runtime).sort()).toEqual(Object.keys(STAGING).sort());
    for (const n of Object.keys(runtime)) expect(RUNTIME_ALLOWLIST.has(n)).toBe(true);
  });

  it("marks every credential among them sensitive", () => {
    for (const n of ["OV_STATE_SECRET", "SUPABASE_SECRET_KEY", "AI_GATEWAY_API_KEY"]) expect(SENSITIVE_RUNTIME.has(n)).toBe(true);
    for (const n of RUNTIME_ALLOWLIST) if (/_SECRET$|_API_KEY$/.test(n)) expect(SENSITIVE_RUNTIME.has(n), n).toBe(true);
  });

  it("resolves the X, Gmail and GA4 emulators in staging from the operator's settings", () => {
    const runtime = runtimeEnvFrom(STAGING);
    expect(productionBaseUrl("x", runtime, "emulator")).toBe("https://x.emulator.overvoid.test");
    expect(productionBaseUrl("gmail", runtime, "emulator")).toBe("https://gmail.emulator.overvoid.test");
    expect(productionBaseUrl("ga4", runtime, "emulator")).toBe("https://ga4.emulator.overvoid.test");
    const open = hostIssues(runtime, "emulator").map((h) => h.hostKey);
    expect(open).not.toContain("x");
    expect(open).not.toContain("gmail");
    expect(open).not.toContain("ga4");
  });

  it("installs no empty setting: a host left unset stays reported as needing an emulator", () => {
    const runtime = runtimeEnvFrom({ ...STAGING, OV_HOST_YOUTUBE: "" });
    expect(Object.values(runtime)).not.toContain("");
    expect(runtime.OV_HOST_YOUTUBE).toBeUndefined();
    expect(hostIssues(runtime, "emulator").find((h) => h.hostKey === "youtube")?.fix).toMatch(/set OV_HOST_YOUTUBE to the emulator's https URL/);
  });

  it("still refuses a live provider or Legiit host in staging, however it is supplied", () => {
    for (const [name, url, key] of [["OV_HOST_X", "https://api.x.com", "x"], ["OV_HOST_GMAIL", "https://gmail.googleapis.com", "gmail"], ["OV_HOST_GA4", "https://analyticsdata.googleapis.com", "ga4"], ["OV_HOST_LEGIIT", "https://legiit.com", "legiit"]] as const) {
      const runtime = runtimeEnvFrom({ ...STAGING, [name]: url });
      expect(() => productionBaseUrl(key, runtime, "emulator")).toThrow(RealHostOutsideProduction);
      expect(hostIssues(runtime, "emulator").find((h) => h.hostKey === key)?.fix).toMatch(/a real provider or Legiit host: outside production every provider host is an emulator/);
    }
  });

  it("never installs the deploy command's own settings on the host", () => {
    const runtime = runtimeEnvFrom({ ...STAGING, OV_AUTHORIZED_TARGET: "{}", OV_DEPLOY_DATABASE_URL: "postgres://deploy", OV_DATABASE_URL: "postgres://app" });
    expect(runtime.OV_AUTHORIZED_TARGET).toBeUndefined();
    expect(runtime.OV_DEPLOY_DATABASE_URL).toBeUndefined();
    expect(runtime.OV_DATABASE_URL).toBeUndefined();
  });
});
