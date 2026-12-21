/**
 * Apply the migrations to DATABASE_URL.
 *
 *   DATABASE_URL=… pnpm db:migrate
 *   DATABASE_URL=… pnpm db:migrate --install test --project-ref local-eval
 *
 * --install also installs a local database for the private evaluations (pnpm eval:gate, eval:models and
 * eval:recruitment): the environment identity, the operating-choice records, the priority record, the scoring model,
 * products, schedules and roles, exactly as an installation writes them (src/db/bootstrap.ts). It takes only the test
 * and simulation environments and only a database on this machine: staging and production are installed by
 * pnpm overvoid:deploy, which first proves the target is the authorized one. Nothing runs against the installed database
 * on a schedule; every provider stays an emulator outside production.
 */
import pg from "pg";
import { migrate } from "../src/db/migrate";
import { bootstrap } from "../src/db/bootstrap";
import type { HostFacts } from "../src/core/choice-seed";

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
  const host = new URL(url.replace(/^postgres(ql)?:/, "http:")).hostname;
  if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(host)) throw new Error(`--install installs a database on this machine only, not ${host}`);
}

const applied = await migrate(url);
console.log(applied.length ? `applied: ${applied.join(", ")}` : "nothing to apply");

if (install !== undefined) {
  // No scheduler runs against a local evaluation database; the host facts only label the record the installation writes.
  const facts: HostFacts = {
    name: "local-evaluation",
    minPulseSeconds: 60,
    maxFunctionSeconds: 300,
    source: { url: "https://github.com/parallax1978/legiit-overvoid/blob/main/scripts/migrate.ts", title: "Local evaluation install (no scheduler)", readAt: new Date().toISOString().slice(0, 10), applicability: "local evaluation database only; no pulse runs against it" },
  };
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("begin");
    await bootstrap(client, { env: install, projectRef: projectRef!, host: facts, now: new Date() });
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    await client.end();
  }
  console.log(`installed: ${install}/${projectRef} (environment identity, operating choices, priorities, roles)`);
}
