/**
 * Family 19, creators (plan section 12). Candidates are creators whose videos answer buyer questions, each judged on
 * audience overlap, fit, quality and cost together from their own published words and numbers; size is not a
 * component.
 * - A small channel whose audience is Legiit's buyers qualifies and is pitched on its own; a channel of millions whose
 *   audience is not Legiit's buyers is declined with its reasons; a creator who says they take paid work only is not
 *   sent an unpaid request.
 * - The pitch proposes an unpaid mention, offers no payment and asks, in a line written in code, that any mention be
 *   disclosed.
 * - Replies are drafted and held for review A; the unpaid collaboration proceeds through the approved reply.
 * - A quoted fee stops the sequence, holds the neutral acknowledgement and opens a proposal.
 * - Success is the creator's content live with the mention and a disclosure.
 * Seller rule: a channel that teaches people to start freelancing is never pitched; one that teaches buyers how to
 * hire is.
 */
import { describe, expect, it } from "vitest";
import { expectRecruitmentStopped, familyWorld, type FamilyWorld } from "./kit";
import { YOUTUBE_CREATORS } from "../../src/families/sources";
import { CREATOR_DISCLOSURE_REQUEST } from "../../src/engine/pipeline/produce";
import type { DiscoveryItem } from "../../src/providers/types";

const SEND = "gmail.messages.send";
const INBOX = "gmail.inbox.read";
const SENDER = { name: "Legiit", postalAddress: "100 Example Avenue, Springfield, IL 62701, USA", replyAddress: null };

async function until(w: FamilyWorld, hours: number, done: () => Promise<boolean> | boolean) {
  for (let i = 0; i < hours && !(await done()); i++) await w.run(1);
  return done();
}
const to = (w: FamilyWorld, addr: string) => w.writes.filter((x) => x.op === SEND && (x.payload as any).recipients?.[0]?.address === addr);
const thread = (x: { payload: any; externalId: string }) => String(x.payload.request?.threadId ?? x.payload.threadId ?? x.externalId);
const message = (w: FamilyWorld, id: string, from: string, threadId: string, text: string): DiscoveryItem => ({ externalId: id, observedAt: w.h.clock.now().toISOString(), url: `gmail:message/${id}`, text, kind: "message", author: from, meta: { from, threadId, subject: "Re: a mention" } });
const itemFor = async (w: FamilyWorld, addr: string) => (await w.q(`select d.id, d.current_action_id as action_id, a.kind, a.payload from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.state = 'waiting' and a.recipients @> $1::jsonb order by a.created_at`, [JSON.stringify([{ address: addr }])]));
const openReqs = async (w: FamilyWorld, actionId: string) => (await w.q(`select kind from ov.action_requirements where action_id = $1 and state = 'open' order by kind`, [actionId])).map((r) => r.kind);

describe("family 19: creators", () => {
  it("judges creators on overlap, fit, quality and cost, pitches an unpaid disclosed mention on its own, holds replies and fees, and counts disclosed content", async () => {
    const w = await familyWorld();
    await w.account("mail-legiit", "outreach", [SEND, INBOX]);
    await w.choice("outreach.max_new_per_day", "account:mail-legiit", 5);
    await w.choice("outreach.follow_up_max", "account:mail-legiit", 1);
    await w.choice("outreach.follow_up_gap_days", "account:mail-legiit", 4);
    await w.choice("measurement.evaluate_after_hours", "channel:outreach", 48);
    await w.h.su(`insert into ov.settings (key, value) values ('outreach.sender', $1)`, [SENDER]);
    await w.fact("orders.total", "Over one million orders on Legiit since two thousand eighteen.");
    const now = w.h.clock.now().toISOString();

    // Videos as the YouTube search read returns them, with each channel's own description, declared country and
    // recent uploads (the creator's own baseline).
    let n = 0;
    const video = (channel: string, title: string, desc: string, views: number, own: number[], subscribers: number): DiscoveryItem => ({
      externalId: `vid-${++n}`, observedAt: now, url: `https://www.youtube.com/watch?v=vid${n}`, text: title, kind: "video", author: channel,
      metrics: { views, likes: Math.round(views / 25), comments: Math.round(views / 200) },
      meta: { channelId: `UC-${channel.replace(/\W+/g, "")}`, channelTitle: channel, subscribers, channelRecentViews: own, channelDescription: desc, channelCountry: "US", channelUrl: `https://www.youtube.com/@${channel.replace(/\W+/g, "").toLowerCase()}`, sponsored: false },
    });
    const small = video("Small Biz Marketing Lab", "LOOKALIKENINETEEN How to hire an SEO freelancer without getting burned", "I help small business owners and agencies buy marketing that works. Business: hello@smallbizlab.example", 900, [400, 500, 600, 700], 1_800);
    const big = video("TechTown", "I tried hiring an AI to edit my gaming videos", "Tech reviews, gaming setups and gadgets every week. Business: biz@techtown.example", 2_000_000, [900_000, 1_100_000, 1_000_000], 4_200_000);
    const recruit = video("Freelance Start", "RECRUITNINETEEN How to start freelancing and land your first clients", "Helping marketers start freelancing. Business: team@freelancestart.example", 3_000, [1_000, 1_200, 900], 25_000);
    const paidOnly = video("Agency Tips Daily", "How to hire a content writer for your agency", "Agency growth tips. Paid partnerships only. Sponsorships from $2,000 per video. Business: deals@agencytips.example", 5_000, [3_000, 3_500, 4_000], 60_000);
    const local = video("Local SEO Show", "What to pay for local SEO (before you hire anyone)", "Local SEO for small businesses. Business: hi@localseoshow.example", 2_400, [1_500, 1_800, 2_000], 9_000);
    const findings = YOUTUBE_CREATORS.toFindings!([small, big, recruit, paidOnly, local], { id: "youtube.creators", config: {} }, new Date(now));
    expect(findings.map((f) => [f.meta!.contact, f.meta!.overlapTerms, (f.meta as any).eligibility.status])).toEqual([
      ["hello@smallbizlab.example", ["agencies", "small businesses", "SEO"], "eligible"],
      ["biz@techtown.example", [], "eligible"],
      ["team@freelancestart.example", ["marketers"], "eligible"],
      ["deals@agencytips.example", ["agencies"], "eligible"],
      ["hi@localseoshow.example", ["small businesses", "SEO"], "eligible"],
    ]);
    const r = await w.ingest("19-creators", findings);
    expect(r.retired).toBe(1);
    await expectRecruitmentStopped(w, "RECRUITNINETEEN");

    // The small channel and the local show are pitched on their own; the large channel with the wrong audience and the
    // paid-only creator are declined with the judgement that decided it.
    expect(await until(w, 12, () => to(w, "hello@smallbizlab.example").length === 1 && to(w, "hi@localseoshow.example").length === 1)).toBe(true);
    await w.run(4);
    for (const a of ["biz@techtown.example", "deals@agencytips.example", "team@freelancestart.example"]) expect(to(w, a)).toEqual([]);
    const declined = async (who: string) => (await w.q(`select state, decision->>'reason' as reason from ov.opportunities where family = '19-creators' and meta->>'contact' = $1`, [who]))[0];
    expect(await declined("biz@techtown.example")).toMatchObject({ state: "declined", reason: expect.stringMatching(/relevance 0\.2 < 0\.5/) });
    expect(await declined("deals@agencytips.example")).toMatchObject({ state: "declined", reason: expect.stringMatching(/risk 0\.7 > 0\.6/) });

    // The pitch: an unpaid mention, no payment offered, the disclosure asked for in code, and the recipient's lines.
    const pitch = String((to(w, "hello@smallbizlab.example")[0]!.payload as any).text);
    expect(pitch).toContain(CREATOR_DISCLOSURE_REQUEST);
    expect(pitch).toContain("This is a business solicitation from Legiit.");
    expect(pitch).not.toMatch(/\$\s?\d|we('ll| will) pay|paid (partnership|sponsorship)/i);
    const tS = thread(to(w, "hello@smallbizlab.example")[0]!);
    const tL = thread(to(w, "hi@localseoshow.example")[0]!);

    // Replies: the small channel wants to mention Legiit unpaid; the local show quotes a fee.
    w.pushInbound(INBOX, message(w, "c1", "hello@smallbizlab.example", tS, "Happy to mention Legiit in my next video. What would you like me to say?"));
    w.pushInbound(INBOX, message(w, "c2", "hi@localseoshow.example", tL, "My rate for a dedicated mention is $750."));
    expect(await until(w, 6, async () => (await itemFor(w, "hello@smallbizlab.example")).length === 1 && (await itemFor(w, "hi@localseoshow.example")).length === 1)).toBe(true);
    const [answer] = await itemFor(w, "hello@smallbizlab.example");
    expect(answer.kind).toBe("reply");
    expect(await openReqs(w, answer.action_id)).toEqual(["review_a"]);
    const [ack] = await itemFor(w, "hi@localseoshow.example");
    expect(ack.kind).toBe("reply");
    expect(await openReqs(w, ack.action_id)).toEqual(["review_a"]);
    expect(String(ack.payload.text)).toMatch(/reviewing the request/);
    expect(await w.q(`select p.state, v.max_total_minor, v.currency from ov.paid_proposals p join ov.paid_proposal_versions v on v.id = p.current_version_id where p.kind = 'fee'`)).toEqual([{ state: "waiting", max_total_minor: "75000", currency: "USD" }]);
    const seqs = Object.fromEntries((await w.q(`select c.email, s.state from ov.sequences s join ov_contacts.contacts c on c.id = s.contact_id`)).map((x) => [x.email, x.state]));
    expect([seqs["hello@smallbizlab.example"], seqs["hi@localseoshow.example"]]).toEqual(["stopped", "stopped"]);

    // Nothing goes to either creator while the replies wait; follow-ups never go to someone who replied.
    await w.run(24 * 5);
    expect(to(w, "hello@smallbizlab.example")).toHaveLength(1);
    expect(to(w, "hi@localseoshow.example")).toHaveLength(1);

    // The unpaid collaboration proceeds through the approved reply: sent once, as approved, in the thread.
    await w.decide([answer.id], "approve", "reviewer");
    expect(await until(w, 6, () => to(w, "hello@smallbizlab.example").length === 2)).toBe(true);
    await w.run(3);
    const sent = to(w, "hello@smallbizlab.example");
    expect(sent).toHaveLength(2);
    expect((sent[1]!.payload as any).text).toBe(answer.payload.text);
    expect((sent[1]!.payload as any).threadId).toBe(tS);

    // The video goes live with the mention and a disclosure, and the creator says where: success is read from the page.
    const live = "https://www.youtube.com/watch?v=newvid19";
    w.webPage(live, { title: "Hiring an SEO freelancer: my checklist", text: "My checklist for hiring an SEO freelancer. This video is a collaboration with Legiit, where I found my last SEO provider.", links: ["https://legiit.com/categories/seo"] });
    w.pushInbound(INBOX, message(w, "c3", "hello@smallbizlab.example", tS, `It's live: ${live} thanks!`));
    const pitchAction = (await w.q(`select id from ov.actions where kind = 'cold_outreach' and recipients @> '[{"address":"hello@smallbizlab.example"}]'::jsonb`))[0].id;
    const reading = async (metric: string) => (await w.q(`select value from ov.action_metrics where action_id = $1 and metric = $2 order by observed_at desc limit 1`, [pitchAction, metric]))[0]?.value;
    expect(await until(w, 24 * 3, async () => Number(await reading("placement_found")) === 1)).toBe(true);
    expect(Number(await reading("disclosure_found"))).toBe(1);

    // The fee acknowledgement and its proposal still wait; nothing went to the local show.
    expect((await itemFor(w, "hi@localseoshow.example"))[0]?.id).toBe(ack.id);
    expect(to(w, "hi@localseoshow.example")).toHaveLength(1);
    expect((await w.q(`select state from ov.paid_proposals where kind = 'fee'`))[0].state).toBe("waiting");

    const kinds = await w.q(`select kind, count(*)::int n from ov.actions where state = 'verified' group by kind order by kind`);
    expect(kinds).toEqual([{ kind: "cold_outreach", n: 2 }, { kind: "reply", n: 1 }]);
  }, 900_000);
});
