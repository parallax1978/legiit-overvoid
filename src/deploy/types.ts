/**
 * The deploy command's ports (plan section 14). The command installs Overvoid only into the isolated target Chris
 * authorized for an environment: the host project and the database are both named in that record, by id, and anything
 * else is refused before a single change. Credentials, reachability and deployment grant no publishing rights: the
 * command records no account grant, and marketing starts per account only once a person grants it on the dashboard and
 * its operations pass their read-only checks.
 */
import type { HostFacts } from "../core/choice-seed";
import type { Stage } from "../web/dashboard/read";

export type DeployEnv = "staging" | "production";

/** What Chris authorized for one environment (OV_AUTHORIZED_TARGET), compared with what the host and database report. */
export interface AuthorizedTarget {
  env: DeployEnv;
  host: "vercel";
  /** The host project as its API reports it: id, name and the account or team that owns it. */
  project: { id: string; name: string; accountId: string };
  /** The host plan, which sets the scheduler's minimum interval (the host's own documentation, HostPort.facts). */
  plan: string;
  /**
   * The database's project reference (OV_PROJECT_REF), recorded in ov.env_identity at installation: on Supabase the
   * project reference its connection strings carry, elsewhere the database's own name. Both the migration and the
   * runtime connection must reach this database before anything is written.
   */
  databaseRef: string;
  /** The public origin the app serves this environment at; the pulse, recovery route and installation proof use it. */
  appUrl: string;
  /** Domains the host project may carry. A domain outside this list means the project is not the isolated one. */
  domains: string[];
}

export interface HostProject {
  id: string;
  name: string;
  accountId: string;
  domains: string[];
}

/** One hosting provider. Every call is idempotent; none prints or returns a secret's value. */
export interface HostPort {
  readonly kind: AuthorizedTarget["host"];
  /** The host's documented limits for the authorized plan, with source and date (operating-choice basis, OD-20). */
  facts(plan: string): HostFacts;
  /** Read-only: the project the host credentials reach, with the domains it carries. */
  project(): Promise<HostProject>;
  /** Set the production environment's runtime settings (upsert). Names in `sensitive` are stored write-only. */
  setEnv(vars: Record<string, string>, sensitive: ReadonlySet<string>): Promise<void>;
  /** Build and deploy the app to production with the pulse registered on the host scheduler at `pulseCron`. */
  deploy(input: { pulseCron: string; pulsePath: string }): Promise<{ reference: string }>;
}

export type StepOutcome = "done" | "unchanged" | "pending" | "refused";

export interface StepResult {
  step: string;
  outcome: StepOutcome;
  detail: string;
}

export interface DeployReport {
  env: DeployEnv;
  ok: boolean;
  steps: StepResult[];
  /** What stays pending, each with what it waits for. Pending items never block other work. */
  pending: string[];
  appUrl: string | null;
  /**
   * The operating stages read from the database once the installation is proven (plan sections 14 and 19), each with
   * its evidence and evidence class or what it waits for; empty when the command stopped before that. A successful
   * installation normally reports activation, and every stage after it, as pending.
   */
  stages: Stage[];
}

export class DeployRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeployRefused";
  }
}
