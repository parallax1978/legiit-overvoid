/**
 * OpenAPI 3.1 for Legiit's web push and on-site placements interface, as docs/contracts/placements-api.md defines it
 * (proposed by Overvoid). Emitted to docs/contracts/openapi/placements-api.openapi.json by `pnpm contracts:build`.
 * The audience intents are Overvoid's closed list (AUDIENCE_INTENTS), read from the seller rule at build time.
 */
import { AUDIENCE_INTENTS } from "../../../src/core/policy/seller-rule";
import { ERROR_SCHEMA, HEADERS, OPENAPI_VERSION, TIMESTAMP_SCHEMA, errorValue, errorWith, example, jsonBody, jsonResponse, proposedIntro, ref, schemaRef, when } from "./common";

const BASE = "https://legiit.com/api/overvoid/placements/v1";
const REALM = "legiit-placements";
const CT = { "Content-Type": "application/json; charset=utf-8" };
const PUSH_REF = "ov-3f2a9c41d7e85b06a1c3f9e2d4b7a8c5e1f0d3b2";
const PLACEMENT_REF = "ov-77c1e4b9a20d6f835c1e7a94b3d2f6081c5a9e47";
const NO_REF = "ov-0000000000000000000000000000000000000000";

const SEGMENT = {
  id: "seg_buyers_web",
  name: "Buyers who allowed web notifications",
  platform: "web",
  subscribers: 18240,
  intents: ["buyers_of_services"],
  sellerOnly: false,
  record: "first_party_customer_record",
  limits: { titleMaxChars: 50, bodyMaxChars: 120 },
};
const SELLER_SEGMENT = {
  id: "seg_sellers_app",
  name: "Verified sellers who allowed app notifications",
  platform: "app",
  subscribers: 2310,
  intents: ["existing_sellers"],
  sellerOnly: true,
  record: "first_party_seller_record",
  limits: { titleMaxChars: 40, bodyMaxChars: 100 },
};

const CAMPAIGN_REQUEST = {
  externalRef: PUSH_REF,
  segmentId: "seg_buyers_web",
  title: "Hire a technical SEO auditor",
  body: "Fixed-price audits from vetted sellers, delivered in days.",
  url: "https://legiit.com/categories/seo?ov_c=wo-123",
};
const CAMPAIGN_QUEUED = { id: "pc_901", externalRef: PUSH_REF, segmentId: "seg_buyers_web", status: "queued", createdAt: "2026-12-20T10:00:00Z" };
const CAMPAIGN_SENT = {
  id: "pc_901",
  externalRef: PUSH_REF,
  segmentId: "seg_buyers_web",
  status: "sent",
  createdAt: "2026-12-20T10:00:00Z",
  sentAt: "2026-12-20T10:00:41Z",
  stats: { targeted: 18240, sent: 18102, delivered: 17410, clicked: 233, failed: 138, reportedAt: "2026-12-20T16:00:00Z" },
};

const PLACEMENT_REQUEST = {
  externalRef: PLACEMENT_REF,
  audience: { intents: ["buyers_of_services"] },
  title: "Need links that move rankings?",
  body: "Compare vetted link-building services with fixed prices.",
  ctaLabel: "Browse link building",
  url: "https://legiit.com/categories/seo/link-building?ov_c=wo-456",
  startsAt: "2026-12-20T10:00:00Z",
  endsAt: "2026-12-27T10:00:00Z",
};
const PLACEMENT_SCHEDULED = { id: "pl_55", externalRef: PLACEMENT_REF, status: "scheduled", surfaces: [], startsAt: "2026-12-20T10:00:00Z", endsAt: "2026-12-27T10:00:00Z" };
const PLACEMENT_LIVE = {
  id: "pl_55",
  externalRef: PLACEMENT_REF,
  status: "live",
  surfaces: [{ page: "https://legiit.com/categories/seo", slot: "category_sidebar" }],
  startsAt: "2026-12-20T10:00:00Z",
  endsAt: "2026-12-27T10:00:00Z",
  stats: { impressions: 5120, clicks: 61, reportedAt: "2026-12-20T16:00:00Z" },
};

const errors = {
  "401": ref("responses", "Unauthorized"),
  "403": ref("responses", "InsufficientScope"),
  "429": ref("responses", "RateLimited"),
  "5XX": ref("responses", "ServerError"),
};

const key = (k: string) => ({ "Idempotency-Key": k });

export const placementsDocument = {
  openapi: OPENAPI_VERSION,
  info: {
    title: "Legiit web push and on-site placements (proposed by Overvoid)",
    version: "1.0.0",
    description: [
      proposedIntro({
        prose: "docs/contracts/placements-api.md",
        source: "scripts/contracts/openapi/placements.ts",
        iface: "placements",
        base: BASE,
        tokenNote: "The token is issued by Legiit for this interface only, with any of the scopes `push:send` (POST /push/campaigns), `push:read` (GET /push/segments, GET /push/campaigns...), `placements:write` (POST /placements) and `placements:read` (GET /placements...). It must not reach orders, buyers, messages, payments, the blog API or the catalog feed. The checker only reads, so `push:read` and `placements:read` are enough for it.",
      }),
      "",
      "The smallest interface that lets Overvoid send a web or app push notification to a segment of people who opted in to Legiit's notifications, show an on-site placement in a slot Legiit controls to visitors in an audience Legiit defines for a stated period, and read back what was sent or shown. Out of scope: choosing slots or layouts, subscriber identities (Overvoid never receives a subscriber, device token or visitor), editing or ending a live placement, sign-ups and every payment.",
      "",
      "Idempotency and Overvoid's reference: each write carries `Idempotency-Key` (unique per Overvoid action) and an `externalRef` in the body. Repeating a write with the same key and body returns the original result with status `200` and creates nothing; the same key with a different body is `422 idempotency_key_reused`. Every object stores its `externalRef`, and the list endpoints filter by it, so after a timeout Overvoid finds what was created instead of sending again.",
      "",
      "Statistics Legiit cannot report are `null`, never `0`. Overvoid counts a campaign as delivered only when it reads `status: \"sent\"` with `stats.sent` above zero, and a placement only when it reads `status: \"live\"` with at least one surface.",
    ].join("\n"),
  },
  servers: [{ url: BASE, description: "Overvoid's proposal; Legiit chooses the base URL (configured in Overvoid as the `placements` host, OV_HOST_PLACEMENTS)." }],
  tags: [
    { name: "push", description: "Web and app push." },
    { name: "placements", description: "On-site placements." },
  ],
  paths: {
    "/push/segments": {
      "x-status": "proposed",
      get: {
        operationId: "listPushSegments",
        tags: ["push"],
        summary: "Segments a campaign can be sent to",
        security: [{ bearerAuth: ["push:read"] }],
        responses: {
          "200": jsonResponse("The segments.", schemaRef("SegmentList"), {
            segments: example({ summary: "A buyer segment and a seller-only segment", value: { segments: [SEGMENT, SELLER_SEGMENT] }, request: {}, headers: CT }),
          }),
          ...errors,
        },
      },
    },
    "/push/campaigns": {
      "x-status": "proposed",
      post: {
        operationId: "sendPushCampaign",
        tags: ["push"],
        summary: "Send a campaign to one segment",
        description: "Legiit sends to the segment as it is when the campaign is processed, never to anyone outside it, and never widens it. `url` must be an `https` URL on a host Legiit allows (legiit.com and Overvoid's own marketing host). `201` on creation, `200` on an idempotent repeat.",
        security: [{ bearerAuth: ["push:send"] }],
        parameters: [ref("parameters", "IdempotencyKey")],
        requestBody: jsonBody("The campaign.", schemaRef("CampaignCreate"), {
          campaign: { summary: "A campaign to opted-in buyers", value: CAMPAIGN_REQUEST },
          titleTooLong: { summary: "A title longer than the segment's limit", value: { ...CAMPAIGN_REQUEST, title: "Hire a technical SEO auditor today, fixed prices, fast delivery" } },
          unknownSegment: { summary: "A segment that does not exist", value: { ...CAMPAIGN_REQUEST, segmentId: "seg_gone" } },
          otherHost: { summary: "A destination on a host Legiit does not allow", value: { ...CAMPAIGN_REQUEST, url: "https://elsewhere.example/offer" } },
          missingField: { summary: "No segmentId", value: { externalRef: PUSH_REF, title: CAMPAIGN_REQUEST.title, body: CAMPAIGN_REQUEST.body, url: CAMPAIGN_REQUEST.url }, "x-invalid": "missing required field: 400 invalid_request" },
          otherBody: { summary: "Another body sent with the first campaign's key", value: { ...CAMPAIGN_REQUEST, body: "A different body." } },
        }),
        responses: {
          "201": jsonResponse("The campaign was created.", schemaRef("CampaignEnvelope"), {
            queued: example({ summary: "Queued", value: { campaign: CAMPAIGN_QUEUED }, request: { headers: key(`${PUSH_REF}:push`), body: "campaign" }, headers: CT }),
          }),
          "200": jsonResponse("Idempotent repeat: the same key and body return the original campaign; nothing is created.", schemaRef("CampaignEnvelope"), {
            repeated: example({ summary: "Same key, same body", value: { campaign: CAMPAIGN_QUEUED }, request: { headers: key(`${PUSH_REF}:push`), body: "campaign" }, headers: CT }),
          }),
          "400": jsonResponse("Malformed JSON or a missing required field.", errorWith(["invalid_request"]), {
            missingField: example({ summary: "No segmentId", value: errorValue("invalid_request", "segmentId is required"), request: { headers: key("k-missing"), body: "missingField" }, headers: CT }),
          }),
          "404": jsonResponse("No such segment.", errorWith(["segment_not_found"]), {
            segmentNotFound: example({ summary: "Unknown segment", value: errorValue("segment_not_found", "no segment seg_gone"), request: { headers: key("k-segment"), body: "unknownSegment" }, headers: CT }),
          }),
          "422": jsonResponse("A field breaks a rule (`invalid`, with `fields`), the key was used with another body (`idempotency_key_reused`), or the URL is not on an allowed host (`destination_not_allowed`).", schemaRef("UnprocessableError"), {
            invalid: example({ summary: "Title longer than the segment's limit", value: errorValue("invalid", "fields break the segment's limits", { fields: [{ field: "title", message: "at most 50 characters" }] }), request: { headers: key("k-long"), body: "titleTooLong" }, headers: CT }),
            destinationNotAllowed: example({ summary: "Destination host not allowed", value: errorValue("destination_not_allowed", "the url is not on an allowed host"), request: { headers: key("k-host"), body: "otherHost" }, headers: CT }),
            idempotencyKeyReused: example({ summary: "Same key, different body", value: errorValue("idempotency_key_reused", "this key was used with another request"), request: { headers: key(`${PUSH_REF}:push`), body: "otherBody" }, headers: CT }),
          }),
          ...errors,
        },
      },
      get: {
        operationId: "findPushCampaigns",
        tags: ["push"],
        summary: "List campaigns by Overvoid's reference",
        description: "The list form returns `{\"campaigns\": [...]}`, empty when nothing matches.",
        security: [{ bearerAuth: ["push:read"] }],
        parameters: [{ name: "externalRef", in: "query", required: false, description: "Overvoid's reference given at creation.", schema: { type: "string" } }],
        responses: {
          "200": jsonResponse("Matching campaigns.", schemaRef("CampaignList"), {
            found: example({ summary: "Found by externalRef", value: { campaigns: [CAMPAIGN_SENT] }, request: { query: { externalRef: PUSH_REF } }, headers: CT }),
            none: example({ summary: "Nothing matches", value: { campaigns: [] }, request: { query: { externalRef: NO_REF } }, headers: CT }),
          }),
          ...errors,
        },
      },
    },
    "/push/campaigns/{id}": {
      "x-status": "proposed",
      parameters: [{ name: "id", in: "path", required: true, description: "Campaign id.", schema: { type: "string" }, example: "pc_901" }],
      get: {
        operationId: "getPushCampaign",
        tags: ["push"],
        summary: "Read a campaign and its statistics",
        security: [{ bearerAuth: ["push:read"] }],
        responses: {
          "200": jsonResponse("The campaign.", schemaRef("CampaignEnvelope"), {
            sent: example({ summary: "Sent, with Legiit's statistics", value: { campaign: CAMPAIGN_SENT }, request: {}, headers: CT }),
            notReported: example({
              summary: "Statistics Legiit cannot report are null, never 0",
              value: { campaign: { ...CAMPAIGN_SENT, stats: { ...CAMPAIGN_SENT.stats, delivered: null, clicked: null } } },
              request: {},
              headers: CT,
            }),
          }),
          "404": jsonResponse("No such campaign.", errorWith(["not_found"]), {
            notFound: example({ summary: "Unknown campaign", value: errorValue("not_found", "no such campaign"), request: { path: "/push/campaigns/pc_404" }, headers: CT }),
          }),
          ...errors,
        },
      },
    },
    "/placements": {
      "x-status": "proposed",
      post: {
        operationId: "createPlacement",
        tags: ["placements"],
        summary: "Create a placement for an audience and a period",
        description: "Legiit chooses the slots. `audience.intents` uses the same words as push segments; Legiit shows the placement only to visitors its own records put in that audience, and never widens it. `endsAt` is required and after `startsAt`; the placement stops by itself at `endsAt`. Field limits are Legiit's; a field that breaks one is refused with `422 invalid`. `201` on creation, `200` on an idempotent repeat.",
        security: [{ bearerAuth: ["placements:write"] }],
        parameters: [ref("parameters", "IdempotencyKey")],
        requestBody: jsonBody("The placement.", schemaRef("PlacementCreate"), {
          placement: { summary: "A placement for buyers of services", value: PLACEMENT_REQUEST },
          endsBeforeStart: { summary: "endsAt before startsAt", value: { ...PLACEMENT_REQUEST, endsAt: "2026-12-19T10:00:00Z" } },
          otherHost: { summary: "A destination on a host Legiit does not allow", value: { ...PLACEMENT_REQUEST, url: "https://elsewhere.example/offer" } },
          missingEnd: { summary: "No endsAt", value: { externalRef: PLACEMENT_REF, audience: PLACEMENT_REQUEST.audience, title: PLACEMENT_REQUEST.title, body: PLACEMENT_REQUEST.body, ctaLabel: PLACEMENT_REQUEST.ctaLabel, url: PLACEMENT_REQUEST.url, startsAt: PLACEMENT_REQUEST.startsAt }, "x-invalid": "missing required field: 400 invalid_request" },
          otherBody: { summary: "Another body sent with the first placement's key", value: { ...PLACEMENT_REQUEST, body: "A different body." } },
        }),
        responses: {
          "201": jsonResponse("The placement was created.", schemaRef("PlacementEnvelope"), {
            scheduled: example({ summary: "Scheduled; surfaces are listed once it is live", value: { placement: PLACEMENT_SCHEDULED }, request: { headers: key(`${PLACEMENT_REF}:placement`), body: "placement" }, headers: CT }),
          }),
          "200": jsonResponse("Idempotent repeat: the same key and body return the original placement; nothing is created.", schemaRef("PlacementEnvelope"), {
            repeated: example({ summary: "Same key, same body", value: { placement: PLACEMENT_SCHEDULED }, request: { headers: key(`${PLACEMENT_REF}:placement`), body: "placement" }, headers: CT }),
          }),
          "400": jsonResponse("Malformed JSON or a missing required field.", errorWith(["invalid_request"]), {
            missingField: example({ summary: "No endsAt", value: errorValue("invalid_request", "endsAt is required"), request: { headers: key("k-missing-end"), body: "missingEnd" }, headers: CT }),
          }),
          "422": jsonResponse("A field breaks a rule (`invalid`, with `fields`), the key was used with another body (`idempotency_key_reused`), or the URL is not on an allowed host (`destination_not_allowed`).", schemaRef("UnprocessableError"), {
            invalid: example({ summary: "endsAt is not after startsAt", value: errorValue("invalid", "fields break Legiit's rules", { fields: [{ field: "endsAt", message: "must be after startsAt" }] }), request: { headers: key("k-ends"), body: "endsBeforeStart" }, headers: CT }),
            destinationNotAllowed: example({ summary: "Destination host not allowed", value: errorValue("destination_not_allowed", "the url is not on an allowed host"), request: { headers: key("k-host"), body: "otherHost" }, headers: CT }),
            idempotencyKeyReused: example({ summary: "Same key, different body", value: errorValue("idempotency_key_reused", "this key was used with another request"), request: { headers: key(`${PLACEMENT_REF}:placement`), body: "otherBody" }, headers: CT }),
          }),
          ...errors,
        },
      },
      get: {
        operationId: "findPlacements",
        tags: ["placements"],
        summary: "List placements by Overvoid's reference",
        description: "The prose names `GET /placements?externalRef=<ref>` without showing its body; it is taken to mirror the campaigns list form: `{\"placements\": [...]}`, empty when nothing matches (this is what Overvoid's connector reads).",
        security: [{ bearerAuth: ["placements:read"] }],
        parameters: [{ name: "externalRef", in: "query", required: false, description: "Overvoid's reference given at creation.", schema: { type: "string" } }],
        responses: {
          "200": jsonResponse("Matching placements.", schemaRef("PlacementList"), {
            found: example({ summary: "Found by externalRef", value: { placements: [PLACEMENT_LIVE] }, request: { query: { externalRef: PLACEMENT_REF } }, headers: CT }),
            none: example({ summary: "Nothing matches", value: { placements: [] }, request: { query: { externalRef: NO_REF } }, headers: CT }),
          }),
          ...errors,
        },
      },
    },
    "/placements/{id}": {
      "x-status": "proposed",
      parameters: [{ name: "id", in: "path", required: true, description: "Placement id.", schema: { type: "string" }, example: "pl_55" }],
      get: {
        operationId: "getPlacement",
        tags: ["placements"],
        summary: "Read a placement and its statistics",
        security: [{ bearerAuth: ["placements:read"] }],
        responses: {
          "200": jsonResponse("The placement.", schemaRef("PlacementEnvelope"), {
            live: example({ summary: "Live on a surface, with statistics", value: { placement: PLACEMENT_LIVE }, request: {}, headers: CT }),
            rejected: example({
              summary: "Rejected by Legiit's rules or staff, with a reason",
              value: { placement: { ...PLACEMENT_SCHEDULED, status: "rejected", reason: "outside Legiit's placement rules", stats: { impressions: null, clicks: null, reportedAt: null } } },
              request: {},
              headers: CT,
            }),
          }),
          "404": jsonResponse("No such placement.", errorWith(["not_found"]), {
            notFound: example({ summary: "Unknown placement", value: errorValue("not_found", "no such placement"), request: { path: "/placements/pl_404" }, headers: CT }),
          }),
          ...errors,
        },
      },
    },
  },
  components: {
    securitySchemes: {
      bearerAuth: { type: "http", scheme: "bearer", description: "Token issued by Legiit for this interface only. Scopes: `push:send`, `push:read`, `placements:write`, `placements:read`." },
    },
    parameters: {
      IdempotencyKey: { name: "Idempotency-Key", in: "header", required: true, description: "Unique per Overvoid action. Same key and body: the original result with status 200, nothing created. Same key, other body: `422 idempotency_key_reused`.", schema: { type: "string" }, example: `${PUSH_REF}:push` },
    },
    headers: {
      "WWW-Authenticate": HEADERS.wwwAuthenticate(REALM),
      "Retry-After": HEADERS.retryAfter,
    },
    responses: {
      Unauthorized: jsonResponse(
        "Missing, unknown, revoked or expired token. The prose names no error code for this status.",
        schemaRef("Error"),
        { default: example({ summary: "No token", value: errorValue("unauthorized", "missing, invalid or expired token"), request: { method: "GET", path: "/push/segments", auth: false }, headers: { ...CT, "WWW-Authenticate": `Bearer realm="${REALM}"` } }) },
        { "WWW-Authenticate": ref("headers", "WWW-Authenticate") },
      ),
      InsufficientScope: jsonResponse("Valid token without the scope this call needs.", errorWith(["insufficient_scope"]), {
        default: example({ summary: "A token without push:read", value: errorValue("insufficient_scope", "needs push:read"), request: { method: "GET", path: "/push/segments" }, headers: CT }),
      }),
      RateLimited: jsonResponse(
        "Too many requests; `Retry-After` gives the seconds to wait.",
        errorWith(["rate_limited"]),
        { default: example({ summary: "Rate limited", value: errorValue("rate_limited", "too many requests"), request: { method: "GET", path: "/push/segments" }, headers: { ...CT, "Retry-After": "30" } }) },
        { "Retry-After": ref("headers", "Retry-After") },
      ),
      ServerError: jsonResponse("Legiit's error (any code); Overvoid treats the outcome as unknown and reconciles by `externalRef` before anything else.", schemaRef("Error"), {
        default: example({ summary: "Service unavailable", value: errorValue("unavailable", "try again later"), request: { method: "GET", path: "/push/segments" }, headers: CT, status: 503 }),
      }),
    },
    schemas: {
      Error: ERROR_SCHEMA,
      Timestamp: TIMESTAMP_SCHEMA,
      UnprocessableError: {
        allOf: [
          errorWith(["invalid", "idempotency_key_reused", "destination_not_allowed"]),
          {
            type: "object",
            properties: {
              error: {
                type: "object",
                ...when(
                  { properties: { code: { const: "invalid" } }, required: ["code"] },
                  {
                    required: ["fields"],
                    properties: {
                      fields: {
                        type: "array",
                        description: "The fields that break a rule Legiit states in the contract or in `limits`.",
                        items: { type: "object", required: ["field", "message"], properties: { field: { type: "string" }, message: { type: "string" } } },
                      },
                    },
                  },
                ),
              },
            },
          },
        ],
      },
      AudienceIntent: {
        enum: [...AUDIENCE_INTENTS],
        description: "Overvoid's closed list of audience intents (AUDIENCE_INTENTS in src/core/policy/seller-rule.ts). Legiit maps its own records to these words; there is no intent for people who might become sellers.",
      },
      Segment: {
        type: "object",
        required: ["id", "name", "platform", "subscribers", "intents", "sellerOnly", "record", "limits"],
        properties: {
          id: { type: "string", description: "What a campaign is sent to." },
          name: { type: "string" },
          platform: { enum: ["web", "app", "web_and_app"] },
          subscribers: { type: "integer", minimum: 0, description: "People in the segment who opted in to Legiit's notifications now. Only people who opted in may be in a segment." },
          intents: { type: "array", items: schemaRef("AudienceIntent"), description: "Who the segment is, in Overvoid's closed list of audience intents." },
          sellerOnly: { type: "boolean", description: "`true` only when every member is a verified existing Legiit seller according to Legiit's own seller record (`record: \"first_party_seller_record\"`)." },
          record: { type: "string", description: "The first-party record the segment comes from, for example `first_party_customer_record` or `first_party_seller_record`." },
          limits: {
            type: "object",
            description: "Legiit's own display limits for this segment's platform. Overvoid assumes none: a longer field is refused with `422 invalid`.",
            required: ["titleMaxChars", "bodyMaxChars"],
            properties: { titleMaxChars: { type: "integer", minimum: 0 }, bodyMaxChars: { type: "integer", minimum: 0 } },
          },
        },
        allOf: [when({ properties: { sellerOnly: { const: true } }, required: ["sellerOnly"] }, { properties: { record: { const: "first_party_seller_record" } } })],
      },
      SegmentList: { type: "object", required: ["segments"], properties: { segments: { type: "array", items: schemaRef("Segment") } } },
      CampaignCreate: {
        type: "object",
        required: ["externalRef", "segmentId", "title", "body", "url"],
        properties: {
          externalRef: { type: "string", description: "Overvoid's reference; the list endpoint filters by it." },
          segmentId: { type: "string", description: "One segment; Legiit never widens it." },
          title: { type: "string", description: "At most the segment's `limits.titleMaxChars`." },
          body: { type: "string", description: "At most the segment's `limits.bodyMaxChars`." },
          url: { type: "string", format: "uri", pattern: "^https://", description: "An https URL on a host Legiit allows (legiit.com and Overvoid's own marketing host); otherwise `422 destination_not_allowed`." },
        },
      },
      CampaignStats: {
        type: "object",
        description: "A statistic Legiit cannot report is `null`, never `0`.",
        properties: {
          targeted: { type: ["integer", "null"], minimum: 0 },
          sent: { type: ["integer", "null"], minimum: 0 },
          delivered: { type: ["integer", "null"], minimum: 0 },
          clicked: { type: ["integer", "null"], minimum: 0 },
          failed: { type: ["integer", "null"], minimum: 0 },
          reportedAt: { anyOf: [schemaRef("Timestamp"), { type: "null" }] },
        },
      },
      Campaign: {
        type: "object",
        required: ["id", "externalRef", "segmentId", "status", "createdAt"],
        properties: {
          id: { type: "string" },
          externalRef: { type: "string" },
          segmentId: { type: "string" },
          status: { enum: ["queued", "sending", "sent", "cancelled", "failed"], description: "`cancelled` is by Legiit staff." },
          createdAt: schemaRef("Timestamp"),
          sentAt: { anyOf: [schemaRef("Timestamp"), { type: "null" }] },
          stats: schemaRef("CampaignStats"),
        },
      },
      CampaignEnvelope: { type: "object", required: ["campaign"], properties: { campaign: schemaRef("Campaign") } },
      CampaignList: { type: "object", required: ["campaigns"], properties: { campaigns: { type: "array", items: schemaRef("Campaign") } } },
      PlacementCreate: {
        type: "object",
        required: ["externalRef", "audience", "title", "body", "ctaLabel", "url", "startsAt", "endsAt"],
        properties: {
          externalRef: { type: "string" },
          audience: {
            type: "object",
            required: ["intents"],
            properties: { intents: { type: "array", minItems: 1, items: schemaRef("AudienceIntent"), description: "The same words as push segments; Legiit never widens the audience." } },
          },
          title: { type: "string" },
          body: { type: "string" },
          ctaLabel: { type: "string" },
          url: { type: "string", format: "uri", pattern: "^https://", description: "An https URL on a host Legiit allows; otherwise `422 destination_not_allowed`." },
          startsAt: schemaRef("Timestamp"),
          endsAt: { ...schemaRef("Timestamp"), description: "Required and after `startsAt` (otherwise `422 invalid`); the placement stops by itself at `endsAt`." },
        },
      },
      Surface: { type: "object", required: ["page", "slot"], properties: { page: { type: "string", description: "A URL or page pattern." }, slot: { type: "string" } } },
      PlacementStats: {
        type: "object",
        description: "A statistic Legiit cannot report is `null`, never `0`.",
        properties: {
          impressions: { type: ["integer", "null"], minimum: 0 },
          clicks: { type: ["integer", "null"], minimum: 0 },
          reportedAt: { anyOf: [schemaRef("Timestamp"), { type: "null" }] },
        },
      },
      Placement: {
        type: "object",
        required: ["id", "externalRef", "status", "surfaces", "startsAt", "endsAt"],
        properties: {
          id: { type: "string" },
          externalRef: { type: "string" },
          status: { enum: ["scheduled", "live", "ended", "rejected"] },
          reason: { type: ["string", "null"], description: "Why Legiit's rules or staff rejected the placement; present with `status: \"rejected\"`." },
          surfaces: { type: "array", items: schemaRef("Surface"), description: "Where the placement is shown once it is live." },
          startsAt: schemaRef("Timestamp"),
          endsAt: schemaRef("Timestamp"),
          stats: schemaRef("PlacementStats"),
        },
        allOf: [when({ properties: { status: { const: "rejected" } }, required: ["status"] }, { required: ["reason"], properties: { reason: { type: "string" } } })],
      },
      PlacementEnvelope: { type: "object", required: ["placement"], properties: { placement: schemaRef("Placement") } },
      PlacementList: { type: "object", required: ["placements"], properties: { placements: { type: "array", items: schemaRef("Placement") } } },
    },
  },
} as const;
