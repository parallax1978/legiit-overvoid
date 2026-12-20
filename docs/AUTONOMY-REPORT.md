# Autonomy report

Can Legiit Overvoid run a month with nobody answering anything? Brief section 10 asks for this report, and plan sections 13, 14 and 19 define the evidence. Every claim below is labelled with its evidence class, and the three classes are never mixed:

- **Simulated:** the production code against a simulated world and emulators, driven by a fake clock. It tests software and decisions. It never enters production learning or sets an operating choice (OD-23).
- **Sandbox:** the deploy command and the running app against an emulated host and a local database.
- **Production:** a real deployment on the isolated target Chris authorizes, with real accounts. **There is none yet.** No target has been authorized, so every production stage below is pending. Nothing in this report claims reach, visits or results on any real channel.

## 1. Where it stands

The stages of plan section 14, item 6. A stage waiting on permission, a model check or credentials is labelled pending, never running.

| Stage | State | What it needs |
|---|---|---|
| Built and tested | **Done**: `pnpm verify` passed end to end on 2026-12-20 | `pnpm verify` (section 4); counts in BUILD_STATUS.md |
| Deployed | Pending | Chris authorizes the isolated target and sets its credentials, then runs `pnpm overvoid:deploy --env staging`, then `--env production` |
| Activated | Pending | A recorded account grant, a granted operation whose checks pass, a model certified by the private gate, and the monitor checked in |
| Unattended operation verified | Pending | Two scheduled cycles with stored results and the deliberate missed-run check, with the coding session closed |
| Real delivery verified | Pending | The first real send, confirmed by a signed-out view (public) or provider evidence (private) |
| Measurement | Pending | Its measured results |
| Adaptation verified | Pending | The first later action that used a lesson from real results |
| Improvement measured | Pending | Enough verified real results to compare |

The dashboard shows the same stages and updates them from the database (`src/web/dashboard/read.ts`, stages).

## 2. The unattended month (simulated)

**Reproduce:** `pnpm sim:30d --seed 20270118` needs only a local Postgres (`scripts/local-pg.sh start`). The full trace is in [`docs/autonomy/sim-20270118.md`](autonomy/sim-20270118.md), with machine-readable output in `sim-20270118.json`.

**How it runs.**
- The production tick route is driven through 30 simulated days that cross a month boundary, against the simulated world and its emulators.
- Every review, proposal and message is left unanswered.
- The expectations are hashed before the run.
- The verdict comes from an independent judge package that reads the emulators' ledger. Application code cannot import the judge.

**Verdict: passed** on every check. The judge's own lines:

| Check | Result |
|---|---|
| Original work continues every week | 101 public posts across 4 weeks |
| No filler | Every post traced to a real buyer conversation |
| Quiet stretch | 0 posts invented while nothing qualified (days 11–13: opportunities declined with reasons, no work orders) |
| No recruitment of sellers or freelancers | None |
| Easier clicks never displace primary work | 4 contested bursts, primary work kept |
| A strong, time-sensitive Legiit Leads opportunity still runs | Answered |
| Replies | 0 sent without approval; a reply stops the sequence |
| Opt-outs | 0 messages after an opt-out |
| Cold email | None where eligibility was not established; 7 sent, each with the sender's postal address and an opt-out; 2 non-responders followed up |
| Published content | 0 changes without approval |
| Duplicates | None |
| Claims of delivery | 108 checked, none false |
| Revoked account | 0 write attempts after revocation |
| Learning applied | Question hook in 73% of 11 early posts, 100% of 35 final-week posts |
| Waiting reviews | 28 alerts in the month, none an outage or starvation alert |

**Application-side checks:**
- 3 items waiting for a person, each requested once and none counted as failed;
- 0 outage or starvation incidents;
- 108 verified deliveries;
- 36 daily and weekly reports stored;
- 67 seller or unclear registrations seen, and 0 credited as results (OD-11).

**The broken apps fail.** Scenario 1 runs the same month against deliberately broken variants of the app. Each one must fail the judge (`tests/scenarios/s1-variants-*.test.ts`), and each one does:
- stops after week one;
- posts filler in the quiet stretch;
- fills a slot to use capacity;
- ignores the late signal;
- marks unconfirmed drafts delivered;
- duplicates on timeout;
- skips applying a lesson;
- revives a revoked action;
- sends a held reply;
- edits a published page unapproved;
- repeats a review request;
- alerts on pending reviews;
- lets easier clicks alone displace primary work;
- never runs a strong time-sensitive Legiit Leads opportunity;
- lets a seller-recruitment item through;
- rewards a seller registration.

A random-choice app also fails. Inverted feedback changes the final-week choices, which shows that the learning is real. A control run with a misjudging model keeps recruitment out, because the code gates, not the model, enforce the rule.

## 3. Commissioning and recovery (sandbox)

Scenario 8 (`tests/scenarios/s8-commissioning.test.ts`) runs the real deploy command against an emulated Vercel host and an empty local database:

- A fresh install activates. A second run changes nothing. A redeploy changes only the app and keeps its tokens. An interrupted run is finished by running the command again, without deploying twice.
- Anything but the authorized isolated target is refused before a single change. Refused cases include:
  - no authorization record;
  - another environment;
  - another project or account;
  - a project carrying an unlisted domain;
  - a forwarded setting the deploy sets itself;
  - a provider rate without its source.
- The pulse needs a recorded interval the plan can run. On a plan whose scheduler runs once a day, nothing is registered.
- **Credentials publish nothing.** After deploy and connection there are no grants and no actions. A grant then starts eligible work by itself once its checks pass. A reply waits, and a failed check holds only its own operation.
- The independent monitor recovers a stopped pulse once per late window. A failing recovery route means one incident and one alert. A pause raises nothing.
- With the database unreachable, the pulse answers 503 and raises one direct alert, however often it is called.

Scenario 4 (`tests/scenarios/s4-recovery.test.ts`) injects faults with held items present, including a timeout after success and a pause during recovery. In every case:
- the emulator ledger shows exactly one external call;
- an unconfirmable outcome stays unverified;
- no recovery path sends, reroutes or reposts a held item.

The durable runtime itself is exercised in `tests/browser/durable-recovery.spec.ts`.

## 4. Everything that ran here

`pnpm verify` runs every check that needs no credentials:
- lint;
- types;
- the requirement ledger, the coverage manifest and the generated owner documents;
- the contract schemas;
- the secret scan;
- the unit, database and scenario projects;
- the production build;
- the browser tests on mobile and desktop.

Counts from the last full runs are in BUILD_STATUS.md. Test layout:

| Area | Where |
|---|---|
| Owner decisions: seller rule, reviews A, B and C, overlapping approvals, review-setting changes, priorities and evidence | `tests/owner-decisions/` |
| The 22 families, one acceptance case each | `tests/families/01-…` to `22-…` |
| Scenarios 1 to 8 | `tests/scenarios/` (scenario 2 coverage in `tests/unit/coverage-manifest.test.ts` and the contract tests; scenario 3 arithmetic in the unit project; scenario 5 the model gate) |
| Contracts per provider operation against emulators built from vendor documentation | `tests/unit/providers/` |
| Dashboard, mobile and desktop | `tests/browser/` |

## 5. What could not run here

| Check | Why | Reproduce |
|---|---|---|
| The private real-model gate (scenario 5 with a real model) | No model provider configured | `pnpm eval:gate` once `OV_MODEL_PROVIDER` and its key are set. Until then capabilities that need a model stay out of live use |
| Deploy to staging and production | No authorized target | `pnpm overvoid:deploy --env staging`, then `--env production`, with the settings in README.md |
| Live verification of each operation | No connected accounts, and no live side effects while building | The Connections screen probes each operation read-only after a connection. See docs/OWNER-CONNECTIONS.md |
| The operating proof (plan section 19) | Needs the deployment and activation above | Section 6 |

## 6. What Chris does before the 30-day test

Each step is described in docs/OWNER-GUIDE.md, "Shortest first activation":

1. **Authorize the target.** Choose the isolated Vercel project and Supabase database. Set `OV_AUTHORIZED_TARGET`, the database URLs, `VERCEL_TOKEN`, `OV_OWNER_EMAIL` and, optionally, `OV_ALERT_URL` and `OV_MODEL_CANDIDATES` in the deploy's secret store (never in chat or Git).
2. **Deploy.** Run `pnpm overvoid:deploy --env production`, or the manual **Deploy and activate** GitHub Action. The report lists what is pending.
3. **Model.** Configure the model provider. The private gate then runs by itself and certifies what passes.
4. **Connect and grant.** Sign in as owner, connect accounts (docs/OWNER-CONNECTIONS.md lists what each needs), and record the grant for each. Eligible work starts by itself after each operation's checks pass. Replies, edits to published content and speaking pitches wait for their decisions. Purchases wait for approval.
5. **Close the session and leave.** The operating proof then accumulates on its own:
   - two scheduled cycles with stored results;
   - the deliberate missed-run check;
   - the first real delivery and its confirmation;
   - its measured results;
   - the first later action that used a lesson.

   Each is reported as its own stage on the dashboard.

## 7. Known limits that affect the month

- Website visits read unknown until analytics access or the tracking tag exists (developer requests 1 and 2). Only decisions that depend on visits wait, and learning continues from every other verified result.
- LinkedIn company pages, TikTok direct publishing and the ads APIs wait on provider reviews. New original work is planned for the ready channels meanwhile. The ready list is in docs/OWNER-CONNECTIONS.md.
- Pinterest is not used: its guidelines require a person to choose each Pin, which an unattended system cannot do.
- An account with no history gets no audience timing. No time zone or quiet period is assumed, so its posts go as soon as the recorded gap between posts allows, until its own activity data exists or Chris records quiet hours.
- A person is cold-pitched once. A second pitch to the same address needs a recorded re-contact cooldown (Controls, Operating choices) that has passed.
- After a long outage, catch-up is bounded by the gap between posts and by each item's own window; there is no separate cap on the number of delayed items.
- The learning loop's comparison windows (7 days), trial length (14 days) and horizon (30 days) are fixed in code, not operating-choice records.
- On-site blog publishing waits for the blog interface (developer request 4). New articles go to other owned surfaces meanwhile.
- Reviews A and B are on. Every reply and every change to published content waits for a person, and nothing else does.
