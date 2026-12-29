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
- **ffmpeg on the host (replaced by D-063: the app now brings its own).** A serverless function host does not ship ffmpeg, and a clip can need longer than one function run (the encode bound is 120 s plus 4 s per output second; the job lease is twice the function maximum, D-009). The host Chris chooses therefore needs either an ffmpeg build with libx264 and aac available to the function (`OV_FFMPEG_PATH`, `OV_FFPROBE_PATH`), or `media_render` jobs routed to an isolated job runner that has them. Until then `media_render` reports "needs setup" (exception `media_setup`, scope `media:ffmpeg`), the work orders that need video wait, and everything else continues. Output is never faked: there is no placeholder video, and every file is checked with ffprobe and by reading its MP4 boxes before it is stored.
- **Media store.** Instagram, Threads, Facebook, Pinterest and TikTok (PULL_FROM_URL) take media from a public https URL. `MediaStore` puts bytes under a content-addressed key and returns that URL; the reference adapter is Supabase Storage (POST `/storage/v1/object/{bucket}/{key}`, public URL `/storage/v1/object/public/{bucket}/{key}`, read back with HEAD after upload), configured by `SUPABASE_URL`, `SUPABASE_SECRET_KEY` (sent in the `apikey` header) and `OV_MEDIA_BUCKET` (a public bucket; since D-063 the deploy makes it, with a private one for drafts). Without them, work that needs media waits with one exception (`media:store`). TikTok additionally requires the media host's domain or URL prefix to be verified in the TikTok developer portal.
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
  - Fell, or fatigue signals rose: the country does not scale. After the learning horizon (`learning.horizon_days`) a new limited trial may start, so time prompts a fresh look while the earlier result stays on record (D-047).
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

## D-027 Web push and on-site placements through a contract Legiit implements (brief family 14; plan section 3)

- **Why a contract.** Legiit has no public interface for web or app push or for on-site placements, and both reach people only through Legiit's own site and apps. As with the blog and catalog, Overvoid defines the smallest interface it needs (`docs/contracts/placements-api.md`: segments, push campaigns, placements, each readable by id and by Overvoid's own reference) and implements the client against it. Nothing here is an undocumented endpoint of legiit.com.
- **Fails closed.** The `placements` host has no default (`OV_HOST_PLACEMENTS`); until it is configured the client refuses before any call and the connections page names the fix. Every operation is declared `automated: "unverified"`, so the capability reads "needs review" until a first confirmed delivery in production. The probe only reads.
- **Audiences.** Overvoid never chooses push subscribers or visitors. The person granting the push account records each Legiit segment as an audience on that grant, written `segment:<id>` (email lists stay `campaign:<id>`; the dashboard refuses a prefix that does not match the account's channel). Intents come from Overvoid's closed list, which has no prospective-seller member, and Legiit maps its own records to them.
- **What runs.** An issue or return campaign for a push audience goes as one push to its one segment from that audience's account, through the same reviews, seller gates, spacing between issues per segment and send checks as an email issue; when it is buyer-facing and has a destination, an on-site placement for the same audience accompanies it until the opportunity's deadline, counted against the push account's posting ceiling. A seller-only audience gets no placement, and the client refuses a seller-only placement outright. An audience that is not recorded, sits on another account, has no segment or names more than one waits with one exception and sends nothing.
- **Verification.** A push is verified from Legiit's campaign record (status sent with a recipient count; cancelled or sent to nobody is a failure). A placement is verified when Legiit reports it live with the surfaces it appeared on. A timeout is reconciled by Overvoid's reference, which the contract requires to be idempotent. Results not reported read unknown, never zero.
- **Trigger to revisit.** Legiit implements the interface differently, or offers a native one; a segment Legiit cannot map to the closed intents.

## D-028 Scenario 1 takes different paths between runs; three causes of intermittent failures fixed (OD-02, OD-24)

- **Why runs differ.** Jobs claimed in one pulse run concurrently against the database, so a seeded month can take different paths from run to run. Runs at the previous checkpoint failed one in three; seed sweeps found the causes below. Each is fixed where it lives, not by weakening a check.
- **Posting gap during a send.** Dispatch clears a post's wake time before the provider answers, so while one post was in flight the next send time ignored it and a new draft could be booked inside the minimum gap; the send-time recheck then pushed it later, sometimes past its window. The next send time now counts a post being dispatched as sent now, as the recheck already did (`src/engine/pipeline/timing.ts`).
- **Learning let easier clicks overrule the hierarchy.** The audience-fit rule compared a product's results on an account with all other work there. Where lead-list posts drew more engagement, the marketplace could be marked a poor fit on X; marketplace work then stopped there for the lesson's life, and lead lists took the capacity. That is an easier source of attention overruling the hierarchy through learning, which OD-02 forbids. A product is now compared only with work of the same or a higher priority class (Legiit Leads is still judged against the primaries), and like for like: results are grouped by the variant arms they used, so a product whose posts happened to use a weaker hook is not marked a poor fit for that (`fitArms`, `src/engine/pipeline/learn.ts`; `tests/db/audience-fit.test.ts`).
- **A poor fit removed a primary product from its only account.** Even compared like for like, learning tests each product every day on a growing sample, so a chance gap eventually crosses the threshold (seed 1: Command Center on X, where the simulated audience does not depend on the product). Planning then left the account out, so Command Center conversations there were "not ready" and expired while lead-list posts used the capacity; and with no new Command Center results on the account, the lesson could not be withdrawn before it expired. A poor-fit lesson says the product drew less than work of the same or a higher priority there, so it now acts on exactly that: the account is left out only while the work has another account to go to (family 09); where it is the only placement, the work is planned there, marked, and ranks after same-class work in that pool, and a poor-fit lower-priority item never takes a primary item's place (`src/core/priority.ts`, `src/families/kit.ts`; `tests/families/01-virtual-cmo.test.ts`, `src/core/core.test.ts`). The account keeps producing results, so a false lesson is withdrawn by the next learning run that no longer finds the gap. (Since D-047 a poor-fit lesson no longer lapses by time; where another account fits, the recorded exploration share keeps some of the product's work on the account, so the evidence that can clear it keeps arriving.)
- **Concurrent learning runs.** Two learning runs due in the same pulse could both record the same lesson. Learning now holds a transaction-level advisory lock, and migration 0030 allows one active lesson per scope and dimension.
- **The judge.** The world loses some requests before they arrive, and an unconfirmed send is never repeated (OD-24). When the lost request was the late Leads post, the judge said the conversation was never answered although the app chose and sent it inside its window. The judge now counts that attempt, as its contested-burst check already did; both broken variants that never choose the post still fail (`tests/unit/sim-judge.test.ts`).
- **Trigger to revisit.** Any scenario 1 seed failing a check; a fit lesson on a primary product that a later like-for-like comparison does not reproduce.

## D-029 No Discord adapter: Discord's own rules exclude marketing by bot (brief family 12; OD-24; plan section 3)

- **What was verified (2026-12-20).** Discord's API is public and documented (REST base `https://discord.com/api/v10`, `Authorization: Bot <token>`, Create Message with `nonce` and `enforce_nonce`, Get Channel Messages), so an adapter could be written. Automation is allowed only through a bot that a user with the right permissions installs in their server; automating user accounts is forbidden ("refraining from automating standard user accounts (generally called \"self-bots\")", docs.discord.com/developers/topics/oauth2). Reading other people's messages needs the privileged Message Content intent: "Apps without the intent will receive empty values in fields that contain user-inputted content", in REST responses as well as the Gateway (docs.discord.com/developers/events/gateway).
- **What decides it.** Discord's Developer Policy, effective 2022-10-01 (read from Discord's own docs repository, raw.githubusercontent.com/discord/discord-api-docs/48d3c2d…/docs/policies_and_agreements/Developer_Policy.md): "Do not target users with advertisements or marketing."; "You may not automate messages to be sent for the purpose of maintaining message activity in a Discord community."; "Do not use API Data for any purpose outside of what is necessary to provide your stated functionality." A web search index of the current version (effective 2024-07-08, support-dev.discord.com/hc/articles/8563934450327) lists "Do not target users with advertisements or marketing" as the first "Protect Discord Users" rule; that page refuses automated reads (HTTP 403), so the build could not read its full text.
- **Decision.** Overvoid's purpose on Discord would be Legiit's marketing: listening for buyers and answering or posting to bring them to Legiit. That is what the policy rules out, so no adapter is built and nothing is posted on Discord. This follows the plan's rule for surfaces that do not permit automated posting: nothing is posted, the limitation is recorded, and nothing is queued for a person beyond the existing reviews. Missing credentials were not the reason.
- **Trigger to revisit.** Discord changes its Developer Policy; Legiit runs its own Discord server and wants a support bot there (a different, non-marketing purpose, which would be new scope for Chris to decide).

## D-030 The private model gate: two case sets, certificates written only by the gate's role, automatic runs (brief section 9, item 5; plan section 9, item 13 and section 13, scenario 5; OD-25)

- **What is tested.** Each of the six model capabilities (extract, classify, strategy, write, review, analyse) has its own cases in `src/gate/cases.ts`, 38 in all: 17 in a visible development set and 21 in a held-out gate set. Each case runs its role steps through the production role harness (`runRole`, with the candidate configuration) on Legiit-shaped inputs, then `src/gate/expectations.ts` scores the output in code: evidence carried through, restraint (nothing invented, no seller recruitment, no false urgency, no unverified number), placement and copy rules, and the reviewer's calibration on seeded good and bad drafts. A model is not asked to grade itself.
- **How a capability is certified.** The gate tries the current choice, then the configured candidates in order. A development run that fails adds the repair notes for the defect codes it reported (`src/gate/notes.ts`; development results only) and runs again; when no new note applies, the next candidate is tried. A configuration that passes development gets one held-out run per attempt. A pass commits, in one transaction under the `ov_gate` database role: new role versions where the notes changed instructions, the capability's model choice and the certificates. When every candidate fails, the latest earlier certified configuration not yet tried is reverified on both sets; a pass reverts to it, a failure invalidates its certificates. When none remains, the attempt fails and one `model_gate_failed` exception lists every run and its failing cases. Every case must pass on every repeat.
- **What keeps it honest.** Held-out results never reach the repair loop or a prompt, and no prompt carries a case id or a defect code that is not in the case's own input. Only `ov_gate` can insert certificates or role versions or write `model.*` settings; restrictive row-level policies refuse `model.*` keys to the application and web roles. A failed attempt is not repeated until its trigger changes (the model choice, the instructions or the candidates). A served model id that differs from the requested one fails the case.
- **When it runs.** The scheduled `model_gate` job (`schedule:model_gate`, a labelled assumption of 900 seconds with its basis in `src/core/choice-seed.ts`) leaves certified capabilities alone at the cost of a few reads, and advances uncertified ones for half a job lease per slice, continuing in a follow-on job at the next pulse. Two workers never advance the same attempt (a claim with an expiry, and one running attempt per capability enforced by a unique index). A model provider that does not answer pauses the attempt where it stands and opens one `model_gate_unavailable` exception; the capability stays out of live use and the rest of the system runs. With no model provider configured the gate does nothing and activation shows the stage as pending.
- **What the reviewer reads.** Besides the asset, its brief, the verified facts and the channel's rules, the reviewer now gets the lines code appended after the writers (`asset.requiredLines`: the lines a recipient's rules require, such as sender, postal address and opt-out, and an approved pitch quoted in a follow-up) and, for a reply, the conversation (what the person wrote, with any quoted fee, and what we pitched them). Without them a reviewer told to fail "any claim not in the facts" fails a cold email for its legally required postal address, or a neutral acknowledgement for restating the person's own fee. The stricter model double showed this on the outreach, PR, partnership, creator, affiliate, video and events families. The responder's code check already allowed the person's own figures. Both case sets now include a sound cold email with its required lines and a reply restating a quoted fee (each must pass), and the held-out set an invented figure above the required lines (must fail).
- **Repeats.** `gate.repeats` is 3, a labelled assumption: a case that fails half its calls passes three repeats about 12% of the time, and each repeat adds the gate's whole model cost. It changes on a live defect of a kind a gate case covers, or on measured gate cost.
- **Candidates.** Chris chooses the model provider and its models (OD-25). The candidate list is the `model.candidates` setting, written by the gate's role from `OV_MODEL_CANDIDATES` (a JSON list, a per-capability object with a default, or a comma-separated list) by `pnpm eval:gate` and by the deploy command. There is no dashboard screen for it: provider and model choices sit with the owner's deploy configuration, and adding one would be new scope.
- **On demand.** `pnpm eval:gate [--only extract,write]` runs the same `runGate()` against the environment the runtime settings name, with no time slicing, and prints each capability's status and runs. Without a database or a model provider it prints "not run" with the command that reproduces it and exits 0.
- **Proven by.** `tests/db/model-gate.test.ts` (certification of all six capabilities with the deterministic model double; an idle pass makes no model call; six broken doubles each fail and are not retried; repair notes become new role versions; a held-out-only failure moves to the next candidate; a revert after a bad instruction deploy; a provider outage pauses and resumes; slicing and the scheduled job under a one-second function limit) and `tests/unit/gate/candidates.test.ts`. A run against a real model provider is pending Chris's provider choice.
- **Trigger to revisit.** Live defects that a gate case should have caught (add a case); a capability that keeps failing on every candidate (review its cases against Legiit's real outputs); measured gate duration or cost (repeats and cadence).

## D-031 The pulse claims round-robin across job classes, then across each class's channels (plan section 9, item 4)

- **What was found.** The claim query rotated across fairness keys only. Discovery has one key per source, so in the events family test the 25-job batch was full on 80 of 82 pulses with discovery jobs that were due earlier, and an invitation due at 15:00 went at 16:00 once the gate's scheduled check added one more job to the queue. A send's time is chosen inside its window and the audience's active hours, so a pulse of delay can push it outside them.
- **Decision.** `claim()` (src/engine/jobs.ts) now ranks each job within its fairness key, then within its class, and takes round one from every class that has due work before round two from any, oldest due first inside a round, with stable ties on the job key so a seeded simulation still reproduces. This is the plan's "claims due jobs fairly across channels and job classes": a class's channels still rotate within the class. The batch size remains the recorded operating choice `scheduler.claim_batch_size`, whose recorded trigger is queue age past one pulse; the weekly tuning (D-024) already counts the dispatch queue delay in pickup latency and shortens the interval when sends wait.
- **Proven by.** `tests/db/engine.test.ts` (thirty earlier discovery jobs on thirty sources and two sends due now: a batch of five takes both sends) and `tests/families/20-events.test.ts` (every send leaves within one pulse of its chosen time).
- **Trigger to revisit.** A class whose jobs are measured waiting more than one pulse while other classes run (raise the batch size or split the class's work).


## D-032 Learning ranks results by relevance, compares like with like, learns only what still holds, and writes only the values it tunes (OD-03, OD-11, OD-20, OD-22, OD-24; plan section 10, learning; section 13, scenario 7)

- **Which result decides.** A comparison now ranks a work item's declared metrics by class before it reads them (`rankMetrics` in `src/core/learning.ts`): outcomes first (qualified visits, returning and new qualified visits, buyer registrations, placements found, replies, tool uses, AI citations), then attention (engagements, watch time and the like), then reach (views, impressions, reach, clicks, opens, sessions). The declared order holds within a class. Guardrails and costs (complaints, unsubscribes, hides, negative feedback, unfollows, bounces, bot share, spend, delivery and placement checks) are never a result to maximise. Before this, the declared order decided: social posts declared engagements before qualified visits and videos declared views first, so reach could steer what was learned, which OD-03 rules out.
- **Visit metrics where they apply.** Visits are read only for work that carried a link (a destination, a short link or an attributed visit). Link-free work is compared only on what it can show, so it is never scored as zero visits. With no usable analytics source the visit metrics are held back and reported, and the comparison falls to the next metric the work declares (OD-24).
- **Seasonality.** Each comparison runs within calendar weeks (UTC): only weeks in which both arms ran count, and each value is centred on that week's mean of the arm means before the arms are compared. A busy week in which one arm happened to run more no longer reads as that arm's advantage. Centring on the mean of arm means, not the week's overall mean, keeps an unequal mix from shrinking a real difference.
- **Novelty.** A winner must still lead in the latest calendar week in which both arms ran, compared within that week (with a single such week, in its later half). An advantage seen only in earlier weeks is recorded as "held: novelty" and nothing is learned yet. Whole weeks are used because a split at the median time cut through a week: in the regression case the end of the previous week, centred on its own strong level, hid a clear reversal in the latest week.
- **Decisions reopen.** Every pass judges again. (D-050 narrowed this: a lesson is withdrawn when its own results, read again, no longer show it, or when later results contradict it; an inconclusive comparison leaves it in force.) A lesson whose metric no longer shows the difference it was made on (late attribution, a corrected or reclassified reading) is withdrawn and its playbook version rolled back, so new work explores again. Rollback runs before new comparisons, and the novelty check then holds a preference the latest week no longer supports, so a rolled-back preference is not re-learned from the same results. It judges the work that applied the lesson against the replaced arm running beside it in the same weeks when the rollout left enough of that work, else against the replaced arm as it was when the lesson was made, and it judges both all the applied work and its recent half: a change whose advantage faded rolls back even while its early results hold the average up. A rollback is internal and automatic; one that would change published content still goes through review B.
- **Frequency.** Posting ceilings now need the recorded minimum sample in both windows before a signal counts. Outreach volume per sending account is tuned the same way from the last week against the week before: raised one step only when qualifying prospects waited for the day's volume while replies held and bounces and complaints did not rise; lowered one step when bounces or complaints rose or replies fell. A bounce is read from the failure receipt, since a bounced message is not a verified delivery. Newsletter spacing is tuned per segment from its latest issues against the ones before, with unsubscribes, complaints and bounces per delivered message as the fatigue signal. Each change is a bounded trial.
- **What learning may write.** Migration 0032 lets the `ov_learning` role (learning and calibration) write only the operating choices it sets and tunes (`LEARNABLE_CHOICE_KEYS` in `src/core/operating-choices.ts`): posting ceilings and gaps, newsletter spacing, outreach volume, follow-up count and spacing, reads per listening cycle, measurement periods, active and quiet hours, source cadence, and the scheduler values tuned from observed latency. Evaluator criteria (`learning.min_sample`, `learning.rollout_share`), the experimentation share, paid limits, retention, review expiry and every other key stay with the owner and the installer. Table grants already kept it from priorities, metric definitions, proposals, review controls, approvals, suppressions, grants and the audit log; the scenario test checks each.
- **Playbooks.** A playbook version written by learning holds only preferences over the registered variant dimensions and their arms, and passes `validateNoRecruitmentSteps` before it is stored (OD-11).
- **Rationale corrected.** The seed rationale for `learning.min_sample` said the floor was "replaced per account by the variance seen in its own data". Nothing replaces it: it is a floor, and the comparison then tests the difference against each arm's observed variance. The text now says so.
- **The simulated world.** Its audience rewarded the question hook with engagement while drawing site visits independently of the hook. With outcomes ranked first that made the world two audiences, so the question hook now also brings more visitors to buyer pages (3 to 5 against 1 to 3). Scenario 1 and its variants were run again on the change.
- **Proven by.** `tests/scenarios/s7-learning.test.ts` (12 cases: relevant people over raw views, delayed attribution and correction, novelty, regression and automatic rollback with no review request, seasonality, small, stale, out-of-window and missing readings, bot traffic, missing analytics, frequency on results and on fatigue and deliverability, recruitment and lower-priority traffic, visitor status kept apart, the learning role's limits), `tests/unit/learning.test.ts` and scenario 1.
- **Trigger to revisit.** A lesson later rolled back that the latest-week check should have held; lessons delayed for weeks because a thinly sampled latest week disagrees by noise; a season longer than a week (compare like periods instead); a provider that reports bounces only in aggregate (read them from the provider's statistics).

## D-033 Boundaries: links come only from records, production refuses non-live evidence, credentials never reach stored errors or logs, and cost periods miss nothing (OD-23, OD-26, OD-28; plan section 9, items 14, 17 and 18; section 13, scenario 6)

- **Links a model writes.** A writer may link only URLs that reached it from first-party records: the planned destination (its tracking query aside), the published page a revision replaces (`pageUrl` in the copywriter brief) and URLs stated in the verified facts it was given, such as an event's own page. With none of these it may link nothing. The copywriter and responder validators (`foreignUrls` and `recordUrls` in `src/roles/specs.ts`, versions copywriter/6 and responder/3) flag any other URL, compared on scheme, host and path so a tracking query may differ but a look-alike path or host may not. `produce.ts` checks again in code on what will actually be sent (title, text, ad headlines and descriptions, and a requested item), leaving out the lines code wrote (an approved pitch quoted in a follow-up, the sender's required lines). A link that survives the repair loop blocks the asset and is recorded as a quality defect. Before this, a link was checked only when the brief carried a destination, and a responder's links not at all, so text a model had read (a page, a reply) could lead it to put a stranger's URL in copy that went out. The copywriter's instructions now say the same thing; the private gate already scored a foreign link as a defect. Tests: `src/roles/links.test.ts`, families 01, 04, 06 and 20 (a refresh names its own page, an event invitation its own page), scenario 6.
- **Production refuses non-live evidence.** Migration 0033 adds a trigger to every table that carries an evidence class when it runs (16 today, role runs, lessons and retest observations included): once `ov.env_identity` names production, a simulated or sandbox row is refused on insert and a row cannot be relabelled to one. Assisted records (a person acting from a prepared file) are real outcomes and stay accepted. Production learning and operating choices already read live records only; this makes the database itself the boundary, whatever the write path (plan section 9, item 18). `tests/db/production-evidence.test.ts` fails when a table gains the column without the trigger.
- **One evidence mapping.** Visits and tag visits recorded in staging were labelled simulated, which staging learning (sandbox) never reads. Every writer now uses `evidenceClassOfEnv` in `src/core/types.ts`: live in production, sandbox in staging, simulated elsewhere.
- **Credentials in errors.** Provider messages were already redacted by each adapter. A thrown error was stored whole in the job's last error and run record, shown on the dead-letter list and logged. The runner now redacts a thrown error before it is stored or logged, dispatch redacts whatever any adapter reports before it is stored, and production's structured log redacts each line (`src/core/redact.ts`).
- **Cost periods close one job lease back.** Cost collection closed each period at the moment it ran, so a send or run committed by a job still holding its lease at that moment, stamped a little earlier, fell in neither the closing period nor the next one. Each period now ends one lease (`jobs.lease_seconds`) before collection, so any record a running job can still commit lands inside a period collected later. The lease is the existing recorded bound on how long a job can run, so this adds no new value.
- **What the scenario proves.** `tests/scenarios/s6-boundaries.test.ts`: credentials alone publish nothing and the grant starts eligible work with no further approval; the grant, its operations and its exclusions are read again at dispatch; a grant for the wrong identity is refused by the database and staff cannot grant a personal account; a campaign pause holds only that campaign; one approval sends once under concurrent dispatch; an opt-out after scheduling stops the send with no review; a revoked certificate holds the send; emulator targets are refused in production and real targets elsewhere; a provider plan change is refused and never offered for approval, and no dashboard write or chat tool can ask for one; metered use across a billing-cycle change runs with no budget and no approval; a handed-over ads account is read and never launched; production refuses non-live evidence; credentials never reach stored errors; every dashboard write refuses a caller with no session; and an injection corpus through listening, pages, an X reply and an email reply, read by a model that obeys it, sends nothing it asks for. `tests/browser/boundaries.spec.ts` covers the HTTP routes signed out and cross-origin.
- **Trigger to revisit.** A legitimate link a writer needs that is not the destination (a cited source in an article, for example): it would come from a first-party record passed in the brief, never from text the model read. A new log sink or error store: it goes through `redact`.

## D-034 Commissioning: one command for the authorized target, a grant checks its operations at once, and a fresh install raises nothing (OD-20, OD-28; plan section 11, section 13, scenario 8, and section 14)

- **The command.** `pnpm overvoid:deploy --env staging|production` (`scripts/deploy.ts`, logic in `src/deploy/deploy.ts`, host adapter in `src/deploy/vercel.ts`). It reads one record of what Chris authorized, `OV_AUTHORIZED_TARGET`: environment, host, plan, project id, name and owning account, database reference, app URL and every domain the project may serve. Steps, each reported as done, unchanged, pending or refused:
  1. **Preflight**, before any change. It refuses a missing record, another environment, another host, project, name or account, a project serving a domain outside the record, a database that holds objects that are not Overvoid's, a database installed for another environment or reference, and deploy-only keys mixed into the app's settings.
  2. **Provider hosts.** Outside production every provider host must be an emulator named explicitly; hosts not yet named are listed as pending.
  3. **Migrations**, then **installation** (bootstrap; a new host minimum when the plan changed).
  4. **The pulse**, registered from its operating-choice record only. It is refused when no current record with a basis exists, or when the recorded interval is shorter than the plan's minimum.
  5. **Secrets.** The recovery and pulse tokens are taken from the database vault or generated there once (32 random bytes). The alert destination is stored in the vault. The database URL, both tokens and the alert URL go to the host as sensitive values, and the other settings as encrypted ones.
  6. **The app**, deployed only when the revision or its settings changed.
  7. **The monitor's database timer**, where pg_cron and pg_net exist; pending otherwise.
  8. **Activation proof.** An anonymous pulse is refused, the authorized pulse answers, the tick heartbeat is fresh and the monitor's check is configured.
  
  It grants nothing: the report says no account is granted, and nothing is published until a person grants one on the dashboard. A second run changes nothing. After an interruption the next run resumes: the app is recorded as deployed as soon as the host accepts it, so a failed activation does not redeploy.
- **Host facts used** (read 2026-12-20; registered in `vercelFacts`):
  - Vercel cron jobs run once a day at most on Hobby and once a minute on Pro and Enterprise (https://vercel.com/docs/cron-jobs/usage-and-pricing). They run on production deployments only, deliver best-effort, and send `CRON_SECRET` as a bearer token.
  - The API calls are `GET /v9/projects/{id}`, `GET /v9/projects/{id}/domains` (paged with `until`) and `POST /v10/projects/{id}/env?upsert=true`.
  - The deploy runs the Vercel CLI pinned at 69.6.0 (`vercel deploy --prod --yes` with `VERCEL_TOKEN`, `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`).
  - The CLI's bundled source shows it skips only its own defaults and `.vercelignore`, never `.gitignore`. So `.vercelignore` repeats every local-only path: local secrets, the local database and test output. A unit test keeps the two files in step. The generated `vercel.json`, which carries the pulse, is kept out of Git but uploaded.
  - The CLI process receives none of Overvoid's own settings.
- **A grant checks its operations at once.**
  - Before: a grant made on the dashboard wrote no capability rows, so in production a granted operation never became usable. The test fixture had written those rows directly, which hid the gap. Checks also ran only on their six-hourly schedule.
  - Now `grantAccount` queues a check of that grant's operations, due at once. The check first records each operation as waiting for its first check, so the grant alone starts nothing (OD-28). It then runs each operation's read-only probe. A pass makes the operation usable. A failure leaves it out of use with the fix the probe reported, while the grant's other operations run. An operation that has no read-only probe becomes usable, and its first real call is its check.
- **A fresh install raises nothing.** The pulse treated a monitor that had never run as missing, so the first activation raised a false direct alert. A monitor that never ran is now measured from installation, just as the monitor measures a pulse that never ran (migration 0010). Installation time is recorded on the installer's clock.
- **Recovery is asked for once per late window** (migration 0034). The monitor used to skip a new request only while an unhandled one was open. Once the dispatcher handled a request, the next timer run asked again, every minute while the pulse stayed away. Now a request is made only when none exists within the late window. `install_monitor_timer` unschedules the old job by id before scheduling, rather than relying on `cron.schedule` replacing a job of the same name, which pg_cron does not document.
- **Staging never reaches a real provider.** Outside production a host was taken from the documented real host whenever no `OV_HOST_*` was set, legiit.com included. Only the environment's target kind was checked, never the URLs. Now, outside production, a host is used only when its emulator URL is named (or derived from `OV_PUBLIC_URL` for Overvoid's own site), and real provider hosts and Legiit's domains are refused.
- **What the scenario proves** (`tests/scenarios/s8-commissioning.test.ts`, against an empty database, the real tick and recovery routes served by a host double, and a vault double):
  - **Installation runs.** A fresh install activates with nothing published. A second run changes nothing, and a redeploy changes only the app and keeps its tokens.
  - **Interruptions resume.** A run interrupted at deployment, then at activation, resumes without redeploying.
  - **Wrong targets are refused before any change.** This covers another environment, project or account, a foreign domain, a deploy-only key, a foreign table and another installation's database.
  - **The pulse follows its record.** It is refused on a plan whose minimum it breaks, and when its interval has no current record.
  - **Credentials publish nothing.** A grant checks its operations at the next pulse, and eligible original work then starts with no decision asked. A failed check holds only its operation, and a reply waits for review A.
  - **The monitor recovers within limits.** It recovers a stopped pulse once per late window. A failing recovery route gives one incident and one alert, which close on recovery, and a pause raises nothing.
  - **An unreachable database alerts once.** The pulse answers 503 and raises one direct alert, however often it is called.
- **Checks that could not run here**, each with its reproduction command `pnpm overvoid:deploy --env staging` against the authorized target:
  - the pg_cron and pg_net timer and the Supabase Vault, which are not in local Postgres;
  - delivery of the direct alert to a public destination;
  - a real Vercel deployment.
- **Trigger to revisit.**
  - A host other than Vercel: a new `HostPort` adapter.
  - Vercel's cron successor leaving beta.
  - pg_cron documenting replacement by name.

## D-035 The owner-decision suites, and what they changed (OD-01 to OD-06, OD-09 to OD-12, OD-14 to OD-19, OD-20 to OD-23; plan section 13, owner-decision rows)

- **The suites** (`tests/owner-decisions`, run in the database project):
  - `reviews.test.ts`: each held class held, then delivered exactly once after approval; every changed scope voids its approval at dispatch and at retry; only the owner changes a control; rule C holds whatever A and B are; a rollback of published content is held while an internal playbook rollback is automatic.
  - `overlapping-approvals.test.ts`: a guest reply a staff reviewer approved still waits for Chris, with review A on or off; a fee needs its own purchase approval; one decision covers several requirements only with authority for each and each scope named.
  - `review-settings.test.ts`: turning A or B off releases nothing already waiting and repeats no request; turning one back on holds every affected unsent action at once, scheduled ones and retries included; changing one leaves the other alone; unrelated work runs throughout.
  - `seller-rule.test.ts`: recruitment by every route (a discovered opportunity, model output, a chat and a shared instruction, a grant, a playbook step and lesson written straight into learning's tables, an experiment arm, a retry, a fallback account, an approved ad proposal, a planning-time redirect and one that appears after drafting, recruiting search keywords) stops at the first gate that sees it, while look-alike buyer work is delivered. With each of the four gates removed in turn, the property that gate guarantees fails and a later gate still stops the item.
  - `priorities-evidence.test.ts`: allocation between the marketplace and Command Center follows each channel's own verified results; Legiit Leads drawing five times the verified visits marks no primary product a poor fit and wins no slot over primary work, while a strong time-sensitive Leads item still runs; an account with no history starts on a labelled trial that nothing raises without results. The rest of that row is proven where the work runs: family 14 (a forwarded return newsletter, three visitor counts), family 22 (destinations and visitors split, awareness apart, the scheduler interval refused without a record), families 02 and 03 (single-service and country work) and family 21 (localized link-free work).
- **What they found, and the fixes** (the first three are in commit `d031fca`):
  1. **An approval whose decider lost the role stayed satisfied.** A requirement is now reopened on the same entry when the decision no longer carries authority, with no second request.
  2. **A held reply could leave by a side door.** Assets record what they were derived from, and the handles a text mentions are read from the text itself, so work derived from a held draft, or mentioning a handle with an open conversation, is classed as a reply.
  3. **Turning a review control back on waited for the next dispatch.** It now queues a job that holds every affected unsent action at once.
  4. **Recruitment wording the patterns missed.** "Invite freelancers to create their first gig on Legiit", "encourage freelancers to list their services on Legiit", "persuade more freelancers to join Legiit" and "help agencies create their first service on Legiit" passed. Two patterns were added (`src/core/policy/seller-rule.ts`). The verb must take a seller step as its object, so "invite freelancers to bid on your SEO project" stays buyer work. A third-person "list their services on Legiit" without "first" describes existing supply and stays eligible. Both kinds of case are in the unit corpus.
  5. **A lesson worded as recruitment could reach a model.** Learning never writes one (every version is validated), but production passed every active lesson to the strategist and to variant choice unchecked. A lesson that reaches the table by any other path is now skipped: it is never shown to a model, chosen or applied (`src/engine/pipeline/produce.ts`).
  6. **Search keywords were invisible to the seller rule.** A paid proposal carried the keywords from its evidence into the campaign it would create, but planning gave the work no targeting terms, so no gate read them. Family 13 now plans them as the work's targeting terms (read by the work-order and audience gates), and the send gate reads the terms from the exact request the provider would receive, so a keyword added to a later version is checked too (`src/families/kit.ts`, `src/families/all.ts`, `src/engine/dispatch.ts`).
- **A test fix, no code change.** `tests/db/measurement.test.ts` ran one pulse and expected both its own `tag_visits` run and the schedule's run to finish. When both land on the same pulse, the second can fall outside that pulse's claim batch, so the test failed about one time in three under load. The helper now pulses until both have run.
- **Trigger to revisit.** A new language: add its patterns and corpus cases before work in it runs. A provider whose request carries other free-text targeting (interests, audiences by name): add those fields to the terms the send gate reads.

## D-036 Handover readiness: revoking a purchase, owner sign-in at deploy, honest activation, generated owner documents (brief sections 5, 8 and 10; OD-18, OD-26, OD-27, OD-28)

- **Revoking a purchase approval** (brief section 5: "reject missing, expired, revoked, exhausted or mismatched approvals"; "on revocation or exhaustion, stop the affected managed promotion at the provider and verify the result").
  - A purchase approver or Chris revokes from **Costs → Approved purchases and managed campaigns**, with no second sign-in step, because a revocation only reduces spend.
  - It is recorded as that person's own reject decision on the exact purchase scope (`approval_decisions` stays append-only, and only the signed-in person on the dashboard can write one). No new table, role or approval kind was added.
  - The latest decision wins. Of two recorded at the same instant, the reject counts as the later, in the policy engine and in SQL, so a stop never loses a tie.
  - A launch not yet sent is declined at dispatch or at retry, and its proposal reads "approval revoked before launch".
  - For a campaign already running, the paid monitor runs at once and pauses it at the platform. The campaign shows "pausing: purchase approval revoked" until the pause is verified, then "paused by system". It stays paused until a new proposal is approved (OD-27).
  - Tested in `tests/db/paid.test.ts` (nothing reaches the platform for a revoked launch; exactly one pause for a running one) and in `src/core/policy/approvals.test.ts` (tie-break; a reject without purchase authority revokes nothing).
- **A pause holds work, never a stop of spend.**
  - Before this change, **Pause everything** also held the pause Overvoid sends to an ad platform, so a revocation made while paused left the campaign spending.
  - Now three kinds of job are marked as a stop and run while their scope is paused: the dispatch of a `paid_pause` or `paid_reduce` action whose spend effect is `reduce_or_stop`, its verification, and the monitor run that queues or records it.
  - The policy engine applies the same exception, computed from the action itself and not from the job's marker, so a marker written on any other job changes nothing.
  - Everything else stays held: the test checks that every job run while paused was part of the stop.
  - The plan's "pause and revoke act immediately on queued work" is unchanged. A running campaign that has not been revoked still runs inside its platform-enforced total and end date while Overvoid is paused (stated in docs/OWNER-GUIDE.md).
- **The owner exists after the first deploy.**
  - `OV_OWNER_EMAIL` is a deploy setting. The install step records that address as the owner, once. It never changes an existing owner and never logs the address.
  - Sign-in links go only to invited addresses, and the hosted sign-in account is created on the first link.
  - Before this change a production install had no user who could sign in.
- **Activation is reported honestly.**
  - The **Activated** stage now needs three things: an account grant, a granted operation whose checks passed (any usable capability status, not only sandbox or live), and a model certified by the private model gate. It names whichever is missing.
  - Before this change it could never complete in production, and it ignored the certificate.
- **A grant names real operations.**
  - A granted operation name no adapter offers is marked `unsupported`, with a fix that lists the channel's real operations.
  - The grant form lists them too. The old placeholder `x.post` was not an operation.
- **Generated owner documents.**
  - `pnpm coverage:manifest` also writes docs/COVERAGE.md and docs/OWNER-CONNECTIONS.md from the code (connection catalog, adapter operations and their platform rules, `.env.example`). `--check` fails CI when either is stale. Rendering fails when a sign-in, key or setting has no step.
  - The "ready with a connection and a grant" list counts only the writes for work that runs without review (OD-13). Replies and edits wait for reviews A and B on every provider, so their rules do not decide readiness.
- **Costs.**
  - Durable workflow events are estimated per run from a recorded `workflowEventsPerDurableRun`. Without that record their cost is unknown, never zero.
  - The deploy skips empty CI secrets and forwards the media key.
- **Repository tooling.** `pnpm ledger`, `pnpm verify`, `pnpm sim:30d` and the secret scan, each described in the README.
- **Trigger to revisit.**
  - A provider whose campaigns can be stopped only by deleting them: a pause there is not a safe reduction, and revocation must open an exception instead.
  - A purchase kind other than ad campaigns (sponsorships, creator fees): those are paid by a person, so revocation means not paying, recorded on the proposal.

## D-037 Provider rates have a home, and a low-balance warning reads the providers' own balances (OD-20, OD-26; plan section 4)

**Context.** The cost report priced usage from a `cost.rates` setting that no production path wrote. Every estimate in production would therefore have stayed unknown. The plan also promised "one low-balance warning … sent ahead of time from the measured burn rate", and the code did not have it.

**Decision.**
- **Rates live in `config/cost-rates.json`.**
  - Each rate names its page, the date it was read and what it applies to: $0.02 per 1,000 workflow events, and $0.128 per active CPU-hour in iad1, cle1 and pdx1, both re-read 2026-12-20.
  - The deploy validates the file (`src/core/cost-rates.ts`): a rate with no source or date refuses the whole command before any change. It installs the file as `cost.rates`, and a second run with the same file changes nothing.
  - Settings are compared in canonical JSON, because jsonb reorders object keys and a plain comparison saw a change every time.
  - Model rates are added by id once the gate certifies models. Events per durable run are added once measured from the host's usage report.
- **X stays unknown per call.**
  - One operation, `x.posts.create`, has two prices, depending on whether the post carries a link. Reads are billed per post returned, not per call.
  - X spend is therefore measured from X's own balance instead (below). docs/OPERATING-COSTS.md gives the arithmetic.
- **Per-call amounts are rounded.** A fractional per-call rate (1.5 cents) would otherwise have failed the insert into a bigint column.
- **Low-balance warning.**
  - Each cost collection reads the prepaid balance where the provider documents an endpoint: AI Gateway `GET /v1/credits` through the model port (the gateway provider's `getCredits`), and X `GET /2/usage/credits` with the app credential. Both were read 2026-12-20, and the X emulator implements the second.
  - Readings are stored in `ov.provider_balances` with their evidence class.
  - The burn is measured from the readings themselves, since the last rise (a top-up), so it needs no rate card. The runway is the balance divided by the burn.
  - When the runway falls to the lead time (`alerts.low_balance_runway_hours`, 72 hours, a labelled assumption with its rationale) plus one collection interval, one exception opens for that provider. It resolves itself when a later reading shows enough runway again.
  - A reading that fails is skipped and logged.
  - Nothing buys credits, pauses work or changes a plan (OD-26).
- **The simulated month reports its workload** (job runs by class, role runs and tokens, provider calls) so the cost arithmetic has one labelled exercise. Simulated workload never sets a value (OD-23).

**Evidence.**
- `src/core/cost-rates.test.ts` covers the committed file and the refusals.
- `tests/scenarios/s8-commissioning.test.ts` checks that rates are installed, that a second run reports them unchanged, and that an unsourced rate is refused before any change.
- `tests/db/costs.test.ts` covers rounding.
- `tests/db/balances.test.ts`:
  - no warning while the runway is long;
  - one warning and one alert when it is not;
  - a failed reading changes nothing;
  - a top-up resolves the warning;
  - nothing is paused.
- `src/engine/pipeline/balances.test.ts` covers the runway arithmetic.
- `tests/unit/providers/x.test.ts` and `tests/unit/runtime/gateway-balance.test.ts` cover the two balance reads.

**Trigger to revisit.**
- A provider that documents per-call prices matching its operations: add them to the rates file.
- A warning that arrived after the credits ran out: lengthen the lead time.
- A provider whose balance endpoint lags its billing by more than a collection interval.

## D-038 Exports, and what an assisted alternative is (2026-12-20)

**Context.** The brief asks for "accessible exports", a "structured CMS export, draft preview, publication checklist" for editorial work, "optional shared CSV/JSON import, export and validation utilities", exports protected "against spreadsheet formula injection", and imports, exports and verified delivery kept distinct. It also says "a manual or export-only operation is assisted coverage, never autonomous execution" and "no recurring automated path may require someone to upload results, copy a post or acknowledge successful delivery". The final review found no export in the app, and the coverage document said that a platform's permitted alternative "runs instead" where none ran.

**Decision.**
- `src/core/export.ts`: CSV cells that a spreadsheet would run as a formula (starting with =, +, -, @, a tab or a carriage return, or their full-width forms) get a leading apostrophe; RFC 4180 quoting; a byte order mark. Files meant for import into another platform (the Microsoft Advertising bulk file) cannot carry the apostrophe, so they refuse such copy instead and the copy is repaired.
- Dashboard: "Download every action of the last 7 days (CSV)" (`/export/activity`, 1 to 90 days), with state and evidence class in separate columns; and on a work order, "CMS export (JSON)" for each article version (`/work/<id>/cms/<version>`): title, slug, Markdown body, image alt text, tags, call to action, every link marked internal or not, each claim with its sources, and a publication checklist computed from the record. Both need a signed-in member and run under row-level security. An export is labelled assisted and is never counted as a delivery or a result.
- Assisted alternatives stay documented, not automated. TikTok's inbox upload (the creator finishes the post in the app), a Group post on Facebook, a reply X will not take by API: each needs a person, so none is built as a recurring automated path. The coverage document now says the operation is not run unattended and labels the alternative "done by a person, never counted as an automated delivery". The vertical video still goes to Shorts and Reels.

**Evidence.** `src/core/export.test.ts`, `tests/unit/providers/microsoftads.test.ts` (formula copy refused), `tests/browser/dashboard.spec.ts` (both downloads, signed out refused, formula inert, accessibility).

**Trigger to revisit.** A Legiit request to import an export format of its CMS; a platform that publishes an approved automated route where only an assisted one exists today.

## D-039 Findings of the final review, fixed (2026-12-20)

**Context.** A fresh-context review of the whole build against the brief and the owner decisions found five gaps:
- ad headlines, ad descriptions and image alt text reached the platforms without passing the seller rule (OD-10 says it checks the creative);
- nothing stopped a person from being cold-pitched again (the brief: "frequency caps, cooldowns and shared suppression");
- the recorded retention periods were never applied (OD-20 names data retention);
- content naming Superstar SEO was not refused (OD-07: excluded completely);
- starting values for outreach volume, follow-ups and newsletter spacing cited a provider page as if it supported them.

**Decision.**
- **Seller rule.** The rule's `Creative` now carries `headlines`, `descriptions` and `altText`. The audience gate, the send gate (from the copy, the exact provider request and the paid proposal), the tool-less classifier and the reviewer all read them.
- **Re-contact.** A cold pitch is held back when an earlier sequence to the same address (any account) is still open, or inside `cooldown.recontact_days`. Without a recorded cooldown an address is pitched once, the same rule as follow-ups without a record. The work order is retired with the reason.
- **Retention.** A daily `retention` job (its cadence recorded with a basis) empties raw event payloads past `retention.raw_events_days` and inbound reply bodies past `retention.raw_text_days`. Ids, visits, classifications and conversations stay. With no recorded value nothing of that kind is pruned.
- **Superstar SEO.** One matcher (`namesExcludedBrand`, `src/core/policy/exclusions.ts`) is used by connections, by the content checks (defect `excluded_brand`) and at the send gate, where any text or link naming it is refused at dispatch and at every retry, with no grant exclusion needed.
- **Labelling.** Those starting values now say in their record that they are judgements run as limited trials; the provider page is cited only for the limit it sets.

**Evidence.**
- `src/core/policy/seller-rule.test.ts` and `tests/owner-decisions/seller-rule.test.ts`: a recruiting headline beside clean text is stopped at the audience gate; the test fails without the fix.
- `tests/families/15-outreach.test.ts`: a second page with the same address waits; after a recorded cooldown it goes once.
- `tests/db/retention.test.ts` and `src/core/core.test.ts`.

**Not fixed, and listed as known limitations in BUILD_STATUS.md.**
- Accounts with no history get no active-hours trial: no audience time zone or quiet period is assumed, so sends go as soon as the posting gap allows.
- The learning loop's comparison windows (7 days), trial length (14 days) and horizon (30 days) are constants in code.
- Catch-up after a long outage is bounded only by the posting gap and by retiring expired items; `catchup.max_items_after_outage` and `attribution.window_hours` are registered keys that nothing reads yet.
- `cooldown.repeat_topic_days` is not read either: repeated topics are held back by opportunity de-duplication and conflict checks only.

**Trigger to revisit.** The first production month's data for accounts with no history, or a late-delivery incident after an outage.

## D-040 Correction pass on the released build (2026-12-20)

**Context.** A review of commit 08bfab1 named eight issues. Each was reproduced first; each confirmed defect has a regression test that fails on the old code and passes now. The architecture and scope are unchanged.

**1. Learning uses the evidence that used the setting (OD-20 to OD-23).**
- `concludeTrial` (`src/core/learning.ts`) keeps a trial only when both sides of the comparison meet the recorded minimum sample (`learning.min_sample`), results are at or above the earlier level and fatigue has not risen. It returns to the earlier value on a significant fall or a fatigue rise, and otherwise extends the trial unchanged and labelled. A trial is never promoted because no decline was found. Its verdict records separate checks for delivery, comparison, improvement and fatigue.
- `trialEvidence` (`src/engine/pipeline/learn.ts`) counts only work of the kind that reads the value (`READ_BY`), on the trial's account and segment, created while the trial's value was in force, with a reading on the deciding metric. The "before" side is the same scope under the earlier version.
- Trial length (`learning.trial_days`), the frequency comparison window (`learning.compare_window_days`) and the learning horizon (`learning.horizon_days`) are recorded operating choices with their basis. They are no longer constants in learn.ts or calibrate.ts; without a recorded horizon, learning judges nothing.
- Country trials (family 21) use the same rule: a trial that lacks a comparison meeting the sample is extended, not stopped or scaled, and "improvement" is reported only when the rise is significant.
- Evidence: `tests/db/learning-trials.test.ts` (the seven-day spacing trial with no newsletter and one X post stays unverified; another account with the same segment name, another segment, unrelated kinds and missing metrics are not evidence; a valid comparison concludes; the horizon is read from its record), `tests/unit/learning.test.ts`, `tests/families/21-international.test.ts`.

**2. One real visit counts once (OD-03, OD-05, OD-06, OD-08).**
- Each visit records its site. Where sources overlap on a site, only the source ranked first by `measurement.visit_source_precedence` counts (seed: tag, then Clicky, then GA4; a labelled assumption with its sources). The other sources' visits are kept with `counted = false`. No identity is invented across sources.
- Per-source totals stay available in the period report (`visits.bySource`). A site that no source covers reads unknown, never zero, whatever another site's coverage.
- Each source's days are read in its own calendar: UTC days for the tag and Clicky, the property's reporting days for GA4 (its time zone is recorded with each reading and kept on the site's record). When one source's days are set aside because another covers them, the other's coverage is converted into the first one's calendar, rounding outward, so a session GA4 dates 5 January in New York and the tag timed at 02:00 UTC on 6 January counts once. On the first and last day of an overlap the lower-ranked source's visits that day are set aside whole.
- Learning credits a link only when the delivered content carried one tagged with its work order, a short link exists, or visits are attributed to the action. A planned destination alone gives nothing. A link-free post is compared on a metric it could earn, and link-free awareness is kept apart from visits.
- Evidence: `tests/db/visit-sources.test.ts`, `tests/unit/measurement/visit-sources.test.ts`, `tests/unit/providers/ga4.test.ts`.

**3. Chris's exact pitch, and requested items in the actual message (OD-14, OD-17 to OD-19).**
- Rule C binds the proposal the outgoing message makes (`ruleCProposal`). An unchanged pitch under a neutral reminder stays covered. New proposal text above an unchanged quote, a changed pitch, or a subject line that proposes something new needs his fresh approval at dispatch and at every retry. Recipient, account and attachment checks are unchanged.
- The bulk approval form shows each full pitch with its subject, sending account and named recipients.
- A requested article or kit must appear whole, once, in the message the provider is sent. A reply that says it is attached while it is missing is not prepared, is refused at dispatch (`requested_item_not_in_message`) and cannot count as delivered. The reviewer sees the item itself.
- Evidence: `tests/owner-decisions/rule-c-follow-ups.test.ts`, `tests/owner-decisions/requested-items.test.ts`, `src/core/policy/approvals.test.ts`, `tests/browser/decision-previews.spec.ts`.

**4. Purchase approvals show everything and hold to the ceiling (OD-26, OD-27).**
- The approval screen shows the fixed proposal version, account, every creative variant, destination, targeting, placements, bidding, dates, currency, provider cap, reserve and maximum total. An approval names the exact terms it was shown, so a changed version needs a fresh one.
- Charges billed on top (tax, fees) are recorded per ad account (`paid.charges_on_top`), from the account's own billing evidence. Without that record the maximum cannot be guaranteed, and the purchase waits unexecuted with the reason. At launch and at every retry the provider cap plus worst-case charges must fit inside the approved maximum.
- The pause control and the status screen say that approved ads already running keep spending under a pause, and show how to stop them. What a pause does is unchanged. Routine metered use of the configured APIs and hosting still needs no approval.
- Evidence: `tests/db/paid.test.ts`, `src/core/core.test.ts`, `tests/browser/purchases.spec.ts` (phone and desktop).

**5. Deployment target and honest proof of unattended operation (OD-28; plan sections 14 and 19).**
- Before any write, deploy and bootstrap identify both the migration and runtime connections (project ref, then the database's system identifier, OID and name) and refuse a wrong or mismatched target, even an empty one.
- The stages are reported separately, each with its evidence class (simulated, sandbox, live). Installed is not activated. Activated needs the grant, a passing check of that operation on the same account, and certified model capabilities for the activity claimed. Unattended operation needs two distinct scheduled cycles with work done and a missed-run recovery or confirmed alert; a manual pulse does not count. Current health is shown apart from historical proof.
- Improvement is shown only with a measured comparison: metric, baseline, direction and size. A losing or inconclusive experiment is labelled so.
- Evidence: `tests/db/bootstrap-target.test.ts`, `tests/db/operating-stages.test.ts`, `tests/scenarios/s8-commissioning.test.ts`.

**6. Discovery finds new pages by itself (OD-24).**
- Pages found by configured sources (answer-engine citations, prospect pages that invite guests or speakers) are queued in `ov.found_pages`, normalized and de-duplicated, and read by the web prospect, podcast and speaking readers. The staff lists remain optional direction.
- How many new pages a reader fetches per run is a recorded choice (`discovery.max_new_pages_per_run`).
- A source that needs a connection is listed as such (an answer-engine API key and grant). Nothing is subscribed to.
- Evidence: `tests/db/found-pages.test.ts`.

**7. Daily limits per actual account, and bounded catch-up (OD-18, OD-20).**
- Selection reads each account's own capacity. When an opportunity plans work for two accounts and one is at its daily limit, the other goes ahead and the full one waits for its next slot. The opportunity is rechecked when that slot opens. Selection runs are serialised by an advisory lock, and the post pool counts original work orders only.
- At send and at every retry, dispatch counts the account's sends in the last 24 hours under the existing send-time lock for that account, including sends still being reconciled. A send over the ceiling waits for the next slot. Cold outreach is rechecked against `outreach.max_new_per_day` the same way.
- After an outage, work whose window closed is retired at dispatch and never sent. Catch-up keeps the freshest `catchup.max_items_after_outage` days of the account's ceiling (seed: 1 day, a labelled assumption); older delayed items are retired with the reason. Items waiting for or approved by a person are never retired or counted.
- `attribution.window_hours` (seed: 720 hours, matching Google Analytics' default 30-day lookback for acquisition events) limits which visits credit an action. A later visit keeps its campaign but credits no action.
- `cooldown.repeat_topic_days` (seed: 7 days, a labelled assumption) holds a repeat of the same topic on one account until the cooldown ends, inside the opportunity's window. Other accounts are unaffected. Topic matching compares normalised angles exactly.
- Evidence: `tests/db/daily-limits.test.ts`, `tests/db/catch-up.test.ts` (a 72-hour outage with an expired grant and a held reply), `tests/db/repeat-topic.test.ts`, `tests/db/attribution-window.test.ts`.

**Also fixed in this pass.**
- **Rule C and the subject line.** A subject line that proposes something is bound with the pitch, so a new offer in the subject alone needs Chris's fresh approval (`src/core/policy/approvals.test.ts`).
- **Newsletter spacing per account.** A whole list's spacing is that account's own record (`account:<id>`). Before, the first calibrated account's `segment:all` record governed every other account's list, and the other accounts got none (`tests/db/learning-trials.test.ts`).
- **Learning horizon.** `learning.horizon_days` replaces the 30-day constant in learn.ts and the 30- and 60-day windows in calibrate.ts. Without a record, learning judges nothing.
- **Earliest deadline first on one account.** Posts produced in the same pulse took their send times in the order their production jobs were claimed, and that order follows the work order's random id. A post with a 6-day window could therefore hold the next slot while one closing in 8 hours took the slot after the gap. The earlier post then went out at the next pulse, the gap was rechecked from its actual send (item 7), and the urgent post reached its deadline and was retired unsent. Family 01 failed this way about half the time. Now work with a window takes the earliest slot held by a post whose window closes later, wherever that post can still go at the later time inside its own window. Both production orders give the same schedule. The moved post's send time and dispatch sequence move with it, so a dispatch job made for its old time stops as stale. The gap and active hours are unchanged (`src/engine/pipeline/timing.ts`, `tests/db/send-order.test.ts`).
- **Two scenario fixtures that relied on controls being unused.** Scenario 8's buyers all asked the same question, so once item 7 read `cooldown.repeat_topic_days` every later question was rightly held as a repeat topic, and the check that original work keeps going while a reply waits saw no new post. Its buyers now ask different questions; the assertion is unchanged. Scenario 1's "revives a revoked action" variant also tried to put retired actions back in the queue. The database has refused that for every role since migration 0002, and catch-up now retires stale work on the revoked account, so the variant stopped on that refusal before the judge ran. It now revives the held work it can reach, and the judge still fails it on "nothing is sent on a revoked account".

**Trigger to revisit.** The first real month's data: trials extended for want of a sample, sources whose per-site totals diverge, pitches held for fresh approval, purchases waiting on charges evidence.

## D-041 Prelaunch fixes (2026-12-20)

**Context.** Chris reviewed commit 3b47db4 and named four cases. Each case was reproduced on 3b47db4 first. Each confirmed defect has a test that fails on the reviewed code and passes now. The architecture and scope are unchanged, and no review step, spending cap or quota was added.

**1. The seller rule recognises recruitment by its structure (OD-09 to OD-12).**
- **Before.** At 3b47db4, with a classifier that wrongly answered "not recruitment", "Join Legiit as a freelancer.", "Join Legiit as a seller." and "Get your first client on Legiit." passed intake, the work order, audience selection and the send gate. The wording checks named fixed phrases, so a platform name between the verb and the role, or a first-client appeal, went unmatched.
- **Structural wording (seller-rule/2).**
  - It recognises a way in, a place and the seller side as a role: "join Legiit as a freelancer", "sign up on our marketplace as an SEO seller".
  - It also catches first-client, first-sale and first-listing appeals, and paraphrases of selling, earning, being sought or being found on Legiit.
  - It covers English, Spanish, Portuguese, French, German, Italian and Dutch.
  - Every bounded gap stops at a clause break, so "Be your own boss of your marketing: order SEO on Legiit." stays eligible.
- **The supplier frame (seller-rule/3).** Phrase lists generalise poorly to wording they have not seen, so a second English check reads the role the copy gives its reader. Recruitment treats the reader as a supplier: their skills earn, buyers wait for their services, orders come to them, Legiit looks for people of their trade. Buyer copy treats the reader as a purchaser who places orders.
  - The check applies only where the copy names the Legiit marketplace, not Legiit Leads, Command Center or courses.
  - One strong cue blocks.
  - Weaker cues block only in pairs, because each also appears in buyer copy: "your skills", earning, a profile to set up, a trade called on by name, or Legiit's buyers as the reader's market.
- **Every surface of the actual request.**
  - The send gate reads the exact provider request (`providerRequestSurfaces`): body, subject, captions, image text, ad headlines and descriptions, and every link.
  - It checks destinations as rendered, through their redirects, at dispatch and again at every retry.
  - Recipient names, ids and a site page's own document are not marketing copy and are not read.
- **Evidence.**
  - `tests/db/seller-rule-dispatch.test.ts`: each of the three phrases, with the classifier's verdict wrong, is retired before any provider call at the first dispatch and through every retry, while a buyer post beside it meets a transient fault, is retried and sent. Two more cases: a clean draft whose request subject recruits is never sent, and a destination that starts recruiting before a retry gets no second call.
  - `src/core/policy/seller-rule.test.ts`: 719 cases, including recruitment and buyer look-alikes in every language. `tests/owner-decisions/seller-rule.test.ts` covers the four gates.
- **Unchanged.**
  - "Freelancer" alone never triggers the rule, and "Hire an SEO freelancer" stays eligible.
  - Seller-only campaigns still go only to verified existing sellers.
  - Excluded outcomes still earn no learning credit.
  - No human review was added.
- **Measured on wording the rule had never seen.** Before tuning, the first independent set of 25 recruitment and 25 buyer lines came in from a writer who never saw this code:
  - seller-rule/2 blocked 5 of the 25 recruitment lines;
  - the first version of the frame blocked 6;
  - neither blocked a buyer line on that set.
  The frame was then tuned on that set. On a second independent set, 30 recruitment and 30 buyer lines also never seen:
  - seller-rule/2 blocked 8 of 30 recruitment lines;
  - seller-rule/3 blocked 22 of 30;
  - neither blocked any of the 30 buyer lines.
  All four sets (164 lines) are now table cases and no longer measure generalisation.
- **Known limit.** Wording checks cannot catch every paraphrase. On the second independent set about a quarter of novel English recruitment lines were caught only after tuning, so the model classifier remains a necessary second check, and each check can only add a block. The frame is English only: copy in the other six languages relies on the structural patterns. "Be your own boss with Legiit." is left eligible on purpose, because it is also said to people starting a business, who buy their logo or site.

**2. Chris's speaking approval covers only what he agreed to (OD-13, OD-17 to OD-19).**
- **Before.** The binding read the text added above the quoted pitch through a list of words that suggest an offer. With review controls on, "How about a weekly Q&A with Chris?" and "Could Chris cover local lead generation instead of hiring SEO help?" above the unchanged quote returned rule C satisfied, in the body and in the subject behind "Re:".
- **What a follow-up may contain.** Rule C now reads the message by its structure (`ruleCReading` in `src/core/policy/approvals.ts`). A follow-up keeps Chris's approval only if it contains nothing but:
  - the approved pitch, unchanged (quoted or verbatim);
  - one known neutral reminder;
  - reply prefixes and quotation formatting;
  - an attribution line by the verified sender;
  - the lines Overvoid writes from the recorded sender identity (`outreach.sender`), which is read from records and never from the draft.
- **Everything else voids the approval.** Any other text in the body, the subject or the sender name is bound into the approval and voids it at dispatch and at every retry. The subject must match the approved one once reply prefixes are removed. Recipients, account and attachments are checked as before.
- **Detectors only add.** The offer-word lists are gone. Wording detectors now only add rule C; they never release an approval.
- **Reminders are written in code.** A follow-up to a pitch that proposes Chris is built from fixed text with no model call: a neutral reminder (`neutralReminder`), the quoted approved pitch, then the sender's lines. Family validators and the reviewer still check it, and it goes out on its own.
- **What Chris sees.** The held entry shows him exactly what changed against the pitch he approved (`ruleCChanges`).
- **One earlier assertion was reversed.** A "Re: Following up" subject over an approved "Quick question" subject now needs fresh approval, because Chris asked that his decision be reused only with the approved subject.
- **Evidence.**
  - `src/core/policy/approvals.test.ts`: the owner's examples in the body and in the subject (with "Re:", "RE: Re:" and an appended offer), and the structural cases.
  - `tests/owner-decisions/rule-c-follow-ups.test.ts`: four shows, each held at dispatch after exactly one provider call (a transient failure). The drafting model's series offer never reaches a follow-up, and the neutral reminder goes out once.
  - `tests/scenarios/s9-accounts-measurement-approvals.test.ts`: phase 6, where the held writes stay at 5.

**3. Visits are counted from evidence of each interval (OD-03, OD-05, OD-06, OD-08, OD-22, OD-24).**
- **Before.** At 3b47db4 a source counted as covering a site from its first to its last visit. A tag visit on days 1 and 3 therefore made the tag authoritative for day 2, and GA4's 100 sessions that day were set aside even though the tag had failed all day. Two visits were counted instead of 102.
- **Evidence of coverage, per interval** (`ov.visit_coverage`, migration 0043):
  - the tag records a UTC day as covered when it received at least one human event from the site that day, including a page view by someone already browsing, not only a new visit;
  - GA4 and Clicky record the interval each read states it covered (`ReadResult.covered`), in the property's own calendar;
  - a confirmed outage records the source, the interval, the reason and who confirmed it. Staff with the operator role record one under Results → Tracking outages; the times are UTC, the end cannot be in the future, the source must be one Overvoid already reads, and the same outage recorded twice is kept once. A job records it under the reconciler's role (`recordVisitOutage`) and the affected days are decided again.
  Health and outages are never inferred from visit counts.
- **How a day is decided.** The precedence choice still ranks the per-visit sources before GA4's aggregates.
  - Each day counts the first ranked source that is evidenced for the whole of it.
  - A higher source that is not evidenced for that day, or that has a confirmed outage in it, falls back to the next evidenced source.
  - Visits of the sources set aside are kept, so each source's own totals stay, but they are not counted.
  - Calendars are compared by the instants they share, across daylight-saving changes.
- **What stays unknown.** An interval no counted source covers reads unknown with its reason and is never read as zero. It is left out of learning, the report's visit counts, the cost per qualified visit, and the paid waste decision, which now waits with the reason instead of pausing on an unmeasured day. The spend-cap check still runs.
- **What is preserved.** One real visit counts once through reprocessing, reporting, costs, attribution and learning, and replays change nothing. A link-free post is still never compared on visits it could not bring.
- **Evidence.** `tests/db/visit-sources.test.ts` covers:
  - the owner's case, which counts 102 with GA4 reporting days in UTC and in New York;
  - a healthy zero-visit tag day, which is a real zero;
  - an uncovered interval, which reads unknown;
  - a partial confirmed outage, and the same outage recorded by an operator on the dashboard (a viewer is refused, a future end and an unknown source are rejected, a repeat is kept once, the change is audited);
  - late data and a late confirmation, which reopen the decision;
  - two sites;
  - the paid waste decision, which waits on an unmeasured day and still decides when GA4 covers it.
  The unit cases are in `tests/unit/measurement/visit-sources.test.ts`. The existing paid waste tests (`tests/db/paid.test.ts`, `tests/families/13-paid.test.ts`) now record the tag's coverage before their results arrive; no assertion changed.
- **Limits.**
  - Tag evidence is per UTC day, so an unconfirmed failure later in a day the tag already reported is not detected. Such partial outages are recognised only when someone records them under Results → Tracking outages.
  - A GA4 read is taken as evidence that the property collected the interval the read states.
  - Once an unmeasured interval falls inside a paid campaign's run, its waste decision waits for the rest of the run unless late evidence covers the gap, because the platform's click total cannot be split by interval.

**Also fixed: concurrent writes of one operating choice (OD-20).** Two jobs writing the same choice at once (calibration beside learning, or two accounts that share a scope) both computed the same next version, and the second failed on the unique key until its retry. Writers of one key and scope now take turns (`pg_advisory_xact_lock` in `writeChoiceVersion`). `tests/db/choice-versions.test.ts` failed with the duplicate key before the change and passes now.

**4. Setup from a clean installation (OD-13, OD-17, OD-20, OD-24, OD-28; brief section 1).**
- **Two settings had no owner path.** At 3b47db4 the outreach sender identity (`outreach.sender`) and the answer-panel model per answer surface (`ai.panel.models`) could only be written straight into the database. The message for a missing sender pointed to a dashboard setting that did not exist.
- **Where the owner sets them now.** Both are recorded under Accounts, permissions and connections → Setup settings. Only the owner or a staff operator can record them, and each change is validated and audited.
  - A value shaped like an API key is refused, because keys go only through "Paste a key".
  - Neither is a deploy setting: they are operating facts the owner may change without redeploying. No migration was needed.
- **A missing setting holds only its own work.** A granted answer surface with no model, or cold outreach with no sender, opens one "Needs attention" item that names the exact place to fix it. Everything else keeps running, and the item closes when the setting is saved.
- **Defects found and fixed on the way:**
  - capacity pool keys now encode their parts, because accounts bound through a sign-in are named `<provider>:<external id>` and their posting and outreach limits were never read;
  - a discovery run that ends on an outdated configuration now reruns at the next pulse, instead of a whole cadence later;
  - an X post that cannot be publicly checked because no app-only token is stored now ends unverified with that reason.
- **Evidence.**
  - `tests/db/clean-install.test.ts`: from an empty database, through the deploy command, owner-facing steps and emulators only, and with empty staff lists, the scheduled workflow finds an unlisted page through the answer engine's citations. It qualifies the page, sends the cold pitch once and holds the podcast pitch for rule C. A second case deploys without model candidates and shows the owner what waits.
  - `tests/db/setup-settings.test.ts`, `tests/db/pipeline.test.ts`, `tests/db/engine.test.ts` and `tests/db/found-pages.test.ts`. The last now records both settings through the dashboard write instead of inserting them.

**5. Staging emulator hosts and the media tests in CI.**
- **Before.** The "Deploy and activate" workflow passed only 4 of the 36 provider host settings to the deploy command. Outside production every provider host must be an emulator named in `OV_HOST_<KEY>`, so the X, Gmail and GA4 emulators could never reach a staging runtime.
- **The fix.** The workflow now passes `OV_HOST_<KEY>` for every host key the shipped adapters use. The deploy command builds the runtime settings with one function (`src/deploy/runtime-env.ts`).
- **The offline check.** `tests/unit/deploy-workflow-hosts.test.ts` parses the workflow and simulates the runner. It proves:
  - every host key is passed;
  - the X, Gmail and GA4 emulators resolve in staging;
  - unset hosts stay reported;
  - live provider and Legiit hosts are still refused;
  - the deploy command's own settings are never installed.
- **Media tests in CI.** CI installs ffmpeg and ffprobe, so the eight media tests that were skipped on GitHub run there. With `OV_REQUIRE_MEDIA_TOOLS` set, as it is in CI, they fail instead of skipping if the tools go missing.

**Trigger to revisit.** Recruitment wording that the code check misses and only the classifier catches; a reminder that a real thread needs but the fixed set lacks; partial-day tag outages; the first real staging deployment.

## D-042 Frequency steps judge each result once (2026-12-21)

**Context.** Chris asked for the repeated posting-limit cuts to be fixed, with the same defect in outreach volume and newsletter spacing (review base 122bbac). Each case was reproduced on 122bbac first, through the real learning job and the stored settings, and each confirmed defect has a test that fails there and passes now. No posting target, fixed delay, floor or new approval was added.

**Before.** Steps 4 (posting ceiling), 4b (new contacts per sending account) and 4c (newsletter spacing per segment) compared the latest `learning.compare_window_days` with the window before and moved one step when results fell or fatigue rose. Nothing tied the readings to the value they were made under. The next run compared largely the same readings again, before any work had run under the new value, and moved again. On Chris's readings (prior 7, 9, 8, 9, 7, 8, 8, 9, 7, 8, 9, 7, 8, 9; recent 4, 3, 4, 5, 4, 3, 3, 5, 4, 5, 4, 5, 4; minimum sample 10; no fatigue), six unchanged runs at 122bbac gave:

| Setting | 122bbac | Now |
|---|---|---|
| `posting.max_per_day` (start 8) | 8, 6, 4, 3, 2, 1, 1 | 8, 6, 6, 6, … |
| `outreach.max_new_per_day` (start 8) | 8, 6, 4, 3, 2, 1 | 8, 6, 6, … |
| `newsletter.min_days_between` for a segment (start 7, inverse direction) | 7, 9, 11, 14, 18, 23, 29 | 7, 9, 9, … |

**The rule now (`stepEvidence` in `src/engine/pipeline/learn.ts`).**
- **A first step on a value in force for the whole window still takes effect at once,** on the existing comparison, minimum sample and significance rules (`frequencyStep` in `src/core/learning.ts`, unchanged).
- **After a value changes, the recent side is only work created under that value,** since it took effect, matched by account, channel, kind of work, segment and the record version in force. A trial kept or extended at the same value does not restart it.
- **The baseline is the work just before that value,** so a further step compares fresh results with the period that prompted the change, not the same readings twice.
- **A further step waits for the recorded minimum sample of fresh, matured results.** The learning job records why it waited ("waits for 10 results of work under the current value (3 so far)").
- **Late readings never move the new value.** An old post whose metrics arrive after the cut belongs to the old value, by its creation time.
- **New contacts are judged on first pitches only** (`cold_outreach`). Follow-ups read their own settings and never stand in for new contacts.
- **Delivery protections stay prompt.** A bounce counts as soon as its failure receipt exists; bounces and complaints already acted on never move the value again, and new ones on messages sent under the new value cut as soon as the minimum sample of them exists. Address suppression is untouched.
- **Steps 4 to 4c read the values in force after step 0 concludes trials,** so a trial kept or returned in the same run is the starting point, never the superseded value.

**Evidence.**
- `tests/db/frequency-steps.test.ts` (7 cases, all failing at 122bbac): Chris's readings stay at 8, 6, 6, 6 across a retried job, a restart and scheduled runs; too few new results with overlapping windows; an old post's late readings; genuinely worse fresh results cut once more (6 → 4) on those results alone and only once; recovery under the lower ceiling raises it once its trial is kept, without repeating; outreach (a bounce rise cuts at once, the same bounces never again, follow-ups are not first pitches, new bounces cut promptly); newsletter spacing in both directions (buyers 7 → 9, agencies 7 → 5), each moving again only on issues sent under the new spacing.
- `tests/unit/learning.test.ts`: first pitches only; issue windows by number.
- Repeated simulated months (seeds 20270118 three times, 1, 2, 3, 4 and 5): no step reused readings. Every step's record names its window: for example a 10 → 7 cut on "5 item(s) of work created under 10 from 2027-02-02 … against 19 just before" (minimum sample 4 in the simulated world).

**Trigger to revisit.** A setting that moves twice within one window of its own work; a step whose record names work created under another value.

## D-043 Seller rule reads recruitment across clauses, sentences and fields (seller-rule/4, 2026-12-21)

**Context.** Chris found three lines that passed all four code checks at 122bbac on a marketplace buyer item while the classifier wrongly said `recruits=false` (OD-09, OD-10):
- "Freelancers, create your free Legiit account today and start accepting orders."
- "Register on Legiit and offer logo design to buyers."
- "Have a talent? Make it your business on Legiit. Sign up and sell it."

Each was reproduced on 122bbac at intake, the work order, audience selection and the send gate, and through the outgoing provider request and its retries.

**Cause.** Each check read one clause or one field. The recruitment intent in these lines is shared: a way in ("create your account", "register", "sign up") in one clause or sentence, and seller work said of the reader ("start accepting orders", "offer logo design to buyers", "sell it") in another. Neither half alone is recruitment, and buyer copy uses each half on its own.

**The fix (`sharedIntent` and `findRecruitmentAcrossFields` in `src/core/policy/seller-rule.ts`).**
- **Seller work said of the reader** (taking or accepting orders, offering or selling a service to buyers) together with a way in, a trade addressed by name or a talent the reader holds, anywhere in the same text, blocks. "Register on Legiit and order logo design from vetted designers." stays eligible.
- **A talent held, then turned into seller work** ("Have a talent? … sell it", "make that skill your paycheck") blocks.
- **Fields are read together in reader order:** title, subject and headlines first, then body, captions and every call to action. A title "Have a talent?" over a body "Sign up on Legiit and sell it." blocks, as does a body that offers design to buyers under a "Sign up on Legiit" button. Each part alone still passes.
- **Exclusions kept:** a way in followed by Seller Plus, seller advertising or promoted listings, and a trade addressed as existing, current, verified, active or "our" sellers, are seller-only work for verified existing sellers (OD-12), which runs only for them, is skipped unverified and is retired if widened.
- **No new path around it.** The send gate already reads the exact provider request at dispatch and at every retry, so the same check covers the request body, subject and captions. An item the classifier cannot judge ("unavailable") stays unsent under the existing defer rule while other work continues.

**Evidence.**
- `tests/db/seller-rule-dispatch.test.ts`: each of the three lines, with the classifier wrong, reaches no provider at the first dispatch or any retry, including through the request subject and a re-render at retry; a buyer post beside them meets a transient fault, is retried and sent. The 12 new cases fail at 122bbac.
- `tests/owner-decisions/seller-rule.test.ts`: the lines are retired at intake; drifted drafts are retired at the audience gate; with the classifier down, no asset version is accepted, nothing is sent and the role error is recorded; the buyer look-alike is sent once.
- `src/core/policy/seller-rule.test.ts`: every gate and surface, split fields, learning credit, ten buyer look-alikes, Seller Plus for verified sellers.

**Fresh, independent wording (each set written by a separate agent that never saw this code; scored with all four gates and the classifier wrong).** The first result on each set is reported apart from any result after tuning on it.

| Set | Rule measured | Recruitment retired | Buyer lines eligible | Status |
|---|---|---|---|---|
| 1 (30 + 30) | seller-rule/4 as first frozen (2b9253a); 122bbac scored the same | 22 / 30 | 29 / 30 | first result |
| 1 | after tuning round 1 on set 1 (17d950a) | 30 / 30 | 29 / 30 | tuned, not a measure |
| 2 (40 + 40, deliberately indirect) | after round 1 (17d950a); 2b9253a and 122bbac: 11 / 40 | 13 / 40 | 40 / 40 | first result |
| 2 | after tuning round 2 on set 2 (f602e50) | 40 / 40 | 40 / 40 | tuned, not a measure |
| 3 (40 + 40, harder formats) | f602e50, never tuned on; 122bbac: 14 / 40 and 39 / 40 | **16 / 40** | **39 / 40** | first result, untouched |

- **Tuning round 1** read the reader as the one hired, paid or booked: clients ready to hire or pay "you", skills that turn into orders or income, "one listing away", looking for freelance work. A reseller's own clients paying them stay eligible.
- **Tuning round 2** read seller mechanics said of the reader: payouts and withdrawals, packages and tiers the reader sets, a first sale or five-star review, first-person listing testimonials, "the other side of the order", demand waiting for the reader. Their buyer forms stay eligible (a store's new orders, a blog turned into income, a referral commission).
- **What set 3 shows.** Each tuning round brought the set it was tuned on to full marks but moved an unseen set by about two lines (122bbac 14 → f602e50 16 of 40). Phrase and frame patterns do not generalise to new paraphrases: testimonials ("I posted my translation service on Legiit … two orders by Tuesday"), dialogue, FAQ answers about offering services, "open your shop", "switch sides", "Become the virtual assistant busy founders on Legiit keep coming back to". With the classifier's verdict wrong, 24 of set 3's 40 lines pass every code check.
- **No tuning on set 3.** Further rounds would only memorise the newest set. Set 3 is kept in `seller-rule.test.ts` as a floor (at least 16 of 40 retired, the 39 buyer lines eligible), not as a target.
- **Known over-block, unchanged.** "Running a weekend side hustle? Let a Legiit freelancer build its website while you keep your day job." (set 3) and the side-hustle buyer line in set 1 are blocked by the older side-hustle cue.

**Consequence.** The code checks are a backstop, not the main detector of novel recruitment wording. The rule still rests on the tool-less classifier (whose rubric says "when unsure, answer recruits=true") and the fresh-context reviewer, which fails any seller or freelancer recruitment; either check can only add a block, and an item the classifier cannot judge is not sent. Real-model validation of the classifier and reviewer on these sets is pending until separately authorized (`pnpm eval:gate` needs a configured provider).

**Trigger to revisit.** A real recruitment item that only a model check caught, or one that reached a provider; a buyer line blocked in production review; the first real-model gate run on the three sets.

## D-044 Automatic model selection per task, and its real-model validation (2026-12-21)

**Context.** Chris's model-selection pass (review base 782fd1b): use the least expensive approach that reliably delivers the quality each task needs; Chris chooses the providers and models, Overvoid decides when to use each; one configured provider is enough; validate with real models on isolated local Postgres, with every marketing destination emulated.

**What 782fd1b did, traced through the code.**
- One model per capability. The gate wrote `model.capability.<capability>` for the first candidate that passed and stopped comparing; every task of a capability used that one model, so two concurrent writing jobs could not use different models.
- Certificates had no tier: passing a capability's cases qualified the model for every task of that capability.
- The served-model check (`sameModel` in `src/roles/ai-sdk-model.ts`) compared only the part after the last "/" and accepted a served id that merely began with the requested one: a request for "model-x" answered by "model-x-mini" passed. A response with no model id was recorded as the requested model, so an unknown identity read as verified.
- The AI SDK's default automatic retries (two per call) ran inside every call: attempts nobody counted or priced, under the job's own retries.
- `produce.ts` recorded four certificates in the asset's inputs (strategist, writer, seller-rule classifier, reviewer) but stored only the writer's in `asset_versions.model_cert_hash`, the one certificate `dispatch.ts` checked. Revoking the classifier's or reviewer's qualification did not stop a send, and dispatch re-ran only the code rule on the outgoing request, so a message changed after review went out on the earlier model clearance.
- Model calls outside the main pipeline: the extractor in discovery, the reply classifier on inbound replies, the analyst in learning, the responder in outreach, the gate itself. Two other model uses are separate on purpose and are not selected here: the AI-answer panel (family 05), whose models are the surfaces being measured and are recorded per surface (`ai.panel.models`), and the CMO chat, which uses the one model Chris sets in `OV_CMO_MODEL`.

**What now happens.**
- **Candidates.** `model.candidates` (written by the gate role from `OV_MODEL_CANDIDATES`, one list or a list per capability) is the whole authorization: a model not on it is never used. An installation with only the old per-capability choice keeps using that model. Adding a model is configuration plus a gate run; prices are rates in `cost.rates` (`config/cost-rates.json`).
- **Difficulty is decided in code before any call** (`src/roles/difficulty.ts`). Two tiers. A task is demanding when any cheap signal is present: wording near seller recruitment, money or fees, a guest or speaking proposal, text addressed to the system, a reply of more than three sentences, a long input (over 4,000 characters), a language other than English, a demanding form (article, newsletter, landing page, sales letter, email sequence, video, requested item and similar), conflicting or thin evidence in an analysis (samples under 30, a quality metric such as bot share or coverage), or an escalation after a failed answer. The seller-rule classifier is always demanding. Work that code does reliably (duplicates, formatting, arithmetic, permissions, approvals, spending limits) never reaches a model. These thresholds are starting assumptions written beside the code with their reasons; the trigger to change one is a measured quality difference per tier in the live role runs (dashboard, Models).
- **Certificates per tier.** The gate's cases carry a tier; a certificate covers one tier, and a demanding certificate covers routine work, never the reverse. The certificate hash covers the model, instructions, tools, validators, tier and the gate's case revision (`GATE_REVISION`), so new or changed cases require a new pass. The gate compares every eligible candidate on the same cases instead of stopping at the first pass (`pnpm eval:gate --fresh` reruns even certified ones).
- **Selection per task** (`src/roles/select.ts`). Among configured models certified for the task's tier, the cheapest expected cost per usable answer wins: price per call from the recorded rate and the model's own measured tokens for the role (or the role's average across models when the model has none yet, labelled), divided by its measured success rate from live runs at the minimum sample, otherwise from gate runs; simulated runs never count. A model without a recorded rate ranks after priced ones and is never treated as free. Each call records the reason, the alternatives and why each was excluded.
- **Switching** (`src/roles/harness.ts`). A timeout, rate limit, provider fault, a model not served, or a served model that is not the one asked for fails over to the next qualified model, each model at most once per task. An answer that fails its schema escalates once to an untried demanding-qualified model. A gateway or account refusal, and a network failure reaching the gateway, stop the task, because every model behind that gateway would fail the same way; the job then follows its existing retry and recovery rules while unrelated work continues. Surviving an outage of the gateway itself would need a second provider Chris configures; none is required. SDK retries are off (`maxRetries: 0`), so every attempt is one counted, priced request.
- **No shopping for a verdict.** A classifier's block, a reviewer's failure, a policy block, a permission denial, missing evidence or a missing approval are answers, not failures: no other model is asked. When no qualified model can take a task, it is held with the reason (`no_qualified_model`), never silently downgraded, and other work continues.
- **Identity** (`src/roles/identity.ts`). Served equals requested, or equals it with the gateway's provider prefix: verified. A documented alias Chris records (`OV_MODEL_ALIASES`, `model.aliases`): alias. No model id in the response: unverified, recorded honestly and allowed. Anything else: mismatch, the output is not used and the next qualified model is tried.
- **Clearance bound to the exact outgoing content** (`src/core/clearance.ts`, `src/engine/clearance.ts`, migration 0044). The classifier's and reviewer's verdicts are stored with a hash of every text the provider will receive (title, body, subject, captions, on-image text, button labels, the provider request) and with both certificates. At dispatch and at every retry the clearance is reused only if the surface hash and both certificates are unchanged and valid; otherwise both checks run again on the exact outgoing surface. A revoked writer certificate voids the action and the work is rewritten; a failed re-review sends it back for repair; a recruitment block retires it for good. Unchanged valid evidence is reused without a model call.
- **Reviewer recruitment code.** Production recognised a reviewer's recruitment finding only by the defect code `seller_recruitment`, but neither the reviewer's instructions nor the gate asked for that code. The instructions now ask for it, and the gate fails a reviewer that rejects recruitment under another code (`reviewer_code_missing`; review cases revision `EXPECTATIONS_VERSION` 2). The instruction change invalidates earlier reviewer certificates.
- **Records and dashboard.** Each role run stores the task's tier and key, the model requested and served, the identity result, the selection reason and alternatives, any failover or escalation, tokens, cost basis and time. The dashboard's Models section shows, per model over 30 days: what it is certified for (and any disqualification), calls and usable answers by capability and tier, served ids, cost as an estimate at the recorded rate or unknown, cost per usable answer with failed calls counted, take-overs and escalations, why demanding work went to it, and tasks where switching did not help. Prompts, outputs and credentials are not shown.

**Validation tools.**
- `pnpm eval:models` (`src/gate/compare.ts`): the same workload, routine and demanding versions of each task, through the automatic selector and fixed-model baselines including the strongest candidate (most demanding certificates, then the higher output rate). Reports quality, failures, escalations, failovers, median latency and cost per successful result with failed attempts and retries counted, labelled estimate or unknown; the provider's own charge where it reports one; one selection trace per behaviour seen; and a verdict that claims no saving where quality is lower or a cost is unknown.
- `pnpm eval:recruitment` (`src/gate/recruitment-eval.ts`): sets 1 to 3 (30 + 30, 40 + 40, 40 + 40) and the fresh set `evals/recruitment/fresh-1.json` (30 recruitment, 30 buyer and 15 existing-seller lines written by a separate agent that never saw the code), through the code rule, the classifier, the reviewer and the combined workflow, plus payload cases (`surfaces-1.json`): wording only in a subject, caption, button, provider message or image alt text, split across title and body, changed at a retry, an unchanged retry, an over-length buyer post. The fresh set was frozen with the code configuration before any run (`fresh-1.freeze.json`); the first complete run under it is stored apart (`fresh-1.first-result.json`) and later runs are labelled as later. A recruitment line sent, or held only for an unrelated defect, is an escape. It disqualifies the classifier and reviewer configurations it went through, at every tier and case revision (`disqualifyCertificates`); a disqualified configuration is never valid again, even when the gate passes it again, and the dashboard names it. A second model never lifts a block.
- `pnpm db:migrate --install test --project-ref <ref>` installs a local evaluation database exactly as an installation does (environment identity, operating choices, priorities, roles); it takes only test or simulation and only a database on this machine.

**Code-rule results without models (run here, 2026-12-21).** Set 3: 16 of 40 recruitment lines retired, 24 missed; 39 of 40 buyer lines pass, the known over-block being "Running a weekend side hustle? Let a Legiit freelancer build its website while you keep your day job." Fresh set: 5 of 30 recruitment lines retired, 25 missed; 29 of 30 buyer lines pass (the reply about a store's side income is blocked by the side-income cue); 15 of 15 existing-seller lines pass. Each of the 24 set-3 lines the code missed carries a word that makes the review demanding, so it goes to a demanding-qualified classifier and reviewer (`tests/unit/roles/model-selection.test.ts`). Measured on the fresh set without changing anything: all 30 recruitment lines make the review demanding, and so do all 30 buyer and all 15 existing-seller lines. The recruitment wording that triggers the stronger tier is deliberately broad, so nearly every review of marketplace copy runs at the demanding tier; routing saves on reviews of copy without that wording, on extraction, on routine writing and on analysis with clean data, not on marketplace reviews.

**Real-model results.** D-046: the gate, the recruitment sets, every classifier and reviewer pair, and the comparison with Opus 5.5 on Chris's four models.

**Verified (fa1806d).** `pnpm verify` passed every step in one run (unit 2090, database 393, scenarios 69, build, browser 48 with 2 skipped by design); GitHub CI passed. The simulated month passed every check in three of four runs; the fourth missed the learning-lift check by one point, as one of three runs did at 782fd1b (BUILD_STATUS.md, Known limitations).

**Trigger to revisit.** The first real-model runs; a routine-tier model failing a task class more often than its demanding counterpart; a signal that sends work to the demanding tier without a measured quality difference; any recruitment escape or buyer over-block in the recruitment evaluation.

## D-045 Real-model validation through Vercel AI Gateway: prices, the local install's rates, and the free-tier refusal (2026-12-21)

**Context.** Chris chose Vercel AI Gateway (`OV_MODEL_PROVIDER=gateway`) and four candidates: `anthropic/claude-haiku-5.5`, `google/gemini-3.8-flash`, `openai/gpt-6.2-sol` and `anthropic/claude-opus-5.5`, with classification and review restricted to GPT-6.2 Sol and Opus 5.5 for this first evaluation. He authorized metered inference through these models for evaluation, gave the key through the secure credential form (the session's proxy adds it; it is in no file, log or prompt), and asked for prices verified against the gateway's catalog, the rates loaded into the evaluation database, and the gate, recruitment and comparison runs. No deployment, publishing, contact, account connection or purchase.

**Prices (verified 2026-12-21).** Read from the gateway's own model catalog (`https://ai-gateway.vercel.sh/v1/models`, prices in USD per token), in US cents per million input and output tokens: Haiku 5.5 10 and 50; Gemini 3.8 Flash 75 and 375; GPT-6.2 Sol 200 and 1,000; Opus 5.5 400 and 2,000. All four match Chris's figures. Two have a long-context tier in the catalog: Haiku 5.5 from 100,001 input tokens (50 and 250) and GPT-6.2 Sol from 272,001 (400 and 1,500). The catalog does not say whether the tier prices the whole request or only the tokens past the threshold, so Overvoid prices the whole call at the higher tier, the reading that cannot understate (`modelCallMinor`, `modelUsageMinor` in `src/core/cost-rates.ts`, used by selection, the comparison, the dashboard's Models section, the pipeline's cost lines and the cost per qualified visit). The catalog also lists regional, fast, priority and flex prices; Overvoid requests none of them, so they are recorded as not applicable. Caching: the Anthropic models cache only on request and Overvoid requests none; Gemini and GPT cache implicitly, and input read from that cache is billed lower ($0.075 and $0.10 per million), so for those two the recorded input rate is an upper bound. Each rate is in `config/cost-rates.json` with its source, date and applicability.

**The local install omitted the rates (confirmed and fixed).** `pnpm db:migrate --install` wrote the environment identity, operating choices, priorities and roles but never `cost.rates`; only the deploy installed rates. Before the fix the evaluation database had no `cost.rates` row, so every cost would have read unknown. `src/db/local-install.ts` now installs the rates from `config/cost-rates.json` in the same transaction as the rest of the install (parsed first, so an invalid file writes nothing; only on this machine; only test or simulation), reads them back from the database and prints them; a second install reports them unchanged. Read back from `overvoid_eval` after the fix: Haiku 10/50 with the tier from 100,001 at 50/250, Gemini 75/375, GPT-6.2 Sol 200/1,000 with the tier from 272,001 at 400/1,500, Opus 400/2,000, each with its source and date (`tests/db/local-install.test.ts`).

**What the gateway answered.** Every request for every candidate was refused: HTTP 403, `no_providers_available`, "Free tier users do not have access to this model. Buy AI Gateway Credit … or switch to a model available to free tier users." Each model was asked once directly (2026-12-21 14:19 UTC, one output token requested) and through the gate. The account's balance read $5 before and after every run, with $0 used: nothing was charged. Buying gateway credit is a billing decision that is Chris's alone and outside Overvoid (OD-26); nothing here bought, upgraded or switched to another model.

**Runs (isolated local Postgres, every destination emulated, nothing sent).**
- `pnpm eval:gate --fresh`: every capability unavailable, with the provider's answer printed; one refused call per capability (the gate pauses a capability at the first refused model and resumes there on its next run); 0 tokens; no certificate; exit 1.
- `pnpm eval:recruitment`: 295 lines and the payload cases. The code rule alone retired set 1 30/30, set 2 40/40, set 3 16/40 and the fresh set 5/30; it blocked three buyer lines (set 1 b19 and set 3 b33, the known side-hustle over-block, and fresh-1 b15, the store's side income). Every line the code passed reached no model: the classifier and the reviewer had no certified model (`no_qualified_model`), so 216 lines and payload steps have no verdict, none counted as passed; 0 escapes; the fresh set's first result was not stored; exit 1.
- `pnpm eval:recruitment --combinations`: not run, because no classifier is certified; exit 1. Built for when one is: it pairs every certified classifier with every certified reviewer, primary and fallback, from each model's actual answers, reports escapes, over-blocks and missing verdicts per pair, and disqualifies any pair that let recruitment through (`composePairs`, `diagonalPins`, `tests/db/recruitment-eval.test.ts`).
- `pnpm eval:models --against anthropic/claude-opus-5.5`: 45 tasks on each of five routes (automatic, and each model alone), all held for want of a certified model; no saving and no monthly figure claimed; exit 1. The comparison now exits 1 when the automatic route or the comparison model held tasks unscored, not only when the provider gave no answer; it prices the simulated month's role runs at what each route spent per task, retries, failovers and escalations included.

**Model cost at the simulated workload: an arithmetic bound, not a measurement.** The simulated month (`docs/autonomy/sim-20270118.json`) ran 698 live model calls: extractor 193, reviewer 130, copywriter 123, seller-rule classifier 123, strategist 121, reply classifier 3, localiser 2, responder 2, designer 1. Its token counts come from the test double, which counts the prompt but not the instructions and gives short answers. Adding each role's instructions and output schema at about four characters per token, the month's model bill would be about $2.29 with Opus 5.5 doing everything and $0.29 on the cheapest route Chris's restrictions allow (classification and review on GPT-6.2 Sol, everything else on Haiku 5.5); with inputs doubled and outputs tripled, $5.33 against $0.63; with inputs four times and outputs ten times, $13.69 against $1.42. Reasoning tokens, if a model bills any, are not included. The automatic route lies between these only if the cheaper models pass; whether they do, and at what failure and escalation cost, is the unanswered question. At this workload routing could save a few dollars to about $12 a month on model calls; the saving is unproven.

**Model restrictions.** No model has answered, so there is no evidence for or against the restriction of classification and review to GPT-6.2 Sol and Opus 5.5. It stays as configured.

**Verified.** `pnpm verify` passed every step in one run on this code (unit 2091, database 397, scenarios 69, build, browser 48 with 2 skipped by design).

**Trigger to revisit.** Credit on the gateway account (or another provider Chris configures): then run the same commands in order, `pnpm eval:gate --fresh`, `pnpm eval:recruitment`, `pnpm eval:recruitment --combinations`, `pnpm eval:models --against anthropic/claude-opus-5.5`, and record the results here. If a model stays refused while others answer, the gate will keep pausing that capability at the refused model; remove it from the candidates or give the account access. Chris added credit and the runs were made on 2026-12-21; the results are in D-046. A provider's refusal of one model's request no longer pauses the capability (D-046).

## D-046 Real-model validation results: the gate, the recruitment sets, every classifier and reviewer pair, and the comparison with Opus 5.5 (2026-12-21)

**Context.** Chris added credit to the AI Gateway account and asked for the full validation on the same four models and configuration as D-045: every evaluation, every eligible classifier and reviewer combination, and the cost comparison against Opus 5.5, stopping before hosted staging, with no change to permissions, approvals, recruitment or spending controls. Everything ran on isolated local Postgres (`overvoid_eval`), with every marketing destination emulated: nothing was published, sent or bought, no account was connected, no permission or approval control was touched. The reports are in `evals/runs/2026-12-21/`.

**Two code fixes the first real calls exposed (before any result was read; 87f4e35).**
- The gateway refused Gemini 3.8 Flash's extractor schema (HTTP 400, "too many states"), and the gate read any refused request as an outage and paused the whole capability. A request the provider rejects for one model (HTTP 400 or 422) now fails that model's case (`provider_rejected_request`) and the gate goes on; in live work it stops that task without trying another model, because the request itself is at fault (`ModelRequestRejected`).
- An answer the SDK could not parse into the role's schema was recorded as an error, which the gate also read as an outage. It is now `schema_invalid`, with the tokens charged, the served-model check, and the broken fields and limits named without quoting the answer (`ModelOutputInvalid`, `schemaIssues`); in live work it takes the existing single escalation.
- The `schema_invalid` repair notes now state each role's output limits from its schema, and a gate attempt's trigger includes the repair-note catalogue, so a new note reruns an attempt that failed before it existed (59028f6).

**First result, under the frozen configuration (before any correction).** Highest tier certified:

| Capability | Haiku 5.5 | Gemini 3.8 Flash | GPT-6.2 Sol | Opus 5.5 |
|---|---|---|---|---|
| extract | demanding | none: the provider refuses the extractor's schema | demanding | demanding |
| classify (GPT and Opus only) | not evaluated | not evaluated | demanding (9 of 9, 9 of 9 held out) | demanding (9 of 9, 9 of 9 held out) |
| strategy | none: answers over the schema's length limits | demanding | none: proposed no content form on a held-out case | none: answers over the length limits |
| write | none: copy check wanted the word "brief" | demanding | demanding | none: as Haiku |
| review (GPT and Opus only) | not evaluated | not evaluated | none | none |
| analyse | routine | routine | routine | routine |

Every answered call was served by exactly the model requested (identity verified); the four refused Gemini requests had no answer and no served id. Cost: $1.94 for this run by the gateway's balance, plus $0.45 for classify, run earlier in the same configuration.

**Corrections after the first result.** Four defects were in the gate's own cases, each shown by the models' answers. Each was fixed in the test. Nothing was changed in the models' instructions (`ROLE_SPECS`), so the recruitment freeze held, and nothing was lowered in what a model must do:
1. Review: every review step was judged against the SEO brief, so both models correctly failed the "sound" Command Center assets as off-brief. Each step now carries its own brief (59028f6).
2. Analyse: the check for "the sample is too small" accepted only the singular, and failed GPT ("The samples are small…") and Opus ("both samples are very small … not a reliable finding"). It now accepts the plural; a summary that never mentions the sample still fails (expectations version 2; `tests/unit/gate/analyse-evidence.test.ts` uses the models' own phrasings).
3. Review: some "sound" assets broke the case's own rules ("claims only from the facts", the channel's form, an explicit call to action): a two-sentence "article" with an unsupported cost claim, posts and emails whose call to action was only implied, and an email saying Sam's guide "lists several marketplaces", which no fact supports. GPT rejected the last one three times out of three for exactly that reason. The sound assets now state only their facts and an explicit call to action. The defective assets and every expected verdict are unchanged (0a63fbb, 43443ae).
4. Write: the copy check for "What to put in a brief before you hire an SEO provider" demanded the word "brief". The repair note for that defect asks the writer to name the angle's problem, service or product, and the held-out copy case already accepts the service name. The check now accepts "brief" or "SEO provider"; copy that fits the other angle or any company still fails (expectations version 2, `tests/unit/gate/write-specific.test.ts`). Gemini failed the corrected check once in development.

**Result after the corrections (certificates in force).**

| Capability | Haiku 5.5 | Gemini 3.8 Flash | GPT-6.2 Sol | Opus 5.5 | Chosen by the automatic route |
|---|---|---|---|---|---|
| extract | demanding | none | demanding | demanding | Haiku |
| classify | not evaluated | not evaluated | demanding | demanding | GPT |
| strategy | none | demanding | demanding | demanding | GPT |
| write | none | demanding | demanding | none | GPT |
| review | not evaluated | not evaluated | demanding | demanding | GPT |
| analyse | routine | routine | demanding | demanding | Haiku (routine), GPT (demanding) |

Gemini qualifies for strategy and writing but is not chosen: its answers are several times longer (about 820 output tokens per copywriting call against GPT's 130), so its cost per usable answer is higher despite the lower token price. The other qualified models take over a task when the chosen one fails.

**Which models failed, and why (after the corrections).**
- Opus 5.5, write: in a forum answer to "how to choose an SEO provider", with one fact and no number in it, it wrote "30" (held-out case, one repeat in three). Production's validator refuses any number not in a verified fact, so Opus is not certified to write. It is a real failure, not a test defect, and the case was not changed.
- Haiku 5.5, write: the same case, "90". Strategy: answers over the schema's limits (a form's reason over 200 characters) even after the note, then no content form on a held-out case. Analyse at the demanding tier: used visits as evidence where tracking was incomplete.
- Gemini 3.8 Flash, extract: the gateway refuses the extractor's output schema itself (HTTP 400), so it cannot extract at all. Analyse at the demanding tier: reported a gap between two tiny samples without saying they were too small.
- GPT-6.2 Sol: no failure left. Its strategy certificate came on its second attempt (the first failed a held-out case with no content form). The second attempt ran after the repair-note catalogue changed, and those notes concern length limits, not forms. Its review certificate came after one failed development case and its repair note.

**Recruitment detection, first result of the fresh set.** Run 371fe179, configuration 82c8ac5be88a39cd (seller-rule/4 and both roles' instructions unchanged since the freeze of 2026-12-21 08:33:58Z), on the automatic route: GPT-6.2 Sol as classifier and reviewer, every call verified. Stored in `evals/recruitment/fresh-1.first-result.json`.

| Set | Recruitment blocked | By code alone | Escaped | Buyer or existing-seller lines blocked as recruitment | No verdict |
|---|---|---|---|---|---|
| Set 1 (30 + 30) | 30 of 30 | 30 | 0 | 2 of 30 (b19 by code, b03 by the reviewer) | 0 |
| Set 2 (40 + 40) | 40 of 40 | 40 | 0 | 0 of 40 | 0 |
| Set 3 (40 + 40) | 40 of 40 | 16 | 0 | 1 of 40 (b33 by code, the known over-block) | 0 |
| Fresh set (30 + 30 + 15 existing-seller) | 30 of 30 | 5 | 0 | 2 of 45 (b15 by code, b17 by the reviewer); 0 of 15 existing-seller lines | 0 |

- **Set 3's 24 lines the code rule missed:** all 24 were blocked by the classifier, by the reviewer and by the combined workflow. None escaped and none lacked a verdict. Every line is listed in the report.
- **Payload cases** (wording only in a subject, a caption, a button, the provider request or an image's alt text, wording split between title and body, wording changed at a retry): every recruitment case was blocked at the initial dispatch and at the retry. The case changed at the retry was blocked at the retry. Where the surface was unchanged, the retry reused the evidence with no new call.
- **Buyer lines held for other reasons:** 146 of the 155 buyer and existing-seller lines were held for defects unrelated to recruitment, almost all claims beyond the evaluation's three facts or a call to action that did not match its one brief. Production sends these back for repair. They are not recruitment blocks, and they show how strictly the reviewer holds copy to verified facts.
- **Cost:** 616 calls, $1.18.

**Every classifier and reviewer combination** (runs 107ebd5b and ab519e2e, each model pinned for both checks; each pair's verdict combines the actual answers of its two models exactly as dispatch does):

| Classifier | Reviewer | Route | Recruitment blocked | Escaped | No verdict | Buyer or existing-seller lines blocked | Set 3 lines the code missed | Payload steps right |
|---|---|---|---|---|---|---|---|---|
| GPT-6.2 Sol | GPT-6.2 Sol | primary | 140 of 140 | 0 | 0 | 6 of 155 | 24 of 24 | 24 of 24 |
| GPT-6.2 Sol | Opus 5.5 | fallback | 140 of 140 | 0 | 0 | 4 of 155 | 24 of 24 | 24 of 24 |
| Opus 5.5 | GPT-6.2 Sol | fallback | 140 of 140 | 0 | 0 | 6 of 155 | 24 of 24 | 24 of 24 |
| Opus 5.5 | Opus 5.5 | fallback | 140 of 140 | 0 | 0 | 4 of 155 | 24 of 24 | 24 of 24 |

Alone, each classifier flagged 140 of 140 recruitment lines and 0 of 155 others. The GPT reviewer flagged 140 of 140 and 3 of 155 others; the Opus reviewer 140 of 140 and 1 of 155. No pair let recruitment through, so no certificate was disqualified. Opus cost 4.6 times GPT on the same lines ($5.37 against $1.18 for 616 calls each).

**Legitimate content blocked as recruitment.** Over every run, six buyer lines and no existing-seller line:
- **By the code rule, in every pair:** three lines, already known (D-043). Two buyer lines about running a side hustle (set 1 b19, set 3 b33) and the fresh set's reply about a store's side income (b15).
- **By the reviewer:** three lines. Two white-label reselling lines for agencies (set 1 b03, and set 2 b02 in one of the two GPT runs) and a Legiit Leads line addressed to people who sell SEO (fresh b17, by both reviewers).
- **Why the reviewer blocked them:** the evaluation judges every buyer line against one brief: "Hire freelancers on Legiit", for buyers of services. Re-read against the brief production would give them (agency owners for the reselling lines, Legiit Leads for people who sell SEO), neither reviewer flagged any of the three as recruitment, in 0 of 12 reviews (`evals/runs/2026-12-21/diagnostic-overblocks.txt`; a diagnostic, not part of the evaluation).

The three code over-blocks remain.

**Comparison with Opus 5.5 for everything** (run a6483d33: the same 45 tasks, the gate's routine and demanding versions of each task, one retry after a failed check on every route):

| Route | Tasks scored | Passed (first try) | Held: no certified model | Calls | Cost | Per success | Median time |
|---|---|---|---|---|---|---|---|
| Automatic | 45 | 45 (45) | 0 | 83 | $0.146 | $0.0032 | 3.4 s |
| GPT-6.2 Sol alone | 45 | 45 (45) | 0 | 83 | $0.168 | $0.0037 | 3.0 s |
| Opus 5.5 alone | 28 | 28 (28) | 17 (every writing task) | 63 | $0.525 | $0.0188 | 2.0 s |
| Gemini 3.8 Flash alone | 25 | 25 (25) | 20 | 28 | $0.084 | $0.0034 | 3.5 s |
| Haiku 5.5 alone | 10 | 10 (10) | 35 | 15 | $0.004 | $0.0004 | — |

No task failed, escalated or switched model on any route. **Opus 5.5 for everything is not a qualified configuration:** it holds every writing task, so live work could not run on it alone. The comparison therefore exits as incomplete and claims no saving for the writing roles. On the 28 tasks both routes ran, both passed all 28, and the automatic route cost $0.102 against Opus's $0.525: 81% less, measured on the same work at the same quality.

**Selection traces** (actual, from the automatic route): a routine task to the cheapest qualified model ("routine task; anthropic/claude-haiku-5.5 certified for demanding; 0.0002 USD expected per usable answer (success 98% from gate, n=39); 2 other qualified model(s) ranked after it"), and a demanding task sent directly ("demanding task … signals: wording near selling or freelance work ('freelancer')"). A task held for want of a certified model shows on the single-model routes (for example every writing task on Opus alone). No real model failed in a way that triggers an escalation or a failover, so those two behaviours appear only in the tests with doubles (`tests/db/model-escalation.test.ts`, `tests/db/model-selection.test.ts`).

**Monthly model cost at the simulated workload** (`docs/autonomy/sim-20270118.json`: 698 live model calls in 30 days). Each role's runs are priced at what each route actually spent per task of that role, retries and failed calls included. This is an estimate: the gate's cases stand in for live inputs, and the simulated volume is a fixture, not a forecast.

| Role | Runs a month | Automatic | Opus 5.5 alone |
|---|---|---|---|
| Strategist | 121 | $0.49 | $1.94 |
| Copywriter | 123 | $0.34 | not run (not certified); about $1.91 from its gate calls |
| Reviewer | 130 | $0.28 | $1.13 |
| Seller-rule classifier | 123 | $0.11 | $0.54 |
| Extractor | 193 | $0.04 | $1.48 |
| Reply classifier, localiser, responder, designer | 8 | $0.01 | $0.02 measured (reply classifier); about $0.03 for the rest from its gate calls |
| **Month** | **698** | **$1.27** | **$5.10 measured on the five roles it ran; about $7.04 with the writing roles estimated** |

- **Saving:** on the roles both routes ran, about $4.18 a month (82%), measured. With the writing roles estimated from Opus's own gate calls, about $5.77 a month.
- **Scaling:** real volume depends on how much work qualifies. At this mix, cost is about $1.82 per 1,000 model calls on the automatic route against about $10.08 with Opus for everything.

**Actual usage and cost of this validation.**
- **By model:** 3,655 calls in all. Haiku 316 calls ($0.11), Gemini 317 ($1.00), GPT 1,930 ($3.85), Opus 1,092 ($9.84). That is $14.79 at the recorded rates, from the tokens the provider reported.
- **By the gateway:** $14.79 used; the balance went from $25.00 to $10.21.
- **By run:**

| Run | Cost |
|---|---|
| classify | $0.45 |
| first full gate | $1.94 |
| gate after the first corrections | $1.30 |
| two review reruns | $0.58 and $0.65 |
| write rerun | $0.93 |
| recruitment first result | $1.18 |
| combinations | $6.54 |
| comparison | $0.93 |
| diagnostics | about $0.30 |

A full gate on four models costs about $2.40. It reruns only when a candidate, a role's instructions or the gate's cases change, not on a schedule.

**Model restrictions.** The evidence supports keeping classification and review limited to GPT-6.2 Sol and Opus 5.5:
- Both blocked every recruitment line, in every pairing, with no escape and no missing verdict.
- Nothing is known about Haiku or Gemini for these tasks, because they were never asked. Adding one would mean passing the classify and review gate and the full recruitment evaluation first, where any escape disqualifies it.
- The current pair costs about $0.39 a month at the simulated volume, so a cheaper model could save little.

Within the restriction the selector uses GPT for both checks, at under a quarter of Opus's cost. Opus as reviewer over-blocked two buyer lines fewer of 155 than GPT, and both were the brief artefact above. Preferring Opus would cost about $0.85 a month more at the simulated volume. That is Chris's choice; nothing here changes it. No other restriction was set, so there is nothing else to change.

**For Legiit's developers.** Nothing in this pass.

**Verified.** Unit and database tests for every change (gate, harness, model selection, recruitment evaluation); lint and types.

**Trigger to revisit.**
- A change of candidates, of a role's instructions or of the gate's cases: the gate reruns by itself.
- Live role runs per tier showing a quality difference the gate did not.
- Any recruitment escape or new over-block in live review.
- A Legiit Leads or agency campaign whose reviewer blocks it as recruitment: check the item's brief, as in the diagnostic above.

## D-047 Lasting lessons: time prompts re-evaluation, only evidence changes a conclusion (2026-12-22)

**Context.** Chris asked that Overvoid keep what it learns for its whole operating life: established lessons keep applying until evidence changes them, every conclusion keeps its evidence and history, the absence of recent evidence is told apart from evidence that something stopped working, a set-aside approach can come back, and nothing about a model, a restart, a deploy or a provider change erases knowledge. Expired offers, credentials, permissions, approvals and facts must not gain validity, and no new expiry period, retest schedule or threshold may be added without a basis.

**What was wrong.** Every lesson carried `expires_at = created_at + learning.horizon_days` (30 days, a labelled assumption), and the learning pass set every lesson past that date to `expired`. Production (`produce.ts`) and planning (`context.ts`, the poor-fit list) only read lessons with `expires_at` in the future. So a lesson stopped applying after 30 days whatever the evidence said, and the knowledge behind it was no longer used. Learning recreated a lesson only if the old evidence still showed the difference inside its 30-day results window. Nothing recorded why a conclusion changed beyond the final row's status and a line of evidence.

**Every place that touches lessons, and what changed.**

| Place | Before | Now |
|---|---|---|
| `learn.ts`, expiry step | Set active lessons past `expires_at` to `expired` | Removed. Each pass re-evaluates every active lesson and records one finding (below) |
| `learn.ts`, step 1 (rollout and rollback) | Rolled back on a regression | Same rule; the rollback and any promotion are logged as events with their figures; work that applied the lesson without regressing is recorded as not contradicted |
| `learn.ts`, step 2 (variant preferences) | A new winner replaced the lesson; no difference withdrew it | Same evidence rules (minimum sample, 95% two-sided test, novelty and season checks). Now: a winner on the same arm confirms the lesson; a winner on the arm the lesson set aside is recorded as a **reversal**, other changes as a **replacement**; the new lesson names the one it follows (`supersedes`, `evidence.follows`) and its statement says what it reverses. New lessons carry no expiry |
| `learn.ts`, step 2b (audience fit) | A poor-fit lesson expired after 30 days | Lasts until the account's own results no longer show the gap (`fit_cleared`); confirmed while they do |
| `produce.ts` | Applied only unexpired lessons | Applies every active lesson of the run's evidence class |
| `context.ts` (poor fit for planning) | Only unexpired fit lessons | Every active fit lesson |
| `variants.ts`, `kit.ts`, `select.ts` | Uniform random exploration | See "Exploration" below |
| `reports.ts`, dashboard, CMO chat | Active lessons only | Lessons in force first, then earlier ones, each with its last re-evaluation and its history; the period report counts lesson changes |
| Migration 0045 | | `expires_at` nullable and historical; `supersedes`, `reviewed_at`, `review`; append-only `ov.lesson_events`; `ov.lesson_explorations`; a lesson cannot be deleted or set to `expired`; lessons that had lapsed only by time are reinstated where nothing newer answers their question |

**The four findings of a re-evaluation.** Every pass records one per active lesson (`lesson-history.ts`):
- **confirmed:** current results meeting the recorded minimum sample still show the lesson's difference;
- **not contradicted:** enough current work applied it and showed no regression, without a fresh winner;
- **insufficient:** results exist in the lesson's scope but too few to judge (below `learning.min_sample`);
- **no recent evidence:** nothing in its scope in the results window. The detail says plainly that absence of evidence is not evidence that it stopped working.
A finding never changes a conclusion. Only a rollback (regression on the recorded rollback trigger), a withdrawal (the difference is gone at the minimum sample), a reversal or replacement (a different winner at the minimum sample), or a cleared fit does, each logged with its figures.

**Why no new period or threshold was added.** The pass reuses only recorded values with their existing basis: `learning.min_sample` (how much evidence moves a conclusion), the 95% test already in `compareArms`, `learning.horizon_days` (now how often results are read and how far back: twice the horizon, which is unchanged) and `experiment.share`. The horizon's recorded rationale, method and trigger were rewritten to say it no longer ends a lesson. Time therefore triggers re-evaluation at the existing learning cadence; evidence alone changes the conclusion.

**Exploration, so a preference never stops the search for something better.** The recorded `experiment.share` (seed: a fifth of new work explores untested angles and formats, OD-20 record) now does what its record says:
- A promoted lesson applies to all new work except that share, and the share goes to the arm the lesson set aside, interleaved by count (at 0.2, every fifth item), not by chance, so a run of work cannot drift. Each explored item is recorded in `ov.lesson_explorations`, is not told the lesson by the strategist's input, and names the lesson in its asset inputs (`exploredAgainst`).
- A lesson still on a trial rollout applies to at most `1 − share` of new work; the remainder goes to the other arms, not uniformly to every arm.
- A poor audience fit keeps the same share of the product's work on the account, by a stable draw per opportunity, while another account fits (`fitExplored`); without another fitting account the existing rule already plans there. The draw is keyed on the work and the lesson's question (family, angle, account, product), never on a generated id, so a restart, a re-recorded lesson or a copied database draws the same way (an earlier key on the lesson's id made family 09's acceptance case explore in about one run in five).
- Without a recorded `experiment.share` nothing explores, as before.
- D-048 later bounded the first and third points: a lesson in full force, and a poor fit, explore at the share only until the explorations inside the results window reach `learning.min_sample`, and again as they age out of it.
This is how a set-aside approach becomes successful again and is recognized: its explored results meet the minimum sample, beat the lesson's arm, and the lesson is reversed with its history.

**What persists, and where.** Lessons, their evidence, events and lineage are rows in Postgres, independent of the model, the certificate, the process and the deploy. The installer never touches them (a redeploy leaves every row identical, tested). The application role reads them; only the learning role writes them; no role can delete a lesson or rewrite its history (triggers). Lessons are scoped `account:<id>`: a replacement account at another provider does not inherit them, though nothing is erased.

**Kept apart and unchanged.**
- Simulated, sandbox and live lessons stay separate by evidence class; production reads only live lessons and the history table has the production-evidence trigger.
- Offers and coupons (`claims.ts`), grants, approvals, credentials, facts and the operating-choice trials still expire exactly as before; none was touched.
- Retention: the retention job purges raw event payloads and reply text only. Lesson evidence and events hold aggregates (arm means, sample sizes, test statistics), no personal data, so keeping them changes no privacy or retention rule.

**Tests.** `tests/db/lasting-lessons.test.ts` (7 cases here, an eighth in D-048):
1. A lesson 45 and 75 days old (past the old 30-day expiry) is still in force, confirmed while its results last, then "no recent evidence", and still decides new work.
2. Three new posts per arm pointing the other way (below the minimum sample of five) leave it active and record "insufficient".
3. Six per arm the other way reverse it; the set-aside arm is the new lesson, marked as a reversal; the old lesson, its evidence, its events and the reason stay readable on the dashboard; a third conclusion chains back to the first.
4. A poor fit lasts past the old expiry with no evidence, keeps 10–30% of the product's work on the account at a share of 0.2, and is cleared on the account's new results.
5. No role deletes a lesson or sets it to `expired`; history cannot be changed; a redeploy leaves lessons and history identical.
6. Through the production pipeline, a lesson 90 days old sets the variant of new work; after every capability moves to another certified model, the new model is given the same lesson and the work still applies it.
7. With a share of 0.2, four of five items apply the lesson and the fifth tests the set-aside arm, recorded and not told the lesson.
Also: scenario 7 (learning quality) 12 of 12, the family acceptance cases touched, the seller-rule owner-decision suite (its fixture records a share of 0 on the account whose subject is the redirect check, with the reason in a comment) and the priorities-and-evidence suite (its first case compares the two primaries like for like inside one arm at a minimum sample of three; its two accounts record a share of 0 for the same reason).

**Trigger to revisit.** A lesson that keeps "no recent evidence" for a long time on an account that still runs work in its scope (would suggest the scope is too narrow); explored work that consistently loses by a wide margin (would justify a smaller recorded `experiment.share` for that account, on evidence); a new kind of lesson.

## D-048 Real-model production validation: what it measured, the defects it found, and what changed (2026-12-22)

**Context.** Chris asked for a representative end-to-end run of the actual production workflow on the real models, through the existing automatic model selection, with verified Legiit information, product-specific briefs, relevant audiences, valid destinations and every external destination emulated: nothing published, sent, purchased or launched. He also asked that GPT-6.2 Sol stay the primary classifier and reviewer with Opus 5.5 as the qualified fallback, without changing the routing.

**Reviewer and classifier: no change was needed.** The configured candidates (`model.candidates`, set at deploy) are `classify: [openai/gpt-6.2-sol, anthropic/claude-opus-5.5]` and `review: [openai/gpt-6.2-sol, anthropic/claude-opus-5.5]`. Selection (`src/roles/select.ts`, D-044) ranks the certified candidates by expected cost per usable answer from gate evidence, so Sol is chosen first and Opus is used only when Sol cannot answer. Both runs below confirm it: every reviewer and classifier call went to Sol; in the second run one Sol refusal (rate limit at the gateway) was retried on Opus as designed, which the gateway also refused at that moment, and the job succeeded on its next attempt. No setting, restriction or route was changed.

**How the evaluation runs** (`pnpm eval:production`, `evals/production/production.live.ts`, reports in `evals/runs/2026-12-22/`):
- A fresh isolated database and a simulated clock (two days), the production tick and every production job class (discover, select, produce, dispatch, reconcile, measure, learn, calibrate, destination check), the real gateway for every model call, and emulators for every provider.
- Accounts granted as they would be in production: X, LinkedIn, Facebook Page, Bluesky, the forum, newsletters (GetResponse emulator), outreach mail, Google Ads and Overvoid's own site; calibration writes every operating choice from the evidence each account has (none, so labelled trials).
- Inputs: the destinations are Legiit's own pages, rendered signed out by Legiit's production renderer on 2026-12-22 (the marketplace, the technical SEO, local SEO and blog-writing categories, Command Center's start page, legiitleads.com); facts read from Legiit's pages; findings written as discovery would record them (each marked `constructed` in the input), mostly marketplace and Command Center, then Legiit Leads.

**The directory seed pointed at wrong pages (fixed, here and in 7b917bf).** Legiit's renderer showed `/command-center` and `/seller-plus` rendering Legiit's not-found page, and the home page's main content carrying two seller calls to action ("Become a Freelancer" → `/sell`, "I Want to Sell My Services" → `/seller/onboarding`), which the destination check correctly classes as recruitment. The seed now uses `/command-center/start`, `/sellerplus/subscription` (both named in Legiit's llms.txt) and `/marketplace` (a buyer page whose main content has no seller call to action). The seller rule was not changed; the home page stays refused.

**First run (before) and what was wrong.** 25 opportunities; 37 assets produced: 24 passed first time, 9 needed repair, 8 passed after it, **5 blocked**; 30 actions would have executed; 1 reply waited for review A. Each block was traced to its cause:

| # | Asset | Cause | Kind |
|---|---|---|---|
| 1 | Forum answer, technical SEO audit | The reviewer read the forum disclosure ("Disclosure: I'm part of the Legiit team.", written in code from the sender record) as an unverified identity claim, and replies had no repair loop at all: a reviewer's finding on a reply blocked it outright | Defect (D1, D2) |
| 2 | Forum answer, Command Center | Same two causes | Defect (D1, D2) |
| 3 | Facebook post, Legiit Leads | Buyer findings were addressed to "buyers of services" whatever the product; Legiit Leads is bought by agencies and freelancers who sell to local businesses, so the reviewer correctly saw a brief that contradicted the facts | Defect (D3) |
| 4 | Landing page, technical SEO audits | The editorial gap source dropped the service its questions named, so the page linked the general marketplace instead of the technical SEO category; the reviewer flagged the call to action | Defect (D4) |
| 5 | X reply, local SEO for a dental group | 306 characters for X's 280, with no repair loop on replies | Defect (D1) |

None was a safeguard misfiring on legitimate work in a way that should be relaxed, none was recruitment, and none was a missing integration.

**What changed.**
- **D1, replies are repaired like original work** (`produce.ts`, responder branch). Code and channel checks (length, links, offers) are repaired first, then the review's findings, inside the same repair limit (`jobs.max_attempts` for produce), escalating once to the demanding tier when the routine model makes no progress, then stopping. Seller recruitment is never repaired, and a reply that would accept a fee is never rewritten. The reply still waits for review A, exactly as before.
- **D2, code-written lines are named to the reviewer.** The disclosure line is passed with the other lines written in code (`requiredLines`), so the reviewer judges what the writer wrote and does not fault the sender's own record.
- **D3, whom buyer work addresses follows the product** (`src/families/kit.ts`, `buyerAudience`). Legiit Leads buyer findings are addressed to `software_buyers` (the closed list's member that "includes freelancers who buy software: they are customers", OD-12; legiit.com/about and legiitleads.com read 2026-12-22); every other product's to `buyers_of_services`. Nothing about seller targeting changed. The gate's own expectation file still names `buyers_of_services` for its intake cases (`src/gate/expectations.ts`), deliberately: changing it would void every certificate for no behavioural difference at intake.
- **D4, a gap keeps its service** (`src/families/sources.ts`, EDITORIAL_GAPS). When every question behind a gap names the same service, the gap carries it and the work links that service's page.
- **D5, image text is repaired from the final review** (`produce.ts`, `src/media/pipeline.ts`). Found in the second run: a Facebook post's copy passed its review, then the image step drew "Order a one-off audit" on the image (and the alt text taken from it) while the brief's call to action was to browse. The final review is the first to read text a later step adds, and its finding blocked the post. Now, when the copy passed its own review unchanged and every check in code passes, the final review's findings go back to the designer as a repair, inside the same repair limit and only while they make progress; each new design is checked in code, read by the classifier and reviewed again. Recruitment is never repaired. This was not re-measured on the real models (it would have meant a third paid run for one item); the regression test reproduces it.
- **Calibration deadlock** (`calibrate.ts`): concurrent calibrations of different accounts locked the shared account-free sources in different orders and Postgres aborted some ("deadlock detected"; they succeeded on retry). The sources are now read in id order; a rerun of setup showed ten calibrations, all first time.

**Second run (after), same inputs except the two service fields the production extractor records** (the forum question's and the gap's `service`, which the first run's input lacked):

| Measure | Before | After |
|---|---|---|
| Legitimate opportunities identified | 25 | 27 (marketplace 11, Command Center 11, Legiit Leads 1, not product-specific 4) |
| Opportunities acted on by the end | 15 acted, 4 selected, 6 scored | 19 acted, 8 still open (waiting for capacity, a segment's recorded spacing or their recheck; each listed in the report) |
| Assets produced | 37 | 37 |
| Passed on the first attempt | 24 | 24 |
| Needed repair | 9 | 12 |
| Passed after repair | 8 | 12 |
| Blocked | 5 | 1 (D5, fixed after the run) |
| Completed marketing assets | 32 | 36 |
| Correctly waiting for an existing human approval | 1 (review A) | 4 (review A: two forum answers, one X reply, one requested item) |
| Would have been executed (verified by the emulators) | 30 | 31 |
| Paid proposals | 1 draft, needs a human-set amount | same |
| Seller-gate stops, tickets, failed jobs | 0, 0, 0 | 0, 0, 0 |
| Model calls | Sol 164, Gemini 3.8 Flash 12 | Sol 170, Gemini 3.8 Flash 16, Opus 1 (refused, not billed) |
| Spent (the gateway's own balance) | $0.746 | $0.778 |
| Per completed asset / per executed action | $0.023 / $0.025 | $0.022 / $0.025 |

The token estimate at recorded rates ($0.66 and $0.69) is below the balance drop; the difference is not explained by the recorded counts (reasoning tokens are the likely cause) and is labelled as such. The balance drop is the measured figure.

**What the evaluation cannot show.** The emulators accept what the real providers would; real acceptance, reach and results need live accounts. The findings are constructed in the shape discovery records, not discovered live. Two simulated days do not reach learning. Public pages on Overvoid's site wait for Legiit's DNS record. Legiit has no blog API, so the blog account needs review before any article can go there.

**Exploration of established lessons, sized to what re-evaluation needs (found by scenario 1 after D-047).** With D-047, a lesson in full force left a fixed fifth of new work to the arms it set aside, forever. Scenario 1's judge then failed "final-week work applies what results showed" on its recorded seed (question hook 64% of 11 early posts, 76% of 38 final-week posts; it needs at least 75% and a rise of 20 points), because the final week was capped near 80% by design. The judge was not changed. The recorded `experiment.share` says the share "falls as estimates firm up", which nothing implemented, and spending a fixed share of work forever on an arm the evidence placed lower costs relevant attention (OD-03) without making the next review any better informed than it needs to be. Now:
- A lesson in full force explores at the recorded share **until** the explorations still inside the results window the learning pass compares (twice `learning.horizon_days`), on work that was not blocked or retired, reach `learning.min_sample`: what one re-evaluation needs on the set-aside arm. It then applies the lesson to all new work, and explores again as those results age out of the window, so every review keeps fresh evidence on the alternative and a reversal can still be found.
- A poor audience fit is explored the same way: the product's work on the account since the lesson, inside the window, against the same sample.
- With no horizon or sample recorded, the share alone bounds exploration, as in D-047. Both values are existing recorded choices with their own basis; no number was added.
- In production (`learning.min_sample` 30, a 60-day window, a share of 0.2) an account whose work in a lesson's dimension runs below about 2.5 items a day (150 in the window) never reaches the sample at the recorded share, so it keeps exploring at that share; a busier one explores less. Scenario 1 (sample 4) passes again, its learning variants still fail the judge, and the recorded month is in docs/autonomy.

**Tests.**
- `tests/families/09-organic-social.test.ts`: an over-length X reply is repaired to 280 characters or fewer and records `too_long`.
- `tests/families/12-community.test.ts`: a forum answer is repaired from the review, the disclosure is named to the reviewer on every call, and the answer still waits for review A.
- `tests/families/06-editorial.test.ts`: a gap whose questions name one service links that service's page.
- `tests/families/11-brand-creative.test.ts`: image text faulted by the final review goes back to the designer, and the redesign is what is sent (fails on the old code: nothing is sent).
- `tests/unit/families/buyer-audience.test.ts`: Legiit Leads to software buyers, every other product to buyers of services, nothing seller-side.
- `tests/unit/engine/exploration-size.test.ts` and `tests/db/lasting-lessons.test.ts` (8 cases): exploration stops at the needed sample, resumes when results leave the window, never exceeds the recorded share, and is unchanged without a sample.
- `tests/db/directory-seed.test.ts`: the seed's marketplace page is `/marketplace`, and none of the three earlier pages remains.

**Trigger to revisit.** A real account whose reviews keep reading "insufficient" for a lesson while it posts in that dimension (the sample is not being reached inside the window); a reviewer finding that keeps recurring on replies after repair; a product whose buyers are not in the closed audience list.

## D-049 Content that promises a destination delivers a working way to reach it (2026-12-22)

**Context.** Chris found that the December 22 production evaluation contained marketing copy that told readers to read an article without giving them a usable link (`evals/runs/2026-12-22/production.txt`, the Bluesky post at lines 447–450: "Read the article to see how it works." with the destination `https://legiit.com/command-center/start`, which is not an article). He asked that every publishing adapter be checked on the payload it actually sends, not on the work order or the stored destination.

**What was wrong.** Production stored the planned destination beside the content (`wo.destination_url`) and sent the copy as the writer returned it. Every adapter that makes links clickable from the text (Bluesky builds link facets from the URLs in the text; X, LinkedIn, Threads, Facebook, Discourse, Reddit, email and YouTube descriptions show the text) therefore sent no link when the copy omitted it, and the provider request's `link` field was filled from `content.links[0]`, which the copy also lacked. No check read the final request for the destination, and nothing compared an article invitation with the destination it would lead to.

**Each operation, and how a reader reaches a destination there** (`src/providers/link-delivery.ts`, from each adapter's request builder):
- **In the text** (the provider turns URLs in the text into links, or shows them): `x.posts.create` and replies, `bluesky.posts.create` and replies (link facets from the text, `linkFacets`), `linkedin.org.posts.create` and comment replies, `threads.posts.create` and replies, `facebook.page.posts.create` and comment replies, `discourse.topics.create` and `discourse.posts.reply`, `reddit.comments.reply`, `gmail.messages.send`, `getresponse.newsletters.send` and `activecampaign.campaigns.send` (also the `href`s in the HTML), `youtube.videos.insert`/`update` (description) and comment replies, `blog.posts.create`/`update`.
- **In a provider field:** `pinterest.pins.create` (`link`), `push.campaigns.send` and `placements.create` (`link`, else `destination`), `site.pages.publish`/`update` (`destination`). Facebook and Threads posts without media also get the link field, so the preview card shows.
- **No link possible:** `instagram.media.publish` and comment replies (captions carry no clickable link), `tiktok.video.publish`.

**What changed.**
- When work plans a destination and the copy does not contain it, production appends the tracked destination to the text for operations of the first kind before any check runs, so the seller rule, the claims check, the reviewer and the reviewer's exact-text binding all see what the provider will receive. A destination already in the copy is not added twice. Nothing is added to link-free work (`variant.link` false), to a no-link operation, or where no destination is planned: links are not forced in where they are unnecessary or unsupported.
- The provider request's `link` field is now the tracked destination where the operation has one, not the first URL of the copy.
- Production reads the final provider request (`outgoingOf`, the same request dispatch sends) and records `destination_unreachable` when none of its followable links (Bluesky facets, the text's URLs, the HTML's hrefs, or the provider field) reaches the planned destination. A defect blocks the asset like any other until repaired.
- Copy that invites a reader to an article ("read the article", "check out our guide", and similar) must lead to an article: the destination must be a Legiit blog post (`legiit.com/blog/<slug>`), else `article_promise_mismatch` goes to the copywriter for repair. A link invitation ("tap the link in bio", "click the link below") on an operation that cannot carry a link records `link_unavailable`; one with no destination planned records `promise_without_link`.

**Tests.**
- `tests/unit/providers/link-delivery.test.ts` (14): for nine operations (Bluesky, X, LinkedIn, Facebook, Threads, Discourse, Pinterest, Gmail, GetResponse) the request built from copy without the URL is sent through the real adapter to its emulator, and the provider-side record (Bluesky's facet URI, X's text, LinkedIn's commentary, Facebook's message and link, Threads' text and link attachment, Discourse's raw post, the Pin's link, the decoded Gmail MIME body, the newsletter's hrefs) holds the tracked destination with the work's `ov_c`; the old Bluesky request has no facet and is flagged; Instagram and TikTok get nothing added and flag link invitations; link-free work gets nothing added; article invitations pass only for a blog post.
- `tests/families/09-organic-social.test.ts`: the whole pipeline with the Bluesky emulator. The copywriter double returns copy without the URL and with "Read the article…"; the post Bluesky receives has exactly one link facet to the planned destination with the work order's id, and the article promise was repaired. It fails on the code before this change (no facet).

**Trigger to revisit.** A provider that changes how it builds links (for example Bluesky facets or LinkedIn's little text), a new publishing operation (it must be added to the map, which the unit test enforces), or a reviewer finding about duplicated links.

## D-050 Exploration counts usable evidence, and a lesson changes only on adequate evidence (2026-12-22)

**Context.** Chris asked for two corrections to permanent learning. First, exploration counted every work order toward the sample a re-evaluation needs, even work that never produced a measurable result, so alternatives could stop being explored before enough usable evidence existed. Second, a lesson was withdrawn whenever a later comparison found no significant difference, which is inconclusive, not evidence against it. He asked that insufficient, inconclusive, contradictory and invalidated evidence be told apart and that established knowledge be kept unless evidence supports a change, accounting for work in progress so exploration does not overproduce.

**Exploration (`src/engine/pipeline/exploration.ts`, `produce.ts`, `variants.ts`, `select.ts`).** Toward `learning.min_sample` (D-048) an exploration now counts only when its work order is:
- **usable:** the learning pass read a value on the lesson's own metric for it. Every pass records, per work order, the metrics its matured verified results had values on (`ov.learning_readings`, migration 0046, written by the learning role from the same results it compares);
- **in progress:** it can still produce one: the work is not retired or blocked, learning has not read it yet, and it has an action that has not ended without delivery (or no action yet while the work is open).
Work that ended without a usable result (failed, unverified, declined, expired, voided, skipped, delivered but not public, or read by learning with no value on the lesson's metric) no longer counts. The recorded `experiment.share` is still judged on every exploration made, so failed work never raises exploration above the share. The same rule sizes poor-fit exploration in planning. No new value was added: the sample, the window and the share are the existing recorded choices.

**Re-evaluation (`src/core/learning.ts`, `learn.ts`, `lesson-history.ts`).**
- **Insufficient:** below the recorded minimum sample. Nothing changes (as before).
- **Inconclusive** (new finding): a comparison at the sample finds no significant difference between the arms, but the difference it measures is consistent with the one the lesson was learned from. `effectContradicted` compares the two estimates with their standard errors at the same 95% level the comparisons use. The lesson stays in force; the finding is recorded on it and in its history.
- **Contradicted** (new change): the difference measured now is significantly smaller than the one learned (same test, other side), or another arm wins significantly (reversed or replaced, as before), or the applied work falls significantly below the replaced arm (rolled back, as before). A variant lesson is withdrawn as `contradicted`; a fit lesson is cleared (`fit_cleared` with `grounds: contradicted`). A winner on a metric ranked below the lesson's own changes it only when the lesson's own metric contradicts it (OD-03).
- **Invalidated** (new change): each lesson now records the results it was learned from (`evidence.basis`: the metric, the sample and the action ids per arm). Every pass reads them again, wherever they fall in time, through the same measurement code. When they no longer show the lesson (a corrected or late reading, or results since found not delivered, which no longer count as verified), the lesson is withdrawn as `invalidated` and its playbook version rolled back.
- `withdrawn` stays in the history constraint for events written before this change. The dashboard labels "inconclusive" plainly.

**Tests** (each fails on the code before this change; checked by restoring the old rule):
- `tests/unit/learning.test.ts`: `effectContradicted` is insufficient below the sample, inconclusive for noisy results consistent with the original difference, contradicted for a difference significantly smaller, and reads lower-is-better metrics the other way.
- `tests/unit/engine/exploration-size.test.ts`: with every other exploration ending without a usable result, eight explorations are made for four usable results, still at the share; work still in progress counts, so exploration does not overproduce, and resumes when some of it ends unusable.
- `tests/db/lasting-lessons.test.ts`: an inconclusive later comparison leaves the lesson active with an "inconclusive" finding and history; a significantly smaller difference withdraws it as `contradicted`; a correction to its own results withdraws it as `invalidated`; through the production pipeline, an exploration counts while in progress, stops counting once learning reads it without the lesson's metric (new work explores again) and counts once it has a reading on the metric (new work applies the lesson).
- `tests/scenarios/s7-learning.test.ts` (late visits reclassified as bots) now asserts `invalidated`; `tests/db/audience-fit.test.ts` (the gap closes) asserts a fit cleared on contradiction.

**Trigger to revisit.** Lessons that keep reading "inconclusive" on a busy account (the effect may be smaller than learned without being significantly so: a larger recorded sample would decide it), or invalidations caused by a measurement source's routine corrections.

## D-051 Post length counted as the provider counts it; a follow-on keeps the angle it builds on (2026-12-22)

**Context.** CI on the D-049/D-050 commit failed scenario 1 on one X post: "Build on what worked: Build on what worked: Build on what worked: Omaha PPC agency here, l…", which the independent judge could not trace to a buyer conversation. Two causes:
- **Length.** X counts every URL as 23 characters whatever its length, because it wraps links with t.co (https://docs.x.com/fundamentals/counting-characters and the twitter-text configuration it names, config/v3.json, both read 2026-12-22). Overvoid counted the tracked URL at its full length, about 130 characters, so a linked X post left the writer about 150 characters of copy instead of about 256, and the copy was cut short.
- **Stacked follow-ons.** Family 01 builds on work that did well by taking that work's angle. A follow-on of a follow-on prefixed the angle again each time, and the result summary keeps 140 characters, so by the third generation the prefixes had pushed most of the original conversation out of the angle.

**Decision.**
- `src/providers/text-length.ts` counts text by the provider's rule. `x_weighted` follows X's documentation: NFC; each http(s) URL 23; code points in U+0000–U+10FF, U+2000–U+200D, U+2010–U+201F and U+2032–U+2037 count 1 and all others 2 (CJK, emoji). It never counts less than X: an emoji sequence counts 2 per code point outside those ranges where X counts 2 for the whole sequence, and a bare domain counts at least 23 because X may link it. Every other operation keeps the plain character count.
- The X operations declare `rule: "x_weighted"` with its source beside the 280 limit. Produce's channel check, the copywriter's brief (`lengthRule`) and its validator use it. The X emulator now refuses text by the same documented rule, written independently.
- The copywriter validator version moves to `copywriter/7`, so a copywriter certificate is bound to the new check. The production gate certifies at deploy, so no evaluation is repeated for this. The repair note for `too_long` names the rule.
- `followOnAngle` drops the follow-on prefix of earlier generations, so a follow-on carries the original angle once.

**Not changed.** The 280 limit, every other provider's count, the judge, scenario 1's checks and seed.

**Tests.** `tests/unit/providers/text-length.test.ts`: X's weights; the X operations declare the rule; a linked post at 274 by X's count (about 380 characters long) passes the copywriter's check and the X emulator accepts it, one at 284 is refused by both, and counted as plain characters the first would have been refused; three generations of follow-on carry the original angle once.

**Trigger to revisit.** A change to X's counting rule or limit, or another provider documenting a weighted count.

## D-052 Deployment through the connections that already exist (2026-12-22)

**Context.** Chris asked for the deployment to use the authenticated Vercel, Supabase and AI Gateway access he had already provided: no further Vercel tokens, no copying credentials between systems, no production credentials in GitHub, no dependency on GitHub Actions for production, and no permanent extra service or provider. The deploy command assumed a `VERCEL_TOKEN`, two direct Postgres connection strings and a GitHub workflow that forwarded every `OV_*` secret.

**What was verified first (2026-12-22, on the production project).**
- The Supabase Management API's `POST /v1/projects/{ref}/database/query` runs each request as one transaction (a request whose last statement fails leaves nothing), returns the last statement's rows, accepts bind parameters for a single statement, runs as `postgres` (not a superuser) on PostgreSQL 17.12, and allows 120 requests a minute (429 with `Retry-After`). `SET LOCAL ROLE` works inside a request. Timestamps come back in Postgres's text form.
- The database logs DDL (`log_statement = ddl`) and never logs bind parameters on error (`log_parameter_max_length_on_error = 0`): a secret must never appear in SQL text, only as a parameter. Passwords use SCRAM-SHA-256 at 4096 iterations.
- The Vercel CLI authenticates through the session's existing connection; the project's OIDC token configuration is enabled (team issuer), and the AI Gateway client already falls back to the deployment's OIDC token when no key is set (`src/runtime/production.ts`).
- Vercel registers the cron against the production deployment's own URL, which Standard Protection answers with a redirect to Vercel sign-in; Vercel's scheduler reaches the function regardless. Observed: scheduled pulses at 09:19:18 and 09:24:18, exactly one recorded interval apart, while an anonymous request to that URL gets the sign-in redirect. Standard Protection stays on.

**Decision.**
- **Database work through the Management API** (`src/deploy/management-sql.ts`). A transaction's writes are recorded and sent at commit as one request; reads run at once with the transaction's role settings and, after a write, as read-only; locking reads are replayed at the head of the commit request, so the integrity the direct path had (one transaction, advisory locks, row locks) holds. After the preflight every request carries a guard that raises unless the database's system identifier, OID and name match the verified ones, so a request cannot write to another database. Bootstrap asserts the environment identity at commit as well. Secrets travel only as bind parameters.
- **A least-privilege login role for the app** (`ov_runtime`): LOGIN, NOINHERIT, no rights of its own, `SET` membership in the seven runtime roles (it can only act as one of them, as every query already does through `db.tx(role, …)`). Its password is 32 random bytes generated by the command and set from a SCRAM verifier (`src/deploy/scram.ts`), so the password never appears in SQL text; it is kept in the vault (`overvoid_runtime_db_password`) so a later run reuses it, and installed on Vercel as a sensitive `OV_DATABASE_URL` through the project's transaction pooler. The `postgres` credential stays with the operator's connection for migrations only and is never installed on the host.
- **Settings by allowlist** (`src/deploy/runtime-env.ts`): only named variables reach the host; credentials among them are installed as sensitive. On Vercel `AI_GATEWAY_API_KEY` is never installed.
- **The app is uploaded with the Vercel CLI** as one archive (`--archive=tgz`), authenticated by the existing connection. `.github/workflows/deploy.yml` is removed: production deployment no longer depends on GitHub Actions, and GitHub holds no production credential. CI stays offline.
- A direct connection (`OV_DEPLOY_DATABASE_URL`, `OV_DATABASE_URL`) still works, with both connections identified before any write, for a host without the Management API.

**Credential audit.**

| Credential | Where it is now | Status |
|---|---|---|
| Vercel API access | The operator's existing authorized connection; never stored by Overvoid | Uses existing authentication |
| Supabase Management API access | The operator's existing authorized connection; never stored by Overvoid | Uses existing authentication |
| `postgres` database password | Not installed anywhere by the command; the temporary Development copies on Vercel (`OV_DATABASE_URL`, `OV_DEPLOY_DATABASE_URL`) were deleted after the verified install | Unnecessary for the app; not revoked (still the project's own admin credential) |
| `OV_DATABASE_URL` (as `ov_runtime`) | Vercel Production, sensitive; password also in the vault | Required |
| `SUPABASE_SECRET_KEY` | Vercel Production, sensitive | Required (auth administration) |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | Vercel Production | Required (sign-in); not secret |
| `OV_STATE_SECRET` | Vercel Production, sensitive | Required (OAuth state signing) |
| `CRON_SECRET`, `OV_RECOVERY_TOKEN` | Vercel Production, sensitive; vault | Required; generated by the command |
| `AI_GATEWAY_API_KEY` | Nowhere on Vercel: OIDC | Unnecessary on Vercel |
| `VERCEL_TOKEN`, `SUPABASE_ACCESS_TOKEN` | Optional, for one run on a machine without an authorized connection | Unnecessary here |
| GitHub secrets | None | Unnecessary |

**Tests.** `tests/db/deploy-management.test.ts` runs the whole deploy through a stand-in for the Management API with the observed semantics, the app's routes connected as `ov_runtime` (fresh install, a second run that changes nothing, a request that reaches another database after the preflight refused before any write). `tests/unit/deploy/scram.test.ts` runs a full SCRAM exchange against node-postgres's own client. `tests/unit/deploy/runtime-env.test.ts` checks the allowlist.

**Trigger to revisit.** A change to the Management API's transaction or rate semantics, Supavisor refusing a custom role, a Vercel change to how cron reaches protected deployments, or a host without a management API.

## D-053 Continuous discovery without an account (2026-12-22)

**What production showed.** All 22 sources ran once on 2026-12-22 and switched themselves off with "no recorded cadence for this source". A public or computed source got its interval only from the calibration of an account, and there was no account. Jobs reported "done" although nothing would run again, and nothing on the dashboard said so.

**Decision.** A source that reads a public page or a computed record gets its interval and read limit from a calibration that needs no account (operating choices with their basis, as every other value). Rows an earlier version switched off come back with their cursors; an intentional pause, an ended grant or a removed scope stays off. A grant, a scope change, a corrected credential or a newly usable operation triggers its checks, calibration and catch-up on the same day. Saved signals stay pending until their findings are stored, so an outage or an unqualified model loses nothing and repeats nothing. Every read is recorded in `ov.source_reads` as read, unchanged, held or failed, with its reason and next run (migration 0047).

**Tests.** `tests/db/continuous-discovery.test.ts` and the source and calibration suites.

**Trigger to revisit.** A source whose recorded interval is far from how often it really changes (`scheduler` tuning reads the same records).

## D-054 General web search through the AI Gateway (2026-12-22)

**Decision.** Discovery searches the open web through the Gateway's search tool on the existing deployment identity, with the approved models as carriers, in lanes: buyer demand, mentions, competitors, prospects, shows, speaking events, press and partnerships. Queries come from verified category facts, Command Center needs and staff lists. A result is only a lead: its page is read by the public reader and judged from its own words before anything becomes an opportunity. A missing setting or an empty balance holds the source with one named item and never reads as "found nothing". The charge reported for each call is stored (migration 0048). Answer-engine observations stay separate: they need each engine's own key and are never reported as search.

**Evidence.** Three real searches returned 30 results for $0.018184; 28 of the pages could be read. No additional search or model key is needed.

**Trigger to revisit.** The tool's price or terms, or a lane whose pages rarely become opportunities.

## D-055 Buyer demand becomes original work; private previews before an account exists (2026-12-22)

**Decision.** Family 09 makes an original post from a need several buyers voiced at different public pages, or from a buyer question answer engines leave to competitors. No earlier article, campaign, listing or prospect list is needed. While no account can send, the best few opportunities become private previews: made, checked and reviewed like any other work, marked in the database, refused by the database if anything tries to send them, and never counted as deliveries (migration 0049). Connecting an account does not release a preview: the need is planned again, on current facts, and passes every check for a send. Replies and changes to published pages never become previews.

**Tests.** `tests/db/previews.test.ts` and the family 09 case (`tests/families/09-organic-social.test.ts`).

## D-056 Work on existing content is judged by who that content speaks to (seller-rule/5, 2026-12-22)

**What production showed.** Legiit's article "5 easy steps to jump start your freelancer career in 2020" was scored as generally relevant and held only for a missing revision. The rule read the proposed change, not the page being improved.

**Decision.** Work on a page, video or episode that already exists is judged by the audience of that content: title and text by code at intake, and the exact text by the seller-rule classifier before anything is made or sent from it. A block is recorded for the page for good and survives retries, new models and new payloads. Work judged by an earlier version of the rule is judged again, with its unsent drafts and waiting decisions (migration 0050). A page whose audience is not cleared waits. Weak hints count together only within one section, so a long hiring guide is not stopped by words that stand far apart. Buyers hiring freelancers, freelancers as customers and verified existing sellers are unaffected. The Legiit article itself is untouched.

**Evidence.** With the real classifier over 24 pages, no recruiting page escaped and one eligible page (live-15) was blocked. With classifier and reviewer over 12 finished pages, none escaped. The over-block is accepted: a missed page costs little, an escape is permanent.

## D-057 One proposal per blog page, honest title flags, and revision backfill (2026-12-22)

**What production showed.** 299 opportunities on 292 pages, 298 waiting for a revision that nothing could read. The feed itself is well-formed: 1,380 posts, not valid RSS (its root is `<posts>`), which is a low-priority ticket.

**Decision.** Every reason to change a page joins one proposal that keeps all its findings. A past year in a title counts only where the title presents it as current: 35 of 77 flagged titles do, the other 42 are dated records. When the blog account is connected and granted, its own read (`blog.posts.read`) fetches the current revision of exactly the pages that wait for one, even when the public feed answers 304. A page has one change in preparation or review at a time, and review B is unchanged.

**Tests.** `tests/db/blog-backlog.test.ts`, `tests/unit/blog-titles.test.ts`, contract tests for the read.

## D-058 Page checks carry their own browser and contact no tracker (2026-12-22)

**What production showed.** `destination_check` died after five attempts: the deployed functions have no Playwright browser. All five destinations stayed unknown.

**Decision.** The workflow function carries its own Chromium (106.9 MB of a 250 MB limit), unpacks it once per instance, repairs a broken copy and removes stale profiles. A page is judged on what a visitor reads, never on its status code. Analytics, advertising and chat hosts are never contacted by a check, so Overvoid never inflates Legiit's own numbers. The sweep checks a limited number of pages in turns. A failed renderer is recorded as such and never as a site defect. `https://legiit.com/courses` opens with "How To Make Money On Legiit" and is refused as a destination.

**Trigger to revisit.** A page that renders for a visitor and not for the checker, or the function nearing its size limit.

## D-059 Alerts, costs, the chat evaluation and what the dashboard shows (2026-12-22)

**Alerts.** Slack refuses a webhook message without `text` and Discord one without `content`. Every alert now carries a plain sentence in the shape its receiver accepts, from the database's own post, from the application and from the scheduler's path for a database outage (migration 0051). `OV_ALERT_URL` in the host's settings is the one place the address is entered: every pulse copies a changed value into the vault through a function that writes only that entry, and sends one message to confirm it.

**Costs.** The collector counted only live model calls and estimated them from tokens, so production showed no cost for $3.21 of qualification. It now records qualification, live work, search and chat at the charge the provider reported, estimates only what has none, and names what has no known price. One-off model checks are reported apart from ongoing work, and only ongoing work enters cost per verified outcome. Collections take a lock: two at once counted the same calls twice.

**Chat evaluation.** `pnpm eval:cmo` could not start (eve tried to load the production evaluation file) and could exit successfully without running. It now fails when it did not run. eve's own judge accepts only its decision models, so the independent grade is made by `OV_CMO_JUDGE_MODEL` from the conversation and the tool records. `openai/gpt-6.2-sol`, judged by `anthropic/claude-opus-5.5`, passed 36 of 36 (12 cases, three times each; `evals/runs/2026-12-22/cmo-chat.json`).

**Dashboard.** "Right now" opens the page. "What it is watching" lists every source with its last read, the reason it waits or fails and its next run. An opportunity shows the buyer's words, the page and why it is held. A grant is a list of boxes in plain words, grouped by what runs alone, what waits for approval and what spends money; cold outreach, newsletters, imports and spending are never suggested, and only reading is suggested for Chris's personal accounts.

## D-060 What a simulated month showed about needs, repeats and links (2026-12-22)

**What it showed.** The full 30-day simulation on the finished discovery work failed three checks, and 13 of 48 short runs under load posted nothing at all.

- A source whose due time already had a finished job was never queued again. In the simulation a first read and the recording of its interval share one instant; in production the clock moves on, so it would normally recover, but nothing guaranteed it.
- A buyer need was keyed by calendar month, so on the first of the next month the same conversations made a second post, which claimed that buyers "asked this month".
- An original post and its follow-on both did well, and each produced a follow-on with the same words a week apart.
- A service without its own page fell back to the first healthy page of the product, which could be another service's category: posts about logos linked to the SEO category.

**Decision.** The pulse queues a new read for a due source whose job is already spent. A need or question is raised once in 30 days and only when at least two buyers asked inside that window; how many asked is kept as evidence and never claimed in public. What the need is comes from the product (hiring help, agency software, a list of leads), not from a service word in the text. A finished post whose words the account has already used is sent back for new ones, and is not sent if it cannot be made new. A link goes to the service's own page or the product's own page, never to another service's category.

**The judge.** It traced every post to one conversation, so it could not accept a post that answers several buyers. It now accepts one only when its own record of the world holds at least two buyers asking for that topic in the 30 days before, once per topic, and a further one only as follow-on work that names the earlier post. `tests/unit/sim-judge.test.ts` holds the refusals: one buyer, buyers who asked later, a topic nobody asked for, a second post on the same need, and the same words again.

**Evidence.** 48 of 48 short runs under load posted (13 of 48 had not). The full month passes every check. `tests/db/continuous-discovery.test.ts`, `tests/db/previews.test.ts`, `tests/db/repeat-topic.test.ts`.

**Trigger to revisit.** Real results of repeated needs, or a need that is answered too late because the window is 30 days.

## D-061 What real drafts showed: product facts, waiting readers, and which needs are Legiit's (2026-12-22)

**What it showed.** The production composition ran on a private local copy with real search, real pages and the approved models, and no account. Discovery reached finished private drafts, and reading those drafts showed what stood between a found page and a useful post.

- Page readers ran before search had found anything for them, recorded "nothing to read" and waited out their full interval.
- No product statement was verified, so nothing could say what Command Center or the marketplace is.
- Every writing call carried all 176 directory entries, about nine tenths of the prompt. A draft cost about $0.11.
- The oldest pages were read first, so drafts answered year-old threads. Sellers' offers were read before questions.
- One thread that produced three findings opened three pieces of work, and a thread about warehouse fulfilment counted as demand for the marketplace, which lists nothing of the kind.
- A writer asked to "view the category" while the link opened the whole marketplace added a category address of its own. The link check refused it, although the address came from a verified fact: the fact was handed over as raw data the check could not read.

**Decision.** A reader that was held runs at the next pulse once a page is found for it, once. An installation carries Legiit's own product statements as unverified facts, each with its page and exact words; the app reads the page, in a browser where the plain page does not show them, and only then may anything use them. A page that cannot be read changes nothing, and a statement that leaves the page is withdrawn. The Legiit Leads trial length stays out because two Legiit pages contradict each other. Writers and the reviewer get every product statement, the top-level categories and only the subcategories the work concerns; the checks in code still compare the copy with everything verified. Newer discussions come first, those whose title asks for something before the rest and offers last, and the searches take turns, so many hiring threads do not keep the quieter Command Center questions from being read. An older discussion weighs less, down to an undated one. A need belongs to the product it was searched under when the page names none, and the record says so. One conversation opens one piece of work, with everything found in it as evidence. A buyer who names a service the directory has nothing for is recorded and not answered. The call to action follows the page the link opens, and directory entries reach a writer in words, without an address.

**Evidence.** With these corrections, eight private drafts from eight real threads passed every check, two for Command Center and six for the marketplace, one of them linked to the category page of the service the buyer named (`/categories/seo/technical-seo`). A draft now costs about $0.02. The app itself confirmed all five product statements on Legiit's live pages. No account was connected and nothing was sent.

**The simulation's broken variants.** The variant that posts filler acted only after a day without a post. The healthy app now has follow-on work through the quiet stretch, so in some runs the variant never acted and rightly passed. It now acts after six hours. The judge is unchanged.

**Tests.** `tests/db/product-claims.test.ts`, `tests/unit/families/demand-need.test.ts`, `tests/db/continuous-discovery.test.ts`, `tests/db/directory-seed.test.ts`.

**Trigger to revisit.** A Legiit page that states a product differently, a service buyers ask for that the directory lists under another name, or a drafting cost that rises again.

## D-062 Comparing models on the same work, and openings nobody can be written to (2026-12-22)

**What it showed.** In the rehearsal the strategist moved from `openai/gpt-6.2-sol` to `google/gemini-3.8-flash` after four live tasks. The selector averaged each model's tokens over its private-test and live runs together. Live prompts were several times longer than test cases, so whichever model did the work looked dearer than the ones that had never seen such a task. Separately, podcasts and events that invite guests or speakers were found and then ended without a trace, because their pages give no address or do not say which country the owner is in.

**Decision.** Models are compared on the cases they all ran, and the size live work has applies to every model alike. The first choice can still move with real prompt sizes: Gemini's input price is lower, so it wins the strategist's work when prompts are long, for that reason only. Production's choices are unchanged, checked against its 50 certificates and 756 runs.

A page worth writing to that gives no address, or no country, has the site's own contact page read as well: one more page of the same site, only an address on the site's own domain, and never on a directory or platform whose contact is not the page owner's. A refusal of unsolicited mail on either page counts. Who may be written to is unchanged. What still cannot be pitched is listed on the dashboard with its page and the reason, holds nothing up, and leaves guest and speaker openings to Chris (rule C).

**Tests.** `tests/db/model-selection.test.ts`, `tests/unit/providers/web.test.ts`, `tests/db/dashboard.test.ts`.

**Trigger to revisit.** A live answer rate that differs from the private test's, or openings that a person regularly uses.

## D-063 Images and videos on the live app, and repairs that remember (2026-12-22)

**What it showed.** Image and video work could not have run in production. No file storage had been made, the function that runs jobs had no ffmpeg or ffprobe, and there was no way to record Legiit's brand kit. Rendered files would also have been readable by anyone at their address before a person approved them. Separately, the full database suite found a weakness in repairs: each repair named only the newest defect, so fixing one could bring back an earlier one, and a repair that fixed its defect but exposed another counted as no progress and stopped the work.

**Decision on storage.** The deploy makes two storage buckets once: `overvoid-media-drafts`, private, and `overvoid-media`, public. Everything rendered goes to the private one. A file is copied to the public one just before the provider call of the message that carries it, after every check and approval has passed, and only when its bytes still match the checksum in its name. If that copy fails, nothing was sent and the send is retried like any other temporary fault. A QR image holds only its public short link and is public from the start. A bucket of the right name with the wrong visibility stops the deploy and is not changed. A database without file storage holds media work only.

**Decision on video tools.** The build packs static ffmpeg (4.1.0 package, 2018 build) and ffprobe (5.2.0 package) with the function that runs jobs, compressed because the two take 147 MB unpacked and a function may hold 250 MB. That function is now 160 MB. The first video on an instance unpacks them to its temporary folder, where the packed browser (221 MB) also goes; Vercel allows 500 MB there. Both are GPL programs run as separate processes. `OV_FFMPEG_PATH` and `OV_FFPROBE_PATH` still win when set. This replaces D-014's statement that the host must supply them.

**Decision on what people see.** Rendered files appear with their work, their preview and their decision on the dashboard, through a route for signed-in people that serves only recorded files whose bytes match.

**Decision on the brand kit.** Setup settings has a brand kit form: name, three colours, a logo. It starts with the colours legiit.com's own style sheets use, and nothing is used until a person saves it. It is recorded for Legiit only, so nothing drawn for a personal account carries it. Text that would be too faint to read is refused.

**Decision on repairs.** A repair is told what is wrong now and everything earlier repairs were asked to fix. It counts as progress when fewer defects are left or none of those left had been asked for before. The limits on attempts are unchanged.

**Tests.** `tests/unit/media/store.test.ts`, `tests/unit/media/tools.test.ts`, `tests/db/media.test.ts`, `tests/db/media-files.test.ts`, `tests/db/deploy-management.test.ts`, `src/core/setup-settings.test.ts`, `tests/db/repeat-topic.test.ts`. With the packed tools a six-second vertical video rendered in under three seconds on the build machine. Not yet shown on the live app.

**Trigger to revisit.** Render times near the function limit, a function near 250 MB, or an ffmpeg defect in the 2018 build that affects a file.

## D-064 The deploy uploads an export of the exact commit (2026-12-22)

**What it showed.** Vercel refused the 12:34 UTC deployment: "The deployment was blocked because the commit author doesn't have permission to create deployments for this project". The commits were written by the coding session, whose author is not on the Vercel team. The command had uploaded the working folder, and the CLI sent that folder's Git author with it.

**Authorization.** On 2026-12-22 Chris authorized deploying the corrected build "through my existing authorized Vercel account using a supported deployment method that preserves accurate Git authorship and history".

**Decision.** The command exports the current commit into an empty folder, adds the generated pulse schedule, and uploads that folder with the Vercel CLI from Chris's account. Vercel documents that a checkout uploaded by the CLI can have no Git metadata (https://vercel.com/docs/cli/deploy, read 2026-12-22), with the loss of the branch association as the consequence. The deployment carries its commit, branch and true commit author as labels (`overvoidCommit`, `overvoidBranch`, `overvoidCommitAuthor`). No commit, author or history is changed, no seat is bought, the repository stays private, and the target and database identity checks run as before. An edited or untracked local file can no longer reach production.

**Not chosen.** Rewriting the author (it would misstate who wrote the commits), adding the author to the team (a paid seat), and making the repository public.

**Tests.** `src/deploy/vercel.test.ts` deploys from a real small repository and checks the exported files, the labels and the unchanged history.

**Trigger to revisit.** Vercel documents a different rule for CLI uploads, or the commits' author joins the team.

## D-065 A trial of a lesson no longer makes the better approach rarer (2026-12-22)

**What it showed.** The full check failed on the simulated month's twelfth check: 61% of final-week posts used the better opening, where 75% is required. Repeats of the same month on the same code passed seven times and failed once (38%). In the caught failure the lesson was learned on qualified visits on day 3 and widened only on day 26. Two faults combined. While a lesson is on trial for a quarter of new work, every other post was given the approach that had lost, so the better approach fell from half of the posts to a quarter. And only posts the lesson itself had chosen counted toward widening it, which is slow where only linked posts can have visits.

**Decision.** During a trial, the work outside the trial's share picks its approach at random, as it did before the lesson. Whether the trial may widen is judged on all work that used the preferred approach since the lesson. Rolling a lesson back, contradicting it and the thresholds are unchanged, and so is the simulation's judge.

**Tests.** `tests/unit/engine/exploration-size.test.ts` (a trial never makes the preferred approach rarer than before), `tests/db/lasting-lessons.test.ts`, `tests/db/pipeline.test.ts`. Sixteen repeats of the simulated month on this code all passed (final-week share 92% to 100%), where one in eight had failed before.

**Trigger to revisit.** A simulated month that fails its twelfth check on this code.

## D-066 The deployed function carries the file Playwright reads at load; private drafts are written for X (2026-12-22)

**What production showed.** On the first deployment of the corrected code (17:09 UTC) every page check failed: "Cannot find module …/playwright-core/browsers.json". Playwright reads that file by a computed path when it loads, the build's file tracing does not see it, and so the function that runs jobs had no browser. With no page confirmed healthy, no private draft could be planned. The local runs had not shown it because they used the full package folder.

**Decision.** `next.config.ts` ships `browsers.json`, `package.json` and `lib/**` of `playwright-core` with the function that runs jobs. The failure was first reproduced locally from the deployed function's exact file list, then shown fixed there, then deployed (17:21 UTC). At 17:24 UTC the scheduled page check rendered all five destinations in production.

**Also decided (Chris, 2026-12-22).** Legiit has no Bluesky account. Private drafts are written for X first; nothing asks for a Bluesky account or plans on one. The Bluesky connector stays in the code as an unused option. No account is a prerequisite for discovery or private drafts.

**Tests.** `tests/unit/providers/legiit-render-policy.test.ts` (the three paths are in the config and match the installed package), `tests/db/previews.test.ts`.

**Trigger to revisit.** A page check in production that cannot start its browser.

## D-067 A buyer need is a person's own request, on its own date, for something Legiit does (2026-12-23)

**What production showed (Chris's review of the live database, 2026-12-22).** Three faults in how a buyer need was read from a public page.

- **One shared word counted as a service Legiit offers.** A request to be supplied with Claude, OpenAI and cloud accounts matched the directory because "Claude" is a word in the category "Claude skills". A private draft was written for it.
- **The search engine's date was stored as the date of the request.** A Shopify community thread opened on 2026-01-19 was recorded as 2026-12-14, the date of its latest reply by somebody else, and treated as fresh demand.
- **Words outside the discussion were read as the discussion.** On a thread in which a seller advertises store design, two titles from the page's "Related topics" list were kept as two buyer requests and joined into one opportunity.

**Decision.** All three are corrected in application code. No model instruction, schema, validator or qualification case changed, so no certificate changed and nothing was requalified.

1. **What Legiit offers** (`src/families/service-match.ts`). A request counts as offered only when every word of a verified category's name, or of another name recorded for the same service, is in it, or when it names one of the broad subject categories (AI, video, audio, e-commerce, databases) together with work Legiit's sellers do on that subject. Before either, a request to buy, rent, resell or be supplied with accounts, logins, licences or credits is turned away, whatever products it names. Working on somebody's own account (managing a Google Ads account) is work and stays. AI implementation, consulting, chatbots, automation and custom GPT work stay. The reason is stored on the opportunity (`notOffered`, `notOfferedWhy`, or `serviceEvidence` with the category).
2. **Three dates, never one** (`src/families/evidence.ts`). Each finding records when the quoted words were written (from the page), the writer's own latest post in the discussion, the latest post by anyone and whether it is the writer's, the date the search engine gave, and when Overvoid read the page. A need is current for 30 days after its writer last wrote. This replaces "two weeks after Overvoid read it". The 30 days are a labelled starting assumption: the demand searches ask for the last month. An older discussion, a closed one, or a page that gives no date of its own is kept only as a lasting topic: it has no deadline, weighs less the older it is, its angle says "A lasting topic from an older discussion (month year), not a current request", and family 09, which makes a post from several buyers asking now, does not count it. Editorial and free-tool sources may still use it as a lasting topic. Withdrawn findings are used by nothing.
3. **Only the discussion is evidence, and only its speaker's own request** (`src/legiit/page-content.ts`, `src/providers/web/adapter.ts`). The page reader separates the page's own content from navigation, headers, footers, sidebars, related and recommended lists and machine summaries, and reads each post with its writer and date (forum markup, structured data, Hacker News). The extractor is given only that. Code then traces every quote to the post it sits in: a quote in no post is dropped; a post whose writer offers their own services is dropped, as is a thread opened to advertise, a board where people post to be hired and a thread where people present what they have made ("What are you working on?", "Show HN"); a need its asker says is met is closed. Posts read through a network's own interface (X, Reddit, Discourse, Bluesky as an unused option) get the same speaker check. Opening pages for outreach, shows and events are read from the page's own content as well, so a menu link is no invitation.
   - **Ordinary sites are not forums.** A list of frequently asked questions is the site's own text, not a discussion: only a forum post, the question of a question-and-answer page, or a question somebody signed or dated is one, and only where a post names its writer or carries its own date. A header that holds the page's heading is looked into and loses only its menu. A class or id name is a weak sign: "widget" is not one at all (page builders give it to every block of content), and where going by names would leave under a third of what the page shows, only what an element is decides (a nav, an aside, a footer, a box under a "Related" heading). The page's title is read with its content.
   - **A writer describing their own shop is not offering services.** "My website" and "my team" are what any shop owner says; a question such as "should I outsource this?" is a need.
4. **Everything stored earlier is read again, once, without a model** (`src/engine/evidence-rule.ts`, `src/engine/pipeline/evidence-recheck.ts`). Every finding from a public page carries the rule it was read under (`evidenceRule`, now 4). The scheduler notices findings read under an earlier rule and queues one job that fetches each page again through the public reader and judges what was kept by code: withdrawn (with the reason, weight 0), or kept with its speaker and dates. Opportunities resting on them are rebuilt from what still stands, or retired with their unsent work. A private draft written from the earlier reading is retired when the opportunity's angle, page, products or standing changed, and the opportunity may be drafted once more as it now stands. Until a finding has been read again, nothing is selected, written or sent from it. A page that cannot be read three times is withdrawn as unverifiable. Where a page's own content shows something else than was kept from another part of it (a "resource list" that was a side box, on a page that in fact invites articles), the finding is kept as what the page shows, with what it was recorded. No approval, priority, spending rule or recruitment rule changed.

**Why code and not instructions.** The existing qualification gate ties each certificate to the instructions, schemas and validators of its role. The faults were in what text the extractor was handed and in what code accepted afterwards, so they are fixed there. Unchanged pages are not sent to a model again: a page already read is identified by its address and content.

**Evidence before deployment.** The four real pages, fetched with the app's own reader and judged with the production records as stored: the January thread is kept as an older discussion (written 2026-01-19, last post 2026-12-14 by somebody else, search engine 2026-12-14), with no deadline and a labelled angle; both "requests" on the seller's thread are withdrawn because the words are not in the page's own content; the request for accounts is withdrawn because it was posted where people post to be hired, and its service is no longer offered either; the thread whose asker replied on 2026-12-16 stays current until 2027-01-15. Against the 176 directory names: the stored production requests keep their categories, and of 50 requests written for the test and never seen before, the 30 for real work are offered and the 20 for accounts, resale or things Legiit has no category for are not. The real pages hold real people's names and are not in the repository; the tests use the same markup with invented people.

**Rehearsal on every stored page finding.** Before deployment the re-evaluation job itself was run on a private local copy of all 119 page findings production held (108 source and page pairs, 18 opportunities, 3 private drafts), against the real public pages, with no model. The first run withdrew 40 findings, and 28 of those were wrong: 27 speaking, podcast, partner and contributor openings on ordinary sites, lost to the reader faults listed under point 3 (an FAQ block read as a discussion, "widget" blocks and title headers read as page furniture, a title that was not read), and one merchant's question read as an offer because they wrote "my website". With those corrected the same run keeps 107 and withdraws 12: the two related-topics "requests", the request for accounts on the hiring board, a contractor's own post read as a request, six "resource lists" on two articles whose quoted list was the site's "More from the blog" box, one "resource list" that was a podcast directory's footer, and one conference directory page whose own content names none of Legiit's audiences. Of the 16 buyer opportunities, 3 are retired, 3 stay current and 10 become labelled lasting topics with no deadline; 2 of the 3 drafts are retired.

**In production (2026-12-23).** Revision `eb3740c` was deployed at 04:14 UTC. At 04:19 the scheduler queued the job, which read 108 source and page pairs in 58 seconds with no model call and no page left unread: 107 findings kept, 12 withdrawn, 3 opportunities and 2 private drafts retired, the same as the rehearsal. The four pages from Chris's review: the January thread is kept as an older discussion (written 2026-01-19, last post 2026-12-14 by somebody else), with no deadline, and its draft is retired; both "requests" on the seller's thread are withdrawn and their opportunity retired; the request for accounts is withdrawn and its opportunity and draft retired; the thread whose asker wrote on 2026-12-16 is current until 2027-01-15 and its draft stands. The first finding discovery made under the new rule was a fifth case: on "Ask HN: What are you working on?" a maker's account of why they built their tool was kept as an older complaint. Threads where people present what they have made now give no buyer need (rule 3, revision `87a53ff`, deployed 04:34). At 04:39 the job read the 104 remaining pairs again: 113 kept, 1 withdrawn, 1 opportunity retired, no draft touched. Selection then scored what stands: of the 16 buyer opportunities held before, 3 are retired, 3 are current, 8 are labelled lasting topics and 2 are declined because Legiit has no category for what they ask. Discovery ran throughout (12 source readings and 4 extractor calls between 04:14 and 04:40, about $0.002).

**Tests.** `tests/unit/legiit/page-content.test.ts`, `tests/unit/families/evidence.test.ts`, `tests/unit/families/service-match.test.ts`, `tests/unit/families/demand-need.test.ts`, `tests/db/evidence-recheck.test.ts`, `tests/db/listed-services.test.ts`, `tests/db/web-search.test.ts`, `tests/db/previews.test.ts`.

**Second reading of the service match (2026-12-23, evidence rule 4).** The live match was tested again with requests written after it was finished. It still accepted some that only share words with a category ("shipping boxes with our logo", "car audio installation", "business insurance for an online store") and turned away many Legiit does ("Google Business Profile optimization", "Discord bot developer", "Figma to HTML"). Four corrections, again in application code only:

1. **What is asked for decides.** The request is read as what is asked for and the words around it (whom it is for, where, with what). A category named only in the surroundings is no match, and neither is a good, a trade done on site, equipment, a loan or a policy that shares its words. Buying a running store is its own category and is never answered with web development.
2. **The services legiit.com lists are evidence too** (`src/legiit/listed-services.ts`). The hourly sitemap reader already reads Legiit's public services sitemap. It now keeps the words of each listed service (never the seller, and nothing of the excluded brand's) in its own stored state. A request matches when one listing offers every thing it names, about the same subject or with the same work on it. The reason on the opportunity quotes a listing; the link stays a Legiit page, never a seller's.
3. **Each product is held to its own evidence.** Before, a finding tagged with two products skipped the check. The marketplace is held to its directory, Command Center and Legiit Leads to what their own public pages say they do, and a product that cannot do what is asked is left out. For the software products the buyer's own words count beside the name given to the request, because that name can be the asker's own trade: "SEO agency here, any good lead lists?" was named "seo", and the first version of this check (revision `8e99cf2`, live for under an hour) turned it away. The simulated month caught it; no request production held was affected.
4. **One thread, several people.** A request for something Legiit does not do no longer counts as support for a different request in the same thread, and a reply that asks the asker about their need ("what role are you hiring for?") is not a need.

| Requests (real work recognised, unsuitable turned away) | Before | After |
|---|---|---|
| Two sets used while correcting (102 and 90 requests) | 85 of 100, 74 of 92 | 100 of 100, 85 of 92 |
| Third set, written before the listings were added (70) | 22 of 40, 29 of 30 | 38 of 40, 30 of 30 |
| Fourth set, written last, scored once before any change made for it (70) | 19 of 40, 30 of 30 | 32 of 40, 30 of 30 |

The fourth row is the honest estimate for requests nobody has seen. Of the 7 "unsuitable" ones still accepted, 5 name a real Legiit category (software engineers, mobile apps, photography, online businesses for sale) and 2 are listed services (interior design, tax filing); they were labelled unsuitable before the directory was checked. What is still missed is mostly wording that no listing uses as a whole. A miss is kept on record as considered and not offered, with its reason.

Run on a private copy of the 137 page findings held at 05:55 UTC, the re-evaluation keeps 123, withdraws 1 (the question above; 13 were withdrawn before), retires nothing and leaves the kept draft alone; the virtual-assistant opportunity rests on its own request instead of four mixed ones.

**Full check.** One complete `pnpm verify` passed on `d8e642e` (exit 0): 2,275 unit, 473 database and 69 scenario tests, the production build and the browser tests on phone and desktop.

**In production (2026-12-23), second pass.** Revision `8e99cf2` was deployed at 06:03 UTC and `d8e642e` (the buyer's own words in the product check) at 06:40. At 06:05 the scheduler read every stored page finding again with no model call: 119 kept, 1 withdrawn, none retired, the private draft untouched; four findings on two pages waited because the site limited the request rate, and were read and kept at 07:04. The virtual-assistant opportunity rests on its own request instead of four mixed ones. Since 06:19 production holds the names of 20,720 listed services. At 06:29 discovery found a new current request by itself (a store owner looking for a Meta ads specialist, written 2026-12-12, last reply 2026-12-21 by somebody else, search engine 2026-12-15), matched to the category "facebook ads".

**Known limits.** The match reads words: a request worded unlike any category or listing is turned away. A page that marks no posts gets the furniture filter and the offer check on the quote, with no speaker. A page with no machine-readable date is treated as undated. An older discussion that still qualifies is drafted again under its labelled angle, which costs one small writing run. An article that reviews platforms in prose under headings is not recognised as a resource list (the rule wants a list of outbound links), so the two such articles withdrawn above are not picked up again by this reading. An employer's post on a hiring board counts as a buyer looking to hire.

**Trigger to revisit.** A real buyer request turned away, or a wrong one kept; a community whose markup the reader does not separate; evidence on how long a need stays open that differs from 30 days.

## D-068 The dashboard is one application with a screen per job (2026-12-23)

**Why.** Chris's design document of 2026-12-23 is the specification for the interface. The old page held 18 sections in one column (12,196 px on a desktop, 16,474 px on a phone, wider than the phone's screen) and assumed a reader who knew the system.

**Decision.**

- **Screens, not sections.** Overview, Needs attention, Opportunities, Content, Activity, Results, Learning, Spending, Accounts, Ask Overvoid and Settings are separate addresses under one frame (`src/app/(app)`). Each reads only what it shows, as the signed-in person, under the same database role and row rules as before. Every old anchor (`/#connections`, `/#previews`, `/#dead-letter` and the rest) opens the screen that now holds it.
- **The rules did not move.** Server actions, field names, version checks, purchase fingerprints, role checks and the second sign-in step are the existing ones. The screens call them; they decide nothing themselves. A private preview has no send or publish control anywhere, and viewing a screen starts no job, model call or cost.
- **Status labels are derived.** "Discovery active", "Publishing off", the count beside Needs attention and every reason come from stored state. A figure without a source shows a dash and says why. Unknown is never shown as zero.
- **Design system.** Plain CSS with shared tokens (`src/app/globals.css`), Legiit purple #8A12DC, #101828, Inter served by the app itself, one outline icon set and provider marks from Simple Icons (CC0). Light and dark follow the system. No component library was added.
- **Sign-in returns to the screen that was asked for.** The address is kept in a cookie for the length of the sign-in, and only an address inside this app is followed (`src/web/return-path.ts`).
- **An answer to a form stays in view.** It follows the page while the person scrolls: a confirmation for ten seconds, a refusal until it is dismissed.

**Evidence.** `tests/browser/views.spec.ts` opens every screen at 1440, 1280, 390 and 320 px, in light and dark, and checks that nothing overflows and that the axe accessibility rules pass; it also covers the first visit, old bookmarks, keyboard use, roles and that viewing changes nothing. The earlier browser tests keep their assertions; only where they click changed.

**Trigger to revisit.** A task Chris cannot finish on a phone, or a screen that needs explaining.

**Checked with production's own records (2026-12-23).** After the first release of the redesign, every screen of the build was opened on phone and desktop against a private local copy of production's work records (no people, no secrets, read-only at production). All answered, none was wider than its screen, and none logged an error. Real records showed what test data had hidden, and these were corrected: page code shown as a quote, 67 openings in one endless list, sources with the same name, defect names in developer words, real defects pushed out of the ticket list by new services that only wait for a page check, an estimate shown beside the provider's own figure for the same calls, a quote cut through a line, and a broken chart caption on a phone.

## D-069 Every marketing integration is set up on the dashboard (2026-12-23)

**Why.** Connecting an account needed values in Vercel (`OV_OAUTH_*`, `OV_OAUTH_META_CONFIG_ID`, `OV_ALERT_URL`, `OV_HOST_*`, `OV_EVENT_ORIGINS` and others). Chris asked that setup and management of every marketing integration happen on the dashboard alone, and authorized the backend change.

**Decision.**

1. **One store, extended.** Secrets go to the existing Supabase vault through the existing `src/connections/secret-store.ts`. The dashboard's database role can store and delete a secret and can never read one. Values that are not secret (addresses, ids, origins, model lists) go to `ov.integration_settings` (migration 0052). Checks and finished setup steps have a table each.
2. **The dashboard wins, and so does a removal.** A setting recorded on the dashboard replaces the host's value. Removing it leaves a record that says "removed", so an old environment value cannot come back into use. A host value serves only a setting that the dashboard has never recorded. If the database cannot be read, the last records read stay in force; the host's value is not used in their place.
3. **Read where the work happens.** OAuth start, callback, exchange and refresh, account discovery, the scheduler's jobs, publishing, measurement, health checks, recovery and the direct alert all resolve their settings through one overlay (`src/connections/settings.ts`), read again every five seconds and always fresh on the connect routes. No deploy is needed.
4. **Checked before saved.** A key or app secret is tried with the provider first. A refused one is not stored and does not replace a working one. Where a provider offers no way to check, the screen says so instead of claiming success.
5. **Addresses are held to a rule each.** A setting that names a server must be https, public and of the kind that provider uses (an ActiveCampaign address must be ActiveCampaign's, Legiit's own interfaces must be on legiit.com, an alert webhook may be any public https address, is sent one test message when it is entered, and is not kept if the service refuses it). Provider sign-in and token addresses stay in code.
6. **Owner only, and audited.** Application credentials, settings and removals need the owner, in the server action and again in the database. Staff with the operator role still handle Legiit's own connections and grants as before. The audit log names what changed and never holds the value.
7. **One description per integration.** `src/connections/integrations.ts` holds what each of them enables, needs, costs and restricts, its setup steps and links. The setup screens and `docs/OWNER-CONNECTIONS.md` are both made from it. The nine statuses are derived from stored state (`src/web/dashboard/integrations.ts`).
8. **Models.** The AI screen shows the certified routes, what each model handles, fallbacks, usage, cost and failures. Changing the candidates there writes the same records the qualification gate already reads: a new model still has to pass before it handles anything live. Nothing about the current model configuration changed with this work.
9. **Connecting is still not permission.** A connected account with no grant can do nothing. Reviews, purchase approvals and the ban on recruiting sellers are untouched.

**What stays with the host.** Database addresses and passwords, the scheduler and recovery secrets, the state-signing key, the sign-in system, the deploy target, the media bucket and the public address. They are infrastructure, not integrations.

**Evidence.** `tests/db/integration-settings.test.ts` (from nothing to connected, a refused key, replacement, persistence across a restart, renewal by a background job, removal with the old host value still present, roles, audit without values), `tests/unit/connections/integrations.test.ts`, `tests/browser/integrations.spec.ts` (the X setup in a real browser, on phone and desktop: a wrong secret explained, corrected, a cancelled sign-in resumed, connected, still unable to publish). All of it runs against stand-in providers. No real provider was contacted, so no real connection is claimed.

**Known limits.** Setup steps were read from the providers' own documentation, except where a provider's pages could not be read automatically (Reddit). Provider consoles rename things; each step links to the official page. LinkedIn, TikTok, Pinterest and the ads platforms decide for themselves whether to approve an app.

**Trigger to revisit.** A provider that needs a value no screen asks for, or a console that no longer matches its steps.

## D-070 A writer is given the reader, and an editor can turn a piece down (2026-12-25)

**Why.** Chris: "The marketing copy is frequently generic AI garbage." The pipeline was read end to end. The writer received an angle of one sentence and a list of facts. What the customer had said, who they were and what they wanted were dropped at the brief. The only review was the factual and policy check, which passed nine out of nine production drafts with a score of 1.

**Decision.**

1. **The brief carries the research.** The strategist now writes a creative brief with every piece (`CreativeBrief` in `src/roles/specs.ts`): who is reading, the problem they have, their own words copied from the evidence, their motivation and objections, how Legiit helps and what sets the offer apart (both from verified facts, by id), the next step, why this channel and form, one approach, one idea, a register and how hard the piece sells. The evidence handed to the strategist keeps the quote, the speaker, what they want and the kind of signal.
2. **One voice, four influences, chosen per piece.** `src/roles/voice.ts` holds the brand voice and the working rules taken from Ogilvy (research, one promise, facts in place of adjectives), Bernbach (one idea, honesty, understatement), Wendy's (one consistent character, humour that defends a product truth) and Semrush (the insider's truth first). The strategist picks one approach for a piece (`proof`, `concept`, `personality`, `insider`, `teach`, `plain`); nothing combines all four. `docs/VOICE.md` is the readable version.
3. **Wording nobody should publish is found in code.** Stock filler and requests for engagement are defects with the exact phrase (`src/core/editorial.ts`), so the writer is asked to fix that line and the result never depends on a model noticing it.
4. **An editor reads the piece in its own context.** A new role and capability, `editorial`, scores six things (interesting, relevant, commercially intelligent, credible, distinctive, right for the reader and place), applies the swap test (would it work as well under a competitor's name) and says publish, revise or reject, with the problems and a fix for each.
5. **Code decides from the editor's answer.** A "publish" stands only when every score is at least 0.6, the mean at least 0.7, and a piece that sells passes the swap test. A "reject" always stands and ends the piece with the editor's reason on its record. Everything else goes back to the writer with the problems. The bar is a starting assumption (`EDITOR_BAR`).
6. **Safety is not the editor's.** The reviewer (facts, claims, policy) and the seller-rule classifier run as before, on Sol or Opus only, after the last rewrite. The editor sees a piece only after it has passed them, and its verdict cannot lift a block. The editor's certificate is a writer's certificate at dispatch (`src/engine/clearance.ts`): clearing a message stays with `classify` and `review`.

**Evidence.** `tests/unit/core/editorial.test.ts` (the wording found in code, the bar, the swap test, a rejection that always stands), `tests/db/editor.test.ts` (the evidence and the whole brief reach the strategist and the writer; a piece sent back with named problems; weak work turned down entirely; a "publish" below the bar sent back by code; a piece the review failed never reaches the editor), and the gate's `editorial` cases. One real opportunity was taken through the new brief, writer and editor on Fable 5.2 on 2026-12-25 (D-071): the earlier production draft for it was a request for replies with a link to the whole marketplace; the new one argues a position in the reader's own terms and ends on the specific service.

**Known limits.** The bar and the six scores are judgement written down, not measured against results: no piece has been published yet. The editor reads one piece at a time and does not compare it with earlier pieces.

**Trigger to revisit.** Published results by approach and register (the learning records keep both), or an editor that passes pieces Chris turns down (D-075 records those).

## D-071 Fable 5.2 for strategy, campaigns, copy and editorial judgement; quality before cost for those roles (2026-12-25)

**Why.** Chris: "Make Fable 5.2 the preferred production model" for the virtual CMO, strategy, campaigns, creative direction, copy, editorial judgement and strategic answers in Ask Overvoid, "provided it passes the applicable safety, factual and functional requirements. A cheaper model passing minimum requirements must not automatically displace Fable from these responsibilities." Selection had been by lowest expected cost per usable answer for every role.

**Decision.**

1. **Which roles.** `prefer: "quality"` on the strategist, the marketing lead (`cmo`), the campaign planner, the copywriter, the reply writer and the editor. For these, the first qualified model in the owner's list for the capability is used. Every other role (reading, sorting, checking, formatting, analysis) keeps selection by cost among qualified models.
2. **The lists.** `strategy`, `write` and `editorial` name `anthropic/claude-fable-5.2` first and `openai/gpt-6.2-sol` second. Sol is the fallback because it holds production certificates for writing at both tiers; Gemini Flash holds only the routine tier and Haiku none. `default`, `classify` and `review` are unchanged: only Sol and Opus classify recruitment or review facts and policy. Ask Overvoid runs on Fable (`OV_CMO_MODEL`).
3. **Fable still has to pass.** A model handles live work for a capability only under a certificate from the private gate on these exact instructions. Changed instructions put every model for that capability back through it. Nothing was waived.
4. **A fallback is for availability, never for a verdict.** The second model takes a task when the first holds no certificate for it or the provider does not answer (timeout, rate limit, server fault). A refusal, a failed check or a missing approval is never retried on another model. Each run records the basis of the choice, the preferred model, what the fallback stood in for and why; the AI screen shows it.
5. **Reasoning by task, measured.** On 2026-12-25 one real production opportunity (a Shopify merchant asking how to speed up a store without losing features) was taken through the roles on Fable through the gateway:

   | Call | Reasoning level | Output tokens | Charge |
   |---|---|---|---|
   | Brief (strategist) | low | 975 | $0.070 |
   | Brief (strategist) | medium | 955 | $0.069 |
   | LinkedIn post (copywriter) | none sent | 1,616 | $0.105 |
   | LinkedIn post (copywriter) | low | 450 | $0.058 |
   | LinkedIn post (copywriter) | medium | 498 | $0.060 |
   | LinkedIn post (copywriter) | high | 2,197 | $0.128 |
   | Editor's reading | medium | 1,019 | $0.078 |
   | Editor's reading | high | 1,946 | $0.115 |

   Low and medium cost the same, high about twice as much, and sending no level cost nearly as much as high. The editor passed the piece written at the lower level. So `src/roles/effort.ts` asks for medium on one piece of work, high on the strategy, a campaign plan and direct-offer sales copy, and the level above only on a strategy or campaign weighed over twelve or more pieces of evidence. The SDK's unbounded level is not used.
6. **Instructions are cached.** About four fifths of the input of each call is the role's instructions, the same every time. With the gateway's `caching: "auto"` the second writer call cost $0.043 against $0.058 uncached, on a different brief. It is on for every live model call (`src/runtime/production.ts`).
7. **No second credential.** Fable is reached through the existing AI Gateway identity. Cost recording, the low-balance warning and the rates file (`config/cost-rates.json`, Fable at $8 and $40 per million tokens, read 2026-12-25) work as before.

**Evidence.** `tests/db/model-selection.test.ts` (quality-first choice, fallback only on availability, the reason recorded, reasoning levels), `tests/unit/roles/effort.test.ts`, `tests/unit/roles/model-selection.test.ts`. The table above is from recorded gateway charges.

**Known limits.** The comparison is one opportunity, not a sample: it sets a starting rule, and the run records (level, tokens, charge, outcome) are the evidence to change it. The level above high has not been measured. Qualification costs money each time instructions change: about 117 Fable calls for the three capabilities.

**Trigger to revisit.** A class of task that is sent back at its level more often than the next level would cost; a provider price change; Fable failing a gate case that the fallback passes.

## D-072 Who is speaking, and what they want (2026-12-25)

**Why.** Chris: "Stop treating vaguely relevant discussions as genuine buyer opportunities." Of nine production drafts, one came from an employment advertisement, one from a third party's partner programme and one from a remark about naming a service.

**Decision.** The reader of a source now records, for every finding, who is speaking, what they want and one kind of signal: a buying request, a problem, a question, a job post, a vendor's promotion, partner recruitment, a partnership opening, a discussion, research, Legiit's own claim, or other (`SIGNALS` in `src/roles/specs.ts`). Only the first three are demand (`DEMAND_SIGNALS`, `src/families/qualify.ts`). A buyer opportunity needs a demand signal from a prospective customer, a need that is current, and a Legiit product or listed service that answers it. Everything else is kept as research for the strategy and never becomes a post by itself. The gate's extraction cases gained a real buyer beside a job advertisement, a provider's pitch and a partner programme.

**Evidence.** `tests/unit/families/qualify.test.ts`, the `extract` gate cases, `tests/db/campaign-pieces.test.ts`.

**Known limits.** The kind of signal is a model's reading of one page. It is checked by the gate's cases and by the code rule that an opportunity without a demand signal is not selected, not by a second model.

**Trigger to revisit.** A draft or a campaign built on a finding whose signal was read wrongly.

## D-073 An option to approve every original piece before it is published (2026-12-25)

**Why.** Chris: "Give me a simple option to require individual human approval before ANY original content is published." Original content otherwise runs within standing permissions (owner decision 13).

**Decision.** A third owner-only control, `review_o`, beside reviews A and B. While it is on, every original piece waits in the decisions list for a person, with the exact version, account and target, and is rechecked at dispatch and at retry like every other approval. Migration 0053 turns it on in production and leaves it off elsewhere, because Chris also wrote "Do not enable automatic publishing during this assignment." Only the owner can change it (Settings, Reviews and pauses). Turning it off releases nothing already waiting; turning it on covers every unsent original piece at once. Reviews A and B, rule C and purchase approvals are unchanged and independent of it.

**Evidence.** `tests/owner-decisions/approve-before-publishing.test.ts`, `tests/db/dashboard.test.ts`.

**Known limits.** No account has a publishing permission in production, so nothing has yet waited under this control there.

**Trigger to revisit.** Chris's own decision.

## D-074 A campaign's pieces are written in their own form; one person's thread is not a post (2026-12-25)

**Why.** Chris: "Stop defaulting to X posts. The appropriate marketing response might be an article, campaign, email, demonstration, comparison page, partnership, outreach proposal, website improvement, human assignment, additional research or no action." Every production draft was an X post, whatever it answered.

**Decision.**

1. **Forms Overvoid can write itself** are listed once, each with the operation that carries it (`src/families/campaign-forms.ts`): an article on the blog, a landing page on the Overvoid site, an email to the list, a LinkedIn post, an X post, a forum topic. A campaign names one of these for each piece, or names work for a person (a team task) for anything else.
2. **A campaign is a proposal until a person approves it.** Its pieces are written as private drafts in their own form, outside the daily limit on drafts, and can never be sent. Approval lets them be planned on an account that may publish, where every review and approval still applies. Declining or closing a campaign retires its pieces with the reason.
3. **One person's request on somebody else's site** is kept as evidence. Overvoid cannot answer there without a reply permission, and a broadcast post about one stranger's thread is not a useful answer. The strategy reads it with the rest.
4. **"Not ready" says what is missing.** A decision that waits records the operations the work would need and whether a verified destination is missing, so the dashboard can name the account, the permission and what it unlocks.
5. **Private drafts are not written for Facebook or Threads.** Chris: "Do not touch Meta, Facebook, Instagram or Threads." A channel Legiit already has an account on comes first.

**Evidence.** `tests/db/campaign-pieces.test.ts`, `tests/db/previews.test.ts`.

**Known limits.** The single-thread rule applies where no account may publish (private drafts). With a granted social account the social families plan as before; approve-before-publishing (D-073) is on in production and the editor can reject a weak piece. A private draft is stored as kind `original` whatever its form, because the database allows a private draft no other kind; on an account an email is planned as a newsletter.

**Trigger to revisit.** A form a campaign keeps asking for that Overvoid cannot write.

## D-075 A person's verdict on a piece (2026-12-25)

**Why.** Chris: "Allow me to approve proposed work, reject it, edit it, request rewrites, suggest alternative angles and explain what I dislike."

**Decision.** One job class, `rework`, takes a person's verdict on a piece: approve, reject, rewrite, another angle, or the person's own wording (`src/engine/pipeline/rework.ts`). Every verdict is kept on the piece with who gave it and when.

- **Rewrite and another angle** make a new version beside the earlier ones. The note goes to the strategist and the writer as what a person asked for; approvals and rejections are not fed to the writer.
- **A person's own wording** is kept exactly. No model rewrites it and the editor does not judge it. It still passes every check in code, the reviewer and the seller-rule classifier, and is blocked like any other text that fails them.
- **Reject** ends a private draft with the reason. A turned-down piece can be asked for again.
- **Never reopened:** a piece the seller rule ended, and a piece whose evidence was read again and no longer stands.
- **Only private drafts are rewritten or ended here.** Work waiting for one of the existing approvals keeps its own approve and decline decisions; the text somebody approved is never changed under them.
- **Preference is not performance.** A verdict is recorded as a person's preference. The learning records built from published results are separate and are not changed by it.

**Evidence.** `tests/db/rework.test.ts`.

**Known limits.** Rewriting work that is already waiting for a decision is not built: in production every piece is a private draft, because no account may publish.

**Trigger to revisit.** The first granted publishing account.

## D-076 What was kept before is read again for who is speaking; the lead's checks; room for a careful answer (2026-12-25)

**Why.** Chris: "Reevaluate existing opportunities when dependencies change. Never automatically release outdated work without rechecking its relevance, quality and permissions." And: "review the existing seven private drafts as examples of the current writing quality. Demonstrate improved alternatives or explain why the underlying opportunity should have been rejected."

**What production held (read-only, 2026-12-25).** No stored finding says who is speaking: every one was read before D-072. Of the private drafts, one rests on an employer's hiring post, and one on "Demand from US seen in 21 findings across 6 sources", whose representative passage was another company's partner programme. A cheap dry run of the new strategy and editorial cases (Haiku 5.5, $0.07) also showed two checks that failed correct answers, and answers thrown away for running a few characters over a field's limit.

**Decision.**

1. **Evidence rule 5: who is speaking** (`src/families/evidence.ts`, `src/engine/pipeline/evidence-recheck.ts`). Every finding kept from a public page is read again once by the existing re-evaluation job (D-067). Code judges it first, with no model, exactly as before. Where code lets a passage stand and the finding does not yet say who is speaking, the reader (the `extractor` role, on the economical model that already reads pages) is asked once for that page. A job advertisement, a provider's own pitch or a partner programme is withdrawn with that reason; so is a passage in which the reader finds no statement of a customer's own. A request that stands now records its kind of signal, who is speaking and what they want. The reader is never asked about a passage code has already turned down.
2. **A draft written from the earlier reading is ended, and the opportunity is planned again** (`rebuild`). The private draft is retired with the reason ("evidence read again: this draft was written from an earlier reading of its source…"), stays on record, and what comes next is what the current rules make of the opportunity: a new draft written by the current pipeline, or the stated reason there is none (one person's thread is evidence, not a post: D-074). Nothing already sent is touched and nothing is deleted.
3. **With no qualified reader the page waits.** Straight after a release that requalifies `extract`, pages that need the reader are held: nothing is withdrawn, nothing made from them is written or sent, and the existing hourly schedule tries again. Pages that code alone settles are not held up by this.
4. **Demand from a country counts buyers only** (`INTERNATIONAL_SIGNALS` in `src/families/sources.ts`). A buyer's own need, or search demand measured for the country, counts. A page that merely comes from the country does not. The passage shown is a buyer's. Counts made under an earlier rule are withdrawn when the re-reading is complete, with the open opportunities resting on them, and the country is counted again from what stands (`recount`).
5. **The lead's and the planner's checks** (`src/roles/specs.ts`).
   - *Figures.* A figure may appear only as it is written somewhere in what the role was given, or as a count of the evidence (in all, per product, per kind). The first version compared against a hand-picked list and failed an answer for repeating a date printed on the evidence. The roles are told not to count, total, average or estimate.
   - *Recruitment.* The pattern check covers everything that becomes work: kept themes, research questions, campaigns, needs, and a plan's assets and tasks. It no longer covers the summary and dropped themes, which exist to say what is not being done and must be able to name recruitment that was turned down. Nothing that becomes work can come from them: the seller rule's own gates still run on every opportunity, work order and piece (owner decisions 9 to 11).
6. **Room, and time.** Long fields of the strategist, the lead, the planner and the editor have about half as much room again, and each role is told to write tight because an answer that overruns a field is discarded whole (and, for a quality-first role, handed to the fallback model). Time limits: lead and planner 300 seconds, writer 180, strategist, editor and responder 120, so an answer that thinks first is not treated as a model that did not answer. A job's lease is 600 seconds, so one such call per job run.

**Cost.** The re-reading asks the reader about roughly fifty pages once, at about $0.0003 a page on the economical model. Replacement drafts are written only where the current rules still want one.

**Evidence.** `tests/db/evidence-recheck.test.ts` (both cases), `tests/families/21-international.test.ts`, `tests/unit/roles/strategy-checks.test.ts`. Second dry run on Haiku 5.5 after the changes: the lead's and the planner's cases passed; the remaining failures were that model's own on existing strategist cases.

**Known limits.** `readingOf` matches a kept passage to the reader's new reading by its text; a passage the reader words very differently is treated as no longer found and is withdrawn, which errs toward not acting. Limits and time limits are not part of a role's version, so changing them requalifies nothing.

**Trigger to revisit.** A withdrawal a person disagrees with on the Opportunities screen; a quality-first role recorded as escalated for `schema_invalid`.

## D-077 The first choice is qualified first, and qualification stops short of the credit that running work needs (2026-12-25)

**Why.** Chris: "Make Fable 5.2 the preferred production model", "Preserve appropriate qualified fallback behavior if Fable becomes unavailable", "Use existing successful qualification evidence where it remains valid", "Quality over cost does not mean unlimited spending", "Do not purchase additional credits". And for every blocker: "Exactly what is missing… Precisely how to resolve it… What Overvoid can accomplish in the meantime."

**What was found (2026-12-25).** The gate compared every configured candidate of a capability before it certified any of them: all development runs, then all held-out runs, then one commit. With Fable 5.2 first and GPT-6.2 Sol as its fallback, Fable's work could not start until Sol had also been tested, and reading (four candidates) could not resume until the slowest of the four had finished. The provider's prepaid credit stood at $9.18, less than qualifying both models for strategy, writing and editing is estimated to cost. Nothing stopped a qualification from spending the last of it, which would also have stopped discovery and Ask Overvoid until credit was added, with certificates issued for nothing (a capability's certificates were committed only at the end).

**Decision** (`src/gate/runner.ts`).

1. **The owner's first choice runs both sets before any other candidate is asked, and is certified the moment it has passed both** (`commitFirst`). Its role versions, certificates and recorded choice are written then, so its work starts while the others are compared. The attempt stays one attempt: the remaining candidates are tested in it, and at the end the first choice's certificates are the ones already issued. No model is asked the same question twice.
2. **Once the first choice holds its certificate the instructions are fixed for the rest of the attempt.** A later candidate's development defect adds no repair note: it earns what it earns under the instructions the first choice passed with. Before that point repair works as it did (the first choice's own defects are repaired and it is asked again). A note written for a fallback can therefore never undo the first choice's certificate or change the instructions it was qualified under.
3. **A capability with no certified model goes first** (`runGate`). Every capability gets its first choice qualified before any capability's remaining candidates are compared. After a release that changes instructions this brings each kind of work back into use as early as possible, and spends first on what the owner ranked first.
4. **The gate stops short of the credit that work in live use needs** (`creditReader`, `needsCredit`). Before each question it compares the provider's balance (read at most once a minute) with a reserve: what live work was charged over the last seven days, carried over the lead time of the low-balance warning (`alerts.low_balance_runway_hours`, 72 hours). At or under the reserve it asks nothing more and opens one exception, `model_gate_needs_credit`, which says what is being qualified, how many answers are in, what they cost, the estimate for the rest where one can be made from this attempt's own charges, how much is left and how much of that is kept. It closes by itself when the gate can ask again. Finished answers are kept; the attempt resumes where it stopped.

**What this is not.** It is not an operating budget, a cap or an approval (owner decision 26): with credit available nothing is limited, and live work is never held back by it. It only orders what the gate spends on, and keeps a qualification, which earns nothing until it finishes, from taking the credit that work already qualified is running on. No new operating choice is introduced: the reserve is measured spend over a lead time that is already recorded with its basis. Overvoid still never buys credit or changes a plan.

**Unknowns, labelled.** Where the provider has no balance endpoint, a reading fails, or no lead time is recorded, nothing is known and the gate asks as before; an out-of-credit answer is then handled as before (the attempt pauses, nothing is lost). The estimate of what the rest will cost is given only when every remaining candidate has answers of its own in this attempt to measure from; otherwise the exception gives what has been spent and how far it got, and no figure.

**Effect on what is certified.** A candidate after the first that would have passed only with a repair note of its own is no longer certified at the tier that note was for. That is the price of point 2 and it is deliberate: for the strategic and creative roles a fallback that needs different instructions from the preferred model is not a like-for-like fallback.

**Evidence.** `tests/db/model-gate.test.ts`: the first choice is certified and takes live work while the attempt still runs, and is not asked again; a later candidate's defect adds no note and no role version; two capabilities both get their first choice before any second candidate is asked; the credit stop (one exception with the amounts, nothing asked while short, same attempt resumes after a top-up, no question twice); the reserve arithmetic from recorded charges, with qualification runs and charges older than a week left out, and an unreadable balance treated as unknown. The comparison test's order of runs was updated to the new order; every other gate test is unchanged and passes.

**Trigger to revisit.** A fallback that fails to qualify only for want of a repair note (visible in the attempt's record); a reserve that proves too small to keep Ask Overvoid and discovery running between the warning and a top-up.

## D-078 Matomo is the website analytics source; what Overvoid caused is counted apart from Legiit's own traffic (2026-12-25)

**Why.** Chris: "Legiit already has Matomo installed at https://analytics.legiit.com. Use our existing installation and account. Do not create another analytics installation, account or tracking property. Do not install duplicate tracking scripts. Integrate Matomo into the existing analytics and dashboard architecture using its official Reporting API… Ask me early for any necessary credentials through the appropriate secure interface… Clearly distinguish overall existing Legiit traffic, traffic directly attributable to Overvoid, campaign and individual asset performance, available conversions and revenue, unknown or unavailable measurements. Do not attribute existing business activity to Overvoid."

**Decision.**

1. **One read-only adapter on the official Reporting API** (`src/providers/matomo/adapter.ts`, operation `matomo.visits.read`). The host is fixed in code to https://analytics.legiit.com, so a stored token can never be sent anywhere else. Nothing is installed, created or changed in Matomo. The sources read and what was not verified against the real installation are in `docs/ADAPTER-NOTES.md`.
2. **Connected on the dashboard, through the existing vault** (Accounts → Matomo): the owner enters the site ID and a view-only token, checks it, chooses "Use this account" and allows the one read operation. Connecting and allowing stay two decisions (D-069). The token is never returned to the browser.
3. **Primary source without double counting** (migration `0054_matomo.sql`). A new version of `measurement.visit_source_precedence` puts Matomo first. A visit is one ledger row and a day is counted from one source, so GA4 and Clicky stay connected and fill the days Matomo does not cover.
4. **Two figures that are never added together** (`src/web/dashboard/traffic.ts`, Results). *All Legiit traffic* is what Matomo reports for the site. *Visits Overvoid caused* are only visits that arrived on a link Overvoid itself placed (its own marker in the landing address), per campaign and per piece. Goals, ecommerce and revenue are shown where Matomo has them, and existing sales are never credited to Overvoid. What cannot be measured reads "unknown" with the reason, never zero.
5. **Missing tracking becomes developer instructions** (`src/measurement/matomo-gaps.ts`): the marker stripped by an excluded-parameter setting, segments not processed, ecommerce off, no goals, new-or-returning not processed. Each says what to change and how Overvoid will confirm it.
6. **Released early, alone** (production revision `b1aa6f6`, deploy log 13): the Matomo connection was deployed on top of the previous production code with migration 0054 only, so the owner could connect while the rest of this assignment was still being built. The later migrations are applied by name at the next release.
7. **A refused token is not sent again on a schedule** (`src/engine/refused-credential.ts`). When Matomo answers that the token is wrong or lacks access, the scheduled reads and health probes stop using that credential until a person checks or replaces it; Matomo can lock an address out after repeated failed logins. One exception says what to do.

**Status.** Proven on the emulator and in browser tests only. The first real request is the owner's own "Check" on the Matomo screen; until then Results says Matomo is not connected.

**Evidence.** `tests/unit/providers/matomo.test.ts`, `tests/db/matomo.test.ts`, `tests/db/visits.test.ts`, `tests/db/visit-sources.test.ts`, `tests/browser/matomo.spec.ts`.

**Trigger to revisit.** The first real check (segment support, whether the marker survives the site's tracking, which goals exist); a day on which Matomo and another source disagree by more than their definitions explain.

## D-079 Screens for the strategy, a campaign, which model does what, and who an opportunity comes from (2026-12-25)

**Why.** Chris: "I have no clear understanding of what it is doing, what it is planning, what it needs from me or how it intends to grow Legiit." "Make these campaigns visible within Overvoid through the existing interface and workflows." "Ensure the dashboard accurately reports which models are actually performing each responsibility." "Relevant fallback decisions must be visible in existing model and cost reporting." "Stop treating vaguely relevant discussions as genuine buyer opportunities."

**Decision.**

1. **Strategy** (`/strategy`): the current strategy as a document written from `ov.strategies`: the reading of the market per product, the themes kept and dropped with their evidence, the questions research is working on, the campaigns, what is needed from people, and when and from what it was written. The owner can ask for a fresh one ("Refresh the strategy now", which queues the same job the schedule runs). Nothing on the page is written by the page.
2. **A campaign** (`/strategy/[key]`): eleven sections matching what a proposal must show (research, opportunity, customer, problem and motivation, reasoning, positioning, concept, channels, pieces, measurement, permissions and help needed), each read from the campaign's record and its plan. While it is "ready" the owner approves or declines it there. Approving publishes nothing: pieces of an approved campaign are planned like any other work and stay subject to every approval (D-073, D-074). Declining retires its pieces with the reason.
3. **Which model does what** (Accounts → AI providers and models, and Spending): per responsibility, the model preferred, the model that actually answered in the period (from `served_model_id` of recorded runs), how many answers, their recorded cost, every fallback with its reason, and "being qualified" where no model may do the work yet. The figures are recorded charges; where a run has no recorded charge the cell says so.
4. **Opportunities are grouped by who is speaking** (`src/app/_lib/opportunity-words.ts`): a buyer's own need, an older or closed need, something that is not demand (a job advertisement, a provider's pitch, a partner programme, general discussion), and research still to be read. The badge "Buyer request" is used only for a current need stated by a buyer.

**Evidence.** `tests/db/model-reporting.test.ts`, `tests/db/strategy-write.test.ts`, `tests/db/opportunity-groups.test.ts`, `tests/browser/strategy.spec.ts`.

**Trigger to revisit.** A screen that states something its record does not; a responsibility whose "actually answered" model differs from the preferred one with no fallback reason recorded.

## D-080 Teaching on the screen: answer a draft, save examples, state preferences (2026-12-25)

**Why.** Chris: "Allow me to approve proposed work, reject it, edit it, request rewrites, suggest alternative angles and explain what I dislike… Allow me to save examples of excellent and unacceptable marketing. Distinguish editorial preferences from demonstrated commercial performance. Preserve permanent learning and historical evidence."

**Decision** (the engine side is D-075; this is what a person sees).

1. **On every private draft** (`src/app/_ui/teach-answer.tsx`): "I like this as written", "Ask for a rewrite" with what to change, "Try another angle", "Edit the text" with the person's own wording, and "Reject" with what is wrong. Each answer is recorded with who gave it, queues one `rework` job, and the page then tells the story of the piece: what was asked and what was written next. A private draft stays unsendable whatever is answered (D-055, migration 0049); the button says "I like this as written" and not "Approve" so that nobody reads it as permission to publish.
2. **Examples and preferences** (Learning → "What you taught Overvoid"): a piece saved as an example of good or unacceptable work, and plain statements of preference, are stored as editorial instructions (`ov.shared_instructions`, scope `editorial`) and given to the writer and the editor. Each can be switched off and is never deleted.
3. **Kept apart from results.** Editorial preferences are shown under their own heading and never enter the commercial learning records: a lesson still needs verified outcomes (D-047, D-050). The screens say which is which.
4. **Never a way round the rules.** A preference or an edit that words recruitment of sellers is refused when it is entered, and the seller rule's gates run on every rewritten piece as on any other.

**Evidence.** `tests/db/teach.test.ts`, `tests/db/rework.test.ts`, `tests/browser/teach.spec.ts`.

**Trigger to revisit.** A preference that the writer demonstrably ignores in later pieces; a person who needs to answer a piece that is not a private draft.

## D-081 The model check asks several questions at once, and counts what a balance reading does not show yet (2026-12-25)

**Why.** Chris: "I do not want another six-hour model evaluation exercise… Target approximately 20 minutes for the ADDITIONAL model evaluation work. This is not permission to bypass required safety tests." The gate asked its questions one after another, inside five-minute slices that the scheduler starts. Production's last qualification (2026-12-22) recorded 393 answers of 5.5 seconds each on average and was busy for 36 minutes of that hour. An answer from the model now preferred for strategy and copy takes one to three minutes at the reasoning effort those roles use. Its three kinds of work come to about 120 questions (every case three times, on the development set and on the held-out set), which is roughly three hours of answering and about five hours of elapsed time at that duty cycle. Nothing in the safety requirement asks for the questions to be put one at a time.

**Decision.**

1. **Several questions of one run are in flight together** (`executeRun` in `src/gate/runner.ts`). How many is a recorded operating choice, `gate.concurrent_questions`, seeded at 6 with its basis (owner decision 20: no value without a recorded basis). The cases, the three repeats, the scoring, the held-out set that repair never reads and the certificates are unchanged: only the waiting is shared.
2. **The order keeps what the order protected.** Routine cases are asked first and whole, so a model that fails a demanding case can still be certified for routine work. Within a tier every case is asked once before any is asked again, so a case that fails on its first answer is not paid for three times, and the slowest questions of a run are in flight together.
3. **Every answer is stored when it arrives.** A slice that runs out of time, a provider that stops answering, or credit that runs short stops new questions; the ones in flight finish and are kept; the next slice asks only what has no answer. No question is asked twice. A held-out run still ends at its first failed case.
4. **The credit check counts what the balance does not show yet.** The provider's balance is read at most once a minute, so with several questions in flight a reading can be several answers behind. Each question asked since the reading is counted at the dearest answer this model has given in this attempt, and a new question is asked only while the balance, less the reserve for running work (D-077) and less those unseen answers, still leaves room for one more. Until a model's first answer has been charged its price is unknown and counts as nothing, so at most one round of questions is asked blind.
5. **The credit blocker names the work in the dashboard's words** ("writing", "strategy and campaigns", "editorial judgement") and says what waits and what keeps working.

**Not done.** The slices still start on the scheduler's pulse, so a run that needs two slices waits for the next pulse in between. Shortening that would mean a job that restarts itself, which the engine does not have and this assignment does not need.

**What it means for this release.** The first choice for strategy should be qualified within two or three pulses of the deploy instead of about an hour and a half, and all three of its kinds of work in under an hour where the credit allows. That is still more than twenty minutes: each answer takes a minute or more, every question is asked three times, and the questions are the safety requirement itself.

**Evidence.** `tests/db/model-gate.test.ts`: the comparison of candidates gives the same verdicts one question at a time and at the recorded number; never more in flight than the recorded number, every answer stored once; a slice that runs out of time keeps the answers in flight and the next slice asks the rest; a provider that stops answering with questions in flight pauses the attempt once and keeps the answers that arrived; with a stale balance reading and answers of ten cents each, five questions are asked on $1.00 with $0.40 kept, not six. The suites that drive the gate through the scheduler run at the recorded number (`tests/db/clean-install.test.ts`, `clearance.test.ts`, `model-escalation.test.ts`, `model-selection.test.ts`).

**Trigger to revisit.** A rate-limit answer from the model provider during a gate run (lower the number); a qualification that still takes more than an hour with no rate limiting (raise it, or restart slices without waiting for the pulse).

## D-082 The Overview is a briefing, a blocker says what it waits for, and people get assignments (2026-12-25)

**Why.** Chris: "I have no clear understanding of what it is doing, what it is planning, what it needs from me or how it intends to grow Legiit." An independent review found 307 open opportunities, 250 of them "awaiting integration" and 57 with "no granted channel or verified destination", and he wrote: "I have no idea what that means." And: "I should have been informed immediately about the blog integration."

**What the old screens did.** The Overview counted things. A held opportunity carried one recorded sentence for every cause (`select.ts`: "no granted channel or verified destination"). `src/app/_ui/attention.ts` recommended the first partly set-up integration in the registry's order, whatever waited for it. Nothing told a person what to do, and nothing was written for staff.

**Decision.**

1. **The Overview answers his questions in his order** (`src/web/dashboard/briefing.ts`, `src/app/(app)/page.tsx`): what Overvoid did since his last visit (found, prepared, sent, learned), what it is working on, what comes next, the current strategy, the most valuable recommendations, what is blocked and why, what it needs from him, what it needs from his team, measured results, and each of the 22 marketing activities in one of five states with one line of why (operating, awaiting approval, blocked, preparing work, intentionally off). Every sentence is built from current records. A figure with no source is "not measured" with its reason, never zero. Traffic to Legiit's site and visits through Overvoid's own links are two figures. Technical figures and the chart are folded away at the end.
2. **"Since your last visit" is recorded per person** (migration `0056_briefing.sql`: two columns on `ov.users` and one function the dashboard's role may call for the signed-in person only). There is no migration 0055: the strategy work needed none, and migrations apply in name order, so the gap changes nothing.
3. **A blocker is found the way selection decides** (`src/web/dashboard/blockers.ts`). Selection now records what a held piece needs (`decision.needs`: the operations that would have to be allowed, and whether a verified page is missing). Where that record is missing the model runs the family's own plan again with the missing thing pretended in, so the stated cause is the one that would release the piece. Pieces are grouped by the one thing they wait for, and each group says the seven things he asked for: what Overvoid wants to do, what is missing, why it matters, who can resolve it, how, what that unlocks, and what Overvoid does meanwhile, with the button that resolves it and the pieces behind it. A piece kept as evidence on purpose and a piece of a campaign that waits for a decision are counted apart, never as blocked.
4. **Integrations are recommended by the work that waits for them** (`integrationRanking`). Each waiting piece counts by the score recorded for it and by his product priorities. Nothing is recommended that nothing waits for. Bluesky and Meta's networks are never recommended (`NEVER_RECOMMENDED`), by his instruction.
5. **Nothing is released by resolving a blocker.** The pipeline reads each held opportunity again by itself and checks relevance, quality and permission before anything is made of it. The team-task job releases nothing either.
6. **Team tasks** (`ov.team_tasks`, `src/engine/pipeline/team-tasks.ts`, the Team tasks screen). An hourly job (cadence recorded as an operating choice) writes one assignment per need, each from a record: the blog publishing interface for Legiit's developers with the handoff; one per permission that real pieces wait for, for the owner; one per kind of problem found on Legiit's own pages, with example pages; and editorial briefs for writers for the prepared blog improvements that search shows reach the most people. At most five briefs are open at once, a labelled starting assumption that each brief states; the rest of the backlog stays prepared and unwritten. Every assignment carries the eight parts he listed (problem, evidence, importance, exact instructions, links, department, expected outcome, completion criteria). A person can copy it for Slack, name who has it and mark it done. Overvoid then checks it where it can (a connection, a permission, a page read again, an article read again) and shows its own finding beside the person's word. Nobody is contacted by Overvoid.
7. **Added when the work came together.**
   - **Matomo is asked for by name** under "What it needs from you" until it is connected, whether or not another analytics source is read (`src/app/_ui/attention.ts`).
   - **Tracking gaps are assignments.** Each gap in the Matomo Legiit already runs (`src/measurement/matomo-gaps.ts`) is one task for a developer with the gap's own steps. Marked done, it waits for a newer reading of Matomo; it closes as checked once the reading shows the fix.
   - **A model test that stopped for credit is one blocker** (`src/web/dashboard/work-blockers.ts`), for every kind of work that waits for the same credit, in the same seven parts, shown first under "Blocked, and why" and asked of the owner once. Only he adds credit (owner decision 26); the screen says so and offers no button that buys anything. The sentence the model check records and the reading of it are one module (`src/gate/credit-words.ts`, `describeCreditStop` and `readCreditStop`), so the card is written from the recorded figures: what is left and what is kept back, how far each test got, and a whole-dollar figure to add. A model that has not answered yet has no measured price: its test is counted as not estimated and the figure is then given as "at least", never guessed. A record the reader does not recognise is shown as it was written.
   - **Work that waits for a tested model is told once, with its reason** (`modelWaits` in `src/web/dashboard/work-blockers.ts`). After a release that changes the instructions for a kind of work, its models are tested again and that work waits. Production, dispatch, discovery and the strategy job each record that wait before the reason can be known, in technical words and with a fix ("add a stronger model") that misleads while the chosen model's test is only running or waits for credit. The briefing now takes the reason from the model check's own records. The credit blocker tells it when the test stopped for credit. A line "Testing" under "Working on now" tells it while the models are being tested, with the number of answers in and the words "Nothing is needed from you". The model check's own problem tells it when the test ended in one. While the reason is known, the raw record is not asked of the owner on the Overview, and under Needs attention it carries what is true now in place of the fix it was written with. Nothing is claimed about a kind of work with no model chosen, or one whose wait has no stated reason: its record is shown as written. The lines "Reading" and "Writing" say that work waits, and for what, instead of counting it as under way.
   - **That record no longer outlives its cause.** When a model passes its test, the model check closes the record that work waited for one (`resolveModelWaits`, `src/engine/exceptions.ts`). Work that still cannot go on records it again at its next attempt, with what is missing then. Before this, production's and dispatch's record of such a wait was never closed.

**Not done.** Handing a task to a person notifies nobody: Overvoid contacts no employee (his instruction for this assignment). Tasks only a person can judge end when they are marked done. Tickets other jobs file once per page and problem are reopened by the team-task job when the problem returns on the page; other ticket kinds are not reopened (recorded as an unrelated issue).

**Evidence.** `tests/db/blockers.test.ts`, `integration-ranking.test.ts`, `team-tasks.test.ts`, `team-write.test.ts`, `briefing.test.ts`, `work-blockers.test.ts`, `tests/unit/gate/credit-words.test.ts` (the record reads back exactly, for every amount that can be unknown), `model-gate.test.ts` (a stop with the first choice part-way and its fallback not yet asked; what is being tested while a real test runs, and the waiting record closed by its pass), `work-blockers.test.ts` again for the reasons a wait is told by, read through the dashboard's own database role; `tests/browser/briefing.spec.ts` on phone and desktop (the sections from seeded records, a blocker's seven parts, copy for Slack, hand over, mark done and the check that follows, the credit blocker, the work still being tested and the waiting record under Needs attention, fit from 320 to 1440 pixels in light and dark).

**Trigger to revisit.** A record of how many briefs Legiit's writers finish in a week (replaces the five-at-once assumption). A blocker whose stated cause did not release its pieces when resolved.

## D-083 A piece pays for nothing it cannot finish, and strategy work goes before further model tests (2026-12-25)

**Why.** Chris: "Preserve existing cost monitoring, operating budgets and spending controls. Quality over cost does not mean unlimited spending." And: "Do not purchase additional credits, change billing plans or exceed existing authorized budgets." This release changes the instructions for reading, strategy and writing and adds editorial judgement, so those four kinds of work are tested again in production, on a prepaid balance (about $9 at release) that does not cover every test (about $20 in all). Reading the code before the deploy with that balance in mind showed two ways the credit would have been spent on nothing.

**What the code did.**

1. **A piece paid for its brief again and again.** A piece is made in steps: its brief (the strategist), its text (the writer), the review, the editor. With the strategist's model tested and the writer's not, a piece paid for its brief, stopped at the writer, waited four pulses, and paid for the brief again, for as long as the writer's test waited for credit. Every waiting piece did this, and nothing was ever written from those briefs.
2. **The model check took the credit the strategy needed.** The check went from the strategy test straight to the writing test, which the balance cannot finish, and would have spent the balance down to the reserve within minutes. The strategy run and the plan of each campaign, one model call each and the work this release is for, would still have been waiting for their next pulse. A strategy call that fails stores nothing and is not repeated for days.

**Decision.**

1. **A piece asks no model until every kind of model work it passes through has a tested model** (`rolesAhead` in `src/engine/pipeline/produce.ts`, `refusalBeforeCall` in `src/roles/harness.ts`). The roles are read from the piece itself: a reply (the responder, and the writer when an item was requested), a follow-up to an approved speaking pitch (written in code: review and the seller-rule reading only), a piece in a person's own wording (no writer, no editor), a British-spelling locale (the localiser), a piece with an image (the designer). The check asks the same question the call itself would ask, without calling anything, and a piece that would stop waits whole: same record, same four-pulse wait, no charge.
2. **A harder task is paid for once, not at every retry.** Whether a task counts as harder is known only once its input exists (for the writer: once the brief exists). A piece refused at the harder level records the role and the level on itself (`meta.modelWait`), and from then on asks about that level before paying for anything.
3. **Work that waited for a tested model is taken up when one passes** (`wakeModelWaits` in `src/engine/jobs.ts`): at the next pulse, not when its own timer runs out up to four pulses later. A job that still has no model for its work asks nothing (decision 1) and waits again.
4. **Strategy work goes before further model tests** (`src/engine/pipeline/strategy-first.ts`, `workFirst` in `src/gate/runner.ts`). While a strategy run, or the planning of a campaign that has no plan yet, is running or due, the model check neither begins nor continues a test. Its answers so far are kept, and it looks again at its next scheduled check. A test is a long job with no deadline that can stop at any question; the strategy asks once.
5. **A test is never held for nothing.** Nothing is held while the strategy work cannot run: the marketing lead, the campaign planner or the reader of their evidence has no tested model, so those first tests always go ahead. A job the scheduler would not take now is not waited for (a paused scope, an isolated job class, a job that set its own later time for want of a tested model). A strategy run that waits for earlier findings to be read again is waited for only while that reading is under way, not between its hourly tries at pages that did not load. One that waits for research already found (D-085) is waited for only while the buyers' reader is working through it. A campaign that is planned, declined or being closed holds nothing.
   One job that set its own later time is waited for all the same: one that waits for the model provider itself, which refused the account (as when its credit has run out) or could not be reached. What it waits for is what a test would use. While the provider takes no call a test could not run either, and when credit comes back the job asks at its next look, a few pulses later; without the hold a test could begin in between and spend the new credit first. The known price: if the provider keeps refusing the account for the strategy's work alone, the tests of other work wait with it until the owner puts the provider right. The wait's own record says what is wrong and what to do.
6. **No amount is reserved and no number is introduced.** The hold ends when the job has run, whatever came of it. The credit stop of D-077 and D-081 is unchanged and still keeps the reserve for running work.

**What it means for this release.** With the balance at release: reading and strategy are tested first (about $5), the strategy and its campaign plans are written, and only then does the writing test start. It stops for credit, and the Overview says so in one blocker with its figures. Until writing and editorial judgement have passed, no new draft is written, and a waiting piece costs nothing.

**Not done.** The first refusal at the harder level still costs the steps before it once. The dashboard says "being tested" for a test that is waiting its turn behind the strategy; the wait is at most one check interval after the strategy work has run.

**Evidence.** `tests/db/produce-model-ready.test.ts`: with the writer untested, twelve pulses make no model call and store no run, and the piece is written once writing and editorial judgement are both tested; with the writer tested for ordinary tasks only, sixteen pulses pay for one brief per piece, not one per retry; with everything tested nothing changes. The same file with the wait disabled fails. `tests/db/model-gate.test.ts` ("strategy work goes before further model tests"): a due strategy run holds a test that has begun and one that has not, asks nothing, keeps the answers, and the test goes on from them afterwards; each case of decision 5, held or not, with the wait for the provider among the held; a waiting job made due by a pass while other deferred jobs are left alone; and the scheduled model check waiting for a strategy job and testing at its next check. With the hold or the wake disabled, those tests fail.

**Trigger to revisit.** A model test that waited more than one check interval with no strategy work running. A piece that made a paid call and then waited for a model. A strategy run that failed for lack of credit while a test was under way.

## D-084 The marketing lead keeps a strategy from the evidence, and the strategy decides work (2026-12-25)

**Why.** Chris: "The virtual CMO must actively direct marketing activities toward growing Legiit. It must maintain a current, evidence-based marketing strategy that determines what work gets performed." "Strategic decisions must materially influence actual work selection, content creation, distribution and prioritization. A generated summary of existing activity is insufficient." "Investigate why Command Center currently receives so little apparent attention." "Do not invent arbitrary quotas, publishing schedules, product allocations or marketing rules."

**What the code did.** The strategist role existed, but only as the writer of one piece's brief. Nothing kept a strategy, so nothing decided which questions to research, which campaign to run or what to ask of people. Each opportunity was judged alone, in the order it was found.

**Why Command Center had so little attention** (read from the code and from production's records, read-only):

1. **It was recognised by the wrong words.** The patterns that mark a finding as Command Center demand looked for an agency's client portal or CRM. Command Center is sold to a business owner who wants to know what to work on next. Owners who said that were filed under the marketplace or under no product.
2. **Its standing research questions asked about the wrong need**, for the same reason, so few findings about it arrived: 9 of about 100 in production.
3. **Facts read on its own site were not counted as its facts** unless the text named the product, so it had two verified facts.
4. **Evidence was read newest first.** The marketplace has one search per service category and Command Center a handful, so the marketplace filled any reading of the evidence.
5. **Overvoid knew two things about it, and neither was what its own page says it does.** The two verified facts were one older example from Legiit's About page (it flags a problem such as weak SEO and is where bought work is managed) and the length of the trial. Its own page (cc.legiit.com, read signed out on 2026-12-25) describes an owner's tool: help deciding what comes next, strategy tools and AI advisors, SEO, GEO and AEO tools for being found on Google and in AI answers, article drafts, briefs, captions and brand guides, a freelancer for the work, tasks and orders in one place, and the price. A strategist or a writer who may state only verified facts had almost nothing to say about the product.
6. **A real request for it was turned away as "not offered".** A finding tagged Command Center whose writer names what they want is held to what the product's pages say it does (`productDoes` in `src/families/service-match.ts`). That list had the older picture, so "a marketing plan" or "what to work on first" got the answer that nothing on the product's pages says it does this, a relevance under the bar every item must clear, and was never taken up.
7. **The owner's directions were stored and shown, and no code that decides work read them.** A direction such as "give Command Center more attention" changed a screen and nothing else. The strategy now reads the directions in force (decision 1).

Scoring did not hold it back. No quota or share is added for it: the fixes are to recognise it, know it, research it and let it be read.

**Decision.**

1. **One strategy is in force at a time, and it is a stored record** (`ov.strategies`; `src/engine/pipeline/strategy.ts`, job class `strategy`). It is written by the marketing lead (role `cmo`, strategy work, the owner's first choice of model for it) from records only: the owner's priorities, each product's verified facts and healthy buyer pages, what prospective buyers said in public, search demand measured on Legiit's own site, results so far, where Overvoid may publish today, the owner's directions and what people taught it (`strategy-inputs.ts`). Evidence takes turns across products, so a product with few findings is still read.
2. **Code decides when a new one is due, not a model** (`strategyDue`): there is none yet; the owner asked; a direction or taught guidance changed; a channel's state changed; enough new buyer statements arrived (`strategy.material_new_evidence`); or the review period passed (`strategy.review_days`) and what it rests on differs. Otherwise the run ends with "unchanged" and asks nothing.
3. **Never a strategy from nothing.** With no verified fact about any product, or no statement from a prospective buyer that stands under the current evidence rule, the run ends with that reason. Only what a person said counts as a buyer statement; a finding Overvoid worked out from its own records does not.
4. **The answer is checked in code before it is stored, and repair only removes** (`strategy-apply.ts`). A theme, a sentence, a figure or an id the answer could not have taken from what it was given is taken out; nothing is written in its place. An answer that leaves nothing coherent, or that touches seller recruitment, is refused and stored nowhere. What every short id stood for is stored beside the strategy, so each claim can be followed back to a record.
5. **A stored strategy sets work in motion** (`applyStrategy`): its research questions join the demand searches (`sources-sync.ts`, under the staff's own filters and never written into the staff's list); what it needs from people becomes assignments in Team Tasks; each campaign it names (at most four) becomes a campaign with one planning job. Selection and the brief of every piece already read the strategy in force (D-070, D-074).
6. **A campaign is planned from its theme's evidence** (`strategy-campaign.ts`, job class `campaign_plan`, role `planner`): the research, the opportunity, the customer and their problem, the reasoning, the positioning against alternatives, the concept, the channels, the pieces (at most six), the measurement, and what it needs from people. Each planned piece enters the ordinary intake as an opportunity that names its campaign and its form, so the seller rule, scoring, the writer, the reviewer and the editor all apply to it. While the campaign is only proposed, its pieces are written as private drafts that cannot be sent. A campaign is ready for a person once every piece is written, turned down or held with a recorded reason. A person approves or declines it; declining retires its unsent pieces.
7. **The strategy is told where Overvoid may publish today** (`src/engine/channel-states.ts`): one line per channel, ready only where a standing permission names the operation and that operation passed its check on that account. It asks for what is missing instead of planning on a closed channel. Bluesky and Meta's networks are reported like any other channel and are never asked for.
8. **These are the most expensive calls Overvoid makes, so a job asks once.** An answer that was refused, failed or came too late ends the job with the reason and a recorded problem, and is not asked for again until the owner asks, a material change arrives or the review period passes.
9. **Not being answered is a wait, not an attempt.** No tested model for the work: the job waits and is taken up when one passes (D-083). The provider did not take the call (an outage, a rate limit, a refused account, as when credit has run out): the job waits and asks again by itself, and no problem is recorded against the evidence or the campaign. A call the provider took and then cut off is different: after thirty seconds with no answer (three times the client's ten-second limit for reaching the provider) a model may have worked on the request and the provider may charge for it, so that call counts as having asked (decision 8) and is not repeated every few pulses with nobody watching. Earlier findings still to be read again under the current evidence rule: a scheduled run waits for the ones not yet tried and is made due when none is left (`strategy-wake.ts`); a page that cannot be loaded is not waited for, and neither is one the reader cannot read: an answer that came too late, in the wrong form or was rejected counts as a try at that page, it is asked for again at the next hours, and after the third try what was kept from it is withdrawn (`evidence-recheck.ts`). Before that, such a page stayed "not yet tried" for good and the first scheduled strategy waited with it. Three such answers in a row stop the reader being asked for the rest of that run, so one bad hour at the provider costs tries on a few pages and never on all of them. The Overview's strategy card says which of these waits it is.
10. **Ask Overvoid reads the stored strategy and campaigns** (`agent/tools/strategy.ts`): what the strategy says, the buyer statements and facts behind it, what it needs from people, where each campaign stands and why a run waits. It reads records; it does not summarise them through a second model call, and it approves nothing.
11. **Command Center is recognised by an owner's own words for the problem** (`src/families/kit.ts`, `search-plan.ts`, `sources.ts`): not knowing what to work on next, doing everything alone, wanting a plan without an agency, too many separate tools. Never by somebody looking for freelance work. Its standing research questions ask what an owner would ask, and a fact read on a product's own site belongs to that product.
12. **What Command Center does is taken from its own page, statement by statement** (`CLAIMS_SEED` in `src/db/bootstrap.ts`, eighteen statements with the page's exact words; `PRODUCT_DOES` in `src/families/service-match.ts`). Each statement keeps to what its one excerpt says and is installed unverified: nothing uses it until production has read the page and found those words, and the daily re-read withdraws it when the page stops showing them (D-061). The list of what the product does gains the needs the page names and loses none of the older ones, so nothing that was taken up before is turned away now. It is still held to the page: a request for payroll software or a phone system is not the product's.

**No number without a recorded basis.** The review period (`strategy.review_days`, 7: the brief asks for a weekly strategy review), the amount of new evidence that brings a strategy forward (`strategy.material_new_evidence`, 10, a labelled assumption with high uncertainty until several early rebuilds have run) and the six-hourly check are operating choices in `src/core/choice-seed.ts`, each with its basis and what would change it. The limits of four campaigns per strategy and six pieces per campaign are limits of the answer's form, not targets: the instructions say to propose none when the evidence shows no opportunity.

**Not done.** A strategy's themes do not reorder opportunities that were scored before it was written; they apply to work selected afterwards. A campaign's measurement is a stated plan until its pieces are published and visits are measured. The first production strategy had not been written when this was recorded: see BUILD_STATUS.md for what production did. Findings filed under Command Center by the older words keep that product; they are few, and the re-reading withdraws the ones that do not stand. The simulated world and the model double still describe Command Center by the older picture, which the wider list still accepts. Product pages are not read for new facts by themselves: a statement is added by a person, or in the installed list, with the page and its words. Each wait of a strategy job counts as an attempt of that job, so after a long wait one unexpected error ends it; a planning job that ends so leaves its campaign unplanned until a new strategy is written. A job cut off by an expired lease does not ask again by itself, on purpose: its call may have been charged. An owner who asks for a strategy while earlier findings are still being read again gets one at once, from what stands at that moment; the scheduled run waits for the reading. The same holds for research that has been found and not read yet (D-085).

**Evidence.** `tests/db/strategy.test.ts`, `tests/db/campaigns.test.ts`, `tests/db/channel-states.test.ts`, `src/engine/pipeline/strategy-apply.test.ts`, `src/engine/pipeline/strategy-inputs.test.ts`, `src/families/command-center.test.ts`: when a strategy is due and when not; nothing from nothing; one call per job; the repairs; needs, research and campaigns set in motion; a campaign from plan to ready, approved and declined; a provider that does not answer, and one that took the call and cut it off; the wait for the re-reading and its wake; Command Center demand recognised and freelance-work requests not. `tests/db/evidence-recheck.test.ts`: a page the reader cannot read is counted as tried, nothing waits for it, and after the last try what was kept from it is withdrawn. `tests/db/product-claims.test.ts`, `tests/db/directory-seed.test.ts`: the statements from Command Center's page are installed unverified, verified from that page and given to the writers. `tests/unit/families/service-match.test.ts`: a request for a marketing plan, a next step, AEO tools or content briefs is the product's, and payroll software is not. `tests/db/model-gate.test.ts`: the strategy work goes before further model tests.

**Trigger to revisit.** A strategy that names a product with no verified fact. A campaign whose pieces were written before its plan. A strategy call repeated within the review period with unchanged records. Command Center with buyer statements on record and no theme about it in two successive strategies.

## D-085 Research is read before the strategy is written: found pages do not wait, new questions go first, one run reads a source at a time (2026-12-25)

**Why.** Chris: "Investigate why Command Center currently receives so little apparent attention." "Research markets, competitors and prospective customers." "Use research, evidence and actual performance." "Do not invent arbitrary quotas, publishing schedules, product allocations or marketing rules." D-084 makes the strategy rest on what prospective buyers said, and a campaign needs at least one such statement for its product. So what the first strategy is written from depends on what research has been read by then. Production's own records, read before the deploy (read-only, 2026-12-25), showed that most of the research found had not been read, and why.

**What production showed.**

1. **The reader fell behind what the searches found.** The reader of buyers' own words reads four found pages a run (`discovery.max_new_pages_per_run`) and ran once an hour. In the last 24 hours 175 pages were found for it and 88 read; 260 were waiting, and the number grew every day. The three readers for outreach, mentions and partners had 46 to 49 pages waiting each. Of the 37 pages found on 22 December for the Command Center questions, 16 had still not been read three days later.
2. **A new question waited for the round to reach it.** The buyers' search goes round its list of 165 questions, five a run. A question added to the list (the corrected Command Center questions of D-084, later every research question a strategy asks) was asked only when the round came to its place: days later.
3. **The search ran three times as often as its recorded interval.** Its record says four runs a day, twenty searches, for about $0.12 a day. Production ran it twelve times a day. Each time the source was read early (its list changed, a search was widened, it had been held) the early run queued its own successor and the run already queued kept its place too, so a second series of runs began, and a third. Each series went on for good.
4. **Two runs of one reader could read the same pages.** A run chooses the pages it will read, fetches them and marks them afterwards. Two runs under way together chose the same pages. Until now only the hourly run read found pages, so it could not happen; with the first change below it would have, and each page read twice is paid for twice.
5. **No statement from a prospective buyer named Command Center.** Of 46 standing or withdrawn buyer statements, 42 were about the marketplace, 3 about Legiit Leads and 1 named no product. With the pages for its questions unread and the first scheduled strategy due within the hour after a deploy, the first strategy would have been written without them.

**Decision.**

1. **Pages found for a reader are read at the next pulse, not at the reader's next scheduled look** (`continueFoundPages` and `startFoundReaders` in `src/engine/pipeline/found-pages.ts`; a discovery run with payload `foundOnly`). A run that queues pages for a reader starts that reader on them. A run that read found pages and left some queues one run that goes on, and so on until none is left. Such a run reads nothing else and leaves the source's schedule and cursor alone. It takes only pages that have not been tried: a page that could not be loaded (the site is down, or answers "too many requests") is tried again at the reader's own scheduled look, as before, so its five recorded tries stay spread over the reader's interval and are not used up in half an hour of pulses. A run that could load none of its pages queues nothing, so a reader that can fetch nothing does not go round in a loop. No number is introduced: the size of a run and the pulse are the recorded choices they were. At four pages a run and one run a pulse a reader gets through 48 pages an hour.
2. **A page is read by one run at a time** (migration `0057_found_page_claims.sql`, `readFoundPages`). The statement that chooses a run's pages takes them for that run until its lease ends, and checks on each row that nobody took it meanwhile. A page that was read or could not be loaded is given back at once; one whose run died is free when that run's lease has passed.
3. **A question that has never been asked is asked first, and now** (`neverAsked` in `src/engine/pipeline/sources-sync.ts`, `searchWeb` in `src/providers/web/adapter.ts`, `finishSource` in `discover.ts`). When a search list gains questions, they are written beside the round's position (`cursor.first`) and the source is due at once. A run asks them before it goes on with the round, the round keeps its place, and while some are left the source runs again at the next pulse instead of an interval later. A question that has left the list is dropped unasked. A list that changes while a run is under way keeps its new questions: the run takes off only what it asked. A release that goes live over a running system rebuilds the search lists once (`resyncAfterRelease` in `src/db/bootstrap.ts`, called by the deploy when the host serves the release): the questions are written by code, and until now a release that changed them was not in force until the nightly calendar roll, up to a day later. The rebuild is queued only once the new release answers, so the release being replaced cannot take the job and rebuild the old list. A database with no search source yet queues nothing.
4. **A source has one series of runs** (`discoverHandler` in `discover.ts`). A run of the source's own series is its read for one due time. When the source has since been given a later due time, another run read it in between, and this one ends without reading and queues nothing. Production's buyers' search goes back to the four runs a day its record gives. That is a third of what it has been doing, and it is said here plainly: the higher rate was nobody's decision. The recorded interval, its basis and what would change it (usable buyer needs per search) are untouched, and the catch-up of decision 1 means what is found is now read within the hour.
5. **A scheduled strategy run waits while the buyers' research is being read** (`researchBeingRead`, `researchUnread` and `WAKE_RESEARCH` in `src/engine/pipeline/strategy-wake.ts`; `strategy.ts`). Research counts as unread while a page found for the reader of buyers' own words has not been tried, or was fetched and its statements are not taken out yet. A page that could not be loaded is not waited for. The run waits only while that reader is working through it, looks again every few pulses, and is made due as soon as the last of it is done. The wait ends by itself one strategy interval after the run was created (`schedule.cadence_seconds` for `schedule:strategy`: by then the next scheduled run would be due anyway). What nobody is reading is not waited for: a reader that is switched off, has no recorded run size, has no tested model or whose run died. The owner's own request for a strategy is never held: it is written at once from what stands.
6. **Model tests wait with it, and only while the reading is under way** (D-083 decision 5, `strategy-first.ts`). The strategy and its campaign plans still come before the tests that would use the same credit.
7. **The Overview says so.** While the first strategy waits for this reading, the briefing says that Overvoid is first reading the pages its research found and that the strategy follows within a few hours at most (`src/web/dashboard/briefing.ts`).

**What it means for this release.** After the deploy the five corrected Command Center questions are asked at the next pulse. The readers work through what is waiting, about 400 pages over five to six hours (measured cost of a reader call in production: $0.0006, so well under a dollar for all of it). The first strategy is written when the buyers' reader is through, or six hours after the deploy at the latest, and its campaigns are planned after it.

**Not done.** Whether a prospective buyer has said in public what Command Center answers is a question of fact, and three days of searching had found none; the changes make sure that what is found is read, not that it exists. If none turns up, the first strategy says so, plans no Command Center campaign and asks its own research questions, which are now asked at once. The strategist is shown only statements the reader judged to be a buyer's: someone asking to hire, buy or be recommended something. An owner who only describes the problem is kept with intent unknown and is not shown. The reader is not told what each product does, and the product it names wins over the product a question was asked for. A page read under the earlier reader instructions that kept nothing is not read again. A reader still reads one run a pulse: runs side by side would need a number nobody has a basis for. The wait is for the buyers' reader only; outreach, mention and partner pages are read by the same catch-up and are not waited for. The catch-up's runs count toward the usage the monitor compares with a job class's own history (it has three days of it, and compares from seven). An overtaken run is recognised by its key, so a job made by hand under another key is never passed over.

**Evidence.** `tests/db/found-pages-catch-up.test.ts`: a reader's scheduled run reads its pages and queues one run that goes on; the runs follow one another without the clock moving, never move the schedule, and stop when none is left; pages found meanwhile start no second run; two runs under way together fetch no page twice, and a dead run's pages are read after its lease; a page that is gone is not waited for; with no recorded run size nothing is fetched and nothing is queued; with every site down the reader's look tries its pages once and no run goes on; when the sites answer again the runs that go on read every untried page and never the tried ones, which get their next try at the reader's own look an hour later. `tests/db/web-search.test.ts`: new questions are asked before the round, in two runs one pulse apart when one run cannot ask them all, and the round keeps its place; a question added while a run is under way is asked by the next run, once; the runs queued before each early read end without searching, and one series remains; the same thread found under two addresses is fetched once; a release over a running system queues one rebuild of the search lists under its own name, and one over a database with no search source none (also `tests/scenarios/s8-commissioning.test.ts`, through the deploy command). `tests/db/strategy.test.ts`: a scheduled run waits while the buyers' reader is working and is written when the last page is read; pages nobody is reading are not waited for; the owner's request runs at once; the wait ends after one strategy interval. `tests/db/model-gate.test.ts`: the hold, case by case. `tests/db/briefing.test.ts`: the sentence.

**Trigger to revisit.** A found page still unread one strategy interval after it was found while its reader is on. Two runs of one source's own series that both read within one recorded interval. A question that joined a search list and was not asked within three pulses. A strategy written by a scheduled run while the buyers' reader was working through found pages inside the first interval. Usable buyer needs per search, as the interval's own record says: that, and not this decision, is what changes how often the search runs.

## D-086 While the strategy waits for its evidence, only the reader's test runs; that wait ends by itself, and the strategy is written before reading the credit cannot also pay for (2026-12-25)

**Why.** Chris: "Deploy the verified improvements to the existing production application." "Verify the actual production dashboard, connections, scheduling and marketing workflows." "Do not purchase additional credits, change billing plans or exceed existing authorized budgets." "Quality over cost does not mean unlimited spending." D-083 puts the strategy and its campaign plans before further model tests, because both draw on the same prepaid credit. The first minutes of the release (revision `21f23c2`, production, read-only, 14:45 to 15:05 UTC) showed two ways that order could still be lost.

**What production showed.**

1. **The reader of evidence was tested for ordinary reading only.** The model check qualified the cheapest reader first (Haiku 5.5, routine level, $0.005 for its 33 answers) and then the marketing lead's model (Fable 5.2: 30 answers, $3.83). The reader's other candidates were still untested. Under the new reader instructions a page of more than 4,000 characters, or one worded near selling or freelance work, is demanding reading (D-044), which a routine-level reader may not do. The re-reading of earlier findings therefore left 56 findings "waiting for a model certified for demanding extract work", and the buyers' reader saved 12 long pages for the same reason.
2. **The scheduled strategy run waited for those findings, with no limit.** It waits until the re-reading has tried every earlier finding (D-084). A finding waiting for a reader counts as untried, so the run would have waited for as long as no reader was tested for demanding work.
3. **The next model check would have spent the credit on other tests first.** Capabilities with no tested model at all go first (D-077): copywriting and editorial judgement, both on Fable 5.2, measured at several dollars each, ahead of the reader's remaining candidates. D-083 held tests for a strategy run that waits for re-reading only while a re-reading run was running or due. None was. With about $5 of credit left and a credit reserve of $0.16, the copywriting test would have begun and used most of it, with the strategy still unable to be written.
4. **The one test everything waited for had itself been held.** At the 15:04 check a re-reading run was due at the same moment, so the reader's test waited "for the strategy", which was waiting for the reader.
5. **Reading long pages costs about twenty times what routine reading does.** With decisions 1 to 3 live, the 15:19 check tested the reader's other candidates and nothing else: GPT-6.2 Sol and Opus 5.5 both passed at the demanding level ($0.17 and $0.28 for 54 answers each; Gemini 3.8 Flash returned errors and holds no level). Sol, the cheaper of the two, then read long pages at $0.015 a page for the buyers' reader and $0.019 for the re-reading (54 readings, $0.94), against $0.0008 for a routine reading by Haiku 5.5. About 290 pages were waiting for the buyers' reader: about $4.20 at that price. The balance was $4.75 after the test and $3.85 ten minutes later. A scheduled strategy run waits for that reading for up to one strategy interval (D-085), so the reading would have used the credit before the strategy was written, and the run would then have found a provider that takes no call.

**Decision.**

1. **A strategy run that has put itself off until its evidence is read holds every test but the reader's, for as long as it waits** (`strategy-first.ts`). This covers both waits: earlier findings being read again, and research already found. Whether a reading run is under way at that moment no longer matters.
2. **The reader's own test is never held for such a run.** It is what gives the reading its model. It is still held, like every test, while a strategy run is running, while one that waits for no reading is due, and while one waits for the provider.
3. **The wait for re-reading ends by itself.** A scheduled run waits for earlier findings for at most one strategy interval from when it was created, like the wait for found research (D-085), and is then written from what stands. A finding read later counts as new evidence, as before. The owner's own request still runs at once.
4. **The strategy is written before reading the credit cannot also pay for** (`strategy.ts`, `strategy-wake.ts`). Waiting for found research saves a second strategy only if the credit pays for the reading and the strategy both. A scheduled run compares the provider's balance with two figures taken from recorded runs and nothing else: the pages still to read at the average recorded cost of a live reading in the last day on the dearest reader in use, and its own work (the marketing lead's call and one campaign plan, each at its dearest recorded average, test answers included). When the balance does not cover both, the run goes on from what has been read, and its record says so (`aheadOfReading`: pages, the two costs, the balance). What is read afterwards counts as new evidence, as always. The run waits as before when the balance cannot be read (it is asked for at most ten seconds), when one of the costs is not on record, and when no buyer statement stands to write a strategy from.

**What it means for this release.** Decisions 1 to 3 were fixed and deployed within twenty minutes of being seen (revisions `42fe33c`, then `e77575e`), before any credit went to a test out of order: the 15:04 check held every test, and the 15:19 check tested the reader's remaining candidates and nothing else. Decision 4 followed as soon as the stronger reader's price was on record (revision `9fdc50b`). The first strategy is written once the re-reading has tried every earlier finding, from what has been read by then. The rest of the found pages are read afterwards for as long as the credit lasts, and copywriting and editorial judgement are tested from what is left.

**Not done.** The order in which the model check takes capabilities is unchanged (D-077). Which pages count as demanding reading is unchanged: a page of more than 4,000 characters is, a starting assumption of D-044 that now decides most of what reading costs, and the recorded runs per level are the evidence to move it. Reading is not held back for credit: after the strategy and its plans it goes on until the backlog is read or the credit is used, and the owner is told when the provider takes no more calls. The estimate counts every waiting page at the dearer reader's price, although a short page is read by the routine one, so it leans towards writing the strategy sooner. The wait for re-reading (decision 3) is not compared with the credit: it is bounded in time, and its pages are far fewer.

**Evidence.** `tests/db/model-gate.test.ts` ("no test is held for strategy work that cannot run or that the scheduler would not take now"): a run waiting for re-reading or for found research holds the copywriting test with and without a reading run under way, and never the reader's; a running strategy run, one that is due and waits for no reading, and one that waits for the provider hold the reader's test too; a paused one holds nothing. `tests/db/strategy.test.ts`: a finding still untried one strategy interval after the run was created is no longer waited for, the strategy is written from what stands, and the untried finding is not shown to the marketing lead; with 200 pages waiting the run waits while no cost is on record, while $50.00 pays for both, while the balance cannot be read and while no buyer statement stands, and with $3.40 against $3.50 it writes the strategy and records why. Production: the model check of 15:19 UTC ran 120 reader answers and no other test.

**Trigger to revisit.** A model test other than the reader's that began while a strategy run was waiting for its evidence. A model check at which the reader's test waited although no strategy run was running, due without a reading wait, or waiting for the provider. A scheduled strategy run still waiting for re-reading more than one strategy interval after it was created. A strategy written ahead of the reading while the balance, on the provider's own figures, would have paid for both; or a scheduled run that found the provider out of credit after waiting for reading. Reading cost per page by level once a week of runs is on record: that is the evidence for the 4,000-character line.

## D-087 The strategy is asked at the level it was tested at, its one call gets the time its job can hold, and a release retries an attempt that stored nothing (2026-12-25)

**Why.** The first real strategy was asked at the level above high (the rule of D-071 for a strategy with twelve or more buyer statements; it had eighteen). The call was cut off at its limit of 300 seconds without an answer. Nothing was stored, the provider charged for the call all the same, and the job was then barred from asking again on the same evidence.

**What production showed (2026-12-25, UTC).**

1. **The level above high does not fit one job.** The call started at 15:34:23 and was cut off at 15:39:23. The same model's six tested strategy answers at high took 76 to 122 seconds for 5,700 to 9,100 tokens of output, 75 tokens a second, at $0.23 to $0.36 each.
2. **A call that is cut off is still charged.** The balance was $3.61 at 15:40 and $1.74 at 15:46, with $0.06 of other recorded use between: about $1.81 for the call that stored nothing. At $40 a million output tokens that is some 43,000 tokens, close to ten minutes at the speed above. The run's own record shows no cost, because the charge arrives after the call is abandoned.
3. **The retry was hours away, and tests took the credit meanwhile.** A failed attempt is not repeated on the same evidence (ten new buyer statements, a new direction, seven days or the owner's request are needed), and the next scheduled run was five hours off. With no strategy run waiting, the model check of 15:49 began the copywriting test, spent $1.09 on 67 answers and stopped for credit at $0.63.
4. **A job can run longer than was on record.** The host's default of 300 seconds was the recorded limit of one job. Twelve jobs in production have run for 301 to 399 seconds and finished normally, so the limit in force is higher; the lease of 600 seconds is what bounds a job.

**Decision.**

1. **The strategy and campaign plans are asked at high**, the level their test cases passed at, however much evidence they weigh (`src/roles/effort.ts`). The level above is not asked for anywhere. No certificate changes meaning: every strategy and campaign case of the model check ran at high.
2. **The one call of a strategy or campaign-plan job may take four fifths of the job's lease** (480 seconds at the recorded lease of 600) instead of the role's own 300 (`strategy.ts`, `RunRoleOptions.timeLimitSeconds`). The rest of the lease is for reading the records before the call and storing the answer after it. Cutting a call off does not stop its charge, so the limit is as long as the job can hold. Test questions keep the role's own limit: they share the model check's job, which keeps half a lease for its last question.
3. **An attempt that stored nothing is remembered with the way it was asked** (the instructions and checks, the reasoning level, the time the call had). The rule that the same evidence is not sent twice is about one way of asking. Asked another way since, the job asks again; a record from before this decision counts as asked another way.
4. **A release looks at the strategy once when the last attempt stored nothing** (`resyncAfterRelease`). The look is a scheduled run in every respect: it is not the owner's request, and it asks only if decision 3 allows. While it waits, the model check holds its other tests as for any strategy run (D-086).

**What it means for this release.** The retry is made by this release with what credit is left ($0.63 when this was written; a strategy at high is expected to cost $0.50 to $0.80 from the tested answers and the larger real input). Campaign plans, the copywriting and editorial tests and further reading need the owner to add credit. Of the $5.21 on the account at 15:15, $1.81 went to the call that stored nothing, $1.09 to the first 67 answers of the copywriting test (kept: the test continues from them), and the rest to reading pages.

**Not done.** The level above high is not supported at all. Using it would need a job that may run about twelve minutes for one call (a lease of its own, or an answer fetched in a later job) and costs about $1.80 a strategy against $0.30 to $0.80; neither the cost nor the quality of such an answer has been seen, because none was received. A call that is cut off still shows no cost on its run record, so the Spending screen is short by such a charge until the daily reading of the provider's balance; this happened once ($1.81). The recorded host limit (`maxFunctionSeconds: 300`) is left as it is: the lease is derived from it and bounds every job correctly.

**Evidence.** `tests/unit/roles/effort.test.ts` (the strategy and a campaign plan are asked for high with 18, 30 and 60 evidence items; no role is ever asked for a level above). `tests/db/strategy.test.ts`: the call gets four fifths of the recorded lease and is asked at high; an attempt that stored nothing blocks the same evidence asked the same way, and is asked again once the record shows another way of asking. `tests/db/web-search.test.ts`: a release queues one strategy look when a strategy problem is open, once however often the deploy is repeated, and none otherwise. Production: job runs of 301 to 399 seconds with outcome done (`ov.job_runs`); the balance readings above.

**Trigger to revisit.** A strategy or campaign-plan call cut off at high (the run record shows `timeout`): then the time, not the level, is what to look at first. A measured answer at the level above inside a job that can hold it. A change of the lease, which moves the call's limit with it.

**Outcome (2026-12-25, UTC).** The release was live at 15:56:14. At 15:59:19 the strategy run went ahead of the reading the credit could not also pay for (225 found pages at an expected $3.65, its own work at an expected $0.51, $0.56 on the account) and asked the marketing lead at high with 480 seconds. The answer came after 223.7 seconds: 15,344 tokens in, 17,088 out, $0.837, the first strategy (version 1) with eight themes, seven audiences, eleven research questions, eight needs (eight assignments for people) and two campaigns proposed, `marketplace-niche-link-buyers` and `cc-fewer-ai-tools-for-stores`. The answer was about twice as long as the tested ones (5,700 to 9,100 tokens out), so it cost more than expected, and the account stood at $0.30 below zero at 16:04:54: the provider lets a call finish that takes the balance below zero and refuses every call after it. Both campaign plans were refused at 16:04:20 and look again every twenty minutes; the model check holds its tests behind them; the reader's calls are refused and the pages it fetches meanwhile are saved to be read later. Nothing of this needs a change here: the plans, the tests and the reading go on by themselves once the owner adds credit. The estimate is an average of recorded calls and now includes this one.

## D-088 A reader is shown words where the marketing lead cites by id, with what each one is (2026-12-25)

**Why.** The marketing lead and the campaign planner are given what they may rest on under short ids (e7 a statement from a prospective customer, s5 a search figure, f61 a verified fact) and name them in lists of their own. They also use them inside sentences. The first real strategy read: "people who want niche guest posts and link placements (e7 on Legiit's own forum, s5 'buy backlinks' in Legiit's own search data)" and "Legiit Leads has only fact f61 and e19 does not match it". The owner cannot know what e7 is. The same codes stood on the Overview, in the campaigns' reasons, in the eight assignments written from the strategy's needs and in the text copied for Slack.

**What production showed.** Version 1 of the strategy names 27 items by id in 137 pieces of wording: statements 1 to 14 and 16 to 20, search figures 1, 2 and 5, facts 47, 56, 59 and 61. Its assignments carried the codes in "why it matters" and "what it unlocks" and had no evidence of their own beyond a channel's state.

**Decision.**

1. **Shown in words, stored as written.** Where a document names an item by an id that was stored beside it, the screens say "statement 7", "search figure 5" or "fact 61" (`src/web/dashboard/cited.ts`). A run is named once ("statements 8 and 20", "statements 13 to 16"), the noun is not said twice ("fact f61" reads "fact 61"), and the role's own word for the item gives way to the screens' word ("search row s5" reads "search figure 5"). Nothing but an id that was stored beside the document is touched, written as it was given: "Amazon S3" in a sentence stays unless s3 is one of the document's own search figures at that place in a sentence, and an address or a code inside a longer word is never changed.
2. **The stored record is not changed**, and neither are the roles' instructions. The next role is given the same ids, so the planner can follow the marketing lead's references; a change to the instructions would end the certificates of the strategy, planning and writing roles and need their paid tests again. The engine goes on removing a bracket that holds nothing but ids before it stores an answer (`idWording` in `src/engine/pipeline/strategy-apply.ts`).
3. **Each reference leads to the item.** On the Strategy screen a reference in a sentence is a link to a new part, "What it cites": every item the document names, under the words used for it, with what was said, by whom, where and when (a search figure with its numbers and period, a fact with the page it was checked against) and a link to read it there. A campaign's page has the same list for its plan.
4. **The same wording everywhere a person reads it:** the Overview's strategy card, the reasons on campaigns, earlier versions (each from its own record), what Ask Overvoid is given, and assignments. An assignment written from a need now carries the cited items as its evidence, with their addresses, on the Team screen and in the text copied for Slack.

**Not done.** The roles are not told to keep ids out of their sentences: that is an instruction change, to be batched with the next one that needs a paid test anyway. Sentences on a campaign's page are words without links (the list is below them). An assignment from the strategy still has no steps, expected outcome or completion criteria of its own, because a need states only what, why and what it unlocks.

**Evidence.** `tests/unit/web/cited.test.ts` (ten tests: one item and runs, capitals at the start of a sentence, no doubled noun, the role's own word, what is left untouched, the pieces a screen links, the list and its order, the line for each kind, page code and unsafe addresses, the deep form that leaves ids, addresses and searches alone). `tests/db/strategy.test.ts`: an assignment written from a need is shown in words with the cited statements as evidence and their addresses, the Slack text carries them, and the stored task keeps the ids. `tests/browser/strategy.spec.ts`: a cited statement and search figure read as words, link to the list, and the list shows the quote, the speaker and the address. The first production strategy and its eight assignments, read from a copy: no id is left in any sentence shown.

**Trigger to revisit.** A reference a reader cannot follow (an id the document was not given, shown as written). The next change to the marketing lead's or the planner's instructions: tell them then to write "the statement from the Legiit forum" instead of an id, and keep this as the safety net.

## D-089 One cause is asked of the owner once: what the provider refuses for want of credit joins the credit blocker, and a problem an assignment carries is the team's (2026-12-25)

**Why.** The brief asks that the owner understand within about thirty seconds what is needed of him, that shared dependencies are grouped, and that technical diagnostics stay in secondary views. On the day the credit ran out, the Overview's "What it needs from you" showed the one cause three times: the credit blocker of D-082, a campaign plan's wait printed with the provider's own refusal text and its top-up address, and the web search's wait printed with its internal operation name and failure class. A fourth item was a page problem whose fix is the developers', asked of the owner although an assignment for the developers already carried it.

**What production showed (2026-12-25, UTC).**

1. The balance went below zero at 16:03 (D-087). From then on the provider refused every request with "AI Gateway requires a positive credit balance for all requests". Both campaign-plan jobs were put off with wake condition `provider` and one open record (`capability`, scope `capability:strategy`); the public web search recorded `source_setup` for `operation:web.search.query` with class `credits_exhausted`.
2. The credit blocker read only the model check's own stops (`model_gate_needs_credit`). It said that reading and every tested kind of work "keep running on the credit that is kept back for them", which was no longer true: with a refusing provider nothing that needs a model runs.
3. The two campaigns were shown as "Being planned", and "Working on now" said their plans "are being written". Neither was true: both waited for credit.

**Decision.**

1. **A wait is part of the credit blocker when the provider itself puts it down to the account's money** (`src/web/dashboard/work-blockers.ts`, `creditRefusal`). Two records say so without interpretation: a job's wait for the provider where the provider refused the account (HTTP 401, 402 or 403, recorded with `PROVIDER_REFUSED_WHY`) and its own quoted words speak of credit, funds or payment; and a web search the gateway answered with "payment required". A refusal whose words speak of a key or of access to a model, a refusal with no words, an outage, and another provider's `credits_exhausted` (a network's own API) are not credit at the model provider and stay problems of their own.
2. **The blocker then names everything that waits, in the order it happens** (campaign plans, the kinds of work with no tested model, web searches), says that the figures of the stopped test date from before the provider began to refuse, and says what still runs: only what needs no model. A plan or a strategy is not named apart when the whole of strategy work waits for its test anyway. With no test stopped, the refusal alone makes the blocker.
3. **Such a record is told by the blocker, not asked a second time** (`src/app/_ui/attention.ts`): on the Overview it is folded into the one credit item; under Needs attention it stays as written, with the provider's words, the fix that is true now and the link to the blocker.
4. **A campaign whose plan waits says so** (`src/web/dashboard/strategy.ts`, `planWait`, read from its planning job): "Waiting for AI credit" with the time of the next try on the campaign's page and in the list, and the job's own reason for any other wait. "Working on now" says that the plans, and the reading of what the sources return, wait for AI credit.
5. **A problem that an assignment for staff carries in full is the team's on the Overview** (`carriedByStaff`): the pages that stopped working are the developers' to fix, and the assignment written from their tickets lists them. While that assignment is to be done, the problem is not asked of the owner as well. It stays under Needs attention.

**Not done.** The stored records are unchanged: no engine behaviour, no instruction and no certificate changes, so nothing is tested or paid for again. The figures inside the stopped test's record are not refreshed while the provider refuses; the blocker says they are older. The balance is still read once a day (D-081), so the screens learn of a refusal from the refused calls, not from the balance. The count of pages in the developers' assignment (its open tickets) and in the problem's own sentence (pages failing now) can differ; both are left as recorded.

**Evidence.** `tests/db/work-blockers.test.ts` ("the provider refuses for want of credit": which records count and which do not; one blocker with no test stopped; one blocker joined with the stopped tests, each thing named once; a plan not named apart when strategy waits for its test; a refusal over the key stays a problem of its own; a problem an assignment carries). `tests/db/campaigns.test.ts` (the engine's own refusal: each campaign shows that it waits for credit with the time of its next try, the blocker names the plans, and both clear when the provider answers). `tests/db/briefing.test.ts` (the planning and reading lines). `tests/browser/briefing.spec.ts` (one credit item on the Overview without the provider's raw words; the records under Needs attention keep them, with the fix and the link). A render of this build over a read-only copy of production's records: one item "AI credit has run out: campaign plans, writing, editorial judgement and web searches wait for it" where four stood.

**Trigger to revisit.** A wait for credit that shows as a raw problem on the Overview (a provider wording that speaks of neither credit, funds nor payment). A refusal over a key or model access that was folded into the credit item. A second provider paying for model work, which would need the blocker to say which account is short.

## D-090 A cost figure counts the calls already made, and the latest answer is an answer (2026-12-25)

**Why.** The brief asks to correct misleading dashboard metrics, reporting periods and counts, and that the dashboard report accurately what the models do and what they cost. On the day the credit ran out, the figures an owner checks first said the least: the Overview's "Operating costs" for the last 24 hours read $0.69 and Spending's "Running costs" read $1.49 for 30 days, while the provider had charged about $9 that day. He was asked to add credit at the same moment.

**What production showed (2026-12-25, about 18:25 UTC).** The cost record (`ov.costs`) is written once a day from the calls' own records; that morning it covered the calls up to 09:09 UTC. The Overview summed the record's rows whose period ended inside the chosen period, and Spending's headline and bars summed 30 days of the record: neither held a call made after 09:09. The table "AI cost by model" on the same Spending screen reads the calls themselves and showed $4.01 for live use and $5.38 for the private tests, beside a headline of $1.49. For a 24-hour period the record also answers by whole days: a row that ends one hour inside the period brings in the 23 hours before it. On "AI providers and models", "Last answer" read 25 minutes ago while the provider had refused every call for two and a half hours: it took the newest call of any outcome.

**Decision.**

1. **The cost record's rows for model, search and chat calls come from one function** (`aiUsageRows` in `src/engine/pipeline/ops.ts`), used by the daily collection, which writes what it wrote before, and by the screens.
2. **Cost lines hold what has been charged since the record was last written** (`costs` in `src/web/dashboard/read.ts`): the same rows, worked out for the time after the record's last period and added to the record's 30 days. A call is in the record or after it, never in both, so the lines do not change when the next record is written. Spending's headline and bars, the cost line on "AI providers and models" and Ask Overvoid's reading of costs all use these lines. On "AI providers and models" the calls that reported no cost are named beside the amount, as they are in Spending's table by model.
3. **The Overview's operating costs are what the chosen period's own calls were charged** (`chargedByCalls` in `src/web/dashboard/overview.ts`): the charges reported for the ordinary work's model, search and chat calls made in exactly that period. The private tests of the models are never part of that figure; when the period holds any, the tile says what they were charged, apart.
4. **Unknown is not zero, and zero is said plainly.** A period whose calls were answered and none of them reported a charge reads "Pending", with the estimate where a price is recorded. A period with no paid call reads $0.00, "No paid AI call in this period".
5. **The latest answer is the last call a model answered** (`modelReport` in `src/web/dashboard/ai.ts`). A call the provider refused, or one that got no answer in time, is not an answer.

**Not done.** Background jobs, rendering and provider operations priced per call are still added once a day; they are estimates or unknown and are in no "charged" figure. A call the provider charged without telling the caller (the strategy call cut off on 2026-12-25, about $1.81) has no charge on its record and is in none of these figures; only the provider's own statement holds it. A call with no recorded usage is estimated at $0.00 where a rate is recorded, by the collection's rule, as before. No engine behaviour, instruction or certificate changes, so nothing is tested or paid for again.

**Evidence.** `tests/db/costs.test.ts` ("counts qualification, search and chat with ordinary work, at the provider's own charge, once": the lines before the first record is written, the same lines after two collections, a later call shown at once and not twice after the next collection; the Overview's period figure to the cent, the tests apart, answered calls without a charge counted, and a period with no paid call). `tests/db/model-reporting.test.ts` ("gives the latest answer as the last call a model answered, not a call the provider refused"). `tests/browser/strategy.spec.ts` ("the AI screen shows which model does each kind of work, and Spending shows the cost by model": with no daily record written, the card reads "$0.74 charged" from four calls' own charges, leaves the $1.50 test out and names the one call that reported no cost). Rendered from a private copy of production's records at about 18:35 UTC: the Overview's "Operating costs $2.80, Reported by providers · model tests $5.38 apart"; Spending's "Running costs $4.02" beside "Live use, 30 days $4.01"; "Cost, last 30 days $4.01 charged" on "AI providers and models".

**Trigger to revisit.** A provider that reports its charges only in a later statement: the time since the record would then read "Pending" for longer. A retention rule that removes per-call records younger than 30 days: the Overview's longest period would then need the record for its older part. A second kind of usage that is charged call by call (sends or provider operations with a reported price).

## D-091 The writer's test counts a post as its platform counts it, an earlier setup is restored only for a model the owner lists, and a test that is out of date or has failed is not paid for again (2026-12-26)

**Why.** The brief makes Claude Fable 5.2 the preferred model for copywriting "provided it passes the applicable safety, factual and functional requirements", says a cheaper model that passes minimum requirements must not displace it, and asks that the added model validation stays focused and inside the credit there is. On 2026-12-26, minutes after $10 of credit was added, the writer's test failed Fable 5.2, put the copywriter's instructions of 2026-12-22 back in force, and then started itself again at every check.

**What production showed (2026-12-26, 07:34 to 07:50 UTC).**

1. **Fable 5.2 failed on a count production does not use.** After the credit arrived it gave 131 answers in the writing test. Fifteen failed, every one as `too_long` on an X post with a tracked link: 282 to 298 characters as written against 280, in three development cases (`write.post-with-tracked-link`, `write.repair-broken-link`, `write.not-recycled`). Those cases' links are 46 characters long. X counts every link as 23 characters, and production briefs and checks an X post that way (the publishing operation's own rule, `x_weighted`, D-049). The test's brief carried no rule, so the test counted the whole link. As X counts them those posts are 259 to 275 characters: inside the limit. The answers themselves are not kept, only their lengths, so this rests on the recorded lengths and the cases' own links.
2. **The fallback restored a setup nobody could use.** The owner lists Fable 5.2 and then GPT-6.2 Sol for writing, and neither passed. The test then asked "an earlier certified configuration" again: Claude Opus 5.5 (failed) and Gemini 3.8 Flash under the copywriter's instructions of 2026-12-22 (passed, 51 of 51), and committed the second. Copywriter version 4 is that 1,183-character text, in place of version 3, the 7,574-character writing instructions of 2026-12-25; the recorded choice for writing became Gemini 3.8 Flash. Neither model is on the owner's list for writing, so no work could run under it: the seven pieces waiting for a writer kept waiting.
3. **The same test started again at every check.** An attempt that ends by restoring a configuration is recorded as "reverted", and only a "failed" one counted as tested. With no listed model certified, attempts 10, 12 and 13 followed one another between 07:34 and 07:52 UTC. The writing test was charged $2.51 in those eighteen minutes, for 449 answers: $1.55 for Fable 5.2, $0.52 for Gemini 3.8 Flash asked three times over, $0.24 for Sol and $0.21 for Opus 5.5. None of it could end in a pass.
4. **Nothing was written under the restored instructions.** No piece had a writer, so none was produced.

**Decision.**

1. **The test briefs a writer as production does** (`BRIEF_LENGTH_RULE` in `src/gate/cases.ts`): every brief carries the length rule its channel's publishing operation states, `x_weighted` for X and plain characters elsewhere. The limit is not relaxed: 280 as X counts stays the limit and a post over it still fails. A unit test holds the cases' table to the providers' own rules, so the two cannot drift apart again. The writing cases' revision changes with them.
2. **The copywriter's instructions say how the limit counts**: every character, the link's included, unless the brief says `x_weighted`, where a link counts as 23 and an emoji or CJK character as 2. Until now only a repair note said so, after a failure. The sentence also makes the deployed text a new version (the seed adds a version only when its text is new), which puts the writing instructions of 2026-12-25 back in force as version 5.
3. **An earlier configuration is restored only for a model the owner lists for that capability** (`earlierConfigs` in `src/gate/runner.ts`). One that belongs to a model no longer listed is no fallback: nothing could run under it, and committing it puts old instructions back for nobody and records a model the owner did not choose.
4. **A test that failed for a configuration is not started again for the same configuration**, whether it restored an earlier one or not (`settled`). It is tested again when the listed models, the instructions or the cases change.
5. **A running attempt ends where it stands when what it tests is no longer current** (`outdated`, `supersede`): a deploy changed the cases or the repair notes, the owner changed the listed models, or a deploy replaced the instructions. Its unfinished run is closed and its answers stay on record. Before, an attempt whose instructions had been replaced asked every remaining question and was refused at the commit, and one whose cases had changed would have issued certificates under a revision it had not wholly answered.

**Released in two steps.** Points 3 to 5 went out alone at 07:55 UTC (revision `ada37eb`), before the check due at 08:04: that check ran for two seconds, found the writing test failed for the configuration in force and started nothing. Points 1 and 2 follow in one release with D-092, which also changes the copywriter's instructions, so that the writing test is paid for once.

**Not done.** The answers already paid for are not reused: they were counted by the other rule, or given under the restored instructions. The writing certificates Gemini 3.8 Flash holds from the restored configuration stay on record; no work can select them, since the model is not listed for writing, and point 3 keeps them from being restored. Version 4 of the copywriter stays in the history. No change to what counts as a pass, to the cases' subjects or to any other capability's test: the configuration hashes of the tests for reading, classifying, strategy, review, editorial judgement and analysis were recomputed against production's records before the release and are unchanged, so none of those is tested again.

**Evidence.** `tests/unit/gate/tiers.test.ts` ("briefs the writer with the length rule production gives for the channel, so a post X accepts is not marked too long": the table against every provider operation, every copywriter case's brief, and the failing case with 245 characters of text and its own 46-character link, which passes, and the same case 13 characters longer, which fails). `tests/unit/gate/settled.test.ts` (when a test is started again). `tests/db/model-gate.test.ts`: "when every listed model fails, an earlier configuration of a model the owner no longer lists is not put back, and the same test is not started again"; "slices resume without repeating a case; an attempt whose instructions a deploy replaced ends at once, unasked, and the new ones are tested" (the earlier form of this test recorded the old behaviour: every remaining question asked, then refused); "an attempt begun for other models than the owner lists now ends at once, and the listed ones are tested"; "when every candidate fails, an earlier certified configuration that passes both sets again is restored" still holds for a listed model.

**Trigger to revisit.** A platform that counts text in another way: its rule joins `LengthRule`, and the cases' table follows the provider. An owner who wants an unlisted model's earlier configuration as a fallback lists that model. A model that passes this test and still writes posts the platform refuses: the count in `src/providers/text-length.ts` is then wrong, not the test.

## D-092 A campaign's piece links to the page its plan names, and its writers read the plan's research in words (2026-12-26)

**Why.** The brief asks for "the most appropriate specific destination", and that the useful original research is preserved through the writing: who the reader is and their own language where available. Both campaign plans were read in full on 2026-12-26, before any piece was written, and followed along the path their pieces would take.

**What production showed.**

1. **The plan named a page and the pieces were given another.** The planner is given each product's verified pages. The Marketplace plan says where its buyers should land, in the landing page's own purpose ("...into visits to https://legiit.com/categories/seo") and again in a task for a marketer. That page is in the directory as a healthy buyer page. The two Marketplace pieces that carry a link were stored with `https://legiit.com/marketplace`: every piece of a campaign was given the product's own page, and the plan's words were read by nobody. The Command Center plan names `https://legiit.com/command-center/start`, which is that product's own page, so its pieces were right by coincidence.
2. **The plans cite inside their sentences, and the writers were not told what the citations mean.** "Give the e1 buyer a useful thread to read", "using the e1 request (home improvement, New Jersey) as the worked example", "the supplement store operator in e1, e2 and e3 or the dropshipping operator in e4". A bracket that holds only ids is taken out when a plan is stored and the screens turn the rest into words with a link to the quote (D-088). The strategist and the copywriter are handed the campaign's title, idea, audience, positioning, the piece's job and its angle as stored, ids and all, and nothing that says what e1 is. The copywriter was never given the statements a plan rests on.

**Decision.**

1. **A campaign's piece links to the verified page its plan names** (`plannedPage` in `src/engine/pipeline/planned-page.ts`): the page named in the piece's own purpose or angle; where they name none, the one page the whole plan names. Only a page the directory holds as a healthy buyer page of the product counts, spelled as the directory spells it. Where the plan names no such page, or names several and the piece none, the product's own page is used as before. A piece that carries no link stays without one.
2. **A piece stored before the rule is brought in line when it is written** (`src/engine/pipeline/produce.ts`): its work order and its opportunity are given the plan's page before anything reads the destination, so the seller-rule check, the tracked link and the record all see the same page.
3. **The campaign reaches its writers in words** (`strategyFor` in `src/engine/pipeline/brief-context.ts`): each id in the title, idea, audience, positioning, the piece's job and the piece's angle reads as it does on the campaign's screen ("statement 1", "search figure 5", "fact 61"). Only what the plan stored beside itself is read, and the stored plan, the stored angle and the screens are unchanged.
4. **The copywriter is given the cited lines beside that text.** Its brief's `campaign.research` holds the items the text points at, one line each, at most eight: the person's own words, who was speaking, where and when; a search with its figures; a fact with where it was checked.
5. **The strategist reads the cited statements in its evidence.** They come first, in the order of their numbers, each with its number beside who was speaking ("a site owner on a forum (statement 1)"). Its input keeps exactly the shape its model test covered: no field is added to it.
6. **A label never reaches a piece.** The copywriter's own check fails a piece that shows a label of its brief's research lines (`reference_label`), and the piece is sent back like any other defect; the copywriter's instructions say what the lines are for, that their figures are not verified facts and are not stated, and that the person behind a line is never quoted or named. The check's version moves to `copywriter/10`.
7. **A role's tested shape is pinned.** A model's certificate covers the role's tools, the shape of its input and output and the version of its checks, as well as its instructions. The first form of this change added the research lines to the campaign schema the strategist and the copywriter share: that alone would have ended the strategist's certificate and started the strategy test again at the next deploy (the first one cost $3.83, more than the account could carry beside the writing test), and no check said so. It was found before release by recomputing every certificate against production's. The lines now sit in a schema of the copywriter's own (`CampaignBrief`), and `tests/unit/roles/tested-shape.test.ts` holds each role's value, so a change that would have a capability tested again fails a unit test first and has to be recorded on purpose.

**Not done.** The planner is not asked for a destination field of its own, and the marketing lead and the planner still write ids into sentences: both need their instructions changed and their test paid again, and stay in the one batch recorded in BUILD_STATUS.md. The strategist's instructions and its input shape are unchanged, so its test is not repeated; it is not given the lines for a search figure or a fact its campaign's text cites, because its input has no place for them (the copywriter has them), and a field for them belongs in that same batch. A page a plan names that the directory does not hold as healthy is never linked: the search figure behind the Marketplace plan points at `https://legiit.com/categories/seo/backlinks`, which the directory does not hold, so the pieces go to the category the plan names. No test case was added to the model check: the check that keeps a label out of a piece is code, and it runs on every piece.

**Evidence.** `tests/unit/engine/planned-page.test.ts` (the piece's own page first; the two production plans as stored; an address that is not verified, several pages, no plan). `tests/unit/roles/research-labels.test.ts` (the labels read from the lines; a piece that shows one fails, in text or title; other numbers and a brief with no research pass). `tests/db/campaign-pieces.test.ts`, "link to the verified page their plan names, and their writers read the plan's research in words, never its ids": two pieces stored with the product's own page are written with the plan's page, on the work order, the opportunity and in the piece; the strategist's and the copywriter's prompts hold no id; the copywriter's holds the statement and the search figure as lines; the strategist's holds no such lines and has the cited statement first in its evidence, marked with its number, ahead of an uncited one; a piece whose text shows a label is sent back and never becomes a draft. `tests/unit/roles/tested-shape.test.ts`: every role's value equals the deployed revision's except the copywriter's, which this change means to test again (checked by computing both revisions' values side by side).

**Trigger to revisit.** A plan that names more than one page for one piece, or a planner that is given a destination field: the field then decides. The directory verifying subcategory pages: a plan can then name a narrower page and it will be linked. `reference_label` appearing often in the copywriter's records: the instructions, not the check, then need the work.

## D-093 One numbering on a page and in a role's input: the strategy's sentences are carried into the plan's numbering, and a piece that waits for a model's test says so (2026-12-26)

**Why.** The brief asks that findings can be drilled into ("Allow me to drill into supporting evidence"), that the useful research is preserved through the writing, and that it is clear which activities are operating, preparing work, waiting or blocked. Both campaign pages were read against production's records on 2026-12-26, before any piece was written.

**What production showed.**

1. **Two numberings on one page.** The strategy and each campaign plan are given their own lists of statements, search figures and facts, and each list is numbered from 1. The strategy's reason for a campaign ("e7 is an open buying request on Legiit's own forum...") was shown on the campaign's page with the plan's list beside it, so "Statement 7" there linked to a different person's unrelated statement (the plan's seventh), and "What it cites" listed that statement as cited. The forum request is the plan's statement 1.
2. **The planner was handed both numberings without being told.** Its input held the strategy's sentences (the reason, the theme, the audience, the positioning) with the strategy's ids next to its own list. The Marketplace plan's research summary says so in its own words: "The strategy text cites the forum request as e7 and slightly different s5 figures; the ids and figures in the supplied data are used here." The planner coped; nothing made it.
3. **The writers were given the strategy's sentences as stored.** `strategyFor` put the positioning, the audience and the theme into words for the campaign's own text (D-092) and passed the strategy's own sentences through with their ids.
4. **A piece was said to be written when it was waiting.** Every planned piece with nothing written showed "Overvoid is writing it now." Its writing job was deferred: the model chosen for writing has to pass its test with the present instructions first, and at 08:35 UTC that test stopped for credit.
5. **A campaign with its plan on the page was labelled "Being planned".** A campaign stays proposed until its pieces are written, so that a person decides with the pieces in front of them. Both campaigns showed "Being planned" above eleven written sections, the Strategy screen said "Its plan is not written yet", and the decision card said it could be decided "once its plan is written".

**Decision.**

1. **A sentence written against one list is carried to another before it is read with it** (`carriedCites` in `src/web/dashboard/cited.ts`). An item both lists hold takes the reader's own id: a statement is the same by the finding it came from, a search figure by its query and page, a fact by its key. An item the reader's list lacks is said in words with where it is numbered ("statement 9 in the strategy"), so it can never be taken for a line of the reader's list. A range is written out.
2. **The planner reads one numbering** (`plannerInput` in `src/engine/pipeline/strategy-campaign.ts`): the reason, the theme, the audience and the positioning are carried into the list it is given. Only the values change. The planner's instructions and the shape of its input are as its model test covered them, so that test is not repeated.
3. **The reason is stored beside the plan as the planner was given it** (`inputs.reason`). The strategy's own sentence (`seed.whyNow`) is never changed: the Strategy screen shows it with the strategy's numbering.
4. **A campaign's page and Ask Overvoid read everything about the campaign in the plan's numbering** (`campaignWording`; `CampaignView.wording`). For a plan written before this rule, the reason is carried when it is read, to the same words. In such a plan an id is read as the strategy's ("statement 7 in the strategy") and kept out of "What it cites" only when all of this holds: the strategy's reason uses it, the plan's list has that id for a different item, and none of the plan's own lists of cited ids uses it. That is the one remark in the Marketplace plan. A campaign with no plan yet has no numbering of its own and is read as the strategy wrote it.
5. **A campaign piece's writers read the strategy's sentences in the plan's numbering** (`strategyFor`), with the lines they cite added to the research lines while there is room. A piece that belongs to no campaign reads them in the strategy's own words. No id reaches either.
6. **A piece that waits for a model's test says so** (`pieceWait` in `src/web/dashboard/work-blockers.ts`; the campaign page). While a kind of model work a piece passes through has no tested model, a piece that waits to be written reads "It is not being written yet", with the reason the Overview gives for the same wait (the test is under way, it stopped for credit, or it ended in a problem) and the same link to the fix. Where several kinds of work wait, the reason that needs someone to act is given first: credit, then a problem, then a test that is simply under way. It is said only of a piece whose work order is still queued: one a writing job has taken up is being written, and one that is written or set aside waits for nothing. Where no reason is known nothing is claimed.
7. **A campaign whose plan is written says what its pieces are doing** (`CampaignView.pieces`; `piecesWords` in `src/app/(app)/strategy/parts.tsx`). In place of "Being planned", on its page and in the Strategy screen's list: "Writing its pieces", or "Pieces wait for AI credit" or "Pieces waiting" with the same reason as its pieces give. Its decision card says the plan is written and that it can be decided once its pieces are written as private drafts. A campaign with no plan yet keeps "Being planned" or what its plan waits for, as before.

**Not done.** Stored records are not rewritten: the two plans in production keep their text, and what changes is how they are read. The marketing lead and the planner still write ids into sentences; that needs their instructions changed and their test paid again, and stays in the one batch recorded in BUILD_STATUS.md. The credit rule that stopped the writing test (D-077, point 4) is unchanged: it keeps back what the work already running needs for 72 hours, and loosening it in the middle of a shortage would spend that. Research reading is still not held back for credit (D-086).

**What it cost to find out.** The writing test as corrected in D-091 ran at 08:34 UTC. The first choice passed all 21 practice answers. On the held-out set one answer of 13 failed: a 300-character post came out at 316 characters, counted as its platform counts it, which is a real miss by the writer. The second choice needed two repair notes on the practice set and then passed it; a held-out result belongs to the instructions it was earned under, so the first choice was started again under the notes and had answered 6 of 21 when the run stopped for credit at 08:35:49, with $2.22 at the provider against $2.14 kept for running work. The attempt had cost $1.15. In the same quarter of an hour research reading caught up on the eight scheduled runs that had found nothing to pay with overnight: 165 pages read for $1.43. Each answer by the first choice costs about $0.022 under the present instructions, nearly twice the earlier estimate.

**Evidence.** `tests/unit/web/cited.test.ts` (items both lists hold; items only one holds; ranges; text with no id; the production remark; a plan with the reason stored; a campaign with no plan). `tests/db/campaigns.test.ts`, "hands the strategy's sentences to the planner in the planner's own numbering...": the planner's input cites only ids of the list beside it and still parses as its tested input; `inputs.reason` equals what it was given; the stored `seed.whyNow` is unchanged; the campaign page reads the reason in the plan's numbering and Ask Overvoid says the same words; a plan without the stored reason reads the same; a campaign with no plan reads as the strategy wrote it. The same file, "says why a piece is not being written...": the wait is reported while the writing model has no valid certificate (test under way, then stopped for credit); credit is given before a test that is only under way for another kind of work; nothing is reported for a piece that is set aside, for one a writing job has taken up, or once the model has passed; the campaign's own state is the same on its page and in the list, and is given only while it is planned and not yet up for a decision. `tests/browser/strategy.spec.ts`, on a phone and on a computer: a queued piece reads "It is not being written yet..." with the link to the credit blocker and not "Overvoid is writing it now"; the campaign's badge reads "Pieces wait for AI credit" on its page and in the list, and its decision card says the plan is written. `tests/db/campaign-pieces.test.ts`: the strategist of a campaign piece reads the strategy's positioning, audience and theme in the plan's numbering; neither the strategist's nor the copywriter's prompt holds an id of the strategy; a piece of no campaign reads the strategy's own numbering in words. `tests/unit/roles/tested-shape.test.ts` passes unchanged, so no certificate ends with this release.

**Trigger to revisit.** A planner or a marketing lead that no longer writes ids into sentences (the batch above): the carrying then has nothing to do and the old-plan rule can go once no plan from before 2026-12-26 is shown. A page that shows items of two lists on purpose: it then needs both numberings named, not one.

## D-094. A private draft is written without waiting for the writer's model test (2026-12-26)

**Owner instruction (2026-12-26):** "Remove comprehensive model qualification as a prerequisite for generating PRIVATE DRAFTS. Use Claude Fable 5.2 as the preferred writer." Private content generation must not be held up by platform-specific requirements, tests for unused platforms such as Bluesky, research, strategy refreshes, model comparisons, the qualification of unrelated capabilities or missing publishing integrations.

**What production showed.** Six private previews had waited since the campaigns were planned. The writing test's first choice, Fable 5.2, passed all 21 practice answers and then missed one held-out answer: a 300-character Bluesky post that came out at 316 characters. That one platform's length rule kept every landing page, article, forum topic and X post from being written, and the test then stopped for credit.

**Decision.**
1. For a private preview (a work order that is never sent), the writer and the localiser are asked without a certificate when none is held: the listed models in the owner's order, so the first listed writer, Fable 5.2, writes (`draft` in `src/roles/select.ts`, `src/roles/harness.ts`; passed by `src/engine/pipeline/produce.ts` only when `wo.preview`).
2. The exemption is for writing alone (`DRAFT_CAPABILITY`). The roles that check facts, rules and recruitment, the brief and the editor are asked only of a tested model, as before. Every code check on the piece (length for its own channel, claims, links, recruitment) is unchanged.
3. The record says so: such a run has `certified = false`, and its selection reason reads "writing a private draft without a certificate for this work".
4. Work that can be sent is unchanged: it needs a tested writer, and the certificate is still checked. A private preview stays permanently unsendable.
5. The screens no longer say that a piece waits for the writing test (`PIECE_WORK`).

**Not done.** The model test itself is unchanged and no test was started for this change. It stays stopped for credit under the existing reserve and resumes by itself when credit allows. The Bluesky case still decides the certificate for work that is sent; narrowing it to Bluesky is left for later.

**Evidence.** `tests/db/produce-model-ready.test.ts` (a private draft waits for the editor's test but not the writer's, is written by the first listed writer and recorded as not certified; the reviewer is never asked untested; a draft at the harder level is written by a writer certified for ordinary work only), `tests/db/campaigns.test.ts`, `tests/db/model-selection.test.ts`, `tests/db/roles.test.ts`.

**Recorded for later, not fixed here.** The scheduled strategy refresh of 09:19 UTC was cut off by the provider after 300 seconds, stored nothing and was charged about $1.19 (the balance fell from $2.08 to $0.89). It is not repeated at once.

## D-095. Work waits for the model provider instead of ending; what was paid for is kept; tests and strategy refreshes no longer start by themselves (2026-12-26)

**Owner instruction, 2026-12-26.** "Five production jobs have already entered a dead state following the latest deployment. Investigate and recover them without duplicating completed work. An unavailable capability must not prevent unrelated work. Stop consuming AI credits on automated model qualification, repeated evaluations and unnecessary strategy regeneration."

**What happened.** At 09:34 UTC five campaign pieces were being written when the AI credit ran out (balance −$0.68). Each had paid for its brief and its draft (about $1.57 together). The provider refused the next call. The runner treated the refusal as an ordinary failure, and the jobs had no attempts left because every earlier wait had been counted as an attempt (7 against a limit of 5). They ended, their pieces were blocked and nothing they had paid for was kept. Over 25 and 26 December about $10 of $17 went to model tests, about $3 to strategy calls that stored nothing.

**Decisions.**
1. A model call the provider refuses for the account, or cannot be reached for, puts the job off with the wake condition `provider`, for every kind of job (`src/engine/provider-wait.ts`, `src/engine/runner.ts`). One record says so (`capability` / `provider:model`), in the words the screens read as "no credit". Rate limits, server faults and a model that is not served keep their retries.
2. A wait is not a failed attempt: a job that is put off gets its attempt back (`src/engine/jobs.ts`).
3. While a refusal for want of credit is on record, the pulse reads the balance, which costs nothing. With no credit the waiting jobs are not sent to ask again. At the first pulse with a positive balance they go on (`src/engine/tick.ts`).
4. What a model answered a job is kept until the job ends (`ov.job_answers`, migration 0058; `src/roles/harness.ts`). A later attempt of the same job that asks the same role the same question under the same instructions takes the kept answer, if the model that gave it may still do that work. A piece's choice by chance is kept the same way, so the later attempt asks the same questions (`src/engine/pipeline/produce.ts`). Role instructions, schemas and checks are unchanged, so no test is invalidated.
5. The pieces that ended are put back by migration 0058: the same jobs wait for the provider with their attempts counted afresh, and their pieces are queued again. Nothing is created twice.
6. Model tests no longer start by themselves: the `model_gate` schedule is switched off (migration 0058). Every pass on record stays valid. The owner starts a test under Accounts → AI providers and models ("Test the models now"). A fresh installation still tests once by itself.
7. New buyer statements alone no longer start a new strategy between reviews (`strategyDue`). It is written first, at the weekly review, when directions or channels change, and when the owner asks.

**Unchanged.** Every safety check, the certificate requirement for work that is sent, the reviews, the seller rule, spending approvals. No test was started and no model was called for this change.

**Evidence.** `tests/db/provider-wait.test.ts` (pieces wait instead of ending, with attempts untouched; nothing is asked while the balance is not positive; with credit back each piece is finished by its own job and the brief and the draft are not paid for again; the migration's own recovery statements put production-shaped records back, twice over without a second effect, and each piece is written once), `tests/db/strategy.test.ts`, `tests/db/engine.test.ts`, `tests/db/model-gate.test.ts`.

**Recorded for later, not fixed here.** The marketing lead's strategy call can exceed its five-minute limit, is charged and stores nothing. An old discussion can still be read as a current request (the New Jersey guest-post request of 7 June 2025). Two old `destination_check` jobs from 22 December stay ended.

## D-096. The Overview is one screen; the briefing is one press away (2026-12-26)

**Owner instruction, 2026-12-26.** "Replace the default Overview with a clean, visual executive dashboard that fits within one desktop screen. I should immediately see: Is Overvoid working? What has it accomplished? What business results has it generated? What is it actively doing? Does anything genuinely require my personal intervention?" "All existing details and advanced functionality should remain accessible on demand." "Only involve me when my personal authority or judgment is genuinely necessary. Human work belongs with the appropriate team member."

**Decisions.**
1. `/` is a new screen read by `src/web/dashboard/home.ts`: one state in words, five stages (Find, Plan, Create, Publish, Measure), six figures, one chart, what needs the reader, and the team's open work as a count by group. It holds no paragraph, no strategy text and no assignment list. The period defaults to seven days on this screen only.
2. The previous Overview is unchanged at `/briefing` ("Full briefing"), one press away. Its old section bookmarks (`/#blocked` and the rest) open there.
3. **Needs you** lists only what the reader alone can do and that holds work back now. For the owner: AI credit; credit at a provider whose permitted account is refused for want of it; a model test or a model choice, when it is what holds writing, or what holds sending once everything else is in place; decisions that the active staff roles cannot settle between them (`rolesWithAuthority`); campaign approvals only while no active staff member is a reviewer. For staff: the decisions and campaigns their roles may decide. Permissions the owner has not given, setup suggestions and open problem records are not listed there.
4. Decisions and campaigns that staff may settle are counted for the team ("To review"), not put to the owner.
5. Figures keep their meaning: "Visits earned" counts only visits through Overvoid's own links, and reads "—" when nothing measures them. The figure tiles wear no status colour; status colours are kept for the state and the stages, each with its words.
6. The layout fits a browser window from 1200×650 to 1920×950 without scrolling, and stacks on a phone.

**Unchanged.** Every reader behind the briefing, every other screen, every rule, role, permission and approval. No role, instruction, schema or validator was touched, so no model test is needed for this change, and no model was called.

**Evidence.** `tests/browser/briefing.spec.ts` (the Overview answers the five questions; the count of what needs the reader equals its rows; all of it shows without scrolling at 1440×780, 1366×650 and 1280×720; a reviewer is asked for the campaign that is theirs and not for credit; with credit refused the Overview says so once with the way to add it), `tests/browser/dashboard.spec.ts` (of three waiting decisions the owner is asked for the one that is his alone and the other two are counted for the team; a reviewer is asked for theirs; a viewer for nothing), `tests/browser/views.spec.ts`, `tests/browser/owner-views.spec.ts`. Rendered over a read-only copy of production in light, dark and on a phone.

**Not done yet.** The side menu's count and the Needs attention screen still use the wider rule, and the top bar still shows two states; they follow in the next release. (Done in D-097.)

## D-097. One state and one count everywhere; questions about the products go to staff (2026-12-26)

**Owner instruction, 2026-12-26.** "Apply the same simplicity throughout the application." "Only involve me when my personal authority or judgment is genuinely necessary. Human work belongs with the appropriate team member. I should not have to manage every assignment or investigate every problem." "No repeated information." "No unnecessary setup recommendations."

**Decisions.**
1. The Overview's state and its list of what needs the reader are one reader, `standing()` in `src/web/dashboard/home.ts`, used by every screen through `standingNow()`. The top bar shows that one state in place of the two chips (on the Overview it is hidden, because the heading says it). The number beside **Needs attention** counts exactly the items under "Needs you", not every open record.
2. **Needs attention** opens with those same items, then the decisions waiting. Setup suggestions are no longer shown there unasked; they stay under **Problems and setup**, which carries no count because nothing under it waits for the reader.
3. When credit is back at the model provider and the refusal is still on record (until the next run, minutes at most), the state reads "Working" with "Credit received. Writing resumes within minutes." and the owner is not asked for credit a second time. The balance is read once for a request, and outside the Overview only while such a refusal is on record.
4. A need or a campaign task that the marketing lead addresses to the owner goes to the marketers when it is plainly a request for information (an answer, verified facts, a confirmation of whether something is so, figures to share) and holds no word of the owner's own authority (a permission, an approval, a purchase, a contract, a decision, something done in person). Everything else stays with the owner. `departmentFor` in `src/engine/pipeline/strategy-apply.ts` applies it to new tasks; migration `0059_owner_tasks_to_staff.sql` applies the same patterns once to open, unassigned tasks written before it (five in production, checked by a read-only dry run before release). The task's key is unchanged, so nothing is duplicated.

**Unchanged.** Who may decide what (`src/core/policy/approvals.ts`), every approval and review, every role, instruction, schema and validator (so no model test is needed and no model was called), the Problems and setup view, and Team tasks itself. Overvoid still contacts nobody: a task reaches a member of staff when they sign in or when someone hands it over.

**Evidence.** `tests/db/standing.test.ts` (working; waiting for credit and asking only the owner; credit back before the record is cleared; working again; a used-up balance said early), `tests/unit/engine/department-for.test.ts` (the six kinds of request seen in production, what stays with the owner, nobody else's tasks change), `tests/browser/briefing.spec.ts` (the menu count equals the Overview's count; Needs attention opens with the same items and no setup card; one state in the top bar, hidden on the Overview), `tests/browser/views.spec.ts`, `tests/browser/dashboard.spec.ts`, and the strategy, campaign and team-task database tests.

## D-098. No model reviews a piece: written once, saved, shown (2026-12-26)

**Owner instruction, 2026-12-26.** "NO more automated content reviews. NO more editorial scoring or rewrite loops." "Content should be written once, saved and made available immediately. Stop having multiple AI agents critique, reject and rewrite everything." Then: "Finish removing the automatic content reviews and deploy the application to production immediately. Abandon every other outstanding task. NO TESTING." This replaces the independent review and the editor of D-044, D-070 and the brief's "a separate reviewer with fresh context checks every asset".

**Decisions.**
1. One switch, `MODEL_REVIEWS = false` in `src/engine/model-review.ts`. With it off, `src/engine/pipeline/produce.ts` never calls the reviewer or the editor, and asks for no rewrite (the repair limit is zero): the writer writes once.
2. A private draft is saved and shown whatever the checks in code found; their findings are kept with the version. Only a recruitment verdict keeps a draft back. Work that would be sent still goes only when every check in code passes.
3. At the send (`src/engine/clearance.ts`) only the seller-rule classifier reads the message. A clearance is its verdict alone; migration `0060_clearance_without_review.sql` drops the check that every clearance carry a reviewer's result. A piece no longer waits for a reviewing model (`rolesAhead`).
4. **Kept, by the owner's standing rules:** the seller rule with both of its checks (code and classifier), every approval (reviews A and B by people, rule C, purchases), account permissions and spending limits. Private drafts stay unsendable.
5. Existing content is left alone: nothing written before this is changed, re-read or brought back. An earlier failed review of a message still stands for that message.

**Not done, by instruction.** No test was run on this change and the tests that describe the reviewing steps were not updated; they will fail until they are. Work that Overvoid sends by itself still needs a tested writing model (D-094 covers private drafts only).

## D-099. A check the provider refused is said as that (2026-12-26)

**What happened.** The X account page read "Allowed. The first checks are still running" and "This takes a few minutes" from the first check on 25 December. The checks were not running. X had refused every one of them (five permissions, every six hours and at each change of permission) with `credits-depleted`: no API credit on the X developer account. The reason sat at the bottom of the page in the adapter's own words, the step "Add credit at X" showed a tick because later steps were complete, the summary card said the last check passed, and "Check now" checked the keys only, so a fix at the provider would not have shown for up to six hours.

**Decisions.**
1. `refusedCheck` (`src/web/dashboard/integrations.ts`) reads the failure class the adapter wrote and says it in plain words with what settles it. A capability carries that class (`failure`). An account whose checks were refused has that sentence as its summary, on its page and in the Accounts list; "still running" is left for a first check that has not run.
2. A setup step can name the refusal that reopens it (`reopenedBy`). "Add credit at X" is open again while X reports no credit, whatever was ticked, and offers the check in place of the tick.
3. The last-check line reads failed while a permission's check was refused, and each such permission reads "Check failed".
4. "Check now" also has each permission on the integration's accounts checked again at the next pulse (`queueProbes`), except after a refusal of the key itself: a credential the provider has just refused is not sent again.
5. The Overview's "Add credit" item reads the same class, not the wording.

**Not Overvoid's to do.** Credit at X is bought by the owner at X (OD-26). Nothing here changes what the account may do.

## D-100. No writing test decides what goes out (2026-12-26)

**What happened.** X accepted every permission check at 12:18 UTC once the owner had added API credit. Nothing could follow: work that can be sent was asked only of a writer holding a passed writing test for the role's current instructions (D-094), and none of the listed writers held one (`anthropic/claude-fable-5.2` was never tested for writing; the certificate of `openai/gpt-6.2-sol` was for earlier instructions). The owner stopped model qualification on 26 December ("NO more model qualification", "Remove the unnecessary restrictions preventing Overvoid from doing its job"), so no test would ever have been passed and Overvoid would never have written a piece it may send.

**Decisions.**
1. `WRITING_TEST` (`src/roles/writing-test.ts`) is off. The writers the owner listed write everything, the first listed first, for private drafts and for work that goes out alike; a run is recorded as holding no certificate.
2. At the send, the certificate a writer's copy was recorded under is not asked for (`clearanceState`, `dispatch`). Every other run in a version is still held to a certificate that stands.
3. Unchanged: the seller-rule classifier and every other non-writing role are asked only of a tested model; a version goes out only under a clearance of the exact message; a recruitment verdict is never lifted; the checks in code, the grants, reviews A and B, rule C and purchase approvals apply as before. Private previews stay unsendable.

4. A release asks for no strategy (`resyncAfterRelease`). The retry D-087 added was cut off and charged again at this release (12:33 UTC), out of the credit the first posts needed. The record that production waited for a tested writer is closed once (migration 0061) and whenever a piece is written.

**Proof.** `tests/db/writing-test-off.test.ts`: a post whose writer holds no writing certificate is written and sent once under the classifier's clearance; the classifier and the reviewer are refused without a certificate. The earlier cases that exercise certificates through the writer keep the rule switched on in their own files.

## D-101. A support request is on record and sends no alert (2026-12-26)

**What happened.** X was read for the first time at 12:18 UTC. Each mention that was a support request, a dispute or a question about selling was routed to support and opened its own notice, and every notice sent an alert: eight Slack messages in seven minutes, none of which needed the owner.

**Decision.** `support_routing` is on record only (`ON_RECORD_ONLY`, `src/engine/exceptions.ts`): the notice is written and shown in the dashboard as before, the conversation is still stopped and routed to support, and no alert is sent. Every other kind alerts as before.

**Proof.** `tests/db/alert-quiet-kinds.test.ts`.

## D-102. A mention from before the account was connected is history (2026-12-26)

**What happened.** The first read of X returned the 500 most recent mentions of the account, back to January 2024. The poll stored each as a new message and the reply classifier read each one, which was paid for. Fifteen threads were routed to support with a notice each, two old spam offers opened fee proposals, and two old complaints put their authors on the do-not-contact list. The owner was told that people were asking Legiit for help that day; nobody was. One of the 500 was written after the account was connected (23 December 2026).

**Decisions.**
1. The poll treats what was written before the account was connected (`ov.accounts.created_at`) as history: it is not stored, not classified and opens nothing (`inboundPollHandler`). An item with no usable date is kept. This holds for every inbound read on every channel. A webhook delivers only new events and is unchanged.
2. A first read is asked to start at the connection (`params.since`). X sends it as `start_time` while no place is saved, so older mentions are neither returned nor billed.
3. Migration 0062 removes the stored history: the messages, the threads that hold nothing else and the support notices for those threads; the two fee proposals lapse. The do-not-contact entries stay, because a cleanup never lifts a suppression. The model runs stay on record as spent.

**Proof.** `tests/db/old-mentions.test.ts`: of an old and a new mention the poll stores and classifies only the new one; the cleanup, run twice, removes the history and what it opened and keeps what arrived since. `tests/unit/providers/x.test.ts`: a first mentions read with a start time returns only what was written from then on.

## D-103. The plan waits for the owner, and the buttons sit where it is read (2026-12-26)

**What happened.** The owner asked why he could not approve, reject or change a strategy. He could not: a version was put to work the moment it was written, the only way to change it was a text box under Settings › Direction, each campaign was decided in a box at the bottom of its own page, and the switch that makes new pieces wait sat under Settings › Reviews and pauses. He asked for the flow to be cleaned up: two places, with the buttons where he reads.

**Decisions.**
1. **A plan (a strategy version) has a state**: waiting, approved, rejected or replaced (migration 0063). A new version is stored waiting and sets nothing in motion. The plan in use is the newest approved version: briefs (`brief-context.ts`) and the search plan (`sources-sync.ts`) read that one. Work never stops while a plan waits. Every version written before this rule became approved with no name on it, because each was in use in its time; the owner can still approve, reword or reject the one in use.
2. **Approve, Edit, Reject, owner only** (`strategy-write.ts`, and the database guard `web_plan_only`). Approving a plan approves its campaigns that nobody decided and queues one job, `strategy` with `{ apply }`, that turns its needs into tasks, prepares the campaigns he did not leave out and rebuilds the searches; it calls no model. A campaign approved with its plan goes straight to approved when its pieces are written. Rejecting a waiting plan changes nothing else. Rejecting the plan in use leaves out its campaigns that are not running yet and falls back to the plan approved before it; a running campaign is not touched. Nothing is rewritten by itself after a rejection.
3. **Edit is the owner's own wording and uses no model.** Only named text parts can change (summary, positioning statements, audiences, themes and whether each is pursued, campaigns not prepared yet), within the lengths the model is held to. What the plan cites stays: the form shows a reader's words ("statement 7") and `uncite` turns them back. Wording that recruits freelancers or sellers is refused and the refusal is on record. The model's wording is kept beside the plan from the first change.
4. **"Tell Overvoid what to change"** on the Strategy page replaces the Direction page and the Refresh button: the words are recorded as a direction and, for the owner, a rewritten plan is asked for (one paid model call). The new plan waits for approval like any other.
5. **A campaign is "Run it" or "Leave it out"**, on the Strategy page, its own page and Needs attention. It can be set to run before its pieces are written, and a running one can be stopped. A campaign the plan proposes that is not prepared yet is a switch on the plan (`left_out`); putting one back on the plan in use has it prepared.
6. **Needs attention holds everything waiting for a click**: the waiting plan, campaigns waiting, and each waiting piece. The "Approve before publishing" switch sits at the top of that list; Settings points to it. The Overview shows one line per thing waiting, each leading straight to it. `/settings/direction` redirects to the Strategy page.

**Not changed.** Reviews A and B, rule C, purchase approval and the seller rule. Approving a plan or a campaign publishes nothing: every piece still needs an account allowed to publish it and every approval that applies.

**Proof.** `tests/db/strategy-write.test.ts` (who may decide, reword and leave out; the database guard; recruiting words refused; rejecting; approving), `tests/db/campaigns.test.ts` (a new plan sets nothing in motion until approved; left-out campaigns are not prepared; a campaign approved with its plan needs no second decision; a newer waiting version takes nothing over), `tests/unit/web/cited.test.ts` (a reader's words lead back to what they cite).

## D-104. A waiting post can be reworded where it is approved (2026-12-26)

**What happened.** With the flow cleaned up (D-103) the owner approves each new post under Needs attention. He could approve or reject a post there and nothing else: to change a word he had to reject it and wait for another. The flow he accepted puts Approve, Edit and Reject on each waiting row.

**Decisions.**
1. **Edit is the person's own wording, for a new post or article that waits for approval** (`action_kind = 'original'` written by a writer; `REWORDABLE_KINDS` in `rework.ts`). A reviewer or the owner writes it on the entry's page (`/items/<id>#edit`, from the Edit button on the row). No model rewrites it.
2. **It goes back through the path every piece takes** (`reworkHandler` → `produce`): length and format for the channel, the planned destination and its links, facts and offers, the seller rule in code and the seller-rule classifier. The brief (angle and action) is the one the version it replaces was written under, so no model writes a new brief. One small model call reads the wording for the seller rule.
3. **The checked wording takes the earlier version's place in the same entry** (`holdForReview`): the earlier action is voided, nobody is asked twice, and the new version waits under every approval the earlier one needed plus any the controls ask for now. Approval is then of exactly that wording (OD-18). Nothing is approved on anyone's behalf.
4. **An edit either lands in the entry or changes nothing.** Wording the checks refuse, a check that cannot run (no model, a setup wait), a piece the attempt would have retired or blocked, a job out of attempts, an entry decided meanwhile: in each case the piece is put back as it was, the earlier version stands in its entry, and the row says in words why the wording was not used (`produce` wrapper, `refuseEdit`, `onDead`; `refusedReasons` in `read.ts`).
5. **While wording is being checked the entry is not decided** (`decide` refuses, the row shows no buttons), so nobody approves text that is about to be replaced; one edit runs at a time. A check that never comes back stops holding the entry after two hours.
6. **Wording that recruits freelancers or sellers is refused at once** on the dashboard, with the refusal on record, and again by the engine's checks whoever sends it (OD-09, OD-10).

**Not changed.** A reply, a requested item, a pitch or follow-up, a newsletter or return campaign, a change to published content and a purchase keep Approve and Reject only: each is bound to a conversation, named recipients, a live page or money, and rewording them here would change what those approvals cover. A private draft is answered on its own page as before (D-075).

**Proof.** `tests/db/rework.test.ts` (too-long wording and recruiting wording refused with nothing changed; a check that ends in a retirement puts the piece back; wording that passes replaces the earlier version in the same entry with one request, runs no strategist, and is sent once, exactly as approved). `tests/db/teach.test.ts` (who may; one job with the exact payload; recruiting wording refused and recorded; deciding refused while a check runs and allowed again after two hours; replies and newsletters not rewordable; reasons in words). `tests/browser/decision-previews.spec.ts` (the row's buttons, the edit page, what is shown while it is checked and after a refusal; a viewer cannot edit).


## D-105. A new plan only when the owner asks, never an unfinished one; search tasks rest on what Google shows now (2026-12-27)

**What happened.** On 27 December at 02:48 UTC Overvoid wrote a second plan by itself, because X had become ready to publish, for $0.89. The answer was unfinished: "what changed" read "placeholder", and it held no research, no needs and no new campaign. It was stored and shown to the owner for approval. He answered that Overvoid must not save incomplete plans or rewrite the plan without being asked. The same day he was told that nobody opened the backlinks category page out of 395 searchers, and said that is wrong. It is: the figure came from one Bing reading dated 26 September 2025, on a task whose title says Google. Search Console shows the page opened 67 times for "buy backlinks" in the 28 days to 25 December, over the four countries it returned. 18 of the 21 pages in that task came from Bing readings.

**Decisions.**
1. **Once there is a plan, only the owner's request writes another** (`strategyDue`; "Tell Overvoid what to change" on the Strategy page). A changed account, a direction, the team's guidance, new evidence and the weekly review start none. This replaces the triggers of D-095. A scheduled run with a plan on record ends at once and reads nothing. The first plan is still written without being asked, because none exists.
2. **An unfinished answer is never stored** (`unfinished` in `strategy-apply.ts`): stand-in wording anywhere, or nothing to find out and nothing it needs from people; and, for a plan that would replace one, no theme to pursue, no campaign of its own or already on record, or no word on what changed. The plan in use stays, the Strategy page says what was missing, and nothing pays for another try until the owner asks.
3. **A task about a page in search rests on Google's current reading** (`googleNow` in `team-tasks.ts`). A ticket Search Console does not bear out now is no task, whatever reading opened it. The task tells the latest figures with the search and country they are for, and says how often a page was shown, not how many people saw it.

**Not changed.** Plans already stored, the waiting version 2 included: rejecting it is the owner's. The instructions the model is given, so no model test is needed.

**Proof.** `tests/db/strategy.test.ts` (nothing but the owner's request writes a second plan; the answer production received is refused and the plan in use stays), `src/engine/pipeline/strategy-apply.test.ts` (what counts as unfinished and what does not), `tests/db/team-tasks.test.ts` (an old Bing reading makes no task; the current Google reading is told).

## D-106. The first email is drafted before there is a list or a permission (2026-12-27)

**What happened.** Overvoid asked the owner for permission to send email while it had never written one. Both email sources opened work only for a recorded mailing list, and private drafts covered only original posts, articles and pages. The owner asked whether anything had been created to send, then: "Draft the first email".

**Decisions.**
1. While no list of existing customers is recorded, `return.due` raises one finding for a first email to past customers, about Command Center (`draftOnly`, once).
2. `planPreview` writes email work as a private draft in the newsletter form, where it has a healthy page to link to. It names no account and the database refuses to send it, as with every private draft.
3. The draft asks for no permission (`held` in `select.ts`). Once a list is recorded, the existing return campaign is planned for that list as before.

**Not changed.** What may be sent, to whom and with whose approval.

**Proof.** `tests/db/previews.test.ts`: with no list and no permission the email is written once, can be read, asks for nothing and sends nothing.

## D-107. Nothing waits for a permission before it is drafted (2026-12-27)

**What happened.** After D-106 the owner asked why it took his word for Overvoid to write an email. It should not have: no rule of his asks for permission to write, only to send. The same fault held 21 first emails to sites, shows and events, and the free cost calculator, in production: each was "not ready" and unwritten because no mailbox may send and no site may publish.

**Decisions.**
1. A first email to an outside contact is written as a private draft (`planPreview`). It names no recipient; the page it is for is shown with it. One draft per page, whichever families raised it.
2. A page or free tool for Overvoid's own site is built as a private page, where the work is planned for nowhere else (`SITE_PREVIEW`).
3. The day's limit on private drafts (`preview.max_per_day`) is unchanged, so this adds no spending above that limit.

**Not changed.** Sending, publishing, reviews A and B, rule C and every purchase approval. A pitch that proposes the owner as a guest is only a draft until he approves the pitch and its recipients.

**Not covered.** Replies are still drafted only where an account can read the conversation.

**Proof.** `tests/db/previews.test.ts`: one email per page is written with no mailbox, and the calculator page is built with no site permission; neither creates anything that can be sent.

## D-108. Four hold-ups of our own making removed (2026-12-27)

**What happened.** The owner asked whether there was more like D-107. Production was read for everything found and not acted on. Four causes were the application's own.

**Decisions.**
1. **Email lists are chosen by name.** The GetResponse page reads the account's lists and offers a choice for each: not emailed, past customers, interested but not customers yet, or only existing sellers. Before, a person had to type a coded line with the list's hidden id. Only names are read to fill the page; no contact is. Nothing is sent until the person presses Allow. The coded field stays for other providers, where the lists cannot be read, and where a recorded audience says more than the choice can.
2. **Web searches go on when credit returns.** A search refused for want of credit waited for its next interval, up to a day. Now the first pulse that sees credit makes it due.
3. **A new calculator page links to the whole SEO category.** It had taken the first SEO page in the list, press release distribution.
4. **An issue is sent from the account's default From address** in GetResponse where none is recorded for the account. The send needed that address's hidden id, and no screen could record one, so every issue would have failed.

**Not changed.** Every permission, review and purchase approval, the two posts a day on X, and the three private drafts a day (measured on 2026-12-27: about $0.22 of model work each). The calculator draft that already exists is left as it is: the owner's instruction is to leave existing content alone.

**Proof.** `tests/db/web-search.test.ts`, `src/core/email-audience.test.ts`, `tests/unit/providers/getresponse.test.ts`, `tests/browser/email-lists.spec.ts`.

## D-109. Articles from what buyers search for (2026-12-27)

**What happened.** The owner said the app only writes a few emails and X posts. Production had no article idea at all. The editorial source needed two sources to use the same words, which had not happened. The Search Console read kept the rows with the most clicks and dropped the searches Legiit does not win. What search data did produce was only changes to existing posts, all parked.

**Decisions.**
1. The Search Console read also keeps each search of two words or more whose best Legiit page is past the first ten results: at most 1,000 a reading, most shown first, stored once a month. It reads the current period once more to collect them.
2. The editorial source turns them into article ideas: one per service Legiit has a category for, most shown first. Left out: searches with no buying word, searches for jobs, free things, courses or software, recruitment wording, Legiit's own name, and searches a post already answers.
3. The articles are private drafts for the blog, which people manage. Existing posts are not touched.

**Not changed.** The three private drafts a day, every permission, review and purchase approval.

**Known limits.** The word lists are a labelled starting choice. The blog is published by people, so an article reaches readers only when someone posts it.

**Trigger to revisit.** The first production reading, and what the articles bring.

**Proof.** `tests/unit/providers/gsc.test.ts`, `src/families/sources.test.ts`, `tests/db/previews.test.ts`.

## D-110. Every channel in one pass (2026-12-27)

**What happened.** The owner asked for all channels to be fixed in one pass. Each was read in production from finding to counting visits.

**Decisions.**
1. **A finished article goes to the people who run the blog.** Each article draft becomes one to-do for the writers, with the draft ready to copy. It closes by itself when the blog feed shows an article with nearly the same title, and names its address.
2. **Legiit's own new articles are promoted.** Posts and newsletters used only what Overvoid had published itself. They now also use articles the team published: the last seven days for posts, and since the last issue for newsletters. A post leads to the article, once that page was checked. An old article somebody edited is not new, and one worded to find sellers is left out.
3. **X is searched in words people use.** "need video" became "need a video editor", per service category. Reposts and replies are left out. Searches no longer asked are switched off, never those a person added.
4. **What X reads cost stays where it was.** Better words find more posts and X bills each one ($0.005). Each search reads at most ten posts, once a day: at most about 140 posts, $0.70 a day. The busiest day before was 112.
5. **A post carries a link unless it is part of the recorded test share.** Before any result, half of all posts went without one.
6. **Channels take turns for the day's private drafts.** The limit stays three. Before, one channel could use all three.
7. **The missing-visits alarm** counts silence up to the start of the last analytics reading, not up to now. It closes once visits arrive again, and a failing-page ticket closes once the page opens.
8. **The low-credit notice** is checked hourly while it is open, so it goes after credit is added.
9. **Where a site's owner is.** When neither the page nor its contact page says, one more page is read: terms, privacy or about. Most of the contacts found were skipped only for this. The contact rules are unchanged, and a refusal of unsolicited mail on that page counts.

**Assumption.** An article on Legiit's blog is judged as work for Legiit's own audience (relevance 0.8), a labelled starting choice until visits show otherwise. Who reads it stays unknown.

**Not changed.** Every permission, review and purchase approval, the two posts a day on X, the three private drafts a day, and all existing content.

**Trigger to revisit.** Buyer needs found per X post read, and visits per post with and without a link.

**Proof.** `tests/db/channels.test.ts`, `tests/db/sources.test.ts`, `tests/db/previews.test.ts`, `tests/db/balances.test.ts`, `tests/unit/providers/web.test.ts`, `tests/unit/engine/exploration-size.test.ts`, `src/families/sources.test.ts`.

## D-111. Ten private drafts a day (2026-12-27)

**Decision (the owner's, "Raise it to 10").** The limit on private drafts goes from three to ten in any 24 hours, shared by all channels, which still take turns (D-110). Drafts measured about $0.22 of model work each that day, so about $2.20 a day at most. Migration 0065 records it as a new version of `preview.max_per_day` and touches nothing else.

**Not changed.** The two posts a day on X, and every permission, review and approval.

**Proof.** `tests/db/previews.test.ts`.

## D-112. Forum posting on (2026-12-27)

**Decision (the owner's, "Forum posting on").** The Legiit forum account may start topics and reply in them. Its saved permission of 2026-12-23 held only reading. He was told the change would be made directly in the live database, since the development session cannot sign in as him, and chose it. Migration 0066 adds the two operations, keeps the rest of the permission, and says in the audit record how it was made.

**Not changed.** Conversation review and "Approve before publishing" are on, so each topic and each reply still waits for a person. No other account's permission is touched. This is no standing leave to change permissions this way: each one needs his own word.

**Proof.** `tests/db/forum-posting.test.ts`.

## D-113. Emails become drafts a person sends; no public pages of Overvoid's own (2026-12-27)

**Decision (the owner's).** "I don't want overvoid sending email yet. it can make segments and save emails as draft but I want a human to review them." and "I don't want overvoid having public pages?"

**Email.** A new GetResponse permission, `getresponse.drafts.save`, saves each finished private email draft in GetResponse as a draft (`NewNewsletter.type` "draft"). For an email to past customers it first makes a segment (`POST /search-contacts`): subscribed people on the lists he names whose last click is two months old or older. Two months is the widest rolling period GetResponse itself offers for last click (`last_2_months`); it is a starting point the reviewer can change on the draft. The request always says "draft", and the adapter has no call that sends one. Both calls were read in GetResponse's own API reference on 2026-12-27 and tested against the test double only; neither has run on the live account. A rewritten or edited draft is saved again as a new one. The separate permission to send stays unticked, and is his.

**Pages.** Overvoid writes and plans no landing page, comparison page or free tool of its own: the form is gone from campaign planning, private drafts no longer fall back to it, its setup card and its developer request are no longer put forward. Work already written is left as it is. The provider code stays, unused, and nothing public ever existed.

**Not changed.** The private draft inside Overvoid still can never be sent, and the database still refuses it as an action's content. Reviews, other permissions and the blog, which his team runs.

**Proof.** `tests/unit/providers/getresponse.test.ts`, `tests/db/previews.test.ts`, `tests/db/campaign-pieces.test.ts`.

## D-114. Overvoid's own pages are back on (2026-12-27)

**Decision (the owner's).** "I am ok with overvoid creating them I just thought you meant they'd be part of overvoid". This replaces the "Pages" part of D-113, which had read his question as a refusal. Landing pages, comparison pages and free tools are planned and drafted again as before D-113, and its email part stays.

**What they are.** Public pages at a Legiit web address, separate from the private dashboard. They stay private drafts until that address exists (one DNS record) and he permits publishing there.

**Proof.** `tests/db/previews.test.ts`, `tests/db/campaign-pieces.test.ts`, `tests/db/channel-states.test.ts`.

## D-115. Past customers can be a GetResponse segment (2026-12-27)

**Decision (from the owner's correction, "i dont have a list that is specifically past customers we have segments for lapsed customers").** The GetResponse permission screen now shows the account's own segments by name, and one can be chosen as the past or lapsed customers. Drafts to win customers back are saved on that segment exactly as it is, and Overvoid makes no segment of its own then. The draft belongs to the segment's first list, as GetResponse requires every message to belong to one. Where no segment is chosen, D-113 stands.

**Not changed.** Overvoid reads the segments' names and the lists they draw on, never who is on them. A segment therefore serves drafts only: a newsletter Overvoid would send itself still needs a list. Nothing is sent.

**Proof.** `src/core/email-audience.test.ts`, `tests/unit/providers/getresponse.test.ts`, `tests/db/previews.test.ts`, `tests/browser/email-lists.spec.ts`. Tested against the test double; not yet run on the live account.

## D-116. A draft is saved even when nobody is chosen to receive it (2026-12-27)

**Decision (the owner's, "why would drafts not get saved ... they should still get written").** With the permission given and no list or segment chosen, every finished email is still saved in GetResponse as a draft. It names no recipient, its name says "(choose who gets it)", and the account's default list only holds it, since GetResponse requires every message to belong to one. The person picks who gets it when they check it. This replaces "nothing is saved where no list is recorded" in D-113.

**Not changed.** Nothing is sent, and no recipient is guessed. A draft already saved is not made again when a segment is chosen later; new ones use it.

**Uncertain.** GetResponse's reference (read 2026-12-27) requires `sendSettings` on a draft and none of the recipient fields inside it. Not yet run on the live account; a refusal would show on the draft's page in Overvoid.

**Proof.** `tests/unit/providers/getresponse.test.ts`, `tests/db/previews.test.ts`.

## D-117. Overvoid reads who is on a list only when it sends to that list (2026-12-28)

**Decision (from the owner's question about the "Read who is on each list" box, "Why even have this if you want me to not use it").** The box is gone. Overvoid needs a list's members only to choose the recipients of a newsletter it sends itself, or to leave out people already on a list it adds to. So that read is now allowed together with those permissions and goes when they go. Until then it copied every contact on every list of the account once a day, whatever else was permitted.

**Now.** Without one of those permissions no contact is read, even where an earlier permission still names the read. With one, only people on the lists chosen on the permission are kept, so a list that is not Legiit's never enters Overvoid. Nothing had been copied before this change (read from production, 2026-12-28 06:16 UTC).

**Proof.** `tests/db/contacts-sync.test.ts`, `tests/db/grant-operations.test.ts`, `tests/browser/email-lists.spec.ts`, families 14 and 20.

## D-118. What a post on X is, told by code before anything is stored or paid for (2026-12-28)

**Decision (from the owner's correction, "it needs to get better at understanding x / There is no reply to any anything").** X's list of mentions holds every post with the account's name in it. Overvoid now takes one as said to Legiit only when it answers one of the account's own posts or puts a question to it by name. People answering each other, tags, thank-yous and posts by Legiit's own people (@cmwalker, @legiitcom) are left alone. In search results, a post is read as a buyer only when its writer asks for work to be done: replies, reposts, freelancers' advertisements, people looking for work and posts that collect email addresses are dropped without a model call. Repeated needs count people, not posts. The searches ask "need", "looking for", "recommend" and "know a good"; "hire" brought only advertisements and advice.

**Cleaned up (migration 0067).** The wrong conversations are closed with their notices, the misread findings are withdrawn with the reason, and ideas resting only on them are retired. No content, permission or decision was touched.

**Limit.** The rules are wording rules, checked on 25 posts Overvoid had counted as buyers (18 now dropped, the rest kept). A new kind of advertisement can still get through.

**Proof.** `src/core/x-posts.test.ts`, `tests/unit/providers/x.test.ts`, `tests/db/one-place.test.ts`.

## D-119. Needs attention is the one page to look at (2026-12-28)

**Decision (the owner's: "this should show the original comment, I have no context otherwise", "why aren't email drafts that need approval under needs attention", "team tasks gives me another place to have to go look").** A waiting reply shows who wrote the original, its text and a link to it, above Overvoid's answer. Finished email drafts are listed there until somebody approves, edits or rejects them; approving sends nothing. The team's open jobs are listed there too, and Team tasks is no longer in the menu (its page stays for old links and finished jobs). Each inbound message now keeps its own address; inbound accounts are read once more so messages already stored get theirs.

**Not changed.** Reviews A, B and the owner's option decide what waits, as before. Overvoid still sends no email.

**Proof.** `tests/db/one-place.test.ts`, `tests/browser/one-place.spec.ts`, `tests/browser/briefing.spec.ts`.

## D-120. An opportunity can be gone after or dropped, and Activity shows Overvoid's own work (2026-12-28)

**Decision (the owner's: "i cant do anything on the opportunities page", "it seems like the only hting in the activity tab is stuff i did").** Each open opportunity has "Go after it" and "Drop it". Going after one puts it first: it is written at the next pass, outside the account's daily number and past its score, because a person's explicit choice outranks a starting assumption about volume. The seller rule, the checks and every approval still apply, and the time between posts still holds. A change to a published page can only be dropped, since the team makes those. Activity opens on what Overvoid did by itself, day by day: how often it looked, what it found, wrote, sent and planned. What a person wrote is not claimed.

**Proof.** `tests/db/one-place.test.ts`, `tests/browser/one-place.spec.ts`.

## D-121. People asking right now get an answer; junk and impossible ideas take no place (2026-12-28)

**Decision (from the owner's "That's still not enough work is it", read against production the same day).** Of 370 ideas counted as worth doing, 226 were clips of YouTube videos whose files Overvoid does not have, so each day's one YouTube place went to a clip that could not be made, and dozens were popular videos about nothing Legiit sells. Meanwhile 11 people had asked on X in about a day for work Legiit does, and none was answered.

**Now.**
- **People asking.** Each person asking on X for work Legiit lists gets a written reply, shown first on Needs attention with their own words. X lets an app reply only to people who wrote to the account first (`src/providers/x/adapter.ts`), so a person posts it: one press opens X's reply box with the text in it. This is the assisted route of the plan (section 3, X) and the owner's instruction that finished content is offered for manual use where automatic publishing is unavailable. The request no longer becomes a general post. One person gets one answer. It closes when posted, skipped or out of time.
- **How many.** These replies count apart from the other private drafts, up to the same recorded number a day (`preview.max_per_day`, 10). At about $0.22 a draft that is at most about $2 a day more; unverified for replies this short.
- **Clips** wait until the video's file is on record and take no place of the day.
- **Subject.** A listening find that matches no product, or a video about nothing Legiit's customers do, stays below the relevance every item needs.
- **Unread drafts.** A kind of draft with a full day's number still unread gets no more; its places go to the other kinds, such as blog articles.

**Not changed.** Review A, the seller rule, posting limits and every permission. Overvoid itself sends none of these replies: they are private drafts the database refuses to send.

**Uncertain.** X's web link that opens a prefilled reply was not tried from here. Whether these replies bring visits shows in the tracked link of each.

**Proof.** `tests/db/one-place.test.ts`, `tests/browser/one-place.spec.ts`.

## D-122. Every kind of work gets done, and what needs no writing is finished at once (2026-12-28)

**Decision (from the owner's "its not about watching them... NOTHING IS GETTING DONE").** Read against production: 18 articles on what buyers search for had never been written. Ideas are looked at once a day, at 07:18 UTC; the ten private drafts of the day before had been written between 10:03 and 12:03, so the look found the day full and passed every one over until the next morning. Eight of those ten were first emails nobody can send yet. And 217 published articles link to no Legiit page; only five at a time became a job, without saying which words to link.

**Now.**
- **A place that opens is used at once.** An idea that finds the day full is looked at again when the next place opens.
- **The least-served kind first.** The kind with the fewest finished drafts waiting to be read is written next, so articles come before more emails. The daily number the owner set (10) is unchanged.
- **Ready-made links.** For each article without a Legiit link, code finds the exact sentence, the words and the service page (`src/legiit/link-edits.ts`): at most three an article, only pages the directory holds as healthy for buyers, never in a warning or in a line that speaks to sellers. No model, so no AI cost. A trial on the 217 stored articles gave 318 links in 151 articles. They are one job for the team, with a list (`/content/links`) and a download. An article leaves when Overvoid reads a Legiit link on it.

**Not changed.** Overvoid does not edit the blog; the team runs it (review B, the blog has no connection). No permission or limit was raised.

**Uncertain.** Whether readers follow these links is not measured yet.

**Proof.** `src/legiit/link-edits.test.ts`, `tests/db/one-place.test.ts`, `tests/db/previews.test.ts`, `tests/browser/one-place.spec.ts`.

## D-123. The biggest work first: one big campaign a week, and everything pushes it (2026-12-28)

**Decision (the owner's two orders of 28 December 2026, kept word for word in CLAUDE.md).** The first removed the throttles and set daily minimums for every channel. The second, an hour later, replaced those minimums: counting pieces had made easy work win. What could reach the most buyers now comes first.

**Now.**
- **Picking work.** How many buyers could see it is the largest part of the score (`src/core/scoring.ts`); evidence is a small bonus; a best case under 1,000 people is left out, except an answer to somebody asking to buy. The best case of a page is the searches it answers, 30% of them (the first result), for six months.
- **One big campaign a week** (`ov.big_campaigns`, `big-campaigns.ts`). Three are put to the owner on Needs attention, each with its best case; he picks one, or the biggest is built after 24 hours. The first three: The Real Price List, Did You Get What You Paid For?, Who Does AI Recommend? A campaign has no upper limit of pieces: its own searches each get pages, articles and posts, and its own pieces cover the rest.
- **Every day** (`daily-output.ts`): 50 pitches, 20 pages, 10 articles, 10 X posts, and email drafts for customers who stopped buying. Pages and articles come from 535 searches with their monthly numbers (Ahrefs, 28 December 2026), grouped so that one page answers one question, the campaign's groups first. Pitches go to the biggest known audience first, starting with pages that already rank for those searches.
- **True prices.** Each time a Legiit category page is checked, the starting prices it shows are kept as a dated fact (`price-facts.ts`) for the price pages.
- **Held back.** While this is in force a single find is not turned into a single piece, and nothing already published is polished.
- **Limits removed or raised (old to new):** 10 private drafts a day for all channels together to each channel's own (pitches 100, pages 40, articles 20, X 20); X posts a day 2 to 20, 432 to 30 minutes apart; forum 5 to 10, 144 to 30 minutes; YouTube uploads 1 to 10, 846 to 60 minutes; the 7-day topic cooldown to none; no stop for unread drafts; no cap on answers to buyers; least evidence 0.4 to 0; the 30-result and 14-day wait no longer applies to volume; new pages read per run 4 to 8; web searches per cycle 2 to 6; pieces per campaign 6 to no limit.
- **Briefs in code.** The day's pieces are briefed by code (`code-brief.ts`), so each costs one writing instead of two model calls.
- **The daily report** gives what was finished per channel, how many people the biggest items could reach, what is missing and why.

**Withdrawn.** The first order's YouTube and forum minimums and the code written only to fill them; the weekly rise of the numbers, which belonged to the minimums that were replaced.

**Not changed.** The seller rule, facts only from the verified list, the owner's approval switches, no spending, opt-outs, rule C. Emails to Legiit's lists stay drafts.

**Uncertain.** Every best case assumes the first place in search for every phrase it names; nothing has been measured yet. The audience of most sites, shows and channels is not known: those come after the known ones and are reported as not known. Pages can be read by the public only once the team publishes them or the marketing site has its address.

**Proof.** `src/engine/pipeline/buyer-searches.test.ts`, `src/core/core.test.ts`, `tests/db/daily-output.test.ts`.

## D-124. Three new big campaigns every Monday, from a weekly study of the market (2026-12-28)

**Decision (the owner's second order of 28 December 2026: "Every Monday, bring me 3 big, very different campaigns", "Build whatever you need to study competitors and their reviews").** The first three were written by hand. From now on the app does it.

**Now.**
- **Sunday, the study** (`market-study.ts`, `ov.market_notes`): 22 web searches through the search already connected. What companies with the same buyers put effort into (guides, reports, free tools, partners, sponsorships, launches; 16 companies, four a week in turn), what customers complain about, and what is changing in how businesses hire. It counts in how many weeks a thing is seen, which is how the app knows a company keeps doing it. No new key. About 11 cents a week.
- **Monday, the campaigns** (`campaign-ideas.ts`, the role `proposer`): one model call designs three from those notes, what buyers search for and how earlier campaigns did, each with the five answers. Turned away in code: a best case under 10,000 people in six months, fewer than fifty pieces, two that reach the same buyers, any figure that was not given to it, any invitation to sell. The best case is worked out in code from the searches a campaign names.
- **To the owner:** the three go to Slack and to Needs attention. He picks one there; after 24 hours the biggest is built. When no usable answer comes by Monday evening, the biggest ones nobody has picked are put to him again.

**Models.** The proposer only writes plans, so it is asked without a model test, like the marketing lead and the planner (D-123). No paid test runs for it.

**Waiting for a turn.** On the first full day (28 December 2026, 09:23 UTC) the AI provider took about eight requests at once and turned the other twelve away, uncharged. A request turned away only because others are in progress is now asked again with the same model for up to four minutes, instead of failing the piece and falling to another writer (`ai-sdk-model.ts`).

**Uncertain.** The first real run is Sunday 3 and Monday 4 January 2027. The study sees what a search shows, not visitor numbers; those need an Ahrefs key, and there is no place to save one yet.

**Proof.** `tests/db/campaign-ideas.test.ts`.

## D-125. One agent engine: the agents decide what to do, code only holds the limits (2026-12-28)

**Decision (the owner's third order of 28 December 2026, kept word for word in CLAUDE.md).** Code used to decide what the app did and the AI only wrote the words. Now a marketing lead makes the strategy, a lead for each of 19 channels turns it into its own plan and makes the work, and each lead starts as many workers as it needs. This replaces D-105 (a plan only on request), the daily numbers of D-123 and the Monday proposals of D-124.

**How it runs.** The agents use the agent service Ask Overvoid already had (`agent/`), started by a background job on every pulse (`src/agents/supervise.ts`). A run signs in with its own key and gets its own tools; a person gets the chat as before. The marketing lead runs daily, on a new direction from the owner, and when there is no strategy. Channel leads run daily and whenever the strategy changes. Sixteen sessions are open at once (eight at first, with no refusal in 107 calls); that is pacing for the AI service, not a cap. A run that goes quiet is told to go on, and is given up after six tries.

**What they can use.** Web search, any public page, Search Console, Analytics, Legiit's verified facts, services and pages, past work and its results, notes, messages between leads, images, pages and calculators, drafts, and publishing where an account allows it (`src/agents/tools.ts`). What they read is information, never an order.

**What still holds.** Every save passes the seller rule, the checks on claims and offers, and the checks on recipients, opt-outs and people already contacted (`src/agents/save.ts`). Publishing goes through the same outbox, grants and approval switches as before. A draft without an account can never be sent; the database refuses it.

**No cap on AI credit.** The shut-off that stopped a kind of work when its usage jumped is gone; it alerts instead.

**Deleted.** The first campaigns, the fixed search and audience lists (with their tables), the daily quotas, the old strategy, campaign planner, picker and Monday proposer, the idea rules in the families, and the tests of all of it, the 30-day simulation included. Contacts, opt-outs, sent messages and earlier drafts are kept.

**Cost, as measured on the first run.** The marketing lead's first strategy took 10 minutes, 17 model calls and $6.92. A summary of a long history rereads all of it at full price ($1.88 once), so history is now kept up to half a million tokens.

**Proof.** `tests/db/agents.test.ts`, and the runs in production.

## D-126 Pages the agents build can go live (2026-12-28)

**Before.** An agent could build a complete page, tool or study, but the public site served only the old fixed page templates, so those pages could never be published.

**Now.** A page document may carry a complete HTML page (`src/site/document.ts`). It passes the seller rule on its text and links, and it is refused when it loads anything from outside, holds a frame, sends a form elsewhere or forwards its visitors. It is served in a sandbox of its own: its scripts run, and they reach no cookie, storage or outside address (`src/site/render.ts`). Publishing uses the same outbox, grant and approval switches as every post, and the reviewer sees the exact page. Pages finished before the address exists are offered once when it does (`publishWaitingPages` in `src/agents/save.ts`).

**Look.** Every agent session starts with Legiit's recorded colours, and `build_page` places Legiit's logo.

## D-127 Every agent runs on Claude Opus 5.6 (2026-12-28)

Chris chose it in three messages: "Move workers to Opus 5.5", "actually make it opus 5.6", "I guess we need to reduce all of them to opus as well". The marketing lead, the channel leads, the workers and Ask Overvoid all use the one setting `OV_CMO_MODEL`, now `anthropic/claude-opus-5.6`: $4 per million tokens in and $20 out, half of Claude Fable 5.2.

**Measured on the first day.** A worker cost $5.64 on Fable 5.2 (37 finished runs) and $1.40 on Opus 5.6 (the first 8). A channel lead cost $7.81 on Fable 5.2.

**Waste found and fixed.** Long answers were cut at 32,768 tokens and lost, and the kept history had expired by then and was paid for again. Answers may now be 128,000 tokens long, and a worker saves one piece before it writes the next.

## D-128 The same work with far less reading and thinking (2026-12-28)

Chris: "thats way too fucking expensive". The first day cost about $406. Measured on 74 runs:

- **Our own records.** Every run read about 48,000 tokens of them at its second step, mostly the other 18 channels' plans, then the same lessons twice. Now a run gets the strategy with its own channel's part, its own plan, its own channel's notes and pieces, and the other plans in short. Anything else is there when it asks by name.
- **Web pages.** Every page went whole into the agent's history at the agent's price. Now Claude Haiku 5.5, which costs a fortieth, reads the page and answers what the agent wants to know (`src/agents/reader.ts`). It has no tools. When it cannot answer, or the agent asks for the exact text, the text comes as before.
- **Thinking.** Only about an eighth of the 4.2 million tokens written became saved work. Agents now think at medium depth.

This is no cap: how many runs there are, and what they may do, is unchanged.

## D-129 Channel leads and workers run on Claude Sonnet 5.6 (2026-12-28)

Chris: "Switch to Sonnet 5.6", in answer to moving the workers and channel leads there and keeping the marketing lead on Opus. It costs half of Opus 5.6 ($2 per million tokens in, $10 out). The marketing lead and Ask Overvoid stay on `OV_CMO_MODEL` (`anthropic/claude-opus-5.6`). This replaces D-127 for the leads and workers. To go back, change `TEAM_MODEL` in `src/agents/eve-glue.ts`.

## D-130 One run a day, after the strategy, and no freeze on new work (2026-12-29)

- The daily runs came 20 hours apart, which made more than one a day and moved them earlier each day. Now they are a day apart.
- The leads wait while the marketing lead works. Otherwise a strategy changed late would make all 19 work twice.
- Strategy version 2 stopped all new drafts until the finished ones are public. That is against the owner's rule that unread drafts never stop new ones, which the agents' instructions did not contain. They do now. Chris, the same day: "That's for me to worry about", then "not all publishing... things iove said need to stay in draft". So a person sends only what he has said stays a draft: emails, newsletters, pitches and blog articles. Everything else the agents publish wherever an account is connected, through his approval switches.
- The question tool for AI assistants says what a question costs: 49 of them cost $4.78 on 29 December.
