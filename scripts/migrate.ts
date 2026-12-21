/**
 * Apply the migrations to DATABASE_URL.
 *
 *   DATABASE_URL=… pnpm db:migrate
 *   DATABASE_URL=… pnpm db:migrate --install test --project-ref local-eval
 *
 * --install also installs a local database for the private evaluations (pnpm eval:gate, eval:models and
 * eval:recruitment): the environment identity, the operating-choice records, the priority record, the scoring model,
 * products, schedules and roles, exactly as an installation writes them (src/db/bootstrap.ts), and the provider rates
 * from config/cost-rates.json as the cost.rates setting (src/db/local-install.ts). It takes only the test
 * and simulation environments and only a database on this machine: staging and production are installed by
 * pnpm overvoid:deploy, which first proves the target is the authorized one. Nothing runs against the installed database
 * on a schedule; every provider stays an emulator outside production.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { migrate } from "../src/db/migrate";
import { assertLocal, installLocal } from "../src/db/local-install";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
const argv = process.argv.slice(2);
const flag = (f: string) => {
  const i = argv.indexOf(f);
  return i >= 0 ? argv[i + 1] : undefined;
};
const install = flag("--install");
const projectRef = flag("--project-ref");
if (install !== undefined) {
  if (install !== "test" && install !== "simulation") throw new Error("--install takes test or simulation; staging and production are installed by pnpm overvoid:deploy");
  if (!projectRef) throw new Error("--install needs --project-ref <name> (the OV_PROJECT_REF the evaluations will run with)");
  assertLocal(url);
}

const applied = await migrate(url);
console.log(applied.length ? `applied: ${applied.join(", ")}` : "nothing to apply");

if (install !== undefined) {
  const costRates = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "..", "config", "cost-rates.json"), "utf8")) as unknown;
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const r = await installLocal(client, { env: install, projectRef: projectRef!, costRates, now: new Date() });
    const models = Object.keys(r.storedRates.models ?? {});
    console.log(`installed: ${r.env}/${r.projectRef} (environment identity, operating choices, priorities, roles)`);
    console.log(`provider rates (cost.rates) ${r.ratesChanged ? "recorded" : "unchanged"}: ${models.length} model rate(s)${models.length ? ` (${models.join(", ")})` : ""}, read back from the database`);
  } finally {
    await client.end();
  }
}
