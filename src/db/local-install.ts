/**
 * Install a database on this machine for the private evaluations (pnpm eval:gate, eval:models and eval:recruitment),
 * exactly as an installation writes it: the environment identity, operating choices, priorities, scoring model,
 * products, schedules and roles (bootstrap.ts), and the provider rates from config/cost-rates.json, validated as the
 * deploy validates them and stored as the cost.rates setting. Without the rates every cost in the evaluations reads
 * unknown and model selection cannot rank by cost per usable answer. Only the test and simulation environments, and
 * only a database on this machine: staging and production are installed by pnpm overvoid:deploy, which first proves
 * the target is the authorized one. One transaction: a rates file that fails validation leaves nothing written.
 */
import pg from "pg";
import { bootstrap } from "./bootstrap";
import { parseCostRates, type CostRates } from "../core/cost-rates";
import { canonicalJson } from "../core/canonical";
import type { HostFacts } from "../core/choice-seed";

export interface LocalInstall {
  env: "test" | "simulation";
  projectRef: string;
  /** The committed rates record (config/cost-rates.json), as parsed JSON. */
  costRates: unknown;
  now: Date;
}

export interface LocalInstallReport {
  env: string;
  projectRef: string;
  /** Whether the stored cost.rates setting changed (false when it already held exactly these rates). */
  ratesChanged: boolean;
  /** The rates as stored, read back from the database after the install. */
  storedRates: CostRates;
}

const LOCAL_HOSTS = ["127.0.0.1", "localhost", "::1", "[::1]"];

export function assertLocal(url: string): void {
  const host = new URL(url.replace(/^postgres(ql)?:/, "http:")).hostname;
  if (!LOCAL_HOSTS.includes(host)) throw new Error(`--install installs a database on this machine only, not ${host}`);
}

export async function installLocal(c: pg.Client | pg.PoolClient, input: LocalInstall): Promise<LocalInstallReport> {
  if (input.env !== "test" && input.env !== "simulation") throw new Error("--install takes test or simulation; staging and production are installed by pnpm overvoid:deploy");
  if (!input.projectRef) throw new Error("--install needs --project-ref <name> (the OV_PROJECT_REF the evaluations will run with)");
  // Validated before anything is written: a rate with no source or date is refused, never installed.
  const rates = parseCostRates(input.costRates);
  // No scheduler runs against a local evaluation database; the host facts only label the record the installation writes.
  const facts: HostFacts = {
    name: "local-evaluation",
    minPulseSeconds: 60,
    maxFunctionSeconds: 300,
    source: { url: "https://github.com/parallax1978/legiit-overvoid/blob/claude/friendly-cori-plqhyf/scripts/migrate.ts", title: "Local evaluation install (no scheduler)", readAt: input.now.toISOString().slice(0, 10), applicability: "local evaluation database only; no pulse runs against it" },
  };
  await c.query("begin");
  try {
    await bootstrap(c, { env: input.env, projectRef: input.projectRef, host: facts, now: input.now });
    const cur = (await c.query(`select value from ov.settings where key = 'cost.rates'`)).rows[0]?.value ?? null;
    const ratesChanged = canonicalJson(cur) !== canonicalJson(rates);
    if (ratesChanged) await c.query(`insert into ov.settings (key, value) values ('cost.rates', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(rates)]);
    await c.query("commit");
    const storedRates = (await c.query(`select value from ov.settings where key = 'cost.rates'`)).rows[0]!.value as CostRates;
    return { env: input.env, projectRef: input.projectRef, ratesChanged, storedRates };
  } catch (e) {
    await c.query("rollback");
    throw e;
  }
}
