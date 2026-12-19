/**
 * First-party event contract v1 (plan section 10, "Measurement"; brief section 7). The browser tag sends these
 * events and the app's /api/events route validates them against the same shape (src/measurement/contract.ts).
 *
 * Identifiers exist only under consent: `session_key` and `visitor` are present only when the site's consent
 * signal says analytics storage is granted. Without consent there is no identifier and visitor status stays unknown.
 */

export const CONTRACT_VERSION = 1 as const;

export type ConsentState = "granted" | "denied" | "unknown";

/** Campaign parameters the app's tracked URLs carry (`trackedUrl` in src/engine/pipeline/produce.ts): ov_c and utm_*. */
export type Campaign = Record<string, string>;

interface EventBase {
  v: typeof CONTRACT_VERSION;
  /** Unique per event (crypto.randomUUID); the de-duplication key. */
  event_id: string;
  source: "tag";
  /** Client clock, ISO 8601 UTC. The server's receipt time is kept beside it and governs ordering. */
  occurred_at: string;
  consent: ConsentState;
  /** The page the event belongs to, query kept as-is, fragment removed. */
  page_url: string;
  /** Referring page without query or fragment; null when the browser reports none. */
  referrer: string | null;
  /** ov_c and every utm_* parameter of page_url; other parameters stay only in page_url. */
  campaign: Campaign;
  tag_version: string;
  /** Consent granted only: a random key for this visit, kept in a first-party session cookie. */
  session_key?: string;
  /** Consent granted only: whether this browser carried the tag's visitor cookie before this visit began. */
  visitor?: { seen_before: boolean };
}

export interface PageViewEvent extends EventBase {
  type: "page_view";
  /** This page view starts a visit: a fresh navigation (not reload or back/forward) arriving from outside the site. */
  landing: boolean;
}

export interface EngagementEvent extends EventBase {
  type: "engagement";
  /** The page_view event this engagement belongs to. */
  page_event_id: string;
  /** Cumulative seconds the page was visible since it loaded (the latest reading per page counts). */
  engaged_seconds: number;
}

export type TagEvent = PageViewEvent | EngagementEvent;

/**
 * Longest URL accepted in page_url and referrer. RFC 9110 section 4.1 recommends that HTTP senders and recipients
 * support request lines of at least 8000 octets, so a URL a browser can request fits; longer values are truncated.
 */
export const MAX_URL_CHARS = 8000;

/**
 * Largest accepted request body. page_url, referrer and campaign (drawn from page_url) at MAX_URL_CHARS each, plus the
 * fixed fields, fit in 32 KiB, which is inside the limit browsers apply to keepalive requests and beacons
 * (https://developer.mozilla.org/en-US/docs/Web/API/RequestInit, read 2026-12-19: "The body size for keepalive
 * requests is limited to 64 kibibytes.").
 */
export const MAX_BODY_BYTES = 32 * 1024;

export const CAMPAIGN_KEY = /^(?:ov_c|utm_[a-z0-9_]{1,40})$/;

export interface TagSettingSource {
  url: string;
  title: string;
  readAt: string;
  quote: string;
}

/**
 * Tag settings with their basis. Each can be overridden in the tag configuration; the defaults are chosen to match
 * the analytics source Legiit already runs and the strictest published guidance on analytics cookie lifetime.
 * The browser build imports only the values (TAG_DEFAULT_VALUES); the sources stay here and in the README.
 */
export const TAG_DEFAULT_VALUES = { sessionTimeoutMinutes: 30, visitorCookieDays: 393 } as const;

export const TAG_DEFAULTS = {
  /** A visit's session cookie expires after this much inactivity, the same as Google Analytics' sessions. */
  sessionTimeoutMinutes: {
    value: TAG_DEFAULT_VALUES.sessionTimeoutMinutes,
    source: { url: "https://support.google.com/analytics/answer/12131703", title: "[GA4] Adjust session timeout", readAt: "2026-12-19", quote: "The default timeout is 30 minutes" } satisfies TagSettingSource,
  },
  /**
   * The visitor cookie is set once and never extended, so it lapses within the CNIL's 13-month limit for analytics
   * trackers under any calendar alignment: the shortest 13-month span is 393 days (365 plus a 28-day February).
   */
  visitorCookieDays: {
    value: TAG_DEFAULT_VALUES.visitorCookieDays,
    source: { url: "https://www.cnil.fr/en/sheet-ndeg16-use-analytics-your-websites-and-applications", title: "CNIL sheet 16: use analytics on your websites and applications", readAt: "2026-12-19", quote: "To limit the lifetime of the trackers to 13 months." } satisfies TagSettingSource,
  },
} as const;

export const COOKIE_VISITOR = "_ov_v";
export const COOKIE_SESSION = "_ov_s";
