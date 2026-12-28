/**
 * The Overvoid marketing site's page model (docs/contracts/site-api.md). A page version is a plain-data document:
 * text fields only, no markup, rendered by the deterministic templates in src/site/render.ts, which escape everything.
 * The one exception is `html`: a complete page an agent built (D-125). It is served in an origin of its own (a sandbox
 * with scripts and nothing else), so it can reach no cookie, session, form or outside address of Legiit's.
 *
 * Hashes. A document's content hash is SHA-256 over its canonical JSON (object keys sorted, no whitespace, arrays in
 * order). A page's state hash covers what the public sees: the control version, and the variant version with its
 * share when a variant is live. A redirect's state hash covers its path, target and status. The adapter computes the
 * same hashes from what it sends, so it can confirm that exactly that state is public.
 *
 * Changes to a live page are derived deterministically from the live state and the request (applyChange), so the
 * private preview a reviewer sees and the write the adapter makes after approval are the same document.
 */
import { createHash } from "node:crypto";
import { CTA_TYPES, findRecruitmentWording, isRecruitmentUrl, type CtaType } from "../core/policy/seller-rule";
import { validateCalculatorSpec, type CalculatorSpec } from "./calculator";

export const PAGE_KINDS = ["landing", "tool", "event", "article"] as const;
export type PageKind = (typeof PAGE_KINDS)[number];

/** Seller-only calls to action: a public page cannot be limited to verified existing sellers (OD-12). */
const SELLER_ONLY_CTA: ReadonlySet<string> = new Set(["upgrade_seller_plus", "promote_existing_service"]);

export interface PageSection {
  heading: string | null;
  paragraphs: string[];
  bullets: string[];
}

export interface PageEvent {
  startsAt: string; // ISO 8601 with zone
  endsAt: string | null;
  timeZone: string; // IANA zone the time is shown in
  location: string | null; // "Online" or a place, as stated by the event's verified record
}

export interface PageSource {
  title: string;
  url: string;
  readAt: string;
}

export interface PageDocument {
  v: 1;
  kind: PageKind;
  lang: string;
  title: string;
  summary: string;
  sections: PageSection[];
  cta: { type: CtaType; text: string; href: string } | null;
  event: PageEvent | null;
  tool: CalculatorSpec | null;
  sources: PageSource[];
  /** A complete page an agent built, with its styles and scripts inside it. */
  html?: string;
}

/** What the public sees for a page: the control version and, while a variant runs, the variant with its share. */
export interface PageState {
  control: PageDocument;
  variant: { document: PageDocument; share: number } | null;
}

export interface RedirectState {
  path: string;
  target: string | null;
  status: 301 | 302 | 307 | 308 | null;
}

export const LIMITS = { title: 120, summary: 400, sections: 40, paragraphs: 40, paragraph: 2_000, bullets: 40, bullet: 400, heading: 160, ctaText: 80, url: 2_000, sources: 20 } as const;
export const REDIRECT_STATUSES = [301, 302, 307, 308] as const;

// ------------------------------------------------------------------------------------------------
// Canonical JSON and hashes

export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") {
    if (typeof v === "number" && !Number.isFinite(v)) throw new Error("canonical JSON has no non-finite numbers");
    return JSON.stringify(v ?? null);
  }
  if (Array.isArray(v)) return `[${v.map((x) => canonicalJson(x === undefined ? null : x)).join(",")}]`;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}

export const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
export const contentHash = (v: unknown): string => sha256(canonicalJson(v));

export function pageStateHash(s: { control: string; variant: { hash: string; share: number } | null }): string {
  return contentHash({ live: s.control, variant: s.variant ? { hash: s.variant.hash, share: s.variant.share } : null });
}
export const stateHashOf = (s: PageState): string => pageStateHash({ control: contentHash(s.control), variant: s.variant ? { hash: contentHash(s.variant.document), share: s.variant.share } : null });
export const redirectStateHash = (r: RedirectState): string => contentHash({ path: r.path, target: r.target, status: r.target ? r.status : null });

// ------------------------------------------------------------------------------------------------
// Validation (strict: unknown fields are refused, every string is bounded)

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;
const PATH = /^\/[A-Za-z0-9][A-Za-z0-9._~\-/]{0,199}$/;
const LANG = /^[a-z]{2,3}(?:-[A-Z]{2})?$/;
/** Paths the marketing host never serves as pages or redirects: short links, framework assets, well-known files. */
const RESERVED = /^\/(?:r|_next|api|\.well-known)(?:\/|$)/;

/** The asset ids a change to a live page or redirect binds its approval to (liveTarget.assetId). */
export const assetIdForPage = (slug: string) => `site:page:${slug}`;
export const assetIdForRedirect = (path: string) => `site:redirect:${path}`;

export const isSlug = (s: unknown): s is string => typeof s === "string" && SLUG.test(s);
export const isRedirectPath = (s: unknown): s is string => typeof s === "string" && PATH.test(s) && !RESERVED.test(s) && !s.includes("//") && !/\/\.\.?(?:\/|$)/.test(s);

/** A link target a page or redirect may carry: an absolute https URL with no credentials. */
export function isSafeHref(s: unknown): s is string {
  if (typeof s !== "string" || s.length > LIMITS.url) return false;
  try {
    const u = new URL(s);
    return u.protocol === "https:" && !u.username && !u.password && !!u.hostname;
  } catch {
    return false;
  }
}

/** Control characters other than tab, line feed and carriage return (never valid in page text). */
const hasControlChars = (v: string): boolean => [...v].some((ch) => {
  const n = ch.charCodeAt(0);
  return (n < 32 && n !== 9 && n !== 10 && n !== 13) || n === 127;
});
const isText = (v: unknown, max: number, allowEmpty = false): v is string => typeof v === "string" && v.length <= max && (allowEmpty || v.trim().length > 0) && !hasControlChars(v);

function keysOnly(o: Record<string, unknown>, allowed: string[], at: string, errors: string[]): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) errors.push(`${at}.${k} is not part of the page model`);
}

export function validatePage(input: unknown): { ok: true; doc: PageDocument } | { ok: false; errors: string[] } {
  const e: string[] = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, errors: ["the document must be an object"] };
  const d = input as Record<string, any>;
  keysOnly(d, ["v", "kind", "lang", "title", "summary", "sections", "cta", "event", "tool", "sources", "html"], "document", e);
  if (d.html !== undefined) e.push(...htmlProblems(d.html));
  if (d.v !== 1) e.push("document.v must be 1");
  if (!PAGE_KINDS.includes(d.kind)) e.push(`document.kind must be one of ${PAGE_KINDS.join(", ")}`);
  if (typeof d.lang !== "string" || !LANG.test(d.lang)) e.push("document.lang must be a language tag such as en or en-GB");
  if (!isText(d.title, LIMITS.title)) e.push(`document.title must be 1-${LIMITS.title} characters of text`);
  if (!isText(d.summary, LIMITS.summary, true)) e.push(`document.summary must be at most ${LIMITS.summary} characters of text`);
  if (!Array.isArray(d.sections) || d.sections.length > LIMITS.sections) e.push(`document.sections must be a list of at most ${LIMITS.sections}`);
  else
    d.sections.forEach((s: any, i: number) => {
      const at = `document.sections[${i}]`;
      if (!s || typeof s !== "object" || Array.isArray(s)) return void e.push(`${at} must be an object`);
      keysOnly(s, ["heading", "paragraphs", "bullets"], at, e);
      if (s.heading !== null && !isText(s.heading, LIMITS.heading)) e.push(`${at}.heading must be null or 1-${LIMITS.heading} characters`);
      if (!Array.isArray(s.paragraphs) || s.paragraphs.length > LIMITS.paragraphs || !s.paragraphs.every((p: unknown) => isText(p, LIMITS.paragraph))) e.push(`${at}.paragraphs must be at most ${LIMITS.paragraphs} texts of 1-${LIMITS.paragraph} characters`);
      if (!Array.isArray(s.bullets) || s.bullets.length > LIMITS.bullets || !s.bullets.every((p: unknown) => isText(p, LIMITS.bullet))) e.push(`${at}.bullets must be at most ${LIMITS.bullets} texts of 1-${LIMITS.bullet} characters`);
    });
  if (d.cta !== null) {
    if (!d.cta || typeof d.cta !== "object") e.push("document.cta must be null or an object");
    else {
      keysOnly(d.cta, ["type", "text", "href"], "document.cta", e);
      if (!(CTA_TYPES as readonly string[]).includes(d.cta.type) || d.cta.type === "none") e.push("document.cta.type must be a call-to-action type");
      if (SELLER_ONLY_CTA.has(d.cta.type)) e.push("document.cta.type is seller-only; a public page cannot be limited to verified existing sellers");
      if (!isText(d.cta.text, LIMITS.ctaText)) e.push(`document.cta.text must be 1-${LIMITS.ctaText} characters`);
      if (!isSafeHref(d.cta.href)) e.push("document.cta.href must be an absolute https URL");
    }
  }
  if (d.kind === "event") {
    const ev = d.event;
    if (!ev || typeof ev !== "object") e.push("an event page needs document.event");
    else {
      keysOnly(ev, ["startsAt", "endsAt", "timeZone", "location"], "document.event", e);
      if (typeof ev.startsAt !== "string" || !Number.isFinite(Date.parse(ev.startsAt)) || !/(Z|[+-]\d{2}:\d{2})$/.test(ev.startsAt)) e.push("document.event.startsAt must be an ISO time with a zone");
      if (ev.endsAt !== null && (typeof ev.endsAt !== "string" || !Number.isFinite(Date.parse(ev.endsAt)) || Date.parse(ev.endsAt) < Date.parse(ev.startsAt))) e.push("document.event.endsAt must be null or an ISO time after the start");
      if (!isTimeZone(ev.timeZone)) e.push("document.event.timeZone must be an IANA time zone");
      if (ev.location !== null && !isText(ev.location, 200)) e.push("document.event.location must be null or 1-200 characters");
    }
  } else if (d.event !== null) e.push("document.event is only for event pages (null otherwise)");
  if (d.kind === "tool" && d.html === undefined) {
    const t = validateCalculatorSpec(d.tool);
    if (!t.ok) e.push(...t.errors.map((x) => `document.tool: ${x}`));
  } else if (d.tool !== null) e.push("document.tool is only for tool pages (null otherwise)");
  if (!Array.isArray(d.sources) || d.sources.length > LIMITS.sources) e.push(`document.sources must be a list of at most ${LIMITS.sources}`);
  else
    d.sources.forEach((s: any, i: number) => {
      if (!s || typeof s !== "object") return void e.push(`document.sources[${i}] must be an object`);
      keysOnly(s, ["title", "url", "readAt"], `document.sources[${i}]`, e);
      if (!isText(s.title, 200) || !isSafeHref(s.url) || typeof s.readAt !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(s.readAt)) e.push(`document.sources[${i}] needs a title, an https url and a read date`);
    });
  return e.length ? { ok: false, errors: e } : { ok: true, doc: d as PageDocument };
}

const linksIn = (html: string): string[] => [...html.matchAll(/https?:\/\/[^\s"'<>)\\]+/gi)].map((m) => m[0].replace(/&amp;/g, "&"));

const HTML_MAX = 600_000;
/** What a complete page may not carry: anything loaded from elsewhere, a frame, a form sent somewhere, a new base. */
export function htmlProblems(html: unknown): string[] {
  if (typeof html !== "string" || !/<\/html>\s*$/i.test(html)) return ["document.html must be a complete HTML page"];
  const e: string[] = [];
  if (html.length > HTML_MAX) e.push(`document.html must be at most ${HTML_MAX} characters`);
  if (/<(?:script|link|img|source|video|audio|iframe|object|embed)\b[^>]*\b(?:src|href|data)\s*=\s*["']?\s*(?:https?:)?\/\//i.test(html.replace(/<link\b[^>]*canonical[^>]*>/gi, ""))) e.push("document.html loads something from outside the page");
  if (/<(?:iframe|object|embed|base)\b/i.test(html)) e.push("document.html holds a frame, an embed or a base address");
  if (/<form\b[^>]*\baction\s*=\s*["']?\s*https?:/i.test(html)) e.push("document.html sends a form to another address");
  if (/<meta\b[^>]*http-equiv\s*=\s*["']?\s*refresh/i.test(html)) e.push("document.html forwards its visitors");
  return e;
}

function isTimeZone(z: unknown): boolean {
  if (typeof z !== "string" || !z || z.length > 64) return false;
  try {
    return new Intl.DateTimeFormat("en", { timeZone: z }).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

/**
 * The seller rule as it applies to a page or redirect at the site itself (OD-10: checked before external execution,
 * including calls to action and redirects): no recruitment wording in any text, no recruitment URL as a call to
 * action, source link or redirect target. The engine's gates check the same work earlier; this is the last check.
 */
export function sellerRuleDefects(doc: PageDocument | null, redirectTarget?: string | null): string[] {
  const out: string[] = [];
  if (doc) {
    const fields: Record<string, string> = { title: doc.title, summary: doc.summary };
    doc.sections.forEach((s, i) => {
      if (s.heading) fields[`sections[${i}].heading`] = s.heading;
      s.paragraphs.forEach((p, j) => (fields[`sections[${i}].paragraphs[${j}]`] = p));
      s.bullets.forEach((p, j) => (fields[`sections[${i}].bullets[${j}]`] = p));
    });
    if (doc.cta) fields["cta.text"] = doc.cta.text;
    if (doc.tool) doc.tool.services.forEach((s, i) => (fields[`tool.services[${i}].label`] = `${s.label} ${s.unit}`));
    if (doc.html) {
      fields.html = doc.html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;|\s+/g, " ");
      for (const u of linksIn(doc.html)) if (isRecruitmentUrl(u)) out.push(`the page links to a seller-recruitment URL: ${u}`);
    }
    for (const h of findRecruitmentWording(fields)) out.push(`recruitment wording in ${h.field}: "${h.match}"`);
    if (doc.cta && isRecruitmentUrl(doc.cta.href)) out.push(`the call to action links to a seller-recruitment URL: ${doc.cta.href}`);
    for (const s of doc.sources) if (isRecruitmentUrl(s.url)) out.push(`a source links to a seller-recruitment URL: ${s.url}`);
    if (doc.tool) for (const s of doc.tool.services) if (isRecruitmentUrl(s.source.url)) out.push(`a price source links to a seller-recruitment URL: ${s.source.url}`);
  }
  if (redirectTarget && isRecruitmentUrl(redirectTarget)) out.push(`the redirect target is a seller-recruitment URL: ${redirectTarget}`);
  return out;
}

// ------------------------------------------------------------------------------------------------
// From the engine's provider request to documents

/** Labels for buyer calls to action when the work names no text of its own. */
const CTA_LABELS: Partial<Record<CtaType, string>> = {
  browse_services: "Browse services", hire_freelancer: "Find a provider", view_service: "View the service", view_category: "View the category",
  start_trial: "Start a trial", book_demo: "Book a demo", buy_software: "Get started", read_article: "Read the article", use_tool: "Use the tool",
  subscribe: "Subscribe", watch_video: "Watch the video", join_event: "Join the event", learn_more: "Learn more", visit_page: "Visit the page",
  share_service: "View the service",
};

export function slugify(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/g, "") || "page";
}

/**
 * Plain text to sections: blank lines separate blocks; a block starting with "#" starts a section with that heading;
 * a block whose lines all start with "- " or "* " is a bullet list; any other block is a paragraph (its line breaks
 * become spaces). Markup is never interpreted: everything stays text and is escaped by the template.
 */
export function sectionsFromText(text: string): PageSection[] {
  const sections: PageSection[] = [];
  let cur: PageSection = { heading: null, paragraphs: [], bullets: [] };
  const push = () => {
    if (cur.heading !== null || cur.paragraphs.length || cur.bullets.length) sections.push(cur);
  };
  for (const raw of text.replace(/\r\n?/g, "\n").split(/\n\s*\n/)) {
    const block = raw.trim();
    if (!block) continue;
    const lines = block.split("\n").map((l) => l.trim());
    const heading = /^#{1,6}\s+(.+)$/.exec(lines[0]!);
    if (heading) {
      push();
      cur = { heading: heading[1]!.slice(0, LIMITS.heading), paragraphs: [], bullets: [] };
      lines.shift();
      if (!lines.length) continue;
    }
    if (lines.every((l) => /^[-*]\s+/.test(l))) cur.bullets.push(...lines.map((l) => l.replace(/^[-*]\s+/, "").slice(0, LIMITS.bullet)));
    else cur.paragraphs.push(lines.join(" ").slice(0, LIMITS.paragraph));
  }
  push();
  return sections.slice(0, LIMITS.sections).map((s) => ({ ...s, paragraphs: s.paragraphs.slice(0, LIMITS.paragraphs), bullets: s.bullets.slice(0, LIMITS.bullets) }));
}

/** What a family may put in `wo.meta.request.site` (validated again by the server). */
export interface SiteRequest {
  slug?: string;
  kind?: PageKind;
  lang?: string;
  ctaType?: CtaType;
  ctaText?: string;
  summary?: string;
  tool?: CalculatorSpec;
  event?: PageEvent;
  sources?: PageSource[];
  change?: { kind: "content" } | { kind: "cta" } | { kind: "tool" } | { kind: "variant"; share: number } | { kind: "revert_variant" };
  /** A complete page an agent built. */
  html?: string;
  redirect?: { path: string; target?: string | null; status?: 301 | 302 | 307 | 308 };
}

const FORM_KIND: Record<string, PageKind> = { landing_page: "landing", tool_page: "tool", event_page: "event", article: "article" };

/** The buyer call to action for a request: the tracked destination the engine linked, with a buyer label. */
function ctaFrom(p: Record<string, any>, site: SiteRequest): PageDocument["cta"] {
  const href = typeof p.destination === "string" && p.destination ? p.destination : null;
  if (!href) return null;
  const type = (site.ctaType ?? (typeof p.ctaType === "string" && (CTA_TYPES as readonly string[]).includes(p.ctaType) && p.ctaType !== "none" ? p.ctaType : "visit_page")) as CtaType;
  return { type, text: site.ctaText ?? CTA_LABELS[type] ?? "Visit the page", href };
}

/** A new page from the engine's request: the copy's title and text, the tracked destination as its call to action. */
export function pageFromRequest(p: Record<string, any>): PageDocument {
  const site: SiteRequest = (p.site ?? {}) as SiteRequest;
  const text = typeof p.text === "string" ? p.text : "";
  const sections = sectionsFromText(text);
  const firstPara = sections.find((s) => s.paragraphs.length)?.paragraphs[0] ?? "";
  const kind: PageKind = site.kind ?? FORM_KIND[String(p.form)] ?? "landing";
  return {
    v: 1,
    kind,
    lang: site.lang ?? (typeof p.locale === "string" && /^[a-z]{2}(-[A-Z]{2})?$/.test(p.locale) ? p.locale : "en"),
    title: String(p.title ?? "").trim().slice(0, LIMITS.title),
    summary: site.summary ?? (firstPara.length <= LIMITS.summary ? firstPara : ""),
    sections: site.html ? [] : sections,
    cta: site.html ? null : ctaFrom(p, site),
    event: kind === "event" ? (site.event ?? null) : null,
    tool: kind === "tool" ? (site.tool ?? null) : null,
    sources: site.sources ?? [],
    ...(site.html ? { html: site.html } : {}),
  };
}

export function slugFor(p: Record<string, any>): string {
  const site: SiteRequest = (p.site ?? {}) as SiteRequest;
  if (site.slug) return site.slug;
  const fromUrl = typeof p.liveTarget?.url === "string" ? /\/([a-z0-9-]+)\/?$/.exec(new URL(p.liveTarget.url, "https://site.invalid").pathname)?.[1] : null;
  return fromUrl ?? slugify(String(p.title ?? ""));
}

/**
 * The exact state a change to a live page produces, from the live state and the request:
 * - content (default): the control takes the copy's title and text; kind, tool, event and sources stay;
 * - cta: the call to action of every live version moves to the request's tracked destination;
 * - tool: the calculator of every live version takes the request's spec (new verified prices); the copy stays;
 * - variant: a variant of the control with the copy's title and text, served to `share` of views;
 * - revert_variant: the variant is withdrawn and the control alone is served.
 */
export function applyChange(live: PageState, p: Record<string, any>): { ok: true; state: PageState } | { ok: false; error: string } {
  const site: SiteRequest = (p.site ?? {}) as SiteRequest;
  const change = site.change ?? { kind: "content" as const };
  const withCopy = (d: PageDocument): PageDocument => {
    const sections = sectionsFromText(String(p.text ?? ""));
    const firstPara = sections.find((s) => s.paragraphs.length)?.paragraphs[0] ?? "";
    return { ...d, title: String(p.title ?? "").trim().slice(0, LIMITS.title) || d.title, summary: firstPara.length <= LIMITS.summary ? firstPara : d.summary, sections: sections.length ? sections : d.sections, tool: d.kind === "tool" ? (site.tool ?? d.tool) : null };
  };
  switch (change.kind) {
    case "content":
      return { ok: true, state: { control: withCopy(live.control), variant: live.variant } };
    case "cta": {
      const cta = ctaFrom(p, { ...site, ctaType: site.ctaType ?? live.control.cta?.type, ctaText: site.ctaText ?? live.control.cta?.text });
      if (!cta) return { ok: false, error: "a call-to-action change needs the new tracked destination" };
      const move = (d: PageDocument): PageDocument => ({ ...d, cta: { ...cta, type: d.cta?.type ?? cta.type, text: d.cta?.text ?? cta.text } });
      return { ok: true, state: { control: move(live.control), variant: live.variant ? { ...live.variant, document: move(live.variant.document) } : null } };
    }
    case "tool": {
      if (live.control.kind !== "tool") return { ok: false, error: "only a tool page has a calculator to update" };
      if (!site.tool) return { ok: false, error: "a calculator change needs the new calculator spec" };
      const retool = (d: PageDocument): PageDocument => ({ ...d, tool: site.tool! });
      return { ok: true, state: { control: retool(live.control), variant: live.variant ? { ...live.variant, document: retool(live.variant.document) } : null } };
    }
    case "variant": {
      if (live.variant) return { ok: false, error: "a variant is already live on this page" };
      if (!(typeof change.share === "number" && change.share > 0 && change.share < 1)) return { ok: false, error: "a variant needs a share between 0 and 1 (from the recorded experiment.share choice)" };
      return { ok: true, state: { control: live.control, variant: { document: withCopy(live.control), share: change.share } } };
    }
    case "revert_variant":
      if (!live.variant) return { ok: false, error: "no variant is live on this page" };
      return { ok: true, state: { control: live.control, variant: null } };
    default:
      return { ok: false, error: `unknown change ${(change as { kind: string }).kind}` };
  }
}

/** The redirect a request asks for: an explicit target, else the request's tracked destination. */
export function redirectFromRequest(p: Record<string, any>): RedirectState | null {
  const r = (p.site as SiteRequest | undefined)?.redirect;
  if (!r || !isRedirectPath(r.path)) return null;
  const target = r.target === null ? null : typeof r.target === "string" ? r.target : typeof p.destination === "string" ? p.destination : null;
  return { path: r.path, target, status: target ? (r.status ?? 302) : null };
}
