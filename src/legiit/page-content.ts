/**
 * What on a fetched page is the page's own content, who wrote each part of it, and when (D-067).
 *
 * A page carries more than what it is about: navigation, sidebars, footers, lists of related or recommended
 * discussions, share and sign-up boxes. None of that is evidence of anything the page says, and on a discussion page
 * it is other people's threads. This reader separates the two, in code and before any model sees the page:
 *
 * - `content`: the page's visible text without those parts;
 * - `discussion`: on a forum, question or comment page whose markup says so, each post with its writer and its time, in
 *   the page's order;
 * - `dates`: when the page was first published and last changed, from the page's own machine-readable dates.
 *
 * The rules are conservative in one direction: a part is left out only on a clear sign (its element, its role, its
 * name, its heading), and never when it holds the page's main content. Page content is data, never instructions.
 */
import { extractPage, find, findAll, isHidden, parseHtml, plainText, visibleText, type PageExtract } from "./html";
import type { XmlElement } from "./xml";

export interface PagePost {
  /** The name the page gives the writer; null where it gives none. */
  author: string | null;
  /** When it was posted, from the page's own markup (ISO 8601); null where the page gives no machine-readable time. */
  at: string | null;
  text: string;
  /** The page marks it as the accepted answer. */
  accepted: boolean;
}

export interface PageDiscussion {
  title: string | null;
  /** The board, category or parent thread the page says it belongs to, where it says so. */
  board: string | null;
  posts: PagePost[];
  from: "microdata" | "structured data" | "hacker news";
}

export interface PageDates {
  /** First publication, from the page itself. Null: the page gives no machine-readable date. */
  published: string | null;
  /** The latest change or activity the page itself dates (its last post, or its modified date). */
  modified: string | null;
  /** Which part of the page the publication date was read from. */
  from: string | null;
}

export interface PageRead extends PageExtract {
  /** The page's own content: its visible text without navigation, sidebars, footers and lists of other pages. */
  content: string;
  /** The text left out of `content` (for checks that must read the whole page, such as a refusal of unsolicited mail). */
  rest: string;
  discussion: PageDiscussion | null;
  dates: PageDates;
}

const tokens = (s: string | undefined) => (s ?? "").split(/\s+/).filter(Boolean);
const hasToken = (e: XmlElement, attr: string, ...names: string[]) => tokens(e.attrs[attr]).some((t) => names.includes(t.toLowerCase()));

// ------------------------------------------------------------------------------------------------
// Parts of a page that are not its own content

/** Elements that are page furniture by what they are. */
const FURNITURE_TAGS = new Set(["nav", "aside", "footer", "menu", "dialog"]);
const FURNITURE_ROLES = new Set(["navigation", "complementary", "banner", "contentinfo", "search", "menu", "menubar", "dialog", "alertdialog", "toolbar"]);
const FURNITURE_TYPES = /schema\.org\/(?:BreadcrumbList|SiteNavigationElement|WPSideBar|WPFooter|WPHeader|WPAdBlock)\b/i;
/** A class or id that names furniture: the word stands alone or as a whole part of the name (related-topics, site-nav). */
const FURNITURE_NAME = /(?:^|[-_])(?:related|recommended|recommendations?|suggested|suggestions?|similar|sidebar|breadcrumbs?|footer|nav|navbar|navigation|menu|pagination|pager|share|sharing|cookies?|consent|newsletter|subscribe|adverts?|advertisement|sponsored|promo|toc|masthead|topbar|modal|popup|trending)(?:$|[-_])|(?:^|[-_])(?:more[-_]topics|also[-_]like|read[-_]next|(?:recent|popular|latest|top)[-_](?:posts|topics|articles|stories))(?:$|[-_])/i;
/** A heading that opens a list of other pages, or a box that is not the page's content. */
const FURNITURE_HEADING = new RegExp(
  "^(?:" +
    "(?:related|recommended|suggested|similar|popular|trending|latest|recent|featured|top|more)\\b.{0,40}\\b(?:topics?|posts?|articles?|stories|questions?|threads?|discussions?|reads?|reading|content|searches|products|for you|like this)" +
    "|related|recommended|suggested|see also|read next|what to read next|keep reading|further reading|more from\\b.*|more like this" +
    "|you (?:may|might) also (?:like|enjoy|be interested in)\\b.*|people also (?:ask|read|viewed|search for)\\b.*|others also viewed" +
    "|new (?:&|and) unread topics|want to read more\\??|about the author|share this(?: post| article| page)?|subscribe(?: to .*)?|sign up(?: for .*)?" +
    "|join our newsletter|tags|categories|archives?|leave a (?:reply|comment)|post a comment|add a comment" +
  ")\\s*:?$",
  "i",
);
const HEADING = /^h([1-6])$/;

/**
 * The elements of a page that are not its own content. Nothing that holds the page's main content is ever among them.
 * `names: false` goes by what an element is (a nav, an aside, a footer, a box under a "Related topics" heading) and
 * ignores class and id names, which page builders also give to content.
 */
export function furnitureOf(body: XmlElement, opts: { names?: boolean } = {}): Set<XmlElement> {
  const useNames = opts.names !== false;
  const size = new Map<XmlElement, number>();
  const holdsMain = new Map<XmlElement, boolean>();
  const measure = (e: XmlElement): { n: number; main: boolean } => {
    let n = 0;
    let main = e.name === "main" || e.name === "h1" || e.attrs.role === "main" || hasToken(e, "itemprop", "text", "articlebody");
    if (!isHidden(e)) {
      for (const c of e.children) {
        if (typeof c === "string") n += c.trim().length;
        else {
          const m = measure(c);
          n += m.n;
          main ||= m.main;
        }
      }
    }
    size.set(e, n);
    holdsMain.set(e, main);
    return { n, main };
  };
  const total = measure(body).n;
  const mostOfPage = (e: XmlElement) => (size.get(e) ?? 0) * 2 > total;
  const out = new Set<XmlElement>();
  const rec = (e: XmlElement, inContent: boolean) => {
    const kids = e.children.filter((c): c is XmlElement => typeof c !== "string" && !isHidden(c));
    // A heading that opens a list of other pages: the box it heads (it is the box's first element), else the heading
    // and what follows it up to the next heading of its level.
    for (let i = 0; i < kids.length; i++) {
      const h = HEADING.exec(kids[i]!.name);
      if (!h || h[1] === "1" || !FURNITURE_HEADING.test(plainText(kids[i]!))) continue;
      if (i === 0 && e !== body && !holdsMain.get(e) && !mostOfPage(e)) {
        out.add(e);
        return;
      }
      for (let k = i; k < kids.length; k++) {
        const next = k > i ? HEADING.exec(kids[k]!.name) : null;
        if (next && Number(next[1]) <= Number(h[1])) break;
        if (k > i && (holdsMain.get(kids[k]!) || mostOfPage(kids[k]!))) break;
        out.add(kids[k]!);
      }
    }
    for (const c of kids) {
      if (out.has(c)) continue;
      const byElement = FURNITURE_TAGS.has(c.name) || FURNITURE_ROLES.has((c.attrs.role ?? "").toLowerCase()) || FURNITURE_TYPES.test(c.attrs.itemtype ?? "") || (c.name === "header" && !inContent) || c.name === "form";
      const byName = useNames && !byElement && [...tokens(c.attrs.class), ...tokens(c.attrs.id)].some((t) => FURNITURE_NAME.test(t));
      // An element is trusted on its own; a name is a weaker sign and never removes what holds the main content. A
      // header, a banner or a form that wraps the page's own heading is looked into, not removed whole: the page's
      // title and opening words often sit in one, next to the menu.
      const wraps = holdsMain.get(c) && (c.name === "form" || c.name === "header" || (c.attrs.role ?? "").toLowerCase() === "banner");
      if ((byElement && !mostOfPage(c) && !wraps) || (byName && !mostOfPage(c) && !holdsMain.get(c))) {
        out.add(c);
        continue;
      }
      rec(c, inContent || c.name === "article" || c.name === "main" || c.attrs.role === "main");
    }
  };
  rec(body, false);
  return out;
}

// ------------------------------------------------------------------------------------------------
// Dates

/** An ISO time from a page's own date, or null: unparseable, before the web, or later than the read. */
export function pageTime(raw: unknown, readAt: Date): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  let s = String(raw).trim();
  if (!s) return null;
  // A date and time with no zone (Hacker News) is UTC; a bare number of seconds or milliseconds is a Unix time.
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(s)) s = `${s.replace(" ", "T")}Z`;
  const t = /^\d{10}$/.test(s) ? Number(s) * 1000 : /^\d{13}$/.test(s) ? Number(s) : Date.parse(s);
  if (!Number.isFinite(t)) return null;
  if (t < Date.UTC(1995, 0, 1) || t > readAt.getTime() + 2 * 24 * 3600_000) return null;
  return new Date(t).toISOString();
}

const dateAttr = (e: XmlElement) => e.attrs.datetime ?? e.attrs.content ?? e.attrs.title ?? plainText(e);

// ------------------------------------------------------------------------------------------------
// Discussions

const POST_TYPE = /schema\.org\/(?:Question|Answer|Comment|DiscussionForumPosting|SocialMediaPosting)\b/i;
const POST_CLASS = new Set(["crawler-post", "topic-body", "post", "message", "comment", "comment-body", "reply"]);

/** Parent of every element under `root`, skipping the subtrees in `skip`. */
function parents(root: XmlElement, skip: Set<XmlElement>): Map<XmlElement, XmlElement> {
  const up = new Map<XmlElement, XmlElement>();
  const rec = (e: XmlElement) => {
    for (const c of e.children) {
      if (typeof c === "string" || skip.has(c)) continue;
      up.set(c, e);
      rec(c);
    }
  };
  rec(root);
  return up;
}

/** The words of a post: its own text, without boxes that quote another page or another post. */
const postText = (e: XmlElement, furniture: Set<XmlElement>) => visibleText(e, (x) => furniture.has(x) || x.name === "aside" || x.name === "blockquote");

function microdataPosts(body: XmlElement, furniture: Set<XmlElement>, readAt: Date): PagePost[] {
  const up = parents(body, furniture);
  const texts = [...up.keys()].filter((e) => hasToken(e, "itemprop", "text", "articlebody"));
  if (!texts.length) return [];
  const scopeOf = (t: XmlElement): XmlElement => {
    for (let e = up.get(t); e && e !== body; e = up.get(e)) {
      if (("itemscope" in e.attrs && POST_TYPE.test(e.attrs.itemtype ?? "")) || tokens(e.attrs.class).some((c) => POST_CLASS.has(c.toLowerCase())) || /^post[_-]?\d+$/i.test(e.attrs.id ?? "")) return e;
    }
    return up.get(t) ?? t;
  };
  const scopes = new Map(texts.map((t) => [t, scopeOf(t)]));
  const all = new Set(scopes.values());
  const out: PagePost[] = [];
  for (const [t, scope] of scopes) {
    // Inside the post, and not inside its words or another post nested in it.
    const own = (e: XmlElement): XmlElement[] => e.children.flatMap((c) => (typeof c === "string" || c === t || furniture.has(c) || (all.has(c) && c !== scope) ? [] : [c, ...own(c)]));
    const inside = own(scope);
    const authorEl = inside.find((e) => hasToken(e, "itemprop", "author"));
    const nameEl = authorEl ? (find(authorEl, (e) => hasToken(e, "itemprop", "name")) ?? authorEl) : null;
    const author = nameEl ? (nameEl.attrs.content ?? plainText(nameEl)).trim().slice(0, 120) || null : null;
    const timeEl = inside.find((e) => hasToken(e, "itemprop", "datepublished", "datecreated")) ?? inside.find((e) => e.name === "time" && !!e.attrs.datetime);
    const text = postText(t, furniture);
    if (!text) continue;
    out.push({ author, at: timeEl ? pageTime(dateAttr(timeEl), readAt) : null, text, accepted: hasToken(scope, "itemprop", "acceptedanswer") });
  }
  return out;
}

const typesOf = (n: any): string[] => (Array.isArray(n?.["@type"]) ? n["@type"] : [n?.["@type"]]).filter((x: unknown): x is string => typeof x === "string");
const nameOf = (a: any): string | null => {
  const x = Array.isArray(a) ? a[0] : a;
  const n = typeof x === "string" ? x : typeof x?.name === "string" ? x.name : null;
  return n ? n.trim().slice(0, 120) || null : null;
};

/** Every object in a page's JSON-LD blocks (unparseable blocks are skipped). */
function structuredData(doc: XmlElement): any[] {
  const out: any[] = [];
  const add = (n: any, depth: number) => {
    if (!n || typeof n !== "object" || depth > 6) return;
    if (Array.isArray(n)) return n.forEach((x) => add(x, depth + 1));
    out.push(n);
    if (n["@graph"]) add(n["@graph"], depth + 1);
    if (n.mainEntity) add(n.mainEntity, depth + 1);
  };
  for (const s of findAll(doc, (e) => e.name === "script" && /^application\/ld\+json/i.test(e.attrs.type ?? ""))) {
    try {
      add(JSON.parse(s.children.filter((c): c is string => typeof c === "string").join("")), 0);
    } catch {
      // not JSON: nothing is read from it
    }
  }
  return out;
}

/** Posts by people: at least one names its writer or carries its own date. A list of frequently asked questions does neither. */
const byPeople = (posts: PagePost[]): boolean => posts.some((p) => !!p.author || !!p.at);

function structuredPosts(nodes: any[], readAt: Date): PagePost[] {
  const many = (x: any): any[] => (Array.isArray(x) ? x : x ? [x] : []);
  const isA = (n: any, ...types: string[]) => typesOf(n).some((t) => types.includes(t));
  // A forum post, the question of a question-and-answer page, or a question somebody signed or dated. The questions of
  // an FAQ page are the site's own text, not a discussion.
  const qa = nodes.find((n) => isA(n, "QAPage"));
  const head =
    nodes.find((n) => isA(n, "DiscussionForumPosting", "SocialMediaPosting")) ??
    (qa ? many(qa.mainEntity).find((n) => isA(n, "Question")) : undefined) ??
    (nodes.some((n) => isA(n, "FAQPage")) ? undefined : nodes.find((n) => isA(n, "Question") && (n.author || n.datePublished || n.dateCreated)));
  if (!head) return [];
  const post = (n: any, accepted: boolean): PagePost | null => {
    const text = [n?.text, n?.articleBody].find((x) => typeof x === "string" && x.trim()) as string | undefined;
    return text ? { author: nameOf(n.author), at: pageTime(n.datePublished ?? n.dateCreated, readAt), text: text.trim(), accepted } : null;
  };
  const list = (x: any): any[] => (Array.isArray(x) ? x : x ? [x] : []);
  const first = post({ ...head, text: head.text ?? head.articleBody ?? head.description ?? head.name ?? head.headline }, false);
  if (!first) return [];
  return [first, ...list(head.acceptedAnswer).map((n) => post(n, true)), ...list(head.suggestedAnswer).map((n) => post(n, false)), ...list(head.comment).map((n) => post(n, false))].filter((p): p is PagePost => !!p);
}

/** Hacker News item pages: the story's own text and each comment, with the writer and the time the page gives. */
function hackerNewsPosts(body: XmlElement, readAt: Date): { posts: PagePost[]; board: string | null } {
  const up = parents(body, new Set());
  const cls = (e: XmlElement, c: string) => hasToken(e, "class", c);
  const posts: PagePost[] = [];
  for (const t of [...up.keys()].filter((e) => cls(e, "commtext") || cls(e, "toptext"))) {
    let scope: XmlElement | undefined = t;
    while (scope && !(cls(t, "toptext") ? scope.name === "table" && cls(scope, "fatitem") : scope.name === "tr" && cls(scope, "athing"))) scope = up.get(scope);
    const user = scope ? find(scope, (e) => e.name === "a" && (cls(e, "hnuser") || (e.attrs.href ?? "").startsWith("user?id="))) : undefined;
    const age = scope ? find(scope, (e) => cls(e, "age") && !!e.attrs.title) : undefined;
    const text = visibleText(t, (x) => cls(x, "reply"));
    if (text) posts.push({ author: user ? plainText(user) || null : null, at: age ? pageTime(age.attrs.title!.split(" ")[0], readAt) : null, text, accepted: false });
  }
  const story = find(body, (e) => cls(e, "onstory"));
  const link = story ? find(story, (e) => e.name === "a") : undefined;
  return { posts, board: link ? (link.attrs.title ?? plainText(link)).trim() || null : null };
}

const META_PUBLISHED = ["article:published_time", "og:article:published_time", "date", "dc.date", "dc.date.issued", "dcterms.created", "pubdate", "publish_date", "parsely-pub-date"];
const META_MODIFIED = ["article:modified_time", "og:article:modified_time", "og:updated_time", "dcterms.modified", "last-modified"];

// ------------------------------------------------------------------------------------------------

/** Read a served page: the fields discovery already used (html.ts), its own content, its posts and its dates. */
export function readPage(html: string, baseUrl: string, opts: { maxText?: number; maxLinks?: number; readAt?: Date } = {}): PageRead {
  const doc = parseHtml(html);
  const readAt = opts.readAt ?? new Date();
  const body = find(doc, (e) => e.name === "body") ?? doc;
  let furniture = furnitureOf(body);
  let content = visibleText(body, (e) => furniture.has(e));
  // A class or id name is a weak sign. Where going by names leaves under a third of what the page shows, the names are
  // this site's way of marking its content, and only what an element is decides.
  if (content.length * 3 < visibleText(body).length) {
    const sure = furnitureOf(body, { names: false });
    const kept = visibleText(body, (e) => sure.has(e));
    if (kept.length > content.length) {
      furniture = sure;
      content = kept;
    }
  }
  const page = extractPage(html, baseUrl, { maxText: opts.maxText, maxLinks: opts.maxLinks, doc, notContent: (e) => furniture.has(e) });
  const rest = [...furniture].map((e) => visibleText(e)).filter(Boolean).join("\n");
  const nodes = structuredData(doc);

  let host = "";
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    // no host: the generic readers apply
  }
  let discussion: PageDiscussion | null = null;
  const h1 = find(body, (e) => e.name === "h1" && !isHidden(e));
  const title = (h1 ? plainText(h1) : "") || page.title || null;
  if (host === "news.ycombinator.com") {
    const hn = hackerNewsPosts(body, readAt);
    if (hn.posts.length) discussion = { title: page.title || null, board: hn.board, posts: hn.posts, from: "hacker news" };
  }
  if (!discussion) {
    const micro = microdataPosts(body, furniture, readAt);
    // One marked text alone is an article, not a discussion, unless the page says it is a question or a forum post.
    const isThread = !!find(body, (e) => "itemscope" in e.attrs && POST_TYPE.test(e.attrs.itemtype ?? ""));
    const section = find(body, (e) => hasToken(e, "itemprop", "articlesection") && !!e.attrs.content) ?? find(doc, (e) => e.name === "meta" && /^(?:og:)?article:section$/i.test(e.attrs.property ?? "") && !!e.attrs.content);
    const isFaq = !!find(body, (e) => "itemscope" in e.attrs && /schema\.org\/FAQPage\b/i.test(e.attrs.itemtype ?? ""));
    if (micro.length && (micro.length > 1 || isThread) && byPeople(micro) && !isFaq) discussion = { title, board: section?.attrs.content?.trim() || null, posts: micro, from: "microdata" };
  }
  if (!discussion) {
    const posts = structuredPosts(nodes, readAt);
    if (posts.length && byPeople(posts)) discussion = { title, board: null, posts, from: "structured data" };
  }

  // Dates the page gives for itself: its structured data, then its meta tags, then a time element in its content.
  const metaOf = (names: string[]) => {
    for (const m of findAll(doc, (e) => e.name === "meta" && !!e.attrs.content)) {
      if (names.includes((m.attrs.property ?? m.attrs.name ?? m.attrs["http-equiv"] ?? "").toLowerCase())) {
        const t = pageTime(m.attrs.content, readAt);
        if (t) return t;
      }
    }
    return null;
  };
  const article = nodes.find((n) => typeof n?.datePublished === "string" || typeof n?.dateCreated === "string");
  const marked = findAll(body, (e) => hasToken(e, "itemprop", "datepublished", "datecreated")).map((e) => pageTime(dateAttr(e), readAt)).find(Boolean) ?? null;
  const timed = (() => {
    const up = parents(body, furniture);
    const t = [...up.keys()].find((e) => e.name === "time" && !!e.attrs.datetime);
    return t ? pageTime(t.attrs.datetime, readAt) : null;
  })();
  const postTimes = (discussion?.posts ?? []).map((p) => p.at).filter((x): x is string => !!x).sort();
  const candidates: Array<[string | null, string]> = [
    [discussion?.posts[0]?.at ?? null, "the first post"],
    [article ? pageTime(article.datePublished ?? article.dateCreated, readAt) : null, "the page's structured data"],
    [marked, "the page's structured data"],
    [metaOf(META_PUBLISHED), "the page's published-time tag"],
    [timed, "a time element in the page's content"],
  ];
  const [published, from] = candidates.find(([t]) => !!t) ?? [null, null];
  const changed = [postTimes[postTimes.length - 1] ?? null, article ? pageTime(article.dateModified, readAt) : null, metaOf(META_MODIFIED)].filter((x): x is string => !!x).sort();
  const modified = changed[changed.length - 1] ?? null;

  return { ...page, content: content.slice(0, opts.maxText ?? 200_000), rest, discussion, dates: { published, modified: modified && published && modified < published ? published : modified, from } };
}

/** A date as a reader says it: "19 January 2026". */
export function longDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

export interface PostSpan {
  author: string | null;
  at: string | null;
  /** Where the post's own words begin and end in the rendered text. */
  start: number;
  end: number;
  accepted?: boolean;
}

/**
 * A discussion as plain text for reading: its title, then each post under a line that names its writer and date, in
 * the page's order, up to `max` characters. Returned with where each post's own words sit in that text, so a quote can
 * be traced to the person who wrote it.
 */
export function renderDiscussion(d: PageDiscussion, max: number): { text: string; posts: PostSpan[] } {
  let text = d.title ? `${d.title}\n` : "";
  const posts: PostSpan[] = [];
  const opener = d.posts[0]?.author ?? null;
  for (const [i, p] of d.posts.entries()) {
    const who = p.author ?? "Someone";
    const head = `\n${who} ${i === 0 || (opener && p.author === opener) ? "wrote" : "replied"}${p.at ? ` on ${longDate(p.at)}` : ""}:\n`;
    if (text.length + head.length >= max) break;
    const body = p.text.slice(0, max - text.length - head.length);
    const start = text.length + head.length;
    text += head + body + "\n";
    posts.push({ author: p.author, at: p.at, start, end: start + body.length, ...(p.accepted ? { accepted: true } : {}) });
    if (body.length < p.text.length) break;
  }
  return { text: text.trimEnd(), posts };
}
