/**
 * The reference host (plan section 9): Vercel, through its REST API and CLI as documented (read 2026-12-20).
 * - Project: GET /v9/projects/{idOrName} (id, name, accountId); domains: GET /v9/projects/{idOrName}/domains.
 * - Settings: POST /v10/projects/{idOrName}/env?upsert=true, types "encrypted" or "sensitive", target production.
 * - Deploy: `vercel deploy --prod --yes` with VERCEL_TOKEN, VERCEL_ORG_ID and VERCEL_PROJECT_ID in the environment
 *   (the CLI's documented way to select a project in CI); stdout is the deployment URL, or JSON in non-interactive mode.
 * - What is uploaded: an export of the current commit, exactly, from a folder of its own (D-064). The CLI documents that a
 *   checkout can have no Git metadata; the deployment then carries the commit, branch and author as labels (`--meta`).
 * - Pulse: a `crons` entry in vercel.json, `{ path, schedule }`, run only on production deployments. Vercel sends
 *   CRON_SECRET as `Authorization: Bearer <CRON_SECRET>`; delivery is best effort and can repeat a run, which the tick
 *   already tolerates (D-005).
 * Nothing here changes a plan, a billing setting or a domain.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import type { HostFacts } from "../core/choice-seed";
import type { HostPort, HostProject } from "./types";

const API = "https://api.vercel.com";
const READ = "2026-12-20";
const CRON_DOC = "https://vercel.com/docs/cron-jobs/usage-and-pricing";
const DURATION_DOC = "https://vercel.com/docs/functions/configuring-functions/duration";

/** Shortest cron interval per plan, from Vercel's usage table ("Once per day" on Hobby, "Once per minute" on Pro and Enterprise). */
const MIN_PULSE: Record<string, { seconds: number; quote: string }> = {
  hobby: { seconds: 86_400, quote: "Hobby: 100 cron jobs, minimum interval once per day, precision within the scheduled UTC hour" },
  pro: { seconds: 60, quote: "Pro: 100 cron jobs, minimum interval once per minute, precision per-minute" },
  enterprise: { seconds: 60, quote: "Enterprise: 100 cron jobs, minimum interval once per minute, precision per-minute" },
};

export function vercelFacts(plan: string): HostFacts {
  const p = MIN_PULSE[plan];
  if (!p) throw new Error(`Vercel plan "${plan}" is not one of ${Object.keys(MIN_PULSE).join(", ")}`);
  return {
    name: `vercel-${plan}`,
    minPulseSeconds: p.seconds,
    // Jobs run as durable workflow steps with the default duration: 300 seconds with Fluid compute on every plan.
    maxFunctionSeconds: 300,
    source: { url: CRON_DOC, title: "Vercel cron jobs: usage and pricing", readAt: READ, applicability: `${p.quote}; function default duration 300 s on every plan (${DURATION_DOC})` },
  };
}

export type Runner = (cmd: string, args: string[], opts: { cwd: string; env: Record<string, string> }) => Promise<{ code: number; stdout: string; stderr: string }>;

/** The CLI builds on the host, so it needs none of Overvoid's own settings: database URLs and tokens stay in this process. */
const APP_KEYS = new Set(["CRON_SECRET", "AI_GATEWAY_API_KEY", "SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY"]);
export function cliEnv(base: Record<string, string | undefined>, extra: Record<string, string>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(base)) if (!k.startsWith("OV_") && !APP_KEYS.has(k)) out[k] = v;
  return { ...out, ...extra };
}

export const spawnRunner: Runner = (cmd, args, opts) =>
  new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: opts.cwd, env: cliEnv(process.env, opts.env) as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", reject);
    p.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });

export interface VercelOptions {
  token: string;
  projectId: string;
  /** The owning account or team (VERCEL_ORG_ID); a team id is also sent as `teamId` on API calls. */
  accountId: string;
  /** The repository root the CLI deploys from. */
  root: string;
  fetch?: typeof fetch;
  run?: Runner;
}

export class VercelHost implements HostPort {
  readonly kind = "vercel" as const;
  private readonly f: typeof fetch;
  private readonly run: Runner;
  constructor(private readonly o: VercelOptions) {
    this.f = o.fetch ?? fetch;
    this.run = o.run ?? spawnRunner;
  }

  facts(plan: string): HostFacts {
    return vercelFacts(plan);
  }

  private url(p: string, q: Record<string, string> = {}): string {
    const u = new URL(p, API);
    for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
    if (this.o.accountId.startsWith("team_")) u.searchParams.set("teamId", this.o.accountId);
    return u.toString();
  }

  private async call(method: string, p: string, q: Record<string, string> = {}, body?: unknown): Promise<any> {
    const res = await this.f(this.url(p, q), { method, headers: { authorization: `Bearer ${this.o.token}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await res.text();
    // Error bodies are reported by status and Vercel's own error code only: a body can echo what was sent.
    if (!res.ok) {
      let code = "";
      try {
        code = String(JSON.parse(text)?.error?.code ?? "");
      } catch {
        /* not JSON */
      }
      throw new Error(`Vercel ${method} ${p} answered ${res.status}${code ? ` (${code})` : ""}`);
    }
    return text ? JSON.parse(text) : null;
  }

  async project(): Promise<HostProject> {
    const id = encodeURIComponent(this.o.projectId);
    const p = await this.call("GET", `/v9/projects/${id}`);
    const domains: string[] = [];
    let until: string | null = null;
    for (let page = 0; page < 50; page++) {
      const r = await this.call("GET", `/v9/projects/${id}/domains`, { limit: "100", ...(until ? { until } : {}) });
      for (const d of r?.domains ?? []) domains.push(String(d.name));
      const next = r?.pagination?.next;
      if (!next) break;
      until = String(next);
    }
    return { id: String(p.id), name: String(p.name), accountId: String(p.accountId), domains };
  }

  async setEnv(vars: Record<string, string>, sensitive: ReadonlySet<string>): Promise<void> {
    const body = Object.entries(vars).map(([key, value]) => ({ key, value, type: sensitive.has(key) ? "sensitive" : "encrypted", target: ["production"] }));
    if (body.length) await this.call("POST", `/v10/projects/${encodeURIComponent(this.o.projectId)}/env`, { upsert: "true" }, body);
  }

  async deploy(input: { pulseCron: string; pulsePath: string }): Promise<{ reference: string }> {
    const git = async (...args: string[]) => {
      const g = await this.run("git", args, { cwd: this.o.root, env: {} });
      if (g.code !== 0) throw new Error(`git ${args[0]} exited ${g.code}: ${g.stderr.trim().slice(0, 200)}`);
      return g.stdout.trim();
    };
    // Exactly the commit, never the working folder: what runs is what the history shows, authorship unchanged (D-064).
    const [commit, author] = (await git("log", "-1", "--format=%H%n%an")).split("\n");
    const branch = await git("rev-parse", "--abbrev-ref", "HEAD");
    const tmp = mkdtempSync(path.join(tmpdir(), "overvoid-deploy-"));
    let r: Awaited<ReturnType<Runner>>;
    try {
      const source = path.join(tmp, "source");
      mkdirSync(source);
      await git("archive", "--format=tar", `--output=${path.join(tmp, "source.tar")}`, commit!);
      const x = await this.run("tar", ["-xf", path.join(tmp, "source.tar"), "-C", source], { cwd: tmp, env: {} });
      if (x.code !== 0) throw new Error(`tar exited ${x.code}: ${x.stderr.trim().slice(0, 200)}`);
      // The pulse is part of the deployment: vercel.json is written for this deploy (it is not committed), so the
      // schedule always matches the period recorded as scheduler.registered_pulse_seconds.
      writeFileSync(path.join(source, "vercel.json"), `${JSON.stringify({ $schema: "https://openapi.vercel.sh/vercel.json", crons: [{ path: input.pulsePath, schedule: input.pulseCron }] }, null, 2)}\n`);
      const labels = [`overvoidCommit=${commit}`, `overvoidBranch=${branch}`, `overvoidCommitAuthor=${author}`].flatMap((m) => ["--meta", m]);
      // One compressed upload instead of one request per file (the CLI's --archive=tgz).
      r = await this.run("pnpm", ["exec", "vercel", "deploy", source, "--prod", "--yes", "--archive=tgz", ...labels], {
        cwd: this.o.root,
        env: { VERCEL_TOKEN: this.o.token, VERCEL_ORG_ID: this.o.accountId, VERCEL_PROJECT_ID: this.o.projectId },
      });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
    if (r.code !== 0) {
      // Run without a terminal, the CLI also prints hints for coding tools, and some errors as JSON on stdout.
      const said = `${r.stdout}\n${r.stderr}`.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("<claude-code-hint") && !/^[{}[\],]+$/.test(l));
      throw new Error(`vercel deploy exited ${r.code}: ${said.slice(-6).join(" | ").slice(0, 700)}`);
    }
    const reference = r.stdout.match(/https:\/\/[^\s"]+/)?.[0] ?? r.stdout.trim().slice(0, 200);
    return { reference };
  }
}
