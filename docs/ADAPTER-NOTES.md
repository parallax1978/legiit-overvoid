# Adapter notes (working record for OWNER-CONNECTIONS.md and the developer handoff)

Collected while each adapter was built. All provider facts were read in first-party documentation on 2026-12-19;
every adapter cites its sources in its `SOURCES` export and marks undocumented behaviour with `// unconfirmed:`.
The final documents are written from this record.

## Platform restrictions enforced in code

`restrictedCapability()` (src/providers/types.ts) turns each operation's verified restriction into a capability
status that no probe can lift, and the policy engine refuses or blocks the same operations at dispatch:

| Operation | Restriction | Effect |
|---|---|---|
| `tiktok.video.publish` | not allowed: TikTok's Direct Post guidelines list "a utility tool to help upload contents to the account(s) you or your team manages" as not acceptable; unaudited clients post SELF_ONLY | Blocked. Permitted alternative recorded: Upload to inbox, finished by the creator in the app (assisted, never counted as delivered). Not built as an operation. |
| `pinterest.pins.create` | not allowed unattended: Pinterest's Developer Guidelines require that the end user chooses each Pin | Blocked; the adapter also refuses without `payload.chosenBy`. |
| `reddit.*` | unverified: Reddit's current Data API terms and Responsible Builder Policy could not be fetched | Waits for a person to verify the terms; `reddit.comments.reply` sends nothing even then. |

## Per-provider setup (what a person must do)

**YouTube** (Data API v3, Analytics API v2)
- Google Cloud project with both APIs enabled; OAuth client with offline access; scopes youtube.upload, youtube.force-ssl, youtube.readonly, yt-analytics.readonly (per-operation list in `YOUTUBE_SCOPES`).
- The channel owner's express consent is the standing grant (Developer Policies III.I.2).
- An API key stored as `app:youtube` for the signed-out public check; without it uploads stay submitted, never verified.
- Default quota 10,000 units, 100 searches and 100 uploads a day; extensions through the audit form.
- Accept the derived-metrics amendment for same-age and outlier comparisons; keep other channels' data no longer than 30 days.
- Custom-thumbnail permission on the channel. Community posts (pilot) and comment pinning are not available by API.
- Scheduled live streams (`youtube.live.upcoming`, discovery read, no spend): the granted channel's upcoming broadcasts as first-party event records. Needs only youtube.readonly, already in the Google sign-in's YouTube scopes. Read 2026-12-19:
  - https://developers.google.com/youtube/v3/docs/search/list (updated 2026-12-03): GET https://youtube.googleapis.com/youtube/v3/search, part=snippet; `eventType` filters on the livestream status of the videos (none, upcoming, live, completed); `channelId` filters on resources of that channel; `forMine` searches the authenticated user's private videos; paging by `pageToken`/`nextPageToken`; scopes youtube, youtubepartner, youtube.readonly or youtube.force-ssl. The page gives no maxResults range and no quota figure.
  - https://developers.google.com/youtube/v3/revision_history (2013-12-05): type must be `video` when eventType, videoCaption, videoCategoryId, videoDefinition, videoDimension, videoDuration, videoEmbeddable, videoLicense, videoSyndicated or videoType is set.
  - https://developers.google.com/youtube/v3/docs/errors (updated 2026-12-11), search.list: 400 badRequest for video filters without type=video and for forMine=true with channelId, regionCode, publishedAfter, publishedBefore, topicId or video filters; 400 failedPrecondition when the user has no channel for forMine; 403 forbidden when not authorized for forMine. So the read never sends forMine: it names the channel by channelId (the account's external id, else channels.list mine=true) with type=video and eventType=upcoming. The emulator treats eventType as a video filter (it is in the 2013 list), so forMine with eventType is a 400 there.
  - https://developers.google.com/youtube/v3/docs/search: a result's id.videoId is present when it is a video; snippet.liveBroadcastContent is none, upcoming, live or completed.
  - https://developers.google.com/youtube/v3/docs/videos/list: up to 50 ids per request; part may include liveStreamingDetails; the same four scopes.
  - https://developers.google.com/youtube/v3/docs/videos: for video resources snippet.liveBroadcastContent is live, none or upcoming (completed is not returned); liveStreamingDetails is present only for an upcoming, live or completed broadcast; scheduledStartTime is the ISO 8601 time the broadcast is scheduled to begin; an empty or absent scheduledEndTime means it is scheduled to continue indefinitely; actualStartTime and actualEndTime appear once it begins and ends. The read returns a video only while it is upcoming with a valid scheduledStartTime, judged from videos.list, not from the search result.
  - https://developers.google.com/youtube/v3/determine_quota_cost: search.list has its own bucket of 100 calls a day by default (1 per call, each further page another call), the same bucket youtube.search.list uses; videos.list costs 1 unit of the shared 10,000; reset at midnight Pacific Time.
  - Unconfirmed: the maxResults bound (50 is used, as other list methods document); whether a scheduled Premiere is returned by eventType=upcoming (the videos page only says upcoming premieres omit contentDetails.duration). One that is returned upcoming with a scheduled start is listed like any scheduled stream.

**Meta** (Facebook Page, Instagram, Threads; Graph v27.0, Threads v1.0)
- One Meta app set to Live, with the people connecting holding roles on it; the app secret stored as `app:facebook`.
- Instagram and Threads publish through a media container that the adapter polls inline (`*_CONTAINER_POLL`: up to five checks one minute apart). A job therefore holds its run for up to about four minutes; a host with a shorter function limit needs a shorter poll or a two-phase job. Known limitation.
- Instagram captions carry no clickable link.

**LinkedIn** (Community Management API, LinkedIn-Version 202611)
- An app with only the Community Management product, verified by a Page super admin, for a registered organization; Development tier first, Standard tier needs a screencast per use case and test credentials.
- The member needs a Page role (ADMINISTRATOR, CONTENT_ADMIN or DIRECT_SPONSORED_CONTENT_POSTER; statistics need ADMINISTRATOR).
- Access tokens last 60 days; refresh tokens 365 days for approved partners only. The version header must be bumped within its support year.
- Inbound comments are member data that may be kept at most 48 hours (bears on the data-retention choice).

**Bluesky**: an app password per account (external id = handle). One session per call caps session-using calls at 30 per 5 minutes and 300 a day per account.

**TikTok**: Content Posting API with Direct Post, a verified URL prefix for video URLs, scopes video.publish and video.list. The audit is required for any public post and is unlikely for an internal tool.

**Pinterest**: Standard access (video submission), board ids, scopes boards:read/write and pins:read/write. Trial tokens expire after 24 hours; trial Pins are visible only to their creator.

**Reddit**: an OAuth app with read and privatemessages scopes, a review of the current Data API terms for this use, and the app's Reddit account name for the User-Agent.

**GetResponse**: API key in the vault under the account id (unused keys expire after 90 days); sender `fromFieldId`; audience mapping by list or saved search; MAX accounts need the MAX host and their domain. Overvoid never raises the plan or list size: an import that would cross the plan's list size is refused before any call.

**ActiveCampaign**: account API URL and key from Settings → Developer (the URL is per account); sender name, address and reply-to; list ids; the account needs the campaigns feature.

**Gmail** (outreach sending and inbox): Google Cloud project with the Gmail API, OAuth client, Internal audience for a Workspace mailbox; scopes gmail.send (sensitive) and gmail.readonly (restricted: a public app would need verification and a security assessment); a refresh-token flow in the credential layer; SPF and DKIM on the sending domain (plus DMARC and one-click unsubscribe above 5,000 a day); a label for press requests. Whether Overvoid counts as an "external AI agent" under the Workspace AI Tools Addendum (Standard Tier quotas from 2027-02-01) is the owner's call.

**Search and analytics**: Search Console property access; GA4 property read access; Bing Webmaster API key; Clicky site id and key. See the adapters' SOURCES.

**Legiit catalog feed** (`catalog`, contract in docs/contracts/catalog-feed.md, **contract defined by Overvoid, awaiting Legiit implementation**): a read-only feed of Legiit's live services and their sellers (`legiit.catalog.read`, readKind discovery, no spend). It is the first-party record for three things: whether a seller is a verified existing seller (seller-only work goes only to them), which service pages exist (links go only to existing services), and the promote-link programme's query parameter (a seller's own referral code is preserved). It exposes no buyers, orders or revenue. Legiit's developers implement the contract and issue a token scoped `catalog:read`; set `OV_HOST_CATALOG` to their base URL (proposal `https://legiit.com/api/overvoid/catalog/v1`) and store the token for a catalog account. Until then the host is unconfigured, the operation stays unverified (needs review) and the probe reports needs_connection. Each read is GET /programme plus one page of GET /services; the cursor is `{ updatedSince, page, programmeVersion, done }`, a page size is sent only when configured on the source, and malformed records are skipped one by one. The emulator (`catalog.emulator.local`, page size 2) is the reference implementation.

**Overvoid site** (`overvoid_site`, contract in docs/contracts/site-api.md): Overvoid's own marketing pages, served by this app. Point a DNS record for a Legiit-branded host of its own (not the dashboard's host) at the deployment, add it to the deployment's domains, set `OV_SITE_ORIGIN` to its https origin, and store a site account's key (at least 32 characters) through the key form; the account is then bound and granted like any other. Until the origin is set, publishing is refused with the fix and the capability reads `needs_connection`. `OV_HOST_SITE` overrides the API base, which defaults to `OV_PUBLIC_URL`.

**AI answer panel**: an API key per answer engine the owner chooses (OpenAI, Anthropic, Perplexity) and a model per surface in `ai.panel.models` (Dashboard → Accounts, permissions and connections → Setup settings → Answer-panel models). Gemini grounding is excluded by its terms (no caching or learning from grounded results). Anthropic requests send `anthropic-version: 2026-10-21` as the docs' examples show.

## Engine follow-ups recorded by adapter builders

- A non-secret per-account configuration channel in `ProviderContext` (GetResponse X-Domain, per-account ActiveCampaign base URLs).
- `http.ts buildUrl` joins arrays with commas; Google APIs need repeated parameters (worked around in the Gmail adapter).
- `ExecuteInput` carries no action kind; Gmail reads `payload.form`.
- Inbound mail signals (`meta.signal` bounce or unsubscribe request) can drive suppression directly.
- Google OAuth token refresh in the credential layer.
- GA4 backfill through `params.startDate` (the first read covers 7 days).
- Payload contracts per adapter (YouTube media, privacy, tags, thumbnail, synthetic-media and paid-placement declarations; LinkedIn, Bluesky, TikTok, Pinterest fields) are listed in each adapter's header comment.
- Commercial cold email may need a postal address under the rules that apply to the recipient; the build verifies the applicable rules from official sources before outreach is activated.
