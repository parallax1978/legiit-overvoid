/**
 * OpenAPI 3.1 for Legiit's blog API, as docs/contracts/blog-api.md defines it (proposed by Overvoid).
 * Emitted to docs/contracts/openapi/blog-api.openapi.json by `pnpm contracts:build`.
 */
import { ERROR_SCHEMA, HEADERS, OPENAPI_VERSION, TIMESTAMP_SCHEMA, errorValue, errorWith, example, jsonBody, jsonResponse, proposedIntro, ref, schemaRef, when } from "./common";

const BASE = "https://legiit.com/api/overvoid/blog/v1";
const REALM = "legiit-blog";
const CT = { "Content-Type": "application/json; charset=utf-8" };
const REF = "ov-3f2a9c41d7e85b06a1c3f9e2d4b7a8c5e1f0d3b2";
const KEY = (suffix: string) => ({ "Idempotency-Key": `${REF}:${suffix}` });
const PUBLIC_URL = "https://legiit.com/blog/how-to-brief-an-seo-freelancer";

const DRAFT = {
  id: "1042",
  status: "draft",
  slug: "how-to-brief-an-seo-freelancer",
  url: null,
  canonicalUrl: PUBLIC_URL,
  title: "How to brief an SEO freelancer",
  body: "## Start with the goal\n\nTell them ...",
  format: "markdown",
  excerpt: "A one-page brief that gets better audits.",
  categories: ["SEO"],
  revision: "rev-118",
  createdAt: "2026-12-19T15:04:05Z",
  updatedAt: "2026-12-19T15:04:05Z",
  publishedAt: null,
  externalRef: REF,
};
const PUBLISHED = { ...DRAFT, status: "published", url: PUBLIC_URL, updatedAt: "2026-12-19T15:05:00Z", publishedAt: "2026-12-19T15:05:00Z" };
const UPDATED = { ...PUBLISHED, title: "How to brief an SEO freelancer in 2027", revision: "rev-119", updatedAt: "2026-12-20T09:00:00Z" };
const ROLLED_BACK = { ...PUBLISHED, revision: "rev-120", updatedAt: "2026-12-20T10:00:00Z" };

const CREATE = { status: "draft", title: DRAFT.title, body: DRAFT.body, format: "markdown", excerpt: DRAFT.excerpt, categories: ["SEO"], externalRef: REF };
const ETAG = (rev: string) => ({ ETag: `"${rev}"` });
const ETAG_SCHEMA = { type: "string", pattern: '^"[^"]*"$' };
/** The prose states ETag for create and get; for the other writes the revision is in the body and ETag may accompany it. */
const OPTIONAL_ETAG = { description: "The post's new `revision` as an entity tag, when sent (the prose requires it on create and get only).", required: false, schema: ETAG_SCHEMA };

const writeErrors = {
  "401": ref("responses", "Unauthorized"),
  "403": ref("responses", "InsufficientScope"),
  "429": ref("responses", "RateLimited"),
  "5XX": ref("responses", "ServerError"),
};
const readErrors = writeErrors;

const notFound = (summary: string, path: string, method = "GET", extra: Partial<{ headers: Record<string, string>; body: string }> = {}) =>
  jsonResponse("No such post, revision or route.", errorWith(["not_found"]), {
    notFound: example({ summary, value: errorValue("not_found", "no such post"), request: { method, path, ...extra }, headers: CT }),
  });

const idemReused = (path: string, body: string, headers: Record<string, string>) =>
  example({ summary: "Same Idempotency-Key with a different request: nothing changes", value: errorValue("idempotency_key_reused", "this Idempotency-Key was used with a different request"), request: { method: "POST", path, headers, body }, headers: CT });

export const blogDocument = {
  openapi: OPENAPI_VERSION,
  info: {
    title: "Legiit blog API (proposed by Overvoid)",
    version: "1.0.0",
    description: [
      proposedIntro({
        prose: "docs/contracts/blog-api.md",
        source: "scripts/contracts/openapi/blog.ts",
        iface: "blog",
        base: BASE,
        tokenNote: "The token is issued by Legiit for the blog collection only, with the scopes `blog.posts:read` (GET endpoints) and `blog.posts:write` (POST and PUT endpoints); it must not grant access to orders, users, messages, services, payments or any other part of Legiit. The checker only reads, so `blog.posts:read` is enough for it.",
      }),
      "",
      "The smallest API that lets Overvoid publish original posts and change published ones safely: a draft is created first and published by a separate call; every change names the revision it was reviewed against, so a post that changed after review is never overwritten; every write can be retried with the same idempotency key without creating a second post or a second change; a post can be found again by Overvoid's own reference or by its public URL when a response was lost.",
      "",
      "Idempotency: every POST and PUT carries `Idempotency-Key` (1-255 printable ASCII characters; without it `400 invalid_request`). The server keeps the key with a fingerprint of the request (method, path, body and `If-Match`) and the response for at least 24 hours. The same key with the same request returns the stored response unchanged, with `Idempotency-Replayed: true`, and changes nothing. The same key with a different request returns `422 idempotency_key_reused` and changes nothing. A request that ended in a 5xx is not stored.",
      "",
      "A published post must appear on its public page (server-rendered, signed-out) and in the existing blog feed at `https://legiit.com/blogs.xml` like any other post. Out of scope: deleting posts, authors and user accounts, comments, media upload (images are referenced by URL).",
    ].join("\n"),
  },
  servers: [{ url: BASE, description: "Overvoid's proposal; Legiit chooses the base URL (configured in Overvoid as the `blog` host)." }],
  tags: [{ name: "posts", description: "Blog posts and their revisions." }],
  paths: {
    "/posts": {
      "x-status": "proposed",
      post: {
        operationId: "createDraft",
        tags: ["posts"],
        summary: "Create a draft",
        description: "`status` must be `\"draft\"`; publishing is its own call. Unknown fields: `400 invalid_request`. Invalid values: `422 validation_failed` with `field`. A slug in use: `409 slug_taken`.",
        security: [{ bearerAuth: ["blog.posts:write"] }],
        parameters: [ref("parameters", "IdempotencyKey")],
        requestBody: jsonBody("The draft.", schemaRef("CreateDraft"), {
          draft: { summary: "A new draft with Overvoid's reference", value: CREATE },
          unknownField: { summary: "An unknown field", value: { ...CREATE, author: "someone" }, "x-invalid": "unknown field: 400 invalid_request" },
          published: { summary: "status other than draft", value: { ...CREATE, status: "published" }, "x-invalid": "status must be draft: 422 validation_failed" },
          slugInUse: { summary: "A slug another post uses", value: { ...CREATE, slug: "best-seo-tools-2024" } },
          otherDraft: { summary: "Another draft sent with the first draft's key", value: { ...CREATE, title: "A different title" } },
        }),
        responses: {
          "201": jsonResponse(
            "The draft was created (or the stored response of an identical earlier request is replayed).",
            schemaRef("PostEnvelope"),
            {
              created: example({ summary: "Draft created", value: { post: DRAFT }, request: { headers: KEY("create"), body: "draft" }, headers: { ...CT, ...ETAG("rev-118") } }),
              replayed: example({ summary: "Same key, same request: the stored response, unchanged", value: { post: DRAFT }, request: { headers: KEY("create"), body: "draft" }, headers: { ...CT, ...ETAG("rev-118"), "Idempotency-Replayed": "true" } }),
            },
            { ETag: ref("headers", "ETag"), "Idempotency-Replayed": ref("headers", "Idempotency-Replayed") },
          ),
          "400": jsonResponse("Malformed JSON, unknown field or missing `Idempotency-Key`.", errorWith(["invalid_request"]), {
            unknownField: example({ summary: "Unknown field", value: errorValue("invalid_request", "unknown field(s): author"), request: { headers: KEY("create-x"), body: "unknownField" }, headers: CT }),
            missingIdempotencyKey: example({ summary: "No Idempotency-Key", value: errorValue("invalid_request", "Idempotency-Key header (1-255 printable ASCII characters) is required on writes"), request: { body: "draft" }, headers: CT }),
          }),
          "409": jsonResponse("Slug already used by another post.", errorWith(["slug_taken"]), {
            slugTaken: example({ summary: "Slug in use", value: errorValue("slug_taken", "slug best-seo-tools-2024 is in use"), request: { headers: KEY("create-slug"), body: "slugInUse" }, headers: CT }),
          }),
          "422": jsonResponse("A field is invalid (`validation_failed`, with `field`) or the key was used with a different request (`idempotency_key_reused`).", schemaRef("UnprocessableError"), {
            validationFailed: example({ summary: "status must be draft", value: errorValue("validation_failed", "status must be \"draft\": create makes a draft; publish is its own call", { field: "status" }), request: { headers: KEY("create-pub"), body: "published" }, headers: CT }),
            idempotencyKeyReused: idemReused("/posts", "otherDraft", KEY("create")),
          }),
          ...writeErrors,
        },
      },
      get: {
        operationId: "findPosts",
        tags: ["posts"],
        summary: "Find a post by Overvoid's reference or by its public URL",
        description: "One of `externalRef` and `url` is required (`400 invalid_request` otherwise). Returns zero or one post. The URL match ignores a query string, a fragment and a trailing slash.",
        security: [{ bearerAuth: ["blog.posts:read"] }],
        parameters: [
          { name: "externalRef", in: "query", required: false, description: "The reference the client chose at creation.", schema: { type: "string" } },
          { name: "url", in: "query", required: false, description: "The post's public URL; a query string, a fragment and a trailing slash are ignored.", schema: { type: "string" } },
        ],
        responses: {
          "200": jsonResponse("Zero or one post.", schemaRef("PostList"), {
            byExternalRef: example({ summary: "Found by externalRef", value: { posts: [PUBLISHED] }, request: { query: { externalRef: REF } }, headers: CT }),
            byUrl: example({ summary: "Found by public URL, ignoring the trailing slash and query string", value: { posts: [PUBLISHED] }, request: { query: { url: `${PUBLIC_URL}/?utm_source=newsletter` } }, headers: CT }),
            none: example({ summary: "Nothing matches", value: { posts: [] }, request: { query: { externalRef: "ov-0000000000000000000000000000000000000000" } }, headers: CT }),
          }),
          "400": jsonResponse("Neither `externalRef` nor `url` was given.", errorWith(["invalid_request"]), {
            missingLookup: example({ summary: "No lookup parameter", value: errorValue("invalid_request", "url or externalRef is required"), request: {}, headers: CT }),
          }),
          ...readErrors,
        },
      },
    },
    "/posts/{id}": {
      "x-status": "proposed",
      parameters: [ref("parameters", "PostId")],
      get: {
        operationId: "getPost",
        tags: ["posts"],
        summary: "Get a post",
        security: [{ bearerAuth: ["blog.posts:read"] }],
        responses: {
          "200": jsonResponse(
            "The post, with its revision as ETag.",
            schemaRef("PostEnvelope"),
            {
              published: example({ summary: "A published post", value: { post: PUBLISHED }, request: {}, headers: { ...CT, ...ETAG("rev-118") } }),
              draft: example({ summary: "A draft (no public URL)", value: { post: DRAFT }, request: {}, headers: { ...CT, ...ETAG("rev-118") } }),
            },
            { ETag: ref("headers", "ETag") },
          ),
          "404": notFound("No such post", "/posts/9999"),
          ...readErrors,
        },
      },
      put: {
        operationId: "updatePost",
        tags: ["posts"],
        summary: "Change a post",
        description: "Fields left out stay as they are. Changing a published post changes the live page immediately. No `If-Match`: `428 precondition_required`. `If-Match` is not the current revision: `412 revision_mismatch` with `currentRevision`; nothing changes.",
        security: [{ bearerAuth: ["blog.posts:write"] }],
        parameters: [ref("parameters", "IdempotencyKey"), ref("parameters", "IfMatch")],
        requestBody: jsonBody("The fields to change.", schemaRef("UpdatePost"), {
          change: { summary: "A new title", value: { title: UPDATED.title } },
          otherChange: { summary: "Another change sent with the first change's key", value: { title: "Yet another title" } },
          unknownField: { summary: "An unknown field", value: { slug: "new-slug" }, "x-invalid": "unknown field: 400 invalid_request" },
        }),
        responses: {
          "200": jsonResponse("The post carrying the new revision.", schemaRef("PostEnvelope"), {
            updated: example({ summary: "Changed at the expected revision", value: { post: UPDATED }, request: { headers: { ...KEY("update"), "If-Match": "\"rev-118\"" }, body: "change" }, headers: { ...CT, ...ETAG("rev-119") } }),
          }, { ETag: OPTIONAL_ETAG }),
          "400": jsonResponse("Malformed JSON, unknown field or missing `Idempotency-Key`.", errorWith(["invalid_request"]), {
            unknownField: example({ summary: "Unknown field", value: errorValue("invalid_request", "unknown field(s): slug"), request: { headers: { ...KEY("update-x"), "If-Match": "\"rev-118\"" }, body: "unknownField" }, headers: CT }),
          }),
          "404": notFound("No such post", "/posts/9999", "PUT", { headers: { ...KEY("update-404"), "If-Match": "\"rev-1\"" }, body: "change" }),
          "412": jsonResponse("`If-Match` is not the current revision; nothing changes.", errorWith(["revision_mismatch"], { required: ["currentRevision"], properties: { currentRevision: { type: "string" } } }), {
            revisionMismatch: example({ summary: "The post changed since review", value: errorValue("revision_mismatch", "the post changed since the expected revision", { currentRevision: "rev-120" }), request: { headers: { ...KEY("update-stale"), "If-Match": "\"rev-118\"" }, body: "change" }, headers: CT }),
          }),
          "422": jsonResponse("A field is invalid (`validation_failed`, with `field`) or the key was used with a different request (`idempotency_key_reused`).", schemaRef("UnprocessableError"), {
            validationFailed: example({ summary: "An empty title", value: errorValue("validation_failed", "title may not be empty", { field: "title" }), request: { headers: { ...KEY("update-empty"), "If-Match": "\"rev-118\"" }, body: "change" }, headers: CT }),
            idempotencyKeyReused: example({ summary: "Same Idempotency-Key with a different request: nothing changes", value: errorValue("idempotency_key_reused", "this Idempotency-Key was used with a different request"), request: { headers: { ...KEY("update"), "If-Match": "\"rev-118\"" }, body: "otherChange" }, headers: CT }),
          }),
          "428": jsonResponse("`If-Match` is missing.", errorWith(["precondition_required"]), {
            preconditionRequired: example({ summary: "No If-Match", value: errorValue("precondition_required", "If-Match with the expected revision is required"), request: { headers: KEY("update-no-if-match"), body: "change" }, headers: CT }),
          }),
          ...writeErrors,
        },
      },
    },
    "/posts/{id}/publish": {
      "x-status": "proposed",
      parameters: [ref("parameters", "PostId")],
      post: {
        operationId: "publishPost",
        tags: ["posts"],
        summary: "Publish a draft",
        description: "Publishes the post exactly as it is at `expectedRevision`. If the post changed since then: `412 revision_mismatch` with `currentRevision`, and nothing is published. Publishing a post that is already published at that revision returns it unchanged.",
        security: [{ bearerAuth: ["blog.posts:write"] }],
        parameters: [ref("parameters", "IdempotencyKey")],
        requestBody: jsonBody("The revision that was reviewed.", schemaRef("PublishRequest"), {
          publish: { summary: "Publish at the revision the create returned", value: { expectedRevision: "rev-118" } },
          stale: { summary: "A revision that is no longer current", value: { expectedRevision: "rev-117" } },
        }),
        responses: {
          "200": jsonResponse("The published post.", schemaRef("PostEnvelope"), {
            published: example({ summary: "Published", value: { post: PUBLISHED }, request: { headers: KEY("publish"), body: "publish" }, headers: { ...CT, ...ETAG("rev-118") } }),
          }, { ETag: OPTIONAL_ETAG }),
          "404": notFound("No such post", "/posts/9999/publish", "POST", { headers: KEY("publish-404"), body: "publish" }),
          "412": jsonResponse("The post changed since `expectedRevision`; nothing is published.", errorWith(["revision_mismatch"], { required: ["currentRevision"], properties: { currentRevision: { type: "string" } } }), {
            revisionMismatch: example({ summary: "Changed since review", value: errorValue("revision_mismatch", "the post changed since expectedRevision", { currentRevision: "rev-118" }), request: { headers: KEY("publish-stale"), body: "stale" }, headers: CT }),
          }),
          "422": jsonResponse("A field is invalid (`validation_failed`, with `field`) or the key was used with a different request (`idempotency_key_reused`).", schemaRef("UnprocessableError"), {
            idempotencyKeyReused: idemReused("/posts/1042/publish", "stale", KEY("publish")),
          }),
          ...writeErrors,
        },
      },
    },
    "/posts/{id}/revisions": {
      "x-status": "proposed",
      parameters: [ref("parameters", "PostId")],
      get: {
        operationId: "listRevisions",
        tags: ["posts"],
        summary: "List revisions, newest first",
        description: "Every revision since creation is kept.",
        security: [{ bearerAuth: ["blog.posts:read"] }],
        responses: {
          "200": jsonResponse("The post's revisions, newest first.", schemaRef("RevisionList"), {
            revisions: example({
              summary: "Two revisions",
              value: {
                revisions: [
                  { revision: "rev-119", createdAt: "2026-12-20T09:00:00Z", title: UPDATED.title, note: "updated" },
                  { revision: "rev-118", createdAt: "2026-12-19T15:04:05Z", title: DRAFT.title, note: "created" },
                ],
              },
              request: {},
              headers: CT,
            }),
          }),
          "404": notFound("No such post", "/posts/9999/revisions"),
          ...readErrors,
        },
      },
    },
    "/posts/{id}/rollback": {
      "x-status": "proposed",
      parameters: [ref("parameters", "PostId")],
      post: {
        operationId: "rollbackPost",
        tags: ["posts"],
        summary: "Roll back to a revision",
        description: "Writes a **new** revision whose title, body and format equal `toRevision`'s (history is never rewritten). The same `412`/`428` rules as PUT apply; an unknown `toRevision` is `404 not_found`.",
        security: [{ bearerAuth: ["blog.posts:write"] }],
        parameters: [ref("parameters", "IdempotencyKey"), ref("parameters", "IfMatch")],
        requestBody: jsonBody("The revision to restore.", schemaRef("RollbackRequest"), {
          rollback: { summary: "Restore an earlier revision", value: { toRevision: "rev-118" } },
          unknownRevision: { summary: "A revision the post never had", value: { toRevision: "rev-1" } },
        }),
        responses: {
          "200": jsonResponse("The post carrying the new revision.", schemaRef("PostEnvelope"), {
            rolledBack: example({ summary: "A new revision equal to rev-118", value: { post: ROLLED_BACK }, request: { headers: { ...KEY("rollback"), "If-Match": "\"rev-119\"" }, body: "rollback" }, headers: { ...CT, ...ETAG("rev-120") } }),
          }, { ETag: OPTIONAL_ETAG }),
          "404": jsonResponse("No such post or revision.", errorWith(["not_found"]), {
            unknownRevision: example({ summary: "Unknown toRevision", value: errorValue("not_found", "no such revision"), request: { headers: { ...KEY("rollback-404"), "If-Match": "\"rev-119\"" }, body: "unknownRevision" }, headers: CT }),
          }),
          "412": jsonResponse("`If-Match` is not the current revision; nothing changes.", errorWith(["revision_mismatch"], { required: ["currentRevision"], properties: { currentRevision: { type: "string" } } }), {
            revisionMismatch: example({ summary: "Changed since review", value: errorValue("revision_mismatch", "the post changed since the expected revision", { currentRevision: "rev-120" }), request: { headers: { ...KEY("rollback-stale"), "If-Match": "\"rev-119\"" }, body: "rollback" }, headers: CT }),
          }),
          "422": jsonResponse("A field is invalid (`validation_failed`, with `field`) or the key was used with a different request (`idempotency_key_reused`).", schemaRef("UnprocessableError"), {
            idempotencyKeyReused: example({ summary: "Same Idempotency-Key with a different request: nothing changes", value: errorValue("idempotency_key_reused", "this Idempotency-Key was used with a different request"), request: { headers: { ...KEY("rollback"), "If-Match": "\"rev-119\"" }, body: "unknownRevision" }, headers: CT }),
          }),
          "428": jsonResponse("`If-Match` is missing.", errorWith(["precondition_required"]), {
            preconditionRequired: example({ summary: "No If-Match", value: errorValue("precondition_required", "If-Match with the current revision is required"), request: { headers: KEY("rollback-no-if-match"), body: "rollback" }, headers: CT }),
          }),
          ...writeErrors,
        },
      },
    },
  },
  components: {
    securitySchemes: {
      bearerAuth: { type: "http", scheme: "bearer", description: "Token issued by Legiit for the blog collection only. Scopes: `blog.posts:read` (GET endpoints), `blog.posts:write` (POST and PUT endpoints)." },
    },
    parameters: {
      PostId: { name: "id", in: "path", required: true, description: "Server-assigned post id.", schema: { type: "string" }, example: "1042" },
      IdempotencyKey: {
        name: "Idempotency-Key",
        in: "header",
        required: true,
        description: "1-255 printable ASCII characters. Missing: `400 invalid_request`. Same key and same request within 24 hours: the stored response with `Idempotency-Replayed: true`. Same key, different request: `422 idempotency_key_reused`.",
        schema: { type: "string", pattern: "^[\\x20-\\x7E]{1,255}$" },
        example: `${REF}:create`,
      },
      IfMatch: { name: "If-Match", in: "header", required: true, description: "The revision the change was reviewed against, as an entity tag (`\"rev-118\"`). Missing: `428 precondition_required`; not current: `412 revision_mismatch`.", schema: { type: "string" }, example: "\"rev-118\"" },
    },
    headers: {
      "WWW-Authenticate": HEADERS.wwwAuthenticate(REALM),
      "Retry-After": HEADERS.retryAfter,
      ETag: { description: "The post's `revision` as an entity tag (`\"rev-118\"`).", required: true, schema: ETAG_SCHEMA },
      "Idempotency-Replayed": { description: "`true` when the stored response of an earlier identical request is returned.", schema: { const: "true" } },
    },
    responses: {
      Unauthorized: jsonResponse(
        "Missing, unknown, revoked or expired token.",
        errorWith(["unauthorized"]),
        { default: example({ summary: "No token", value: errorValue("unauthorized", "missing, invalid or expired token"), request: { method: "GET", path: "/posts", query: { externalRef: REF }, auth: false }, headers: { ...CT, "WWW-Authenticate": `Bearer realm="${REALM}"` } }) },
        { "WWW-Authenticate": ref("headers", "WWW-Authenticate") },
      ),
      InsufficientScope: jsonResponse("Valid token without the scope this call needs.", errorWith(["insufficient_scope"]), {
        default: example({ summary: "A read-only token used for a write", value: errorValue("insufficient_scope", "token lacks blog.posts:write"), request: { method: "POST", path: "/posts", headers: KEY("create"), body: "draft" }, headers: CT }),
      }),
      RateLimited: jsonResponse(
        "Too many requests; `Retry-After` gives the seconds to wait.",
        errorWith(["rate_limited"]),
        { default: example({ summary: "Rate limited", value: errorValue("rate_limited", "too many requests"), request: { method: "GET", path: "/posts/1042" }, headers: { ...CT, "Retry-After": "30" } }) },
        { "Retry-After": ref("headers", "Retry-After") },
      ),
      ServerError: jsonResponse("Server error (any code); a write may or may not have taken effect, so the client looks the post up before doing anything else.", schemaRef("Error"), {
        default: example({ summary: "Service unavailable", value: errorValue("unavailable", "try again later"), request: { method: "GET", path: "/posts/1042" }, headers: CT, status: 503 }),
      }),
    },
    schemas: {
      Error: ERROR_SCHEMA,
      Timestamp: TIMESTAMP_SCHEMA,
      UnprocessableError: {
        allOf: [
          errorWith(["validation_failed", "idempotency_key_reused"]),
          {
            type: "object",
            properties: {
              error: {
                type: "object",
                ...when({ properties: { code: { const: "validation_failed" } }, required: ["code"] }, { required: ["field"], properties: { field: { type: "string", description: "The invalid field." } } }),
              },
            },
          },
        ],
      },
      Post: {
        type: "object",
        required: ["id", "status", "slug", "url", "canonicalUrl", "title", "body", "format", "revision", "createdAt", "updatedAt", "publishedAt"],
        properties: {
          id: { type: "string", description: "Server-assigned, stable." },
          status: { enum: ["draft", "published"], description: "`draft` (not visible to the public) or `published`." },
          slug: { type: "string", description: "Path segment of the public URL; unique across the blog." },
          url: { type: ["string", "null"], format: "uri", pattern: "^https://legiit\\.com/blog/", description: "Public URL once published (`https://legiit.com/blog/<slug>`), otherwise `null`." },
          canonicalUrl: { type: "string", format: "uri", description: "The URL the public page declares in `<link rel=\"canonical\">`." },
          title: { type: "string", minLength: 1, maxLength: 200 },
          body: { type: "string", description: "The article, written in `format`." },
          format: { enum: ["html", "markdown"] },
          excerpt: { type: ["string", "null"], description: "Optional." },
          categories: { type: "array", items: { type: "string" }, description: "Optional. Legiit's existing blog category names." },
          revision: { type: "string", description: "Opaque string that changes on every change to title, body, format, excerpt or categories. Also sent as the ETag header." },
          createdAt: schemaRef("Timestamp"),
          updatedAt: schemaRef("Timestamp"),
          publishedAt: { anyOf: [schemaRef("Timestamp"), { type: "null" }] },
          externalRef: { type: ["string", "null"], description: "Optional reference chosen by the client at creation (Overvoid sends `ov-` plus 40 hex characters); unique; never changes." },
        },
        allOf: [
          when({ properties: { status: { const: "published" } }, required: ["status"] }, { properties: { url: { type: "string" } } }, { properties: { url: { type: "null" } } }),
        ],
      },
      PostEnvelope: { type: "object", required: ["post"], properties: { post: schemaRef("Post") } },
      PostList: { type: "object", required: ["posts"], properties: { posts: { type: "array", maxItems: 1, items: schemaRef("Post"), description: "Zero or one post." } } },
      Revision: {
        type: "object",
        required: ["revision", "createdAt", "title", "note"],
        properties: { revision: { type: "string" }, createdAt: schemaRef("Timestamp"), title: { type: "string" }, note: { type: "string" } },
      },
      RevisionList: { type: "object", required: ["revisions"], properties: { revisions: { type: "array", minItems: 1, items: schemaRef("Revision"), description: "Newest first; every revision since creation is kept." } } },
      CreateDraft: {
        type: "object",
        additionalProperties: false,
        description: "Unknown fields: `400 invalid_request`.",
        required: ["status", "title", "body", "format"],
        properties: {
          status: { const: "draft", description: "Must be `draft`; publishing is its own call." },
          title: { type: "string", minLength: 1, maxLength: 200 },
          body: { type: "string" },
          format: { enum: ["html", "markdown"] },
          slug: { type: "string", description: "Optional; unique across the blog (`409 slug_taken`)." },
          excerpt: { type: "string", description: "Optional." },
          categories: { type: "array", items: { type: "string" }, description: "Optional. Legiit's existing blog category names." },
          externalRef: { type: "string", description: "Optional; unique; never changes. Overvoid sends `ov-` plus 40 hex characters." },
        },
      },
      UpdatePost: {
        type: "object",
        additionalProperties: false,
        description: "Fields left out stay as they are. Unknown fields: `400 invalid_request`.",
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200 },
          body: { type: "string" },
          format: { enum: ["html", "markdown"] },
          excerpt: { type: "string" },
          categories: { type: "array", items: { type: "string" } },
        },
      },
      PublishRequest: { type: "object", required: ["expectedRevision"], properties: { expectedRevision: { type: "string" } } },
      RollbackRequest: { type: "object", required: ["toRevision"], properties: { toRevision: { type: "string" } } },
    },
  },
} as const;
