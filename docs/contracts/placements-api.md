# Legiit web push and on-site placements: the contract Overvoid needs

Status: **contract defined by Overvoid, awaiting Legiit implementation** (written 2026-12-20). Nothing here exists on
legiit.com today. Until Legiit's developers ship it, Overvoid's placements connector (operations
`push.campaigns.send`, `push.campaigns.read`, `placements.create` and `placements.read`) stays unverified and sends
nothing.

The brief asks Overvoid to "support authorized web or app push and on-site placements" (family 14). Both reach
people only through Legiit's own site and apps, so Legiit has to provide the interface. This document is the
smallest interface that lets Overvoid:

1. **send a web or app push notification** to a segment of people who opted in to Legiit's notifications, as it
   sends an email issue: the same reviews, seller gates and send checks apply before any call;
2. **show an on-site placement** (a card or banner in a slot Legiit controls) to visitors in an audience Legiit
   defines, for a stated period;
3. **read back** what was sent or shown, so delivery is verified from Legiit's own records and results are measured.

Out of scope: choosing slots or layouts (Legiit decides where a placement appears), subscriber identities (Overvoid
never receives a subscriber, device token or visitor), editing or ending a live placement (a change to something
published waits for a person under review B and would be a separate operation), sign-ups and every payment.

## Base URL and transport

Legiit chooses the base URL. Overvoid's proposal is `https://legiit.com/api/overvoid/placements/v1`; it is configured
in Overvoid as the `placements` host (`OV_HOST_PLACEMENTS`) and can change without code changes. HTTPS only. Request
and response bodies are JSON (`Content-Type: application/json; charset=utf-8`). Times are RFC 3339 in UTC.

## Authentication and scope

`Authorization: Bearer <token>` on every request. The token is issued by Legiit for this interface only, with any of
these scopes:

| Scope | Allows |
| --- | --- |
| `push:send` | `POST /push/campaigns` |
| `push:read` | `GET /push/segments`, `GET /push/campaigns...` |
| `placements:write` | `POST /placements` |
| `placements:read` | `GET /placements...` |

- Missing, unknown, revoked or expired token: `401` with `WWW-Authenticate: Bearer realm="legiit-placements"`.
- Valid token without the scope: `403` with `{"error":{"code":"insufficient_scope"}}`.
- The token must not reach orders, buyers, messages, payments, the blog API or the catalog feed.
- Overvoid stores it in its secret store; it never appears in logs, prompts or repositories.

## Errors

Every error body is `{"error":{"code":"<code>","message":"<text>", ...}}`.

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | malformed JSON or a missing required field |
| 404 | `not_found`, `segment_not_found` | no such campaign, placement or segment |
| 422 | `invalid`, with `fields: [{ "field", "message" }]` | a field breaks a rule Legiit states in this document or in `limits` (for example a title too long) |
| 422 | `idempotency_key_reused` | the same `Idempotency-Key` was sent with a different body |
| 422 | `destination_not_allowed` | the URL is not on a host Legiit allows for this interface |
| 429 | `rate_limited` | with `Retry-After` in seconds |
| 5xx | any | Legiit's error; Overvoid treats the outcome as unknown and reconciles before anything else |

## Idempotency and Overvoid's reference

Each write carries `Idempotency-Key` (unique per Overvoid action) and an `externalRef` in the body. Repeating a write
with the same key and body returns the original result with status `200` and creates nothing. Every object stores
its `externalRef`, and the list endpoints filter by it, so after a timeout Overvoid finds what was created instead of
sending again.

## Web and app push

### Segments

`GET /push/segments` (scope `push:read`)

```json
{
  "segments": [
    {
      "id": "seg_buyers_web",
      "name": "Buyers who allowed web notifications",
      "platform": "web",
      "subscribers": 18240,
      "intents": ["buyers_of_services"],
      "sellerOnly": false,
      "record": "first_party_customer_record",
      "limits": { "titleMaxChars": 50, "bodyMaxChars": 120 }
    }
  ]
}
```

| Field | Why it exists |
| --- | --- |
| `id` | What a campaign is sent to. The person granting Overvoid access records which segments it may use, with their intents, as audiences on the grant of this interface's account (lists written `segment:<id>`, as email lists are written `campaign:<id>`). Overvoid sends a campaign to one segment and chooses none of its members. |
| `platform` | `web`, `app` or `web_and_app`. |
| `subscribers` | People in the segment who opted in to Legiit's notifications now. Only people who opted in may be in a segment. |
| `intents` | Who the segment is, in Overvoid's closed list of audience intents (`AUDIENCE_INTENTS` in `src/core/policy/seller-rule.ts`), for example `buyers_of_services`, `existing_customers`, `existing_sellers`. Legiit maps its own records to these words; there is no intent for people who might become sellers. |
| `sellerOnly`, `record` | `sellerOnly: true` only when every member is a verified existing Legiit seller according to Legiit's own seller record (`record: "first_party_seller_record"`). Overvoid sends seller-only work only to such a segment and never recruits sellers. |
| `limits` | Legiit's own display limits for this segment's platform. Overvoid does not assume any: a longer field is refused with `422 invalid`. |

### Send a campaign

`POST /push/campaigns` (scope `push:send`), header `Idempotency-Key`

```json
{
  "externalRef": "ov-3f2a...",
  "segmentId": "seg_buyers_web",
  "title": "Hire a technical SEO auditor",
  "body": "Fixed-price audits from vetted sellers, delivered in days.",
  "url": "https://legiit.com/categories/seo?ov_c=wo-123"
}
```

`201` (or `200` on an idempotent repeat):

```json
{ "campaign": { "id": "pc_901", "externalRef": "ov-3f2a...", "segmentId": "seg_buyers_web", "status": "queued", "createdAt": "2026-12-20T10:00:00Z" } }
```

- Legiit sends to the segment as it is when the campaign is processed, never to anyone outside it, and never widens
  it.
- `url` must be an `https` URL on a host Legiit allows (legiit.com and Overvoid's own marketing host).
- `status`: `queued`, `sending`, `sent`, `cancelled` (by Legiit staff) or `failed`.

### Read campaigns

`GET /push/campaigns/{id}` and `GET /push/campaigns?externalRef=<ref>` (scope `push:read`)

```json
{
  "campaign": {
    "id": "pc_901", "externalRef": "ov-3f2a...", "segmentId": "seg_buyers_web", "status": "sent",
    "createdAt": "2026-12-20T10:00:00Z", "sentAt": "2026-12-20T10:00:41Z",
    "stats": { "targeted": 18240, "sent": 18102, "delivered": 17410, "clicked": 233, "failed": 138, "reportedAt": "2026-12-20T16:00:00Z" }
  }
}
```

The list form returns `{"campaigns": [...]}` (empty when nothing matches). A statistic Legiit cannot report is `null`,
never `0`.

Overvoid counts a campaign as delivered only when it reads `status: "sent"` with `stats.sent` above zero: the
provider's own send record.

## On-site placements

### Create a placement

`POST /placements` (scope `placements:write`), header `Idempotency-Key`

```json
{
  "externalRef": "ov-77c1...",
  "audience": { "intents": ["buyers_of_services"] },
  "title": "Need links that move rankings?",
  "body": "Compare vetted link-building services with fixed prices.",
  "ctaLabel": "Browse link building",
  "url": "https://legiit.com/categories/seo/link-building?ov_c=wo-456",
  "startsAt": "2026-12-20T10:00:00Z",
  "endsAt": "2026-12-27T10:00:00Z"
}
```

`201` (or `200` on an idempotent repeat):

```json
{ "placement": { "id": "pl_55", "externalRef": "ov-77c1...", "status": "scheduled", "surfaces": [], "startsAt": "2026-12-20T10:00:00Z", "endsAt": "2026-12-27T10:00:00Z" } }
```

- Legiit chooses the slots. `surfaces` lists where the placement is shown once it is live: `[{ "page": "<url or
  page pattern>", "slot": "<slot name>" }]`.
- `audience.intents` uses the same words as push segments. Legiit shows the placement only to visitors its own records
  put in that audience, and never widens it. Overvoid does not send seller-only placements.
- `endsAt` is required and after `startsAt`; the placement stops by itself at `endsAt`.
- `status`: `scheduled`, `live`, `ended`, `rejected` (by Legiit's rules or staff, with `reason`).
- Field limits are Legiit's; a field that breaks one is refused with `422 invalid`.

### Read placements

`GET /placements/{id}` and `GET /placements?externalRef=<ref>` (scope `placements:read`)

```json
{
  "placement": {
    "id": "pl_55", "externalRef": "ov-77c1...", "status": "live",
    "surfaces": [{ "page": "https://legiit.com/categories/seo", "slot": "category_sidebar" }],
    "startsAt": "2026-12-20T10:00:00Z", "endsAt": "2026-12-27T10:00:00Z",
    "stats": { "impressions": 5120, "clicks": 61, "reportedAt": "2026-12-20T16:00:00Z" }
  }
}
```

Overvoid counts a placement as delivered only when it reads `status: "live"` with at least one surface. Statistics
Legiit cannot report are `null`, never `0`.

## What Overvoid does on its side

- Every push campaign and placement passes the same checks as any other send before the call: the standing grant for
  the account, the seller rule (targeting, creative, call to action and the destination followed through its
  redirects), every applicable review, and the send time.
- A timeout or a `5xx` is never resent blindly: Overvoid looks the object up by `externalRef` first.
- Visits from a push or a placement carry Overvoid's campaign parameter (`ov_c`) and are classified per visit, as new,
  returning or unknown, from first-party evidence, never from the segment's or audience's intent.

## Testing

Overvoid's emulator of this contract is `packages/emulators/src/placements.ts`; its connector tests are
`tests/unit/providers/placements.test.ts`. Legiit's implementation can be checked against the same requests.

## Machine-readable contract

The same contract, for Legiit's developers to build and test against:

- OpenAPI 3.1: `docs/contracts/openapi/placements-api.openapi.json` (every path `x-status: proposed`; this prose
  stays the source of truth, and the document is generated from `scripts/contracts/openapi/placements.ts`).
- Fixtures: `docs/contracts/fixtures/placements/`, one file per example exchange (request, then the expected status,
  headers and body), including every error above.
- Checker: `docs/contracts/tools/overvoid-contract-check.mjs`, one file that runs with Node 18 or later and nothing
  else. It is read-only: it sends only `GET` requests and never sends a push or creates a placement, so a token with
  `push:read` and `placements:read` is enough. It reads the token from `OV_CONTRACT_TOKEN` and never prints it. Add
  `--campaign-id <id>` or `--placement-id <id>` to also check existing objects and their `externalRef` lookups.

```
OV_CONTRACT_TOKEN=<token> node docs/contracts/tools/overvoid-contract-check.mjs --interface placements --base https://legiit.com/api/overvoid/placements/v1 [--campaign-id <id>] [--placement-id <id>]
```

Expected output against a conforming implementation (from a run against Overvoid's emulator):

```
Overvoid contract check: placements at https://legiit.com/api/overvoid/placements/v1 (docs/contracts/openapi/placements-api.openapi.json; read-only: GET requests only)
PASS  GET /push/segments  401: refused without a token, with the Bearer challenge for realm legiit-placements
PASS  GET /push/segments  200: segments match the Segment schema (opted-in counts, intents from Overvoid's list, limits)
PASS  GET /push/campaigns?externalRef=ov-0000000000000000000000000000000000000000  200: lookup by an unknown externalRef finds no campaign
PASS  GET /push/campaigns/overvoid-contract-check-missing  404: an unknown campaign is not_found
PASS  GET /placements?externalRef=ov-0000000000000000000000000000000000000000  200: lookup by an unknown externalRef finds no placement
PASS  GET /placements/overvoid-contract-check-missing  404: an unknown placement is not_found
PASS  GET /push/campaigns/{id}, /placements/{id}  skipped: pass --campaign-id or --placement-id to read existing objects and their lookups
OK: 7 checks, 7 passed, 0 failed
```

With `--campaign-id` or `--placement-id` the skipped line is replaced by a schema check of each object and of its
`externalRef` lookup. A failing check prints `FAIL` with the reasons. Exit code: 0 when every check passes, 1 when any
fails, 2 on a usage error. In Overvoid's repository: `pnpm contract:check --interface placements --base <url>` runs
the same checker from source, `pnpm contracts:build --check` and `pnpm contract:bundle --check` confirm the generated
files are current, and `pnpm vitest run --project unit tests/unit/contracts` proves the examples, the emulator and
the connector agree with the OpenAPI document.
