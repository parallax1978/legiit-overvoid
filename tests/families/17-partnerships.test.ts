/**
 * Family 17, partnerships (plan section 12). Candidates come from public pages that invite partners and show, in their
 * own words, an audience that overlaps Legiit's buyers; a page with a programme but no such audience is not a
 * candidate.
 * - The first pitch sends on its own.
 * - "Send the blurb": the kit is drafted and held for review A; nothing goes while it waits; it is sent once, as
 *   approved, in the thread.
 * - "A newsletter swap costs $500": the sequence stops, the neutral acknowledgement is held and a fee proposal opens,
 *   while other work (the blurb, another candidate's pitch) continues.
 * Seller rule: a "partner" page recruiting people to start selling is never pitched; the buyer-facing tool page is.
 */
import { describe, expect, it } from "vitest";
import { expectRecruitmentStopped, familyWorld, type FamilyWorld } from "./kit";
import { WEB_PROSPECTS } from "../../src/families/sources";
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
const message = (w: FamilyWorld, id: string, from: string, threadId: string, text: string): DiscoveryItem => ({ externalId: id, observedAt: w.h.clock.now().toISOString(), url: `gmail:message/${id}`, text, kind: "message", author: from, meta: { from, threadId, subject: "Re: partnering" } });
const itemFor = async (w: FamilyWorld, addr: string) => (await w.q(`select d.id, d.current_action_id as action_id, d.request_count, a.kind, a.payload, a.state from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.state = 'waiting' and a.recipients @> $1::jsonb`, [JSON.stringify([{ address: addr }])]))[0];
const openReqs = async (w: FamilyWorld, actionId: string) => (await w.q(`select kind from ov.action_requirements where action_id = $1 and state = 'open' order by kind`, [actionId])).map((r) => r.kind);

describe("family 17: partnerships", () => {
  it("pitches candidates with evidenced audience overlap on its own, holds the requested blurb and the fee acknowledgement, opens a proposal and keeps other work going", async () => {
    const w = await familyWorld();
    await w.account("mail-legiit", "outreach", [SEND, INBOX]);
    await w.choice("outreach.max_new_per_day", "account:mail-legiit", 5);
    await w.choice("outreach.follow_up_max", "account:mail-legiit", 1);
    await w.choice("outreach.follow_up_gap_days", "account:mail-legiit", 4);
    await w.choice("measurement.evaluate_after_hours", "channel:outreach", 48);
    await w.h.su(`insert into ov.settings (key, value) values ('outreach.sender', $1)`, [SENDER]);
    await w.fact("orders.total", "Over one million orders on Legiit since two thousand eighteen.");
    const now = w.h.clock.now();

    // Public pages as the web reader returns them: each invites partners and publishes an address and a US postal
    // address (the rules the build verified for the US apply).
    const page = (url: string, title: string, text: string, contact: string): DiscoveryItem => ({
      externalId: url, observedAt: now.toISOString(), url, text: `${text} 1200 Main Street, Austin, TX 78701`, kind: "page",
      meta: { title, finalUrl: url, links: ["https://example.com/other"], acceptsPartners: true, partnerExcerpt: text.split(".")[0] + ".", contact, contactType: "email" },
    });
    const pages = [
      page("https://reportly.example/partners", "LOOKALIKESEVENTEEN Partner with Reportly", "Join our partner program. Reportly helps marketing agencies hire SEO freelancers and report on their work.", "partners@reportly.example"),
      page("https://bizletter.example/sponsor", "Bizletter newsletter swaps", "Newsletter swaps welcome: see our co-marketing options. Bizletter reaches 40,000 small businesses and marketers every week.", "sponsor@bizletter.example"),
      page("https://gigsnet.example/partners", "RECRUITSEVENTEEN Partner with Gigsnet", "Become a partner: join our network, start selling your services on Legiit and find freelance work. Built for agencies.", "partners@gigsnet.example"),
      page("https://gardenco.example/partners", "Gardenco partners", "Become a partner. We make garden furniture for patios.", "hello@gardenco.example"),
      page("https://crmly.example/partners", "Crmly integration partners", "Integration partners welcome. Crmly is the CRM built for SEO agencies.", "partners@crmly.example"),
    ];
    const findings = WEB_PROSPECTS.toFindings!(pages, { id: "web.prospects", config: {} }, now);
    // The garden page invites partners but shows no audience that overlaps Legiit's buyers: no candidate.
    expect(findings.map((f) => [f.kind, (f.meta as any).contact, (f.meta as any).overlapTerms])).toEqual([
      ["partner_candidate", "partners@reportly.example", ["agencies", "SEO"]],
      ["partner_candidate", "sponsor@bizletter.example", ["small businesses", "marketers"]],
      ["partner_candidate", "partners@gigsnet.example", ["agencies"]],
      ["partner_candidate", "partners@crmly.example", ["agencies", "SEO"]],
    ]);
    // The last candidate is held back for a later ingest, to show new pitches keep going while a fee waits.
    const r = await w.ingest("17-partnerships", findings.slice(0, 3));
    expect(r.retired).toBe(1);
    await expectRecruitmentStopped(w, "RECRUITSEVENTEEN");

    // The first pitches go out on their own, each with the lines the recipient's rules require.
    expect(await until(w, 12, () => to(w, "partners@reportly.example").length === 1 && to(w, "sponsor@bizletter.example").length === 1)).toBe(true);
    for (const a of ["partners@reportly.example", "sponsor@bizletter.example"]) {
      const text = String((to(w, a)[0]!.payload as any).text);
      expect(text).toContain("This is a business solicitation from Legiit.");
      expect(text).toContain(SENDER.postalAddress);
    }
    expect(to(w, "partners@gigsnet.example")).toEqual([]);
    expect(to(w, "hello@gardenco.example")).toEqual([]);
    const tR = thread(to(w, "partners@reportly.example")[0]!);
    const tB = thread(to(w, "sponsor@bizletter.example")[0]!);

    // Two replies: Reportly asks for the blurb; Bizletter quotes a fee for a swap.
    w.pushInbound(INBOX, message(w, "p1", "partners@reportly.example", tR, "Sounds good. Please send the blurb for our partner directory."));
    w.pushInbound(INBOX, message(w, "p2", "sponsor@bizletter.example", tB, "A newsletter swap costs $500 per issue."));
    expect(await until(w, 6, async () => !!(await itemFor(w, "partners@reportly.example")) && !!(await itemFor(w, "sponsor@bizletter.example")))).toBe(true);

    // The blurb: drafted, checked and held for review A.
    const blurb = await itemFor(w, "partners@reportly.example");
    expect(blurb.kind).toBe("requested_item");
    expect(await openReqs(w, blurb.action_id)).toEqual(["review_a"]);
    expect(String(blurb.payload.text)).toMatch(/Here is the blurb/);
    // The fee: the sequence stopped, the acknowledgement is held, and a proposal opened with the exact quoted amount.
    const ack = await itemFor(w, "sponsor@bizletter.example");
    expect(ack.kind).toBe("reply");
    expect(await openReqs(w, ack.action_id)).toEqual(["review_a"]);
    expect(String(ack.payload.text)).toMatch(/reviewing the request/);
    const seqs = Object.fromEntries((await w.q(`select c.email, s.state from ov.sequences s join ov_contacts.contacts c on c.id = s.contact_id`)).map((x) => [x.email, x.state]));
    expect([seqs["partners@reportly.example"], seqs["sponsor@bizletter.example"]]).toEqual(["stopped", "stopped"]);
    expect(await w.q(`select p.state, v.max_total_minor, v.currency from ov.paid_proposals p join ov.paid_proposal_versions v on v.id = p.current_version_id where p.kind = 'fee'`)).toEqual([{ state: "waiting", max_total_minor: "50000", currency: "USD" }]);

    // Nothing goes to either while they wait.
    await w.run(4);
    expect(to(w, "partners@reportly.example")).toHaveLength(1);
    expect(to(w, "sponsor@bizletter.example")).toHaveLength(1);

    // Other work continues while the fee waits: a new candidate is pitched on its own, and the blurb, once approved,
    // goes once, as approved, in the thread.
    await w.ingest("17-partnerships", findings.slice(3));
    await w.decide([blurb.id], "approve", "reviewer");
    expect(await until(w, 12, () => to(w, "partners@crmly.example").length === 1 && to(w, "partners@reportly.example").length === 2)).toBe(true);
    await w.run(3);
    expect(to(w, "partners@reportly.example")).toHaveLength(2);
    const sentBlurb = to(w, "partners@reportly.example")[1]!;
    expect((sentBlurb.payload as any).text).toBe(blurb.payload.text);
    expect((sentBlurb.payload as any).threadId).toBe(tR);
    // The fee acknowledgement and its proposal still wait; nothing was sent to Bizletter.
    expect((await itemFor(w, "sponsor@bizletter.example"))?.id).toBe(ack.id);
    expect(to(w, "sponsor@bizletter.example")).toHaveLength(1);
    expect((await w.q(`select state from ov.paid_proposals where kind = 'fee'`))[0].state).toBe("waiting");

    const kinds = await w.q(`select kind, count(*)::int n from ov.actions where state = 'verified' group by kind order by kind`);
    expect(kinds).toEqual([{ kind: "cold_outreach", n: 3 }, { kind: "requested_item", n: 1 }]);
  }, 600_000);
});
