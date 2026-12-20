/**
 * Family 10, YouTube, podcasts and video (plan section 12):
 *  - a retention peak becomes a playable vertical clip with captions burned in from the source's transcript;
 *  - new packaging for a video trailing its same-age baseline is held as an exact before-and-after (review B) and
 *    applied only as approved; a further concept follows only when the channel's own reading under the new
 *    packaging still trails, after the change was measured, so the number of concepts follows results;
 *  - visits a clip brings are classed from each visit's own evidence, never by channel;
 *  - a guest pitch for Chris waits for his approval of the exact pitch and named recipients (rule C), and a reply
 *    proposing him still waits for him after a staff reviewer approves it; nothing commits him to attend.
 * Seller rule: the recruitment clip stops at the intake gate; the look-alike buyer clip goes out.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { expectRecruitmentStopped, familyWorld, sentWith, type FamilyWorld } from "./kit";
import { YOUTUBE_OWN, PODCAST_SHOWS } from "../../src/families/sources";
import { ffmpegFromEnv, probe } from "../../src/media/video";
import { writeFileSync } from "node:fs";
import type { DiscoveryItem } from "../../src/providers/types";
import { RESPONDERS } from "../../packages/emulators/src/model-double";

const SEO = "https://legiit.com/categories/seo";
const WATCH = (id: string) => `https://www.youtube.com/watch?v=${id}`;
const SAME_AGE = [1000, 1100, 900, 1050, 980, 1020];
const ffmpeg = ffmpegFromEnv();
const haveFfmpeg = (() => {
  try {
    execFileSync(ffmpeg.ffmpeg, ["-hide_banner", "-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

/** An owned source video (synthetic test footage), recorded with its rights and transcript. */
async function recordSource(w: FamilyWorld, ref: string) {
  const dir = mkdtempSync(join(tmpdir(), "ov-f10-"));
  const file = join(dir, "source.mp4");
  execFileSync(ffmpeg.ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=0x334455:size=1280x720:rate=30:duration=12", "-f", "lavfi", "-i", "sine=frequency=330:duration=12:sample_rate=48000", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", file]);
  const body = readFileSync(file);
  rmSync(dir, { recursive: true, force: true });
  const stored = await w.media.put(body, "video/mp4");
  await w.h.su(`insert into ov.media_sources (external_ref, kind, storage_key, content_type, sha256, rights, transcript) values ($1, 'video', $2, 'video/mp4', $3, $4, $5)`, [
    ref, stored.key, stored.sha256, { holder: "Legiit", basis: "owned", recordedBy: "owner@example.test", recordedAt: "2027-01-03" },
    JSON.stringify([{ start: 2, end: 5, text: "Ask every freelancer for a sample audit" }, { start: 5, end: 8, text: "Then compare what each report found" }]),
  ]);
}

/** The channel's own upload as the channel read reports it (views against the channel's videos at the same age). */
const upload = (id: string, title: string, views: number, meta: Record<string, unknown> = {}): DiscoveryItem => ({
  externalId: id, observedAt: "2027-01-01T00:00:00Z", url: WATCH(id), text: title, kind: "video", metrics: { views }, meta: { sameAgeViews: SAME_AGE, title, ...meta },
});
const readChannel = (w: FamilyWorld, items: DiscoveryItem[]) => w.ingest("10-video-podcasts", YOUTUBE_OWN.toFindings!(items, { id: "youtube.own:yt-legiit", config: {} }, w.h.clock.now()));

async function reviewB(w: FamilyWorld) {
  const rows = await w.q(`select d.id, a.id as action_id, a.payload, a.live_target, array(select r.kind from ov.action_requirements r where r.action_id = a.id and r.state = 'open' order by r.kind) as req from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.state = 'waiting' and a.operation = 'youtube.videos.update'`);
  return new Map(rows.map((r) => [String(r.live_target.url), r]));
}

describe("family 10: YouTube, podcasts and video", () => {
  it.skipIf(!haveFfmpeg && !process.env.OV_REQUIRE_MEDIA_TOOLS)("clips a retention peak, classes its visits from evidence, and holds new packaging that follows the channel's results", async () => {
    const w = await familyWorld({ media: "video" });
    await w.account("yt-legiit", "youtube", ["youtube.videos.insert", "youtube.videos.update"]);
    await w.account("ig-legiit", "instagram", ["instagram.media.publish"]);
    await w.account("ga-legiit", "analytics", ["ga4.sessions.read"]);
    for (const id of ["yt-legiit", "ig-legiit"]) await w.choice("posting.max_per_day", `account:${id}`, 8);
    await w.choice("measurement.evaluate_after_hours", "account:yt-legiit", 24);
    await w.destination({ url: SEO, product: "marketplace" });
    await recordSource(w, "vid-hire");

    // The channel read: a re-watch peak in a buyer video and in a recruitment video; two videos trailing their
    // same-age baseline, each with its live packaging and revision.
    const peak = { retentionNoise: 0.02, retentionPeaks: [{ startSeconds: 2, endSeconds: 8, relative: 1.6, audienceWatchRatio: 0.8 }] };
    w.live.set(WATCH("vid-pricing"), "rev-p1");
    w.live.set(WATCH("vid-links"), "rev-l1");
    await readChannel(w, [
      upload("vid-hire", "LOOKALIKE-TEN How to hire an SEO freelancer: three checks before you pay", 1010, peak),
      upload("vid-recruit", "RECRUIT-TEN How to start selling your SEO services on Legiit and earn as a freelancer", 1030, peak),
      upload("vid-pricing", "Pricing a monthly SEO retainer for agency clients", 120, { thumbnail: "https://i.ytimg.example/p1.jpg", description: "How agencies price SEO work.", tags: ["seo pricing"], stateHash: "rev-p1" }),
      upload("vid-links", "Outsourcing link building for agency clients", 140, { thumbnail: "https://i.ytimg.example/l1.jpg", description: "What to ask before outsourcing links.", tags: ["link building"], stateHash: "rev-l1" }),
    ]);
    for (let i = 0; i < 48 && sentWith(w, "LOOKALIKE-").length < 2; i++) await w.run(1);

    // The peak became a playable vertical clip with captions, on YouTube (a Short) and Instagram (a Reel).
    const clips = sentWith(w, "LOOKALIKE-");
    expect(clips.map((x) => x.op).sort()).toEqual(["instagram.media.publish", "youtube.videos.insert"]);
    for (const clip of clips) {
      const m = (clip.payload as { media: any[] }).media[0];
      expect(m).toMatchObject({ type: "video", origin: "clip", width: 1080, height: 1920, hasAudio: true });
      expect(m.captions.map((c: { text: string }) => c.text)).toEqual(["Ask every freelancer for a sample audit", "Then compare what each report found"]);
      // Playable: the stored file decodes from start to end, at the vertical size, for the clip's length.
      const body = await w.media.get(m.key);
      expect(body).toBeTruthy();
      const dir = mkdtempSync(join(tmpdir(), "ov-f10-clip-"));
      const path = join(dir, "clip.mp4");
      writeFileSync(path, body!);
      const p = await probe(ffmpeg, path);
      expect(p.video).toMatchObject({ width: 1080, height: 1920 });
      expect(p.duration).toBeGreaterThan(5.5);
      execFileSync(ffmpeg.ffmpeg, ["-hide_banner", "-v", "error", "-i", path, "-f", "null", "-"]);
      rmSync(dir, { recursive: true, force: true });
    }
    await expectRecruitmentStopped(w, "RECRUIT-TEN");

    // Visits the Short brings are classed from each visit's own evidence; the channel and the campaign set no class.
    let short = (await w.q(`select a.work_order_id, a.state, a.payload->>'text' as text from ov.actions a where a.operation = 'youtube.videos.insert' and a.state = 'verified'`))[0];
    for (let i = 0; i < 6 && !short; i++) {
      await w.run(1);
      short = (await w.q(`select a.work_order_id, a.state, a.payload->>'text' as text from ov.actions a where a.operation = 'youtube.videos.insert' and a.state = 'verified'`))[0];
    }
    expect(short, JSON.stringify(await w.q(`select state, payload->>'text' as text from ov.actions where operation = 'youtube.videos.insert'`))).toBeTruthy();
    const link = /https:\/\/legiit\.com\S+/.exec(String(short.text))![0];
    expect(new URL(link).searchParams.get("ov_c")).toBe(short.work_order_id);
    const at = w.h.clock.now().toISOString();
    const session = (id: string, meta: Record<string, unknown>): DiscoveryItem => ({ externalId: id, observedAt: at, url: link, text: "", kind: "session", meta: { landingUrl: link, engagementSeconds: 40, pageViews: 2, ...meta } });
    w.pushInbound("ga4.sessions.read", session("yt-new", { consent: "granted", firstPartyId: { seenBefore: false } }));
    w.pushInbound("ga4.sessions.read", session("yt-ret", { consent: "granted", firstPartyId: { seenBefore: true } }));
    w.pushInbound("ga4.sessions.read", session("yt-unk", { consent: "unknown" }));
    let visits: Array<{ event_id: string; visitor_status: string; campaign_id: string }> = [];
    for (let i = 0; i < 12 && visits.length < 3; i++) {
      await w.run(1);
      visits = await w.q(`select event_id, visitor_status, campaign_id from ov.visits where event_id like 'yt-%' order by event_id`);
    }
    expect(visits.map((v) => [v.event_id, v.visitor_status])).toEqual([["yt-new", "new"], ["yt-ret", "returning"], ["yt-unk", "unknown"]]);
    for (const v of visits) expect(v.campaign_id).toBe(short.work_order_id);

    // New packaging for both trailing videos: prepared with its exact before-and-after and held for review B.
    let held = await reviewB(w);
    for (let i = 0; i < 24 && held.size < 2; i++) {
      await w.run(1);
      held = await reviewB(w);
    }
    expect([...held.keys()].sort()).toEqual([WATCH("vid-links"), WATCH("vid-pricing")]);
    const pricing = held.get(WATCH("vid-pricing"))!;
    expect(pricing.req).toEqual(["review_b"]);
    expect(pricing.live_target).toMatchObject({ assetId: "vid-pricing", stateHash: "rev-p1" });
    expect(pricing.payload.before).toMatchObject({ title: "Pricing a monthly SEO retainer for agency clients", thumbnail: "https://i.ytimg.example/p1.jpg" });
    expect(pricing.payload.after.title).toBeTruthy();
    expect(pricing.payload.request.thumbnailUrl).toMatch(/^https:\/\//);
    await w.run(6);
    expect(w.writes.filter((x) => x.op === "youtube.videos.update")).toEqual([]);

    // Approved: exactly the approved change is applied, once per video.
    const approved = new Map([...held.values()].map((x) => [String(x.live_target.url), x.payload.request]));
    await w.decide([...held.values()].map((x) => x.id), "approve");
    await w.run(3);
    const updates = w.writes.filter((x) => x.op === "youtube.videos.update");
    expect(updates).toHaveLength(2);
    for (const u of updates) expect(u.payload).toEqual(approved.get((u.payload as any).liveTarget.url));

    // The next channel read, under the new packaging: the pricing video still trails; the link-building one has
    // caught up with its same-age baseline.
    await readChannel(w, [
      upload("vid-pricing", "Pricing a monthly SEO retainer for agency clients", 160, { stateHash: w.live.get(WATCH("vid-pricing")), title: approved.get(WATCH("vid-pricing"))!.title, thumbnail: approved.get(WATCH("vid-pricing"))!.thumbnailUrl }),
      upload("vid-links", "Outsourcing link building for agency clients", 1005, { stateHash: w.live.get(WATCH("vid-links")) }),
    ]);
    // Nothing more is prepared while the change is still being measured.
    await w.run(12);
    expect((await reviewB(w)).size).toBe(0);
    // Once it has been measured, a second concept for the video that still trails, and none for the one that recovered.
    held = await reviewB(w);
    for (let i = 0; i < 48 && !held.size; i++) {
      await w.run(1);
      held = await reviewB(w);
    }
    expect([...held.keys()]).toEqual([WATCH("vid-pricing")]);
    expect(held.get(WATCH("vid-pricing"))!.live_target.stateHash).toBe(w.live.get(WATCH("vid-pricing")));
    const concepts = await w.q(`select meta->'liveTarget'->>'assetId' as video, count(*)::int n from ov.work_orders where action_kind = 'modify_published' group by 1 order by 1`);
    expect(concepts).toEqual([{ video: "vid-links", n: 1 }, { video: "vid-pricing", n: 2 }]);
  }, 900_000);

  it("holds a guest pitch for Chris's own approval, keeps a reply proposing him waiting after staff approve it, and never commits him", async () => {
    // The drafting model, asked to answer a request for a date, writes a reply that would book him (a test double of a
    // model getting it wrong); every other reply is drafted as usual.
    const w = await familyWorld({ model: { overrides: { responder: (i: any) => (/tuesday/i.test(String(i.classification?.summary ?? "")) ? { text: "Wonderful, Chris will join your podcast on Tuesday the 14th at 3pm.", attachesItem: false, proposesChris: false, acceptsFee: false } : RESPONDERS.responder!(i)) } } });
    await w.account("mail-legiit", "outreach", ["gmail.messages.send", "gmail.inbox.read"]);
    await w.choice("outreach.max_new_per_day", "account:mail-legiit", 5);
    await w.h.su(`insert into ov.settings (key, value) values ('outreach.sender', $1)`, [{ name: "Legiit", postalAddress: "100 Example Avenue, Springfield, IL 62701, USA", replyAddress: null }]);
    await w.fact("legiit.founded", "Chris M. Walker founded Legiit, a marketplace for freelance digital marketing services.");

    // Two shows the source read: one books guests; one lists agency resources without Legiit (a mention pitch).
    const page = (url: string, title: string, text: string, meta: Record<string, unknown>): DiscoveryItem => ({
      externalId: url, observedAt: w.h.clock.now().toISOString(), url, text, kind: "page",
      meta: { title, finalUrl: url, contact: meta.contact, contactType: "email", links: ["https://other.example/"], ...meta },
    });
    const footer = "The Agency Operators Podcast, 200 Example Street, Springfield, IL 62701, USA.";
    const findings = PODCAST_SHOWS.toFindings!([
      page("https://agencyshow.example.com/guests", "The Agency Operators Podcast", `Be a guest on the show. We are now booking guests who hire and manage freelancers for agency clients. ${footer}`, { contact: "bookings@agencyshow.example.com", acceptsGuests: true, guestInvitationExcerpt: "We are now booking guests who hire and manage freelancers for agency clients." }),
      page("https://growthcast.example.com/resources", "Growthcast resources", `Places agencies hire SEO help, from our episodes. ${footer}`, { contact: "hello@growthcast.example.com", isResourceList: true, listExcerpt: "Places agencies hire SEO help" }),
    ], { id: "podcast.shows", config: {} }, w.h.clock.now());
    expect(findings.map((f) => f.kind).sort()).toEqual(["podcast_guest_invitation", "resource_page_omits_legiit"]);
    await w.ingest("10-video-podcasts", findings);

    // The mention pitch goes out on its own; the guest pitch waits for Chris (rule C) and only for him.
    for (let i = 0; i < 12 && !w.writes.some((x) => (x.payload as any).recipients?.[0]?.address === "hello@growthcast.example.com"); i++) await w.run(1);
    const to = (addr: string) => w.writes.filter((x) => x.op === "gmail.messages.send" && (x.payload as any).recipients?.[0]?.address === addr);
    expect(to("hello@growthcast.example.com")).toHaveLength(1);
    let waiting = await w.waiting();
    for (let i = 0; i < 6 && !waiting.length; i++) {
      await w.run(1);
      waiting = await w.waiting();
    }
    expect(waiting.map((x) => x.requirements)).toEqual([["rule_c"]]);
    const pitch = (await w.q(`select payload from ov.actions where id = $1`, [waiting[0]!.action_id]))[0].payload;
    expect(pitch).toMatchObject({ proposesChris: true });
    expect(pitch.pitch).toBe(pitch.text);
    // A staff reviewer has no authority for it; nothing is sent while it waits.
    await expect(w.decide([waiting[0]!.id], "approve", "reviewer")).rejects.toThrow(/no authority/);
    await w.run(6);
    expect(to("bookings@agencyshow.example.com")).toEqual([]);
    expect((await w.waiting()).map((x) => x.requirements)).toEqual([["rule_c"]]);
    // Chris approves the exact pitch with its named recipient: it is sent once, exactly as approved.
    await w.decide([waiting[0]!.id], "approve", "owner");
    await w.run(3);
    expect(to("bookings@agencyshow.example.com")).toHaveLength(1);
    expect(to("bookings@agencyshow.example.com")[0]!.payload).toEqual(pitch.request);

    // The resources show replies asking for Chris as a guest: the drafted reply needs review A and Chris's approval.
    const mention = to("hello@growthcast.example.com")[0]!;
    w.pushInbound("gmail.inbox.read", { externalId: "reply-1", observedAt: w.h.clock.now().toISOString(), url: "", text: "Thanks for this. Would Chris come on our podcast as a guest next month?", kind: "message", meta: { from: "hello@growthcast.example.com", threadId: (mention.payload as any).threadId ?? mention.externalId } });
    let reply = (await w.waiting()).filter((x) => x.kind === "reply");
    for (let i = 0; i < 12 && !reply.length; i++) {
      await w.run(1);
      reply = (await w.waiting()).filter((x) => x.kind === "reply");
    }
    expect(reply.map((x) => x.requirements)).toEqual([["review_a", "rule_c"]]);
    const replyPayload = (await w.q(`select payload from ov.actions where id = $1`, [reply[0]!.action_id]))[0].payload;
    // A staff reviewer approves the reply: review A is satisfied, and it still waits for Chris.
    await w.decide([reply[0]!.id], "approve", "reviewer");
    await w.run(6);
    const sentReplies = () => w.writes.filter((x) => JSON.stringify(x.payload) === JSON.stringify(replyPayload.request));
    expect(sentReplies()).toEqual([]);
    expect((await w.waiting()).filter((x) => x.kind === "reply").map((x) => x.requirements)).toEqual([["rule_c"]]);
    await w.decide([reply[0]!.id], "approve", "owner");
    await w.run(3);
    expect(sentReplies()).toHaveLength(1);

    // Nothing ever commits him: the booking show asks for a date, and a drafted reply that would book him is refused
    // before anyone is asked to approve it, and is never sent.
    const pitchSent = to("bookings@agencyshow.example.com")[0]!;
    w.pushInbound("gmail.inbox.read", { externalId: "reply-2", observedAt: w.h.clock.now().toISOString(), url: "", text: "Lovely, thanks. Can Chris do Tuesday the 14th at 3pm?", kind: "message", meta: { from: "bookings@agencyshow.example.com", threadId: (pitchSent.payload as any).threadId ?? pitchSent.externalId } });
    let booking: Array<{ state: string; state_reason: string | null }> = [];
    for (let i = 0; i < 12 && !booking.length; i++) {
      await w.run(1);
      booking = await w.q(`select a.state, a.state_reason from ov.actions a join ov.work_orders o on o.id = a.work_order_id where a.kind = 'reply' and o.meta->>'inReplyTo' = 'reply-2' and a.state not in ('eligible', 'scheduled', 'dispatching')`);
    }
    expect(booking).toEqual([{ state: "retired", state_reason: expect.stringMatching(/^commits_chris: /) }]);
    expect((await w.waiting()).filter((x) => x.kind === "reply")).toEqual([]);
    expect(w.writes.filter((x) => /Tuesday the 14th/.test(String((x.payload as any).text)))).toEqual([]);
  }, 600_000);
});
