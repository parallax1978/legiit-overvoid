/**
 * Tolerant HTML reader for server-rendered pages (third-party prospect pages, Legiit blog posts). It builds a small
 * tree, never throws, and extracts what discovery and verification need: title, visible text, absolute links,
 * mailto addresses, canonical and og:url, headings and lists. Page content is data, never instructions: nothing here
 * interprets it beyond these fields.
 *
 * Client-rendered pages need the browser renderer (src/legiit/render.ts); this reader sees only the served HTML.
 */
import { decodeEntities, parseAttrs, type XmlElement, type XmlNode } from "./xml";

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RAW = new Set(["script", "style", "textarea", "title", "noscript", "template", "xmp", "iframe", "noembed", "noframes"]);
/** Opening one of these closes an open <p> (a simplified HTML implied-end-tag rule). */
const CLOSES_P = new Set(["address", "article", "aside", "blockquote", "div", "dl", "fieldset", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "main", "nav", "ol", "p", "pre", "section", "table", "ul"]);
const BLOCK = new Set([...CLOSES_P, "li", "dd", "dt", "tr", "td", "th", "br", "body", "html", "figcaption", "figure", "caption", "summary", "details", "option"]);
const HIDDEN_CONTENT = new Set(["script", "style", "noscript", "template", "svg", "head", "iframe", "object", "canvas", "textarea", "select", "button"]);

export function parseHtml(src: string): XmlElement {
  const doc: XmlElement = { name: "#document", attrs: {}, children: [] };
  const stack: XmlElement[] = [doc];
  const top = () => stack[stack.length - 1]!;
  const text = (t: string) => {
    if (!t) return;
    const kids = top().children;
    const last = kids[kids.length - 1];
    if (typeof last === "string") kids[kids.length - 1] = last + t;
    else kids.push(t);
  };
  const closeTo = (name: string): boolean => {
    for (let k = stack.length - 1; k > 0; k--) {
      if (stack[k]!.name === name) {
        stack.length = k;
        return true;
      }
    }
    return false;
  };
  let i = 0;
  const n = src.length;
  let lower: string | null = null;
  while (i < n) {
    const lt = src.indexOf("<", i);
    if (lt < 0) {
      text(decodeEntities(src.slice(i)));
      break;
    }
    if (lt > i) text(decodeEntities(src.slice(i, lt)));
    if (src.startsWith("<!--", lt)) {
      const end = src.indexOf("-->", lt + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (src[lt + 1] === "!" || src[lt + 1] === "?") {
      const end = src.indexOf(">", lt + 2);
      i = end < 0 ? n : end + 1;
      continue;
    }
    const m = /^<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/.exec(src.slice(lt, lt + 8192));
    if (!m) {
      text("<");
      i = lt + 1;
      continue;
    }
    i = lt + m[0].length;
    const closing = m[1] === "/";
    const name = m[2]!.toLowerCase();
    if (closing) {
      if (name === "p" && !stack.some((e) => e.name === "p")) continue;
      closeTo(name);
      continue;
    }
    const rest = m[3] ?? "";
    const el: XmlElement = { name, attrs: parseAttrs(rest.replace(/\/\s*$/, "")), children: [] };
    for (const k of Object.keys(el.attrs)) {
      const lk = k.toLowerCase();
      if (lk !== k) {
        el.attrs[lk] = el.attrs[k]!;
        delete el.attrs[k];
      }
    }
    if (CLOSES_P.has(name) && top().name === "p") stack.length -= 1;
    if (name === "li") {
      // A new <li> closes the previous one in the same list.
      for (let k = stack.length - 1; k > 0; k--) {
        const nm = stack[k]!.name;
        if (nm === "li") {
          stack.length = k;
          break;
        }
        if (nm === "ul" || nm === "ol") break;
      }
    }
    top().children.push(el);
    if (VOID.has(name) || /\/\s*$/.test(rest)) continue;
    if (RAW.has(name)) {
      lower ??= src.toLowerCase();
      const end = lower.indexOf(`</${name}`, i);
      const raw = src.slice(i, end < 0 ? n : end);
      if (raw) el.children.push(name === "title" || name === "textarea" ? decodeEntities(raw) : raw);
      const close = end < 0 ? n : src.indexOf(">", end);
      i = close < 0 ? n : close + 1;
      continue;
    }
    stack.push(el);
  }
  return doc;
}

export function* walk(el: XmlElement): Generator<XmlElement> {
  for (const c of el.children) {
    if (typeof c === "string") continue;
    yield c;
    yield* walk(c);
  }
}
export const find = (el: XmlElement, pred: (e: XmlElement) => boolean): XmlElement | undefined => {
  for (const e of walk(el)) if (pred(e)) return e;
  return undefined;
};
export const findAll = (el: XmlElement, pred: (e: XmlElement) => boolean): XmlElement[] => [...walk(el)].filter(pred);

export const isHidden = (e: XmlElement) => HIDDEN_CONTENT.has(e.name) || "hidden" in e.attrs || e.attrs["aria-hidden"] === "true" || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(e.attrs.style ?? "");

/**
 * Visible text of an element: hidden subtrees and raw-text elements are skipped; block elements break lines. `skip`
 * leaves further subtrees out (page-content.ts: the parts of a page that are not its own content).
 */
export function visibleText(el: XmlElement, skip?: (e: XmlElement) => boolean): string {
  const parts: string[] = [];
  const rec = (node: XmlNode) => {
    if (typeof node === "string") {
      parts.push(node);
      return;
    }
    if (isHidden(node) || skip?.(node)) return;
    const block = BLOCK.has(node.name);
    if (block) parts.push("\n");
    if (node.name === "img" && node.attrs.alt) parts.push(` ${node.attrs.alt} `);
    for (const c of node.children) rec(c);
    if (block) parts.push("\n");
  };
  rec(el);
  return parts
    .join("")
    .replace(/[ \t\f\r\u00a0]+/g, " ")
    .replace(/ *\n[ \n]*/g, "\n")
    .trim();
}

export const plainText = (el: XmlElement): string => visibleText(el).replace(/\s+/g, " ").trim();

export function absoluteUrl(href: string, base: string): string | null {
  try {
    const u = new URL(href.trim(), base);
    return u.protocol === "http:" || u.protocol === "https:" || u.protocol === "mailto:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export interface PageExtract {
  title: string;
  lang: string | null;
  text: string;
  links: string[];
  anchors: Array<{ href: string; text: string }>;
  mailtos: string[];
  canonical: string | null;
  ogUrl: string | null;
  headings: Array<{ level: number; text: string }>;
  /** Lists with the nearest preceding heading, for the resource-list heuristic. */
  lists: Array<{ heading: string | null; items: Array<{ text: string; hrefs: string[] }> }>;
}

/** Extract the fields discovery uses from served HTML. `baseUrl` is the page's final URL. */
export function extractPage(html: string, baseUrl: string, opts: { maxText?: number; maxLinks?: number; doc?: XmlElement; notContent?: (e: XmlElement) => boolean } = {}): PageExtract {
  const doc = opts.doc ?? parseHtml(html);
  const baseEl = find(doc, (e) => e.name === "base" && !!e.attrs.href);
  const base = (baseEl && absoluteUrl(baseEl.attrs.href!, baseUrl)) || baseUrl;
  const titleEl = find(doc, (e) => e.name === "title");
  const htmlEl = find(doc, (e) => e.name === "html");
  const metaContent = (pred: (a: Record<string, string>) => boolean) => find(doc, (e) => e.name === "meta" && pred(e.attrs))?.attrs.content ?? null;
  const ogTitle = metaContent((a) => (a.property ?? a.name ?? "").toLowerCase() === "og:title");
  const canonicalEl = find(doc, (e) => e.name === "link" && (e.attrs.rel ?? "").toLowerCase().split(/\s+/).includes("canonical"));
  const bodyEl = find(doc, (e) => e.name === "body") ?? doc;
  const anchors: Array<{ href: string; text: string }> = [];
  const links = new Set<string>();
  const mailtos = new Set<string>();
  const maxLinks = opts.maxLinks ?? 2_000;
  for (const a of findAll(bodyEl, (e) => e.name === "a" && !!e.attrs.href)) {
    const abs = absoluteUrl(a.attrs.href!, base);
    if (!abs) continue;
    if (abs.startsWith("mailto:")) {
      const addr = decodeURIComponent(abs.slice(7).split("?")[0] ?? "").trim().toLowerCase();
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) mailtos.add(addr);
      continue;
    }
    if (links.size < maxLinks) links.add(abs);
    if (anchors.length < maxLinks) anchors.push({ href: abs, text: plainText(a).slice(0, 200) });
  }
  const headings: PageExtract["headings"] = [];
  const lists: PageExtract["lists"] = [];
  let lastHeading: string | null = null;
  const rec = (el: XmlElement) => {
    for (const c of el.children) {
      // Headings and lists are read from the page's own content: a list of other pages is not one of its lists.
      if (typeof c === "string" || isHidden(c) || opts.notContent?.(c)) continue;
      const h = /^h([1-6])$/.exec(c.name);
      if (h) {
        const t = plainText(c).slice(0, 300);
        if (t) {
          headings.push({ level: Number(h[1]), text: t });
          lastHeading = t;
        }
        continue;
      }
      if (c.name === "ul" || c.name === "ol") {
        const items = c.children
          .filter((x): x is XmlElement => typeof x !== "string" && x.name === "li")
          .map((li) => ({ text: plainText(li).slice(0, 300), hrefs: findAll(li, (e) => e.name === "a" && !!e.attrs.href).map((a) => absoluteUrl(a.attrs.href!, base)).filter((x): x is string => !!x && !x.startsWith("mailto:")) }));
        lists.push({ heading: lastHeading, items });
      }
      rec(c);
    }
  };
  rec(bodyEl);
  const text = visibleText(bodyEl);
  return {
    title: (titleEl ? plainText(titleEl) : "") || (ogTitle ?? "") || headings[0]?.text || "",
    lang: htmlEl?.attrs.lang ?? null,
    text: text.slice(0, opts.maxText ?? 200_000),
    links: [...links],
    anchors,
    mailtos: [...mailtos],
    canonical: canonicalEl?.attrs.href ?? null,
    ogUrl: metaContent((a) => (a.property ?? a.name ?? "").toLowerCase() === "og:url"),
    headings,
    lists,
  };
}

const LEGIIT_HOST = /(^|\.)legiit\.com$/i;

/** Links in an HTML fragment that point to legiit.com (absolute or relative to `baseUrl`); fragments-only links excluded. */
export function countLinksTo(fragmentHtml: string, baseUrl: string, host: RegExp = LEGIIT_HOST): number {
  const doc = parseHtml(fragmentHtml);
  let n = 0;
  for (const a of findAll(doc, (e) => e.name === "a" && !!e.attrs.href)) {
    const href = a.attrs.href!.trim();
    if (!href || href.startsWith("#")) continue;
    const abs = absoluteUrl(href, baseUrl);
    if (!abs || abs.startsWith("mailto:")) continue;
    if (host.test(new URL(abs).hostname)) n++;
  }
  return n;
}
