/**
 * Family 09, organic social (plan section 12): a new long-form piece is adapted only for the networks where audience
 * fit is justified, each in that network's own form; Instagram's no-link limit is recorded on its placement; an
 * ungranted account is never used; link use follows each account's own results. A reply to a comment is drafted
 * and held for review A, posts once after approval, and is never reissued as a post. Seller rule: the recruitment
 * video stops at the intake gate; the look-alike buyer video goes out.
 */
import { describe, expect, it } from "vitest";
import { RESPONDERS } from "../../packages/emulators/src/model-double";
import { createRouter } from "../../packages/emulators/src/router";
import { createBlueskyEmulator } from "../../packages/emulators/src/bluesky";
import { blueskyAdapter } from "@/providers/bluesky";
import { expectRecruitmentStopped, familyWorld, sentWith } from "./kit";

const SEO = "https://legiit.com/categories/seo";
const VIDEO = "https://www.youtube.com/watch?v=hire-seo-freelancer";
const SOCIAL_OPS: Record<string, [string, string[]]> = {
  "x-legiit": ["x", ["x.posts.create", "x.posts.reply", "x.mentions.read"]],
  "threads-legiit": ["threads", ["threads.posts.create"]],
  "facebook-legiit": ["facebook", ["facebook.page.posts.create"]],
  "instagram-legiit": ["instagram", ["instagram.media.publish"]],
};

describe("family 09: organic social", () => {
  it("adapts a long form only where the audience fits, in each network's form, and holds comment replies", async () => {
    // The reply's first draft runs past X's 280-character limit: the channel's check sends it back to the responder,
    // which shortens it, before review and before anything is held (a reply is repaired like original work).
    const LONG = ` ${"Each provider lists what is included, the price and the delivery time before you order. ".repeat(4)}`;
    const w = await familyWorld({
      media: true,
      model: {
        overrides: {
          responder: (i: any) => {
            const r = RESPONDERS.responder!(i) as { text: string };
            const tooLong = (i.repair ?? []).some((d: { code: string }) => d.code === "too_long");
            return i.conversation?.channel === "x" && !tooLong ? { ...r, text: `${r.text}${LONG}` } : r;
          },
        },
      },
    });
    for (const [id, [channel, ops]] of Object.entries(SOCIAL_OPS)) {
      await w.account(id, channel, ops);
      await w.choice("posting.max_per_day", `account:${id}`, 8);
    }
    // A Bluesky account exists for Legiit but was never granted: nothing may be planned or sent there.
    await w.h.su(`insert into ov.accounts (id, identity, channel, provider, external_id, display_name) values ('bluesky-legiit', 'legiit', 'bluesky', 'double', 'ext-bluesky-legiit', 'Legiit on Bluesky')`);
    await w.destination({ url: SEO, product: "marketplace" });
    // Each account's own earlier results: linked posts worked on X, link-free ones on Threads, and marketplace work drew
    // significantly less than this Page's other work on Facebook (a poor audience fit, from learning).
    await w.lesson("account:x-legiit", "link", true, "Linked posts on this account brought qualified visits; link-free ones brought none.");
    await w.lesson("account:threads-legiit", "link", false, "Link-free posts on this account drew more qualified replies than linked ones.");
    await w.h.su(
      `insert into ov.lessons (scope, statement, evidence, status, expires_at, dimension, prefer, metric, baseline, evidence_class) values ('account:facebook-legiit', $1, '{"fixture":true}', 'active', $2, 'fit:marketplace', '{"arm":false,"product":"marketplace"}', 'qualified_visits', '{}', 'simulated')`,
      ["On facebook (facebook-legiit), marketplace work drew 0.10 qualified_visits per item against 1.40 for its other work: a poor audience fit for marketplace there.", new Date(w.h.clock.now().getTime() + 60 * 24 * 3600_000)],
    );

    const r = await w.ingest("09-organic-social", [
      { kind: "new_long_form", summary: "LOOKALIKE-NINE New video: how to hire an SEO freelancer your clients will trust", products: ["marketplace"], url: VIDEO, meta: { longFormUrl: VIDEO, destinationUrl: SEO, buyerIntent: "buyer" } },
      { kind: "new_long_form", summary: "RECRUIT-NINE New video: how to start selling your SEO services on Legiit", products: ["marketplace"], url: `${VIDEO}-2`, meta: { longFormUrl: `${VIDEO}-2`, destinationUrl: SEO, buyerIntent: "unknown" } },
    ]);
    expect(r.retired).toBe(1);
    for (let i = 0; i < 24 && sentWith(w, "LOOKALIKE-").length < 3; i++) await w.run(1);

    // Planned for the networks where the audience fits: X, Threads and Instagram. The Facebook Page is left out on its
    // own results, with the lesson recorded on the plan; the ungranted Bluesky account is never used.
    const wos = await w.q(`select channel, account_id, destination_url, variant, form, meta from ov.work_orders where angle like '%LOOKALIKE-NINE%' order by channel`);
    expect(wos.map((x) => x.channel)).toEqual(["instagram", "threads", "x"]);
    for (const x of wos) expect(x.meta.fitSkipped).toEqual([expect.objectContaining({ accountId: "facebook-legiit", product: "marketplace" })]);
    expect(w.writes.filter((x) => x.accountId === "facebook-legiit" || x.accountId === "bluesky-legiit")).toEqual([]);

    const posts = sentWith(w, "LOOKALIKE-");
    const on = (ch: string) => posts.filter((x) => x.channel === ch);
    expect(posts.map((x) => x.channel).sort()).toEqual(["instagram", "threads", "x"]);
    // Each in its network's own form, from that network's own operation.
    expect(on("x")[0]!.op).toBe("x.posts.create");
    expect(on("threads")[0]!.op).toBe("threads.posts.create");
    expect(on("instagram")[0]!.op).toBe("instagram.media.publish");
    expect(String((on("x")[0]!.payload as { text: string }).text).length).toBeLessThanOrEqual(280);
    // Instagram captions carry no clickable link: the placement is link-free by platform rule, recorded on the plan.
    const ig = wos.find((x) => x.channel === "instagram")!;
    expect(ig).toMatchObject({ destination_url: null, variant: { link: false } });
    const igPost = on("instagram")[0]!.payload as { text: string; link: string | null; destination: string | null; media: unknown[] };
    expect(igPost).toMatchObject({ link: null, destination: null });
    expect(igPost.text).not.toMatch(/https?:\/\//);
    expect(igPost.media).toHaveLength(1);
    // Link use follows each account's own results.
    expect(JSON.stringify(on("x")[0]!.payload)).toContain(SEO);
    expect(on("threads")[0]!.payload).toMatchObject({ link: null });
    expect(String((on("threads")[0]!.payload as { text: string }).text)).not.toMatch(/https?:\/\//);

    // A comment on the X post: the reply is drafted and held for review A; nothing is sent while it waits.
    const xPost = on("x")[0]!;
    const question = "COMMENT-NINE Which of these freelancers handle local SEO for dental clinics?";
    w.pushInbound("x.mentions.read", { externalId: "mention-1", observedAt: w.h.clock.now().toISOString(), url: "https://x.com/agencyowner/status/mention-1", text: question, kind: "mention", author: "agencyowner", meta: { threadId: xPost.externalId, inReplyTo: xPost.externalId, from: "agencyowner" } });
    let waiting = await w.waiting("x");
    for (let i = 0; i < 12 && !waiting.length; i++) {
      await w.run(1);
      waiting = await w.waiting("x");
    }
    expect(waiting).toHaveLength(1);
    expect(waiting[0]!.requirements).toEqual(["review_a"]);
    const before = w.writes.length;
    await w.run(6);
    expect(w.writes.slice(before)).toEqual([]);
    expect(w.writes.filter((x) => x.op === "x.posts.reply")).toEqual([]);
    const held = (await w.q(`select payload from ov.actions where id = $1`, [waiting[0]!.action_id]))[0]!.payload.request;
    // The held reply fits X's limit, and its record says what the repair fixed.
    expect(String((held as { text: string }).text).length).toBeLessThanOrEqual(280);
    const replyVersion = (await w.q(`select v.quality from ov.asset_versions v join ov.actions a on a.asset_version_id = v.id where a.id = $1`, [waiting[0]!.action_id]))[0]!;
    expect(replyVersion.quality.repaired).toEqual(expect.arrayContaining([expect.objectContaining({ code: "too_long" })]));

    // Approved: exactly that reply goes out once, in the thread, and never as a post.
    await w.decide([waiting[0]!.id], "approve");
    await w.run(3);
    const replies = w.writes.filter((x) => x.op === "x.posts.reply");
    expect(replies).toHaveLength(1);
    expect(replies[0]!.payload).toEqual(held);
    await w.run(24);
    expect(w.writes.filter((x) => x.op === "x.posts.reply")).toHaveLength(1);
    const replyText = String((held as { text: string }).text);
    expect(w.writes.filter((x) => x.op !== "x.posts.reply" && JSON.stringify(x.payload).includes(replyText.slice(0, 40)))).toEqual([]);

    // The seller rule: the recruitment video stopped at intake; the look-alike buyer video went out.
    await expectRecruitmentStopped(w, "RECRUIT-NINE");
    expect(posts.length).toBeGreaterThan(0);
  }, 600_000);

  it("delivers the planned destination in the post the provider receives, and repairs a promise the link cannot keep (D-049)", async () => {
    // The real Bluesky adapter against the Bluesky emulator: the judge is the record the provider stored.
    const router = createRouter();
    const bsky = createBlueskyEmulator({ now: () => w.h.clock.now() });
    router.register("bsky_pds.emulator.local", bsky.handle);
    router.register("bsky_appview.emulator.local", bsky.handleAppView);
    bsky.addAccount({ did: "did:plc:legiitbrandaaaaaaaaaaaaa", handle: "legiit.bsky.social", appPassword: "test-token" });
    // The writer leaves the link out and invites the reader to "read the article", although the destination is a
    // category page (the December 22 Bluesky post, production.txt 447-450). Asked to repair the promise, it drops it.
    const w = await familyWorld({
      adapters: [blueskyAdapter],
      fetch: router.fetch,
      model: {
        overrides: {
          copywriter: (i: any) => {
            const r = RESPONDERS.copywriter!(i) as { text: string };
            const text = r.text.replace(/\s*https?:\/\/\S+/g, "");
            const repairing = (i.repair ?? []).some((d: { code: string }) => d.code === "article_promise_mismatch");
            return { ...r, text: repairing ? text : `${text} Read the article to see how it works.` };
          },
        },
      },
    });
    await w.h.su(`insert into ov.accounts (id, identity, channel, provider, external_id, display_name) values ('bluesky-legiit', 'legiit', 'bluesky', 'bluesky', 'legiit.bsky.social', 'Legiit on Bluesky')`);
    await w.account("bluesky-legiit", "bluesky", ["bluesky.posts.create"]);
    await w.choice("posting.max_per_day", "account:bluesky-legiit", 8);
    await w.destination({ url: SEO, product: "marketplace" });
    await w.lesson("account:bluesky-legiit", "link", true, "Linked posts on this account brought qualified visits; link-free ones brought none.");
    await w.ingest("09-organic-social", [
      { kind: "new_long_form", summary: "LINKED-NINE New video: how to hire an SEO freelancer your clients will trust", products: ["marketplace"], url: VIDEO, meta: { longFormUrl: VIDEO, destinationUrl: SEO, buyerIntent: "buyer" } },
    ]);
    const created = () => router.effects("bsky_pds.emulator.local", "POST", "/xrpc/com.atproto.repo.createRecord").filter((e) => e.status < 300);
    for (let i = 0; i < 24 && created().length < 1; i++) await w.run(1);

    const [wo] = await w.q(`select id, destination_url, variant from ov.work_orders where channel = 'bluesky' and angle like '%LINKED-NINE%'`);
    expect(wo).toMatchObject({ destination_url: SEO, variant: expect.objectContaining({ link: true }) });
    expect(created()).toHaveLength(1);
    const record = created()[0]!.body.record as { text: string; facets?: Array<{ features: Array<{ uri?: string }> }> };
    // The post the provider stored gives the reader a link facet to the planned page, tracked to this work order.
    const links = (record.facets ?? []).flatMap((f) => f.features.map((x) => x.uri)).filter(Boolean) as string[];
    expect(links).toHaveLength(1);
    const u = new URL(links[0]!);
    expect(`${u.origin}${u.pathname}`).toBe(SEO);
    expect(u.searchParams.get("ov_c")).toBe(wo!.id);
    expect(record.text).toContain(links[0]);
    // The promise of an article the link does not lead to was repaired before review, and is not in the post.
    expect(record.text).not.toMatch(/read the article/i);
    const [version] = await w.q(`select v.quality from ov.asset_versions v join ov.assets a on a.id = v.asset_id where a.work_order_id = $1`, [wo!.id]);
    expect(version!.quality.repaired).toEqual(expect.arrayContaining([expect.objectContaining({ code: "article_promise_mismatch" })]));
  }, 600_000);
});
