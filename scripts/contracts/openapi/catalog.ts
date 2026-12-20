/**
 * OpenAPI 3.1 for Legiit's catalog feed, as docs/contracts/catalog-feed.md defines it (proposed by Overvoid).
 * Emitted to docs/contracts/openapi/catalog-feed.openapi.json by `pnpm contracts:build`.
 */
import { ERROR_SCHEMA, HEADERS, OPENAPI_VERSION, TIMESTAMP_SCHEMA, errorValue, errorWith, example, jsonResponse, proposedIntro, ref, schemaRef } from "./common";

const BASE = "https://legiit.com/api/overvoid/catalog/v1";
const REALM = "legiit-catalog";
const CT = { "Content-Type": "application/json; charset=utf-8" };

const PROGRAMME = {
  programme: {
    version: "2026-12-01",
    updatedAt: "2026-12-01T00:00:00Z",
    link: { param: "ref" },
    terms: { summary: "Sellers earn ... when a buyer they refer orders ...", url: "https://legiit.com/affiliate-terms" },
  },
};

const SERVICE_1042 = {
  id: "svc-1042",
  url: "https://legiit.com/seo-pro/technical-seo-audit",
  title: "Technical SEO audit with a prioritised fix list",
  category: "SEO",
  active: true,
  updatedAt: "2026-12-18T15:04:05.000Z",
  seller: {
    id: "usr-77",
    username: "seo-pro",
    verifiedSeller: true,
    refCode: "seo-pro",
    contact: { email: "owner@example.com", consent: "seller_updates" },
    audiences: [{ url: "https://www.youtube.com/@seo-pro", platform: "youtube", followers: 12000 }],
  },
};

const SERVICE_1043 = {
  id: "svc-1043",
  url: "https://legiit.com/writer/blog-article-writing",
  title: "Blog article writing",
  category: null,
  active: true,
  updatedAt: "2026-12-18T16:00:00.000Z",
  seller: { id: "usr-78", username: "writer", verifiedSeller: true, refCode: null, contact: null, audiences: [] },
};

const CURSOR = "eyJ1IjoiMjAyNi0xMi0xOFQxNTowNDowNS4wMDBaIiwiaSI6InN2Yy0xMDQyIn0";

export const catalogDocument = {
  openapi: OPENAPI_VERSION,
  info: {
    title: "Legiit catalog feed (proposed by Overvoid)",
    version: "1.0.0",
    description: [
      proposedIntro({
        prose: "docs/contracts/catalog-feed.md",
        source: "scripts/contracts/openapi/catalog.ts",
        iface: "catalog",
        base: BASE,
        tokenNote: "The token is issued by Legiit for this feed only, with the scope `catalog:read`; it must not grant access to orders, buyers, messages, payments, the blog API or any other part of Legiit.",
      }),
      "",
      "A read-only feed of Legiit's live services and the sellers who offer them. Overvoid uses it to verify that a seller is an existing Legiit seller before any seller-only work, to link only to existing services, and to keep a seller's own referral parameter on links to their services. It never exposes buyers, orders, messages, payments or revenue, and nothing in it can change anything on Legiit. Only `GET` is defined: any other method answers `405 method_not_allowed` (`#/components/responses/MethodNotAllowed`), and an unknown route `404 not_found` (`#/components/responses/NotFound`).",
    ].join("\n"),
  },
  servers: [{ url: BASE, description: "Overvoid's proposal; Legiit chooses the base URL (configured in Overvoid as the `catalog` host, OV_HOST_CATALOG)." }],
  security: [{ bearerAuth: ["catalog:read"] }],
  tags: [{ name: "catalog", description: "Read-only catalog feed." }],
  paths: {
    "/programme": {
      "x-status": "proposed",
      get: {
        operationId: "getProgramme",
        tags: ["catalog"],
        summary: "Programme terms (affiliate / promote-link programme)",
        description: "Overvoid reads this on every run and reports the terms once when `version` differs from the version last seen.",
        security: [{ bearerAuth: ["catalog:read"] }],
        responses: {
          "200": jsonResponse("The programme terms.", schemaRef("ProgrammeEnvelope"), {
            default: example({ summary: "Programme with a referral link parameter", value: PROGRAMME, request: { path: "/programme" }, headers: CT }),
            noLinkFormat: example({
              summary: "Legiit has no referral link format",
              value: { programme: { ...PROGRAMME.programme, version: "2027-01-01", updatedAt: "2027-01-01T00:00:00Z", link: null } },
              request: { path: "/programme" },
              headers: CT,
            }),
          }),
          "401": ref("responses", "Unauthorized"),
          "403": ref("responses", "InsufficientScope"),
          "429": ref("responses", "RateLimited"),
          "5XX": ref("responses", "ServerError"),
        },
      },
    },
    "/services": {
      "x-status": "proposed",
      get: {
        operationId: "listServices",
        tags: ["catalog"],
        summary: "Services and their sellers, in pages, with incremental reads",
        description: [
          "Records are ordered by `updatedAt`, then `id`. `nextCursor` is `null` on the last page of a pass. The cursor marks the position after the last record returned (by `updatedAt` and `id`), not an offset, so a record that changes during a pass moves behind the position and appears later in the same pass.",
          "",
          "`serverTime` is the server's clock when the page was read. Every change that becomes visible after the response has an `updatedAt` strictly later than it. When a pass ends, the client uses the last page's `serverTime` as its next `updatedSince`.",
          "",
          "Removals are records, not omissions: a service deactivated after `updatedSince` comes back with `active: false`; when a seller stops being a verified seller, each of their services comes back with `seller.verifiedSeller: false` and a new `updatedAt`. Without `updatedSince` the server may leave out services that were already inactive.",
        ].join("\n"),
        security: [{ bearerAuth: ["catalog:read"] }],
        parameters: [
          { name: "updatedSince", in: "query", required: false, description: "Only records whose `updatedAt` is strictly later than this time. Malformed: `400 invalid_request`.", schema: TIMESTAMP_SCHEMA },
          { name: "cursor", in: "query", required: false, description: "The `nextCursor` of the previous page of the same pass. Unknown or expired: `400 invalid_cursor`; the client then restarts the pass from its `updatedSince`.", schema: { type: "string" } },
          {
            name: "limit",
            in: "query",
            required: false,
            description: "Page size. The server documents its own maximum page size and reduces a larger `limit` to it (not an error); a `limit` that is not a positive integer is `400 invalid_request`. Overvoid sends no `limit` unless one is configured on its source.",
            schema: { type: "integer", minimum: 1 },
          },
        ],
        responses: {
          "200": jsonResponse("One page of services.", schemaRef("ServicesPage"), {
            firstPage: example({
              summary: "First page of a pass (more pages follow)",
              value: { services: [SERVICE_1042], nextCursor: CURSOR, serverTime: "2026-12-19T12:00:00.000Z" },
              request: { path: "/services" },
              headers: CT,
            }),
            lastPage: example({
              summary: "Last page of the pass: nextCursor is null; the next pass starts from serverTime",
              value: { services: [SERVICE_1043], nextCursor: null, serverTime: "2026-12-19T12:00:01.000Z" },
              request: { path: "/services", query: { cursor: CURSOR } },
              headers: CT,
            }),
            incrementalRemovals: example({
              summary: "Incremental read: a deactivated service and a seller who lost verification come back as records",
              value: {
                services: [
                  { ...SERVICE_1042, active: false, updatedAt: "2026-12-20T09:00:00.000Z" },
                  { ...SERVICE_1043, updatedAt: "2026-12-20T09:30:00.000Z", seller: { ...SERVICE_1043.seller, verifiedSeller: false } },
                ],
                nextCursor: null,
                serverTime: "2026-12-20T10:00:00.000Z",
              },
              request: { path: "/services", query: { updatedSince: "2026-12-19T12:00:01.000Z" } },
              headers: CT,
            }),
            noChanges: example({
              summary: "Incremental read with nothing new",
              value: { services: [], nextCursor: null, serverTime: "2026-12-20T11:00:00.000Z" },
              request: { path: "/services", query: { updatedSince: "2026-12-20T10:00:00.000Z" } },
              headers: CT,
            }),
          }),
          "400": jsonResponse("Malformed `updatedSince` or `limit` (`invalid_request`), or a cursor the server no longer accepts (`invalid_cursor`).", errorWith(["invalid_request", "invalid_cursor"]), {
            invalidLimit: example({ summary: "limit is not a positive integer", value: errorValue("invalid_request", "limit must be a positive integer"), request: { path: "/services", query: { limit: "0" } }, headers: CT }),
            invalidUpdatedSince: example({ summary: "updatedSince is not an RFC 3339 time", value: errorValue("invalid_request", "updatedSince must be an RFC 3339 time"), request: { path: "/services", query: { updatedSince: "yesterday" } }, headers: CT }),
            invalidCursor: example({ summary: "Unknown or expired cursor: restart the pass from updatedSince", value: errorValue("invalid_cursor", "unknown or expired cursor; restart the pass from updatedSince"), request: { path: "/services", query: { cursor: "expired-cursor" } }, headers: CT }),
          }),
          "401": ref("responses", "Unauthorized"),
          "403": ref("responses", "InsufficientScope"),
          "429": ref("responses", "RateLimited"),
          "5XX": ref("responses", "ServerError"),
        },
      },
    },
  },
  components: {
    securitySchemes: {
      bearerAuth: { type: "http", scheme: "bearer", description: "Token issued by Legiit for this feed only, with the scope `catalog:read`." },
    },
    headers: {
      "WWW-Authenticate": HEADERS.wwwAuthenticate(REALM),
      "Retry-After": HEADERS.retryAfter,
    },
    responses: {
      Unauthorized: jsonResponse(
        "Missing, unknown, revoked or expired token.",
        errorWith(["unauthorized"]),
        { default: example({ summary: "No token", value: errorValue("unauthorized", "missing, invalid or expired token"), request: { method: "GET", path: "/programme", auth: false }, headers: { ...CT, "WWW-Authenticate": `Bearer realm="${REALM}"` } }) },
        { "WWW-Authenticate": ref("headers", "WWW-Authenticate") },
      ),
      InsufficientScope: jsonResponse("Valid token without `catalog:read`.", errorWith(["insufficient_scope"]), {
        default: example({ summary: "Token lacks catalog:read", value: errorValue("insufficient_scope", "token lacks catalog:read"), request: { method: "GET", path: "/services" }, headers: CT }),
      }),
      RateLimited: jsonResponse(
        "Too many requests; `Retry-After` gives the seconds to wait.",
        errorWith(["rate_limited"]),
        { default: example({ summary: "Rate limited", value: errorValue("rate_limited", "too many requests"), request: { method: "GET", path: "/services" }, headers: { ...CT, "Retry-After": "30" } }) },
        { "Retry-After": ref("headers", "Retry-After") },
      ),
      ServerError: jsonResponse("Server error (any code); the read is retried later.", schemaRef("Error"), {
        default: example({ summary: "Service unavailable", value: errorValue("unavailable", "try again later"), request: { method: "GET", path: "/services" }, headers: CT, status: 503 }),
      }),
      NotFound: jsonResponse("No such route.", errorWith(["not_found"]), {
        default: example({ summary: "Unknown route", value: errorValue("not_found", "no route GET /orders"), request: { method: "GET", path: "/orders" }, headers: CT, status: 404 }),
      }),
      MethodNotAllowed: jsonResponse("Any method other than `GET` (the feed is read-only).", errorWith(["method_not_allowed"]), {
        default: example({ summary: "A write to the read-only feed", value: errorValue("method_not_allowed", "the catalog feed is read-only"), request: { method: "POST", path: "/services" }, headers: { ...CT, Allow: "GET" }, status: 405 }),
      }),
    },
    schemas: {
      Error: ERROR_SCHEMA,
      Timestamp: TIMESTAMP_SCHEMA,
      ProgrammeEnvelope: { type: "object", required: ["programme"], properties: { programme: schemaRef("Programme") } },
      Programme: {
        type: "object",
        required: ["version", "updatedAt", "link", "terms"],
        properties: {
          version: { type: "string", description: "Opaque string that changes whenever the terms or the link format change. Overvoid re-reads the terms only when it changes." },
          updatedAt: { ...schemaRef("Timestamp"), description: "When this version took effect." },
          link: {
            type: ["object", "null"],
            description: "The query parameter that carries a seller's own referral code on a service URL (`https://legiit.com/<seller>/<service>?<param>=<refCode>`). `null` when Legiit has no such link format.",
            required: ["param"],
            properties: { param: { type: "string" } },
          },
          terms: {
            type: "object",
            description: "Plain-language summary and the public page of the programme's terms.",
            required: ["summary", "url"],
            properties: { summary: { type: "string" }, url: { type: "string", format: "uri" } },
          },
        },
      },
      ServicesPage: {
        type: "object",
        required: ["services", "nextCursor", "serverTime"],
        properties: {
          services: { type: "array", items: schemaRef("Service") },
          nextCursor: { type: ["string", "null"], description: "Opaque position after the last record returned; `null` on the last page of a pass." },
          serverTime: { ...schemaRef("Timestamp"), description: "The server's clock when the page was read; the next pass's `updatedSince` once the pass is complete." },
        },
      },
      Service: {
        type: "object",
        required: ["id", "url", "title", "category", "active", "updatedAt", "seller"],
        properties: {
          id: { type: "string", description: "Stable service id." },
          url: { type: "string", format: "uri", pattern: "^https://(?:[A-Za-z0-9-]+\\.)*legiit\\.com/", description: "The public https service page on legiit.com. Overvoid links only to these pages; a record whose URL is not https on legiit.com is skipped." },
          title: { type: "string", description: "What the service is, for matching it to a buyer's need." },
          category: { type: ["string", "null"], description: "Legiit's category name, or `null`." },
          active: { type: "boolean", description: "`false` once the service is no longer offered; Overvoid stops linking to it." },
          updatedAt: { ...schemaRef("Timestamp"), description: "When anything in this record (service or seller) last changed. Drives incremental reads." },
          seller: schemaRef("Seller"),
        },
      },
      Seller: {
        type: "object",
        required: ["id", "username", "verifiedSeller", "refCode", "contact", "audiences"],
        properties: {
          id: { type: "string", description: "The seller's stable id." },
          username: { type: "string", description: "The seller's public username." },
          verifiedSeller: { type: "boolean", description: "`true` when Legiit's own records show an existing seller account with at least one active service. Anything else counts as not verified." },
          refCode: { type: ["string", "null"], description: "The seller's own referral code for `programme.link.param`, or `null`." },
          contact: {
            type: ["object", "null"],
            description: "Present only for sellers who agreed to receive Legiit's emails about promoting their services; otherwise `null`.",
            required: ["email", "consent"],
            properties: { email: { type: "string", format: "email" }, consent: { const: "seller_updates" } },
          },
          audiences: {
            type: "array",
            description: "The public channels the seller lists on their Legiit profile, as Legiit stores them.",
            items: {
              type: "object",
              required: ["url", "platform", "followers"],
              properties: {
                url: { type: "string", format: "uri" },
                platform: { type: "string", description: "Legiit's label." },
                followers: { type: ["integer", "null"], minimum: 0, description: "Where Legiit has a figure; `null` otherwise." },
              },
            },
          },
        },
      },
    },
  },
} as const;

