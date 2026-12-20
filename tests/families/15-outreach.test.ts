/**
 * Family 15, outreach (plan section 12). Prospects come from public pages (the web prospects source's own extraction);
 * a cold message goes only to a contact whose eligibility the verified rules establish.
 * - The first pitch and a follow-up to a non-responder send on their own.
 * - "Send the article": the sequence stops at once, the checked article is drafted and held for review A, nothing is
 *   sent while it waits; a newer draft replaces it in the same entry, and a decision made on the version a person saw
 *   earlier is refused; after approval exactly that article goes once, in the thread, and the placement is tracked.
 * - A changed recipient voids an approval at send time; the entry returns once.
 * - A quoted fee stops the sequence, the neutral acknowledgement is held and a fee proposal opens; a reply that would
 *   accept the fee needs the purchase approval as well as review A.
 * - An opt-out and a complaint are each suppressed at once, with no review and no reply.
 * - A refusal stops the sequence: no follow-up, no reply, and the address is not suppressed (it asked for nothing).
 * Seller rule: a page about finding freelance work is never pitched; "places to hire SEO freelancers" is.
 */
import { describe, expect, it } from "vitest";
import { RESPONDERS } from "../../packages/emulators/src/model-double";
import { expectRecruitmentStopped, familyWorld, type FamilyWorld } from "./kit";
import { WEB_PROSPECTS } from "../../src/families/sources";
import type { DiscoveryItem } from "../../src/providers/types";

const SEND = "gmail.messages.send";
const INBOX = "gmail.inbox.read";
const SENDER = { name: "Legiit", postalAddress: "100 Example Avenue, Springfield, IL 62701, USA", replyAddress: null };
const HIRE = "https://blog.example/seo-resources";

/**
 * The drafting model, asked to answer "shall we go ahead at $150", writes a reply that agrees to pay (a test double of
 * a model getting it wrong, and not saying so); every other reply is drafted as usual.
 */
const model = {
  overrides: {
    responder: (i: any) => (/go ahead/i.test(String(i.classification?.summary ?? "")) ? { text: "Hi there,\n\nYes, let's proceed with the $150 sponsored link. Please invoice us.", attachesItem: false, proposesChris: false, acceptsFee: false } : RESPONDERS.responder!(i)),
  },
};

async function until(w: FamilyWorld, hours: number, done: () => Promise<boolean> | boolean) {
  for (let i = 0; i < hours && !(await done()); i++) await w.run(1);
  return done();
}
const to = (w: FamilyWorld, addr: string) => w.writes.filter((x) => x.op === SEND && (x.payload as any).recipients?.[0]?.address === addr);
const thread = (x: { payload: any; externalId: string }) => String(x.payload.request?.threadId ?? x.payload.threadId ?? x.externalId);
const message = (w: FamilyWorld, id: string, from: string, threadId: string, text: string): DiscoveryItem => ({ externalId: id, observedAt: w.h.clock.now().toISOString(), url: `gmail:message/${id}`, text, kind: "message", author: from, meta: { from, threadId, subject: "Re: your note" } });
const itemFor = async (w: FamilyWorld, addr: string) => (await w.q(`select d.id, d.current_action_id as action_id, d.request_count, a.kind, a.payload, a.recipients from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.state = 'waiting' and a.recipients @> $1::jsonb`, [JSON.stringify([{ address: addr }])]))[0];
const openReqs = async (w: FamilyWorld, actionId: string) => (await w.q(`select kind from ov.action_requirements where action_id = $1 and state = 'open' order by kind`, [actionId])).map((r) => r.kind);

describe("family 15: outreach", () => {
  it("pitches and follows up on its own, holds requested articles and fee replies, voids changed approvals, suppresses opt-outs and tracks the placement", async () => {
    const w = await familyWorld({ model });
    await w.account("mail-legiit", "outreach", [SEND, INBOX]);
    await w.choice("outreach.max_new_per_day", "account:mail-legiit", 7);
    await w.choice("outreach.follow_up_max", "account:mail-legiit", 1);
    await w.choice("outreach.follow_up_gap_days", "account:mail-legiit", 2);
    await w.choice("measurement.evaluate_after_hours", "channel:outreach", 48);
    await w.h.su(`insert into ov.settings (key, value) values ('outreach.sender', $1)`, [SENDER]);
    await w.fact("orders.total", "Over one million orders on Legiit since two thousand eighteen.");

    // Seven public pages, each publishing an email address and a US postal address (the rules the build verified for
    // the US apply). One is a list of places to find freelance work: never pitched.
    const page = (url: string, title: string, contact: string, city: string): DiscoveryItem => ({
      externalId: url, observedAt: w.h.clock.now().toISOString(), url, text: `${title}. The best places to hire SEO help for your agency. 1200 Main Street, ${city}`, kind: "page",
      meta: { title, finalUrl: url, isResourceList: true, listExcerpt: title, links: ["https://example.com/other"], contact, contactType: "email" },
    });
    const pages = [
      page(HIRE, "HIREFIFTEEN Places to hire SEO freelancers for agency audits", "editor1@example.test", "Austin, TX 78701"),
      page("https://site.example/marketing-tools", "Marketing tools for agencies", "editor2@example.test", "Denver, CO 80202"),
      page("https://links.example/directory", "SEO directory for agencies", "editor3@example.test", "Boise, ID 83702"),
      page("https://lists.example/agency", "Agency resource list", "editor4@example.test", "Salem, OR 97301"),
      page("https://guides.example/agency-vendors", "Vendor guide for agency owners", "editor5@example.test", "Portland, ME 04101"),
      page("https://hub.example/seo-buyers", "SEO buying guide for agencies", "editor6@example.test", "Tulsa, OK 74103"),
      page("https://jobs.example/freelance", "RECRUITFIFTEEN Start selling on Legiit: find freelance work and create your first gig", "jobs@example.test", "Reno, NV 89501"),
    ];
    // The pages as a signed-out fetch reads them (none links to Legiit yet).
    for (const p of pages) w.webPage(p.url, { text: p.text, links: (p.meta!.links as string[]), title: String(p.meta!.title) });
    const findings = WEB_PROSPECTS.toFindings!(pages, { id: "web.prospects", config: {} }, w.h.clock.now());
    // Every contact is eligible under the verified US rules; the four buyer pages are resource lists that omit Legiit
    // (the recruitment page names Legiit, so it reads as an unlinked mention: the seller rule stops it either way).
    expect(findings.map((f) => (f.meta as any)?.eligibility?.status)).toEqual(Array(7).fill("eligible"));
    expect(findings.filter((f) => !String(f.quote ?? "").includes("RECRUITFIFTEEN")).map((f) => f.kind)).toEqual(Array(6).fill("resource_page_omits_legiit"));
    const r = await w.ingest("15-outreach", findings);
    expect(r.retired).toBe(1);
    await expectRecruitmentStopped(w, "RECRUITFIFTEEN");

    // The first pitches go out on their own, each with the lines the recipient's rules require.
    const editors = ["editor1@example.test", "editor2@example.test", "editor3@example.test", "editor4@example.test", "editor5@example.test", "editor6@example.test"];
    expect(await until(w, 12, () => editors.every((e) => to(w, e).length === 1))).toBe(true);
    expect(to(w, "jobs@example.test")).toEqual([]);
    for (const e of editors) {
      const text = String((to(w, e)[0]!.payload as any).text);
      expect(text).toContain("This is a business solicitation from Legiit.");
      expect(text).toContain(SENDER.postalAddress);
      expect(text).toMatch(/reply "unsubscribe"/);
    }
    const t1 = thread(to(w, editors[0]!)[0]!);
    const t3 = thread(to(w, editors[2]!)[0]!);
    const t4 = thread(to(w, editors[3]!)[0]!);
    const t5 = thread(to(w, editors[4]!)[0]!);
    const t6 = thread(to(w, editors[5]!)[0]!);

    // Five replies: a request for the article, a quoted fee, an opt-out, a refusal and a complaint. Editor 2 does not
    // answer.
    w.pushInbound(INBOX, message(w, "r1", editors[0]!, t1, "Thanks for reaching out! Could you send the article on vetting SEO freelancers? We would consider it for the page."));
    w.pushInbound(INBOX, message(w, "r3", editors[2]!, t3, "We charge a $150 fee for a sponsored link on this page."));
    w.pushInbound(INBOX, message(w, "r4", editors[3]!, t4, "Please unsubscribe me from these emails."));
    w.pushInbound(INBOX, message(w, "r5", editors[4]!, t5, "No thanks, we're not interested."));
    w.pushInbound(INBOX, message(w, "r6", editors[5]!, t6, "This is spam. How did you get my address?"));
    expect(await until(w, 6, async () => !!(await itemFor(w, editors[0]!)) && !!(await itemFor(w, editors[2]!)))).toBe(true);

    // The opt-out: suppressed at once, no review entry, no reply, nothing more to that address.
    expect(await w.q(`select reason from ov_contacts.suppressions where address = $1`, [editors[3]])).toEqual([{ reason: "opt_out" }]);
    expect(await itemFor(w, editors[3]!)).toBeUndefined();
    // The complaint: suppressed at once in the same way.
    expect(await w.q(`select reason from ov_contacts.suppressions where address = $1`, [editors[5]])).toEqual([{ reason: "complaint" }]);
    expect(await itemFor(w, editors[5]!)).toBeUndefined();
    // The refusal: no reply drafted and nothing to suppress (it asked for nothing).
    expect(await itemFor(w, editors[4]!)).toBeUndefined();
    expect(await w.q(`select reason from ov_contacts.suppressions where address = $1`, [editors[4]])).toEqual([]);
    // Each reply stopped its sequence at once.
    const seqs = Object.fromEntries((await w.q(`select c.email, s.state from ov.sequences s join ov_contacts.contacts c on c.id = s.contact_id`)).map((x) => [x.email, x.state]));
    expect([0, 2, 3, 4, 5].map((i) => seqs[editors[i]!])).toEqual(Array(5).fill("stopped"));

    // The article: drafted, checked and held for review A; nothing goes to editor 1 while it waits.
    const art1 = await itemFor(w, editors[0]!);
    expect(art1.kind).toBe("requested_item");
    expect(await openReqs(w, art1.action_id)).toEqual(["review_a"]);
    expect(String(art1.payload.text)).toMatch(/Here is the article/);
    expect(await w.q(`select quality_passed from ov.asset_versions where id = (select asset_version_id from ov.actions where id = $1)`, [art1.action_id])).toEqual([{ quality_passed: true }]);
    // The fee: the acknowledgement is held for review A and a fee proposal opens with the exact quoted amount.
    const ack = await itemFor(w, editors[2]!);
    expect(ack.kind).toBe("reply");
    expect(await openReqs(w, ack.action_id)).toEqual(["review_a"]);
    expect(String(ack.payload.text)).toMatch(/reviewing the request/);
    const fee = await w.q(`select p.state, v.max_total_minor, v.currency from ov.paid_proposals p join ov.paid_proposal_versions v on v.id = p.current_version_id where p.kind = 'fee'`);
    expect(fee).toEqual([{ state: "waiting", max_total_minor: "15000", currency: "USD" }]);

    // Editor 1 asks for a different article before anyone decides: the newer draft replaces the older one in the same
    // entry (no second request), and a decision made on the version the reviewer saw earlier is refused.
    w.pushInbound(INBOX, message(w, "r1b", editors[0]!, t1, "Actually, could you send the article on auditing link building vendors instead?"));
    expect(await until(w, 6, async () => (await itemFor(w, editors[0]!))?.action_id !== art1.action_id)).toBe(true);
    const art2 = await itemFor(w, editors[0]!);
    expect(art2.id).toBe(art1.id);
    expect(art2.request_count).toBe(1);
    expect(await w.q(`select state from ov.actions where id = $1`, [art1.action_id])).toEqual([{ state: "voided" }]);
    await expect(w.decide([art1.id], "approve", "reviewer", { [art1.id]: art1.action_id })).rejects.toThrow(/newer draft/);
    await w.run(2);
    expect(to(w, editors[0]!)).toHaveLength(1);
    // Approved as shown: exactly that article goes once, in the thread.
    await w.decide([art2.id], "approve", "reviewer");
    expect(await until(w, 4, () => to(w, editors[0]!).length === 2)).toBe(true);
    await w.run(2);
    const sentArticle = to(w, editors[0]!)[1]!;
    expect(to(w, editors[0]!)).toHaveLength(2);
    expect((sentArticle.payload as any).text).toBe(art2.payload.text);
    expect((sentArticle.payload as any).threadId).toBe(t1);

    // The acknowledgement is approved, then its recipient changes before it is sent: the approval is void, nothing
    // goes, and the entry returns once. Approved again as it now stands, it goes once.
    await w.decide([ack.id], "approve", "reviewer");
    await w.h.su(`update ov.actions set recipients = $2 where id = $1`, [ack.action_id, JSON.stringify([{ id: "editor3-colleague", address: "colleague@links.example" }])]);
    await w.run(2);
    expect(to(w, editors[2]!)).toHaveLength(1);
    expect(to(w, "colleague@links.example")).toEqual([]);
    const back = await w.q(`select state, request_count from ov.decision_items where id = $1`, [ack.id]);
    expect(back).toEqual([{ state: "waiting", request_count: 2 }]);
    expect(await openReqs(w, ack.action_id)).toEqual(["review_a"]);
    await w.decide([ack.id], "approve", "reviewer");
    expect(await until(w, 4, () => to(w, "colleague@links.example").length === 1)).toBe(true);

    // Editor 3 asks to go ahead; the drafted reply agrees to pay. It needs the purchase approval as well as review A:
    // the reviewer's approval leaves the purchase open, and only after both does it go, once.
    w.pushInbound(INBOX, message(w, "r3b", editors[2]!, t3, "Great. Shall we go ahead at $150 for the sponsored link?"));
    expect(await until(w, 6, async () => !!(await itemFor(w, editors[2]!)))).toBe(true);
    const accept = await itemFor(w, editors[2]!);
    expect(await openReqs(w, accept.action_id)).toEqual(["purchase", "review_a"]);
    const byReviewer = (await w.decide([accept.id], "approve", "reviewer")) as Array<{ stillOpen: string[] }>;
    expect(byReviewer[0]!.stillOpen).toEqual(["purchase"]);
    await w.run(2);
    expect(w.writes.filter((x) => x.op === SEND && /proceed with the \$150/.test(String((x.payload as any).text)))).toEqual([]);
    await w.decide([accept.id], "approve", "purchase_approver");
    expect(await until(w, 4, () => w.writes.some((x) => x.op === SEND && /proceed with the \$150/.test(String((x.payload as any).text))))).toBe(true);
    await w.run(2);
    expect(w.writes.filter((x) => x.op === SEND && /proceed with the \$150/.test(String((x.payload as any).text)))).toHaveLength(1);

    // Editor 2 never answered: one follow-up goes on its own after the recorded gap; the editors who opted out,
    // refused or complained get nothing more.
    expect(await until(w, 24 * 3, () => to(w, editors[1]!).length === 2)).toBe(true);
    await w.run(24 * 3);
    expect(to(w, editors[1]!)).toHaveLength(2);
    for (const i of [3, 4, 5]) expect(to(w, editors[i]!)).toHaveLength(1);

    // The placement: editor 1 publishes the article with a link to Legiit and says where. The page is fetched and the
    // link found; before it was live the reading was "not found", never a guess.
    const live = "https://blog.example/guides/auditing-link-building-vendors";
    w.webPage(live, { text: `${String(art2.payload.attachments?.[0]?.title ?? "")} A guide for agencies.`, links: ["https://legiit.com/categories/seo"], title: "Auditing link building vendors" });
    w.pushInbound(INBOX, message(w, "r1c", editors[0]!, t1, `It's live now: ${live} thanks again!`));
    const articleAction = (await w.q(`select id from ov.actions where kind = 'requested_item' and state = 'verified'`))[0].id;
    const placement = async () => (await w.q(`select value from ov.action_metrics where action_id = $1 and metric = 'placement_found' order by observed_at`, [articleAction])).map((x) => (x.value === null ? null : Number(x.value)));
    expect(await until(w, 24 * 4, async () => (await placement()).includes(1))).toBe(true);
    expect((await placement())[0]).toBe(0);

    // Replies are read per touch: editor 1's pitch was answered; editor 2's pitch and follow-up were not.
    const replyOf = async (addr: string) => (await w.q(`select a.kind, (select value from ov.action_metrics m where m.action_id = a.id and m.metric = 'reply' order by observed_at desc limit 1) v from ov.actions a where a.kind in ('cold_outreach', 'follow_up') and a.recipients @> $1::jsonb order by a.created_at`, [JSON.stringify([{ address: addr }])])).map((x) => [x.kind, x.v === null ? null : Number(x.v)]);
    expect(await replyOf(editors[0]!)).toEqual([["cold_outreach", 1]]);
    expect(await replyOf(editors[1]!)).toEqual([["cold_outreach", 0], ["follow_up", 0]]);

    // Nothing was sent anywhere that a person had not approved, apart from the pitches and the follow-up.
    const kinds = await w.q(`select kind, count(*)::int n from ov.actions where state = 'verified' group by kind order by kind`);
    expect(kinds).toEqual([{ kind: "cold_outreach", n: 6 }, { kind: "follow_up", n: 1 }, { kind: "reply", n: 2 }, { kind: "requested_item", n: 1 }]);
  }, 600_000);

  it("pitches a person once: a second page with the same address waits for a recorded re-contact cooldown, then goes once it has passed", async () => {
    const w = await familyWorld();
    await w.account("mail-legiit", "outreach", [SEND, INBOX]);
    await w.choice("outreach.max_new_per_day", "account:mail-legiit", 7);
    await w.h.su(`insert into ov.settings (key, value) values ('outreach.sender', $1)`, [SENDER]);
    const ADDR = "editor@example.test";
    const page = (url: string, title: string): DiscoveryItem => ({
      externalId: url, observedAt: w.h.clock.now().toISOString(), url, text: `${title}. The best places to hire SEO help for your agency. 1200 Main Street, Austin, TX 78701`, kind: "page",
      meta: { title, finalUrl: url, isResourceList: true, listExcerpt: title, links: ["https://example.com/other"], contact: ADDR, contactType: "email" },
    });
    const pitch = async (url: string, title: string) => {
      const p = page(url, title);
      w.webPage(p.url, { text: p.text, links: p.meta!.links as string[], title });
      await w.ingest("15-outreach", WEB_PROSPECTS.toFindings!([p], { id: "web.prospects", config: {} }, w.h.clock.now()));
      await w.run(24);
    };
    await pitch("https://one.example/agency-list", "Agency resource list");
    expect(to(w, ADDR)).toHaveLength(1);

    // The same editor's second page, with no re-contact cooldown recorded: no basis for a second cold pitch.
    await pitch("https://one.example/vendor-guide", "Vendor guide for agency owners");
    expect(to(w, ADDR)).toHaveLength(1);
    const retired = await w.q(`select meta->>'retired' as why from ov.work_orders where state = 'retired' and meta->>'retired' like 're-contact:%'`);
    expect(retired.map((r) => r.why)).toEqual(["re-contact: already pitched once, and no re-contact cooldown is recorded"]);

    // A recorded cooldown: inside it the address waits, after it a new page may be pitched once.
    await w.choice("cooldown.recontact_days", "account:mail-legiit", 5);
    await pitch("https://one.example/tools-roundup", "Tools roundup for agencies");
    expect(to(w, ADDR)).toHaveLength(1);
    expect((await w.q(`select meta->>'retired' as why from ov.work_orders where meta->>'retired' like 're-contact: inside%'`)).length).toBe(1);
    await w.run(24 * 4);
    await pitch("https://one.example/buying-guide", "SEO buying guide for agencies");
    expect(to(w, ADDR)).toHaveLength(2);
  }, 600_000);
});
