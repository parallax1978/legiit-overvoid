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
| Model calls | Per million tokens in and out: Haiku 5.5 $0.10 and $0.50, Gemini 3.8 Flash $0.75 and $3.75, GPT-6.2 Sol $2 and $10, Opus 5.5 $4 and $20 (table below) | Vercel AI Gateway's model catalog, verified 2026-12-21 (D-045) | The model the automatic route picks for each task among those the gate certified (D-046) | Yes, by model id |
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

**Model calls are chosen per task (D-044).** Each task goes to the qualified model with the lowest expected cost per usable answer: price per call (the model's measured tokens for that role, or the role's average across models while it has none, at its recorded rate) divided by its measured success rate. Failed attempts, failovers, escalations and repairs are calls too and are counted in every model line. A model with no recorded rate reads unknown and ranks after priced models; it is never treated as free. Where the provider reports a balance or a charge (AI Gateway credits), `pnpm eval:models` shows that actual charge beside the estimate. The dashboard's **Models** section shows each model's estimate, its cost per usable answer, and why demanding work went to it. Whether routing saves money on Legiit's work is measured by `pnpm eval:models` against fixed-model baselines. On Chris's four models (D-046) it did: on the 28 tasks both routes could run, the automatic route cost 81% less than Opus 5.5 with the same results, and Opus 5.5 alone could not run the writing tasks at all because it is not certified to write. One finding already holds without a model: review of marketplace copy almost always runs at the demanding tier, because the wording that triggers it (selling, orders, freelancers, buyers) is broad on purpose.

**Model rates recorded (verified 2026-12-21, D-045).** Chris's four candidates on Vercel AI Gateway, from the gateway's own catalog, in US cents per million input and output tokens:

| Model | Input | Output | Long-context tier | Caching |
|---|---|---|---|---|
| `anthropic/claude-haiku-5.5` | 10 | 50 | from 100,001 input tokens: 50 and 250 | only on request; Overvoid requests none |
| `google/gemini-3.8-flash` | 75 | 375 | none listed | implicit; cached input $0.075 per million, so the input rate is an upper bound |
| `openai/gpt-6.2-sol` | 200 | 1,000 | from 272,001 input tokens: 400 and 1,500 | implicit; cached input $0.10 per million, so the input rate is an upper bound |
| `anthropic/claude-opus-5.5` | 400 | 2,000 | none listed | only on request; Overvoid requests none |

A call whose input reaches a tier is priced entirely at that tier: the catalog does not say whether the tier applies to the whole request or only to the tokens past the threshold, and pricing the whole call cannot understate. Regional, fast, priority and flex prices are listed in the catalog but not used: Overvoid pins no region and requests no service tier. The local evaluation install now loads these rates into the database as an installation does (`pnpm db:migrate --install`).

**Model per task, 2026-12-22.** Calculated from production's own certificates and its 756 qualification calls: the expected cost of one usable answer on test cases. The order can change with real prompt sizes (D-062). "Rehearsal" is real calls on a private copy with real search and pages; production itself has made only the qualification calls ($3.21) so far. Every rehearsal call was served by the model that was asked for.

| Task | Difficulty | First choice | Qualified fallbacks | Rehearsal calls |
|---|---|---|---|---|
| Read a page and extract what a buyer asked | routine | Haiku $0.0002 | Sol $0.0019, Opus $0.0079 | Haiku: 29 calls, 2 repaired, $0.030 |
| Read a page and extract what a buyer asked | demanding | Haiku $0.0002 | Sol $0.0019, Opus $0.0079 | as above |
| Recruitment check | routine | Sol $0.0010 | Opus $0.0045 | Sol: 14 calls, 0 failed, $0.016 |
| Recruitment check | demanding | Sol $0.0010 | Opus $0.0045 | as above |
| Choose angle and form | routine | Sol $0.0038 | Gemini $0.0046, Opus $0.0177 | Gemini: 13 calls, $0.081; Sol: 4 calls, $0.110 |
| Choose angle and form | demanding | Sol $0.0041 | Gemini $0.0050, Opus $0.0193 | as above |
| Write | routine | Sol $0.0027 | Gemini $0.0036, Opus $0.0154 | Sol: 24 calls, 8 repaired, $0.237 |
| Write | demanding | Sol $0.0029 | Opus $0.0164 | as above |
| Independent review | routine | Sol $0.0022 | Opus $0.0094 | Sol: 18 calls, 0 failed, $0.173 |
| Independent review | demanding | Sol $0.0022 | Opus $0.0094 | as above |
| Classify a reply | routine | Sol $0.0016 | Opus $0.0063 | none yet |
| Classify a reply | demanding | Sol $0.0017 | Opus $0.0064 | none yet |
| Draft a reply (held for review A) | routine | Sol $0.0022 | Gemini $0.0031, Opus $0.0108 | none yet |
| Draft a reply (held for review A) | demanding | Sol $0.0022 | Opus $0.0109 | none yet |
| Design text and layout (images are rendered by code) | routine | Sol $0.0017 | Gemini $0.0032, Opus $0.0076 | none yet |
| Design text and layout (images are rendered by code) | demanding | Sol $0.0029 | Opus $0.0133 | none yet |
| Localise | routine | Sol $0.0008 | Gemini $0.0011, Opus $0.0036 | none yet |
| Localise | demanding | Sol $0.0009 | Opus $0.0041 | none yet |
| Analyse results | routine | Haiku $0.0003 | Sol $0.0020, Gemini $0.0028, Opus $0.0134 | none yet |
| Analyse results | demanding | Sol $0.0021 | Opus $0.0142 | none yet |
| General web search (Perplexity search through AI Gateway) | any | no language model | none: a failed search waits and runs again | about 27 searches at $0.005, $0.13 |
| Ask the CMO | any | `openai/gpt-6.2-sol` (`OV_CMO_MODEL`) | none | evaluation: 36 of 36 passed, judged by Opus |
| Page checks, scoring, priorities, scheduling, link and claim checks, sending, measuring, learning, image and video rendering | any | no AI | not applicable | no model cost |

**A day without an account, estimated.** About 32 searches ($0.16), up to 96 page readings ($0.10) and three private drafts at about $0.025 each ($0.08): $0.25 to $0.35 a day, plus about $0.03 for each post once an account is granted.

**Model cost at the simulated workload, measured (D-046).** The simulated month (`docs/autonomy/sim-20270118.json`) made 698 model calls. Each role's runs are priced at what each route actually spent per task of that role in `pnpm eval:models`, retries and failed calls included. The gate's cases stand in for live inputs and the simulated volume is a fixture, not a forecast, so these are estimates.

| Role | Runs a month | Automatic route | Opus 5.5 for everything |
|---|---|---|---|
| Strategist | 121 | $0.49 | $1.94 |
| Copywriter | 123 | $0.34 | not certified; about $1.91 from its gate calls |
| Reviewer | 130 | $0.28 | $1.13 |
| Seller-rule classifier | 123 | $0.11 | $0.54 |
| Extractor | 193 | $0.04 | $1.48 |
| Reply classifier, localiser, responder, designer | 8 | $0.01 | about $0.05 |
| **Month** | **698** | **$1.27** | **$5.10 on the five roles it ran; about $7.04 with writing estimated** |

The saving is about $4.18 a month on the roles both routes ran (82%), about $5.77 with writing estimated. Per 1,000 model calls at this mix: about $1.82 on the automatic route, about $10.08 with Opus for everything. Real volume depends on how much work qualifies. The evaluation itself cost $14.79 (3,655 calls); a full gate on four models costs about $2.40 and reruns only when a candidate, a role's instructions or the gate's cases change.

**Model cost per finished marketing asset, measured through the production workflow (D-048).** `pnpm eval:production` ran the production jobs for two simulated days on the real models through the automatic selection, with every provider emulated. The gateway's own balance fell by $0.746 in the first run (32 finished assets, 30 executed actions) and $0.778 in the second (36 finished assets, 31 executed actions): about $0.022 per finished asset and $0.025 per executed action, every strategy, writing, repair, classifier and review call included. The token counts priced at the recorded rates come to about $0.69, below the balance drop; the gap is likely reasoning tokens the counts do not show, so the balance drop is the figure to use. At the simulated month's volume (about 105 posts and a few dozen emails) that is in line with the $1.27 a month above. The inputs were constructed and the volume is a fixture, so these remain estimates.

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
- **Models in live work** until production has run: the monthly figure in section 2 is measured on the gate's cases at the simulated volume. The dashboard's **Models** section and the AI Gateway balance show the real figure from the first week.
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
- **Model calls.** 698 live model calls. Priced from the real-model evaluation (section 2): about $1.27 on the automatic route.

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
| A model provider: Vercel AI Gateway, Chris's choice | Background roles and the CMO chat | Configured with four models; certified on the isolated evaluation database, 2026-12-21 (D-046). A deployed environment runs its own gate |
| Each marketing provider Chris connects | Discovery, publishing, measurement | Per operation: docs/OWNER-CONNECTIONS.md |
