/**
 * Deterministic page templates for the marketing site. The same function renders the public page and the private
 * preview a reviewer sees, so a preview is the page as it will be served.
 *
 * Safety: the template is fixed code. Every value from a document is escaped for its context (text or attribute);
 * links are only the https URLs the page model validated. There is no script at all (the calculator is a plain form
 * whose result the server computes with src/site/calculator.ts), no third-party embed, no external font or image,
 * and the Content-Security-Policy below forbids anything else: inline style is allowed by its hash only.
 */
import { createHash } from "node:crypto";
import { BOUNDS, compute, formatMinor, FREQUENCIES, inputFromQuery, type CalculatorResult, type CalculatorSpec, type Frequency } from "./calculator";
import type { PageDocument, RedirectState } from "./document";

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s: unknown): string => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]!);

const CSS = `:root{color-scheme:light;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;line-height:1.55;color:#1b1f24;background:#fff}
body{margin:0}main{max-width:46rem;margin:0 auto;padding:1.5rem 1rem 3rem}h1{font-size:1.9rem;line-height:1.2;margin:.5rem 0 1rem}
h2{font-size:1.3rem;margin:2rem 0 .5rem}.lead{font-size:1.1rem;color:#3a4048}.cta{display:inline-block;margin:1.25rem 0;padding:.8rem 1.2rem;border-radius:.4rem;background:#0b5cad;color:#fff;font-weight:600;text-decoration:none}
.cta:focus,.cta:hover{background:#08427c;outline:3px solid #f5b400;outline-offset:2px}table{border-collapse:collapse;width:100%;margin:1rem 0}th,td{border-bottom:1px solid #d6dae0;padding:.45rem .35rem;text-align:left;vertical-align:top}
td.n,th.n{text-align:right}fieldset{border:1px solid #d6dae0;border-radius:.4rem;margin:1rem 0;padding:.75rem}label{display:block;font-weight:600;margin:.4rem 0 .15rem}
input,select{font:inherit;padding:.4rem;border:1px solid #8a929c;border-radius:.3rem;max-width:100%}button{font:inherit;padding:.6rem 1rem;border-radius:.4rem;border:0;background:#0b5cad;color:#fff;font-weight:600}
.row{display:flex;flex-wrap:wrap;gap:.75rem}.row>div{flex:1 1 9rem}.muted{color:#5b636d;font-size:.92rem}.problem{color:#9b1c1c}.total{font-size:1.2rem;font-weight:700}
.banner{background:#fff4ce;border-bottom:1px solid #e0c96b;padding:.5rem 1rem;font-weight:600}footer{margin-top:2.5rem;border-top:1px solid #d6dae0;padding-top:1rem}`;
const CSS_HASH = createHash("sha256").update(CSS).digest("base64");

/** No scripts, no frames, no external anything: same-origin forms and the page's own hashed style only. */
export const SITE_CSP = `default-src 'none'; style-src 'sha256-${CSS_HASH}'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;
/** The private preview is shown inside the dashboard in a sandboxed frame: same rules, framed only by the dashboard. */
export const PREVIEW_CSP = `default-src 'none'; style-src 'sha256-${CSS_HASH}'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`;

/**
 * A page an agent built runs in an origin of its own: its scripts work, and they reach no cookie, storage, form or
 * address. Links open for a person who clicks them. Pictures come from this site only.
 */
const BUILT = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'";
export const cspFor = (doc: PageDocument, mode: "public" | "preview"): string =>
  doc.html === undefined ? (mode === "public" ? SITE_CSP : PREVIEW_CSP) : `sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox${mode === "public" ? " allow-top-navigation-by-user-activation" : ""}; ${BUILT}; frame-ancestors ${mode === "public" ? "'none'" : "'self'"}`;

/** A page an agent built, with the address, state and version every page here declares. */
function builtPage(html: string, o: RenderOptions): string {
  const head = `<link rel="canonical" href="${esc(o.url)}"><meta name="robots" content="${o.mode === "preview" ? "noindex,nofollow" : "index,follow"}">
<meta name="overvoid-state" content="${esc(o.stateHash)}"><meta name="overvoid-version" content="${esc(o.versionHash)}">`;
  const clean = html.replace(/<link\b[^>]*\brel\s*=\s*["']?canonical[^>]*>/gi, "").replace(/<meta\b[^>]*\bname\s*=\s*["']?(?:robots|overvoid-[a-z]+)[^>]*>/gi, "").replace(/image:([0-9a-f-]{36})/g, (m, id) => (o.mode === "public" ? `/i/${id}` : m));
  return /<\/head>/i.test(clean) ? clean.replace(/<\/head>/i, () => `${head}</head>`) : clean.replace(/<html[^>]*>/i, (m) => `${m}<head>${head}</head>`);
}

export interface RenderOptions {
  /** Absolute public URL of the page (canonical). */
  url: string;
  stateHash: string;
  versionHash: string;
  /** "public": served on the marketing host. "preview": private, never indexed, links inert. */
  mode: "public" | "preview";
  /** The call to action's href as served (the counting redirect on the marketing host); defaults to the target. */
  ctaHref?: string;
  /** The calculator's query (tool pages). */
  query?: URLSearchParams;
  /** Label shown on a private preview ("Live now", "After approval"). */
  previewLabel?: string;
}

const FREQ_LABEL: Record<Frequency, string> = { once: "Once", monthly: "Every month", quarterly: "Every quarter", yearly: "Every year" };

function freqSelect(name: string, value: Frequency, id: string): string {
  return `<select id="${esc(id)}" name="${esc(name)}">${FREQUENCIES.map((f) => `<option value="${f}"${f === value ? " selected" : ""}>${FREQ_LABEL[f]}</option>`).join("")}</select>`;
}

function calculatorHtml(spec: CalculatorSpec, query: URLSearchParams | undefined, mode: RenderOptions["mode"]): { html: string; used: boolean } {
  const parsed = query ? inputFromQuery(spec, query) : null;
  let result: CalculatorResult | null = null;
  const problems = parsed?.problems ?? [];
  if (parsed && !problems.length) {
    try {
      result = compute(spec, parsed.input);
    } catch (e) {
      problems.push((e as Error).message);
    }
  }
  const q = query ?? new URLSearchParams();
  const money = (m: number) => formatMinor(m, spec.currency, spec.minorDigits);
  const rows = spec.services
    .map((s) => {
      const qid = `q_${s.id}`;
      return `<tr><td><label for="${esc(qid)}">${esc(s.label)}</label><span class="muted">${esc(money(s.unitMinor))} ${esc(s.unit)} · <a href="${esc(s.source.url)}" rel="nofollow noopener">source</a>, read ${esc(s.source.readAt)}</span></td>
<td><input id="${esc(qid)}" name="${esc(qid)}" type="number" inputmode="numeric" min="0" max="${BOUNDS.quantity}" step="1" value="${esc(q.get(qid) ?? "")}" aria-label="How many: ${esc(s.label)}"></td>
<td>${freqSelect(`f_${s.id}`, (FREQUENCIES as readonly string[]).includes(q.get(`f_${s.id}`) ?? "") ? (q.get(`f_${s.id}`) as Frequency) : "monthly", `f_${s.id}`)}</td></tr>`;
    })
    .join("\n");
  const custom = Array.from({ length: spec.customRows }, (_, i) => {
    const n = i + 1;
    const f = q.get(`c${n}_f`);
    return `<fieldset><legend>Another SEO service you were quoted for (row ${n})</legend><div class="row">
<div><label for="c${n}_label">Service</label><input id="c${n}_label" name="c${n}_label" maxlength="${BOUNDS.label}" value="${esc(q.get(`c${n}_label`) ?? "")}"></div>
<div><label for="c${n}_price">Your quote per unit${spec.currency ? ` (${esc(spec.currency)})` : ""}</label><input id="c${n}_price" name="c${n}_price" inputmode="decimal" value="${esc(q.get(`c${n}_price`) ?? "")}"></div>
<div><label for="c${n}_q">How many</label><input id="c${n}_q" name="c${n}_q" type="number" inputmode="numeric" min="0" max="${BOUNDS.quantity}" step="1" value="${esc(q.get(`c${n}_q`) ?? "")}"></div>
<div><label for="c${n}_f">How often</label>${freqSelect(`c${n}_f`, (FREQUENCIES as readonly string[]).includes(f ?? "") ? (f as Frequency) : "monthly", `c${n}_f`)}</div></div></fieldset>`;
  }).join("\n");
  const months = q.get("m") ?? "";
  const form = `<form method="get" action=""${mode === "preview" ? ' aria-disabled="true"' : ""} aria-describedby="calc-help">
<p id="calc-help" class="muted">Enter what you plan to buy. Prices shown are Legiit catalogue prices with their source and date; for anything else, enter the quote you were given.</p>
${spec.services.length ? `<table><thead><tr><th scope="col">Service</th><th scope="col">How many</th><th scope="col">How often</th></tr></thead><tbody>\n${rows}\n</tbody></table>` : ""}
${custom}
<label for="m">Over how many months?</label><input id="m" name="m" type="number" inputmode="numeric" min="1" max="${BOUNDS.months}" step="1" required value="${esc(months)}">
<p><button type="submit">Calculate</button></p></form>`;
  let out = "";
  if (problems.length) out = `<div role="alert"><p class="problem">Please check:</p><ul>${problems.map((p) => `<li class="problem">${esc(p)}</li>`).join("")}</ul></div>`;
  else if (result) {
    const lines = result.lines
      .map((l) => `<tr><td>${esc(l.label)}${l.priceSource === "buyer_quote" ? ' <span class="muted">(your quote)</span>' : ""}</td><td class="n">${l.quantity}</td><td>${esc(FREQ_LABEL[l.frequency])} (${l.occurrences}×)</td><td class="n">${l.unitMinor === null ? "—" : esc(money(l.unitMinor))}</td><td class="n">${l.subtotalMinor === null ? "Enter your quote" : esc(money(l.subtotalMinor))}</td></tr>`)
      .join("");
    out = `<section aria-live="polite"><h2>Your estimate over ${result.months} month${result.months === 1 ? "" : "s"}</h2>
<table><thead><tr><th scope="col">Service</th><th scope="col" class="n">How many</th><th scope="col">How often</th><th scope="col" class="n">Unit price</th><th scope="col" class="n">Cost</th></tr></thead><tbody>${lines}</tbody></table>
<p class="total">Total: ${esc(money(result.totalMinor))}${result.complete ? "" : " so far"}</p>
${result.complete ? "" : `<p class="muted">Some services have no Legiit catalogue price on record; enter the quote you were given to include them.</p>`}</section>`;
  }
  return { html: `${out}\n${form}`, used: !!result && result.lines.length > 0 };
}

function eventHtml(doc: PageDocument): string {
  const ev = doc.event;
  if (!ev) return "";
  const fmt = (iso: string) => new Intl.DateTimeFormat(doc.lang, { dateStyle: "full", timeStyle: "short", timeZone: ev.timeZone }).format(new Date(iso));
  return `<p><strong>When:</strong> <time datetime="${esc(ev.startsAt)}">${esc(fmt(ev.startsAt))}</time>${ev.endsAt ? ` to <time datetime="${esc(ev.endsAt)}">${esc(fmt(ev.endsAt))}</time>` : ""} (${esc(ev.timeZone)})</p>${ev.location ? `<p><strong>Where:</strong> ${esc(ev.location)}</p>` : ""}`;
}

/** The page as HTML, and whether a calculator request was answered (a tool use). */
export function renderPage(doc: PageDocument, o: RenderOptions): { html: string; toolUsed: boolean } {
  if (doc.html !== undefined) return { html: builtPage(doc.html, o), toolUsed: false };
  const sections = doc.sections
    .map((s) => `${s.heading ? `<h2>${esc(s.heading)}</h2>` : ""}${s.paragraphs.map((p) => `<p>${esc(p)}</p>`).join("")}${s.bullets.length ? `<ul>${s.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>` : ""}`)
    .join("\n");
  const calc = doc.kind === "tool" && doc.tool ? calculatorHtml(doc.tool, o.query, o.mode) : { html: "", used: false };
  const ctaHref = o.mode === "preview" ? (doc.cta?.href ?? "") : (o.ctaHref ?? doc.cta?.href ?? "");
  const cta = doc.cta ? `<p><a class="cta" href="${esc(ctaHref)}"${o.mode === "preview" ? ' target="_blank" rel="noopener noreferrer"' : ' rel="noopener"'}>${esc(doc.cta.text)}</a></p>` : "";
  const sources = doc.sources.length ? `<footer><h2>Sources</h2><ul>${doc.sources.map((s) => `<li><a href="${esc(s.url)}" rel="nofollow noopener">${esc(s.title)}</a>, read ${esc(s.readAt.slice(0, 10))}</li>`).join("")}</ul></footer>` : "";
  const banner = o.mode === "preview" ? `<div class="banner" role="note">Private preview${o.previewLabel ? `: ${esc(o.previewLabel)}` : ""}. Not public; links are not counted.</div>` : "";
  const html = `<!doctype html>
<html lang="${esc(doc.lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(doc.title)}</title>${doc.summary ? `<meta name="description" content="${esc(doc.summary)}">` : ""}
<link rel="canonical" href="${esc(o.url)}"><meta name="robots" content="${o.mode === "preview" ? "noindex,nofollow" : "index,follow"}">
<meta name="overvoid-state" content="${esc(o.stateHash)}"><meta name="overvoid-version" content="${esc(o.versionHash)}">
<style>${CSS}</style></head>
<body>${banner}<main>
<h1>${esc(doc.title)}</h1>${doc.summary ? `<p class="lead">${esc(doc.summary)}</p>` : ""}
${eventHtml(doc)}
${calc.html}
${sections}
${cta}
${sources}
</main></body></html>`;
  return { html, toolUsed: calc.used };
}

/** A redirect, as a reviewer sees it (text only: a redirect has no page of its own). */
export function describeRedirect(r: RedirectState): string {
  return r.target ? `${r.path} → ${r.target} (HTTP ${r.status})` : `${r.path}: no redirect`;
}

/** The state and version a served page declares (used by the adapter's public check). */
export function declaredHashes(html: string): { state: string | null; version: string | null } {
  const get = (name: string) => new RegExp(`<meta name="${name}" content="([0-9a-f]{64})">`).exec(html)?.[1] ?? null;
  return { state: get("overvoid-state"), version: get("overvoid-version") };
}
