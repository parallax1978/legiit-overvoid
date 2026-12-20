# Legiit catalog feed: the contract Overvoid needs

Status: **contract defined by Overvoid, awaiting Legiit implementation** (written 2026-12-19). Nothing here exists
on legiit.com today. Until Legiit's developers ship it, Overvoid's catalog connector (operation
`legiit.catalog.read`) stays unverified and reads nothing.

This is a **read-only** feed of Legiit's live services and the sellers who offer them. It is the first-party record
Overvoid uses to:

1. **verify that a seller is an existing Legiit seller** before any seller-only work (Seller Plus, seller
   advertising) reaches them. Seller-only campaigns go only to verified existing sellers and are skipped when
   verification is unavailable; Overvoid never recruits new sellers, so it needs Legiit's own answer to "is this an
   existing seller", not a guess from public pages;
2. **link to existing services**: every service link Overvoid makes points to a live service page Legiit lists
   here, and a link to a service that was deactivated is withdrawn;
3. **read the affiliate / promote-link programme**: when an existing seller or affiliate sends buyers to their own
   services, the seller's own referral parameter on the service URL is preserved, in the format Legiit defines.

The feed never exposes buyers, orders, messages, payments or revenue, and nothing in it can change anything on
Legiit.

Out of scope: buyer accounts, orders, reviews, prices, messages, payouts, sign-ups and every write.

## Base URL and transport

Legiit chooses the base URL. Overvoid's proposal is `https://legiit.com/api/overvoid/catalog/v1`; it is configured
in Overvoid as the `catalog` host (`OV_HOST_CATALOG`) and can change without code changes. HTTPS only. Responses
are JSON (`Content-Type: application/json; charset=utf-8`). Times are RFC 3339 in UTC. Only `GET` is defined.

## Authentication and scope

`Authorization: Bearer <token>` on every request.

- The token is issued by Legiit for this feed only, with the scope `catalog:read`. It must not grant access to
  orders, buyers, messages, payments, the blog API or any other part of Legiit.
- Missing, unknown, revoked or expired token: `401 unauthorized`, with
  `WWW-Authenticate: Bearer realm="legiit-catalog"`.
- Valid token without `catalog:read`: `403` with `{"error":{"code":"insufficient_scope"}}`.
- Overvoid stores the token in its secret store; it never appears in logs, prompts or repositories.

## Endpoints

### Programme terms

`GET /programme`

```json
{
  "programme": {
    "version": "2026-12-01",
    "updatedAt": "2026-12-01T00:00:00Z",
    "link": { "param": "ref" },
    "terms": { "summary": "Sellers earn ... when a buyer they refer orders ...", "url": "https://legiit.com/affiliate-terms" }
  }
}
```

| Field | Why it exists |
| --- | --- |
| `version` | Opaque string that changes whenever the terms or the link format change. Overvoid re-reads the terms only when it changes. |
| `updatedAt` | When this version took effect. |
| `link` | `{ "param": "<name>" }`: the query parameter that carries a seller's own referral code on a service URL (`https://legiit.com/<seller>/<service>?<param>=<refCode>`). `null` when Legiit has no such link format. Overvoid uses it to keep a seller's own parameter intact on links to that seller's services and never invents one. |
| `terms.summary`, `terms.url` | Plain-language summary and the public page of the programme's terms, so what Overvoid says about the programme matches Legiit's own terms. |

### Services and their sellers

`GET /services?updatedSince=<RFC 3339>&cursor=<opaque>&limit=<n>`

All parameters are optional.

- `updatedSince`: only records whose `updatedAt` is **strictly later** than this time.
- `cursor`: the `nextCursor` of the previous page of the same pass.
- `limit`: page size. The server documents its own maximum page size and reduces a larger `limit` to it (not an
  error); a `limit` that is not a positive integer is `400 invalid_request`. Overvoid sends no `limit` unless one is
  configured on its source.

```json
{
  "services": [
    {
      "id": "svc-1042",
      "url": "https://legiit.com/seo-pro/technical-seo-audit",
      "title": "Technical SEO audit with a prioritised fix list",
      "category": "SEO",
      "active": true,
      "updatedAt": "2026-12-18T15:04:05.000Z",
      "seller": {
        "id": "usr-77",
        "username": "seo-pro",
        "verifiedSeller": true,
        "refCode": "seo-pro",
        "contact": { "email": "owner@example.com", "consent": "seller_updates" },
        "audiences": [ { "url": "https://www.youtube.com/@seo-pro", "platform": "youtube", "followers": 12000 } ]
      }
    }
  ],
  "nextCursor": "eyJ1IjoiMjAyNi0xMi0xOFQxNTowNDowNS4wMDBaIiwiaSI6InN2Yy0xMDQyIn0",
  "serverTime": "2026-12-19T12:00:00.000Z"
}
```

| Field | Why it exists |
| --- | --- |
| `id` | Stable service id, string. |
| `url` | The public `https://legiit.com/...` service page. Overvoid links only to these pages, so every service link goes to an existing service. |
| `title`, `category` | What the service is, for matching it to a buyer's need. `category` is Legiit's category name, or `null`. |
| `active` | `false` once the service is no longer offered. Overvoid stops linking to it. |
| `updatedAt` | When anything in this record (service or seller) last changed. Drives incremental reads. |
| `seller.id`, `seller.username` | The seller's stable id and public username. |
| `seller.verifiedSeller` | `true` when Legiit's own records show an existing seller account with at least one active service. Seller-only work goes only to sellers for whom this is `true`; anything else (false, missing, unreadable) counts as not verified. |
| `seller.refCode` | The seller's own referral code for `programme.link.param`, or `null`. Preserved on links to the seller's services; never replaced by anyone else's. |
| `seller.contact` | Present only for sellers who agreed to receive Legiit's emails about promoting their services (`consent: "seller_updates"`); otherwise `null`. Overvoid emails a seller only through this field. |
| `seller.audiences` | The public channels the seller lists on their Legiit profile, as Legiit stores them: `url`, `platform` (Legiit's label) and `followers` where Legiit has a figure (`null` otherwise). |

#### Ordering, paging and removals

- Records are ordered by `updatedAt`, then `id`. `nextCursor` is `null` on the last page of a pass.
- The cursor marks the position after the last record returned (by `updatedAt` and `id`), not an offset, so a
  record that changes during a pass moves behind the position and appears later in the same pass. A cursor the
  server no longer accepts is `400` with `{"error":{"code":"invalid_cursor"}}`; the client then restarts the pass
  from its `updatedSince`.
- `serverTime` is the server's clock when the page was read. Every change that becomes visible after the response
  has an `updatedAt` strictly later than it. When a pass ends, the client uses the last page's `serverTime` as its
  next `updatedSince`.
- **Removals are records, not omissions.** A service deactivated after `updatedSince` comes back with
  `active: false`; when a seller stops being a verified seller, each of their services comes back with
  `seller.verifiedSeller: false` and a new `updatedAt`. An incremental reader therefore sees every removal. Without
  `updatedSince` the server may leave out services that were already inactive.

## Errors

Every error has the same shape, with an HTTP status that matches:

```json
{ "error": { "code": "insufficient_scope", "message": "token lacks catalog:read" } }
```

| Status | `code` | When |
| --- | --- | --- |
| 400 | `invalid_request` | Malformed `updatedSince` or `limit`. |
| 400 | `invalid_cursor` | The cursor is unknown or expired; restart the pass from `updatedSince`. |
| 401 | `unauthorized` | Missing, invalid or expired token. |
| 403 | `insufficient_scope` | Token lacks `catalog:read`. |
| 404 | `not_found` | No such route. |
| 405 | `method_not_allowed` | Any method other than `GET` (the feed is read-only). |
| 429 | `rate_limited` | Too many requests; `Retry-After` gives the seconds to wait. |
| 5xx | any | Server error; the read is retried later. |

Legiit chooses the rate limit; it must be returned as `429` with `Retry-After` so that Overvoid can wait exactly as
long as asked.

## How Overvoid uses it

Operation `legiit.catalog.read` (read-only, no spend, no side effects), on each run:

1. `GET /programme`. When `version` differs from the version last seen (and on the first run), the terms are
   reported once as a `programme` item.
2. One page of `GET /services`, with `updatedSince` from the last completed pass (omitted on the first pass) and
   the page cursor while a pass is under way. Each service is reported as a `service` item carrying the seller's
   verification, own referral code, consented contact (if any), listed audiences and the programme's link
   parameter.
3. When `nextCursor` is `null`, the pass is complete and the next pass starts from `serverTime`.

Records that break this contract (a URL that is not `https` on legiit.com, a missing `id`, `updatedAt`, `active` or
`verifiedSeller`) are skipped one by one; the rest of the page is still used. A seller whose `verifiedSeller` is not
exactly `true` is never treated as verified.

## Reference implementation

The Legiit emulator serves this contract for Overvoid's tests: `packages/emulators/src/legiit.ts` (host
`catalog.emulator.local`; maximum page size `CATALOG_MAX_PAGE_SIZE` = 2 so tests exercise paging). The contract tests
are in `tests/unit/providers/catalog.test.ts`, and the connector is `src/providers/catalog/adapter.ts`.

## Machine-readable contract

The same contract, for Legiit's developers to build and test against:

- OpenAPI 3.1: `docs/contracts/openapi/catalog-feed.openapi.json` (every path `x-status: proposed`; this prose stays
  the source of truth, and the document is generated from `scripts/contracts/openapi/catalog.ts`).
- Fixtures: `docs/contracts/fixtures/catalog/`, one file per example exchange (request, then the expected status,
  headers and body), including every error above.
- Checker: `docs/contracts/tools/overvoid-contract-check.mjs`, one file that runs with Node 18 or later and nothing
  else. It sends only `GET` requests, reads the token from `OV_CONTRACT_TOKEN` and never prints it:

```
OV_CONTRACT_TOKEN=<token> node docs/contracts/tools/overvoid-contract-check.mjs --interface catalog --base https://legiit.com/api/overvoid/catalog/v1
```

Expected output against a conforming implementation (from a run against Overvoid's emulator; the number of pages and
records depends on the catalog, and `--pages N` follows more pages of the first pass, default 3):

```
Overvoid contract check: catalog at https://legiit.com/api/overvoid/catalog/v1 (docs/contracts/openapi/catalog-feed.openapi.json; read-only: GET requests only)
PASS  GET /programme  401: refused without a token, with the Bearer challenge for realm legiit-catalog
PASS  GET /programme  200: programme terms match the Programme schema
PASS  GET /services  200: page 1 of the pass, 2 record(s), ordered by updatedAt; nextCursor given
PASS  GET /services?cursor=eyJ1IjoiMjAy…  200: page 2 of the pass, 1 record(s), ordered by updatedAt; nextCursor null: the pass is complete
PASS  GET /services?updatedSince=2026-12-20T10%3A00%3A00.000Z  200: incremental read: every record's updatedAt is strictly later than 2026-12-20T10:00:00.000Z
PASS  GET /services?limit=1  200: limit=1 gives at most one record
PASS  GET /services?limit=0  400: limit=0 is invalid_request
PASS  GET /services?updatedSince=not-a-time  400: a malformed updatedSince is invalid_request
PASS  GET /services?cursor=overvoid-con…  400: an unknown cursor is invalid_cursor
PASS  GET /overvoid-contract-check-missing  404: an unknown route is not_found
OK: 10 checks, 10 passed, 0 failed
```

A failing check prints `FAIL` with the reasons (for example `body (body) must have required property 'serverTime'`).
Exit code: 0 when every check passes, 1 when any fails, 2 on a usage error (such as a missing token). In Overvoid's
repository: `pnpm contract:check --interface catalog --base <url>` runs the same checker from source,
`pnpm contracts:build --check` and `pnpm contract:bundle --check` confirm the generated files are current, and
`pnpm vitest run --project unit tests/unit/contracts` proves the examples, the emulator and the connector agree with
the OpenAPI document.
