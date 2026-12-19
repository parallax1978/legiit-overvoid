/**
 * Ingest classification: what the request itself proves about who sent it (plan section 10: filters for bots,
 * link scanners and prefetches, with raw and filtered counts and reasons). Nothing is dropped: every event is
 * stored with its class and reason, so raw and filtered counts both stay countable. Staff and synthetic traffic
 * cannot be proven from a request alone and are not decided here.
 */
import type { FilterReason } from "../core/measurement";

export type IngestFilter = Extract<FilterReason, "bot" | "preview" | "link_scanner" | "prefetch">;

export interface IngestClass {
  filter: IngestFilter | null;
  reason: string | null;
}

export interface UaPattern {
  re: RegExp;
  filter: IngestFilter;
  label: string;
  source: string;
}

/** Sources of the patterns below, read 2026-12-19. */
export const PATTERN_SOURCES = {
  google: "https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers",
  meta: "https://developers.facebook.com/docs/sharing/webmasters/web-crawlers",
  slack: "https://api.slack.com/robots",
  /** MIT-licensed list of crawler user-agent patterns (crawler-user-agents.json). */
  list: "https://github.com/monperrus/crawler-user-agents",
  secPurpose: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Sec-Purpose",
  prerender: "https://developer.chrome.com/docs/web-platform/prerender-pages",
} as const;

export const UA_PATTERNS: ReadonlyArray<UaPattern> = [
  // Link previews: a service fetches a shared link to draw a card. No person visited.
  { re: /facebookexternalhit|meta-externalagent|meta-externalfetcher|meta-webindexer|meta-externalads/i, filter: "preview", label: "Meta crawler", source: PATTERN_SOURCES.meta },
  { re: /Slackbot-LinkExpanding|Slack-ImgProxy|Slackbot/i, filter: "preview", label: "Slack link expander", source: PATTERN_SOURCES.slack },
  { re: /Twitterbot|LinkedInBot|Discordbot|TelegramBot|WhatsApp\/|Pinterestbot|redditbot|SkypeUriPreview|Iframely|Embedly|Bluesky\/|BingPreview|MicrosoftPreview|vkShare/i, filter: "preview", label: "link preview service", source: PATTERN_SOURCES.list },
  // Search and AI crawlers.
  { re: /Googlebot|Google-InspectionTool|GoogleOther|Google-CloudVertexBot/i, filter: "bot", label: "Google crawler", source: PATTERN_SOURCES.google },
  { re: /Storebot-Google|AdsBot-Google|Mediapartners-Google|APIs-Google|FeedFetcher-Google|bingbot|adidxbot|Applebot|DuckDuckBot|YandexBot|Baiduspider|AhrefsBot|AhrefsSiteAudit|SemrushBot|MJ12bot|DotBot|PetalBot|GPTBot|OAI-SearchBot|ChatGPT-User|ClaudeBot|Claude-User|Claude-SearchBot|PerplexityBot|Perplexity-User|CCBot|Bytespider|Amazonbot/i, filter: "bot", label: "crawler", source: PATTERN_SOURCES.list },
  // Automation and HTTP client libraries: scripts, not people in a browser.
  { re: /HeadlessChrome|PhantomJS|python-requests|python-urllib|aiohttp|python-httpx|^curl\/|Wget|Go-http-client|axios\/|node-fetch|undici|okhttp|Apache-HttpClient|^Java\/|libwww-perl|Scrapy/i, filter: "bot", label: "automation client", source: PATTERN_SOURCES.list },
  // Generic self-identification ("...bot", "crawler", "spider"), as the list's catch-all patterns do.
  { re: /bot\b|crawler|spider/i, filter: "bot", label: "self-identified robot", source: PATTERN_SOURCES.list },
];

/** User agents that contain a robot word but are people's devices (CUBOT is a phone maker). */
const NOT_ROBOTS = /\bCUBOT\b/i;

export function classifyUserAgent(ua: string | null): IngestClass {
  if (!ua || !ua.trim()) return { filter: "bot", reason: "no user agent: every browser sends one" };
  for (const p of UA_PATTERNS) {
    const m = ua.match(p.re);
    if (!m) continue;
    if (p.label === "self-identified robot" && NOT_ROBOTS.test(ua)) continue;
    return { filter: p.filter, reason: `user agent matched ${p.label} "${m[0]}" (${p.source})` };
  }
  return { filter: null, reason: null };
}

/**
 * Speculative loads: `Sec-Purpose: prefetch` (and `prefetch;prerender` for prerendered pages) per the sources above;
 * `Purpose: prefetch` is the older name some browsers sent before Sec-Purpose existed.
 */
export function classifyPurpose(headers: Headers): IngestClass {
  const sec = headers.get("sec-purpose");
  if (sec && /prefetch/i.test(sec)) return { filter: "prefetch", reason: `Sec-Purpose: ${sec.slice(0, 64)} (${/prerender/i.test(sec) ? PATTERN_SOURCES.prerender : PATTERN_SOURCES.secPurpose})` };
  const legacy = headers.get("purpose") ?? headers.get("x-purpose");
  if (legacy && /prefetch|preview/i.test(legacy)) return { filter: "prefetch", reason: `Purpose: ${legacy.slice(0, 64)} (legacy speculative-load header)` };
  return { filter: null, reason: null };
}

/** Everything the request proves, in order of certainty: method, speculative load, then user agent. */
export function classifyRequest(req: Pick<Request, "method" | "headers">): IngestClass {
  if (req.method === "HEAD") return { filter: "link_scanner", reason: "HEAD request: the link was resolved without being opened, as link checkers and scanners do" };
  const purpose = classifyPurpose(req.headers);
  if (purpose.filter) return purpose;
  return classifyUserAgent(req.headers.get("user-agent"));
}
