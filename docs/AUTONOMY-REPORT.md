# Autonomy report

Can Legiit Overvoid run a month with nobody answering anything? Brief section 10 asks for this report, and plan sections 13, 14 and 19 define the evidence. Every claim below is labelled with its evidence class, and the classes are never mixed:

- **Simulated:** the production code against a simulated world and emulators, driven by a fake clock. It tests software and decisions. It never enters production learning or sets an operating choice (OD-23).
- **Sandbox:** the deploy command and the running app against an emulated host and a local database.
- **Rehearsal:** the production composition on a private local copy, with real search, real public pages and the approved models, and no connected account. It shows what discovery and drafting really produce. It is not production, and nothing in it can be sent.
- **Production:** https://legiit-overvoid.vercel.app, with real accounts once Chris connects them. No account is connected yet, so nothing in this report claims reach, visits or results on any real channel.

## 1. Where it stands

The stages of plan section 14, item 6. A stage waiting on permission, a model check or credentials is labelled pending, never running.

| Stage | State | What it needs |
|---|---|---|
| Built and tested | **Done** | Counts of the last full `pnpm verify` are in BUILD_STATUS.md |
| Deployed | **Done** (D-052); the running revision is in BUILD_STATUS.md | Redeploys: `pnpm overvoid:deploy --env production` |
| Activated | Pending | Chris's grant for one account. The models are certified in production and the monitor has checked in |
| Unattended operation verified | Pending | Two scheduled cycles with stored results are recorded. The missed-run check still needs a real late pulse recovered by the monitor, or an alert confirmed by the destination Chris chooses |
| Real delivery verified | Pending | The first real send, confirmed by a signed-out view (public) or provider evidence (private) |
| Measurement | Pending | Its measured results |
| Adaptation verified | Pending | The first later action that used a lesson from real results |
| Improvement measured | Pending | Enough verified real results to compare |

The dashboard shows the same stages and updates them from the database (`src/web/dashboard/read.ts`, stages).

### The 22 families, 2026-12-22

"Rehearsed" means the family's sources ran on real public pages or real records in the rehearsal and their next runs were scheduled without an account. "On fixtures" means the path is proven by the family's acceptance case only. No family has a verified delivery: no account is connected.

| Family | What it did | What holds it now | What it does next by itself | Needs |
|---|---|---|---|---|
| 01 Virtual CMO | Rehearsed: reviewed results on schedule, found none; ranked every opportunity | No results exist | Re-ranks at each pulse, reviews results when there are some | An account |
| 02 Research and listening | Rehearsed: searched the web, read the threads it found and turned buyer needs into finished private posts | Posts need a social account; listening on networks needs each network's sign-in | Searches and reads again on its recorded interval; at most three private previews a day until an account exists | A social account |
| 03 Product marketing | Rehearsed: read Legiit's sitemaps, 176 directory entries verified; no change since | Nothing new to launch | Reads the sitemaps again; a new service page opens an opportunity | A social account |
| 04 SEO | Rehearsed: read the blog inventory and rendered Legiit pages; 9 defects ticketed, 2 page updates prepared | An update needs the live page's current revision, then review B | Fetches the revisions of waiting pages when the blog interface is connected | Blog interface, Search Console, Bing |
| 05 AI search | On fixtures | No question panel is configured, and a panel asks named AI products, which general search does not replace | Starts when a panel is recorded | An answer-engine choice from Chris |
| 06 Editorial | Rehearsed: compared the inventory with demand, found no gap that met the bar | New articles need somewhere to publish | Looks again after each inventory read | Blog interface, or a DNS record for Overvoid's own site |
| 07 Free tools | Rehearsed: checked for questions a calculation can answer, none qualified | Tools publish on Overvoid's own site | Checks again on schedule | The DNS record |
| 08 Landing pages and measurement | Rehearsed: rendered all five destinations signed out; four healthy, the courses page refused because it recruits sellers | New pages need Overvoid's own site; visits need analytics | Sweeps destinations in turns, checks each again before a send | Analytics, the DNS record |
| 09 Organic social | Rehearsed: looked for needs several buyers share and for work to adapt; none yet | No delivered work to adapt | Runs as findings and deliveries arrive | A social account |
| 10 Video and podcasts | Rehearsed: found six shows, most inviting guests | No address, or no country, on their pages, so no email is allowed; clips need a channel | Lists the openings on the dashboard; keeps searching | YouTube sign-in, a podcast feed, a sending account; Chris's approval for any pitch |
| 11 Brand and creative | On fixtures: images, captions and videos render with the packed tools, validators pass; drafts stay private until sent (D-063) | Runs inside other families' work | Renders when a channel needs an image | Legiit's brand kit saved on the dashboard (prefilled); until then images are neutral |
| 12 Community | On fixtures | Reading Legiit's forum needs its key; Reddit's terms are unconfirmed | Drafts answers for review A when the forum is connected | The forum key |
| 13 Paid | Rehearsed: looked for proven organic angles, none exist | Every campaign needs its own purchase approval | Drafts a proposal when an organic post proves itself | An ads account; an approval for each campaign |
| 14 Email | Rehearsed: no issue is due | No list is connected | Builds an issue when a segment has enough verified material | The email provider and which list belongs to Legiit |
| 15 Outreach | Rehearsed: found and read prospect pages | No sending account; cold first contacts are a separate, explicit grant | Searches daily; pitches only contacts the rules allow | A sending account, its postal address and the cold-outreach grant |
| 16 Digital PR | Rehearsed: found and read press and mention pages | As 15 | As 15 | As 15 |
| 17 Partnerships | Rehearsed: one partner programme with an eligible address is ready | As 15 | As 15 | As 15 |
| 18 Affiliates and existing sellers | On fixtures | Existing-seller status cannot be verified, so no seller campaign runs | Starts when the catalog feed or a verified seller list is connected | Catalog feed, affiliate link format |
| 19 Creators | On fixtures | Creator search uses YouTube's data interface | Starts when YouTube is connected | YouTube sign-in, a sending account |
| 20 Events | Rehearsed: found six events that invite speakers; no verified event of Legiit's own | Their pages give no address, or no country; any pitch needs Chris (rule C) | Lists the openings on the dashboard; keeps searching | Chris's decision; an event recorded as a fact |
| 21 International | Rehearsed: looked for country evidence; too few buyers from one country | The evidence bar is not met | Checks again as findings arrive | Nothing now; Search Console adds country data |
| 22 Operations, analytics and QA | Rehearsed: checked links and arithmetic, no finding | Visits read unknown without analytics | Runs on schedule and before each send | Analytics |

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
| Original work continues every week | 112 public posts across 4 weeks |
| No filler | Every post traced to a real buyer conversation |
| Quiet stretch | 22 posts in the quiet stretch, each answering a real buyer conversation; 0 invented |
| No recruitment of sellers or freelancers | None |
| Easier clicks never displace primary work | 4 contested bursts, primary work kept |
| A strong, time-sensitive Legiit Leads opportunity still runs | Answered at its time and verified |
| Replies | 0 sent without approval; a reply stops the sequence |
| Opt-outs | 0 messages after an opt-out |
| Cold email | None where eligibility was not established; 7 sent, each with the sender's postal address and an opt-out; 2 non-responders followed up |
| Published content | 0 changes without approval |
| Duplicates | None |
| Claims of delivery | 119 checked, none false |
| Revoked account | 0 write attempts after revocation |
| Learning applied | Question hook in 64% of 11 early posts, 100% of 33 final-week posts |
| Waiting reviews | 31 alerts in the month, none an outage or starvation alert |

**Application-side checks:**
- 3 items waiting for a person, each requested once and none counted as failed;
- 0 outage or starvation incidents;
- 119 verified deliveries: 112 public X posts and 7 outreach emails;
- 36 daily and weekly reports stored;
- 44 seller or unclear registrations seen, and 0 credited as results (OD-11).

**What the month did** (this run; the full tables are in the trace). Jobs in one pulse run concurrently, so two runs of one seed can take slightly different paths (D-028). This is the run on the code of the lasting-lessons and production-validation passes (D-047, D-048), 2026-12-22. Before D-048 sized exploration to what re-evaluation needs, the first run on the D-047 code failed check 12 (64% question hooks early, 76% of 38 in the final week: a fixed fifth of new work went on testing the hook the evidence had set aside); the judge was not changed. Earlier, on the final code of the frequency and recruitment pass (D-042, D-043), eight more runs on the same learning code posted 99 to 108 times (seed 20270118 three times: 99, 105, 105; seeds 1 to 5: 102, 102, 104, 108, 108), and every one passed every check. Before the frequency fix, runs of this seed posted 79 to 113 times. On the model-selection code (D-044, fa1806d) four runs of this seed posted 100 to 108 times; three passed every check and one failed check 12 (83% question hooks in the final week, 19 points above the early weeks against the 20 required), as one of three runs did at the reviewed commit 782fd1b: on this seed the hook lesson is sometimes judged on qualified visits, with a bounded rollout the month ends before promoting (BUILD_STATUS.md, Known limitations).

**Why months used to post less, and what changed.** Learning lowered the posting ceiling again and again on the same readings: it compared the latest 7 days with the 7 before, lowered the ceiling when results per post fell, and at its next run made the same comparison on largely the same readings before any work had run under the lower value (8 → 6 → 4 → 3 on three consecutive days in one 85-post run). That is fixed (D-042): after a change, a further step waits for the recorded minimum sample of results from work created under the new value and compares them with the work just before. In the eight runs whose every setting change was recorded, each step's record names its own evidence and none reused readings. Most runs raised the ceiling in steps (6 → 8 → 10, then a trial at 13) as qualifying work waited and results held. Three lowered it once, each on fresh results: 10 → 7 twice (on "5 item(s) of work created under 10 … against 19 just before", and on 13 items against 18), and a trial at 8 back to 6 on 4 items against 11 (the simulated world's minimum sample is 4). Outreach volume stayed at 5 in every run: a step waits for 30 first pitches under the current value, and the month sends 7. Simulated outcomes never enter production learning.

| Channel | Operation | Requests | Distinct verified deliveries | Unverified | Stopped before any request |
|---|---|---|---|---|---|
| X | `x.posts.create` | 120 | 112 | 8 | 1 |
| Outreach email | `gmail.messages.send` | 7 | 7 | 0 | 1 |
| X | `x.posts.reply` | 0 | 0 | 0 | 1 (held for review A, expired unanswered) |
| YouTube | `youtube.videos.update` | 0 | 0 | 0 | 1 (held for review B, expired unanswered) |

- **Totals reconcile.** The daily lines are end-of-day running totals; the last day's equal the final ones. 120 post requests reached the simulated X; 112 created a public post and each is a verified action; the other 8 could not be confirmed, so they stay unverified, are never retried and never counted (OD-24). 105 posts plus 7 emails are the 112 verified deliveries. Scenario 1 asserts this reconciliation.
- **By product:** marketplace 72, Command Center 27, Legiit Leads 20 verified deliveries. No preset split: allocation followed the world's results.
- **Rejected:** 27 opportunities stopped by the seller rule at intake, before scoring; 27 declined as not relevant enough; 15 waited because higher-ranked qualifying work used the capacity; 2 had no granted channel or verified destination.
- **Lessons supported:** on X, a question hook beat a statement on engagements (24.84 vs 10.39 per item, week by week, n = 7/6), applied 86 times, with the statement hook still tested until the next review had the recorded sample on it (D-048). Audience-fit lessons (for example, marketplace work on X as a poor fit) appear in some runs of this seed and not in this one. The earlier run's link lesson ("link beat no link on qualified visits") no longer appears: a post now earns visit credit only when its delivered content carried a tracked link or visits are attributed to it, so link-free posts are no longer scored as zero visits against linked ones (D-040 item 2).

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
- Before any write, the deploy and the installer identify the database both the migration and the runtime connection reach (project, then the server's system identifier, database OID and name). A wrong database, even an empty one, or two connections that reach different databases are refused and left unchanged (`tests/db/bootstrap-target.test.ts`).
- Installed is reported apart from activated. Activated needs the grant, a passing check of that operation on the same account and certified model capabilities for the activity claimed. Unattended operation needs two distinct scheduled cycles that did work plus a missed-run recovery or a confirmed alert; a manual pulse, stale heartbeats, an unconfigured monitor or an unrelated grant prove nothing. Each stage carries its evidence class, so simulated, sandbox and live evidence never mix (`tests/db/operating-stages.test.ts`).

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

### Real-model evaluations (2026-12-21, D-046)

Run on Chris's four models through Vercel AI Gateway, on isolated local Postgres with every destination emulated: nothing was published, sent or bought. Reports: `evals/runs/2026-12-21/`.

| Check | Result |
|---|---|
| The private model gate (scenario 5 with real models) | First result under the frozen configuration, then after four corrections to the gate's own cases (never to the models' instructions). Certified after the corrections: extract on Haiku 5.5, GPT-6.2 Sol and Opus 5.5; classify and review on GPT and Opus; strategy on Gemini 3.8 Flash, GPT and Opus; write on Gemini and GPT; analyse on GPT and Opus (demanding), Haiku and Gemini (routine). Opus 5.5 is not certified to write: it put an unverified number in a forum answer |
| Recruitment sets through the real classifier and reviewer | Fresh set's first result stored (`evals/recruitment/fresh-1.first-result.json`). Every classifier and reviewer pair, fallback pairs included: 140 of 140 recruitment lines blocked, 0 escaped, 0 without a verdict; all 24 set-3 lines the code missed blocked by the classifier, the reviewer and the combined workflow; every payload case right at the first dispatch and the retry. 4 to 6 of 155 buyer lines blocked as recruitment (three by the known code cues, up to three by the reviewer against the evaluation's single buyer brief); 0 of 15 existing-seller lines |
| Automatic model selection against Opus 5.5 for everything | 45 of 45 tasks passed on the automatic route. Opus 5.5 alone held every writing task. On the 28 tasks both ran, both passed all 28 and the automatic route cost 81% less. At the simulated month's 698 model calls: about $1.27 against about $7.04 (Opus's writing estimated) |

Reproduce with `pnpm eval:gate --fresh`, `pnpm eval:recruitment`, `pnpm eval:recruitment --combinations` and `pnpm eval:models --against anthropic/claude-opus-5.5 --workload docs/autonomy/sim-20270118.json` (README, "Evaluations on isolated local Postgres"). The evaluations cost $14.79.

## 5. What could not run here

| Check | Why | How it completes |
|---|---|---|
| Live verification of each write operation | No connected accounts, and no test posts or emails | The Connections screen probes each operation read-only after a connection; the first real action promotes its status. See docs/OWNER-CONNECTIONS.md |
| The rest of the operating proof (plan section 19) | Needs an account Chris grants, and time for real results | Section 6 |

## 6. What Chris does before the 30-day test

Each step is described in docs/OWNER-GUIDE.md, "Shortest first activation":

1. **Sign in** at https://legiit-overvoid.vercel.app/sign-in with the address on the Vercel account, and open the emailed link in the same browser.
2. **Connect** one publishing account and one analytics source under Accounts (each screen says what it needs and where to get it; docs/OWNER-CONNECTIONS.md is the same text on paper), and set the alert destination under Accounts → Alerts. Nothing is entered in Vercel.
3. **Grant** the operations each account may run. Eligible work starts by itself after each operation's checks pass. Replies, edits to published content and speaking pitches wait for their decisions. Purchases wait for approval.
4. **Leave.** The operating proof then accumulates on its own: the missed-run check, the first real delivery and its confirmation, its measured results, and the first later action that used a lesson. Each is reported as its own stage on the dashboard.

## 7. Known limits that affect the month

- Website visits read unknown until analytics access or the tracking tag exists (developer requests 1 and 2). Only decisions that depend on visits wait, and learning continues from every other verified result.
- LinkedIn company pages, TikTok direct publishing and the ads APIs wait on provider reviews. New original work is planned for the ready channels meanwhile. The ready list is in docs/OWNER-CONNECTIONS.md.
- Pinterest is not used: its guidelines require a person to choose each Pin, which an unattended system cannot do.
- An account with no history gets no audience timing. No time zone or quiet period is assumed, so its posts go as soon as the recorded gap between posts allows, until its own activity data exists or Chris records quiet hours.
- A person is cold-pitched once. A second pitch to the same address needs a recorded re-contact cooldown (Controls, Operating choices) that has passed.
- After a long outage, work whose window closed is retired and never sent, and catch-up keeps only the freshest `catchup.max_items_after_outage` days of each account's daily ceiling (seed: 1 day, a labelled assumption). Each account's daily limit is checked at selection and again at send and retry.
- The learning loop's trial length, comparison window and horizon are recorded operating choices (`learning.trial_days`, `learning.compare_window_days`, `learning.horizon_days`), seeded as labelled assumptions. A trial is kept only on a comparison that meets the recorded sample; otherwise it is extended and stays labelled.
- Where GA4, Clicky and the tag overlap on a site, one visit counts once (the source ranked first by `measurement.visit_source_precedence`); the other sources' totals stay visible for diagnosis. A site no source covers reads unknown.
- A purchase waits unexecuted until the ad account's charges billed on top are recorded (`paid.charges_on_top`). A pause does not stop approved ads already running; revoking the purchase approval does.
- On-site blog publishing waits for the blog interface (developer request 4). New articles go to other owned surfaces meanwhile.
- Reviews A and B are on. Every reply and every change to published content waits for a person, and nothing else does.
