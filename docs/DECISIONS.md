# Engineering decisions

Each entry records what was decided, the evidence it rests on, the date it was checked, and what would change it. Operating choices for marketing (frequencies, periods, thresholds) are not here: they live as versioned records in the operating-choice registry (`ov.operating_choices`), with their basis, because owner decision 20 requires every such value to carry its own evidence.

## D-001 Toolchain versions (checked 2026-12-19)

| Component | Version | Evidence |
|---|---|---|
| Node.js | 26.15.1 LTS | nodejs.org/dist/index.json, newest stable LTS line; SHA-256 checked against SHASUMS256.txt at install. eve requires Node 24 or later; the container default (22) is not used. |
| pnpm | 10.28.0 | Pinned through `packageManager`; activated with corepack. |
| Next.js | 16.5.3 | npm registry, latest. `next build` passed in a spike with TypeScript 7.1.2. |
| React, React DOM | 19.3.1 | Peer of Next 16.5. |
| TypeScript | 7.1.2 | Compatible with Next 16.5.3: a spike build passed (Next added `allowJs` and the `.next/types` includes itself). |
| Workflow SDK (`workflow`) | 5.13.1 | A durable run started with `start()` from `workflow/api` completed (status C in `workflow inspect runs`). |
| eve | 1.21.0 | Mounted with `withEve` from `eve/next`; `GET /eve/v1/health` answered 200 in the spike. |
| AI SDK (`ai`) | 7.1.15, `@ai-sdk/gateway` 4.0.176 | `generateText` with `Output.object({ schema })`; usage typed as `LanguageModelUsage`. The gateway package is a reference option only (owner decision 25): the model port accepts any AI SDK provider instance Chris configures. |
| zod | 4.6.7 | Schemas for every role output and API body. |
| pg | 8.23.1 | Plain Postgres client; no ORM, so business logic stays portable. |
| vite (vitest peer) | 8.4.4 | Installed explicitly because `auto-install-peers` is off. |
| vitest | 5.1.2 | Two projects: `unit` (no database) and `db` (local Postgres). |
| Playwright | 1.66.1 | Matches the preinstalled Chromium (`/opt/pw-browsers/chromium-1243`); never reinstalled. |
| @resvg/resvg-js | 2.6.2 | Deterministic SVG-to-PNG rendering for layouts; no browser needed. |
| qrcode / jsqr | 1.5.4 / 1.4.0 | Generate QR codes; decode them back in tests (deliverables are validated themselves). |

## D-002 Build order of the agent and the app

`eve build` must run before `next start`; without it the server stops with "eve production output is missing at .output/server/index.mjs". The root `build` script is therefore `eve build && next build`.

## D-003 Durable jobs: one retry authority

Workflow SDK steps that have side effects run with automatic step retry disabled (`step.maxRetries = 0`). The `ov.jobs` table owns attempts, leases and backoff, so a provider call can never be repeated by two retry systems. Production runs each claimed job as one short durable run; tests and the simulation run the same handlers in an in-process executor with a fake clock. Any proxy or middleware must exclude `/.well-known/workflow/`.

## D-004 Local database for tests

Postgres 16 from the container (`/usr/lib/postgresql/16/bin`), started by `scripts/local-pg.sh` on port 54329 with a socket in `/tmp`, run as the `postgres` user because Postgres refuses to run as root. `pgcrypto` and `uuid-ossp` are available; `pg_cron` and `pg_net` are not. The independent monitor is therefore written as a plain SQL function (`ov.monitor_check()`) plus a portable driver: on Supabase a conditional migration schedules it with `pg_cron` and posts alerts with `pg_net`; locally and in tests the same function is called by the test harness, and alerts land in `ov.alert_outbox`.

## D-005 One scheduling authority

The `ov.jobs` table is the only scheduler. The host pulse calls `/api/tick`; the pulse interval is an operating choice with a recorded basis (see `src/core/operating-choices/seed.ts`), not a constant in code. There is no provider-side scheduling and no second queue.

## D-006 No production fallback to invented results

Deterministic test doubles exist only at external boundaries (`packages/emulators`, the model test double). The environment identity row refuses emulator hosts in production and real provider hosts in test and simulation. A failed live action is never replaced by a simulated one.

## D-007 The judge is independent

`packages/sim-judge` reads emulator ledgers and hashed expectations. Application code cannot import it (ESLint `no-restricted-imports`), so the app cannot shape what the judge sees.

## D-008 Linter

`typescript-eslint` 8.76.0 (latest on 2026-12-19) refuses to load with TypeScript 7 ("typescript-eslint does not support TS 7.0"). The project lints with oxlint 1.98.0, which does not depend on the TypeScript compiler. Type safety comes from `tsc --noEmit`. The rule that keeps application code from importing the judge or the simulated world (`no-restricted-imports`) is enforced by oxlint; a probe import fails lint.

## D-009 Production runtime (checked 2026-12-19)

- **Composition.** `src/runtime/wiring.ts` is the only place production ports are assembled; tests build their own `Deps` in `tests/support/harness.ts`. The same handlers run in both.
- **Environment identity.** `productionDeps` reads `ov.env_identity` and refuses a database whose environment name or project reference differs from `OV_ENV` / `OV_PROJECT_REF`, and refuses a production database that does not target real providers.
- **Database pool.** Two connections per server instance by default (`OV_DB_POOL_MAX`). Each durable run executes one job and the pulse's work is a few short transactions, so a small pool per instance keeps the database's connection limit available for many concurrent instances. Change it when pool waits appear in the job durations.
- **Durable runs.** `workflowExecutor` starts one run per claimed job with the start key `ov-job:<job>:<lease>` (Workflow SDK `start({ hook: { token } })`): an overlapping pulse cannot start a second run for the same lease. The step that runs the job has `maxRetries = 0` (D-003).
- **Pulse and recovery routes.** `/api/tick` (GET, `Authorization: Bearer CRON_SECRET`, the form Vercel Cron sends) and `/api/recover` (POST, `Bearer OV_RECOVERY_TOKEN`, called by the database monitor through `pg_net`). Both run the same `tick()`; secrets shorter than 16 characters never authorize. `maxDuration` is 60 seconds: a pulse only claims and starts runs.
- **Direct alerts.** When the database is unreachable, or the monitor's heartbeat is stale, the database cannot deliver an alert itself, so the scheduler does: a durable run holds the key `ov-alert:<kind>` until the condition clears, which consolidates repeats into one alert and one recovery notice. The destination is `OV_ALERT_URL` in the host's secret store; the re-check interval is `OV_PULSE_SECONDS`, written by the deploy from the recorded pulse choice.
- **Outbound fetch.** `createSafeFetch` allows only http and https on default ports, no credentials in URLs, public unicast addresses only (checked inside the connection's own DNS lookup through an undici `Agent`, so a name cannot pass the check and then connect privately), and follows redirects by hand with the same check on every hop; credentials never follow a redirect to another origin. undici 8.14.1 matches the version bundled with Node 26.15.1.
- **Dashboard sign-in.** Supabase Auth is the reference adapter (`src/web/auth-supabase.ts`) behind `AuthPort`; identity comes from `getClaims()`, which verifies the token. Sign-in links are sent with `shouldCreateUser: false`, and `ov.web_user_for_email` (migration 0011) admits only an active, invited `ov.users` row, so an auth account alone opens nothing. The second sign-in step is Supabase TOTP MFA; an `aal2` session is the step-up purchase approvals require. A local, HMAC-signed sign-in exists for browser tests and is refused unless the environment is `test` or `simulation`.
- **Proxy.** `src/proxy.ts` (Next 16 renamed middleware to proxy) only refreshes sign-in cookies; it excludes the pulse, recovery, event ingestion, short links, `/.well-known/workflow/` and the chat agent's mount.

## D-010 Page rendering in production

Legiit buyer pages are an app shell filled in by the browser (plan section 2), so destination checks render pages with Chromium through Playwright (`src/legiit/render.ts`). Playwright is loaded lazily and kept out of the server bundle (`serverExternalPackages`, `turbopackIgnore`). A serverless host does not ship Chromium: the host Chris chooses needs a Chromium build or a hosted browser endpoint. Until one is configured the render operation reports itself as needing setup, links are not used for new work, and everything that needs no linked destination continues.
