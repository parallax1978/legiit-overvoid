# Legiit blog API: the contract Overvoid needs

Status: **defined by Overvoid, awaiting Legiit implementation** (written 2026-12-19). Nothing here exists on
legiit.com today. Until Legiit's developers ship it, Overvoid's blog connector treats automated publishing as
unverified and prepares a CMS-ready export instead, recorded as an assisted action.

This is the smallest API that lets Overvoid publish original posts and change published ones safely:

- a draft is created first and published by a separate call;
- every change names the revision it was reviewed against, so a post that changed after review is never overwritten;
- every write can be retried with the same idempotency key without creating a second post or a second change;
- a post can be found again by Overvoid's own reference or by its public URL when a response was lost.

Out of scope: deleting posts, authors and user accounts, comments, media upload (images are referenced by URL),
and anything outside the blog.

## Base URL and transport

Legiit chooses the base URL. Overvoid's proposal is `https://legiit.com/api/overvoid/blog/v1`; it is configured
in Overvoid as the `blog` host and can change without code changes. HTTPS only. Request and response bodies are
JSON (`Content-Type: application/json; charset=utf-8`). Times are RFC 3339 in UTC.

## Authentication and scope

`Authorization: Bearer <token>` on every request.

- The token is issued by Legiit for the blog collection only. It must not grant access to orders, users,
  messages, services, payments or any other part of Legiit.
- Scopes: `blog.posts:read` (GET endpoints) and `blog.posts:write` (POST and PUT endpoints).
- Missing, unknown, revoked or expired token: `401 unauthorized`, with
  `WWW-Authenticate: Bearer realm="legiit-blog"`.
- Valid token without the needed scope: `403 insufficient_scope`.
- Overvoid stores the token in its secret store; it never appears in logs, prompts or repositories.

## Idempotency

Every POST and PUT must carry `Idempotency-Key: <1-255 printable ASCII characters>`; without it the server answers
`400 invalid_request`.

- The server keeps the key with a fingerprint of the request (method, path, body and `If-Match`) and the response
  for at least 24 hours.
- The same key with the same request within that time returns the stored response unchanged, with
  `Idempotency-Replayed: true`, and changes nothing.
- The same key with a different request returns `422 idempotency_key_reused` and changes nothing.
- A request that ended in a 5xx is not stored: it may or may not have taken effect. Overvoid then looks the post
  up (see "Find a post") before doing anything else; it never resends blind.

## The post resource

```json
{
  "id": "1042",
  "status": "draft",
  "slug": "how-to-brief-an-seo-freelancer",
  "url": null,
  "canonicalUrl": "https://legiit.com/blog/how-to-brief-an-seo-freelancer",
  "title": "How to brief an SEO freelancer",
  "body": "## Start with the goal\n\nTell them ...",
  "format": "markdown",
  "excerpt": "A one-page brief that gets better audits.",
  "categories": ["SEO"],
  "revision": "rev-118",
  "createdAt": "2026-12-19T15:04:05Z",
  "updatedAt": "2026-12-19T15:04:05Z",
  "publishedAt": null,
  "externalRef": "ov-3f2a..."
}
```

| Field | Meaning |
| --- | --- |
| `id` | Server-assigned, stable, string. |
| `status` | `draft` (not visible to the public) or `published`. |
| `slug` | Path segment of the public URL; unique across the blog. |
| `url` | Public URL once published (`https://legiit.com/blog/<slug>`), otherwise `null`. |
| `canonicalUrl` | The URL the public page declares in `<link rel="canonical">`. |
| `title` | 1-200 characters. |
| `body` | The article. `format` says how it is written: `html` or `markdown`. |
| `excerpt`, `categories` | Optional. Categories use Legiit's existing blog category names. |
| `revision` | Opaque string that changes on every change to title, body, format, excerpt or categories. Also sent as the `ETag` header (`ETag: "rev-118"`). |
| `externalRef` | Optional reference chosen by the client at creation (Overvoid sends `ov-` plus 40 hex characters); unique; never changes. |

A published post must appear on its public page (server-rendered, signed-out) and in the existing blog feed at
`https://legiit.com/blogs.xml` like any other post.

## Endpoints

### Create a draft

`POST /posts` (scope `blog.posts:write`, `Idempotency-Key` required)

```json
{ "status": "draft", "title": "...", "body": "...", "format": "markdown", "slug": "optional", "excerpt": "optional", "categories": ["SEO"], "externalRef": "ov-..." }
```

`status` must be `"draft"`; publishing is its own call. Unknown fields: `400 invalid_request`. Invalid values:
`422 validation_failed` with `field`. A slug in use: `409 slug_taken`.

`201 Created` with `{ "post": { ... } }` and `ETag`.

### Publish a draft

`POST /posts/{id}/publish` (scope `blog.posts:write`, `Idempotency-Key` required)

```json
{ "expectedRevision": "rev-118" }
```

Publishes the post exactly as it is at `expectedRevision`. If the post changed since then:
`412 revision_mismatch` with `currentRevision`, and nothing is published. Publishing a post that is already
published at that revision returns it unchanged. `200 OK` with `{ "post": { ... } }`.

### Change a post

`PUT /posts/{id}` (scope `blog.posts:write`, `Idempotency-Key` and `If-Match` required)

```
If-Match: "rev-118"
```

```json
{ "title": "optional", "body": "optional", "format": "optional", "excerpt": "optional", "categories": ["optional"] }
```

Fields left out stay as they are. Changing a published post changes the live page immediately.

- No `If-Match`: `428 precondition_required`.
- `If-Match` is not the current revision: `412 revision_mismatch` with `currentRevision`; nothing changes.
- `200 OK` with `{ "post": { ... } }` carrying the new revision.

### List revisions

`GET /posts/{id}/revisions` (scope `blog.posts:read`)

`200 OK` with `{ "revisions": [ { "revision": "rev-119", "createdAt": "...", "title": "...", "note": "updated" }, ... ] }`,
newest first. Every revision since creation is kept.

### Roll back to a revision

`POST /posts/{id}/rollback` (scope `blog.posts:write`, `Idempotency-Key` and `If-Match` required)

```json
{ "toRevision": "rev-112" }
```

Writes a **new** revision whose title, body and format equal `toRevision`'s (history is never rewritten). The same
`412`/`428` rules as PUT apply; an unknown `toRevision` is `404 not_found`. `200 OK` with `{ "post": { ... } }`.

### Get a post

`GET /posts/{id}` (scope `blog.posts:read`) returns `200 OK` with `{ "post": { ... } }` and `ETag`, or
`404 not_found`.

### Find a post

`GET /posts?externalRef=<ref>` or `GET /posts?url=<public URL>` (scope `blog.posts:read`) returns
`200 OK` with `{ "posts": [ ... ] }` (zero or one post). One of the two parameters is required
(`400 invalid_request` otherwise). The URL match ignores a query string, a fragment and a trailing slash.

## Errors

Every error has the same shape, with an HTTP status that matches:

```json
{ "error": { "code": "revision_mismatch", "message": "the post changed since the expected revision", "currentRevision": "rev-120" } }
```

| Status | `code` | When |
| --- | --- | --- |
| 400 | `invalid_request` | Malformed JSON, unknown field, missing `Idempotency-Key`, missing lookup parameter. |
| 401 | `unauthorized` | Missing, invalid or expired token. |
| 403 | `insufficient_scope` | Token lacks the scope for this call. |
| 404 | `not_found` | No such post, revision or route. |
| 409 | `slug_taken` | Slug already used by another post. |
| 412 | `revision_mismatch` | `If-Match` or `expectedRevision` is not the current revision; includes `currentRevision`. |
| 422 | `validation_failed` | A field is invalid; includes `field`. |
| 422 | `idempotency_key_reused` | Same key, different request. |
| 428 | `precondition_required` | `If-Match` missing on PUT or rollback. |
| 429 | `rate_limited` | Too many requests; `Retry-After` gives the seconds to wait. |
| 5xx | any | Server error; the write may or may not have taken effect (see Idempotency). |

Legiit chooses the rate limit; it must be returned as `429` with `Retry-After` so that Overvoid can wait exactly as
long as asked.

## How Overvoid uses it

- **New post** (operation `blog.posts.create`): create a draft with `externalRef`, then publish it at the revision
  the create returned. Both calls carry idempotency keys derived from Overvoid's action key. Delivery is verified by
  fetching the public URL signed-out: it must not end on the not-found page, must declare the post's canonical URL
  and must show the body.
- **Change to a published post** (operation `blog.posts.update`): only after a person approved the exact
  before-and-after change (review B). The approved revision is sent as `If-Match`; if the live post changed since,
  nothing is written and the change goes back for review.
- **Lost response**: look the post up by `externalRef` (new posts) or by id (changes) and compare; never resend.
