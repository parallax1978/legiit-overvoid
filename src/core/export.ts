/**
 * Exports for people (brief: "accessible exports", "structured CMS export", "optional shared CSV/JSON import, export
 * and validation utilities", "Protect exports against spreadsheet formula injection", "Keep imports, exports and
 * verified delivery distinct in reports"). Pure functions: no call, no state.
 *
 * Spreadsheet formula injection: a cell that begins with =, +, -, @, a tab or a carriage return (or their full-width
 * forms) is read as a formula by spreadsheet programs. A CSV written for a person to open gets a leading apostrophe on
 * such a cell, the OWASP mitigation, so the value shows as text. A file meant to be imported into another platform
 * cannot carry that apostrophe (it would become part of the ad or post), so such a writer refuses the value instead
 * (formulaLeading) and the copy is repaired before the file is made.
 */

const FORMULA_START = /^[=+\-@\t\r\uFF1D\uFF0B\uFF0D\uFF20]/;

/** True when a spreadsheet program would read this value as a formula. */
export function formulaLeading(v: string): boolean {
  return FORMULA_START.test(v);
}

/** One CSV cell for a person to open in a spreadsheet: neutralised if it would run as a formula, then RFC 4180 quoted. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v);
  if (formulaLeading(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * A CSV document: a header row of column labels, then one row per record, CRLF line ends and a byte order mark so
 * spreadsheet programs read it as UTF-8. Every cell, the header included, goes through csvCell.
 */
export function toCsv<T extends Record<string, unknown>>(columns: ReadonlyArray<{ key: keyof T & string; label: string }>, rows: readonly T[]): string {
  const lines = [columns.map((c) => csvCell(c.label)).join(","), ...rows.map((r) => columns.map((c) => csvCell(r[c.key])).join(","))];
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

/** A file name safe on every platform: lower-case letters, digits and hyphens. */
export function fileSlug(s: string, fallback = "export"): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || fallback
  );
}

export interface CmsFact {
  key: string;
  value: unknown;
  status: string;
  sources: Array<{ url?: string; readAt?: string }>;
}

export interface CmsExportInput {
  workOrder: { id: string; family: string; angle: string; channel: string; destinationUrl: string | null; mentionTarget: string | null; language?: string | null };
  version: { id: string; version: number; content: Record<string, any>; qualityPassed: boolean; createdAt: string };
  facts: CmsFact[];
  /** The publishing state of the work's actions on the blog, if any (a CMS export is not a delivery). */
  delivered: boolean;
}

export interface CmsExport {
  format: "overvoid.cms-export.v1";
  evidence: "assisted";
  note: string;
  workOrderId: string;
  assetVersionId: string;
  version: number;
  family: string;
  angle: string;
  language: string | null;
  title: string | null;
  slug: string | null;
  body: { format: "markdown"; text: string };
  imageAlt: string | null;
  tags: string[];
  callToAction: { destinationUrl: string | null; mentionTarget: string | null };
  links: Array<{ url: string; internal: boolean }>;
  claims: Array<{ key: string; value: unknown; status: string; sources: Array<{ url: string; readAt: string | null }> }>;
  checklist: Array<{ item: string; ok: boolean; detail: string }>;
}

const LEGIIT = /(^|\.)legiit\.com$/i;

/** Every http(s) link in a text, in order, without duplicates. */
function linksIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/https?:\/\/[^\s<>()"'\]]+/g)) {
    const u = m[0].replace(/[.,;:!?]+$/, "");
    if (!out.includes(u)) out.push(u);
  }
  return out;
}
function hostOf(u: string): string | null {
  try {
    return new URL(u).hostname;
  } catch {
    return null;
  }
}

/**
 * A structured CMS export of one article version: the fields a CMS takes (title, slug, body, image alt text, tags),
 * the call to action, every link with whether it stays on legiit.com, each claim with its sources, and a publication
 * checklist computed from the record. It is assisted material: a person publishes it in the CMS, and Overvoid counts
 * it as neither a delivery nor a result (the blog's own interface, once Legiit ships it, is the automated path).
 */
export function cmsExport(i: CmsExportInput): CmsExport {
  const c = i.version.content ?? {};
  const title = typeof c.title === "string" && c.title.trim() ? c.title.trim() : null;
  const text = typeof c.text === "string" ? c.text : "";
  const links = linksIn(`${title ?? ""}\n${text}`).map((url) => ({ url, internal: LEGIIT.test(hostOf(url) ?? "") }));
  const used = new Set(i.facts.map((f) => f.key));
  const claims = i.facts.map((f) => ({ key: f.key, value: f.value, status: f.status, sources: (f.sources ?? []).filter((s) => typeof s?.url === "string").map((s) => ({ url: s.url as string, readAt: typeof s.readAt === "string" ? s.readAt : null })) }));
  const unverified = claims.filter((x) => x.status !== "verified").map((x) => x.key);
  const unsourced = claims.filter((x) => !x.sources.length).map((x) => x.key);
  const dest = i.workOrder.destinationUrl;
  const checklist = [
    { item: "Title", ok: !!title, detail: title ? `${[...title].length} characters` : "missing" },
    { item: "Body", ok: text.trim().length > 0, detail: `${text.trim().split(/\s+/).filter(Boolean).length} words` },
    { item: "Automated checks and review passed", ok: i.version.qualityPassed, detail: i.version.qualityPassed ? "passed for this version" : "not passed: do not publish this version" },
    { item: "Every claim is a verified fact with a source", ok: unverified.length === 0 && unsourced.length === 0, detail: unverified.length || unsourced.length ? `check ${[...new Set([...unverified, ...unsourced])].join(", ")}` : `${used.size} claim${used.size === 1 ? "" : "s"}` },
    { item: "Destination", ok: !!dest || !!i.workOrder.mentionTarget, detail: dest ?? (i.workOrder.mentionTarget ? `link-free mention: ${i.workOrder.mentionTarget}` : "none recorded") },
    { item: "Links stay on the planned destination or legiit.com", ok: links.every((l) => l.internal || l.url === dest), detail: links.length ? links.map((l) => l.url).join(" ") : "no links" },
    { item: "Image alt text", ok: typeof c.altText === "string" && c.altText.trim().length > 0, detail: typeof c.altText === "string" && c.altText.trim() ? c.altText.trim() : "none: add one if the post has an image" },
  ];
  return {
    format: "overvoid.cms-export.v1",
    evidence: "assisted",
    note: i.delivered
      ? "This version was also published through the blog interface; the export is a copy for reference."
      : "Assisted material: a person publishes this in the CMS. Overvoid does not count an export as a delivery or a result; a post published by hand is recorded only as assisted.",
    workOrderId: i.workOrder.id,
    assetVersionId: i.version.id,
    version: i.version.version,
    family: i.workOrder.family,
    angle: i.workOrder.angle,
    language: i.workOrder.language ?? null,
    title,
    slug: title ? fileSlug(title, "") || null : null,
    body: { format: "markdown", text },
    imageAlt: typeof c.altText === "string" && c.altText.trim() ? c.altText.trim() : null,
    tags: Array.isArray(c.hashtags) ? c.hashtags.filter((h: unknown): h is string => typeof h === "string").map((h: string) => h.replace(/^#/, "")) : [],
    callToAction: { destinationUrl: dest, mentionTarget: i.workOrder.mentionTarget },
    links,
    claims,
    checklist,
  };
}
