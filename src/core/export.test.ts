import { describe, expect, it } from "vitest";
import { cmsExport, csvCell, fileSlug, formulaLeading, toCsv } from "./export";

describe("spreadsheet-safe CSV (brief: protect exports against formula injection)", () => {
  it("neutralises every cell a spreadsheet would run as a formula, and nothing else", () => {
    for (const v of ["=1+1", "+cmd", "-2+3", "@SUM(A1)", "\t=x", "\r=x", "\uFF1D1+1", "=HYPERLINK(\"https://evil.test\",\"x\")"]) expect(formulaLeading(v)).toBe(true);
    for (const v of ["SEO", "1-2", "a=b", " =x", "", "https://legiit.com"]) expect(formulaLeading(v)).toBe(false);
    expect(csvCell("=1+1")).toBe("'=1+1");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell('=HYPERLINK("https://evil.test","x")')).toBe(`"'=HYPERLINK(""https://evil.test"",""x"")"`);
    expect(csvCell("-12")).toBe("'-12");
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell('say "hi", then\nleave')).toBe('"say ""hi"", then\nleave"');
    expect(csvCell(null)).toBe("");
    expect(csvCell(3)).toBe("3");
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"');
  });

  it("writes a header and one row per record with CRLF line ends and a byte order mark", () => {
    const out = toCsv([{ key: "a", label: "A" }, { key: "b", label: "=B" }], [{ a: "x", b: "+y" }, { a: null, b: "z" }]);
    expect(out).toBe("\uFEFFA,'=B\r\nx,'+y\r\n,z\r\n");
  });

  it("makes file names safe", () => {
    expect(fileSlug("Legiit vs Fiverr: for Agencies!")).toBe("legiit-vs-fiverr-for-agencies");
    expect(fileSlug("???")).toBe("export");
  });
});

describe("structured CMS export (brief section 4, editorial)", () => {
  const base = {
    workOrder: { id: "w1", family: "06-editorial", angle: "hire an SEO freelancer", channel: "blog", destinationUrl: "https://legiit.com/categories/seo", mentionTarget: null, language: "en" },
    version: { id: "v1", version: 2, content: { title: "How to hire an SEO freelancer", text: "Start at https://legiit.com/categories/seo. Over one million orders since 2018.", altText: "A checklist", hashtags: ["#seo", "hiring"] }, qualityPassed: true, createdAt: "2027-01-02T00:00:00.000Z" },
    facts: [{ key: "orders_total", value: "over one million orders since 2018", status: "verified", sources: [{ url: "https://legiit.com/about", readAt: "2026-12-19" }] }],
    delivered: false,
  };

  it("carries the CMS fields, links, sourced claims and a passing checklist, labelled assisted", () => {
    const e = cmsExport(base);
    expect(e).toMatchObject({ format: "overvoid.cms-export.v1", evidence: "assisted", title: "How to hire an SEO freelancer", slug: "how-to-hire-an-seo-freelancer", imageAlt: "A checklist", tags: ["seo", "hiring"], version: 2 });
    expect(e.body).toEqual({ format: "markdown", text: base.version.content.text });
    expect(e.links).toEqual([{ url: "https://legiit.com/categories/seo", internal: true }]);
    expect(e.claims).toEqual([{ key: "orders_total", value: "over one million orders since 2018", status: "verified", sources: [{ url: "https://legiit.com/about", readAt: "2026-12-19" }] }]);
    expect(e.checklist.every((c) => c.ok)).toBe(true);
    expect(e.note).toMatch(/does not count an export as a delivery/);
  });

  it("fails the checklist for an unpassed version, an unsourced claim and a foreign link", () => {
    const e = cmsExport({
      ...base,
      version: { ...base.version, qualityPassed: false, content: { ...base.version.content, text: "See https://elsewhere.test/x for more." } },
      facts: [{ key: "vetting", value: "55-point vetting", status: "conflict", sources: [] }],
    });
    const failed = e.checklist.filter((c) => !c.ok).map((c) => c.item);
    expect(failed).toEqual(["Automated checks and review passed", "Every claim is a verified fact with a source", "Links stay on the planned destination or legiit.com"]);
    expect(e.links).toEqual([{ url: "https://elsewhere.test/x", internal: false }]);
  });
});
