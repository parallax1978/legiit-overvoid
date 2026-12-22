/**
 * What a page being checked may load. The check looks at a page the way a signed-out visitor would, but it is not a
 * visitor: a page that fired its analytics, advertising and session-recording code on every check would put visits
 * nobody made into Legiit's own reports and into its advertising audiences, and would pollute the very numbers this
 * system learns from. So a page loads its own site and the public script libraries it is built with, and nothing else.
 *
 * - `load`: the page's own site, and scripts and styles from public library hosts.
 * - `skip`: measurement, advertising, chat, captcha and media embeds. None of them is the page's content.
 * - `withheld`: anything else from another site. If a page then shows nothing, the check says that it could not see
 *   the page, and never that the page is broken (render.ts).
 *
 * Hosts read from legiit.com and legiitleads.com pages on 2026-12-22.
 */
export type RequestVerdict = "load" | "skip" | "withheld";

/** Hosts whose files are public libraries, styles and fonts. */
const LIBRARIES = /(?:^|\.)(?:jsdelivr\.net|cdnjs\.cloudflare\.com|unpkg\.com|code\.jquery\.com|ajax\.googleapis\.com|fonts\.googleapis\.com|fonts\.gstatic\.com|bootstrapcdn\.com|twitter\.github\.io|esm\.sh)$/i;

/** Measurement, advertising, chat, captcha and media hosts, matched on the registrable name. */
const NOT_CONTENT = new RegExp(
  String.raw`(?:^|\.)(?:` +
    [
      "googletagmanager", "google-analytics", "doubleclick", "googleadservices", "googlesyndication", "google", "gstatic", "youtube", "youtube-nocookie", "ytimg", "facebook", "fbcdn",
      "bing", "clarity", "linkedin", "licdn", "twitter", "x", "t", "ads-twitter", "tiktok", "tiktokw", "snapchat", "sc-static", "pinterest", "pinimg", "reddit", "redditstatic", "quora", "taboola", "outbrain", "criteo", "tapad", "openai",
      "getclicky", "clicky", "matomo", "hotjar", "mouseflow", "fullstory", "segment", "mixpanel", "amplitude", "heap", "posthog", "plausible", "cloudflareinsights", "newrelic", "nr-data", "sentry", "datadoghq", "booleanmaths", "getresponse",
      "intercom", "intercomcdn", "crisp", "zendesk", "zdassets", "drift", "tawk", "hubspot", "hs-scripts", "hs-analytics", "recaptcha", "hcaptcha", "vimeo", "vimeocdn", "jwplayer", "jwpcdn", "wistia", "stripe", "paypal",
    ].join("|") +
    String.raw`)\.[a-z.]{2,6}$`,
  "i",
);

/** Measurement endpoints on the page's own site (Legiit runs Matomo on a subdomain; Cloudflare and Overvoid add theirs). */
const OWN_MEASUREMENT = /(?:^|\/)(?:matomo|piwik)\.(?:php|js)$|\/cdn-cgi\/(?:rum|beacon)|\/plugins\/HeatmapSessionRecording\/|^\/api\/events(?:\/|$)/i;
const OWN_MEASUREMENT_HOST = /^(?:analytics|matomo|stats|metrics|pixel|track|tracking)\./i;

const TWO_PART_SUFFIX = /\.(?:co|com|org|net|gov|ac)\.[a-z]{2}$/i;

/** The site a host belongs to ("www.legiit.com" and "api.legiit.com" are one site). Addresses stand for themselves. */
export function siteOf(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (/^[\d.]+$|:/.test(h) || !h.includes(".")) return h;
  // Every project on a shared host is its own site.
  if (/\.(?:vercel\.app|pages\.dev|netlify\.app|github\.io)$/i.test(h)) return h.split(".").slice(-3).join(".");
  return h.split(".").slice(TWO_PART_SUFFIX.test(h) ? -3 : -2).join(".");
}

/** Whether the page at `pageUrl` may load `url` as `type` (a Playwright resource type). Navigation is judged elsewhere. */
export function requestVerdict(url: string, type: string, pageUrl: string): RequestVerdict {
  let u: URL, page: URL;
  try {
    u = new URL(url);
    page = new URL(pageUrl);
  } catch {
    return "withheld";
  }
  if (type === "ping" || type === "cspviolationreport" || type === "eventsource" || type === "websocket") return "skip";
  if (siteOf(u.hostname) === siteOf(page.hostname)) return OWN_MEASUREMENT.test(u.pathname) || (u.hostname !== page.hostname && OWN_MEASUREMENT_HOST.test(u.hostname)) ? "skip" : "load";
  if (LIBRARIES.test(u.hostname)) return type === "script" || type === "stylesheet" || type === "font" || type === "fetch" || type === "xhr" ? "load" : "skip";
  // A frame of another site is an embed, not this page's content.
  if (type === "document" || NOT_CONTENT.test(u.hostname)) return "skip";
  return "withheld";
}
