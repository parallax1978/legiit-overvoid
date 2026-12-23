# Legiit Overvoid: requests for Legiit's developers

Written 2026-12-20, updated 2026-12-22. Overvoid is Legiit's internal 24/7 marketing system: a separate app with its
own database and hosting that never changes legiit.com itself. It is deployed on that hosting
(`https://legiit-overvoid.vercel.app`) with no Legiit account connected yet, so nothing in this document claims a
published post or a measured visit. It is designed to run without any of the requests below. Each one removes a
specific limit, and the "without it" column says what Overvoid does meanwhile.

Everything a developer needs is in the handoff zip (`pnpm handoff:zip` writes
`dist/legiit-overvoid-developer-handoff.zip`; its `MANIFEST.txt` lists every file with its SHA-256). The zip carries
no credential, no customer data and no part of Overvoid's own code beyond the contracts and the tag.

## 1. Message to send (Slack or email)

> Hi team. Legiit Overvoid is our new internal marketing system: it finds marketing opportunities, publishes on our
> own channels, measures what works and learns from it, around the clock. It runs on its own hosting and database
> and never changes legiit.com. It is designed to run without your help, but two small interfaces and one tag would
> let it do much more, and it found a few page defects worth fixing whatever you decide about the rest. Everything
> is in the attached zip: a one-page ticket list (two essential items, the rest optional), the defects with their URLs,
> an OpenAPI 3.1 file and example responses for each interface, a JSON Schema for the tag's events, and a
> single-file checker you can run against staging (`node overvoid-contract-check.mjs --help`, Node 18+, no installs,
> GET requests only), and how to undo each change. Please send tokens and keys to me directly through our password manager, never in Slack or
> email. Questions about the contracts are listed in section 5 of the handoff; answer them however suits you and
> we will adapt.

Attach `legiit-overvoid-developer-handoff.zip`.

## 2. What is in the zip

| File | What it is |
|---|---|
| `LEGIIT-OVERVOID-DEVELOPER-HANDOFF.md` | This document |
| `contracts/catalog-feed.md`, `contracts/openapi/catalog-feed.openapi.json`, `contracts/fixtures/catalog/*` | Ticket 1: the read-only catalog feed |
| `contracts/blog-api.md`, `contracts/openapi/blog-api.openapi.json`, `contracts/fixtures/blog/*` | Ticket 2: the blog publishing interface |
| `contracts/placements-api.md`, `contracts/openapi/placements-api.openapi.json`, `contracts/fixtures/placements/*` | Ticket 11: web push and on-site placements (optional) |
| `contracts/schemas/tag-event-v1.schema.json`, `contracts/fixtures/events/*` | Ticket 4: the events the tag sends |
| `contracts/tools/overvoid-contract-check.mjs` | The checker for tickets 1, 2, 4 and 11 |
| `tracking-tag/README.md`, `tracking-tag/overvoid-tag.min.js` | Ticket 4: the tag and its install notes |
| `MANIFEST.txt` | Every file with its size and SHA-256 |

## 3. Tickets, in priority order

Essential means Overvoid has no other first-party way to get the same thing. Optional means Overvoid already has a
fallback and the ticket improves it.

| # | Ticket | Kind | Why Overvoid needs it | Without it | Done when |
|---|---|---|---|---|---|
| 1 | **Read-only catalog feed** (`contracts/catalog-feed.md`): live services and the sellers offering them, incremental by `updatedSince`, plus the affiliate / promote-link format. Token scope `catalog:read` only | Essential | Inventory-aware links (never promote a deactivated service), and verifying that someone is an *existing* seller before any seller-only campaign (Seller Plus, seller advertising) reaches them. Overvoid never recruits new sellers, so it needs Legiit's own answer, not a guess | Links are checked by rendering the page; seller-only campaigns are skipped entirely | `OV_CONTRACT_TOKEN=<token> node overvoid-contract-check.mjs --interface catalog --base https://<host>/api/overvoid/catalog/v1` exits 0 against staging, then production |
| 2 | **Blog publishing interface** (`contracts/blog-api.md`): create a draft, publish, change with `If-Match`, list revisions, roll back, get and find posts. Scopes `blog.posts:read` and `blog.posts:write`, blog collection only | Essential for on-site publishing | New articles on legiit.com/blog, and approved refreshes of existing posts (every change to a published post waits for a human reviewer inside Overvoid first) | Overvoid offers each article as a CMS export (JSON, on the dashboard) for a person to paste in; that is counted as assisted, never as Overvoid's delivery | Checker `--interface blog` exits 0; with `--post-id` it also reads an existing post, its revisions and lookups |
| 3 | **Read access to analytics and Search Console** for one Overvoid service account or user | Permission, no code | Visit and search metrics: qualified visits, visits by destination, new versus returning | Visit metrics read *unknown*, never zero; only decisions that depend on them wait | Overvoid's connection page shows both sources connected and healthy |
| 4 | **Install the Overvoid tag** through Tag Manager (section 4), and list its two cookies in the consent banner | Small change | First-party visits per campaign, split by destination and by new, returning or unknown visitor, honouring consent | Page-path data from existing analytics if granted (ticket 3), otherwise unknown | `node overvoid-contract-check.mjs --interface events --base https://<overvoid host> --origin https://legiit.com` exits 0, and a page view on staging appears on Overvoid's dashboard |
| 5 | **Two DNS records**: one host for Overvoid's marketing pages (for example `go.legiit.com`), one for short links | Optional | Legiit-branded free tools, landing and event pages; short links on a Legiit host | Short links use Overvoid's own project domain; public pages wait for the record | Overvoid's site host answers over https (entered under Accounts → Marketing pages and tools and Accounts → Short links) |
| 6 | **Accept Overvoid's campaign id in the existing sales-source tracking** and expose daily aggregates. Overvoid adds `utm_source=overvoid`, `utm_medium=<channel>`, `utm_campaign=<family>` and `ov_c=<work order id>` to every link, and keeps any parameter already present | Optional | Results beyond visits (sign-ups, first orders) by campaign, aggregated, with no personal data | Tickets 3 and 4 only | A daily aggregate with `ov_c` and counts is readable by Overvoid |
| 7 | **Weekly aggregate search-demand export** from Legiit's own site search | Optional | Real buyer demand by query and category | Search Console and public listening | A weekly file or endpoint with query, count and week |
| 8 | **URL-level page fixes**: the defects found on 2026-12-22 are in section 9 | Optional, but three of them send buyers to the wrong page today | Overvoid finds crawl and markup defects but never changes legiit.com | Link posts prefer server-rendered pages and uploaded images | Overvoid's dashboard lists them under "For Legiit's developers" once it runs; each names the URL and the defect |
| 9 | **The affiliate and promote-link format** (part of ticket 1's `GET /programme`) | Optional | Existing sellers and affiliates sending buyers to existing services keep their own referral parameter | Partner-supplied plain links, never wrapped | Ticket 1's checker reads the programme |
| 10 | **Crawler allowlisting and exclusion from analytics**: Overvoid's crawler identifies itself with the User-Agent `LegiitOvervoid/0.1`, follows robots.txt and crawls gently | Optional | Fewer blocked reads; analytics free of Overvoid's own requests | Overvoid follows robots.txt at a rate with no measurable effect on the site | The User-Agent is allowed and filtered from analytics |
| 11 | **Web push and on-site placements** (`contracts/placements-api.md`): list push segments, send a push campaign, request an on-site placement, read each back. Legiit decides slots and layouts and never shares a subscriber | Optional | Marketing to Legiit's own push subscribers and on-site slots, with the same review and seller rules as every other channel | Not used | Checker `--interface placements` exits 0 |

## 4. The tracking tag (ticket 4)

Serve `tracking-tag/overvoid-tag.min.js` from Legiit's own static hosting and add one Custom HTML tag in Google Tag
Manager on **All Pages**:

```html
<script>
  window.overvoidTagConfig = {
    endpoint: "https://OVERVOID_HOST/api/events"
  };
</script>
<script async src="/PATH/TO/overvoid-tag.min.js"></script>
```

- `OVERVOID_HOST` is `legiit-overvoid.vercel.app`.
- Add `cookieDomain: "legiit.com"` only if a visit moves between legiit.com subdomains.
- Single-page routes: a second Custom HTML tag on a **History Change** trigger with
  `<script>window.overvoid && window.overvoid.pageView();</script>`.
- Pages that run the tag need a `Referrer-Policy` that sends the origin on cross-origin posts (the browser default,
  `strict-origin-when-cross-origin`, works; `no-referrer` and `same-origin` make the events arrive without an origin,
  and Overvoid refuses them).
- Consent: the tag reads `window.overvoidConsent` ("granted" or "denied") if the banner sets it, otherwise Google
  consent mode's `analytics_storage`, otherwise treats consent as unknown and sets no cookie and sends no identifier.
- Cookies, to list as analytics cookies in the banner: `_ov_v` (marks a returning browser, 393 days) and `_ov_s`
  (the current visit, 30 minutes without activity). No IP address, user agent, name, email or account id is sent.
- Full behaviour, events and limits: `tracking-tag/README.md`.

On Overvoid's side, Chris enters under Accounts → Legiit tracking tag each exact origin that runs the tag (for example
`https://legiit.com,https://www.legiit.com,https://legiitleads.com`). Events from any other origin are refused.

The tag runs beside GA4 and Clicky without double counting. Each day of each site is counted from one source only:
the highest-ranked source with evidence that it worked that whole day (by default the tag, then Clicky, then GA4).
The tag's evidence is that it received events from the site that day; GA4's and Clicky's is the period each read
states it covered. The other sources' totals are kept for diagnosis, and no identifier is matched across sources.
If a release stops the tag for part of a day, tell Chris or his staff the start and end times so they can record it
under Results → Tracking outages; otherwise Overvoid cannot know about a failure later in a day the tag already reported.

The checker's events mode stores three test events, labelled robot traffic and left out of visits, and eleven
malformed payloads in quarantine. Run it against staging first.

## 5. Questions about the contracts

These are gaps in Overvoid's own written contracts. Overvoid did not resolve them by guessing; answer each however
suits Legiit's implementation and Overvoid will follow.

1. Errors: the prose sometimes shows `{"error":{"code":"…"}}` without `message`. Is `message` always present?
2. Placements: what error code does a `401` carry, and are `401` and `403` the only auth errors?
3. Placements: what is the exact body of `GET /placements?externalRef=…`? Overvoid assumes `{"placements": [...]}`.
4. Blog: is an `ETag` returned on publish, change and rollback, or only on create and get?
5. Blog: `excerpt`, `categories` and `externalRef` are optional. Should an absent `excerpt` or `externalRef` be
   `null` or left out?
6. Push: are `sentAt` and `stats.reportedAt` `null` before sending, or absent?
7. Catalog: must `terms.url` be https, and can `terms.summary` be empty?
8. Catalog: services are ordered by `updatedAt`, then `id`. Is `id` compared as text or as a number?
9. Idempotency keys are "printable ASCII". Is a space allowed? Overvoid sends `0x21` to `0x7E` only.
10. Responses: is `Content-Type` always `application/json; charset=utf-8`, or may the charset be absent?
11. Placements: which error answers a request with no `Idempotency-Key`, and which a method that is not defined?
12. Tag events: the JSON Schema cannot express the http(s) URL rule, the same-origin rule or the 32 KiB limit. They
    are in the descriptions and enforced by Overvoid's route. Is that enough for Legiit's own validation?
13. The checker sends GET requests only. Writes are covered by the fixtures and Overvoid's own emulator tests. Do
    you want a write-mode checker for staging?

## 6. A security observation, outside this project

While reading public pages for this build, a reviewer saw a public endpoint behind the site header that appears to
expose one advertiser's purchase record and sellers' last-login times to signed-out visitors. Overvoid does not read
or store it. Please check it. The exact request was not recorded; it was reached from the site header on public pages.

## 7. What Overvoid did on legiit.com during the build

- Public pages were read signed out, at a gentle rate, during planning and research: the home page, `/about`,
  `/pricing`, `/categories/seo`, `/llms.txt`, the sitemaps, the forum and `legiitleads.com/plans`.
- During the build, two further signed-out GET requests reached legiit.com: one for `https://legiit.com/sitemap.xml`
  (its children are `profile.xml`, `services.xml`, `jobs.xml`, `categories.xml`, `sub_categories.xml` and
  `blogs.xml`), and one for `https://legiit.com/b`, followed through its redirect by an early browser test before
  that test was switched to a local page. Neither changed anything.
- On 2026-12-22 about a dozen public pages were opened in a real browser, signed out, to check what a buyer sees
  (`/marketplace`, `/command-center`, `/command-center/start`, a few category, course and blog pages, and
  `legiitleads.com`). The first of those checks, before it was corrected, let the pages' own analytics and ad tags
  load, so a small number of that day's page views are ours. Overvoid's own page checks now block every tracker.
- Nothing was posted, submitted or signed into. No production data or admin access was requested. Every test ran
  against local emulators.

## 8. Handback checklist

For each ticket that Legiit takes on:

- [ ] Implemented on staging.
- [ ] The checker exits 0 against staging (commands in section 3).
- [ ] A token with only the scopes named in the contract, sent to Chris through the password manager (never Slack
      or email). Chris enters it in Overvoid's secret store and connects it on Overvoid's dashboard.
- [ ] The base URL, if it differs from the proposal (entered on the integration's own screen under Accounts: Legiit blog, Legiit catalog, Push and on-site messages).
- [ ] The same on production, and the checker exits 0 there.
- [ ] Answers to the section 5 questions that apply.

For the tag: installed on staging, the events check passes, a test page view shows on Overvoid's dashboard, then the
same on production with the consent banner listing `_ov_v` and `_ov_s`.

For analytics and Search Console: read access granted to the account Chris names. No write access is needed.

Once a token is connected, Overvoid's connection page shows the interface as connected. It moves to verified on its
own, the first time a real read or publication is confirmed. Nothing else needs doing on Legiit's side.

## 9. Page defects found on 2026-12-22 (ticket 8)

Each was seen signed out in a browser. Overvoid already avoids the affected addresses; buyers and search engines
do not.

| # | Address | What happens | What it should do |
|---|---|---|---|
| 1 | `https://legiit.com/command-center` | Shows the 404 page. The working page is `/command-center/start` | Redirect (301) to `/command-center/start` |
| 2 | `https://legiit.com/categories/online-businesses-for-sale/lead-generation-sites` | Lists the whole marketplace (4,375 services) instead of this subcategory | Show the subcategory's own services, or an empty state if there are none |
| 3 | An unknown category address, for example `https://legiit.com/categories/web-development` | Lists the whole marketplace under the title "Legiit.com - Think Big", with status 200 | Return 404, or redirect to the nearest real category |
| 4 | `https://legiit.com/marketplace` and the category pages | `og:url` is a relative address, so a shared link may not be attributed to the page | Use the absolute canonical address |
| 5 | `https://legiitleads.com` | Has no canonical link | Add `<link rel="canonical" href="https://legiitleads.com/">` |
| 6 | The blog feed (1,380 posts, 29 MB) | Loads and is well-formed XML, but it is not valid RSS 2.0: the root element is `<posts>`, dates have no time zone, and `<category>` holds nested `<item>` elements. Overvoid reads it as it is | Low priority: a standard RSS 2.0 root and RFC 822 dates would let other readers use it |
| 7 | `https://legiit.com/about` and `https://legiitleads.com/plans` | The Legiit Leads trial is stated as "the first 7 days free" on the first and as "Every Plan Starts With A 14 Day Free Trial" on the second. Overvoid states no trial length for Leads until both agree | One length on both pages (Chris decides which) |

To check a fix: open the address signed out and compare it with the last column. For 1 and 3,
`curl -sI <address>` shows the status and the redirect. For 4 and 5, view the page source.

## 10. How to undo each ticket

| Ticket | To undo it | What Overvoid does then |
|---|---|---|
| 1 Catalog feed, 2 Blog interface, 11 Placements | Revoke the token (or turn the route off). Nothing on legiit.com depends on it | The next read or write is refused, the connection shows as needing attention with the reason, and work that depends on it waits. A post it published stays; `POST /posts/{id}/rollback` returns a changed post to an earlier revision |
| 3 Analytics and Search Console | Remove the account's access in GA4, Clicky or Search Console | Visit metrics read unknown again |
| 4 Tag | Pause or delete the Custom HTML tag (and the History Change tag) in Tag Manager and publish the container; the previous container version can be restored in one step. `_ov_s` ends after 30 minutes and `_ov_v` after 393 days, or delete both | No new events. Days already counted stay |
| 5 DNS records | Remove the records | Short links on that host stop working, so tell Chris first: he sets the short-link host back before the record goes |
| 6 Campaign id, 7 Search-demand export | Stop reading `ov_c`, stop the export | Results beyond visits read unknown |
| 8 Page fixes | Your normal release rollback | Nothing |
| 9 Affiliate format | Part of ticket 1 | Partner links are used as supplied |
| 10 Crawler allowlisting | Remove the rule | It keeps following robots.txt |
