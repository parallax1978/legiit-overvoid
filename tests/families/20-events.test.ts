/**
 * Family 20, events (plan section 12).
 * Invitations come only from verified event records (a verified `event.*` fact; a rumour or a trend finding triggers
 * nothing). Each milestone is due when the `events.milestones` operating choice says and goes at a time inside its
 * window that the audience's own active hours support. The link is the event's own page, used only once its rendered
 * check passes, and each invitation carries a QR code that decodes to the short link for the tracked event URL.
 * Seller rule: an event that recruits sellers is retired at intake; the look-alike buyer event runs.
 * An invitation is never sent as it stood after its record changed: a moved start (or page) retires the unsent
 * invitation and the new record's milestones send the new time once; a renamed event is written again and sent once.
 *
 * Speaking pitches propose Chris, so he approves the exact pitch and its named recipients together (rule C), whatever
 * reviews A and B are: a list can be approved at once, a staff reviewer has no authority for it, an added recipient
 * or a changed pitch voids the approval and the entry returns once, and nothing ever commits him to attend. With
 * reviews A and B switched off, a reply proposing him still waits for him alone while an ordinary reply goes on its
 * own; with A on, a reply proposing him waits for him after a staff reviewer approves it.
 */
import { describe, expect, it } from "vitest";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import { RESPONDERS } from "../../packages/emulators/src/model-double";
import { expectRecruitmentStopped, familyWorld, SHORT_LINK_BASE, type FamilyWorld } from "./kit";
import { EVENT_SPEAKING } from "../../src/families/sources";
import { trackedUrl } from "../../src/engine/pipeline/produce";
import * as write from "../../src/web/dashboard/write";
import type { DiscoveryItem } from "../../src/providers/types";

const HOUR = 3600_000;
const X = "x.posts.create";
const GR = "gr-legiit";
const NEWS = "getresponse.newsletters.send";
const CONTACTS = "getresponse.contacts.read";
const SEND = "gmail.messages.send";
const INBOX = "gmail.inbox.read";
const SENDER = { name: "Legiit", postalAddress: "100 Example Avenue, Springfield, IL 62701, USA", replyAddress: null };
const WEBINAR = "https://legiit.com/webinars/hire-an-seo-freelancer";
const RECRUIT = "https://legiit.com/webinars/start-selling";
const ACTIVE: Array<[number, number]> = [[14, 22]];

async function until(w: FamilyWorld, hours: number, done: () => Promise<boolean> | boolean) {
  for (let i = 0; i < hours && !(await done()); i++) await w.run(1);
  return done();
}
const woOf = (key: string) => /^wo:([0-9a-f-]{36}):/.exec(key)?.[1] ?? null;

describe("family 20: events", () => {
  it("invites from verified event records at evidenced times with a QR for the tracked event page, and ignores rumours and recruitment", async () => {
    const w = await familyWorld({ media: true });
    const owner = await w.session("owner");
    await w.account("x-legiit", "x", [X]);
    await w.account(GR, "email", [NEWS, CONTACTS]);
    await w.h.su(`update ov.accounts set meta = $2 where id = $1`, [GR, { getresponse: { fromFieldId: "from-legiit" } }]);
    for (const id of ["x-legiit", GR]) await w.choice("timing.active_hours_utc", `account:${id}`, ACTIVE);
    await w.choice("posting.max_per_day", "account:x-legiit", 8);
    await w.choice("newsletter.min_days_between_issues", "segment:webinar", 0.25);
    // Milestones for this fixture: announce two days ahead, remind six hours ahead, replay two hours after the start.
    await w.choice("events.milestones", "global", { announce: { offsetHours: -48, windowHours: 12 }, reminder: { offsetHours: -6, windowHours: 5 }, replay: { offsetHours: 2, windowHours: 24 } });
    const now0 = w.h.clock.now();
    await write.grantAccount(w.h.t.db, owner, { accountId: GR, operations: [NEWS, CONTACTS], audiences: [{ id: "webinar", name: "Webinar invitees", lists: ["campaign:webinar"], intents: ["buyers_of_services"], record: null, complete: false }] }, now0);
    w.listMembers(CONTACTS, [
      { id: "k1", email: "agency1@example.test", list: "campaign:webinar", joinedAt: new Date(now0.getTime() - 90 * HOUR).toISOString() },
      { id: "k2", email: "owner2@example.test", list: "campaign:webinar", joinedAt: new Date(now0.getTime() - 80 * HOUR).toISOString() },
    ]);

    // The event page as Legiit renders it (a buyer page whose only seller link is the sitewide navigation), and the
    // recruiting event's page.
    const page = (title: string, offer: string, url: string) => ({ finalUrl: url, redirectChain: [], title, mainOffer: offer, primaryCtas: [{ text: "Register free", href: "#register" }], navLinks: [{ text: "Become a seller", href: "https://legiit.com/register?seller=1" }], inventory: { count: null, empty: null }, soft404: false, loginGated: false, appShellEmpty: false });
    w.rerender(WEBINAR, page("Live: how agencies hire an SEO freelancer", "A free live session on briefing and hiring SEO freelancers", WEBINAR));
    w.rerender(RECRUIT, page("Start selling on Legiit", "Create your first gig and find freelance work", RECRUIT));

    // Verified event records (the facts ledger, or a scheduled stream on the channel), and a rumour that is not one.
    const startsAt = "2027-01-06T17:00:00.000Z";
    const fact = (key: string, status: string, value: Record<string, unknown>) =>
      w.h.su(`insert into ov.facts (key, value, status, sources, verified_at) values ($1, $2, $3, $4, $5)`, [key, value, status, JSON.stringify([{ url: String(value.url), readAt: now0.toISOString() }]), status === "verified" ? now0 : null]);
    await fact("event.webinar-jan", "verified", { title: "LOOKALIKETWENTY Live: how agencies hire an SEO freelancer", startsAt, url: WEBINAR, products: ["marketplace"], audience: "webinar", excerpt: "A free live session for agencies on briefing and hiring SEO freelancers." });
    await fact("event.recruit-jan", "verified", { title: "RECRUITTWENTY Start selling on Legiit: create your first gig and find freelance work", startsAt, url: RECRUIT, products: ["marketplace"] });
    await fact("event.rumour", "unverified", { title: "RUMOURTWENTY Legiit summit next week", startsAt, url: "https://legiit.com/summit" });
    // A trend finding about an event is not an event record either.
    expect(await w.ingest("20-events", [{ kind: "trend", summary: "RUMOURTWENTY People say Legiit is hosting a summit next week", url: "https://social.example/post/1" }])).toEqual({ opportunities: 0, retired: 0 });

    await w.run(1);
    const src = (await w.q(`select id from ov.sources where kind = 'events.verified' and family = '20-events'`))[0];
    expect(src, "the verified-events source exists").toBeTruthy();
    await w.choice("schedule.cadence_seconds", `source:${src.id}`, 3600);
    await w.h.su(`update ov.sources set active = true, next_run_at = $2 where id = $1`, [src.id, w.h.clock.now()]);

    // Run to the end of the replay window.
    const end = new Date("2027-01-07T20:00:00Z").getTime();
    while (w.h.clock.now().getTime() < end) await w.run(1);
    await w.run(2);

    // The recruiting event never got past intake; the rumour made nothing.
    await expectRecruitmentStopped(w, "RECRUITTWENTY");
    expect(await w.q(`select kind from ov.findings where summary like '%RUMOURTWENTY%' and kind like 'event_%'`)).toEqual([]);
    expect(w.writes.filter((x) => /RUMOURTWENTY|summit/i.test(JSON.stringify(x.payload)))).toEqual([]);

    // Each milestone went once on each channel, after it was due, inside its window and the audience's active hours.
    const wos = new Map((await w.q(`select id, destination_url, channel, family, meta from ov.work_orders where family = '20-events'`)).map((r) => [r.id as string, r]));
    const sent = w.writes.filter((x) => (x.op === X || x.op === NEWS) && woOf(x.key) && wos.has(woOf(x.key)!));
    const byMilestone = (op: string) => sent.filter((x) => x.op === op).map((x) => String(wos.get(woOf(x.key)!)!.meta.milestone)).sort();
    expect(byMilestone(X)).toEqual(["announce", "reminder", "replay"]);
    expect(byMilestone(NEWS)).toEqual(["announce", "reminder", "replay"]);
    // The send time chosen for each lies inside the milestone's window and the audience's active hours; the provider
    // call follows within one pulse of this test's scheduler (an hour).
    const sendAt = new Map((await w.q(`select action_key as key, payload->>'sendAt' as at from ov.actions where action_key = any($1)`, [sent.map((x) => x.key)])).map((r) => [r.key as string, new Date(r.at)]));
    for (const x of sent) {
      const m = wos.get(woOf(x.key)!)!.meta;
      const at = sendAt.get(x.key)!;
      expect(at >= new Date(m.dueAt) && at < new Date(m.closesAt), `${m.milestone} scheduled ${at.toISOString()}, window ${m.dueAt} to ${m.closesAt}`).toBe(true);
      expect(at.getUTCHours() >= 14 && at.getUTCHours() < 22, `${m.milestone} scheduled ${at.toISOString()}`).toBe(true);
      expect(new Date(x.at).getTime() - at.getTime()).toBeGreaterThanOrEqual(0);
      expect(new Date(x.at).getTime() - at.getTime()).toBeLessThanOrEqual(HOUR);
    }
    for (const x of sent.filter((s) => s.op === NEWS)) expect((x.payload as any).contactIds).toEqual(["k1", "k2"]);

    // The event page entered the directory and passed its rendered check before anything linked to it; the recruiting
    // page never became a usable destination.
    expect((await w.q(`select status, destination_class from ov.destinations where url = $1`, [WEBINAR]))[0]).toEqual({ status: "healthy", destination_class: "buyer" });
    expect(await w.q(`select 1 from ov.destinations where url = $1 and status = 'healthy' and destination_class in ('buyer', 'neutral')`, [RECRUIT])).toEqual([]);

    // Every invitation that links the event page carries a QR code: it decodes to its short link, whose target is that
    // work order's tracked URL for the verified event page. A link-free arm of an experiment has nothing to encode.
    const carriesLink = (id: string) => sent.some((x) => woOf(x.key) === id && JSON.stringify(x.payload).includes(`${WEBINAR}?`));
    const eventWork = [...wos.values()].filter((r) => r.destination_url === WEBINAR && sent.some((x) => woOf(x.key) === r.id));
    expect(eventWork.length).toBe(6);
    const linked = eventWork.filter((r) => carriesLink(r.id as string));
    expect(linked.length).toBeGreaterThan(0);
    for (const wo of eventWork.filter((r) => !carriesLink(r.id as string))) expect(wo.meta.qrCode).toBeUndefined();
    for (const wo of linked) {
      const qr = wo.meta.qrCode;
      expect(qr?.code, `QR for ${wo.channel} ${wo.meta.milestone}`).toBeTruthy();
      const png = PNG.sync.read((await w.media.get(qr.png.key))!);
      const decoded = jsQR(new Uint8ClampedArray(png.data.buffer, png.data.byteOffset, png.data.byteLength), png.width, png.height);
      expect(decoded?.data).toBe(`${SHORT_LINK_BASE}/r/${qr.code}`);
      const link = (await w.q(`select target_url, work_order_id from ov.links where code = $1`, [qr.code]))[0];
      expect(link).toEqual({ target_url: trackedUrl(WEBINAR, wo), work_order_id: wo.id });
      expect(link.target_url.startsWith(`${WEBINAR}?`)).toBe(true);
    }
  }, 900_000);

  it("never sends an invitation as it stood after its event record changed: a moved start makes a new schedule, a renamed event is written again", async () => {
    const w = await familyWorld();
    await w.account("x-legiit", "x", [X]);
    // Active late in the day, so each invitation is written some hours before its sending time.
    await w.choice("timing.active_hours_utc", "account:x-legiit", [[22, 24], [0, 3]]);
    await w.choice("posting.max_per_day", "account:x-legiit", 8);
    await w.choice("events.milestones", "global", { announce: { offsetHours: -48, windowHours: 12 }, reminder: { offsetHours: -24, windowHours: 12 }, replay: { offsetHours: 2, windowHours: 24 } });
    w.rerender(WEBINAR, { finalUrl: WEBINAR, redirectChain: [], title: "Live: how agencies hire an SEO freelancer", mainOffer: "A free live session on briefing and hiring SEO freelancers", primaryCtas: [{ text: "Register free", href: "#register" }], navLinks: [], inventory: { count: null, empty: null }, soft404: false, loginGated: false, appShellEmpty: false });
    const now0 = w.h.clock.now();
    const record = (value: Record<string, unknown>) =>
      w.h.su(
        `insert into ov.facts (key, value, status, sources, verified_at) values ('event.webinar-jan', $1, 'verified', $2, $3)
         on conflict (key) do update set value = excluded.value, sources = excluded.sources, verified_at = excluded.verified_at`,
        [value, JSON.stringify([{ url: WEBINAR, readAt: w.h.clock.now().toISOString(), valueSince: w.h.clock.now().toISOString() }]), w.h.clock.now()],
      );
    const base = { title: "Live: how agencies hire an SEO freelancer", startsAt: "2027-01-06T17:00:00.000Z", url: WEBINAR, products: ["marketplace"], excerpt: "A free live session for agencies on briefing and hiring SEO freelancers." };
    await record(base);
    expect(now0.toISOString()).toBe("2027-01-04T12:00:00.000Z");
    await w.run(1);
    const src = (await w.q(`select id from ov.sources where kind = 'events.verified' and family = '20-events'`))[0];
    await w.choice("schedule.cadence_seconds", `source:${src.id}`, 3600);
    await w.h.su(`update ov.sources set active = true, next_run_at = $2 where id = $1`, [src.id, w.h.clock.now()]);
    const scheduled = (milestone: string) => w.q(`select a.id, a.payload->>'sendAt' as at from ov.actions a join ov.work_orders o on o.id = a.work_order_id where o.family = '20-events' and o.meta->>'milestone' = $1 and a.state = 'eligible'`, [milestone]);
    const posts = (milestone: string) => w.writes.filter((x) => x.op === X && /Announcement|Reminder/.test(String((x.payload as any).text)) && String((x.payload as any).text).startsWith(milestone === "announce" ? "Announcement" : "Reminder"));

    // The announcement is written for a 17:00 start and waits for the evening; before it goes, the start moves to 19:00.
    expect(await until(w, 10, async () => (await scheduled("announce")).length === 1)).toBe(true);
    const [first] = await scheduled("announce");
    expect(new Date(first.at).getUTCHours()).toBe(22);
    await record({ ...base, startsAt: "2027-01-06T19:00:00.000Z" });
    while (w.h.clock.now() < new Date("2027-01-05T08:00:00Z")) await w.run(1);
    // The old invitation is retired, not sent late; the moved event's own milestones send the new time once.
    expect((await w.q(`select state, state_reason from ov.actions where id = $1`, [first.id]))[0]).toEqual({ state: "retired", state_reason: expect.stringMatching(/^event moved after this copy was written \(event\.webinar-jan: start 2027-01-06T17:00:00\.000Z → 2027-01-06T19:00:00\.000Z\)/) });
    expect(posts("announce")).toHaveLength(1);
    expect(String((posts("announce")[0]!.payload as any).text)).toContain("at 19:00 UTC");
    expect(w.writes.filter((x) => /17:00 UTC/.test(JSON.stringify(x.payload)))).toEqual([]);

    // The reminder is written and waits; the event is then renamed on its page. Same start, same page: the copy is
    // written again from the current record and goes once with the new title.
    expect(await until(w, 20, async () => (await scheduled("reminder")).length === 1)).toBe(true);
    const [rem] = await scheduled("reminder");
    await record({ ...base, startsAt: "2027-01-06T19:00:00.000Z", title: "Live: briefing and hiring an SEO freelancer" });
    while (w.h.clock.now() < new Date("2027-01-06T08:00:00Z")) await w.run(1);
    expect((await w.q(`select state, state_reason from ov.actions where id = $1`, [rem.id]))[0]).toEqual({ state: "voided", state_reason: "fact changed after this copy was written: event.webinar-jan" });
    expect(posts("reminder")).toHaveLength(1);
    expect(String((posts("reminder")[0]!.payload as any).text)).toContain('"Live: briefing and hiring an SEO freelancer"');
    expect(String((posts("reminder")[0]!.payload as any).text)).toContain("at 19:00 UTC");
  }, 900_000);

  it("holds speaking pitches for Chris alone, approved as a list, voided by an added recipient or a changed pitch, and never commits him, with reviews A and B off", async () => {
    // Asked for a date, the drafting model writes a reply that would book him (a double of a model getting it wrong).
    const w = await familyWorld({ model: { overrides: { responder: (i: any) => (/thursday/i.test(String(i.classification?.summary ?? "")) ? { text: "Great, Chris will speak at your summit on Thursday the 14th at 2pm.", attachesItem: false, proposesChris: false, acceptsFee: false } : RESPONDERS.responder!(i)) } } });
    const owner = await w.session("owner");
    await write.setReviewControl(w.h.t.db, owner, "review_a", false, w.h.clock.now());
    await write.setReviewControl(w.h.t.db, owner, "review_b", false, w.h.clock.now());
    await w.account("mail-legiit", "outreach", [SEND, INBOX]);
    await w.choice("outreach.max_new_per_day", "account:mail-legiit", 5);
    await w.choice("outreach.follow_up_max", "account:mail-legiit", 1);
    await w.choice("outreach.follow_up_gap_days", "account:mail-legiit", 1);
    await w.h.su(`insert into ov.settings (key, value) values ('outreach.sender', $1)`, [SENDER]);
    await w.fact("legiit.founded", "Chris M. Walker founded Legiit, a marketplace for freelance digital marketing services.");

    // Three event pages that publicly invite speakers, as the web read returns them.
    const footer = (name: string) => `${name}, 200 Example Street, Springfield, IL 62701, USA.`;
    const page = (url: string, title: string, contact: string, excerpt: string, text: string): DiscoveryItem => ({
      externalId: url, observedAt: w.h.clock.now().toISOString(), url, text, kind: "page",
      meta: { title, finalUrl: url, contact, contactType: "email", links: ["https://other.example/"], acceptsSpeakers: true, speakerInvitationExcerpt: excerpt },
    });
    const A = "speakers@summit-a.example";
    const B = "talks@agencyconf.example";
    const C = "hello@smbgrowth.example";
    const findings = EVENT_SPEAKING.toFindings!([
      page("https://summit-a.example/speak", "Agency Growth Summit", A, "Call for speakers: we are accepting talk proposals from people who hire and manage freelancers for agency clients.", `Agency Growth Summit, a conference for marketing agencies. Call for speakers: we are accepting talk proposals from people who hire and manage freelancers for agency clients. ${footer("Agency Growth Summit")}`),
      page("https://agencyconf.example/cfp", "AgencyConf", B, "Submit a talk on running SEO for clients.", `AgencyConf is a summit for SEO agencies. Submit a talk on running SEO for clients. ${footer("AgencyConf")}`),
      page("https://smbgrowth.example/speakers", "Small Business Growth Live", C, "We are looking for speakers on buying marketing that works.", `Small Business Growth Live is a webinar series for small business owners. We are looking for speakers on buying marketing that works. ${footer("Small Business Growth Live")}`),
    ], { id: "events.speaking", config: {} }, w.h.clock.now());
    expect(findings.map((f) => [f.kind, (f.meta?.eligibility as { status?: string } | undefined)?.status])).toEqual([["speaking_invitation", "eligible"], ["speaking_invitation", "eligible"], ["speaking_invitation", "eligible"]]);
    await w.ingest("20-events", findings);

    const to = (addr: string) => w.writes.filter((x) => x.op === SEND && (x.payload as any).recipients?.some((r: any) => r.address === addr));
    const pitchItems = async () => w.q(`select d.id, d.state, d.request_count, a.id as action_id, a.recipients, a.payload from ov.decision_items d join ov.actions a on a.id = d.current_action_id where a.kind = 'cold_outreach' order by a.recipients->0->>'address' collate "C"`);
    expect(await until(w, 12, async () => (await w.waiting()).length === 3)).toBe(true);
    // Each waits for Chris and only for him, though reviews A and B are off.
    expect((await w.waiting()).map((x) => x.requirements)).toEqual([["rule_c"], ["rule_c"], ["rule_c"]]);
    const items = await pitchItems();
    expect(items.map((r) => r.recipients.map((x: any) => x.address))).toEqual([[C], [A], [B]]);
    for (const r of items) expect(r.payload).toMatchObject({ proposesChris: true, pitch: r.payload.text });
    // A staff reviewer has no authority for it; nothing goes while it waits.
    await expect(w.decide([items[0]!.id], "approve", "reviewer")).rejects.toThrow(/no authority/);
    await w.run(4);
    expect([...to(A), ...to(B), ...to(C)]).toEqual([]);

    // Chris approves the list at once. Before anything goes, one pitch gains a recipient and another is changed: those
    // two approvals are void and each entry returns once; the third goes once exactly as approved.
    const [itemC, itemA, itemB] = items as [any, any, any];
    await w.decide([itemA.id, itemB.id, itemC.id], "approve", "owner");
    // The organiser's programme lead is listed on the same page, so the same basis makes that address eligible too.
    const COLLEAGUE = "programme@summit-a.example";
    await w.h.su(`insert into ov_contacts.contacts (email, name, organization, source, country, eligibility) select $2, null, organization, source, country, eligibility from ov_contacts.contacts where lower(email) = $1`, [A, COLLEAGUE]);
    await w.h.su(`update ov.actions set recipients = recipients || $2::jsonb where id = $1`, [itemA.action_id, JSON.stringify([{ id: COLLEAGUE, address: COLLEAGUE }])]);
    const changed = `${itemB.payload.text}\n\nChris will also cover pricing.`;
    await w.h.su(`update ov.actions set payload = jsonb_set(jsonb_set(jsonb_set(payload, '{pitch}', to_jsonb($2::text)), '{text}', to_jsonb($2::text)), '{request,text}', to_jsonb($2::text)) where id = $1`, [itemB.action_id, changed]);
    await w.run(3);
    expect(to(C)).toHaveLength(1);
    expect(to(C)[0]!.payload).toEqual(itemC.payload.request);
    expect(to(A)).toEqual([]);
    expect(to(B)).toEqual([]);
    const back = Object.fromEntries((await pitchItems()).filter((r) => r.state === "waiting").map((r) => [r.recipients[0].address, r.request_count]));
    expect(back).toEqual({ [A]: 2, [B]: 2 });
    expect((await w.waiting()).map((x) => x.requirements)).toEqual([["rule_c"], ["rule_c"]]);
    // Approved again as they now stand, each goes once: to both named recipients, and with the changed pitch.
    await w.decide([itemA.id, itemB.id], "approve", "owner");
    expect(await until(w, 4, () => to(A).length === 1 && to(B).length === 1)).toBe(true);
    expect((to(A)[0]!.payload as any).recipients.map((r: any) => r.address)).toEqual([A, COLLEAGUE]);
    expect((to(B)[0]!.payload as any).text).toBe(changed);

    // A follow-up to a non-responder keeps the approved pitch and recipients: covered by that approval, it goes on its
    // own and nothing is asked again.
    expect(await until(w, 30, () => to(C).length === 2)).toBe(true);
    const follow = (await w.q(`select payload from ov.actions where kind = 'follow_up' and recipients @> $1::jsonb`, [JSON.stringify([{ address: C }])]))[0];
    expect(follow.payload.pitch).toBe(itemC.payload.pitch);
    expect((await w.waiting()).filter((x) => x.kind === "follow_up")).toEqual([]);

    // With review A off: an ordinary reply goes on its own; a reply proposing him waits for him alone, and a staff
    // reviewer cannot release it.
    const thread = (x: { payload: any; externalId: string }) => String(x.payload.request?.threadId ?? x.payload.threadId ?? x.externalId);
    const message = (id: string, from: string, threadOf: { payload: any; externalId: string }, text: string): DiscoveryItem => ({ externalId: id, observedAt: w.h.clock.now().toISOString(), url: `gmail:message/${id}`, text, kind: "message", author: from, meta: { from, threadId: thread(threadOf), subject: "Re: speaking" } });
    const replies = () => w.writes.filter((x) => x.op === SEND && (x.payload as any).inReplyTo && (x.payload as any).form !== "follow_up");
    w.pushInbound(INBOX, message("r-b", B, to(B)[0]!, "Thanks, we have received the proposal and will come back to you next week."));
    expect(await until(w, 8, () => replies().some((x) => (x.payload as any).recipients?.[0]?.address === B))).toBe(true);
    w.pushInbound(INBOX, message("r-c", C, to(C)[0]!, "Thanks! Would Chris also join our closing panel?"));
    let held = (await w.waiting()).filter((x) => x.kind === "reply");
    for (let i = 0; i < 8 && !held.length; i++) {
      await w.run(1);
      held = (await w.waiting()).filter((x) => x.kind === "reply");
    }
    expect(held.map((x) => x.requirements)).toEqual([["rule_c"]]);
    await expect(w.decide([held[0]!.id], "approve", "reviewer")).rejects.toThrow(/no authority/);
    await w.run(3);
    expect(replies().filter((x) => (x.payload as any).recipients?.[0]?.address === C)).toEqual([]);
    await w.decide([held[0]!.id], "approve", "owner");
    expect(await until(w, 4, () => replies().filter((x) => (x.payload as any).recipients?.[0]?.address === C).length === 1)).toBe(true);

    // Nothing commits him: asked for a date, a drafted reply that would book him is refused before anyone is asked.
    w.pushInbound(INBOX, message("r-a", A, to(A)[0]!, "Lovely. Can Chris speak on Thursday the 14th at 2pm?"));
    let booking: Array<{ state: string; state_reason: string | null }> = [];
    for (let i = 0; i < 10 && !booking.length; i++) {
      await w.run(1);
      booking = await w.q(`select a.state, a.state_reason from ov.actions a join ov.work_orders o on o.id = a.work_order_id where a.kind = 'reply' and o.meta->>'inReplyTo' = 'r-a' and a.state not in ('eligible', 'scheduled', 'dispatching')`);
    }
    expect(booking).toEqual([{ state: "retired", state_reason: expect.stringMatching(/^commits_chris: /) }]);
    expect(w.writes.filter((x) => /Thursday the 14th/.test(String((x.payload as any).text)))).toEqual([]);

    // Review A back on: a reply proposing him needs a reviewer and Chris; the reviewer's approval leaves it waiting
    // for him.
    await write.setReviewControl(w.h.t.db, owner, "review_a", true, w.h.clock.now());
    w.pushInbound(INBOX, message("r-c2", C, to(C)[0]!, "One more: would Chris speak on our keynote stage as well?"));
    held = [];
    for (let i = 0; i < 8 && !held.length; i++) {
      await w.run(1);
      held = (await w.waiting()).filter((x) => x.kind === "reply");
    }
    expect(held.map((x) => x.requirements)).toEqual([["review_a", "rule_c"]]);
    const second = (await w.q(`select payload from ov.actions where id = $1`, [held[0]!.action_id]))[0].payload;
    await w.decide([held[0]!.id], "approve", "reviewer");
    await w.run(3);
    const sentSecond = () => w.writes.filter((x) => JSON.stringify(x.payload) === JSON.stringify(second.request));
    expect(sentSecond()).toEqual([]);
    expect((await w.waiting()).filter((x) => x.kind === "reply").map((x) => x.requirements)).toEqual([["rule_c"]]);
    await w.decide([held[0]!.id], "approve", "owner");
    expect(await until(w, 4, () => sentSecond().length === 1)).toBe(true);
    // Review B was never touched by any of this, and no message proposing him went without his approval.
    expect((await w.q(`select control, enabled from ov.review_controls order by control`))).toEqual([{ control: "review_a", enabled: true }, { control: "review_b", enabled: false }, { control: "review_o", enabled: false }]);
  }, 900_000);
});
