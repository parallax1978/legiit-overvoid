/**
 * Initial operating-choice records. Every value carries its basis, method, change trigger, uncertainty and status.
 * Where no Legiit data exists yet the status is `labelled_assumption` and the rationale says why the value is reasonable;
 * the learning loop and the deployed system's own measurements replace them. Simulation writes `simulated` records only.
 */
import type { OperatingChoice, ChoiceKey } from "./operating-choices";
import { deriveSchedulerInterval } from "./operating-choices";
import type { EvidenceClass, SourceRef } from "./types";

const READ = "2026-12-19";
const BRIEF: SourceRef = { url: "https://github.com/parallax1978/legiit-overvoid/blob/claude/friendly-cori-plqhyf/docs/BRIEF.md", title: "Owner brief and decisions", readAt: READ, applicability: "owner requirements" };

export interface HostFacts {
  name: string;
  /** Shortest supported scheduler interval on the selected host and plan. */
  minPulseSeconds: number;
  /** The job route's configured maximum duration (our own route config). */
  maxFunctionSeconds: number;
  source: SourceRef;
}

type Seed = Omit<OperatingChoice, "version" | "createdAt" | "createdBy" | "evidenceClass">;

const la = (key: ChoiceKey, scope: string, value: unknown, unit: string, rationale: string, method: string, changeTrigger: string, uncertainty = "high: no first-party data yet", sources: SourceRef[] = []): Seed => ({
  key, scope, value, unit, status: "labelled_assumption", basis: { providerRequirements: sources, research: [], firstParty: [] }, method, changeTrigger, rationale, uncertainty, applicability: scope,
});

export function seedChoices(host: HostFacts, evidenceClass: EvidenceClass, createdBy: string, now: Date): OperatingChoice[] {
  const jobNeeds = [
    { jobClass: "dispatch", maxPickupLatencySeconds: 300, why: "send times are chosen from audience activity measured per hour; a pickup within five minutes keeps a send inside its chosen hour with margin. Conversation replies wait for review A, so pulse latency is not their bottleneck" },
    { jobClass: "recovery", maxPickupLatencySeconds: 900, why: "a stalled lease should be returned well inside one hour so time-sensitive windows measured in hours are not lost" },
  ];
  const pulse = deriveSchedulerInterval({ hostMinIntervalSeconds: host.minPulseSeconds, hostSource: host.source, jobNeeds });
  const lease = host.maxFunctionSeconds * 2;
  const seeds: Seed[] = [
    {
      key: "scheduler.pulse_interval_seconds", scope: "global", value: pulse.seconds, unit: "seconds", status: "labelled_assumption",
      basis: { providerRequirements: [host.source], research: [], firstParty: [] },
      method: "Tightest job pickup need, never below the host's supported minimum (deriveSchedulerInterval).",
      changeTrigger: "Tuned from observed p95 pickup latency, jobs missed for lateness, and empty-run share once the deployed system has a week of runs (tuneSchedulerInterval).",
      rationale: pulse.rationale + (pulse.shortfall ? ` Shortfall: ${pulse.shortfall}.` : ""), uncertainty: "medium: job needs are reasoned, not yet measured", applicability: `host ${host.name}`,
    },
    {
      key: "scheduler.host_min_interval_seconds", scope: "global", value: host.minPulseSeconds, unit: "seconds", status: "labelled_assumption",
      basis: { providerRequirements: [host.source], research: [], firstParty: [] },
      method: "The selected host's documented shortest scheduler interval for the plan in use.",
      changeTrigger: "A change of host or plan, or a new reading of the host's documentation.", rationale: `Host ${host.name}: the pulse can never be shorter than this.`,
      uncertainty: "low: read from the host's documentation", applicability: `host ${host.name}`,
    },
    ...jobNeeds.map((n): Seed => la("scheduler.max_pickup_latency_seconds", `job_class:${n.jobClass}`, n.maxPickupLatencySeconds, "seconds", `A due ${n.jobClass} job should be picked up within this: ${n.why}.`, "Reasoned from what the job serves until missed windows or late sends show otherwise.", "A send or recovery that missed what it served because it was picked up late.", "medium: reasoned, not yet measured")),
    la("scheduler.lengthen_when_empty_share_above", "global", 0.9, "share of pulses", "When more than nine in ten pulses find nothing due, halving how often the pulse runs halves its cost while the tightest pickup need is still met (the tuning only lengthens when it is).", "Share of pulses in the tuning window that claimed no job.", "Late pickups or missed windows after a lengthening, or cost per pulse that changes the trade-off.", "high: no first-party data yet"),
    la("scheduler.claim_batch_size", "global", 25, "jobs per pulse", "Each job is one short run; 25 per pulse bounds concurrent provider calls from one pulse while the backlog of a normal day clears in a few pulses.", "Raise when queued jobs age past one pulse interval; lower when provider rate-limit responses rise.", "Queue age p95 above one pulse, or rate-limit share above the provider's documented limit.", "medium"),
    la("jobs.lease_seconds", "global", lease, "seconds", `Twice the job route's configured maximum duration (${host.maxFunctionSeconds}s), so a still-running job is never reaped while a stalled one is returned within one lease.`, "2 × configured maximum function duration.", "A change to the route's maximum duration.", "low: derived from our own route configuration", [host.source]),
    la("jobs.retry_base_seconds", "global", Math.max(60, pulse.seconds), "seconds", "Retries cannot happen faster than the pulse; one pulse is the smallest meaningful base. Provider reset times always override it.", "Exponential backoff with full jitter from this base.", "Observed success rate of first retries by provider.", "medium"),
    la("jobs.retry_cap_seconds", "global", 3600, "seconds", "One hour bounds a backoff so a transient outage never pushes a job past an opportunity window measured in hours.", "Cap on the exponential backoff.", "Missed windows attributed to backoff.", "medium"),
    la("jobs.max_attempts", "global", 5, "attempts", "Transient failures that persist past five spaced attempts (about an hour with the cap) are treated as not transient and routed by type.", "Per job class; this is the default record.", "Share of jobs that succeed on attempts 4–5.", "medium"),
    la("jobs.max_attempts", "job_class:reconcile", 6, "probes", "Public visibility can lag behind submission; six probes spaced by the probe interval cover the lags documented for platforms that publish asynchronously.", "Reconciliation probes before an action is recorded as unverified.", "Share of actions confirmed only on late probes.", "medium"),
    la("reconcile.probe_after_minutes", "global", 2, "minutes", "A first probe two minutes after submission catches asynchronous processing (video, media containers) without waiting a full pulse when pulses are short.", "First reconciliation probe delay; later probes back off linearly.", "Observed time-to-public by channel.", "medium"),
    la("monitor.pulse_late_after_seconds", "global", pulse.seconds * 2, "seconds", "Until lateness is measured on the deployed scheduler, two intervals: one missed pulse is tolerated, two trigger recovery.", "2 × pulse interval until a week of measured pulse lateness exists; then p99 lateness plus one interval.", "A false alert or a late detection.", "medium", [host.source]),
    la("monitor.incident_after_seconds", "global", pulse.seconds * 4, "seconds", "Recovery normally completes within one interval; an incident opens when the pulse is still missing after recovery had two chances.", "4 × pulse interval until measured; then recovery p99 duration plus late threshold.", "A false alert or a late detection.", "medium", [host.source]),
    la("monitor.starvation_after_hours", "global", 24, "hours", "Work that needs no review normally verifies within a day of falling due; a full day with eligible work and zero verified deliveries means something between scheduling and verification is broken.", "Hours of overdue eligible work with zero verified deliveries.", "A false starvation alert or a late detection.", "medium"),
    la("monitor.timer_cron", "global", "* * * * *", "cron", "The monitor must run more often than the pulse so it can see a missing pulse; pg_cron's finest documented granularity is one minute.", "Every minute on Supabase pg_cron.", "Database load attributed to the monitor.", "low", [{ url: "https://supabase.com/docs/guides/database/extensions/pg_cron", title: "pg_cron", readAt: READ, applicability: "cron syntax" }]),
    la("review.draft_expiry_hours", "global", 168, "hours", "A drafted reply or change older than a week is usually stale for its conversation or live page; it is closed as expired rather than sent late.", "Hours a waiting draft stays open.", "Approvals given to drafts older than the expiry, or drafts sent stale.", "high"),
    la("schedule.cadence_seconds", "schedule:report_daily", 86400, "seconds", "The brief asks for one brief daily summary, sent only when something material changed.", "Daily.", "Owner instruction.", "low", [BRIEF]),
    la("schedule.cadence_seconds", "schedule:report_weekly", 604800, "seconds", "The brief asks for a weekly strategy review.", "Weekly.", "Owner instruction.", "low", [BRIEF]),
    la("schedule.cadence_seconds", "schedule:calendar_roll", 86400, "seconds", "The brief asks for a rolling 30-day calendar adapted daily as signals arrive.", "Nightly roll-forward.", "Owner instruction.", "low", [BRIEF]),
    la("schedule.cadence_seconds", "schedule:scheduler_tune", 604800, "seconds", "A week of runs covers weekday and weekend patterns of work and of the host's scheduler delivery; tuning more often would react to one unusual day.", "Weekly: the pulse interval and the monitor thresholds are tuned from the last week's runs.", "A week in which late pickups or false alerts recur before the next tuning.", "medium"),
    la("schedule.cadence_seconds", "schedule:learn", 86400, "seconds", "Learning runs once results have had a day to accrue; most formats accrue over days, so daily evaluation loses nothing.", "Daily learning pass over matured results.", "Results maturing faster than a day for a format with enough volume.", "medium"),
    la("schedule.cadence_seconds", "schedule:missed_window_scan", 3600, "seconds", "Opportunity windows are tracked in hours; an hourly scan records missed windows promptly.", "Hourly.", "Missed windows detected late.", "medium"),
    la("schedule.cadence_seconds", "schedule:destination_check", 21600, "seconds", "Linked destinations are re-rendered before every linked send; a six-hourly sweep keeps the directory fresh between sends without measurable load on legiit.com.", "Every six hours plus before each linked send.", "A destination change caught only at send time.", "medium"),
    la("schedule.cadence_seconds", "schedule:cost_collect", 86400, "seconds", "Provider usage reports update daily at most for most providers.", "Daily.", "A provider offering finer usage reporting that matters for cost guards.", "medium"),
    la("schedule.cadence_seconds", "schedule:health_probe", 21600, "seconds", "Read-only probes per operation catch expired tokens before the next send window without spending rate limits.", "Every six hours.", "A token expiry caught first at send time.", "medium"),
    la("schedule.cadence_seconds", "schedule:alert_deliver", 60, "seconds", "Alerts must leave as soon as they are created; one-minute delivery attempts when the database timer is unavailable.", "Every minute.", "Alert delivery latency.", "low"),
    la("schedule.cadence_seconds", "schedule:inbound_poll", 900, "seconds", "Replies stop an outbound sequence at once; polling providers without webhooks every 15 minutes keeps any follow-up from going out after a reply that arrived since the last poll, because follow-ups are spaced in days.", "Every 15 minutes where no webhook exists.", "A follow-up sent after an unseen reply.", "medium"),
    la("schedule.cadence_seconds", "schedule:sequence_step", 3600, "seconds", "Follow-up gaps are recorded in days; an hourly check sends each follow-up within an hour of its due time and stops a sequence within an hour of a reply seen by a webhook.", "Hourly.", "Follow-ups measured as late against their due time, or a gap choice below one day.", "medium"),
    la("schedule.cadence_seconds", "schedule:visits_collect", 21600, "seconds", "Analytics sources process sessions with a delay of hours; a six-hourly read keeps visit-dependent decisions current within a day without spending reporting quota.", "Every six hours.", "The connected analytics source's documented processing latency, or visit-dependent decisions waiting on data.", "medium"),
    la("schedule.cadence_seconds", "schedule:tag_visits", 3600, "seconds", "Tag events are stored the moment they arrive, with no provider processing delay and no reporting quota, so the cadence only sets how fresh visits are for the decisions that read them. Those readers (the learning pass and the daily report) run daily; an hourly conversion keeps them within an hour of the latest landing while each run stays small, and a visit still in progress is reclassified on the next run when its late engagement readings arrive.", "Hourly conversion of unread tag events into visits, re-deriving every visit a new event belongs to.", "A decision that reads visits more often than hourly, or runs that approach the lease or leave a backlog of unread events.", "medium: no measured event volume yet"),
    la("schedule.cadence_seconds", "schedule:contacts_sync", 86400, "seconds", "Issues to one segment are spaced at least a day apart (newsletter.min_days_between_issues is recorded in days), so a daily pass lets every issue choose from membership at most a day old. Opt-outs and complaints received through Overvoid are applied again at send time, and an address the provider has removed is no longer on the selected list, so the provider does not send to it (NewNewsletter.sendSettings combines the selected lists and contacts with AND logic).", "One full membership pass per day, continued across runs when a pass is long.", "An issue whose chosen contacts include addresses the provider had already removed, or a segment spacing shorter than a day.", "medium: no measured list size or change rate yet"),
    la("experiment.share", "global", 0.2, "share of new work", "With no Legiit history every estimate is uncertain, so a fifth of new work explores untested angles and formats; the share falls as estimates firm up.", "Sized from the number of untested eligible options and the uncertainty of current estimates.", "Verified returns of explored versus proven work.", "high"),
    la("learning.min_sample", "global", 30, "observations", "Below about 30 observations per arm the variance of engagement-type metrics in small accounts makes comparisons unreliable; replaced per account by the variance seen in its own data.", "Minimum observations per arm before a comparison counts.", "Observed variance per account and metric.", "high"),
    la("learning.rollout_share", "global", 0.25, "share of new work", "A validated change is applied to a quarter of new work first, so a later regression is visible against the rest.", "Bounded rollout of new playbook versions.", "Rollback rate of rolled-out changes.", "medium"),
    la("alerts.usage_outlier_factor", "global", 5, "× measured job-class range", "Usage far outside a job class's own measured range indicates a loop or a provider change; five times the observed p99 avoids alerting on normal variation.", "Isolate a job class whose usage exceeds this factor × its p99.", "False isolation or a missed runaway.", "medium"),
    la("catchup.max_items_after_outage", "global", 20, "items per channel", "After reconnection only the freshest work is caught up; older items are retired so a channel never floods its audience.", "Cap on delayed items sent per channel after an outage.", "Audience fatigue signals after a catch-up.", "medium"),
    la("retention.raw_events_days", "global", 400, "days", "Year-over-year comparisons need a year of raw sessions plus a month of margin; aggregates are kept after that.", "Raw events older than this are reduced to daily aggregates.", "A documented analysis needing longer, or a privacy rule needing shorter.", "medium"),
    la("retention.raw_text_days", "global", 90, "days", "Raw external text (pages, emails, replies) is needed only for extraction and audit of recent decisions.", "Raw text older than this is deleted; extracted fields remain.", "An audit needing older text.", "medium"),
    la("schedule.cadence_seconds", "schedule:paid_monitor", 3600, "seconds", "Managed campaigns run under a platform-enforced total and an end date, so the monitor guards against waste and drift rather than unbounded spend. Ad platforms report spend with a delay of hours; an hourly read sees each update soon after it lands without spending reporting quota.", "Hourly read of spend and results for active managed campaigns, plus an immediate run after each verified launch or pause.", "The connected ad platform's documented reporting latency, or waste caught later than one reporting update.", "medium"),
    la("paid.run_days", "global", 14, "days", "A paid test of a proven organic angle needs enough days for delivery to settle and for clicks to reach the learning sample. With no Legiit paid history, two weeks keeps the test bounded and the decision timely. No provider guidance on delivery learning periods has been read for this value yet.", "End date = start + this many days. A longer run needs a new proposal and approval.", "Measured days to reach the learning sample on the account's own campaigns.", "high"),
    la("schedule.cadence_seconds", "source_kind:ai.panel", 604800, "seconds", "Each panel question is a billed search on the answer engine (Anthropic: $10 per 1,000 searches plus tokens; Perplexity: $0.0025 per standard web search; read 2026-12-19). No research on how quickly answer engines' answers change has been read, so the panel starts weekly as a labelled assumption.", "Every source of kind ai.panel asks the whole panel once per interval.", "The retest record: answers unchanged across consecutive runs lengthen the interval; changed citations shorten it.", "high"),
    la("search.compare_period_days", "global", 28, "days", "Search clicks follow a weekly pattern, so a whole number of weeks compares like with like. Search Console reports final data two to three days late (developers.google.com/webmaster-tools/v1/how-tos/all-your-data, read 2026-12-19), so a window shorter than a few weeks is dominated by noise for pages with modest traffic. Four weeks is a starting assumption, not a measured value for Legiit.", "The latest window of this many final days is compared with the window before it, per page, query and country.", "The property's own click volume: the window is shortened when most compared pages reach the learning sample in fewer weeks, and lengthened when they do not.", "high"),
    ...connectionSeeds(),
    la("events.milestones", "global", { announce: { offsetHours: -336, windowHours: 72 }, reminder: { offsetHours: -24, windowHours: 20 }, replay: { offsetHours: 24, windowHours: 72 } }, "hours relative to the event's start",
      "No Legiit event has registration or attendance data yet and no research on announcement lead times has been read, so this is a limited starting trial: an announcement two weeks ahead leaves time to plan, a reminder the day before reaches people while the event is close, and the replay goes out the day after. Each window keeps a milestone from going out late; one before the event never stays open past its start.",
      "Each milestone of a verified event falls due at start + offsetHours and stays open for windowHours (never past the start for the announcement and the reminder). The hour it goes out within that window is the audience's own active hours (timing.active_hours_utc).",
      "Registrations, attendance and replay views by milestone from the event's own records: an announcement that draws registrations late moves earlier, a reminder followed by no-shows moves closer to the start.", "high: no first-party data yet"),
    la("facts.reverify_hours", "global", 24, "hours",
      "No Legiit data yet on how often the pages staff record facts from change, and no research on it has been read. A daily re-read catches a page that changed (an event moved or cancelled, a statement withdrawn) before most of the work that cites it is sent, and one request per recorded page per day puts no measurable load on the source. A page that no longer shows the excerpt makes the fact unverified at once, and dispatch then holds every unsent action that cites it.",
      "Each staff-recorded fact's source page is read again this many hours after its last read, with robots.txt honoured. A record scoped to the page's host (host:<hostname>) takes precedence over this global one.",
      "Facts found changed on re-read, measured per source: a host whose recorded facts change between reads is read more often, one whose facts never change less often.", "high: no first-party data yet"),
    la("paid.max_open_proposals", "global", 5, "proposals", "Until reviewers' decision rate is measured, a short list keeps proposals decidable; duplicates are merged and undecided ones lapse.", "Sized to proposals actually decided per week once measured.", "Measured decision rate.", "high"),
  ];
  return seeds.map((s) => ({ ...s, version: 1, createdAt: now.toISOString(), createdBy, evidenceClass }));
}

/** Token lifetimes that bound when a person has to reconnect (read 2026-12-19). */
const TOKEN_LIFETIMES: SourceRef[] = [
  { url: "https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived", title: "Meta: Long-Lived Access Tokens", readAt: READ, applicability: "Meta user tokens last about 60 days and have no refresh API" },
  { url: "https://developers.facebook.com/documentation/threads/get-started/long-lived-tokens.md", title: "Threads: Long-lived tokens", readAt: READ, applicability: "60-day tokens, renewable once at least 24 hours old" },
  { url: "https://learn.microsoft.com/en-us/linkedin/shared/authentication/programmatic-refresh-tokens", title: "LinkedIn: Programmatic refresh tokens", readAt: READ, applicability: "60-day access tokens; refresh tokens end 365 days after issue and are not extended" },
  { url: "https://developers.tiktok.com/docs/en/oauth-get-a-user-access-token", title: "TikTok: Get a user access token", readAt: READ, applicability: "refresh_expires_in on every token response" },
  { url: "https://developers.pinterest.com/docs/getting-started/set-up-authentication-and-authorization/", title: "Pinterest: Set up authentication and authorization", readAt: READ, applicability: "continuous refresh tokens valid 60 days, renewed by each refresh" },
];

function connectionSeeds(): Seed[] {
  return [
    la("schedule.cadence_seconds", "schedule:connection_watch", 86400, "seconds",
      "The shortest documented end of a renewable authorization is 60 days (Meta user tokens, Threads tokens, Pinterest refresh tokens); a daily check runs several times inside any warning lead measured in days, and gives a Threads token the 24 hours it must reach before it can be renewed.",
      "Daily check of every connection's expiry: renew where a renewal extends it, otherwise one exception per connection ahead of the end.",
      "A connection seen expired before its warning, or a provider documenting a lifetime shorter than a few days.", "low: derived from documented lifetimes", TOKEN_LIFETIMES),
    la("connections.expiry_warning_hours", "global", 168, "hours",
      "Reconnecting needs a person to sign in to the provider. With no Legiit data on how quickly someone acts on an exception, a week ahead of the end covers a weekend and a short absence while staying well inside the 60-day lifetimes, so the warning is not raised for most of a token's life.",
      "An exception opens when a connection's last renewable date is closer than this; connections that renew themselves are renewed first.",
      "Measured time from the exception to the reconnect: lengthen if reconnects land after the end, shorten if they come within hours.", "high: no first-party data yet", TOKEN_LIFETIMES),
    la("connections.state_ttl_seconds", "global", 1800, "seconds",
      "A started sign-in comes back after the person passes the provider's consent screens, a matter of minutes. A short life limits the window in which a leaked state could be presented; 30 minutes equals the shortest authorization-code lifetime among the verified providers (LinkedIn).",
      "A state older than this is refused and the person starts again.",
      "Callbacks refused as expired while the person was still on the consent screens.", "medium",
      [{ url: "https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow", title: "LinkedIn: Authorization Code Flow", readAt: READ, applicability: "authorization codes expire after 30 minutes" }]),
  ];
}
