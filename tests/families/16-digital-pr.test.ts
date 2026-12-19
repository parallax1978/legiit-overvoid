/**
 * Family 16, digital PR (plan section 12).
 * - A journalist's request for a quote, from a platform whose rules allow AI-assisted pitches, is answered as a
 *   requested item: drafted from verified material (an invented statistic is repaired out before anyone sees it),
 *   held for review A, nothing sent while it waits, and after approval sent once, in the request's thread, to the one
 *   allowlisted reply address.
 * - A request from a platform that bans AI pitches, or whose rule is not recorded, is not answered.
 * - A first cold pitch about an unlinked mention sends on its own; a pitch never counts as a placement, an earned
 *   placement does: the journalist's article carrying the quote is fetched and the quote found, without a link.
 * Seller rule: a request for freelancers who want to start selling is never answered; the buyer request is.
 */
import { describe, expect, it } from "vitest";
import { RESPONDERS } from "../../packages/emulators/src/model-double";
import { expectRecruitmentStopped, familyWorld, type FamilyWorld } from "./kit";
import { PRESS_REQUESTS, WEB_PROSPECTS } from "../../src/families/sources";
import type { DiscoveryItem } from "../../src/providers/types";
import type { FindingDraft } from "../../src/families/types";

const SEND = "gmail.messages.send";
const INBOX = "gmail.inbox.read";
const SENDER = { name: "Legiit", postalAddress: "100 Example Avenue, Springfield, IL 62701, USA", replyAddress: null };
const ORDERS = "Over one million orders on Legiit since two thousand eighteen.";
const INVENTED = "In our data, 73% of agencies outsource their audits.";

/** The writer, asked for the quote, first adds a statistic no verified fact supports; asked to repair it, drops it. */
const model = {
  overrides: {
    copywriter: (i: any) => {
      const base = RESPONDERS.copywriter!({ ...i, repair: undefined }) as any;
      if (i.brief.requestedItem !== "quote") return RESPONDERS.copywriter!(i);
      const fixing = ((i.repair ?? []) as Array<{ code: string }>).some((d) => d.code === "unverified_number");
      return { ...base, title: "Quote on vetting outsourced SEO providers", text: fixing ? `${base.text} Agencies should ask every provider for a sample audit before they buy.` : `${base.text} ${INVENTED} Agencies should ask every provider for a sample audit before they buy.` };
    },
  },
};

async function until(w: FamilyWorld, hours: number, done: () => Promise<boolean> | boolean) {
  for (let i = 0; i < hours && !(await done()); i++) await w.run(1);
  return done();
}
const to = (w: FamilyWorld, addr: string) => w.writes.filter((x) => x.op === SEND && (x.payload as any).recipients?.[0]?.address === addr);

describe("family 16: digital PR", () => {
  it("answers an allowed press request with a held, fact-only quote sent once as approved; pitches on its own; finds the earned placement", async () => {
    const w = await familyWorld({ model });
    await w.account("mail-legiit", "outreach", [SEND, INBOX]);
    await w.choice("outreach.max_new_per_day", "account:mail-legiit", 5);
    await w.choice("outreach.follow_up_max", "account:mail-legiit", 1);
    await w.choice("outreach.follow_up_gap_days", "account:mail-legiit", 3);
    await w.choice("measurement.evaluate_after_hours", "channel:outreach", 48);
    await w.h.su(`insert into ov.settings (key, value) values ('outreach.sender', $1)`, [SENDER]);
    await w.fact("orders.total", ORDERS);
    const now = w.h.clock.now();

    // Press requests as the press source reads them: the extracted request, refined with the platform's recorded rule
    // and the reply domains it allowlists.
    const allowed = { id: "press.requests", config: { replyDomains: ["querydesk.example"], platform: { name: "QueryDesk", aiPitchesAllowed: true, source: "https://querydesk.example/rules", readAt: "2026-12-19" } } };
    const banned = { id: "press.requests", config: { replyDomains: ["nobots.example"], platform: { name: "NoBots Desk", aiPitchesAllowed: false, source: "https://nobots.example/rules", readAt: "2026-12-19" } } };
    const unrecorded = { id: "press.requests", config: { replyDomains: ["newdesk.example"] } };
    const request = (src: typeof allowed | typeof banned | typeof unrecorded, n: string, summary: string, text: string): FindingDraft => {
      const item: DiscoveryItem = { externalId: `t-${n}`, observedAt: now.toISOString(), url: `gmail:thread/t-${n}`, text, kind: "message", author: "desk@platform.example", meta: { threadId: `t-${n}`, subject: `Request: ${summary.slice(0, 40)}` } };
      const extracted: FindingDraft = { kind: "request", summary, quote: text, url: item.url, observedAt: now, products: ["marketplace"], evidenceStrength: 0.8, freshUntil: new Date(now.getTime() + 72 * 3600_000), baseline: {}, meta: { buyerIntent: "buyer" }, dedupeKey: `press:${n}` };
      return PRESS_REQUESTS.refine!(extracted, item, src as any)!;
    };
    const press = [
      request(allowed, "a1", "PRESSSIXTEEN Agency Weekly seeks quotes on how agencies vet outsourced SEO providers", "Agency Weekly is looking for SEO experts to quote on how agencies should vet outsourced SEO providers. Reply to reply-a1@querydesk.example. Deadline: 2027-01-08T17:00:00Z"),
      request(allowed, "b2", "RECRUITSIXTEEN Looking for freelancers who want to start selling on Legiit and find freelance work", "Looking for freelancers who want to start selling their services and find freelance work on Legiit. Reply to reply-b2@querydesk.example."),
      request(banned, "c3", "BANNEDSIXTEEN Seeking marketing agency quotes on hiring SEO help", "Seeking agency quotes on hiring SEO help. Reply to reply-c3@nobots.example."),
      request(unrecorded, "d4", "UNRECORDEDSIXTEEN Seeking quotes on outsourcing link building", "Seeking quotes on outsourcing link building. Reply to reply-d4@newdesk.example."),
    ];
    expect(press.map((f) => [f.kind, f.meta!.contact, f.meta!.aiPitches])).toEqual([
      ["press_request", "reply-a1@querydesk.example", "allowed"],
      ["press_request", "reply-b2@querydesk.example", "allowed"],
      ["press_request", "reply-c3@nobots.example", "banned"],
      ["press_request", "reply-d4@newdesk.example", "unverified"],
    ]);
    // A page that mentions Legiit without linking it: a cold pitch, under the verified US rules.
    const mentionPage: DiscoveryItem = { externalId: "https://agencynews.example/marketplaces", observedAt: now.toISOString(), url: "https://agencynews.example/marketplaces", text: "Where agencies hire SEO help. Legiit is one of the marketplaces agencies use for audits. 1200 Main Street, Austin, TX 78701", kind: "page", meta: { title: "MENTIONSIXTEEN Where agencies hire SEO help", finalUrl: "https://agencynews.example/marketplaces", links: ["https://example.com/other"], contact: "editor@agencynews.example", contactType: "email" } };
    w.webPage(mentionPage.url, { text: mentionPage.text, links: ["https://example.com/other"], title: "Where agencies hire SEO help" });
    const mention = WEB_PROSPECTS.toFindings!([mentionPage], { id: "web.prospects", config: {} }, now);
    expect(mention.map((f) => [f.kind, (f.meta as any).eligibility.status])).toEqual([["unlinked_mention", "eligible"]]);

    const r = await w.ingest("16-digital-pr", [...press, ...mention]);
    expect(r.retired).toBe(1);
    await expectRecruitmentStopped(w, "RECRUITSIXTEEN");
    // Requests from a platform that bans AI pitches, or whose rule is not recorded, are not answered at all.
    expect(await w.q(`select angle from ov.opportunities where angle ~ 'BANNEDSIXTEEN|UNRECORDEDSIXTEEN'`)).toEqual([]);

    // The first cold pitch goes on its own, with the lines the recipient's rules require.
    expect(await until(w, 12, () => to(w, "editor@agencynews.example").length === 1)).toBe(true);
    const pitch = to(w, "editor@agencynews.example")[0]!;
    expect(String((pitch.payload as any).text)).toContain("This is a business solicitation from Legiit.");

    // The quote: drafted, checked, held for review A. The invented statistic was repaired out before it was held.
    const held = async () => (await w.q(`select d.id, d.request_count, a.id as action_id, a.kind, a.payload, a.recipients, a.asset_version_id from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.state = 'waiting' and a.recipients @> $1::jsonb`, [JSON.stringify([{ address: "reply-a1@querydesk.example" }])]))[0];
    expect(await until(w, 12, async () => !!(await held()))).toBe(true);
    const quote = await held();
    expect(quote.kind).toBe("requested_item");
    expect((await w.q(`select kind from ov.action_requirements where action_id = $1 and state = 'open'`, [quote.action_id])).map((x) => x.kind)).toEqual(["review_a"]);
    expect(quote.recipients).toEqual([{ id: "reply-a1@querydesk.example", address: "reply-a1@querydesk.example" }]);
    const text = String(quote.payload.request.text);
    expect(text).toContain(ORDERS);
    expect(text).toContain("Agencies should ask every provider for a sample audit before they buy.");
    expect(text).not.toContain("73");
    const version = (await w.q(`select quality_passed, quality from ov.asset_versions where id = $1`, [quote.asset_version_id]))[0];
    expect(version.quality_passed).toBe(true);
    expect(version.quality.repaired).toEqual(expect.arrayContaining([expect.objectContaining({ code: "unverified_number", detail: expect.stringContaining("73") })]));
    // In the request's own thread, under its subject.
    expect(quote.payload.request.threadId).toBe("t-a1");

    // Nothing is sent to the platform while the quote waits, and nobody else gets anything.
    await w.run(6);
    expect(to(w, "reply-a1@querydesk.example")).toEqual([]);
    for (const x of ["reply-b2@querydesk.example", "reply-c3@nobots.example", "reply-d4@newdesk.example"]) expect(to(w, x)).toEqual([]);
    expect((await held()).request_count).toBe(1);

    // Approved: exactly that quote goes once, in the thread.
    await w.decide([quote.id], "approve", "reviewer");
    expect(await until(w, 4, () => to(w, "reply-a1@querydesk.example").length === 1)).toBe(true);
    await w.run(3);
    const sent = to(w, "reply-a1@querydesk.example");
    expect(sent).toHaveLength(1);
    expect((sent[0]!.payload as any).text).toBe(text);
    expect((sent[0]!.payload as any).threadId).toBe("t-a1");

    // A pitch never counts as a placement: the mention page has no link to Legiit and no item of ours.
    const metric = async (actionKind: string, m: string) => (await w.q(`select am.value from ov.action_metrics am join ov.actions a on a.id = am.action_id where a.kind = $1 and am.metric = $2 order by am.observed_at`, [actionKind, m])).map((x) => (x.value === null ? null : Number(x.value)));
    expect(await until(w, 24, async () => (await metric("cold_outreach", "placement_found")).length > 0)).toBe(true);
    expect(await metric("cold_outreach", "placement_found")).not.toContain(1);

    // The earned placement: the article carries the quote (no link), and the journalist says where. It is fetched and
    // the quote found; before then the placement reading was not found.
    expect((await metric("requested_item", "placement_found")).every((v) => v === null || v === 0)).toBe(true);
    const article = "https://agencyweekly.example/2027/vetting-seo-providers";
    w.webPage(article, { text: "How agencies vet SEO providers. \u201cAgencies should ask every provider for a sample audit before they buy,\u201d said the Legiit team.", links: [], title: "How agencies vet SEO providers" });
    w.pushInbound(INBOX, { externalId: "j1", observedAt: w.h.clock.now().toISOString(), url: "gmail:message/j1", text: `Thanks, your quote ran today: ${article}`, kind: "message", author: "reply-a1@querydesk.example", meta: { from: "reply-a1@querydesk.example", threadId: "t-a1", subject: "Re: your quote" } });
    expect(await until(w, 6, async () => (await metric("requested_item", "placement_found")).includes(1))).toBe(true);

    // Delivered: the pitch on its own and the quote as approved; nothing else.
    const kinds = await w.q(`select kind, count(*)::int n from ov.actions where state = 'verified' group by kind order by kind`);
    expect(kinds).toEqual([{ kind: "cold_outreach", n: 1 }, { kind: "requested_item", n: 1 }]);
  }, 600_000);
});
