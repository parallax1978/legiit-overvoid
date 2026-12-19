# Overvoid site API: the contract for Overvoid's own marketing pages

Status: **implemented by Overvoid itself** (written 2026-12-19). The API is served by this deployment at
`/api/site/v1` (`src/app/api/site/v1/[...path]/route.ts`, logic in `src/site/api.ts`), and the public pages are
served on a separate marketing host (`src/site/public.ts`). The `overvoid_site` channel's adapter
(`src/providers/site/`) is its only intended client; the emulator in `packages/emulators/src/site.ts` implements
the same contract for tests.

This is the smallest API that lets Overvoid publish its own landing, tool and event pages and change them safely:

- a page is published at a slug once; a second publish at the same slug is refused;
- every change to a live page or redirect names the exact state it was approved against, so a page that changed
  after review is never overwritten;
- every write can be retried with the same idempotency key without making a second page or a second change;
- a page or redirect can be read back with its state hash, which is what an approval binds to and what the
  public page declares.

Out of scope: deleting pages, uploading media, scripts, third-party embeds, comments, forms that collect personal
data, and anything outside the marketing host.

## Base URL and transport

`<OV_PUBLIC_URL>/api/site/v1`. The adapter's `site` host is derived from `OV_PUBLIC_URL` (https only) and can be
overridden with `OV_HOST_SITE`. HTTPS only. Request and response bodies are JSON
(`Content-Type: application/json; charset=utf-8`), at most 512 KiB. Times are RFC 3339 in UTC. Responses are never
cached (`Cache-Control: no-store`).

## Authentication

`Authorization: Bearer <key>` on every request.

- The key belongs to one site account: an `ov.accounts` row with provider `site` and channel `overvoid_site`. It is
  at least 32 random characters, saved once through the dashboard's key form (Accounts → Overvoid marketing site
  API) and kept in the vault like every other credential. The adapter reads it with `ctx.credential(accountId)`;
  the API compares the presented key with each site account's stored key in constant time. It never appears in
  code, fixtures, logs, prompts or this repository.
- Missing, short or unknown key: `401 unauthorized`.
- A page or redirect belongs to the account that made it; another site account changing it gets `403 not_owner`.

## The marketing host

Public pages are served only on the host in `OV_SITE_ORIGIN` (an https origin with no path, different from
`OV_PUBLIC_URL`'s host), for example `https://tools.legiit.com`. The request proxy sends every path on that host to
the public handler; on any other host the public handler answers 404, so the dashboard never serves a page.

Until `OV_SITE_ORIGIN` is set:

- `GET /status` answers `{ "ready": false, "fix": "<what to do>" }`, and the adapter's capability probe reports
  `needs_connection` (not `degraded`);
- every write answers `409 site_host_not_configured` with the same `fix`, and nothing is stored.

The fix: point a DNS record for a Legiit-branded host at this deployment, add that host to the deployment's
domains, then set `OV_SITE_ORIGIN` to its https origin and redeploy. Short links (`/r/...`) and QR codes keep
working on the dashboard host meanwhile.

## Idempotency

Every POST and PUT must carry `Idempotency-Key: <1-200 characters>`; without it the server answers
`428 idempotency_key_required`.

- The key is kept per account with a fingerprint of the request (method, path, body and `If-Match`) and the
  response.
- The same key with the same request returns the stored response unchanged, with `Idempotency-Replayed: true`,
  and changes nothing.
- The same key with a different request returns `422 idempotency_key_reused` and changes nothing.
- Only successful (2xx) answers are stored. A refusal (409, 412, 422) can be retried with the same key once its
  cause is fixed. A 5xx may or may not have taken effect: the client looks the page or redirect up before doing
  anything else and never resends blind.

## Documents and hashes

A page is a **document** (JSON), never HTML. The server renders it with one fixed template (`src/site/render.ts`):
every text is escaped, there are no scripts (the cost calculator is a server-side form), no third-party embeds,
no external styles or fonts, and every page is served with

```
Content-Security-Policy: default-src 'none'; style-src 'sha256-<template css>'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'
```

```json
{
  "v": 1,
  "kind": "tool",
  "lang": "en",
  "title": "What does outsourcing SEO cost?",
  "summary": "Add up the SEO work you plan to buy.",
  "sections": [{ "heading": "How it works", "paragraphs": ["..."], "bullets": ["..."] }],
  "cta": { "type": "hire_freelancer", "text": "Find an SEO provider on Legiit", "href": "https://legiit.com/...?utm_source=overvoid&ov_c=..." },
  "event": null,
  "tool": { "v": 1, "id": "seo_outsourcing_cost", "currency": "USD", "minorDigits": 2, "services": [ ... ], "customRows": 3 },
  "sources": [{ "title": "Legiit catalogue", "url": "https://legiit.com/...", "readAt": "2026-12-19" }]
}
```

| Field | Rule |
| --- | --- |
| `kind` | `landing`, `tool`, `event` or `article`. Fixed for the life of the page. |
| `lang` | `en` or `en-GB` style. |
| `title`, `summary`, `sections` | Plain text (no markup; control characters refused), bounded lengths (`LIMITS` in `src/site/document.ts`). |
| `cta` | `null` or a buyer call to action: type from the seller rule's CTA types; `upgrade_seller_plus` and `promote_existing_service` are refused on public pages. `href` is an absolute https URL without credentials. |
| `event` | Event pages only: `startsAt`, `endsAt`, `timeZone` (IANA), `location`, as the verified event record states them. |
| `tool` | Tool pages only: the calculator spec (below). |
| `sources` | Up to 20 `{ title, url (https), readAt (YYYY-MM-DD) }`, shown in the footer. |

Unknown keys are refused (`422 invalid_document`). The server re-checks the seller rule on every text, the call to
action and its destination (recruitment wording or a recruitment URL: `422 seller_rule`, nothing stored).

**Hashes** (SHA-256, hex, over canonical JSON with sorted keys):

- `contentHash(document)`: the version hash. Versions are immutable.
- `stateHash` of a page: `contentHash({ live: <control hash>, variant: { hash, share } | null })`. It changes when
  the control, the variant or the variant's share changes. Review B approvals bind to it.
- `stateHash` of a redirect: `contentHash({ path, target, status })`, with `target` and `status` null for a path
  that does not redirect (so a never-used path and a removed redirect have the same state hash).

Every public page declares the state and the version it shows:

```html
<meta name="overvoid-state" content="<page state hash>">
<meta name="overvoid-version" content="<version hash>">
```

and the same values in the `X-Overvoid-State` and `X-Overvoid-Version` headers.

### The cost calculator spec

```json
{ "v": 1, "id": "seo_outsourcing_cost", "currency": "USD", "minorDigits": 2, "customRows": 3,
  "services": [{ "id": "link_building", "label": "Link building", "unit": "link", "unitMinor": 2500,
                 "factKey": "price:seo:link_building", "source": { "url": "https://legiit.com/...", "readAt": "2026-12-19" } }] }
```

Prices come only from verified directory facts `price:seo:<service>` whose value is
`{ "label", "unit", "amount" (major units), "currency" }` and whose sources include an https URL with a read date.
A service without one is not priced: the buyer types the quote they were given into a custom row. The formula
(`src/site/calculator.ts`) is: each line costs unit price × quantity × occurrences over the period
(once = 1, monthly = months, quarterly = ⌈months / 3⌉, yearly = ⌈months / 12⌉); the total is the sum of the lines;
amounts are integers in minor units; typed amounts round half up at the currency's minor unit.

## Endpoints

### Status

`GET /status` → `200 { "ready": true|false, "marketingOrigin": "https://..."|null, "fix": "..."|null, "account": "<site account id>" }`

### Publish a page

`POST /pages` (`Idempotency-Key` required)

```json
{ "slug": "seo-outsourcing-cost-calculator", "document": { ... }, "externalRef": "ov-<40 hex>", "actionKey": "wo:...:1" }
```

`slug`: 1-80 lower-case letters, digits and hyphens. `externalRef`: 1-120 characters of `[A-Za-z0-9._:-]`, the
client's reference for this write (Overvoid sends `ov-` plus 40 hex characters derived from its action key).
A slug in use: `409 slug_taken`. `201 Created` with `{ "page": { ... } }` (below).

### Read pages

- `GET /pages/{slug}` → `200 { "page": { ..., "document": {...}, "variantDocument": {...}|null } }` or `404 not_found`.
- `GET /pages?externalRef=<ref>`, `GET /pages?slug=<slug>` or `GET /pages?url=<public URL>` →
  `200 { "pages": [ ... ] }`; `include=documents` adds the documents. `externalRef` matches the request that made
  the page or the one that made its current state.

The page resource:

```json
{ "slug": "...", "kind": "tool", "url": "https://tools.legiit.com/<slug>"|null, "assetId": "site:page:<slug>",
  "stateHash": "<64 hex>", "live": { "hash": "<control version hash>" }, "variant": { "hash": "...", "share": 0.2 }|null,
  "externalRef": "<made by>", "lastChange": { "externalRef": "...", "actionKey": "...", "at": "..." } }
```

### Change a live page

`PUT /pages/{slug}` (`Idempotency-Key` and `If-Match` required)

```
If-Match: "<the page state hash the change was approved against>"
```

```json
{ "document": { ... }, "variant": { "document": { ... }, "share": 0.2 } | null, "externalRef": "ov-...", "actionKey": "..." }
```

`document` replaces the control (left out: the control stays). `variant` sets the variant and its share
(`0 < share < 1`, the document of the same kind and different from the control); `null` withdraws it; left out,
the variant stays. A version whose hash is unchanged keeps its version id.

- No `If-Match`: `428 if_match_required`.
- `If-Match` is not the current state: `412 state_changed` with `currentStateHash`; nothing is written.
- `200 OK` with `{ "page": { ... }, "changed": true|false }`.

### Read a page's counters

`GET /pages/{slug}/stats` → `200 { "slug", "stateHash", "versions": [ { "versionHash", "views", "ctaClicks", "toolUses", "filtered", "firstDay", "lastDay", "days" } ] }`

Counted by the public handler per version and UTC day: human page views, calls to action followed (through
`/<slug>/go?v=<version hash>`, which then answers 302 to the call to action's target), and calculator uses (a view
with calculator input). Requests the ingest classification filters (crawlers, link scanners, prefetches, HEAD) are
counted only in `filtered`. Overvoid's own verification fetches identify as a crawler and are never views.

### Read a redirect

`GET /redirects?path=/seo-costs` → `200 { "redirect": { "path", "url", "assetId": "site:redirect:<path>", "target"|null, "status"|null, "stateHash", "lastChange"|null, "versions": [ ... ] } }`

A path that never redirected answers with `target: null` and the empty state's hash.

### Set, move or remove a redirect

`PUT /redirects` (`Idempotency-Key` and `If-Match` required; `If-Match` is the redirect's current state hash, the
empty state's hash for a new path)

```json
{ "path": "/seo-costs", "target": "https://legiit.com/...", "status": 302, "externalRef": "ov-...", "actionKey": "..." }
```

`path` is a path on the marketing host (not `/r/`, `/_next/`, `/api/` or `/.well-known/`, no `//` or dot
segments). `target` is an absolute https URL, or `null` to remove the redirect. `status` is 301, 302, 307 or 308.
Every change is a new immutable version; the history is returned with the redirect. A redirect at a path takes
precedence over a page with that slug.

## Errors

```json
{ "error": { "code": "state_changed", "message": "...", "currentStateHash": "..." } }
```

| Status | `code` | When |
| --- | --- | --- |
| 400 | `invalid_json` | The body is not a JSON object. |
| 401 | `unauthorized` | Missing, short or unknown key. |
| 403 | `not_owner` | The page or redirect belongs to another site account. |
| 404 | `not_found` | No such page or endpoint. |
| 405 | `method_not_allowed` | Another method. |
| 409 | `site_host_not_configured` | `OV_SITE_ORIGIN` is not set; includes `fix`. |
| 409 | `slug_taken` | A page already lives at the slug. |
| 412 | `state_changed` | `If-Match` is not the current state; includes `currentStateHash`. |
| 413 | `body_too_large` | Over 512 KiB. |
| 422 | `invalid_document` | The document is invalid; includes `details`. |
| 422 | `seller_rule` | Recruitment wording, a seller-only call to action or a recruitment destination; includes `details`. |
| 422 | `invalid_request` | Invalid slug, path, target, status, share or `externalRef`. |
| 422 | `idempotency_key_reused` | Same key, different request. |
| 428 | `idempotency_key_required` / `if_match_required` | Missing header. |
| 500 | `internal` | The write may or may not have been applied: look it up first. |
| 503 | `unavailable` | The database cannot be reached. |

## Public paths on the marketing host

| Path | Answer |
| --- | --- |
| `/<slug>` | The page (the variant with its share's probability while one runs; no cookie or stored identifier). A tool page answers its calculator from the query string. |
| `/<slug>/go?v=<version hash>` | Counts the call to action for that version, then `302` to its target. |
| a redirect's path | Its status and `Location`. A target the seller rule classes as recruitment is never followed (`410`). |
| anything else, or any other host | `404`. |

There is no link to the login-gated `legiit.com/tools` and no seller call to action on any page.

## How Overvoid uses it

- **New page** (`site.pages.publish`, an original action, runs within the standing grant): the copywriter writes
  the title and text; code builds the document (sections from the text, the tracked buyer destination as the call
  to action, the calculator spec from verified prices) and posts it with an `externalRef` and idempotency key
  derived from the action key.
- **Change to a live page** (`site.pages.update`: new copy, a call to action moved to a healthy destination, new
  verified calculator prices, a variant opened or withdrawn) and **any redirect change** (`site.redirects.set`) are
  `modify_published` and held under review B. The reviewer sees the live state and the proposed state rendered by
  the same template as private previews. The approved state hash is sent as `If-Match`; if the page changed since,
  nothing is written and the change is prepared again.
- **Read** (`site.pages.read`): lists live pages with their `stateHash`, which the families use as the
  `liveTarget.stateHash` of a change.
- **Delivery** is verified by a signed-out fetch of the public URL (no redirects followed): it must answer 200 and
  declare exactly the expected state hash. If the API says the change is live but the public page does not show it,
  the action is `delivered_not_public`. A redirect is verified by its status and `Location`.
- **Lost response**: read the page or redirect and compare its `lastChange.externalRef` with this action's
  reference; never resend blind.
