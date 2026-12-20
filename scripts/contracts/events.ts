/**
 * Test payloads for first-party event contract v1 (src/measurement/contract.ts, packages/tracking-tag), written to
 * docs/contracts/fixtures/events/ by `pnpm contracts:build`. The build also posts each payload to the real
 * /api/events route handler (with an in-memory database) and records what it answered, so the expected receipts are
 * the route's own output, not a description of it.
 */

/** The origin the payloads' page_url uses; the checker moves page_url to the origin it is told to send from. */
export const FIXTURE_ORIGIN = "https://legiit.com";
/** An origin no deployment allows (the .invalid top-level domain never resolves). */
export const OTHER_ORIGIN = "https://other-origin.invalid";

export type EventExpectation = "stored" | "stored_identifiers_stripped" | "quarantined";

export interface EventCase {
  file: string;
  summary: string;
  expect: EventExpectation;
  /** The JSON event, or the raw request body for a body that is not JSON. */
  payload?: Record<string, unknown>;
  raw?: string;
  /** Keep page_url on its own origin when the checker sends it (the case is about that origin). */
  keepOrigin?: boolean;
}

const PAGE_URL = `${FIXTURE_ORIGIN}/categories/seo?ov_c=wo-123&utm_source=overvoid&utm_medium=social&utm_campaign=seo-audits`;
const CAMPAIGN = { ov_c: "wo-123", utm_source: "overvoid", utm_medium: "social", utm_campaign: "seo-audits" };

const PAGE_VIEW = {
  v: 1,
  event_id: "5f0c2a7e-3b1d-4c8e-9a6f-1d2e3c4b5a69",
  type: "page_view",
  source: "tag",
  occurred_at: "2027-01-04T12:00:00.000Z",
  consent: "granted",
  page_url: PAGE_URL,
  referrer: "https://www.youtube.com/",
  campaign: CAMPAIGN,
  tag_version: "1.0.0",
  session_key: "b3e1c9d2-7a4f-4e6b-8c2d-9f0a1b2c3d4e",
  visitor: { seen_before: false },
  landing: true,
};

const ENGAGEMENT = {
  v: 1,
  event_id: "8d4b6f1a-2c3e-4f5a-b6c7-d8e9f0a1b2c3",
  type: "engagement",
  source: "tag",
  occurred_at: "2027-01-04T12:01:30.000Z",
  consent: "granted",
  page_url: PAGE_URL,
  referrer: "https://www.youtube.com/",
  campaign: CAMPAIGN,
  tag_version: "1.0.0",
  session_key: "b3e1c9d2-7a4f-4e6b-8c2d-9f0a1b2c3d4e",
  visitor: { seen_before: false },
  page_event_id: PAGE_VIEW.event_id,
  engaged_seconds: 87.5,
};

const { landing: _landing, ...PAGE_VIEW_NO_LANDING } = PAGE_VIEW;
const id = (n: number) => `0e1d2c3b-4a59-4f68-8a7b-${String(n).padStart(12, "0")}`;

export const EVENT_CASES: EventCase[] = [
  { file: "page-view.json", summary: "Page view with consent granted: identifiers kept", expect: "stored", payload: PAGE_VIEW },
  { file: "engagement.json", summary: "Engagement reading for that page view", expect: "stored", payload: ENGAGEMENT },
  {
    file: "consent-denied-with-identifiers.json",
    summary: "Consent denied but identifiers sent: accepted, session_key and visitor are removed before storage",
    expect: "stored_identifiers_stripped",
    payload: { ...PAGE_VIEW, event_id: "c7a9e2f4-5b6d-4e8f-a1b2-c3d4e5f6a7b8", consent: "denied", page_url: `${FIXTURE_ORIGIN}/hire/seo-audit?ov_c=wo-123`, referrer: null, campaign: { ov_c: "wo-123" } },
  },
  { file: "malformed.unknown-field.json", summary: "An unknown field (an email address): quarantined", expect: "quarantined", payload: { ...PAGE_VIEW, event_id: id(1), email: "someone@example.com" } },
  { file: "malformed.wrong-version.json", summary: "Contract version 2: quarantined", expect: "quarantined", payload: { ...PAGE_VIEW, event_id: id(2), v: 2 } },
  { file: "malformed.event-id-not-uuid.json", summary: "event_id is not a UUID: quarantined", expect: "quarantined", payload: { ...PAGE_VIEW, event_id: "not-a-uuid" } },
  { file: "malformed.page-url-not-http.json", summary: "page_url is not an http(s) URL: quarantined", expect: "quarantined", payload: { ...PAGE_VIEW, event_id: id(3), page_url: "javascript:alert(1)" }, keepOrigin: true },
  { file: "malformed.campaign-key.json", summary: "A campaign key other than ov_c or utm_*: quarantined", expect: "quarantined", payload: { ...PAGE_VIEW, event_id: id(4), campaign: { gclid: "abc123" } } },
  { file: "malformed.page-view-without-landing.json", summary: "A page view without landing: quarantined", expect: "quarantined", payload: { ...PAGE_VIEW_NO_LANDING, event_id: id(5) } },
  { file: "malformed.negative-engagement.json", summary: "Negative engaged_seconds: quarantined", expect: "quarantined", payload: { ...ENGAGEMENT, event_id: id(6), engaged_seconds: -1 } },
  { file: "malformed.consent-value.json", summary: "A consent value outside granted, denied and unknown: quarantined", expect: "quarantined", payload: { ...PAGE_VIEW, event_id: id(7), consent: "yes" } },
  { file: "malformed.not-json.txt", summary: "A body that is not JSON: quarantined", expect: "quarantined", raw: "page_view https://legiit.com/categories/seo" },
  {
    file: "malformed.page-url-other-origin.json",
    summary: "A well-formed event whose page_url is not on the origin that sent it: quarantined",
    expect: "quarantined",
    payload: { ...PAGE_VIEW, event_id: id(8), page_url: `${OTHER_ORIGIN}/categories/seo?ov_c=wo-123`, campaign: { ov_c: "wo-123" } },
    keepOrigin: true,
  },
];
