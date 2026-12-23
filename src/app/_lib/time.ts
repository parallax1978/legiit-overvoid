/** Dates and times in the reader's own time zone, always with the zone named where a clock time is shown. */
export function validZone(z: string | undefined): string {
  if (!z || z.length > 60 || !/^[A-Za-z0-9_+\-/]+$/.test(z)) return "UTC";
  try {
    // An unknown zone throws here.
    new Intl.DateTimeFormat("en-US", { timeZone: z }).format(0);
    return z;
  } catch {
    return "UTC";
  }
}
const f = (iso: string, zone: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: zone, ...o }).format(new Date(iso));

export const day = (iso: string, zone: string) => f(iso, zone, { month: "short", day: "numeric", year: "numeric" });
export const clock = (iso: string, zone: string) => f(iso, zone, { hour: "numeric", minute: "2-digit", timeZoneName: "short" });
export const exact = (iso: string, zone: string) => f(iso, zone, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });

/** "3 min ago", "in 2 hours", "Jun 4, 2026": near times in words, far ones as a date. */
export function ago(iso: string | null | undefined, now: Date, zone: string): string {
  if (!iso) return "not yet";
  const s = Math.round((now.getTime() - new Date(iso).getTime()) / 1000);
  const abs = Math.abs(s);
  if (abs >= 14 * 86_400) return day(iso, zone);
  const n = (x: number, u: string) => `${x} ${u}${x === 1 || u === "min" ? "" : "s"}`;
  const t = abs < 45 ? null : abs < 3000 ? n(Math.max(1, Math.round(abs / 60)), "min") : abs < 79_200 ? n(Math.max(1, Math.round(abs / 3600)), "hour") : n(Math.max(1, Math.round(abs / 86_400)), "day");
  if (!t) return s >= 0 ? "just now" : "any moment";
  return s >= 0 ? `${t} ago` : `in ${t}`;
}
