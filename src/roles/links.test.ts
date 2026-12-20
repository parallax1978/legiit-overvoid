// Links a writer may put in copy (plan section 9 item 14, D-033): only URLs from first-party records it was handed.
import { describe, expect, it } from "vitest";
import { ROLE_SPECS, foreignUrls, recordUrls } from "./specs";

const dest = "https://legiit.com/categories/seo?utm_source=x&ov=c1";

describe("links a writer may use", () => {
  it("allows the destination with any tracking query, and nothing else", () => {
    expect(foreignUrls(`Hire SEO help: ${dest}.`, [dest])).toEqual([]);
    expect(foreignUrls("See https://legiit.com/categories/seo/ today", [dest])).toEqual([]);
    expect(foreignUrls("See https://legiit.com/categories/seo-tools", [dest]).map((d) => d.code)).toEqual(["foreign_url"]);
    expect(foreignUrls("See https://legiit.com.evil.test/categories/seo", [dest])).toHaveLength(1);
    expect(foreignUrls("Visit https://evil.test/x and https://evil.test/x again", [dest])).toEqual([{ code: "foreign_url", detail: "https://evil.test/x" }]);
  });

  it("with no first-party record every link is foreign", () => {
    expect(foreignUrls("Read https://legiit.com/blog", [null, undefined])).toHaveLength(1);
    expect(foreignUrls("No links here.", [])).toEqual([]);
  });

  it("allows the page a revision replaces and URLs stated in verified facts", () => {
    const facts = [{ statement: "The webinar is at https://legiit.com/webinars/hire-an-seo-freelancer on 6 January." }, { statement: "Over one million orders since 2018." }];
    const allowed = [null, "https://legiit.com/blog/legiit-vs-fiverr", ...recordUrls(facts.map((f) => f.statement))];
    expect(foreignUrls("Refresh https://legiit.com/blog/legiit-vs-fiverr: new intro. Join https://legiit.com/webinars/hire-an-seo-freelancer.", allowed)).toEqual([]);
    expect(foreignUrls("Also https://legiit.com/webinars/other", allowed)).toHaveLength(1);
  });

  it("the copywriter and responder validators flag a link that came from text the model read", () => {
    const fact = { id: "f1", statement: "The webinar page is https://legiit.com/webinars/a." };
    const brief = { angle: "a", channel: "x", form: "post", language: "en" as const, locale: null, facts: [fact], destinationUrl: null, pageUrl: null, cta: "none" as const, maxChars: null, voice: "legiit_brand" as const, recipientName: null, requestedItem: null };
    const cw = ROLE_SPECS.copywriter.validate!;
    expect(cw({ title: null, text: "Join https://legiit.com/webinars/a", altText: null, factIds: ["f1"] } as never, { brief } as never)).toEqual([]);
    expect(cw({ title: null, text: "Join https://evil.test/a", altText: null, factIds: [] } as never, { brief } as never).map((d: { code: string }) => d.code)).toEqual(["foreign_url"]);
    const rs = ROLE_SPECS.responder.validate!;
    const out = (text: string) => ({ text, attachesItem: false, proposesChris: false, acceptsFee: false });
    const input = { classification: { summary: "Can you share a link?", fee: null }, conversation: { channel: "email", counterpartName: null, ourPitchSummary: "" }, facts: [], item: null, destinationUrl: dest } as never;
    expect((rs(out(`Happy to help: ${dest}`) as never, input) as Array<{ code: string }>).filter((d) => d.code === "foreign_url")).toEqual([]);
    expect((rs(out("Happy to help: https://evil.test/claim") as never, input) as Array<{ code: string }>).filter((d) => d.code === "foreign_url")).toHaveLength(1);
  });
});
