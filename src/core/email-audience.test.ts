/**
 * Who an email issue goes to (family 14): audiences recorded on the grant, seller and customer status from first-party
 * list records only, and the per-issue selection (suppression, one copy per address, seller-only rules).
 */
import { describe, expect, it } from "vitest";
import { AudienceDefZ, audienceLine, audienceOfList, audienceOfSegment, isSellerOnlyContact, parseAudienceLines, segmentOfLines, selectRecipients, statusFromRecords, usesOfLists, type Member } from "./email-audience";
import { offerDefects, offerExpired } from "../families/claims";

const m = (externalId: string, listRef: string, emailNorm: string, joined = 0): Member & { joinedAt: Date } => ({ externalId, listRef, emailNorm, joinedAt: new Date(Date.UTC(2026, 0, 1) + joined * 60_000) });

describe("audiences on the grant", () => {
  it("parses one audience per line and writes the same line back", () => {
    const text = "customers: name Existing customers; lists campaign:cust1, campaign:cust2; intents existing_customers; record customer; complete yes\nsellers: name Sellers; lists campaign:sel1; intents existing_sellers; record seller";
    const r = parseAudienceLines(text);
    expect(r.errors).toEqual([]);
    expect(r.list.map((a) => [a.id, a.lists, a.record, a.complete])).toEqual([
      ["customers", ["campaign:cust1", "campaign:cust2"], "first_party_customer_record", true],
      ["sellers", ["campaign:sel1"], "first_party_seller_record", false],
    ]);
    expect(parseAudienceLines(r.list.map(audienceLine).join("\n")).list).toEqual(r.list);
  });

  it("refuses an existing-seller audience that is not the first-party seller record, and the reverse", () => {
    expect(AudienceDefZ.safeParse({ id: "s", name: "S", lists: ["campaign:a"], intents: ["existing_sellers"], record: null }).success).toBe(false);
    expect(AudienceDefZ.safeParse({ id: "s", name: "S", lists: ["campaign:a"], intents: ["existing_customers"], record: "first_party_seller_record" }).success).toBe(false);
    expect(AudienceDefZ.safeParse({ id: "s", name: "S", lists: ["campaign:a"], intents: ["existing_customers"], record: null, complete: true }).success).toBe(false);
  });

  it("reports lines it cannot read and stores none of them", () => {
    const r = parseAudienceLines("bad line\nx: lists nope; intents existing_customers\nok: lists campaign:a; intents existing_customers\nok: lists campaign:b; intents existing_customers");
    expect(r.list.map((a) => a.id)).toEqual(["ok"]);
    expect(r.errors).toHaveLength(3);
  });
});

describe("status comes only from first-party list records", () => {
  const audiences = [
    { lists: ["campaign:sel"], record: "first_party_seller_record" as const, complete: false },
    { lists: ["campaign:cust"], record: "first_party_customer_record" as const, complete: true },
    { lists: ["campaign:news"], record: null, complete: false },
  ];
  it("a seller absent from a complete customer record does not buy; one on it buys; a general subscriber is unknown as a seller", () => {
    const s = statusFromRecords({ audiences, members: [m("1", "campaign:sel", "seller@x.test"), m("2", "campaign:sel", "both@x.test"), m("3", "campaign:cust", "both@x.test"), m("4", "campaign:news", "reader@x.test")] });
    expect(s.get("seller@x.test")).toMatchObject({ sellerStatus: "verified_existing_seller", customerStatus: "not_customer" });
    expect(s.get("both@x.test")).toMatchObject({ sellerStatus: "verified_existing_seller", customerStatus: "existing_customer" });
    expect(s.get("reader@x.test")).toMatchObject({ sellerStatus: "unknown", customerStatus: "not_customer" });
  });
  it("without a complete customer record, buying stays unknown", () => {
    const s = statusFromRecords({ audiences: [audiences[0]!, { ...audiences[1]!, complete: false }], members: [m("1", "campaign:sel", "seller@x.test")] });
    expect(s.get("seller@x.test")).toMatchObject({ sellerStatus: "verified_existing_seller", customerStatus: "unknown" });
    expect(isSellerOnlyContact(s.get("seller@x.test")!)).toBe(false);
  });
});

describe("selection for one issue", () => {
  const status = new Map([
    ["seller@x.test", { sellerStatus: "verified_existing_seller" as const, customerStatus: "not_customer" as const }],
    ["both@x.test", { sellerStatus: "verified_existing_seller" as const, customerStatus: "existing_customer" as const }],
  ]);
  const members = [m("k1", "campaign:a", "one@x.test", 1), m("k2", "campaign:a", "seller@x.test", 2), m("k3", "campaign:a", "both@x.test", 3), m("k4", "campaign:a", "gone@x.test", 4), m("k5", "campaign:b", "one@x.test", 0), m("k6", "campaign:c", "elsewhere@x.test", 0)];

  it("a buyer issue leaves out suppressed, duplicate and seller-only contacts; a seller who buys stays", () => {
    const r = selectRecipients({ lists: ["campaign:a", "campaign:b"], members, suppressed: new Set(["gone@x.test"]), status, sellerOnly: false });
    expect(r.recipients.map((x) => x.contactId)).toEqual(["k1", "k3"]);
    expect(r.excluded).toEqual({ suppressed: 1, duplicates: 1, sellerOnly: 1, notVerifiedSeller: 0 });
  });

  it("a seller-only issue goes only to verified existing sellers, never wider", () => {
    const r = selectRecipients({ lists: ["campaign:a", "campaign:b"], members, suppressed: new Set(["gone@x.test"]), status, sellerOnly: true });
    expect(r.recipients.map((x) => x.address)).toEqual(["seller@x.test", "both@x.test"]);
    expect(r.excluded.notVerifiedSeller).toBe(1);
  });

  it("the same membership always yields the same choice, whatever order it was read in", () => {
    const a = selectRecipients({ lists: ["campaign:a", "campaign:b"], members, suppressed: new Set(), status, sellerOnly: false });
    const b = selectRecipients({ lists: ["campaign:a", "campaign:b"], members: [...members].toReversed(), suppressed: new Set(), status, sellerOnly: false });
    expect(b).toEqual(a);
  });
});

describe("coupons expire", () => {
  const now = new Date("2027-01-10T00:00:00Z");
  const facts = new Map<string, unknown>([
    ["coupon.spring", { code: "SPRINGAUDIT", expiresAt: "2027-01-09T23:59:59Z", statement: "Code SPRINGAUDIT takes 10% off audits" }],
    ["coupon.winter", { code: "WINTERSEO", expiresAt: "2027-02-01T00:00:00Z", statement: "Code WINTERSEO takes 10% off" }],
    ["coupon.bad", { code: "ODDDATE", expiresAt: "soon", statement: "x" }],
  ]);
  it("an expired or unreadable expiry is expired; none stated is not", () => {
    expect(offerExpired(facts.get("coupon.spring"), now)).toBe(true);
    expect(offerExpired(facts.get("coupon.winter"), now)).toBe(false);
    expect(offerExpired(facts.get("coupon.bad"), now)).toBe(true);
    expect(offerExpired({ code: "X" }, now)).toBe(false);
  });
  it("flags only an expired code the copy states, quoting it for a targeted repair", () => {
    const d = offerDefects({ text: "Use springaudit today. WINTERSEO still works.", title: "Spring" }, facts, now);
    expect(d).toEqual([{ code: "expired_offer", detail: expect.stringMatching(/^text: "SPRINGAUDIT" /) }]);
    expect(offerDefects({ text: "XSPRINGAUDITX is another word" }, facts, now)).toEqual([]);
  });
});

describe("lists chosen by name (D-108)", () => {
  it("records what the person said about each list, and shows the same choice again", () => {
    const a = audienceOfList({ id: "Abc1", name: "Buyers; 2026" }, "customers");
    expect(a).toMatchObject({ lists: ["campaign:Abc1"], intents: ["existing_customers"], record: "first_party_customer_record", complete: false });
    const lines = [a, audienceOfList({ id: "p2", name: "Newsletter sign-ups" }, "prospects"), audienceOfList({ id: "s3", name: "Sellers" }, "sellers")].map(audienceLine);
    expect([...usesOfLists(lines)!]).toEqual([["Abc1", "customers"], ["p2", "prospects"], ["s3", "sellers"]]);
  });
  it("records the person's own segment of past customers beside the lists, and shows the same choice again (D-115)", () => {
    const seg = audienceOfSegment({ id: "Lx9", name: "Lapsed customers; 90 days" });
    expect(seg).toMatchObject({ id: "segment-lx9", lists: ["segment:Lx9"], intents: ["existing_customers"], record: null });
    const lines = [audienceOfList({ id: "p2", name: "Newsletter sign-ups" }, "prospects"), seg].map(audienceLine);
    expect(segmentOfLines(lines)).toEqual({ id: "Lx9", name: "Lapsed customers 90 days" });
    expect([...usesOfLists(lines)!]).toEqual([["p2", "prospects"]]);
    expect(segmentOfLines(lines.slice(0, 1))).toBeNull();
  });
  it("leaves an audience the choice cannot express to the written form", () => {
    expect(usesOfLists(["c: name C; lists campaign:a, campaign:b; intents existing_customers; record customer"])).toBeNull();
    expect(usesOfLists(["c: name C; lists campaign:a; intents existing_customers; record customer; complete yes"])).toBeNull();
    expect(usesOfLists([])!.size).toBe(0);
  });
});
