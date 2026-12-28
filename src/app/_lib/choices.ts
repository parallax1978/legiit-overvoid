/** Operating values by name, for the owner. The recorded key stays visible beside each. */
import { familyName, sourceTitle } from "../../web/dashboard/watching";
const GROUP: Record<string, string> = {
  output: "Daily output", posting: "Posting", newsletter: "Newsletters", outreach: "Outreach", cooldown: "Repeat contact", timing: "Timing", experiment: "Trying new things", preview: "Private drafts", attribution: "Giving credit for visits", measurement: "Measuring results", paid: "Advertising",
  learning: "Learning", listening: "Listening", discovery: "Discovery", search: "Search results", events: "Events", facts: "Checked facts", review: "Reviews", retention: "Keeping data", alerts: "Alerts", connections: "Connections", scheduler: "Scheduler", jobs: "Background jobs", schedule: "Background jobs", monitor: "Independent monitor", reconcile: "Confirming deliveries", catchup: "After an outage", gate: "Testing models",
};
const NAME: Record<string, string> = {
  "output.daily_min": "Finished pieces a day, at least", "posting.max_per_day": "Most posts a day", "posting.min_gap_minutes": "Shortest gap between posts", "newsletter.min_days_between_issues": "Days between issues", "outreach.max_new_per_day": "Most new contacts a day", "outreach.follow_up_max": "Most follow-ups", "outreach.follow_up_gap_days": "Days between follow-ups",
  "cooldown.recontact_days": "Days before contacting someone again", "cooldown.repeat_topic_days": "Days before repeating a topic", "timing.active_hours_utc": "Hours when the audience is active (UTC)", "timing.quiet_hours_utc": "Quiet hours (UTC)", "experiment.share": "Share of work that tries something new", "preview.max_per_day": "Most private drafts a day",
  "attribution.window_hours": "How long a link earns credit for a visit", "measurement.evaluate_after_hours": "When results are judged", "measurement.fast_check_minutes": "First delivery check after", "measurement.visit_source_precedence": "Which tracking source counts first", "paid.max_open_proposals": "Most open ad proposals", "paid.run_days": "Length of a proposed ad", "paid.reserve_share": "Reserve kept for fees", "paid.charges_on_top": "Tax and charges billed on top",
  "learning.min_sample": "Results needed before a conclusion", "learning.rollout_share": "Share of new work that uses a new lesson first", "learning.trial_days": "Shortest trial", "learning.compare_window_days": "Days compared with the days before", "learning.horizon_days": "Days of results read when lessons are reviewed", "listening.max_reads_per_cycle": "Most reads per check", "discovery.max_new_pages_per_run": "New pages opened per check", "search.compare_period_days": "Days compared in search results",
  "events.milestones": "When event reminders go out", "facts.reverify_hours": "How often a fact is checked again", "review.draft_expiry_hours": "How long a draft waits for you", "retention.raw_events_days": "Days visit records are kept", "retention.raw_text_days": "Days collected text is kept", "alerts.usage_outlier_factor": "What counts as unusual usage", "alerts.low_balance_runway_hours": "Low-credit warning ahead of time",
  "connections.state_ttl_seconds": "How long a sign-in may take", "connections.expiry_warning_hours": "Warning before a connection expires", "scheduler.pulse_interval_seconds": "How often the scheduler runs", "gate.repeats": "Times each model test is repeated", "gate.concurrent_questions": "Model test questions asked at once", "catchup.max_items_after_outage": "Most items caught up after an outage", "reconcile.probe_after_minutes": "When an unclear delivery is checked",
};
const TRACKING: Record<string, string> = { "matomo.visits.read": "Matomo", tag: "Legiit tracking tag", "clicky.visitors.read": "Clicky", "ga4.sessions.read": "Google Analytics" };
const plain = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
export const choiceGroup = (key: string) => GROUP[key.split(".")[0]!] ?? plain(key.split(".")[0]!);
export const choiceName = (key: string) => NAME[key] ?? plain(key.split(".").slice(1).join(" "));
/** The groups a marketer cares about first; the machinery last. */
export const CHOICE_ORDER = ["Daily output", "Posting", "Newsletters", "Outreach", "Timing", "Repeat contact", "Trying new things", "Private drafts", "Measuring results", "Giving credit for visits", "Learning", "Advertising", "Discovery", "Listening", "Search results", "Events", "Checked facts", "Reviews", "Alerts", "Connections", "Keeping data"];
export function choiceValue(value: unknown, unit: string | null): string {
  const u = (unit ?? "").replace(/_/g, " ").trim();
  if (typeof value === "number") {
    if (/^(share|fraction|ratio)\b/i.test(u)) return `${+(value * 100).toFixed(1)}%${u.replace(/^\w+/, "")}`;
    if (/^seconds?$/i.test(u) && value >= 120) return value >= 7200 ? `${+(value / 3600).toFixed(1)} hours` : `${+(value / 60).toFixed(1)} minutes`;
    return `${value.toLocaleString("en-US")}${u ? ` ${u}` : ""}`;
  }
  if (typeof value === "string") return `${value}${u ? ` ${u}` : ""}`;
  if (Array.isArray(value) && value.every((x) => typeof x !== "object")) return value.map((x) => TRACKING[String(x)] ?? String(x)).join(", ");
  if (value && typeof value === "object")
    return Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => {
        const o = v && typeof v === "object" ? (v as Record<string, unknown>).offsetHours : undefined;
        if (typeof o === "number") return `${plain(k)} ${Math.abs(o) >= 48 ? `${+(Math.abs(o) / 24).toFixed(1)} days` : `${Math.abs(o)} hours`} ${o < 0 ? "before" : "after"}`;
        return `${plain(k)}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`;
      })
      .join(", ");
  return String(value);
}

/** Where a value applies: everywhere, one source, one kind of source, one account or one channel. */
export function scopeName(scope: string, accounts: ReadonlyMap<string, string> = new Map()): string {
  if (scope === "global") return "Everywhere";
  const [kind, a, ...rest] = scope.split(":");
  if (kind === "source" && rest.length) return `${sourceTitle(rest.join(":"))} (${familyName(a!)})`;
  if (kind === "source_kind") return sourceTitle([a, ...rest].join(":"));
  if (kind === "account") return accounts.get([a, ...rest].join(":")) ?? `Account ${[a, ...rest].join(":")}`;
  return plain(`${kind} ${[a, ...rest].join(" ")}`);
}
