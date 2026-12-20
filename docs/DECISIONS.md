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

## D-014 Media rendering and ffmpeg (checked 2026-12-19)

- **Images render inline in produce.** Plan §9 item 15 says deterministic layouts render to images in a function. The designer role picks a layout and short texts from the final copy; `src/media` fits them with the bundled font's own metrics, renders SVG with resvg (bundled Inter 4.1, OFL-1.1, `loadSystemFonts: false`), encodes PNG (resvg) or JPEG (jpeg-js 0.4.4, BSD-3-Clause) and validates dimensions, format, size, text bounds and WCAG 2.2 contrast (4.5:1 for all on-image text) before the file is stored. Overflow goes back to the designer as a targeted repair; what remains is a content defect on the work order (blocked, `ov.defects`), never a truncated or placeholder image. The entry (`url, type, width, height, contentType, sha256, bytes, rights`) is attached before the quality passes, so the seller-rule classifier, the reviewer, the audience gate and the send gate read the text on the image.
- **Video runs in its own job class, `media_render`.** The plan puts clipping, captions and vertical variants "with ffmpeg in an isolated job". produce asks for it before any model call and waits (deferred, wake `media`); media_render writes the validated entry to `wo.meta.media` and wakes produce. Clips are cut only from a recorded source (`ov.media_sources`, migration 0014) whose rights are owned or licensed, named, unexpired and not revoked; a clip with no recorded source is refused (defect `source_missing`, one exception per source). Captions come from the source's transcript and are drawn with the same font and renderer as images (PNG overlays), so no system font, fontconfig or libass is needed.
- **ffmpeg on the host.** A serverless function host does not ship ffmpeg, and a clip can need longer than one function run (the encode bound is 120 s plus 4 s per output second; the job lease is twice the function maximum, D-009). The host Chris chooses therefore needs either an ffmpeg build with libx264 and aac available to the function (`OV_FFMPEG_PATH`, `OV_FFPROBE_PATH`), or `media_render` jobs routed to an isolated job runner that has them. Until then `media_render` reports "needs setup" (exception `media_setup`, scope `media:ffmpeg`), the work orders that need video wait, and everything else continues. Output is never faked: there is no placeholder video, and every file is checked with ffprobe and by reading its MP4 boxes before it is stored.
- **Media store.** Instagram, Threads, Facebook, Pinterest and TikTok (PULL_FROM_URL) take media from a public https URL. `MediaStore` puts bytes under a content-addressed key and returns that URL; the reference adapter is Supabase Storage (POST `/storage/v1/object/{bucket}/{key}`, public URL `/storage/v1/object/public/{bucket}/{key}`, read back with HEAD after upload), configured by `SUPABASE_URL`, `SUPABASE_SECRET_KEY` (sent in the `apikey` header) and `OV_MEDIA_BUCKET` (a public bucket). Without them, work that needs media waits with one exception (`media:store`). TikTok additionally requires the media host's domain or URL prefix to be verified in the TikTok developer portal.
- **Brand kit.** Colours, logo and wordmark come from the setting `brand.kit.<identity>` or `brand.kit`. Until one is recorded, a neutral placeholder kit is used and every entry says so (`kit.neutralDefault`).
- **Next trigger to revisit.** A platform changes a documented media requirement (each spec cites its page and read date in `src/media/specs.ts`), or render or encode times in `ov.job_runs.usage.renderSeconds` approach the function limit.

## D-015 Events (family 20)

- **Only verified event records start work.** An event is a verified `event.*` fact: one staff recorded and the verification job confirmed on its source page (D-016), or a scheduled live stream read from a granted YouTube channel. A rumour, a trend finding or an unverified record makes nothing.
- **Milestones are an operating choice.** `events.milestones` gives each milestone's offset from the start and its window. The seed is a labelled assumption with high uncertainty, because there is no first-party data yet; it changes on attendance and registration results by milestone. A milestone sends only inside its window and inside the audience's recorded active hours. When no sending time is left in the window, the work is retired: nothing is sent late.
- **Statements are written by code, in UTC.** The copy is given the event as `"Title" starts Wednesday 6 January 2027 at 17:00 UTC (url).`, made from the record by `factStatement`/`eventSummary`. No ISO date reaches a writer, so the number check never sees digits that no fact states. Each piece of work receives only its own event record, never another event's.
- **A record that changes is never sent as it stood.** At dispatch, every fact the copy rests on (the writer's cited facts plus the work's own event record) must still be verified. If its value was first recorded after the copy was written (`sources[0].valueSince`), the action is stopped. If the start or page of an event moved, the unsent invitation is retired and the new record's milestones (a new dedupe key) replace it. Any other change rewrites the copy from the current record.
- **The email audience is named by the record.** An invitation is emailed only to the audience the record names: a staff-chosen audience from the lists in an account's grant, or the audience field of another verified source. It is never guessed. Without one, the event is posted only.
- **QR codes.** Each linked invitation gets a short link and a QR code. The code is stored as PNG in the media store, and the SVG is made on demand from the same code. A missing store or link base is recorded on the work order and never holds the send. A link-free arm of an experiment carries no QR.
- **Speaking pitches.** Pages that publicly invite speakers (`events.speaking`) become cold pitches proposing Chris. Each waits for his approval of the exact pitch and named recipients (rule C) whatever reviews A and B are. Wording that would commit him to attend is refused by code before anyone is asked (`commits_chris`).
- **YouTube scheduled streams.** `youtube.live.upcoming` shares the search quota bucket with `youtube.search.list`. Its readings are versioned by start (`<videoId>@<start>`), so a moved stream is a new reading. A stream no longer listed before its start is withdrawn (unverified). A record not refreshed for 30 days is reduced to its id (YouTube Developer Policies III.E.4). It reads only public streams of the granted channel.

## D-016 Facts ledger

- **Staff record, a job verifies.** The owner and the instruction editor record a claim or an event in the dashboard with its public source page and an excerpt copied from it. The record starts unverified. The `fact_verify` job reads the page through the public page fetcher, which honours robots.txt and refuses non-public addresses. Only a page that shows the excerpt (and, for an event, its title) makes the fact verified.
  - A page that no longer shows it, or answers 404/410 or with non-HTML, makes the fact unverified.
  - A page that cannot be read leaves the status as it is, and the read is retried with job backoff.
- **Who can set verified.** Only the job role or the superuser can set it. The database trigger on `ov.facts` refuses a dashboard write of any status but unverified, stamps `recordedBy`, `recordedAt` and `valueSince` from the session and clock, and refuses writing over a fact another source owns.
- **Re-reading is an operating choice.** `facts.reverify_hours` is a labelled assumption of 24 hours, overridable per source host. It changes when re-reads find facts changed.

## D-017 Link-free awareness (OD-06)

- **What counts.** Awareness is our own verified public post that carries no link (kind `own_post`), and a placement that shows our item without linking to Legiit (kind `placement`). Each is recorded once per public URL in `ov.awareness` with the opportunity's scored audience relevance (unknown when none was scored), the work's locale and channel.
- **Never visits.** Awareness rows never create visits, conversions or learning credit for visits. The daily report and the dashboard show "link-free awareness (not visits)" with its split by kind and by locale; a work order without a locale is shown as "not localized".
- **Where it is recorded.** The reconciler records an own post when it verifies a link-free original from its signed-out view. Measurement records a placement found by the placement check that has no link to a Legiit host.

## D-018 Spelling for localized work

- **Rule.** Work for a British-English locale (en-GB, en-AU, en-NZ, en-IE) is checked for American forms after the localiser runs (`src/core/spelling.ts`). The list covers the common -ize/-yze stems, -or/-our, -er/-re, catalog, defense, the doubled-l forms and fulfill. URLs are not checked.
- **Repair, then hold.** When American forms remain, the localiser runs once more with a glossary naming each word and its British form. Anything still American becomes a content defect, so the quality check fails and nothing is sent with American spelling.
- **Trigger to revisit.** A reviewer edit or a rejection that corrects a spelling the list missed.

## D-019 Bounded country trials (family 21; OD-04, OD-20, OD-22, OD-23)

- **When.** Country demand is an international opportunity only when two or more independent sources show buyers in that country. A finding about selling on Legiit, or one classed as not a buyer, is never demand. The country signal's own conclusions are not counted toward the home market. The audience is buyers only when every counted finding was a buyer's; otherwise it stays unknown.
- **One trial per country, bounded and labelled.** Legiit has no verified results in a new country, so selection opens one experiment (`ov.experiments`, subject `country:<code>`). It is labelled as an assumption on the experiment and on every work order in it. It is limited to `learning.min_sample` items, the sample its decision needs. More work for that country is held, with the reason, until the decision. Without a recorded minimum sample no trial starts.
- **Decided by learning on verified outcomes only.** The trial's matured verified outcomes are compared with the same accounts' other verified work on the trial's metric, falling back to the same channels' work (`concludeTrial`, the rule used for operating-choice trials).
  - Held up: the country scales, and later work is planned like any other.
  - Fell, or fatigue signals rose: the country does not scale. A new trial may start once the decision expires (the lesson horizon).
  - Too few verified outcomes by the decision date (the country signal's evidence window): the trial is extended unchanged and still not scaled.
- **Separation of roles.** The application role may only open a trial; only the learning role decides one. Simulated results never decide a production trial (learnable evidence classes).
- **Seller rule.** A country item worded to recruit sellers stops at the intake gate, so no trial opens for it.

## D-020 Qualified visit rate, paid cost per qualified visit and the fully loaded figure (family 22)

- **Computed from the visit ledger.** Reports and the dashboard compute the funnel from stored visits with the same pure function the scenario 3 fixture tests (`funnel` in `src/core/measurement.ts`, read through `src/measurement/funnel.ts`): filtered sessions by reason, eligible, measurable, qualified, the qualified visit rate (qualified / measurable) and measurement coverage (measurable / eligible) beside it, overall and per destination group. Visits are keyed by event id, so a replayed reading changes nothing.
- **Paid cost per qualified visit is matched.** For each campaign Overvoid launched: the spend the ads platform reports to date divided by the qualified sessions attributed to that launch to date, so numerator and denominator cover the same campaign and span. A handed-over campaign has no tagged sessions to match and is not listed. Clicks and impressions never create visits.
- **Fully loaded, declared.** A separate figure adds the costs attributable to the campaign's work order: AI (live role runs of its jobs at recorded model rates), creative (rendering time at the recorded rate), placement (approved fees on that work), other (durable-job events and per-call provider charges at recorded rates). Each line states its basis (provider report, estimate, recorded commitment, none). Any line with no recorded rate or amount makes the figure unknown with the reason; media in another currency than the recorded rates (USD) makes it unknown until an exchange rate is recorded.
- **Unknown, never zero.** A zero or missing denominator, unreported spend, or no analytics source reads unknown with its reason, shown as such in the report text and on the dashboard.

## D-021 Operating values the owner records (OD-20)

- **Editable, never unsupported.** Frequencies and other operating values stay editable (revision 2), and being editable does not justify a value. The owner can record a new version from the dashboard; it goes through the same validation as calibration and learning (`validateChoice`): method, change trigger, rationale, uncertainty and applicability are required, a verified or trial value needs a dated source or first-party data, and a trial needs its bound and expiry. Learning keeps tuning the value from verified results afterwards.
- **Scheduler interval.** The pulse interval needs the selected host's documented scheduling or measurements of the deployed pulse, even as a labelled assumption. The application and a database constraint (`pulse_interval_has_basis`) both refuse it otherwise.
- **Who.** Owner only (database trigger `guard_web_write('owner')` on `ov.operating_choices` for the web role). No staff role writes operating values; Chris's priorities and their cut-offs keep their own owner-only path.

## D-022 Recovery paths found by scenario 4 (plan sections 9, 11 and 13)

- **Destinations are rendered at send time.** A linked send renders its own destinations inside the dispatch job, after the attempt falls due and before the policy gate (`renderDestinations` in `src/engine/pipeline/ops.ts`, called from `src/engine/dispatch.ts`). A page that started redirecting to the seller sign-up path after planning is caught there and the linked send is retired; a send never goes out on a page older than its own due time (`destinations.last_checked_at`, migration 0026). Rendering inside the send job adds no scheduler pulses. Where no page renderer is registered nothing renders destinations, the six-hourly sweep included, so the check applies only where the renderer is. A failed render fails that attempt; nothing is sent meanwhile.
- **Interrupted production resumes.** A produce attempt that fails after claiming its work order is resumed by the job's next attempt (`work_orders.producing_job`). A job out of attempts blocks its work order with the reason and the job id, and a replay of that job resumes the same work order. Nothing is produced twice.
- **Review defects are repaired.** The fresh-context reviewer's defects go back to the copywriter as targeted repairs within the recorded repair limit, while repairs make progress. Seller-rule findings are never repaired into eligibility: they retire the item.
- **Newest report wins.** Ad spend and organic metrics are stored at the provider's report time. A delayed reading of an earlier moment is kept in the history and never replaces a newer one; a replayed reading adds nothing.

## D-023 Dead-letter list with selective replay (plan section 11)

- **What is listed.** Jobs that ran out of their recorded attempts (`state = 'dead'`), newest first, with the last error and what each was working on, in the Status section of the dashboard. Everyone signed in sees it.
- **Who replays.** The operator role (or the owner), one job at a time. The dashboard can only move a job from dead to queued; the database refuses any other change from the web role (column grant and trigger, migration 0027). The replay is attributed and audited, and the job's attempts are counted afresh. A replayed job runs every check it always runs, so a replay never bypasses a review, a pause or the seller rule.
- **Sends resume by themselves.** A dispatch that dies before claiming its action (a failed page render, a database fault) leaves nothing sent; the action is evaluated again after the dispatch class's recorded retry cap, under a new sequence number. With no recorded cap it waits for a replay. The list marks such a job as already re-evaluated.

## D-024 The pulse and the monitor's thresholds tune themselves (OD-20; plan sections 7 and 11)

- **What is observed.** Every pulse that is not paused records its time and how many jobs it claimed (`ov.pulse_log`, migration 0028). Dispatch queue delay comes from the jobs' own runs, missed opportunities from `ov.missed_windows` (stage `selection`, not waiting for a person), and recovery durations from `ov.recovery_requests`.
- **When.** A weekly job (`scheduler_tune`; its cadence is itself a recorded choice) reads the last window. Nothing changes until a full window has been observed. Afterwards the log keeps only that window.
- **Interval.** Pickup latency is the p95 gap between pulses plus the p95 dispatch queue delay. It is compared with the tightest recorded pickup need (`scheduler.max_pickup_latency_seconds`, per job class: a due send, a recovery).
  - A late p95 or any missed opportunity halves the interval, never below the host's minimum (`scheduler.host_min_interval_seconds`, from the host's documentation).
  - When more than the recorded share of pulses find nothing due (`scheduler.lengthen_when_empty_share_above`) and twice the p95 still meets the need, the interval doubles: half the runs, the same pickup. Because the doubling needs twice the measured pickup to fit, it does not oscillate with the halving.
  - Otherwise it stays. Each change is a new verified version with the four measurements as its first-party basis.
- **Thresholds.** The monitor's late threshold is two intervals plus the p99 lateness the scheduler actually showed, so normal lateness raises nothing. The incident threshold adds the p99 time a recovery took (two more intervals while none has been measured). Both are written as verified versions with their measurements.
- **Applied without a redeploy.** The deploy command may register the host's scheduler at the host minimum and record that period as `scheduler.registered_pulse_seconds`. The tick route then treats a call that comes sooner than the recorded interval, less half a registered period for jitter, as no pulse (`pulseDue` in `src/engine/tick.ts`). Without that setting every call is a pulse, as before.
- **Trigger to revisit.** A false alert or a late detection; a host whose scheduler cannot run at a fixed minimum.

## D-025 Legiit's category directory and the staff lists discovery reads (task 19; OD-24, plan sections 2 and 3)

- **Categories come from Legiit's own sitemaps.** Each reading of the categories and sub_categories sitemaps (not a 304) reports every listed URL as a listing item. Each one becomes a verified fact `category:<slug>` or `category:<slug>/<sub>`, with the sitemap and the reading time as its source. A category missing from a complete reading of its sitemap stops being verified. A cut or partial reading removes nothing, and a fact staff blocked stays blocked. The sitemaps carry no names, so a category is named by the words of its slug and nothing else is assumed (`src/legiit/categories.ts`).
- **What reads them.** Listening queries and AI-panel questions are built from top-level categories. Each query becomes one listening source per granted account, so subcategories feed them only through staff-added queries. The subcategory facts stay in the directory.
- **Staff lists.** Six lists steer discovery: listening queries, AI-panel questions, watched pages (link and mention openings), podcast feeds (Chris's own shows), podcast shows (guest openings) and event pages (calls for speakers). They live in `ov.staff_lists` (migration 0029). The instruction editor or the owner edits them on the dashboard, and every change is attributed and audited with what was added and removed.
  - Queries and questions worded to find people seeking freelance or seller work are refused at save and dropped again where they are used (OD-09).
  - Pages must be public http(s) addresses and are read through the public-address fetcher.
  - Each list has an input bound (a query multiplies into sources, a page is read on every run). The bound limits input and is not a target.
- **When a change applies.** A saved list queues a source sync in the database, so it applies at the next pulse. The sync sets the listed pages on the sources it owns and reads those sources at once. Sources that staff or tests configured themselves keep their own configuration.
- **Trigger to revisit.** Listening that misses buyers a subcategory query would have found; a list that needs more than its bound.

## D-026 A strong, time-sensitive lower-priority opportunity reaches its slot (OD-02; plan section 10)

- **What was wrong.** Scenario 1 sometimes failed "a strong, time-sensitive Leads opportunity still runs", depending on timing between runs. Six faults combined:
  - Every buyer conversation scored the same evidence (attention only), so a post that states a dated need never met the override's evidence floor.
  - A qualifying item held for capacity was rechecked on a halving timer rather than when its pool opened a slot. So it was often absent from the run where it could compete with primary work, and on a busy day its window closed first.
  - When proven work existed, the exploration share kept trials in list order, not by how soon their windows close.
  - The cost of making primary work wait was a step function of its own deadline. A primary item with two days left always scored 0.2, above the override's ceiling of 0.15, even when one more slot would use only a small part of its window.
  - The rule could displace only primary items chosen in the same run. Primary work already produced but not yet sent kept its slot however long it could wait.
  - Posts on one account went out first come, first served. A time-sensitive item selected in time could still queue behind posts with days to spare and miss its window.
- **Evidence.** The extractor copies a time frame the writer states ("we need B2B leads today") into `statedTimeframe`. It counts only when those words appear in the verified quote, so the model cannot add urgency. A dated need is direct evidence that the need is real and current, which attention to a post does not show. It adds 0.1 to the item's evidence strength, a labelled starting weight, so with ordinary attention it reaches the override's floor. The override thresholds themselves are unchanged and remain Chris's to set; learning cannot move them.
- **Recheck at the next slot.** Capacity reports when a rolling one-day ceiling opens its next slot: when the oldest counted post, or outreach sequence, leaves the day. For a newsletter segment it is the next allowed issue date. Held qualifying work is rechecked then, or at the earlier fallback. Everything waiting for that slot competes in one run, where the priority rule decides.
- **Trials.** Where the exploration share limits trials, the ones whose windows close soonest are kept. A proven item displaced by a trial the share then held back takes its slot back, so no slot is left empty.
- **Reproducible runs.** Jobs due at the same moment are claimed in the order of their stable keys rather than random ids, so a seeded simulation claims the same queue the same way.
- **Stated deadline.** Where the writer states a time frame, the opportunity's deadline is the end of that time frame, read in the writer's latest possible time zone (UTC-12 to +14) so it is never earlier than they could mean: "today", "ASAP" or "tonight" end with their day; "tomorrow" ends with the next day; "this week" ends on Sunday; "by Friday" ends on the next Friday. The generic listening window applies only where it is earlier. An unrecognised phrase sets no deadline (`src/core/stated-deadline.ts`).
- **Cost of waiting.** A primary item's delay cost is the share of its remaining window that one slot gap uses: the account's recorded minimum gap between posts, or a day divided by its daily ceiling. It is at least 0.05, since every wait costs a little, and 1 where the wait would close the window. Open-ended work costs the minimum. This is a labelled starting rule; the override's thresholds are unchanged.
- **Committed but unsent work.** Where a post pool has no free slot, a qualifying, time-sensitive lower-priority item the strategy left out may take the slot of a post that is produced but not yet dispatching. The override rule must hold against that post's cost of waiting. The post is retired with its reason, its work order closes, and its opportunity returns to selection, so it runs at the next slot rather than being declined. At most one slot changes hands per pool per run. Nothing waiting for a person and nothing dispatching is touched, and the ceiling is unchanged.
- **Send order.** Unsent posts on one account go out earliest deadline first. Where the next free time for a new post falls after its window closes, it takes the earliest queued time held by a post that can still go at the later time inside its own window, and that post moves to the later time. Only the times are exchanged, so the recorded gap and active hours still hold, and no post is moved past its window.
- **Trigger to revisit.** A missed window on time-sensitive work while capacity existed; staff reporting urgency that the extractor did not copy; primary work displaced repeatedly; a moved post whose results fall measurably against posts that kept their time.
