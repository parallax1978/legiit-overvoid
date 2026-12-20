import { describe, expect, it } from "vitest";
import { cronFor, parseAuthorizedTarget } from "./deploy";
import { DeployRefused } from "./types";

describe("deploy command helpers", () => {
  it("registers a pulse period only with an exact five-field cron expression", () => {
    expect([60, 300, 900, 3600, 7200, 21_600, 86_400].map(cronFor)).toEqual(["* * * * *", "*/5 * * * *", "*/15 * * * *", "0 * * * *", "0 */2 * * *", "0 */6 * * *", "0 0 * * *"]);
    for (const s of [30, 90, 420, 5400, 25_200, 172_800]) expect(() => cronFor(s)).toThrow(DeployRefused);
  });

  it("reads the authorized target, refusing an incomplete or non-https record", () => {
    const ok = { env: "production", host: "vercel", plan: "pro", databaseRef: "abcd", appUrl: "https://overvoid.example.com/path", project: { id: "prj_1", name: "legiit-overvoid", accountId: "team_1" }, domains: ["Overvoid.Example.com"] };
    expect(parseAuthorizedTarget(JSON.stringify(ok))).toEqual({ ...ok, appUrl: "https://overvoid.example.com", domains: ["overvoid.example.com"] });
    expect(parseAuthorizedTarget("")).toBeNull();
    expect(parseAuthorizedTarget(undefined)).toBeNull();
    expect(() => parseAuthorizedTarget(JSON.stringify({ ...ok, appUrl: "http://overvoid.example.com" }))).toThrow(/https/);
    expect(() => parseAuthorizedTarget(JSON.stringify({ ...ok, env: "test" }))).toThrow(/staging or production/);
    expect(() => parseAuthorizedTarget(JSON.stringify({ ...ok, host: "netlify" }))).toThrow(/vercel/);
    expect(() => parseAuthorizedTarget(JSON.stringify({ ...ok, project: { name: "x", accountId: "y" } }))).toThrow(/project\.id is missing/);
  });
});
