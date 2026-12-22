/**
 * Contract test of the Vercel host adapter against Vercel's documented REST API and CLI (read 2026-12-20): the
 * requests it sends and how it reads the answers, with a double that answers as the documentation describes.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { VercelHost, cliEnv, spawnRunner, vercelFacts, type Runner } from "./vercel";

interface Seen {
  method: string;
  url: URL;
  auth: string | null;
  body: unknown;
}

function vercelApi(answers: (s: Seen) => { status: number; body: unknown }) {
  const seen: Seen[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const s: Seen = { method: req.method, url: new URL(req.url), auth: req.headers.get("authorization"), body: req.body ? JSON.parse(await req.text()) : null };
    seen.push(s);
    const a = answers(s);
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { seen, fetch: f };
}

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

describe("Vercel host adapter", () => {
  it("reads the project and every page of its domains, sending the team id for a team account", async () => {
    const api = vercelApi((s) => {
      if (s.url.pathname === "/v9/projects/prj_1") return { status: 200, body: { id: "prj_1", name: "legiit-overvoid", accountId: "team_abc", framework: "nextjs" } };
      if (s.url.pathname === "/v9/projects/prj_1/domains") {
        return s.url.searchParams.get("until") === "1700000000000"
          ? { status: 200, body: { domains: [{ name: "overvoid.example.com", apexName: "example.com", projectId: "prj_1", verified: true }], pagination: { count: 1, next: null, prev: 1700000000001 } } }
          : { status: 200, body: { domains: [{ name: "legiit-overvoid.vercel.app", apexName: "vercel.app", projectId: "prj_1", verified: true }], pagination: { count: 1, next: 1700000000000, prev: null } } };
      }
      return { status: 404, body: { error: { code: "not_found", message: "no such route" } } };
    });
    const host = new VercelHost({ token: "tok-test-only", projectId: "prj_1", accountId: "team_abc", root: "/nonexistent", fetch: api.fetch });
    expect(await host.project()).toEqual({ id: "prj_1", name: "legiit-overvoid", accountId: "team_abc", domains: ["legiit-overvoid.vercel.app", "overvoid.example.com"] });
    expect(api.seen.map((s) => [s.method, s.url.pathname, s.url.searchParams.get("teamId"), s.url.searchParams.get("limit"), s.url.searchParams.get("until")])).toEqual([
      ["GET", "/v9/projects/prj_1", "team_abc", null, null],
      ["GET", "/v9/projects/prj_1/domains", "team_abc", "100", null],
      ["GET", "/v9/projects/prj_1/domains", "team_abc", "100", "1700000000000"],
    ]);
    expect(api.seen.every((s) => s.url.origin === "https://api.vercel.com" && s.auth === "Bearer tok-test-only")).toBe(true);
  });

  it("sends no team id for a personal account", async () => {
    const api = vercelApi((s) => (s.url.pathname.endsWith("/domains") ? { status: 200, body: { domains: [], pagination: { count: 0, next: null, prev: null } } } : { status: 200, body: { id: "prj_1", name: "p", accountId: "user_1" } }));
    await new VercelHost({ token: "t", projectId: "prj_1", accountId: "user_1", root: "/x", fetch: api.fetch }).project();
    expect(api.seen.every((s) => !s.url.searchParams.has("teamId"))).toBe(true);
  });

  it("upserts settings for production in one call, the sensitive ones as sensitive", async () => {
    const api = vercelApi(() => ({ status: 201, body: { created: [], failed: [] } }));
    const host = new VercelHost({ token: "t", projectId: "prj_1", accountId: "team_abc", root: "/x", fetch: api.fetch });
    await host.setEnv({ OV_ENV: "staging", CRON_SECRET: "c".repeat(64) }, new Set(["CRON_SECRET"]));
    expect(api.seen).toHaveLength(1);
    const s = api.seen[0]!;
    expect([s.method, s.url.pathname, s.url.searchParams.get("upsert"), s.url.searchParams.get("teamId")]).toEqual(["POST", "/v10/projects/prj_1/env", "true", "team_abc"]);
    expect(s.body).toEqual([
      { key: "OV_ENV", value: "staging", type: "encrypted", target: ["production"] },
      { key: "CRON_SECRET", value: "c".repeat(64), type: "sensitive", target: ["production"] },
    ]);
  });

  it("reports a refusal by status and Vercel's error code only, never the body it may echo", async () => {
    const api = vercelApi(() => ({ status: 403, body: { error: { code: "forbidden", message: "Not authorized for token tok-secret-123 on team_abc" } } }));
    const host = new VercelHost({ token: "tok-secret-123", projectId: "prj_1", accountId: "team_abc", root: "/x", fetch: api.fetch });
    const e = await host.project().catch((x: Error) => x);
    expect(e).toBeInstanceOf(Error);
    expect((e as Error).message).toBe("Vercel GET /v9/projects/prj_1 answered 403 (forbidden)");
    expect((e as Error).message).not.toContain("tok-secret-123");
  });

  /** A small repository with one commit by someone who is not the account's owner, and an uncommitted file beside it. */
  const repository = () => {
    const root = mkdtempSync(path.join(tmpdir(), "ov-vercel-"));
    roots.push(root);
    const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=Build Session", "-c", "user.email=build@example.test", "-c", "commit.gpgsign=false", ...a], { cwd: root, encoding: "utf8" }).trim();
    git("init", "-q", "-b", "work");
    writeFileSync(path.join(root, "app.txt"), "committed");
    git("add", "app.txt");
    git("commit", "-q", "-m", "one");
    writeFileSync(path.join(root, "app.txt"), "edited, not committed");
    writeFileSync(path.join(root, "secret.local"), "never uploaded");
    return { root, head: git("rev-parse", "HEAD"), history: () => git("log", "--format=%H %an") };
  };

  it("deploys an export of the exact commit, labelled with its own author, with the pulse in vercel.json and the project chosen by its ids", async () => {
    const { root, head, history } = repository();
    const before = history();
    const cli: Array<{ args: string[]; env: Record<string, string>; cwd: string; files: Record<string, string>; inGit: boolean }> = [];
    const run: Runner = async (cmd, args, o) => {
      if (cmd !== "pnpm") return spawnRunner(cmd, args, o);
      const dir = args[3]!;
      cli.push({ args, env: o.env, cwd: o.cwd, files: Object.fromEntries(readdirSync(dir).map((f) => [f, readFileSync(path.join(dir, f), "utf8")])), inGit: (await spawnRunner("git", ["rev-parse", "HEAD"], { cwd: dir, env: {} })).code === 0 });
      return { code: 0, stdout: "https://legiit-overvoid-9xk2.vercel.app\n", stderr: "Vercel CLI 69.6.0\n" };
    };
    const host = new VercelHost({ token: "tok", projectId: "prj_1", accountId: "team_abc", root, run, fetch: (async () => new Response("{}")) as typeof fetch });
    expect(await host.deploy({ pulseCron: "* * * * *", pulsePath: "/api/tick" })).toEqual({ reference: "https://legiit-overvoid-9xk2.vercel.app" });
    expect(cli).toHaveLength(1);
    const { args, env, cwd, files, inGit } = cli[0]!;
    expect([args.slice(0, 3), args.slice(4)]).toEqual([["exec", "vercel", "deploy"], ["--prod", "--yes", "--archive=tgz", "--meta", `overvoidCommit=${head}`, "--meta", "overvoidBranch=work", "--meta", "overvoidCommitAuthor=Build Session"]]);
    expect({ env, cwd, inGit }).toEqual({ env: { VERCEL_TOKEN: "tok", VERCEL_ORG_ID: "team_abc", VERCEL_PROJECT_ID: "prj_1" }, cwd: root, inGit: false });
    // Only what the commit holds, plus the pulse; the working folder's edits and local files stay out of it.
    expect(Object.keys(files).sort()).toEqual(["app.txt", "vercel.json"]);
    expect(files["app.txt"]).toBe("committed");
    expect(JSON.parse(files["vercel.json"]!)).toEqual({ $schema: "https://openapi.vercel.sh/vercel.json", crons: [{ path: "/api/tick", schedule: "* * * * *" }] });
    // The history is untouched and the export is gone.
    expect(history()).toBe(before);
    expect(existsSync(args[3]!)).toBe(false);
  });

  it("a failed deployment reports the CLI's last lines and no reference", async () => {
    const { root } = repository();
    const run: Runner = async (cmd, args, o) => (cmd === "pnpm" ? { code: 1, stdout: "", stderr: "Building...\nError: Command \"pnpm build\" exited with 1\n" } : spawnRunner(cmd, args, o));
    const host = new VercelHost({ token: "tok", projectId: "prj_1", accountId: "team_abc", root, run });
    await expect(host.deploy({ pulseCron: "* * * * *", pulsePath: "/api/tick" })).rejects.toThrow(/vercel deploy exited 1: Building\.\.\. \| Error: Command "pnpm build" exited with 1/);
  });

  it("the upload leaves out every local-only path Git ignores, and keeps the generated vercel.json", () => {
    // The CLI reads .vercelignore and its own defaults, never .gitignore (Vercel CLI 69.6.0, bundled source).
    const CLI_DEFAULTS = new Set([".git", ".cache", ".next", ".now", ".vercel", ".npmignore", ".gitignore", ".DS_Store", ".env.local", ".venv", "node_modules", "__pycache__", "venv"]);
    const lines = (file: string) => readFileSync(path.join(import.meta.dirname, "../..", file), "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
    const norm = (l: string) => l.replace(/^\//, "").replace(/\/$/, "");
    const uploadIgnores = new Set(lines(".vercelignore").map(norm));
    const gitOnly = lines(".gitignore").map(norm).filter((l) => l !== "vercel.json" && !CLI_DEFAULTS.has(l) && !uploadIgnores.has(l));
    expect(gitOnly).toEqual([]);
    expect(uploadIgnores.has("vercel.json")).toBe(false);
    expect([".env", ".env.*", ".pg"].every((l) => uploadIgnores.has(l))).toBe(true);
  });

  it("the CLI process gets the host token and none of Overvoid's own settings", () => {
    const env = cliEnv({ PATH: "/bin", HOME: "/root", OV_DATABASE_URL: "postgres://x", OV_DEPLOY_DATABASE_URL: "postgres://y", CRON_SECRET: "c", AI_GATEWAY_API_KEY: "k" }, { VERCEL_TOKEN: "tok" });
    expect(env).toEqual({ PATH: "/bin", HOME: "/root", VERCEL_TOKEN: "tok" });
  });

  it("the plan sets the scheduler's minimum, from the cron usage table", () => {
    expect([vercelFacts("hobby").minPulseSeconds, vercelFacts("pro").minPulseSeconds, vercelFacts("enterprise").minPulseSeconds]).toEqual([86_400, 60, 60]);
    expect(vercelFacts("pro").source.url).toBe("https://vercel.com/docs/cron-jobs/usage-and-pricing");
    expect(() => vercelFacts("team")).toThrow(/not one of hobby, pro, enterprise/);
  });
});
