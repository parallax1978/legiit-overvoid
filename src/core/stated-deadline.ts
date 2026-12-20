/**
 * When a stated need ends, from the words the writer used ("today", "tomorrow", "by Friday"), read at the moment
 * the post was observed. The writer's time zone is unknown, so each phrase takes its latest reading across every
 * zone in use (UTC-12 to UTC+14): the window never closes before the writer's own day does. Words that name no time
 * ("soon", "a few options") give null: urgency the text does not state is never inferred.
 */
const DAY = 86_400_000;
const HOUR = 3_600_000;
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** End of the local day `addDays` after the writer's local date at `at`, for one UTC offset, as a UTC instant. */
function endOfLocalDay(at: Date, offsetHours: number, addDays: (localDay: number) => number): number {
  const local = new Date(at.getTime() + offsetHours * HOUR);
  const midnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  const days = addDays(local.getUTCDay());
  return midnight + (days + 1) * DAY - offsetHours * HOUR;
}

function latest(at: Date, addDays: (localDay: number) => number): Date {
  let best = -Infinity;
  for (let off = -12; off <= 14; off++) best = Math.max(best, endOfLocalDay(at, off, addDays));
  return new Date(best);
}

export function statedDeadline(phrase: string, observedAt: Date): Date | null {
  const p = phrase.trim().toLowerCase();
  if (/^(today|tonight|asap|right away|immediately|urgent(ly)?|end of (the )?day|by end of (the )?day)$/.test(p)) return latest(observedAt, () => 0);
  if (/^(tomorrow|by tomorrow)$/.test(p)) return latest(observedAt, () => 1);
  // The week ends on Sunday; on a Sunday "this week" is that day.
  if (/^(this week|this weekend|end of (the )?week|by end of (the )?week|by the weekend)$/.test(p)) return latest(observedAt, (d) => (7 - d) % 7);
  const by = /^by (\w+)$/.exec(p);
  const wd = by ? WEEKDAYS.indexOf(by[1]!) : -1;
  if (wd >= 0) return latest(observedAt, (d) => (wd - d + 7) % 7);
  return null;
}
