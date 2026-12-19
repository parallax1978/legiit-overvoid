/**
 * Tolerant XML reader for sitemaps and feeds. Real feeds are often not well-formed (Legiit's own blog feed is an RSS
 * channel wrapped in a non-standard <posts> root, with <item> elements nested inside <category>), so this parser
 * never throws: it builds the best tree it can and lists what it had to repair in `errors`.
 *
 * Supported: elements with attributes (namespace prefixes are kept in the name; `local()` strips them), text,
 * CDATA (verbatim), comments, processing instructions and DOCTYPE (skipped), the five XML entities, numeric
 * character references and a few common HTML entities that feeds use in text.
 */
export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
}
export type XmlNode = XmlElement | string;

const NAMED: Record<string, string> = {
  lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: "\u00a0", ndash: "\u2013", mdash: "\u2014", hellip: "\u2026",
  lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d", copy: "\u00a9", reg: "\u00ae", trade: "\u2122", laquo: "\u00ab", raquo: "\u00bb",
  bull: "\u2022", middot: "\u00b7", eacute: "\u00e9", egrave: "\u00e8", aacute: "\u00e1", oacute: "\u00f3", uacute: "\u00fa", iacute: "\u00ed", ntilde: "\u00f1",
  uuml: "\u00fc", ouml: "\u00f6", auml: "\u00e4", szlig: "\u00df", ccedil: "\u00e7",
};

export function decodeEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

const ATTR = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

export function parseAttrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(ATTR)) {
    const name = m[1]!;
    if (name in out) continue;
    out[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

export function parseXml(src: string): { root: XmlElement | null; errors: string[] } {
  const doc: XmlElement = { name: "#document", attrs: {}, children: [] };
  const stack: XmlElement[] = [doc];
  const errors: string[] = [];
  let i = 0;
  const n = src.length;
  const top = () => stack[stack.length - 1]!;
  const pushText = (t: string, raw = false) => {
    if (!t) return;
    const v = raw ? t : decodeEntities(t);
    const kids = top().children;
    const last = kids[kids.length - 1];
    if (typeof last === "string") kids[kids.length - 1] = last + v;
    else kids.push(v);
  };
  while (i < n) {
    const lt = src.indexOf("<", i);
    if (lt < 0) {
      pushText(src.slice(i));
      break;
    }
    if (lt > i) pushText(src.slice(i, lt));
    if (src.startsWith("<!--", lt)) {
      const end = src.indexOf("-->", lt + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (src.startsWith("<![CDATA[", lt)) {
      const end = src.indexOf("]]>", lt + 9);
      pushText(src.slice(lt + 9, end < 0 ? n : end), true);
      if (end < 0) errors.push("unterminated CDATA section");
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (src.startsWith("<?", lt)) {
      const end = src.indexOf("?>", lt + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (src.startsWith("<!", lt)) {
      // DOCTYPE, possibly with an internal subset in brackets.
      let depth = 0;
      let j = lt + 2;
      for (; j < n; j++) {
        const c = src[j];
        if (c === "[") depth++;
        else if (c === "]") depth--;
        else if (c === ">" && depth <= 0) break;
      }
      i = j + 1;
      continue;
    }
    const gt = findTagEnd(src, lt + 1);
    if (gt < 0) {
      errors.push("unterminated tag at end of document");
      pushText(src.slice(lt));
      break;
    }
    const inner = src.slice(lt + 1, gt);
    if (src[gt] === ">") i = gt + 1;
    else {
      // A "<" inside a tag: the tag ends where the next one starts.
      errors.push("tag interrupted by '<'");
      i = gt;
    }
    if (inner.startsWith("/")) {
      const name = inner.slice(1).trim();
      let k = stack.length - 1;
      while (k > 0 && stack[k]!.name !== name) k--;
      if (k === 0) {
        errors.push(`unmatched closing tag </${name}>`);
        continue;
      }
      if (k !== stack.length - 1) errors.push(`implicitly closed <${stack[stack.length - 1]!.name}> at </${name}>`);
      stack.length = k;
      continue;
    }
    const selfClosing = inner.endsWith("/");
    const body = selfClosing ? inner.slice(0, -1) : inner;
    const sp = body.search(/\s/);
    const name = (sp < 0 ? body : body.slice(0, sp)).trim();
    if (!name || !/^[A-Za-z_:][\w:.-]*$/.test(name)) {
      // Not a tag (a stray "<" in text): keep it as text.
      errors.push("stray '<' in text");
      pushText(`<${inner}>`, true);
      continue;
    }
    const el: XmlElement = { name, attrs: sp < 0 ? {} : parseAttrs(body.slice(sp)), children: [] };
    top().children.push(el);
    if (!selfClosing) stack.push(el);
  }
  if (stack.length > 1) errors.push(`unclosed elements at end: ${stack.slice(1).map((e) => e.name).join(" > ")}`);
  const root = doc.children.find((c): c is XmlElement => typeof c !== "string") ?? null;
  return { root, errors };
}

/**
 * Index of the ">" that ends a tag starting at `from`, skipping quoted attribute values. A "<" outside quotes
 * means the tag was never closed: its index is returned (the caller resumes there). -1 at end of input.
 */
function findTagEnd(src: string, from: number): number {
  let q: string | null = null;
  for (let j = from; j < src.length; j++) {
    const c = src[j];
    if (q) {
      if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    else if (c === ">") return j;
    else if (c === "<") return j;
  }
  return -1;
}

export const local = (name: string): string => {
  const c = name.indexOf(":");
  return (c < 0 ? name : name.slice(c + 1)).toLowerCase();
};
export const prefix = (name: string): string | null => {
  const c = name.indexOf(":");
  return c < 0 ? null : name.slice(0, c).toLowerCase();
};
export const isEl = (n: XmlNode): n is XmlElement => typeof n !== "string";
export const childEls = (el: XmlElement, localName?: string): XmlElement[] => el.children.filter(isEl).filter((c) => !localName || local(c.name) === localName);
export const child = (el: XmlElement, localName: string): XmlElement | undefined => el.children.find((c): c is XmlElement => isEl(c) && local(c.name) === localName);
export function textOf(el: XmlElement | undefined): string {
  if (!el) return "";
  let s = "";
  for (const c of el.children) s += typeof c === "string" ? c : textOf(c);
  return s;
}
export const childText = (el: XmlElement, localName: string): string | null => {
  const c = child(el, localName);
  return c ? textOf(c).trim() : null;
};
/** Depth-first search for descendants with a local name (not descending into matches). */
export function descendants(el: XmlElement, localName: string, out: XmlElement[] = []): XmlElement[] {
  for (const c of el.children) {
    if (!isEl(c)) continue;
    if (local(c.name) === localName) out.push(c);
    else descendants(c, localName, out);
  }
  return out;
}
