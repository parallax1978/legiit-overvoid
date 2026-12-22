/**
 * Correction 1 (D-049): when content promises a destination, what the provider receives gives the reader a working way
 * to reach exactly that destination. Each publishing adapter is run against its own emulator with the request the
 * pipeline builds (the copy as written, then `textWithDestination` and `linkField`, the same helpers produce uses),
 * and the test reads the link from the provider's side: the Bluesky record's link facets, the X post text, the
 * LinkedIn commentary, the Facebook message and link, the Threads container, the Discourse post, the Pin's link,
 * the decoded Gmail message and the GetResponse newsletter's HTML. It then checks `followableLinks`, which produce
 * uses to refuse an asset whose request leaves the destination unreachable, against that provider-side reading.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../../packages/emulators/src/router";
import { createBlueskyEmulator } from "../../../packages/emulators/src/bluesky";
import { createXEmulator } from "../../../packages/emulators/src/x";
import { createLinkedInEmulator } from "../../../packages/emulators/src/linkedin";
import { createFacebookEmulator } from "../../../packages/emulators/src/facebook";
import { createThreadsEmulator } from "../../../packages/emulators/src/threads";
import { createDiscourseEmulator } from "../../../packages/emulators/src/discourse";
import { createPinterestEmulator } from "../../../packages/emulators/src/pinterest";
import { createGmailEmulator } from "../../../packages/emulators/src/gmail";
import { createGetResponseEmulator } from "../../../packages/emulators/src/getresponse";
import { createInstagramEmulator } from "../../../packages/emulators/src/instagram";
import { blueskyAdapter } from "@/providers/bluesky";
import { xAdapter } from "@/providers/x";
import { linkedinAdapter } from "@/providers/linkedin";
import { facebookAdapter } from "@/providers/facebook";
import { threadsAdapter, THREADS_CONTAINER_POLL } from "@/providers/threads";
import { discourseAdapter } from "@/providers/discourse";
import { pinterestAdapter } from "@/providers/pinterest";
import { gmailAdapter } from "@/providers/gmail";
import { getresponseAdapter } from "@/providers/getresponse";
import { instagramAdapter, INSTAGRAM_CONTAINER_POLL } from "@/providers/instagram";
import { followableLinks, isArticleUrl, linkField, linkModeOf, LINK_DELIVERY, promiseDefects, reachDefects, textWithDestination } from "@/providers/link-delivery";
import type { ProviderAdapter, ProviderContext } from "@/providers/types";
import { trackedUrl } from "@/engine/pipeline/produce";

const NOW = new Date("2027-01-04T12:00:00Z");
const BSKY = "did:plc:testaccountaaaaaaaaaaaa";
const X_ME = "1000000001";
const LI_ORG = "1000001";
const LI_ADMIN = "urn:li:person:testadmin01";
const FB_PAGE = "1100000000001";
const TH_ME = "26000000000000001";
const FORUM_ME = "forumteam";
const PIN_USER = "testbrand";
const PIN_BOARD = "900000000000000001";
const GMAIL_ME = "outreach@legiit.example.test";
const IG = "17841400000000001";

const H = {
  pds: "bsky_pds.emulator.local", appview: "bsky_appview.emulator.local", x: "x.emulator.local", li: "linkedin.emulator.local", fb: "graph.emulator.local",
  th: "threads.emulator.local", forum: "discourse.emulator.local", pin: "pinterest.emulator.local", gm: "gmail.emulator.local", gr: "getresponse.emulator.local", ig: "instagram.emulator.local",
};

// The planned destination, tracked exactly as produce tracks it for this work order.
const CATEGORY = "https://legiit.com/categories/seo";
const wo = { id: "wo-link-1", channel: "bluesky", family: "09-organic-social" };
const tracked = (channel: string) => trackedUrl(CATEGORY, { ...wo, channel });

let router: Router;
let ctx: ProviderContext;
let fromId = "";
let listId = "";

beforeEach(() => {
  router = createRouter();
  const now = () => NOW;
  const bsky = createBlueskyEmulator({ now });
  router.register(H.pds, bsky.handle);
  router.register(H.appview, bsky.handleAppView);
  bsky.addAccount({ did: BSKY, handle: "testbrand.bsky.social", appPassword: "abcd-efgh-ijkl-mnop" });
  const x = createXEmulator({ now });
  router.register(H.x, x.handle);
  x.addUser({ id: X_ME, username: "legiit", followers: 5_000 });
  x.userTokens.set("x-user-token", X_ME);
  const li = createLinkedInEmulator({ now });
  router.register(H.li, li.handle);
  li.tokens.set("li-admin-token", LI_ADMIN);
  li.roles.set(`${LI_ADMIN}|urn:li:organization:${LI_ORG}`, "ADMINISTRATOR");
  const fb = createFacebookEmulator({ now });
  router.register(H.fb, fb.handle);
  fb.addPage({ id: FB_PAGE, name: "Test Marketplace", followers: 2_000 });
  fb.pageTokens.set("page-token", FB_PAGE);
  const th = createThreadsEmulator({ now });
  router.register(H.th, th.handle);
  th.addUser({ id: TH_ME, username: "test_marketplace" });
  th.tokens.set("th-token", TH_ME);
  THREADS_CONTAINER_POLL.intervalMs = 0;
  const forum = createDiscourseEmulator({ now });
  router.register(H.forum, forum.handle);
  forum.addCategory({ name: "General", description: "Talk about anything related to online business." });
  forum.users.add(FORUM_ME);
  forum.apiKeys.set("key-forumteam", { username: FORUM_ME, readOnly: false });
  const pin = createPinterestEmulator({ now, tier: "standard" });
  router.register(H.pin, pin.handle);
  pin.tokens.set("pina_made-up-token", PIN_USER);
  pin.addBoard({ id: PIN_BOARD, owner: PIN_USER, name: "SEO hiring tips", privacy: "PUBLIC" });
  const gm = createGmailEmulator({ now });
  router.register(H.gm, gm.handle);
  gm.addMailbox(GMAIL_ME);
  gm.tokens.set("gm-token", GMAIL_ME);
  const gr = createGetResponseEmulator({ now });
  router.register(H.gr, gr.handle);
  gr.apiKeys.set("gr-key", "acct-1");
  listId = gr.addCampaign("Legiit buyers");
  fromId = gr.addFromField("news@example.test", "Legiit");
  gr.addContacts(listId, ["a@example.test", "b@example.test"]);
  const ig = createInstagramEmulator({ now });
  router.register(H.ig, ig.handle);
  ig.addUser({ id: IG, username: "test_marketplace", followers: 3_000 });
  ig.tokens.set("ig-token", IG);
  INSTAGRAM_CONTAINER_POLL.intervalMs = 0;
  const creds: Record<string, string> = {
    "acct-bluesky": "abcd-efgh-ijkl-mnop", "acct-x": "x-user-token", "acct-linkedin": "li-admin-token", "acct-facebook": "page-token", "acct-threads": "th-token",
    "acct-discourse": "key-forumteam", "acct-pinterest": "pina_made-up-token", "acct-gmail": "gm-token", "acct-getresponse": "gr-key", "acct-instagram": "ig-token",
  };
  ctx = { fetch: router.fetch, baseUrl: (k) => `https://${k}.emulator.local`, credential: async (id) => creds[id] ?? null, now };
});

const urls = (s: unknown) => (typeof s === "string" ? s.match(/\bhttps?:\/\/[^\s<>"')\]]+/g) ?? [] : []).map((u) => u.replace(/[.,;:!?]+$/, ""));
const posts = (host: string, path?: string) => router.effects(host, "POST", path).filter((e) => e.status < 300);

/** Each publishing operation: its adapter, the account it acts on, what the engine adds, and what the provider shows. */
interface Case {
  adapter: ProviderAdapter;
  account: string;
  extra?: Record<string, unknown>;
  media?: boolean;
  /** The links a reader can follow in what the provider received, read from the provider's own ledger. */
  shown: () => string[];
}
const CASES: Record<string, Case> = {
  "bluesky.posts.create": {
    adapter: blueskyAdapter, account: "testbrand.bsky.social", extra: { langs: ["en"] },
    shown: () => posts(H.pds, "/xrpc/com.atproto.repo.createRecord").flatMap((e) => (e.body.record.facets ?? []).flatMap((f: any) => f.features.map((x: any) => x.uri))),
  },
  "x.posts.create": { adapter: xAdapter, account: X_ME, shown: () => posts(H.x, "/2/tweets").flatMap((e) => urls(e.body.text)) },
  "linkedin.org.posts.create": {
    adapter: linkedinAdapter, account: LI_ORG,
    // LinkedIn's little text format escapes reserved characters (an underscore included); the post shows them unescaped.
    shown: () => posts(H.li, "/rest/posts").flatMap((e) => [...urls(String(e.body.commentary).replace(/\\([|{}@[\]()<>#\\*_~])/g, "$1")), ...(e.body.content?.article?.source ? [e.body.content.article.source] : [])]),
  },
  "facebook.page.posts.create": {
    adapter: facebookAdapter, account: FB_PAGE,
    shown: () => posts(H.fb, `/${FB_PAGE}/feed`).flatMap((e) => [...urls(e.body.message), ...(e.body.link ? [e.body.link] : [])]),
  },
  "threads.posts.create": {
    adapter: threadsAdapter, account: TH_ME,
    shown: () => posts(H.th, `/${TH_ME}/threads`).flatMap((e) => [...urls(e.body.text), ...(e.body.link_attachment ? [e.body.link_attachment] : [])]),
  },
  "discourse.topics.create": {
    adapter: discourseAdapter, account: FORUM_ME, extra: { title: "How do you brief an SEO freelancer before you hire?" },
    shown: () => posts(H.forum, "/posts.json").flatMap((e) => urls(e.body.raw)),
  },
  "pinterest.pins.create": {
    adapter: pinterestAdapter, account: PIN_USER, media: true,
    extra: { chosenBy: "reviewer-1", boardId: PIN_BOARD, imageUrl: "https://cdn.example.test/pins/seo-checklist.png", title: "SEO hiring checklist", altText: "A checklist" },
    shown: () => posts(H.pin, "/pins").map((e) => e.body.link).filter(Boolean),
  },
  "gmail.messages.send": {
    adapter: gmailAdapter, account: GMAIL_ME, extra: { subject: "Your local SEO guide", recipients: [{ id: "c1", address: "sam@site.example.test", name: "Sam" }], form: "email" },
    shown: () =>
      posts(H.gm).flatMap((e) => {
        const mime = Buffer.from(String(e.body.raw), "base64url").toString("utf8");
        const body = mime.split(/\r?\n\r?\n/).slice(1).join("\n").replace(/\r?\n/g, "");
        return urls(Buffer.from(body, "base64").toString("utf8"));
      }),
  },
  "getresponse.newsletters.send": {
    adapter: getresponseAdapter, account: "acct-1", extra: { subject: "SEO services buyers booked this week", segment: "Legiit buyers", fromFieldId: () => fromId, campaignId: () => listId },
    shown: () =>
      posts(H.gr, "/newsletters").flatMap((e) => [...String(e.body.content?.html ?? "").matchAll(/href="([^"]+)"/g)].map((m) => m[1]!.replace(/&amp;/g, "&"))),
  },
};

/** The request produce builds for this operation, from the copy the writer returned. */
function requestFor(op: string, copy: string, destination: string | null, c: Case) {
  const text = textWithDestination(op, copy, destination);
  const extra = Object.fromEntries(Object.entries(c.extra ?? {}).map(([k, v]) => [k, typeof v === "function" ? (v as () => unknown)() : v]));
  return { ...extra, text, link: linkField(op, destination, !!c.media), destination, ...(op === "pinterest.pins.create" ? { description: text } : {}) };
}

async function send(op: string, request: Record<string, unknown>, c: Case) {
  const provider = op.split(".")[0];
  return c.adapter.execute(ctx, { operation: op, accountId: `acct-${provider}`, externalAccountId: c.account, actionKey: `act-${op}`, payload: request });
}

// The December 22 Bluesky post: it promised more without a link (production.txt 447-450).
const PROMISE = "Outsourcing SEO doesn't mean handing off oversight. Compare SEO services by price, delivery time and reviews before you order.";

describe("D-049: the destination reaches the reader in what each provider receives", () => {
  for (const [op, c] of Object.entries(CASES)) {
    it(`${op}: copy written without the URL still gives the reader the tracked destination`, async () => {
      const destination = tracked(op.split(".")[0]!);
      const request = requestFor(op, PROMISE, destination, c);
      const r = await send(op, request, c);
      expect(r.outcome, JSON.stringify(r)).toBe("submitted");
      const shown = c.shown();
      expect(shown).toContain(destination);
      // The tracked link leads to the planned page itself, with only tracking parameters added.
      const u = new URL(destination);
      expect(`${u.origin}${u.pathname}`).toBe(CATEGORY);
      expect(u.searchParams.get("ov_c")).toBe(wo.id);
      // What produce reads as followable is what the provider showed, so its refusal check judges the real payload.
      expect(followableLinks(op, request)).toContain(destination);
      expect(reachDefects(op, request, destination)).toEqual([]);
      // A link already in the copy is not added twice.
      expect(textWithDestination(op, request.text, destination)).toBe(request.text);
    });
  }

  it("before the correction, the same Bluesky copy reached the provider with no link facet, and the check now refuses that request", async () => {
    const destination = tracked("bluesky");
    const c = CASES["bluesky.posts.create"]!;
    // The old request: the destination stored beside the copy, the copy itself sent unchanged.
    const old = { text: PROMISE, link: destination, destination, langs: ["en"] };
    expect((await send("bluesky.posts.create", old, c)).outcome).toBe("submitted");
    expect(c.shown()).toEqual([]);
    expect(reachDefects("bluesky.posts.create", old, destination)).toEqual([{ code: "destination_unreachable", detail: expect.stringContaining(destination) }]);
  });

  it("Instagram captions carry no clickable link: nothing is added to the caption, and an invitation to click is a defect", async () => {
    const op = "instagram.media.publish";
    expect(linkModeOf(op)).toBe("none");
    const caption = "Compare SEO services by price, delivery time and reviews before you order.";
    expect(textWithDestination(op, caption, tracked("instagram"))).toBe(caption);
    expect(linkField(op, tracked("instagram"), true)).toBeNull();
    const r = await instagramAdapter.execute(ctx, { operation: op, accountId: "acct-instagram", externalAccountId: IG, actionKey: "act-ig", payload: { text: caption, media: [{ url: "https://cdn.example.com/guide.jpg" }] } });
    expect(r.outcome).toBe("submitted");
    expect(router.effects(H.ig, "POST").flatMap((e) => urls(e.body?.caption ?? e.query?.caption))).toEqual([]);
    expect(reachDefects(op, { text: caption }, null)).toEqual([]);
    expect(promiseDefects(op, "Tap the link in bio to read the full guide.", { tracked: null, url: null }).map((d) => d.code)).toEqual(["link_unavailable"]);
    expect(promiseDefects("tiktok.video.publish", "Read the article to see how it works.", { tracked: null, url: null }).map((d) => d.code)).toEqual(["link_unavailable"]);
  });

  it("a link-free placement is never given a link, and copy that promises one is a defect", () => {
    for (const op of ["bluesky.posts.create", "x.posts.create", "linkedin.org.posts.create", "discourse.posts.reply"]) {
      expect(textWithDestination(op, PROMISE, null)).toBe(PROMISE);
      expect(reachDefects(op, { text: PROMISE }, null)).toEqual([]);
      expect(promiseDefects(op, "Click the link below for the details.", { tracked: null, url: null }).map((d) => d.code)).toEqual(["promise_without_link"]);
    }
  });

  it("an invitation to read an article must lead to an article", () => {
    const article = "https://legiit.com/blog/how-to-brief-an-seo-freelancer";
    const start = "https://legiit.com/command-center/start";
    const text = "With Legiit Command Center you can manage the SEO work you buy. Read the article to see how it works.";
    // The December 22 post: "Read the article" with a link to the Command Center sign-up page is refused for repair.
    expect(promiseDefects("bluesky.posts.create", text, { tracked: trackedUrl(start, wo), url: start })).toEqual([
      { code: "article_promise_mismatch", detail: expect.stringContaining(start) },
    ]);
    // The same wording with a link to the article it promises passes.
    expect(promiseDefects("bluesky.posts.create", text, { tracked: trackedUrl(article, wo), url: article })).toEqual([]);
    // Wording that promises no article is not judged by this check.
    expect(promiseDefects("bluesky.posts.create", "See how Command Center works.", { tracked: trackedUrl(start, wo), url: start })).toEqual([]);
    expect(isArticleUrl(article)).toBe(true);
    for (const u of [start, CATEGORY, "https://legiit.com/blog", "https://legiit.com/blog/feed", "https://example.com/blog/post", null]) expect(isArticleUrl(u)).toBe(false);
  });

  it("every publishing operation that carries copy has a link mode, and every mode is exercised here or by a field check", () => {
    const covered = new Set([...Object.keys(CASES), "instagram.media.publish"]);
    for (const [op, mode] of Object.entries(LINK_DELIVERY)) {
      if (covered.has(op)) continue;
      // The rest share an adapter path with a case above (replies, updates) or read a field this module names.
      if (mode === "field") expect(followableLinks(op, { link: "https://a.example/x", destination: "https://a.example/x" })).toEqual(["https://a.example/x"]);
      if (mode === "text") expect(followableLinks(op, { text: "See https://a.example/x", description: "See https://a.example/x", body: "See https://a.example/x", raw: "See https://a.example/x" })).toContain("https://a.example/x");
      if (mode === "none") expect(followableLinks(op, { text: "See https://a.example/x" })).toEqual([]);
    }
  });
});
