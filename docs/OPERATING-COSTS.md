# Operating costs

What running Overvoid costs, how the figure is produced, and where to watch it. Brief section 10 asks for this document. Owner decision 26 governs it, and its arithmetic is in code (`src/engine/pipeline/ops.ts`, `src/measurement/funnel.ts`, `src/engine/pipeline/balances.ts`).

**There is no monthly total in this document, and none is invented.** The brief asked for low, normal and high workload assumptions. Owner decision 26 replaces them: "Costs are calculated from actual choices, rates and workload evidence, with estimates and unknowns labelled." Owner decision 20 adds that being editable does not justify a value. Before activation there is no Legiit workload to measure, so this document gives three things:

- the rates, each with its source and date;
- the formula, with the workload variables left to fill in;
- one simulated month, labelled as simulated, that exercises the arithmetic.

From the first week of production, the dashboard replaces every estimate with measured usage.

Three kinds of cost are kept apart throughout:

| Kind | Where it appears | Who decides it |
|---|---|---|
| **Operating cost:** hosting, database, durable jobs, model calls, rendering, provider APIs | Dashboard, **Usage and costs, last 30 days**; this document | Routine metered use runs automatically: no budget, cap, end date or approval (OD-26) |
| **Paid distribution:** ads, boosts, sponsorships, creator and publisher fees, commissions | Dashboard, purchases and managed campaigns, apart from operating cost | Each needs its own approval, with an exact maximum (OD-27) |
| **Chris's Claude Code usage** for building and maintaining Overvoid | Not in Overvoid: it is Chris's own Claude account | Outside Overvoid |

## 1. Rates

All amounts are in USD. The reference stack is the one in plan section 9. Chris chooses the actual providers (OD-25). Where he chooses differently, these rates do not apply and the cost report reads unknown until rates for his providers are recorded.

| Cost driver | Rate | Source and date | Applies to | In `config/cost-rates.json`? |
|---|---|---|---|---|
| Durable job events (Vercel Workflows) | $0.02 per 1,000 events | vercel.com/docs/workflows/pricing, read 2026-12-20 | Pro, billed on demand | Yes: `workflowPerThousandEventsMinor` = 2 |
| Workflow data written | $0.50 per GB | Same page, read 2026-12-20 | Pro, on demand | No: not estimated by Overvoid. Read it from Vercel usage |
| Workflow data retained | $0.50 per GB-month, billed for the plan's full retention period when a run finishes | Same page, read 2026-12-20 | Pro, on demand | No: as above |
| Rendering (Active CPU) | $0.128 per CPU-hour in iad1, cle1 and pdx1; up to $0.221 elsewhere (gru1) | vercel.com/docs/functions/usage-and-pricing, read 2026-12-20 | Functions in those regions | Yes: `renderPerCpuHourMinor` = 12.8. Change it if the functions run in another region |
| Other function usage (Active CPU outside rendering, provisioned memory, invocations) | Region-dependent; no Pro allowance, offset by Pro's monthly usage credit | Same page, read 2026-12-20 | The pulse, the routes and every job | No: read from Vercel usage. The pulse alone is one invocation a minute, about 43,200 a month |
| Hosting plan | Vercel Pro: $20 a month platform fee with one deploying seat and $20 of usage credit; each further Owner or Member seat $20 a month; Viewer seats free | vercel.com/docs/plans/pro, read 2026-12-20 | Needed on Vercel for a pulse more often than daily (section 3) | Fixed charge (section 3) |
| Database plan | Supabase Pro, $25 a month; a second project for staging adds compute, about $10 | Plan section 4, read 2026-12-19 | If Pro is needed at all | Fixed charge (section 3) |
| Model calls | Per million tokens in and out: about $0.10 and $0.50 for a low-cost model, $2 and $10 for a mid-tier model | Plan section 4, read 2026-12-19 | Depends on the models the private gate certifies | Not yet: no model is chosen. Add each model's rate by id (section 4) |
| X API | $0.015 per post created; $0.20 per post with a link; $0.005 per post read; $0.001 per owned read | docs.x.com/x-api/getting-started/pricing, read 2026-12-19 | Pay-per-use | No: see section 5 |
| Email, outreach sending, other APIs | Whatever Chris's existing plans charge | Not read: depends on his providers | — | No |
| Image, video and speech generation | Not read | Used only if Chris configures it | — | No |

The rates the cost report uses are in `config/cost-rates.json`. Each entry names the page it was read from, the date and what it applies to. `pnpm overvoid:deploy` validates the file, refusing a rate with no source or date, and installs it as the `cost.rates` setting (`src/core/cost-rates.ts`). To change a rate:

1. Edit its entry with the new figure, source and date.
2. Run the deploy again. It records only the change.

## 2. The formula

Every collection period, by default daily (the `schedule:cost_collect` operating choice), the cost report writes one row per provider and job class to `ov.costs`. Each row is labelled `estimate` or `provider_report`. A missing rate gives an unknown amount, never zero.

```
workflow, per job class  = (events counted + durable runs × events per durable run) ÷ 1,000 × workflow rate
render, per job class    = render seconds ÷ 3,600 × CPU-hour rate
model, per model id      = input tokens ÷ 1,000,000 × input rate + output tokens ÷ 1,000,000 × output rate
api, per operation       = calls submitted × per-call rate           (amounts rounded to whole cents)
```

To estimate a month, fill in the workload variables:

```
month ≈ Σ job classes [ runs × events per run × $0.00002 ]
      + Σ models     [ input Mtok × input rate + output Mtok × output rate ]
      + render CPU-hours × $0.128
      + Σ operations [ calls × per-call rate ]
      + function usage beyond the above (Vercel usage page)
      + fixed plan charges (section 3)
```

**Model calls are chosen per task (D-044).** Each task goes to the qualified model with the lowest expected cost per usable answer: price per call (the model's measured tokens for that role, or the role's average across models while it has none, at its recorded rate) divided by its measured success rate. Failed attempts, failovers, escalations and repairs are calls too and are counted in every model line. A model with no recorded rate reads unknown and ranks after priced models; it is never treated as free. Where the provider reports a balance or a charge (AI Gateway credits), `pnpm eval:models` shows that actual charge beside the estimate. The dashboard's **Models** section shows each model's estimate, its cost per usable answer, and why demanding work went to it. Whether routing saves money on Legiit's work is measured by `pnpm eval:models` against fixed-model baselines; it is unproven until that runs on Chris's models. One finding already holds without a model: review of marketplace copy almost always runs at the demanding tier, because the wording that triggers it (selling, orders, freelancers, buyers) is broad on purpose.

**Model rates recorded (verified 2026-12-21, D-045).** Chris's four candidates on Vercel AI Gateway, from the gateway's own catalog, in US cents per million input and output tokens:

| Model | Input | Output | Long-context tier | Caching |
|---|---|---|---|---|
| `anthropic/claude-haiku-5.5` | 10 | 50 | from 100,001 input tokens: 50 and 250 | only on request; Overvoid requests none |
| `google/gemini-3.8-flash` | 75 | 375 | none listed | implicit; cached input $0.075 per million, so the input rate is an upper bound |
| `openai/gpt-6.2-sol` | 200 | 1,000 | from 272,001 input tokens: 400 and 1,500 | implicit; cached input $0.10 per million, so the input rate is an upper bound |
| `anthropic/claude-opus-5.5` | 400 | 2,000 | none listed | only on request; Overvoid requests none |

A call whose input reaches a tier is priced entirely at that tier: the catalog does not say whether the tier applies to the whole request or only to the tokens past the threshold, and pricing the whole call cannot understate. Regional, fast, priority and flex prices are listed in the catalog but not used: Overvoid pins no region and requests no service tier. The local evaluation install now loads these rates into the database as an installation does (`pnpm db:migrate --install`).

**Model cost at the simulated workload: a bound, not a measurement (D-045).** No model has answered yet: the gateway refused all four for the account's free tier, and buying credit is Chris's decision outside Overvoid. The simulated month made 698 model calls. Priced with each role's instructions, output schema and the simulation's inputs at about four characters per token, and the simulation's short answers, the month costs about $2.29 with Opus 5.5 for everything and $0.29 on the cheapest route Chris's restrictions allow (classification and review on GPT-6.2 Sol, the rest on Haiku 5.5). With inputs doubled and outputs tripled: $5.33 against $0.63. With inputs four times and outputs ten times: $13.69 against $1.42. Reasoning tokens are not included. Real volume depends on how much work qualifies, and the automatic route reaches the lower figure only where the cheaper models pass; `pnpm eval:models` replaces these figures with measured cost per successful task once the models answer.

**Events per durable run** cannot be counted by the run itself, because the workflow runtime writes some events after the step returns. It is measured once production has a week of runs (section 4). Until then every workflow amount reads unknown, and the dashboard says why.

**Arithmetic with no workload assumed** (plan section 4):

- 1,000 posts read on X cost $5.00.
- 100 posts cost $1.50, or $20.00 if each carries a link.
- One million workflow events cost $20.00.
- Ten CPU-hours of rendering cost $1.28.

## 3. Fixed charges

The only fixed charges that can be stated today:

- $45 a month if both reference paid plans turn out to be needed (Vercel Pro $20, Supabase Pro $25), plus $20 for each further Vercel seat with deploy rights;
- about $10 more for a hosted staging project, if Chris wants one.

On Vercel, Pro is what the pulse needs: Hobby runs cron jobs at most once a day, so the deploy refuses a plan whose scheduler cannot run the recorded pulse interval (`src/deploy/vercel.ts`, read 2026-12-19). Whether Supabase needs Pro depends on the database size, storage and backups the deployed system actually uses, which Chris checks on Supabase's usage page. Vercel's $20 monthly usage credit on Pro offsets on-demand usage. Everything else is billed by use.

## 4. Recording what is measured

| What | How it is recorded | Then |
|---|---|---|
| Events per durable run | After a week of production:<br>1. From Vercel usage, take Workflow Events for a period.<br>2. Count the durable runs in the same period (`select count(*) from ov.job_runs where executor = 'durable' and finished_at between …`).<br>3. Divide.<br>4. Add `"workflowEventsPerDurableRun": {"value": …, "source": "Vercel usage, Workflow Events <from>–<to> ÷ durable runs", "readAt": "<date>"}` to `config/cost-rates.json` and redeploy | Every workflow amount becomes an estimate |
| Model rates | For each model id in `OV_MODEL_CANDIDATES` (before or after the private gate certifies it), read its input and output price from the provider's model list and add `"models": {"<id>": {"inPerMTokMinor": …, "outPerMTokMinor": …, "source": …, "readAt": …}}` | Model lines become estimates |
| A per-call rate for another provider | Only where the provider charges per call of that operation: `"operations": {"<operation id>": {"perCallMinor": …, "source": …, "readAt": …}}` | That operation's line becomes an estimate |
| A provider's own usage report | Where one exists, its figure is the actual cost and stands in for the estimate | — |

## 5. What stays unknown, and why

- **X.** One operation, `x.posts.create`, has two prices ($0.015 without a link, $0.20 with one). A search call returns many posts, and X bills per post read. A per-call rate would therefore be wrong either way, so the X line reads unknown. X spend is measured instead from X's own credit balance (section 6), and X's Developer Console shows it.
- **Workflow data written and retained, and function usage beyond rendering.** Overvoid has no counter for these. Read them from Vercel usage.
- **Models** until the gate chooses them (section 4).
- **Email, outreach and other providers** until Chris's plans are known. Most bill a flat plan.
- **Image, video and speech generation** unless Chris configures one.

## 6. Guards that need no person

- **No budget switch.** There is no operating budget, cap, end date or approval for routine use (OD-26).
- **A runaway job class is isolated.** Usage far outside a job class's own measured range isolates that job class and sends one exception. The trigger is five times its p99 over the last 28 days, once 7 days of history exist (`alerts.usage_outlier_factor`, an operating choice with its basis). Everything else keeps running.
- **Out of credits.** When a provider answers that its credits are used up (HTTP 402 or its documented error), only the affected jobs defer, with a wake condition. One exception is sent and everything else continues.
- **One low-balance warning, ahead of time.**
  - Each cost collection reads the prepaid balance of every configured provider that documents a balance endpoint: AI Gateway credits (`GET /v1/credits`) and X pay-per-use credits (`GET /2/usage/credits`). The reading is stored in `ov.provider_balances`.
  - The burn rate is measured from those readings since the last top-up. A rise between readings is a top-up and starts a new measurement.
  - When the runway at that burn falls below the recorded lead time plus one collection interval, one exception goes out for that provider: what is left, the burn per day, the hours remaining and the smallest fix. The lead time is `alerts.low_balance_runway_hours`: 72 hours, a labelled assumption with its rationale, changeable from evidence.
  - The warning resolves itself once a later reading shows enough runway again.
- **Overvoid never tops up, upgrades, changes a provider or changes billing.** No proposal, approval or operation for these exists, and no staff role can approve one. An action that would raise a provider's plan tier, such as a contact import, is blocked before it runs and reported once (OD-26, `src/core/money.ts`).

## 7. A simulated month (simulated evidence, not a forecast)

`pnpm sim:30d --seed 20270118` runs the production tick through a simulated month against the emulators. Its workload is in `docs/autonomy/sim-20270118.md`, under "Workload (simulated)". The world's volume is a fixture and the token counts come from the deterministic model double. Those numbers test the arithmetic and the guards. They say nothing about Legiit's real volume, and they never set an operating choice (OD-23).

From that run:

- **Job runs.** About 18,000 job runs in the month (18,046); 11,380 of them are discovery, because the simulated world has many sources.
  - In production each claimed job is one durable run. So every workflow event per run would add about 18,000 × $0.00002 = **$0.36** to such a month.
  - How many events a run really takes is what section 4 measures.
- **X posts.** 105 X posts were created from 113 requests; the other 8 could not be confirmed and were never counted or retried. At the posting rate that is $1.58 for the 105 posts (105 × $0.015), or $1.70 if X billed all 113 requests; $21.00 if every created post carried a link. Runs differ (99 to 108 posts in nine runs of this code across seeds), so these figures move with them.
- **Rendering.** 2.6 seconds of rendering, a negligible amount at $0.128 per CPU-hour.

## 8. Where to watch usage

| What | Where |
|---|---|
| Overvoid's own view: cost by provider, estimate or provider report, unknowns labelled, ad spend apart | Dashboard, **Usage and costs, last 30 days** |
| Low-balance and out-of-credit warnings, runaway job classes | Exceptions: the alert destination and the daily summary |
| Vercel: functions, workflows, data, seats | Vercel dashboard, Usage |
| Supabase: database, storage, egress | Supabase dashboard, Usage |
| AI Gateway credits and spend | Vercel dashboard, AI Gateway (balance at upper right) |
| X API credits and usage | X Developer Console |
| Email and other providers | Each provider's own billing page |

## 9. Verified dependencies

These are the services the reference build depends on, and what each is used for. Each is optional where Chris chooses another provider, as long as an adapter exists for it.

| Dependency | Used for | Status |
|---|---|---|
| Vercel (Pro) | Hosting, the pulse, durable jobs (Workflows), functions | Verified in documentation, 2026-12-20. Deploy target not yet authorized |
| Supabase (Pro if needed) | Postgres, Auth, Storage, Vault, the database timer | Verified in documentation, 2026-12-19. Not yet authorized |
| A model provider (AI Gateway is the reference) | Background roles and the CMO chat | No provider configured yet. The gate stays "not run" |
| Each marketing provider Chris connects | Discovery, publishing, measurement | Per operation: docs/OWNER-CONNECTIONS.md |
