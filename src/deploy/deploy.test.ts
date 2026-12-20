import { describe, expect, it } from "vitest";
import { cronFor, databaseRefOf, parseAuthorizedTarget, reportLines } from "./deploy";
import { DeployRefused, type DeployReport } from "./types";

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

  it("reads the database a connection reaches from the connection itself: Supabase's project reference, else the database's own name", () => {
    const ref = "abcdefghijklmnopqrst";
    // Supabase's documented connection strings name the project in the host (direct and dedicated pooler) or in the
    // user (the shared pooler); the database itself is always called postgres there.
    expect(databaseRefOf(`postgresql://postgres:pw@db.${ref}.supabase.co:5432/postgres`, "postgres")).toBe(ref);
    expect(databaseRefOf(`postgresql://postgres:pw@db.${ref}.supabase.co:6543/postgres`, "postgres")).toBe(ref);
    expect(databaseRefOf(`postgres://postgres.${ref}:pw@aws-0-eu-central-1.pooler.supabase.com:6543/postgres`, "postgres")).toBe(ref);
    expect(databaseRefOf(`postgres://postgres.${ref}:pw@aws-0-eu-central-1.pooler.supabase.com:5432/postgres?sslmode=require`, "postgres")).toBe(ref);
    // Elsewhere the database is known by the name it reports, never by what the URL says.
    expect(databaseRefOf("postgres://postgres@127.0.0.1:54329/ov_e_1", "ov_e_1")).toBe("ov_e_1");
    expect(databaseRefOf("postgres://postgres@127.0.0.1:54329/alias", "ov_e_2")).toBe("ov_e_2");
    // A pooler user on a host that is not Supabase's pooler names nothing.
    expect(databaseRefOf(`postgres://postgres.${ref}:pw@pooler.example.com:6543/postgres`, "postgres")).toBe("postgres");
  });

  it("reports an installation that succeeded with activation still pending, and never calls it activated", () => {
    const report: DeployReport = {
      env: "staging", ok: true, appUrl: "https://overvoid-staging.example.test", steps: [],
      pending: ["publishing: no account is granted"],
      stages: [
        { key: "deployed", label: "Deployed", state: "done", evidence: "staging installed", waitingOn: null, evidenceClass: "sandbox" },
        { key: "activated", label: "Activated", state: "pending", evidence: null, waitingOn: "an account grant", evidenceClass: null },
        { key: "unattended", label: "Unattended operation verified", state: "pending", evidence: null, waitingOn: "the first scheduled cycle", evidenceClass: null },
      ],
    };
    const lines = reportLines(report);
    expect(lines[0]).toBe("Deploy (staging): installed and deployed at https://overvoid-staging.example.test. Activation pending, waiting on an account grant.");
    expect(lines).toContain("Stage Deployed: done (sandbox evidence): staging installed");
    expect(lines).toContain("Stage Activated: pending, waiting on an account grant");
    expect(lines).toContain("Pending: publishing: no account is granted");
    expect(lines.join("\n")).not.toMatch(/\bactivated at\b/i);
    const activated = reportLines({ ...report, stages: report.stages.map((x) => (x.key === "activated" ? { ...x, state: "done" as const, evidence: "x-legiit: x.posts.create (original)", waitingOn: null, evidenceClass: "sandbox" as const } : x)) });
    expect(activated[0]).toBe("Deploy (staging): installed and deployed at https://overvoid-staging.example.test. Activated: x-legiit: x.posts.create (original).");
    expect(reportLines({ ...report, ok: false, appUrl: null, stages: [] })[0]).toBe("Deploy (staging): installation not proven; nothing is claimed.");
  });
});
