# Legiit Overvoid

A private, always-on marketing department for Legiit.com. On every scheduler pulse it asks its own database what is due: a source to scan, an opportunity to judge, an asset to produce, a post to send, a result to collect. It discovers, decides, produces, sends through each provider's real API, confirms delivery independently, measures, learns and acts again, around the clock, with no open terminal, laptop or chat window.

What it will never do, whatever any model, instruction, experiment or approval says: recruit new freelancers or sellers for Legiit (owner decisions 9 to 12). What waits for a person: every reply or requested item (review A), every change to something already published (review B), every message proposing Chris as a guest or speaker (rule C, Chris only), and every ad campaign, paid promotion or purchase (its own approval). Everything else runs under standing per-account grants. The 30 owner decisions are in [CLAUDE.md](CLAUDE.md) and [docs/BRIEF.md](docs/BRIEF.md) and control everything below.

| Read this | For |
|---|---|
| [docs/OWNER-GUIDE.md](docs/OWNER-GUIDE.md) | Chris and staff: first activation, grants, decisions, costs, stopping everything, what a month with no input looks like |
| [docs/OWNER-CONNECTIONS.md](docs/OWNER-CONNECTIONS.md) | The ordered, one-time account checklist for a non-developer |
| [docs/COVERAGE.md](docs/COVERAGE.md) | What runs on each network, what blocks it, and the tests that prove it (generated) |
| [docs/AUTONOMY-REPORT.md](docs/AUTONOMY-REPORT.md) | The unattended-month evidence: simulated, sandbox and production kept apart |
| [docs/OPERATING-COSTS.md](docs/OPERATING-COSTS.md) | Dated rates, measured workload, how to see real usage |
| [docs/LEGIIT-OVERVOID-DEVELOPER-HANDOFF.md](docs/LEGIIT-OVERVOID-DEVELOPER-HANDOFF.md) | The message and tickets for Legiit's developers, and the zip |
| [docs/PLAN.md](docs/PLAN.md), [docs/DECISIONS.md](docs/DECISIONS.md), [docs/REQUIREMENTS-LEDGER.md](docs/REQUIREMENTS-LEDGER.md) | The approved plan, engineering decisions with evidence, and every requirement mapped to code and tests |
| [BUILD_STATUS.md](BUILD_STATUS.md) | Where the build stands, what is pending and why |

## How it is built

- **One app, one database per environment.** Next.js (App Router) on Vercel, Postgres on Supabase (Auth, Vault, Storage), durable job runs on Vercel Workflows, models through the AI SDK and the provider Chris configures (AI Gateway is the reference adapter). Each provider-specific piece sits behind a small interface (`src/runtime`, `src/deploy`, `src/media`, `src/roles/model.ts`), so another host or provider is another adapter, not a rewrite. Chris chooses hosting and APIs (OD-25).
- **The database is the only business truth.** One `jobs` table is the only scheduler and the only retry authority. The host's scheduler calls `/api/tick` at the recorded pulse interval; the tick claims due jobs fairly and starts one short durable run per job. A wait is a row with a due time, so pauses and redeploys act at once.
- **Sending goes through an outbox.** An action is inserted once under a unique key, every applicable approval is rechecked and consumed in the same transaction, then one provider call is made. An unknown outcome is reconciled with the provider and never resent blindly; only the reconciler, under its own database role, can record a delivery.
- **One policy engine** (`src/core/policy`) checks every send at dispatch and at every retry: the grant, the seller rule (four gates, in code, not a setting), reviews A and B, rule C, purchase approval, claims, rights, consent and suppression, and the current operating choices.
- **Operating values rest on records.** The frequencies, volumes, spacing, cooldowns, timing, thresholds and shares the schedulers and senders read (including the scheduler interval) are versioned operating-choice records with their basis, source, date and change trigger (`src/core/operating-choices.ts`, OD-20); a value without a record is refused. The learning loop's comparison window, trial length and horizon are records too (`learning.compare_window_days`, `learning.trial_days`, `learning.horizon_days`). A trial is concluded only on verified results that used its value, with the recorded minimum sample on each side; otherwise it stays a limited, labelled trial.
- **One real visit counts once.** Where GA4, Clicky and the first-party tag overlap on a site, only the source ranked first by `measurement.visit_source_precedence` counts; the others' totals stay in the report (`visits.bySource`) for diagnosis. A site no source covers reads unknown, never zero.
- **An independent monitor** runs as a database timer (`pg_cron` + `pg_net`), apart from the scheduler: it recovers a missed pulse through `/api/recover` and posts one alert per incident straight from the database to the destination Chris chooses.

Repository layout: `src/app` (dashboard, API routes), `src/core` (policy, priorities, operating choices, scoring, measurement arithmetic), `src/engine` (tick, claims, outbox, reconciler, pipeline, learning), `src/families` (the 22 marketing families), `src/providers` (one folder per provider, operations tagged with spend effect and the kinds of action they carry), `src/roles` (role harness, model port), `src/connections` (OAuth and keys), `src/measurement`, `src/media`, `src/deploy`, `agent` (the optional CMO chat), `supabase/migrations`, `packages` (emulators, simulated world, independent judge, tracking tag), `evals` (the private model gate), `tests`, `scripts`, `docs`.

## Set up and run locally

Requirements: Node 26 and pnpm 10.28 (via Corepack), Postgres 16 binaries for the local test database, Chromium for the browser tests. Nothing here needs a credential or reaches a real provider: every provider is an emulator built from its published documentation.

```bash
corepack enable
```

```bash
pnpm install --frozen-lockfile
```

```bash
scripts/local-pg.sh start
```

```bash
pnpm verify
```

`pnpm verify` runs, in order: the secret scan, lint, types, the coverage-manifest and requirement-ledger checks, unit and contract tests, database tests with the 22 family acceptance cases and the five owner-decision suites, the scenarios (the unattended month with its broken variants, recovery, boundaries, learning quality, commissioning), the production build and the browser tests. A step whose prerequisite is missing is reported as "not run" with its command, never as passed. Single steps: `pnpm verify --only db`, `pnpm verify --skip browser`.

Other commands:

| Command | What it does |
|---|---|
| `pnpm sim:30d --seed <n>` | Reproduces the unattended month against the simulated world with every review left unanswered; prints the independent judge's verdict and writes `docs/autonomy/sim-<n>.{json,md}` |
| `pnpm test:unit`, `pnpm test:db`, `pnpm test:scenarios` | One test project (database and scenario projects need the local Postgres) |
| `OV_CHROMIUM_PATH=/opt/pw-browsers/chromium pnpm test:browser` | Browser tests on phone and desktop sizes (after `pnpm build`) |
| `pnpm eval:gate` | The private real-model gate on the configured model provider; reports "not run" without one (`--fresh` reruns every candidate even where a certificate exists) |
| `pnpm eval:models` | The same workload through the automatic model selector and fixed-model baselines: quality, failures, escalations, latency and cost per successful result, with one selection trace per behaviour |
| `pnpm eval:recruitment` | The recruitment test sets and payload cases through the code rule, the seller-rule classifier, the independent reviewer and the combined workflow; disqualifies any route that lets recruitment through (`--freeze <set>` freezes a fresh set before its first run) |
| `pnpm eval:cmo` | The CMO chat's conversation tests, on `OV_CMO_MODEL` graded by `OV_CMO_JUDGE_MODEL`; exits with an error when either is missing |
| `pnpm coverage:manifest` | Regenerates `coverage/manifest.json`, its schema, `docs/COVERAGE.md` and `docs/OWNER-CONNECTIONS.md` (`--check` in CI) |
| `pnpm contracts:build`, `pnpm contract:bundle` | Regenerate the machine-readable Legiit-side contracts (OpenAPI, the tag event schema, fixtures) and the standalone checker `docs/contracts/tools/overvoid-contract-check.mjs` (`--check` in CI) |
| `pnpm handoff:zip` | Writes `dist/legiit-overvoid-developer-handoff.zip` for Legiit's developers: the handoff document, the contracts, fixtures, checker and tracking tag, with a SHA-256 manifest (`--check` in `pnpm verify`) |
| `pnpm contract:check` | Checks a Legiit-side interface against its contract, read-only (GET only); see the "Machine-readable contract" section of each document in `docs/contracts/` |
| `pnpm ledger` | Regenerates `docs/REQUIREMENTS-LEDGER.md` from `coverage/ledger.json` (`--check` in CI) |
| `pnpm tag:build` | Rebuilds the tracking tag release file (`--check` in CI) |
| `pnpm handoff:zip` | Builds the developer handoff zip from the final code (see the handoff document) |
| `pnpm overvoid:deploy --env staging\|production` | Installs, updates and proves activation on the authorized target |

### Evaluations on isolated local Postgres

The three evaluations call the model provider and models Chris configured, with synthetic test data, against a local database installed exactly as an installation would install it. Every publishing, email and marketing provider stays an emulator, the calls are recorded as simulation, and nothing is sent. Without a provider each one reports "not run" and exits 0, so `pnpm verify` can run without credentials; "not run" is never a pass.

```bash
scripts/local-pg.sh start
```

```bash
createdb -h 127.0.0.1 -p 54329 -U postgres overvoid_eval
```

```bash
DATABASE_URL=postgres://postgres@127.0.0.1:54329/overvoid_eval pnpm db:migrate --install test --project-ref local-eval
```

The install also loads the provider rates from `config/cost-rates.json` into the database (`cost.rates`), reads them back and prints them; every cost the evaluations show is priced from those stored rows (D-045).

Then, with the provider's key in the environment from the secret store (never typed into chat or a file in the repository) and the model ids Chris chose:

```bash
export OV_DATABASE_URL=postgres://postgres@127.0.0.1:54329/overvoid_eval OV_ENV=test OV_PROJECT_REF=local-eval OV_MODEL_PROVIDER=gateway OV_MODEL_CANDIDATES='{"default":["<model a>","<model b>"]}'
```

```bash
pnpm eval:gate --fresh
```

```bash
pnpm eval:recruitment
```

```bash
pnpm eval:recruitment --combinations
```

```bash
pnpm eval:models --against anthropic/claude-opus-5.5
```

Run the gate first: only certified models take the others. `--combinations` pairs every certified classifier with every certified reviewer, the fallback pairs included, from each model's actual answers. `--against` names the model the automatic route is compared with (otherwise the strongest certified candidate), and `--workload <sim.json>` names the simulated month whose role runs price the monthly estimate (default `docs/autonomy/sim-20270118.json`). Each run prints the calls it made per model, their tokens and estimated cost, and the provider's actual charge from its balance where it reports one. A check with no verdict, or a task no certified model could take, is never counted as passed: the run says INCOMPLETE and exits 1. `--install` takes only `test` or `simulation` and only a database on this machine; staging and production are installed by `pnpm overvoid:deploy`.

Where the provider's key is added by an HTTPS proxy rather than set in the environment (as in a hosted coding session), set `NODE_USE_ENV_PROXY=1` so Node's built-in fetch goes through the proxy, and give the SDK a placeholder key (`AI_GATEWAY_API_KEY=proxy-injected`); the proxy replaces it.

## Environments

| Environment | Where | Evidence it produces |
|---|---|---|
| `test`, `simulation` | Local Postgres, emulators, a fake clock | `simulated`; never enters production learning or an operating choice (OD-23) |
| `staging` | Its own Vercel project and its own Supabase project, emulator hosts only | `sandbox` |
| `production` | The one isolated target Chris authorizes | `live` |

Separation is enforced in code, not by convention: an environment identity row is checked when adapters start, emulator hosts are refused in production and real provider hosts everywhere else, a production database refuses simulated and sandbox rows by constraint, and the deploy command refuses any target other than the one recorded in `OV_AUTHORIZED_TARGET` for that environment. Staging and production never share a database, project or credential. A staging path needs only a second Vercel project and a second Supabase project (about $10 a month of extra compute on Supabase Pro as read 2026-12-19; see the cost document).

## Deploy

Deployment needs Chris's explicit authorization of one isolated target per environment. Credentials, reachability and deployment grant no publishing rights (OD-28). The command never creates projects, changes plans, billing or credit balances.

1. **Authorize the target.** Record it in `OV_AUTHORIZED_TARGET` (shape in [.env.example](.env.example)): host `vercel`, plan, project id, name and account id, database ref, app URL and every domain the project may serve. Preflight refuses, before any change, a project or database that is not this one, a database holding another product's tables or functions, and a project carrying any other domain.
2. **Run it** from a shell that reaches Vercel and the Supabase Management API: an operator's session where the network supplies those credentials (as the build session's does), or one with `VERCEL_TOKEN` and `SUPABASE_ACCESS_TOKEN` set for that run only. Nothing else is required: no direct database connection, no GitHub secret and no GitHub Action (D-052).

```bash
pnpm overvoid:deploy --env production
```

**How it reaches each system (D-052).** Database work goes through the Supabase Management API of the authorized project: every transaction is one atomic request, every request after the preflight is refused unless it reaches the database the preflight identified (system identifier, OID and name), and secrets travel only as bind parameters, never in SQL text the database could log. The app connects as its own login role, `ov_runtime`, which holds no rights of its own and may only switch into the seven runtime roles; its password is generated by the command, set from a SCRAM verifier, kept in the database vault and installed on Vercel as a sensitive setting. The app is uploaded with the Vercel CLI as one archive. On Vercel the AI Gateway is reached with the deployment's own OIDC token, so no gateway key is installed. Settings reach the host only from an explicit allowlist (`src/deploy/runtime-env.ts`). A direct database connection still works (`OV_DEPLOY_DATABASE_URL` and `OV_DATABASE_URL`), with both connections identified before any write.

Before any write, preflight identifies the database (the Supabase project ref, then the database's system identifier, OID and name) and refuses a wrong or mismatched database, even an empty one; bootstrap checks again. The command runs preflight → migrations → installation → the pulse interval and its registration on the host's scheduler → secrets into the database vault and the host's settings → the app → the database monitor's timer → a proof step (a fresh heartbeat, a monitor check, each connection's health) → a report of what is done and what is pending. An install that succeeds is reported as installed, not activated: activation needs a grant, a passing operation check on that account and a certified model, and unattended operation needs two separate scheduled cycles plus a recovered missed run or confirmed alert (the deploy's manual pulse never counts). Every step is idempotent: running it again changes nothing, and after an interruption it resumes. Nobody has to keep a terminal open: the scheduler, the jobs and the monitor all run on the host and the database.

**Safe activation order:** staging with emulators → production with publishing inactive (no grant) → connect accounts and record grants on the dashboard → each operation's read-only checks and the private model gate → eligible original work starts by itself; replies, changes to published content and speaking pitches wait for their decisions, and purchases for their approvals → the monitor check (a deliberately missed pulse is recovered once or alerted once) → the first real delivery, confirmed by a signed-out view or provider evidence. **Canary:** grant one account first and watch its first deliveries reach "verified" before granting the rest; a grant is per account and per operation, so widening is one more grant, never a redeploy.

## Operating it

- **Migrations** are forward-only, expand-then-contract (`supabase/migrations`, applied by the deploy command or `DATABASE_URL=… pnpm db:migrate`), so the previous app version keeps running against the new schema.
- **Rollback.** Restore the previous deployment from the Vercel dashboard (Deployments → the previous one → Promote) or run the deploy command at the previous commit; the schema stays compatible. Playbooks, role instructions and operating choices are versioned rows that roll back automatically when a change underperforms; a rollback that would change published content goes to review B like any other change.
- **Backups.** The database provider's backups cover all business state (Supabase: daily backups on paid plans, point-in-time recovery as an add-on, per its documentation). Durable-run history is execution detail and can be lost without losing business state. Test a restore into the staging project, never into production.
- **Monitoring.** The dashboard's Status section shows the last pulse, the monitor's last check, the four freshness clocks per channel (last source check, opportunity, publication, results collection), open incidents, isolated job classes and the dead-letter list with selective replay. The database monitor alerts once per incident to the destination set under Accounts → Alerts (`OV_ALERT_URL` on the host is only the fallback for an installation that has never set one there); the scheduler alerts directly if the database or the monitor's heartbeat is unreachable. Pending reviews are never counted as an outage or as starvation.
- **Incident response.** An incident says what was tried and what happens if nobody answers. Most need nothing: a transient fault backs off, a missed pulse is recovered, an expired token degrades only its channel with one exception naming the smallest fix (reconnect on the dashboard). To stop everything at once, use Pause on the dashboard (organisation, campaign, account, channel or spend category); recovery never undoes a deliberate pause.
- **Key rotation.** Provider tokens live in the database vault and are rotated by reconnecting the account on the dashboard (Accounts → Disconnect, then connect again); OAuth refresh happens automatically where the provider supports it and the expiry watch warns once before a hard expiry. Integration keys, OAuth app details, webhook addresses and tracking ids: replace them on the integration's own screen under Accounts. They are stored in the vault and take effect within seconds, without a deploy (D-069). Infrastructure settings (`CRON_SECRET`, `OV_RECOVERY_TOKEN`, `OV_STATE_SECRET`): set the new value in the shell and rerun the deploy, which updates the vault and the host together. A leaked key: revoke it at the provider first, then reconnect.
- **Costs.** The dashboard's Costs section shows usage and cost by provider for the last 30 days, from each provider's own usage report where one exists and otherwise from the app's counters, labelled as estimates; unknown is shown as unknown, never as zero. Routine metered use needs no budget or approval; an unusual spike isolates only that job class with one exception. Ad spend is a separate category. Provider plans, billing and credit purchases are Chris's alone and happen outside Overvoid (OD-26). See the cost document.
- **Advertising approvals.** Every ad campaign, paid promotion or purchase is a fixed proposal version approved in "Decisions waiting" after a second sign-in step; the approval is rechecked and consumed in the launch transaction, the campaign is created paused with a platform-enforced total budget and end date and read back before it is enabled. Restarts, increases, extensions and reallocation need a fresh approval. Unrelated campaigns are never touched (OD-27). The approved maximum includes charges billed on top; until an ad account's share of such charges is recorded (`paid.charges_on_top`, from its billing evidence) a purchase on it waits unexecuted, because the maximum cannot be guaranteed. A pause does not stop ads already running; revoke the approval to stop one.

## Contributing

Work on a branch, keep `pnpm verify` green, and keep the owner decisions word for word where they are persisted (a ledger test fails otherwise). Add no functionality, restriction or approval step beyond the brief and the owner decisions. No secrets in Git, logs, prompts, fixtures or documents: the secret scan runs in CI.
