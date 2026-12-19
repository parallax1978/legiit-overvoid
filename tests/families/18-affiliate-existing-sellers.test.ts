/**
 * Family 18, affiliates and existing sellers (plan section 12; OD-09 to OD-12). The evidence is Legiit's catalog feed,
 * the first-party record of live services and verified sellers, read through discovery like any other source.
 * - A verified existing seller who lists an audience gets a share pack for their own service. It links only to that
 *   service page carrying their own referral parameter, once the page renders healthy with the parameter intact
 *   through every redirect.
 * - A page whose redirect drops the parameter is not used: that pack waits, and no other page stands in for it.
 * - No custom rate is offered (a draft offering one is repaired before anyone sees it); a pack inviting anyone to
 *   sell is retired at the seller rule's gate and never sent.
 * - A seller the record does not show as verified (or with no consenting address) gets nothing. A seller the record
 *   stops showing is skipped at the gates: the follow-up never goes. Seller-only work is never widened.
 * - A kit the seller asks for in a reply is held for review A, nothing goes while it waits, and it is sent once, as
 *   approved, in the thread.
 */
import { describe, expect, it } from "vitest";
import { RESPONDERS } from "../../packages/emulators/src/model-double";
import { confirmed, familyWorld, HOUR, type FamilyWorld } from "./kit";
import type { DiscoveryItem } from "../../src/providers/types";

const SEND = "gmail.messages.send";
const INBOX = "gmail.inbox.read";
const CATALOG = "legiit.catalog.read";
const SENDER = { name: "Legiit", postalAddress: "100 Example Avenue, Springfield, IL 62701, USA", replyAddress: null };
const RECRUIT = "Know other freelancers? Invite them to start selling on Legiit too.";
const RATE = "Sellers who share this pack get a special commission rate this month.";

const link = (seller: string, slug: string, code: string) => `https://legiit.com/${seller}/${slug}?ref=${code}`;
const ALICE = link("alice", "seo-audit", "alice7");
const BOB = link("bob", "logo-design", "bob9");
const EVE = link("eve", "link-building", "eve5");
const FRANK = link("frank", "local-seo", "frank3");

/**
 * The writer adds a custom rate to Alice's first draft (repaired on request) and a recruiting line to Eve's pack, and
 * the model's own checks misjudge that line as harmless: only the code gate stands between it and Eve's inbox.
 */
const model = {
  overrides: {
    seller_rule_classifier: () => ({ recruits: false, reasons: [] }),
    reviewer: (i: any) => {
      const o = RESPONDERS.reviewer!(i) as { defects: Array<{ code: string; detail: string }> };
      const defects = o.defects.filter((d) => d.code !== "seller_recruitment");
      return { pass: defects.length === 0, score: defects.length ? 0.3 : 0.86, defects };
    },
    copywriter: (i: any) => {
      const out = RESPONDERS.copywriter!(i) as any;
      const dest = String(i.brief?.destinationUrl ?? "");
      if (dest.includes("ref=eve5")) return { ...out, text: `${out.text}\n\n${RECRUIT}` };
      const fixing = ((i.repair ?? []) as Array<{ code: string }>).some((d) => d.code === "custom_rate");
      if (dest.includes("ref=alice7") && !fixing) return { ...out, text: `${out.text}\n\n${RATE}` };
      return out;
    },
  },
};

async function until(w: FamilyWorld, hours: number, done: () => Promise<boolean> | boolean) {
  for (let i = 0; i < hours && !(await done()); i++) await w.run(1);
  return done();
}
const to = (w: FamilyWorld, addr: string) => w.writes.filter((x) => x.op === SEND && (x.payload as any).recipients?.[0]?.address === addr);
const thread = (x: { payload: any; externalId: string }) => String(x.payload.request?.threadId ?? x.payload.threadId ?? x.externalId);
const linksIn = (text: string) => [...text.matchAll(/https?:\/\/\S+/g)].map((m) => m[0].replace(/[).,]+$/, ""));

describe("family 18: affiliates and existing sellers", () => {
  it("sends verified sellers a pack for their own service with their own link, never widens, refuses rates and recruiting, holds a requested kit", async () => {
    // The catalog read as it will be declared once Legiit implements the feed contract (until then it waits: needs_review).
    const w = await familyWorld({ model, specs: [confirmed(CATALOG)] });
    await w.account("mail-legiit", "outreach", [SEND, INBOX]);
    await w.account("catalog-legiit", "legiit_destinations", [CATALOG]);
    await w.choice("outreach.max_new_per_day", "account:mail-legiit", 10);
    await w.choice("outreach.follow_up_max", "account:mail-legiit", 1);
    await w.choice("outreach.follow_up_gap_days", "account:mail-legiit", 2);
    await w.choice("measurement.evaluate_after_hours", "channel:outreach", 48);
    await w.h.su(`insert into ov.settings (key, value) values ('outreach.sender', $1)`, [SENDER]);
    await w.fact("orders.total", "Over one million orders on Legiit since two thousand eighteen.");
    await w.run(1);
    const src = (await w.q(`select id from ov.sources where kind = 'legiit.catalog' and family = '18-affiliate-existing-sellers' and active`))[0];
    expect(src, "the catalog source exists once its read is granted").toBeTruthy();
    await w.choice("schedule.cadence_seconds", `source:${src.id}`, HOUR);

    // Each seller's own service page as Legiit renders it. Bob's redirects to a new slug and drops his parameter.
    const page = (title: string) => ({ redirectChain: [], title, mainOffer: `${title}: order today`, primaryCtas: [{ text: "Order now", href: "#order" }], navLinks: [{ text: "Become a seller", href: "https://legiit.com/register?seller=1" }], inventory: { count: null, empty: null }, soft404: false, loginGated: false, appShellEmpty: false });
    w.rerender(ALICE, { ...page("SEO audit by alice"), finalUrl: ALICE });
    w.rerender(BOB, { ...page("Logo design by bob"), finalUrl: "https://legiit.com/bob/logo-design-pro", redirectChain: ["https://legiit.com/bob/logo-design-pro"] });
    w.rerender(EVE, { ...page("Link building by eve"), finalUrl: EVE });
    w.rerender(FRANK, { ...page("Local SEO by frank"), finalUrl: FRANK });

    // The catalog as Legiit's feed reports it (docs/contracts/catalog-feed.md).
    let n = 0;
    const service = (seller: string, slug: string, code: string, m: { verified?: boolean; contact?: string | null; audiences?: Array<{ url: string; platform: string; followers: number | null }> }): DiscoveryItem => ({
      externalId: `service:${seller}-${slug}@${++n}`, observedAt: w.h.clock.now().toISOString(), url: `https://legiit.com/${seller}/${slug}`, text: `${slug.replace(/-/g, " ")} by ${seller}`, kind: "service", author: seller,
      meta: { serviceId: `${seller}-${slug}`, title: `${slug.replace(/-/g, " ")} by ${seller}`, category: "seo", active: true, updatedAt: w.h.clock.now().toISOString(), sellerId: `s-${seller}`, sellerUsername: seller, verifiedSeller: m.verified ?? true, refCode: code, contact: m.contact === undefined ? `${seller}@sellers.example` : m.contact, consent: m.contact !== null, audiences: m.audiences ?? [{ url: `https://www.youtube.com/@${seller}`, platform: "youtube", followers: 12400 }], linkParam: "ref" },
    });
    w.pushInbound(CATALOG, { externalId: "programme:3", observedAt: w.h.clock.now().toISOString(), url: "https://legiit.com/affiliates", text: "Share your own service links; Legiit's published commission applies.", kind: "programme", author: null, meta: { version: "3", updatedAt: w.h.clock.now().toISOString(), linkParam: "ref", termsUrl: "https://legiit.com/affiliates" } });
    for (const item of [
      service("alice", "seo-audit", "alice7", {}),
      service("bob", "logo-design", "bob9", {}),
      service("carol", "copywriting", "carol2", { verified: false }), // not shown as a verified seller: nothing
      service("dave", "web-design", "dave4", { contact: null }), // no consenting address: nothing
      service("eve", "link-building", "eve5", {}),
      service("frank", "local-seo", "frank3", {}),
    ])
      w.pushInbound(CATALOG, item);

    // Packs go out on their own to Alice and Frank; Eve's is retired at the seller rule's gate; Bob's waits.
    expect(await until(w, 12, () => to(w, "alice@sellers.example").length === 1 && to(w, "frank@sellers.example").length === 1)).toBe(true);
    await w.run(2);
    const status = Object.fromEntries((await w.q(`select email, seller_status from ov_contacts.contacts where email like '%@sellers.example'`)).map((r) => [r.email, r.seller_status]));
    expect(status).toEqual({ "alice@sellers.example": "verified_existing_seller", "bob@sellers.example": "verified_existing_seller", "eve@sellers.example": "verified_existing_seller", "frank@sellers.example": "verified_existing_seller" }); // Carol (not verified) and Dave (no address) are not stored
    expect((await w.q(`select count(*)::int n from ov.findings where kind = 'verified_seller_audience'`))[0].n).toBe(4);

    const alice = to(w, "alice@sellers.example")[0]!;
    const text = String((alice.payload as any).text);
    // Only the seller's own service page, with their parameter (and Overvoid's campaign ids added beside it).
    const links = linksIn(text);
    expect(links.length).toBeGreaterThan(0);
    for (const l of links) {
      const u = new URL(l);
      expect(`${u.origin}${u.pathname}`).toBe("https://legiit.com/alice/seo-audit");
      expect(u.searchParams.get("ref")).toBe("alice7");
    }
    expect(text).not.toMatch(/special commission|custom rate/i);
    expect(text).not.toMatch(/start selling|become a seller/i);
    expect((alice.payload as any).recipients).toEqual([{ id: "alice@sellers.example", address: "alice@sellers.example" }]);
    const aq = (await w.q(`select v.id, v.quality from ov.actions a join ov.asset_versions v on v.id = a.asset_version_id where a.kind = 'cold_outreach' and a.recipients @> '[{"address":"alice@sellers.example"}]'::jsonb`))[0];
    expect(aq.quality.repaired.map((d: { code: string }) => d.code)).toContain("custom_rate");
    // Her status was read again from the first-party record at the send gate, and it passed.
    expect(await w.q(`select passed, outcome from ov.seller_gate_records where gate = 'send' and subject_id = $1`, [aq.id])).toEqual([{ passed: true, outcome: "pass" }]);

    // Eve's pack invited people to sell: retired at a gate, never sent.
    expect(to(w, "eve@sellers.example")).toEqual([]);
    const eveWo = await w.q(`select w.state, g.passed, g.outcome from ov.work_orders w join ov.opportunities o on o.id = w.opportunity_id join ov.seller_gate_records g on g.id = w.audience_gate_id where o.meta->>'contact' = 'eve@sellers.example'`);
    expect(eveWo).toEqual([{ state: "retired", passed: false, outcome: "retire" }]);
    expect(w.writes.filter((x) => JSON.stringify(x.payload).includes("start selling"))).toEqual([]);

    // Bob's page drops his parameter in a redirect: it is failing, his pack waits, and no other page stands in.
    expect(to(w, "bob@sellers.example")).toEqual([]);
    const bobDest = (await w.q(`select status, failure from ov.destinations where url = $1`, [BOB]))[0];
    expect(bobDest.status).toBe("failing");
    expect(bobDest.failure).toMatch(/drops the link's ref parameter/);
    const bobOpp = (await w.q(`select state, destination_url from ov.opportunities where meta->>'contact' = 'bob@sellers.example'`))[0];
    expect(bobOpp.destination_url).toBeNull();
    expect(["detected", "scored"]).toContain(bobOpp.state);
    expect((await w.q(`select count(*)::int n from ov.work_orders w join ov.opportunities o on o.id = w.opportunity_id where o.meta->>'contact' = 'bob@sellers.example'`))[0].n).toBe(0);

    // Carol (not verified) and Dave (no consenting address) get nothing.
    expect(to(w, "carol@sellers.example")).toEqual([]);
    expect(w.writes.filter((x) => JSON.stringify(x.payload).includes("dave"))).toEqual([]);

    // Alice asks for the kit: the sequence stops, the kit is drafted and held for review A.
    w.pushInbound(INBOX, { externalId: "r-alice", observedAt: w.h.clock.now().toISOString(), url: "gmail:message/r-alice", text: "Thanks, this is useful. Please send the kit for my website.", kind: "message", author: "alice@sellers.example", meta: { from: "alice@sellers.example", threadId: thread(alice), subject: "Re: your share pack" } });
    const kitItem = async () => (await w.q(`select d.id, d.current_action_id as action_id, a.kind, a.payload from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.state = 'waiting' and a.recipients @> '[{"address":"alice@sellers.example"}]'::jsonb`))[0];
    expect(await until(w, 6, async () => !!(await kitItem()))).toBe(true);
    const kit = await kitItem();
    expect(kit.kind).toBe("requested_item");
    expect((await w.q(`select kind from ov.action_requirements where action_id = $1 and state = 'open'`, [kit.action_id])).map((r) => r.kind)).toEqual(["review_a"]);
    expect(String(kit.payload.text)).not.toMatch(/start selling|become a seller|special commission/i);

    // The record stops showing Frank as a verified seller: his status clears and his follow-up never goes.
    w.pushInbound(CATALOG, service("frank", "local-seo", "frank3", { verified: false }));
    await w.run(26);
    expect((await w.q(`select seller_status from ov_contacts.contacts where email = 'frank@sellers.example'`))[0].seller_status).toBe("unknown");
    await w.run(30);
    expect(to(w, "frank@sellers.example")).toHaveLength(1);
    const skipped = await w.q(
      `select g.gate, g.outcome from ov.seller_gate_records g where g.passed = false and g.violations::text like '%seller%' and (g.subject_id in (select w.id::text from ov.work_orders w join ov.opportunities o on o.id = w.opportunity_id where o.meta->>'contact' = 'frank@sellers.example') or g.subject_id in (select a.asset_version_id::text from ov.actions a where a.recipients @> '[{"address":"frank@sellers.example"}]'::jsonb))`,
    );
    expect(skipped.length, "Frank's follow-up was stopped at a seller-rule gate").toBeGreaterThan(0);
    expect(skipped.every((g) => g.outcome === "skip")).toBe(true);

    // Nothing went to Alice while the kit waited; once approved it goes once, as approved, in the thread.
    expect(to(w, "alice@sellers.example")).toHaveLength(1);
    await w.decide([kit.id], "approve", "reviewer");
    expect(await until(w, 6, () => to(w, "alice@sellers.example").length === 2)).toBe(true);
    await w.run(3);
    expect(to(w, "alice@sellers.example")).toHaveLength(2);
    const sentKit = to(w, "alice@sellers.example")[1]!;
    expect((sentKit.payload as any).text).toBe(kit.payload.text);
    expect((sentKit.payload as any).threadId).toBe(thread(alice));

    const kinds = await w.q(`select kind, count(*)::int n from ov.actions where state = 'verified' group by kind order by kind`);
    expect(kinds).toEqual([{ kind: "cold_outreach", n: 2 }, { kind: "requested_item", n: 1 }]);
  }, 900_000);
});
