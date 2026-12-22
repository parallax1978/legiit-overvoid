/**
 * How a reader can follow a link in what each publishing operation actually sends (correction 1, D-049).
 *
 * The pipeline stores the intended destination beside the copy, but a provider only receives the request its adapter
 * builds: Bluesky turns URLs written in the text into link facets, X, LinkedIn, Threads, Discourse, Reddit and Gmail
 * show URLs written in the text, Pinterest carries one `link` field, a site page builds its buyer button from
 * `destination`, Legiit's push and placement interface takes `link`, and Instagram captions and TikTok descriptions carry no clickable link at all. So a destination is
 * reachable only when it is in the part of the request that the adapter turns into something a reader can follow.
 *
 * Each mode is read from the adapter that sends the operation:
 * - "text": URLs in the text the adapter sends are followable (the destination is written into the copy itself);
 * - "field": the adapter sends the destination in a field of its own (Pinterest `link`, a push or placement `link`, the site's `destination`);
 * - "none": the provider shows no clickable link for this operation.
 * Operations not listed carry no copy with a destination (reads, ads, pushes) and are not checked here.
 */
import { linkFacets } from "./bluesky/adapter";

export type LinkMode = "text" | "field" | "none";

export const LINK_DELIVERY: Readonly<Record<string, LinkMode>> = {
  "x.posts.create": "text",
  "x.posts.reply": "text",
  "bluesky.posts.create": "text",
  "bluesky.posts.reply": "text",
  "linkedin.org.posts.create": "text",
  "linkedin.org.comments.reply": "text",
  "threads.posts.create": "text",
  "threads.replies.create": "text",
  "facebook.page.posts.create": "text",
  "facebook.page.comments.reply": "text",
  "discourse.topics.create": "text",
  "discourse.posts.reply": "text",
  "reddit.comments.reply": "text",
  "gmail.messages.send": "text",
  "getresponse.newsletters.send": "text",
  "activecampaign.campaigns.send": "text",
  "youtube.videos.insert": "text",
  "youtube.videos.update": "text",
  "youtube.comments.reply": "text",
  "blog.posts.create": "text",
  "blog.posts.update": "text",
  "pinterest.pins.create": "field",
  "push.campaigns.send": "field",
  "placements.create": "field",
  "site.pages.publish": "field",
  "site.pages.update": "field",
  "instagram.media.publish": "none",
  "instagram.comments.reply": "none",
  "tiktok.video.publish": "none",
};

export function linkModeOf(operation: string | null | undefined): LinkMode | null {
  return operation ? (LINK_DELIVERY[operation] ?? null) : null;
}

/** Operations whose adapter can also attach the link as a preview card, on a post without media only. */
const PREVIEW_FIELD = new Set(["facebook.page.posts.create", "threads.posts.create"]);

const URL_RE = /\bhttps?:\/\/[^\s<>"')\]]+/g;
const trimUrl = (u: string) => u.replace(/[.,;:!?]+$/, "");
const urlsIn = (s: string) => [...new Set((s.match(URL_RE) ?? []).map(trimUrl))];
const hrefsIn = (html: string) => [...new Set([...html.matchAll(/href\s*=\s*"([^"]+)"/gi)].map((m) => m[1]!.replace(/&amp;/g, "&")))];
const str = (v: unknown) => (typeof v === "string" ? v : "");

/**
 * The URLs a reader can follow in the request exactly as the operation's adapter sends it; null when the operation
 * is not a publishing one this module knows.
 */
export function followableLinks(operation: string, request: Record<string, unknown>): string[] | null {
  const mode = linkModeOf(operation);
  if (!mode) return null;
  if (mode === "none") return [];
  if (operation === "pinterest.pins.create") return str(request.link) ? [str(request.link)] : [];
  // Legiit's push and on-site placement interface takes the link, else the destination (placements adapter urlOf).
  if (operation === "push.campaigns.send" || operation === "placements.create") return str(request.link) || str(request.destination) ? [str(request.link) || str(request.destination)] : [];
  if (operation === "site.pages.publish" || operation === "site.pages.update") return str(request.destination) ? [str(request.destination)] : [];
  // Bluesky shows a link only where the post record carries a link facet; the adapter builds them from the text.
  if (operation.startsWith("bluesky.")) return linkFacets(str(request.text).trim()).flatMap((f) => f.features.map((x) => String((x as { uri?: string }).uri ?? ""))).filter(Boolean);
  const text = operation.startsWith("youtube.videos.") ? str(request.description) || str(request.text)
    : operation.startsWith("blog.") ? str(request.text) || str(request.body)
    : operation.startsWith("discourse.") ? str(request.text) || str(request.raw)
    : str(request.text);
  const out = urlsIn(text);
  if (operation === "getresponse.newsletters.send" || operation === "activecampaign.campaigns.send") out.push(...hrefsIn(str(request.html)));
  if (PREVIEW_FIELD.has(operation) && str(request.link)) out.push(str(request.link));
  return [...new Set(out)];
}

/**
 * The copy as it must be sent so the intended destination is reachable: for an operation whose links are followed
 * from the text, the destination is written at the end of the copy when the writer left it out. Nothing is added
 * when there is no destination (a link-free placement) or the operation carries links elsewhere or not at all.
 */
export function textWithDestination(operation: string | null | undefined, text: string, destination: string | null): string {
  if (!destination || linkModeOf(operation) !== "text") return text;
  if (urlsIn(text).includes(destination)) return text;
  return `${text.trimEnd()}\n\n${destination}`;
}

/** The request's own link field: Pinterest's link, or a preview card on a Facebook or Threads post without media. */
export function linkField(operation: string | null | undefined, destination: string | null, hasMedia: boolean): string | null {
  if (!destination || !operation) return null;
  if (operation === "pinterest.pins.create" || operation === "push.campaigns.send" || operation === "placements.create") return destination;
  if (PREVIEW_FIELD.has(operation) && !hasMedia) return destination;
  return null;
}

/** Wording that sends the reader to a link or an article (English; other locales are read by the reviewer). */
const ARTICLE_INVITE = /\b(?:read|see|check\s+out|dive\s+into|catch)\s+(?:the|our|this|my|a|full|latest|new)?\s*(?:full\s+|complete\s+|latest\s+|new\s+)?(?:article|blog\s+post|blog|guide|write-?up|breakdown|piece|case\s+study)\b/i;
const LINK_INVITE = /\b(?:click|tap)\s+(?:on\s+)?(?:the|this|our|that)?\s*link\b|\blink\s+(?:below|above|in\s+(?:the\s+)?(?:bio|comments?|post|description))\b|\b(?:at|via|through|using)\s+the\s+link\b|\bfollow\s+the\s+link\b/i;

/** A Legiit blog article: https://legiit.com/blog/<slug> (the blog collection the blog adapter publishes to). */
export function isArticleUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "");
    const parts = u.pathname.split("/").filter(Boolean);
    return host === "legiit.com" && parts[0] === "blog" && parts.length === 2 && parts[1] !== "feed";
  } catch {
    return false;
  }
}

export interface DeliveryDefect { code: string; detail: string }

/**
 * What the copy promises against where its link leads, checked in code before review: an invitation to follow a link
 * where the operation shows none, or where the placement carries no destination; and an invitation to read an
 * article whose link leads to a page that is not an article.
 */
export function promiseDefects(operation: string | null | undefined, text: string, destination: { tracked: string | null; url: string | null }): DeliveryDefect[] {
  const mode = linkModeOf(operation);
  if (!mode) return [];
  const out: DeliveryDefect[] = [];
  const invitesArticle = ARTICLE_INVITE.test(text);
  const invitesLink = LINK_INVITE.test(text);
  if ((invitesArticle || invitesLink) && mode === "none") {
    out.push({ code: "link_unavailable", detail: `${operation} shows no clickable link: do not invite the reader to click a link or read an article; say what the reader gets here instead` });
  } else if ((invitesArticle || invitesLink) && !destination.tracked) {
    out.push({ code: "promise_without_link", detail: "this placement carries no link: do not invite the reader to click a link or read an article" });
  } else if (invitesArticle && destination.tracked && !isArticleUrl(destination.url)) {
    out.push({ code: "article_promise_mismatch", detail: `the copy invites the reader to read an article, but its link leads to ${destination.url}, which is not an article: describe what that page offers instead` });
  }
  return out;
}

/** The final request checked: when a destination is intended, the reader must be able to follow exactly it. */
export function reachDefects(operation: string | null | undefined, request: Record<string, unknown>, destination: string | null): DeliveryDefect[] {
  if (!destination || !operation) return [];
  const mode = linkModeOf(operation);
  if (!mode || mode === "none") return [];
  const links = followableLinks(operation, request) ?? [];
  return links.includes(destination) ? [] : [{ code: "destination_unreachable", detail: `the ${operation} request gives the reader no way to reach ${destination}` }];
}
