# Overvoid first-party tag

One small script, no dependencies and no third-party code. It reports page views and engagement on Legiit's own pages
to Overvoid's event route (`/api/events`), using event contract v1 (`src/contract.ts`). Overvoid turns those events
into visits split by destination (Legiit.com, Legiit Leads, other) and by visitor status (new, returning, unknown).

Release file: `release/overvoid-tag.min.js` (about 5 KB, one IIFE, ES2018). Rebuild with `pnpm tag:build`; a unit
test fails if the committed file differs from a build of the source.

## Install (Google Tag Manager)

Recommended: serve the release file from Legiit's own static hosting and load it with a Custom HTML tag.

```html
<script>
  window.overvoidTagConfig = {
    endpoint: "https://OVERVOID_HOST/api/events",
    cookieDomain: "legiit.com" // only if visits move between legiit.com subdomains; omit otherwise
  };
</script>
<script async src="/PATH/TO/overvoid-tag.min.js"></script>
```

- Trigger: **All Pages** (Page View). The tag installs once per page even if the trigger fires twice.
- Single-page routes, if any: add a second Custom HTML tag on a **History Change** trigger with
  `<script>window.overvoid && window.overvoid.pageView();</script>`.
- Alternative: paste the release file's contents inline into the Custom HTML tag after the config script. Use the
  hosted file instead if Tag Manager's editor refuses the syntax.
- Without Tag Manager: put the same two script tags in the shared page layout, or use
  `<script async src="/PATH/TO/overvoid-tag.min.js" data-endpoint="https://OVERVOID_HOST/api/events"></script>`.

Overvoid's side: set `OV_EVENT_ORIGINS` to every exact origin that runs the tag, comma-separated, for example
`https://legiit.com,https://www.legiit.com,https://legiitleads.com`. No wildcard is accepted. Events from any other
origin are refused with 403 and nothing is stored. The check reads the request's `Origin` header, which browsers send
on these posts unless the page's `Referrer-Policy` is `no-referrer` or `same-origin` (then the header is `null` and
events are refused): pages that run the tag need a policy such as the default `strict-origin-when-cross-origin`.

## Consent behaviour

The tag reads the site's consent state before every event:

1. `window.overvoidConsent = "granted"` or `"denied"`, if the site's consent banner sets it (takes precedence);
2. otherwise Google consent mode's `analytics_storage` from the dataLayer (`gtag('consent', 'default' | 'update', …)`,
   the latest entry wins; a default limited to `region` is ignored because the tag cannot know the visitor's region);
3. otherwise **unknown**.

| Consent | Cookies | Identifiers sent | Visitor status |
|---|---|---|---|
| granted | sets and reads `_ov_v` and `_ov_s` | `session_key`, `visitor.seen_before` | new or returning |
| unknown | neither reads nor writes | none | unknown |
| denied | deletes `_ov_v` and `_ov_s` | none | unknown |

Consent given on the landing page after it loaded applies from that page's next engagement reading.

Consent and cookies never cross registrable domains: legiit.com and legiitleads.com each run their own consent banner
and keep their own markers, so a visitor's status on one says nothing about the other. Subdomains of one domain share
the markers only when `cookieDomain` is set.

Cookies (first-party, `Path=/`, `SameSite=Lax`, `Secure` on https, `Domain` only if `cookieDomain` is set). List both
as analytics cookies in the consent banner:

- `_ov_v` = `1`: marks a browser that has visited before. Set once when consent is first granted, never extended,
  never sent. Lifetime 393 days: within the CNIL's 13-month limit for analytics trackers
  (https://www.cnil.fr/en/sheet-ndeg16-use-analytics-your-websites-and-applications, read 2026-12-19) under any
  calendar alignment. Override with `visitorCookieDays`.
- `_ov_s` = random key of the current visit, renewed at each arrival from outside the site. Expires after 30 minutes
  without activity, Google Analytics' default session timeout
  (https://support.google.com/analytics/answer/12131703, read 2026-12-19). Override with `sessionTimeoutMinutes`.

No IP address, user agent string, name, email or account id is sent or stored by the tag. Referrers are sent without
query or fragment; the page URL is sent without its fragment.

## Events and their triggers

- `page_view`: when the page is shown; a prerendered page waits until the visitor opens it. `landing` is true for a
  fresh navigation (not a reload or back/forward) arriving from outside the site (empty referrer, or a referrer that is
  not this host, its parent or subdomain, `cookieDomain` or one of `internalHosts`). Only landings become visits.
- `engagement`: when the page is hidden or unloaded, with the page's cumulative visible seconds; sent again only if
  the number grew. The latest reading per page counts.

Contract v1 fields (all required unless marked):

| Field | Type | Notes |
|---|---|---|
| `v` | `1` | contract version |
| `event_id` | UUID | unique; replays are stored once |
| `type` | `page_view` \| `engagement` | |
| `source` | `"tag"` | |
| `occurred_at` | ISO 8601 | browser clock; the server's receipt time governs ordering |
| `consent` | `granted` \| `denied` \| `unknown` | |
| `page_url` | http(s) URL, ≤ 8000 chars | query kept as-is, fragment removed |
| `referrer` | URL or `null` | no query or fragment |
| `campaign` | object | `ov_c` and every `utm_*` parameter of `page_url` |
| `tag_version` | `x.y.z` | |
| `landing` | boolean | `page_view` only |
| `page_event_id` | UUID | `engagement` only: its `page_view` |
| `engaged_seconds` | number ≥ 0 | `engagement` only |
| `session_key` | UUID, optional | consent granted only |
| `visitor` | `{ "seen_before": boolean }`, optional | consent granted only |

Unknown fields, another version, malformed values or a `page_url` on another origin than the one sending make the
event malformed: it is quarantined with its reason and
answered 400. Bodies over 32 KiB are refused with 413.

## Links and parameters

Overvoid's links carry `utm_source`, `utm_medium`, `utm_campaign` and `ov_c` (the work order). Short links
(`https://OVERVOID_HOST/r/<code>`) answer 302 to the stored tracked URL; clicks are counted separately and never as
visits. Keep these parameters on the landing URL through any redirect on Legiit's side, and do not add `utm_*` or
`ov_c` to internal links (that would overwrite the visit's acquisition).

## Verify on staging

1. Publish the tag to a staging container or preview, open a page with `?ov_c=test&utm_source=overvoid`, and watch the
   browser's Network panel: a request to `/api/events` per page view and per tab switch, answered 204.
2. From a terminal (replace the host; the event id must be a fresh UUID):

```sh
curl -i https://OVERVOID_HOST/api/events \
  -H 'Origin: https://legiit.com' -H 'Content-Type: text/plain;charset=UTF-8' \
  --data '{"v":1,"event_id":"0b7c4f7e-6a43-4d6b-9a7a-2f8e5d1c3b21","type":"page_view","source":"tag","occurred_at":"2027-01-04T12:00:00.000Z","consent":"unknown","page_url":"https://legiit.com/?ov_c=test&utm_source=overvoid","referrer":null,"campaign":{"ov_c":"test","utm_source":"overvoid"},"tag_version":"1.0.0","landing":true}'
```

Sample receipt:

```
HTTP/1.1 204 No Content
Access-Control-Allow-Origin: https://legiit.com
X-Overvoid-Receipt: stored
X-Overvoid-Filter: none
```

Sending the same body again answers `X-Overvoid-Receipt: duplicate`. A curl user agent is recorded with
`X-Overvoid-Filter: bot` (counted in raw totals, filtered from visits), which is expected.

## Remove

Delete the Tag Manager tag(s) (or the script tags) and publish. Remove the origin from `OV_EVENT_ORIGINS` so further
events are refused. The cookies lapse on their own (`_ov_s` after 30 minutes, `_ov_v` within 393 days); the site may
delete `_ov_v` and `_ov_s` at once.
