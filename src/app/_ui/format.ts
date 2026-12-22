/** Display helpers. Unknown stays visibly unknown; it is never shown as zero. */
export function money(minor: number | null | undefined, currency = "USD"): string {
  if (minor === null || minor === undefined) return "unknown";
  if (minor > 0 && minor < 0.5) return "under " + new Intl.NumberFormat("en-US", { style: "currency", currency }).format(0.01);
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(minor / 100);
}

export function when(iso: string | null | undefined, now: Date): string {
  if (!iso) return "—";
  const d = new Date(iso);
  const s = Math.round((now.getTime() - d.getTime()) / 1000);
  const abs = Math.abs(s);
  const unit = abs < 90 ? `${abs}s` : abs < 5400 ? `${Math.round(abs / 60)}m` : abs < 172_800 ? `${Math.round(abs / 3600)}h` : `${Math.round(abs / 86_400)}d`;
  return s >= 0 ? `${unit} ago` : `in ${unit}`;
}

export function duration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "unknown";
  if (seconds < 90) return `${Math.round(seconds)}s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  if (seconds < 172_800) return `${(seconds / 3600).toFixed(1)} h`;
  return `${(seconds / 86_400).toFixed(1)} days`;
}

export function pct(x: number | null | undefined): string {
  return x === null || x === undefined ? "unknown" : `${Math.round(x * 100)}%`;
}

/** A measured value or unknown with its reason (zero denominators and incomplete costs are shown, never hidden). */
export type Measured = { kind: "value"; value: number } | { kind: "unknown"; reason: string };
export function measured(m: Measured | null | undefined, fmt: (v: number) => string): string {
  if (!m) return "unknown";
  return m.kind === "value" ? fmt(m.value) : `unknown: ${m.reason}`;
}
export const pct1 = (x: number) => `${Math.round(x * 1000) / 10}%`;
export const perVisit = (currency: string | null) => (major: number) => money(Math.round(major * 100), currency ?? "USD");

export const DESTINATION_LABEL: Record<string, string> = { legiit_com: "Legiit.com", legiit_leads: "Legiit Leads", other: "Other destinations" };
export const EVIDENCE_LABEL: Record<string, string> = { live: "observed", sandbox: "sandbox", simulated: "simulated", assisted: "assisted (done by a person)" };
export const CHOICE_STATUS_LABEL: Record<string, string> = { verified: "verified", trial: "limited trial", labelled_assumption: "labelled assumption" };

export function plain(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}
