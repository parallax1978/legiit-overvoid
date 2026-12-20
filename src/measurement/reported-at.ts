/**
 * When a provider's reading describes: its own report time when it states a valid one that is not in the future,
 * otherwise the time it was read. Readings are stored at this time, so a replayed report changes nothing (the same
 * action, metric and time) and a delayed report of an earlier moment never stands in for a later one.
 */
export function reportedAt(observedAt: string | null | undefined, now: Date): Date {
  const t = observedAt ? Date.parse(observedAt) : NaN;
  return Number.isFinite(t) && t <= now.getTime() ? new Date(t) : now;
}
