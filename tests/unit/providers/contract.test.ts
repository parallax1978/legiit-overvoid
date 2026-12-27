/**
 * Scenario 2: every operation runs through the registry the engine uses, so a network's operations cannot be served
 * by another network's adapter without CI failing (plan section 13).
 *
 * Each provider's own contract test (this folder) drives its adapter against that provider's emulator and reads the
 * emulator's ledger for the documented endpoint. This test covers what those cannot see: the binding. For every
 * operation, looked up by id in `createRegistry(ADAPTERS)` exactly as dispatch, discovery and measurement look it up:
 * - the adapter serving it is the provider the operation names, and its documented endpoint is on one of that
 *   adapter's own hosts (or a host the owner configures);
 * - run with a recording fetch, it makes at least one request, and every request goes to that adapter's own hosts
 *   (or to a public URL the input itself names, such as a page to read or media to upload).
 * Swapping two networks' adapters, or two adapters' code, breaks one of these, and the last test proves it does.
 */
import { describe, expect, it } from "vitest";
import { ADAPTERS, productionBaseUrl } from "../../../src/providers/registry";
import { createRegistry } from "../../../src/engine/deps";
import type { OperationSpec, ProviderAdapter, ProviderContext } from "../../../src/providers/types";

const NOW = new Date("2027-01-04T12:00:00Z");
const LOCAL = ".contract.local";

/** The account id each provider documents for the account an operation acts on. */
const ACCOUNT: Record<string, string> = {
  facebook: "102030405060708",
  instagram: "17841400000000000",
  threads: "26000000000000000",
  linkedin: "urn:li:organization:5515715",
  googleads: "1234567890",
  metaads: "act_1234567890",
  microsoftads: "151000000:180000000",
  linkedinads: "507404993",
  ai_answers: "openai",
  gmail: "me",
  youtube: "UC0000000000000000000000",
  x: "1500000000000000000",
  bluesky: "testbrand.bsky.social",
  matomo: "1",
};

const MEDIA = "https://cdn.example/clip.mp4";
const IMAGE = "https://cdn.example/pin.png";
const BASE_PAYLOAD: Record<string, unknown> = {
  text: "How agencies vet SEO freelancers before they hire",
  title: "Vetting SEO freelancers",
  subject: "Vetting SEO freelancers",
  link: "https://legiit.com/categories/seo",
  destination: "https://legiit.com/categories/seo",
  altText: "A checklist",
  recipients: [{ id: "c1", address: "editor@example.test", name: "Ed" }],
  media: [{ url: MEDIA, kind: "video", mime: "video/mp4", width: 1080, height: 1920, durationSeconds: 30 }],
  videoUrl: MEDIA,
  imageUrl: IMAGE,
  form: "post",
};

const TEXT_ONLY = { media: [], imageUrl: null, videoUrl: null };
const APPROVED = { totalBudgetMinor: 45_000, maxTotalMinor: 50_000, reserveMinor: 5_000, currency: "USD", startsAt: "2027-01-05T00:00:00.000Z", endsAt: "2027-01-19T00:00:00.000Z", sharedBudget: false, portfolioBidding: false, bidding: { strategy: "maximize_clicks", portfolio: false } };
const TARGETING = { intents: ["hire_seo"], languages: ["en"], keywords: ["hire seo freelancer"], expansion: { lookalike: false, broadMatch: false, interestExpansion: false } };
const launch = (platform: string, placements: Record<string, unknown>, creative: Record<string, unknown>, locations: string[]) => ({
  name: "SEO buyers test",
  approved: { ...APPROVED, placements, locations },
  campaign: { platform, objective: "qualified_visits", destination: "https://legiit.com/categories/seo", creative, targeting: { ...TARGETING, locations }, bidding: { strategy: "maximize_clicks", portfolio: false }, budget: { shared: false }, placements },
});

/** What each operation needs beyond the common payload, as the engine supplies it (from the work order and grant). */
const PAYLOAD: Record<string, Record<string, unknown>> = {
  "facebook.page.posts.create": TEXT_ONLY,
  "threads.posts.create": TEXT_ONLY,
  "threads.replies.create": { ...TEXT_ONLY, link: null, destination: null, inReplyTo: "18000000000000000" },
  "blog.posts.update": { liveTarget: { id: "post-1", url: "https://legiit.com/blog/vetting", stateHash: "h1" } },
  "site.pages.update": { liveTarget: { id: "vetting", url: "https://site.example/vetting", stateHash: "h1" }, slug: "vetting" },
  "site.redirects.set": { site: { redirect: { path: "/go/seo", target: "https://legiit.com/categories/seo" } }, liveTarget: { id: "/go/seo", stateHash: "h1" } },
  "discourse.posts.reply": { threadId: "1201", inReplyTo: "3" },
  "youtube.videos.update": { liveTarget: { assetId: "dQw4w9WgXcQ", stateHash: "h1", before: { title: "Old" } } },
  "youtube.comments.reply": { inReplyTo: "UgzComment123", threadId: "UgzComment123" },
  "x.posts.reply": { inReplyTo: "1600000000000000000", conversationId: "1600000000000000000" },
  "facebook.page.comments.reply": { ...TEXT_ONLY, inReplyTo: "102030405060708_999", liveTarget: { id: "102030405060708_999" }, commentId: "102030405060708_999" },
  "instagram.comments.reply": { inReplyTo: "17900000000000000" },
  "linkedin.org.comments.reply": { inReplyTo: "urn:li:comment:(urn:li:activity:7000000000000000000,7000000000000000001)", object: "urn:li:share:7000000000000000000" },
  "bluesky.posts.reply": { inReplyTo: "at://did:plc:otheraccountbbbbbbbbbbb/app.bsky.feed.post/3kabc", inReplyToCid: "bafyreib2rxk3rh6kzwq", rootUri: "at://did:plc:otheraccountbbbbbbbbbbb/app.bsky.feed.post/3kabc", rootCid: "bafyreib2rxk3rh6kzwq" },
  "tiktok.video.publish": { privacyLevel: "PUBLIC_TO_EVERYONE", privacy_level: "PUBLIC_TO_EVERYONE" },
  "pinterest.pins.create": { chosenBy: "staff reviewer", boardId: "549755885175", board_id: "549755885175" },
  "getresponse.newsletters.send": { fromFieldId: "V", campaignId: "Zx", campaignIds: ["Zx"], contactIds: ["c1"] },
  "getresponse.drafts.save": { campaignIds: ["Zx"] },
  "getresponse.contacts.import": { campaignId: "Zx", contacts: [{ email: "buyer@example.test", name: "Buyer" }] },
  "push.campaigns.send": { segmentIds: ["seg-buyers"] },
  "placements.create": { intents: ["hire_seo"], endsAt: "2027-01-19T00:00:00.000Z" },
  "activecampaign.campaigns.send": { fromName: "Legiit", fromEmail: "news@legiit.com", replyTo: "news@legiit.com", listIds: ["1"], listId: "1" },
  "googleads.campaigns.create": launch("google_ads", { network: "search" }, { form: "search_ad", headlines: ["Hire an SEO freelancer", "SEO audits on Legiit", "Compare SEO services"], descriptions: ["Browse SEO services with fixed prices and real reviews.", "Order an SEO audit in minutes and track delivery."] }, ["US", "GB"]),
  "googleads.campaigns.pause": { campaignId: "111", managedCampaignIds: ["111"] },
  "googleads.budgets.reduce": { campaignId: "111", managedCampaignIds: ["111"], newAmountMinor: 500, currency: "USD" },
  "metaads.campaigns.create": { ...launch("meta_ads", { platforms: ["facebook", "instagram"] }, { form: "link_ad", headline: "Hire an SEO freelancer", text: "Browse SEO services with fixed prices and real reviews.", headlines: ["Hire an SEO freelancer"], descriptions: ["Order an SEO audit in minutes."] }, ["US", "CA"]), metaAds: { pageId: "555000111" } },
  "metaads.campaigns.pause": { campaignId: "120200000000000000", managedCampaignIds: ["120200000000000000"] },
  "metaads.budgets.reduce": { campaignId: "120200000000000000", managedCampaignIds: ["120200000000000000"], newAmountMinor: 500, currency: "USD" },
};

/** Read parameters, as discovery, inbound and measurement pass them. */
const PARAMS: Record<string, Record<string, unknown>> = {
  "blog.posts.read": { urls: ["https://legiit.com/blog/vetting"] },
  "*": { query: "seo agency", url: "https://legiit.com/categories/seo", feedUrl: "https://legiit.com/blogs.xml", since: "2027-01-01", until: "2027-01-03", startDate: "2027-01-01", endDate: "2027-01-03" },
  "gsc.searchanalytics.query": { siteUrl: "sc-domain:legiit.com", periodDays: 28, startDate: "2027-01-01", endDate: "2027-01-03" },
  "ai.answers.query": { models: { openai: "gpt-panel-model" }, panel: { version: "p1", questions: [{ id: "q1", text: "Where can an agency hire a vetted SEO freelancer?" }] }, questions: [{ id: "q1", text: "Where can an agency hire a vetted SEO freelancer?" }] },
  "reddit.search.read": { uaUsername: "legiit_team" },
  "reddit.inbox.read": { uaUsername: "legiit_team" },
  "gmail.threads.read": { label: "Overvoid" },
  "bluesky.posts.lookup": { uris: ["at://did:plc:testaccountaaaaaaaaaaaa/app.bsky.feed.post/3kabc"] },
};

/** Delivered objects whose readings measurement asks for, in each provider's own id form. */
const METRIC_IDS: Record<string, string[]> = {
  linkedin: ["urn:li:share:7000000000000000000"],
  bluesky: ["at://did:plc:testaccountaaaaaaaaaaaa/app.bsky.feed.post/3kabc"],
  "*": ["1600000000000000000"],
};

/** Operations that make no fetch request, each with the reason it shows. */
const NO_FETCH: Record<string, RegExp> = {
  // Disabled in code until Reddit's current terms allow it (docs/ADAPTER-NOTES.md).
  "reddit.comments.reply": /Reddit replies are disabled/,
  // Rendered in Chromium through the browser port (src/legiit/render.ts), not with fetch: no browser here.
  "legiit.pages.render": /"renderedAt"/,
  // Asked through the web-search port (src/runtime/web-search.ts; its own test drives the gateway client), not with
  // the adapter's fetch: no search is configured here, and the adapter says so instead of returning nothing.
  "web.search.query": /setup_required: no web search is configured/,
};

function hostsOf(value: unknown, out = new Set<string>()): Set<string> {
  if (typeof value === "string" && /^https?:\/\//.test(value)) {
    try {
      out.add(new URL(value).host);
    } catch {
      /* not a URL */
    }
  } else if (Array.isArray(value)) for (const v of value) hostsOf(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) hostsOf(v, out);
  return out;
}

type Run = { requests: Array<{ method: string; host: string; path: string }>; result: unknown };

async function runThroughRegistry(adapters: ProviderAdapter[], spec: OperationSpec, override: Record<string, unknown> = {}): Promise<Run> {
  const reg = createRegistry(adapters);
  const bound = reg.op(spec.id)!;
  const requests: Run["requests"] = [];
  const fetch = async (input: string | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    requests.push({ method: init?.method ?? "GET", host: u.host, path: u.pathname });
    return new Response(JSON.stringify({ error: { message: "unavailable" } }), { status: 503, headers: { "content-type": "application/json" } });
  };
  const ctx: ProviderContext = { fetch, baseUrl: (k) => `https://${k}${LOCAL}`, credential: async () => "contract-token", now: () => NOW };
  const externalAccountId = ACCOUNT[spec.provider] ?? "ext-account-1";
  let result: unknown;
  try {
    if (!spec.isRead) {
      const payload = { ...BASE_PAYLOAD, ...PAYLOAD[spec.id], ...override };
      result = await bound.adapter.execute(ctx, { operation: spec.id, accountId: "acct-1", externalAccountId, actionKey: "act-contract-1", payload: { ...payload, request: payload } });
    } else if (spec.readKind === "metrics" && bound.adapter.metrics && !(bound.adapter.read && (await readable(bound.adapter, spec)))) {
      result = await bound.adapter.metrics(ctx, { operation: spec.id, accountId: "acct-1", externalAccountId, externalIds: METRIC_IDS[spec.provider] ?? METRIC_IDS["*"]! });
    } else {
      result = await bound.adapter.read!(ctx, { operation: spec.id, accountId: "acct-1", externalAccountId, cursor: {}, params: { ...PARAMS["*"], ...PARAMS[spec.id] } });
    }
  } catch (e) {
    result = { threw: (e as Error).message };
  }
  return { requests, result };
}

/** Whether the adapter's read() serves this operation (some metric reads are served by read(), some by metrics()). */
async function readable(adapter: ProviderAdapter, spec: OperationSpec): Promise<boolean> {
  const ctx: ProviderContext = { fetch: async () => new Response("{}", { status: 503 }), baseUrl: (k) => `https://${k}${LOCAL}`, credential: async () => "t", now: () => NOW };
  try {
    await adapter.read!(ctx, { operation: spec.id, accountId: "a", externalAccountId: ACCOUNT[spec.provider] ?? "x", cursor: {}, params: {} });
    return true;
  } catch (e) {
    return !/unknown (read )?operation/i.test((e as Error).message);
  }
}

/** Every reason an operation's binding is wrong. Empty for a correct registry. */
async function contractViolations(adapters: ProviderAdapter[]): Promise<string[]> {
  const out: string[] = [];
  const reg = createRegistry(adapters);
  for (const a of ADAPTERS)
    for (const spec of a.operations) {
      const bound = reg.op(spec.id);
      if (!bound) {
        out.push(`${spec.id}: not served`);
        continue;
      }
      if (bound.adapter.id !== spec.provider) out.push(`${spec.id}: served by ${bound.adapter.id}, documented for ${spec.provider}`);
      const own = new Set(bound.adapter.hostKeys.map((k) => `${k}${LOCAL}`));
      // The documented endpoint is on one of the serving adapter's own production hosts, where the host is fixed.
      const docHosts = spec.endpoint.url.split(" | ").filter((u) => u.startsWith("https://")).map((u) => new URL(u.replace(/[{}]/g, "")).host);
      const prodHosts = new Set(bound.adapter.hostKeys.flatMap((k) => { try { return [new URL(productionBaseUrl(k, {})).host]; } catch { return []; } }));
      if (prodHosts.size && docHosts.length && !docHosts.some((h) => prodHosts.has(h)) && !["legiit", "blog", "catalog", "web", "rss"].includes(spec.provider))
        out.push(`${spec.id}: documented on ${docHosts.join(", ")}, served from ${[...prodHosts].join(", ")}`);
      const run = await runThroughRegistry(adapters, spec);
      const refused = NO_FETCH[spec.id];
      if (!run.requests.length) {
        if (!(refused && refused.test(JSON.stringify(run.result)))) out.push(`${spec.id}: made no request (${JSON.stringify(run.result).slice(0, 200)})`);
        continue;
      }
      const named = hostsOf([PAYLOAD[spec.id], BASE_PAYLOAD, PARAMS["*"], PARAMS[spec.id]]);
      for (const r of run.requests) if (!own.has(r.host) && !named.has(r.host) && !(spec.provider === "web" || spec.provider === "rss" || spec.provider === "legiit")) out.push(`${spec.id}: request to ${r.host}${r.path}, not one of ${spec.provider}'s hosts`);
    }
  return out;
}

const specOf = (id: string) => ADAPTERS.flatMap((a) => a.operations).find((o) => o.id === id)!;
const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i % 10}`).join(" ");

/**
 * Each network checks the artifact it receives against its own rules before any request: the provider facts recorded
 * with each adapter. The same artifact passes another network's checks, so no network borrows another's rules.
 */
const NETWORK_RULES: Array<{ network: string; op: string; artifact: Record<string, unknown>; refused: RegExp; acceptedBy: string }> = [
  { network: "Bluesky: 300 graphemes", op: "bluesky.posts.create", artifact: { text: words(110), link: null, destination: null }, refused: /post text is \d+ graphemes/, acceptedBy: "threads.posts.create" },
  { network: "Threads: 500 characters", op: "threads.posts.create", artifact: { ...TEXT_ONLY, text: words(180), link: null, destination: null }, refused: /text exceeds 500 characters/, acceptedBy: "facebook.page.posts.create" },
  { network: "Threads: at most 5 links", op: "threads.posts.create", artifact: { ...TEXT_ONLY, text: "a https://a.example b https://b.example c https://c.example d https://d.example e https://e.example f https://f.example", link: null, destination: null }, refused: /more than 5 links/, acceptedBy: "bluesky.posts.create" },
  { network: "Instagram: an image or a video", op: "instagram.media.publish", artifact: { ...TEXT_ONLY, text: "Vetting SEO freelancers", link: null, destination: null }, refused: /needs an image or a video/, acceptedBy: "x.posts.create" },
  { network: "Facebook: a photo post carries no separate link", op: "facebook.page.posts.create", artifact: { media: [{ url: IMAGE, kind: "image", mime: "image/png", width: 1080, height: 1080 }], imageUrl: IMAGE, videoUrl: null }, refused: /photo post cannot carry a separate link/, acceptedBy: "pinterest.pins.create" },
  { network: "Threads: a link card only on a text post", op: "threads.posts.create", artifact: { media: [{ url: IMAGE, kind: "image", mime: "image/png", width: 1080, height: 1080 }], imageUrl: IMAGE, videoUrl: null }, refused: /link_attachment can only be used on TEXT posts/, acceptedBy: "pinterest.pins.create" },
  { network: "Pinterest: an image", op: "pinterest.pins.create", artifact: { ...TEXT_ONLY }, refused: /a Pin needs an image URL/, acceptedBy: "linkedin.org.posts.create" },
  { network: "LinkedIn: an article post needs its source and title", op: "linkedin.org.posts.create", artifact: { ...TEXT_ONLY, article: { source: "https://legiit.com/blog/vetting" } }, refused: /article post needs source \(URL\) and title/, acceptedBy: "x.posts.create" },
  { network: "TikTok: a 2,200-character title", op: "tiktok.video.publish", artifact: { title: words(800), text: words(800) }, refused: /TikTok allows 2,200/, acceptedBy: "gmail.messages.send" },
  { network: "YouTube: a 100-character title", op: "youtube.videos.insert", artifact: { title: words(40) }, refused: /YouTube allows 100/, acceptedBy: "tiktok.video.publish" },
];

describe("scenario 2: every operation is served by its own network's adapter", () => {
  it.each(NETWORK_RULES)("each network checks its artifact by its own rules before any request ($network)", async ({ op, artifact, refused, acceptedBy }) => {
    const own = await runThroughRegistry(ADAPTERS, specOf(op), artifact);
    expect(own.requests).toEqual([]);
    expect(JSON.stringify(own.result)).toMatch(refused);
    expect((own.result as { failure?: { class?: string } }).failure?.class).toBe("content_defect");
    // Another network's checks pass the same artifact: it reaches that network's hosts.
    const other = await runThroughRegistry(ADAPTERS, specOf(acceptedBy), artifact);
    expect(other.requests.length, `${acceptedBy}: ${JSON.stringify(other.result).slice(0, 200)}`).toBeGreaterThan(0);
  });

  it("binds each operation to its provider, on its documented host, and sends only to that provider's hosts", async () => {
    expect(await contractViolations(ADAPTERS)).toEqual([]);
  }, 60_000);

  it("fails when two networks' adapters are swapped, in the registry or in their code", async () => {
    const byId = (id: string) => ADAPTERS.find((a) => a.id === id)!;
    // The registry: X's operations served by the Bluesky adapter and the reverse.
    const x = byId("x");
    const bsky = byId("bluesky");
    const swappedBinding = ADAPTERS.map((a) => (a === x ? { ...bsky, operations: x.operations } : a === bsky ? { ...x, operations: bsky.operations } : a));
    const v1 = await contractViolations(swappedBinding);
    expect(v1.some((m) => m.startsWith("x.posts.create: served by bluesky"))).toBe(true);
    expect(v1.some((m) => m.startsWith("bluesky.posts.create: served by x"))).toBe(true);
    // The code: Threads' adapter id and operations kept, Facebook's code behind them (both are Meta graph APIs).
    const fb = byId("facebook");
    const th = byId("threads");
    const swappedCode = ADAPTERS.map((a) => (a === th ? { ...fb, id: th.id, hostKeys: th.hostKeys, operations: th.operations } : a));
    const v2 = await contractViolations(swappedCode);
    expect(v2.some((m) => m.startsWith("threads.posts.create:"))).toBe(true);
  }, 60_000);
});
