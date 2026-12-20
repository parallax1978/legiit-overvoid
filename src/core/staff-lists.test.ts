import { describe, expect, it } from "vitest";
import { STAFF_LISTS, parseListText, staffList, validateStaffList } from "./staff-lists";
import { categoryFromUrl } from "../legiit/categories";

describe("staff lists (task 19)", () => {
  it("reads one item per line, trimmed, blank lines dropped, repeats kept once", () => {
    expect(parseListText(" hire a copywriter \r\n\r\nHire a copywriter\nlogo design help\n")).toEqual(["hire a copywriter", "logo design help"]);
  });
  it("refuses non-web addresses, credentials in an address, recruitment wording and oversized lists", () => {
    const pages = staffList("watched_pages")!;
    expect(validateStaffList(pages, ["https://example.org/a", "http://example.org/b"])).toEqual([]);
    expect(validateStaffList(pages, ["example.org/a", "javascript:alert(1)", "https://user:pw@example.org/"])).toEqual([
      "Line 1 is not a web address (https://…).",
      "Line 2 is not a web address (https://…).",
      "Line 3 carries a user name or password; list public pages only.",
    ]);
    const queries = staffList("listening_queries")!;
    expect(validateStaffList(queries, ["need an seo agency", "hire a freelance writer"])).toEqual([]);
    expect(validateStaffList(queries, ["become a seller on legiit"])[0]).toMatch(/^Line 1 looks for people seeking freelance or seller work/);
    expect(validateStaffList(queries, Array.from({ length: queries.maxItems + 1 }, (_, i) => `query ${i}`))[0]).toMatch(/holds at most 100 items/);
    expect(validateStaffList(queries, ["x".repeat(queries.maxLength + 1)])).toEqual([`Line 1 is longer than ${queries.maxLength} characters.`]);
  });
  it("every URL list names the source kind it configures", () => {
    expect(STAFF_LISTS.filter((l) => l.kind === "url").map((l) => l.sourceKind)).toEqual(["web.prospects", "podcast.feed", "podcast.shows", "events.speaking"]);
    expect(STAFF_LISTS.filter((l) => l.kind === "text").every((l) => l.sourceKind === null)).toBe(true);
  });
});

describe("Legiit category directory from the sitemap (task 19)", () => {
  it("keys categories and subcategories by their URL path and names them from the slug only", () => {
    expect(categoryFromUrl("https://legiit.com/categories/web-development")).toEqual({ key: "category:web-development", name: "web development", level: "category", parent: null, path: "/categories/web-development" });
    expect(categoryFromUrl("https://legiit.com/categories/SEO/Link-Building/")).toMatchObject({ key: "category:seo/link-building", name: "link building", level: "subcategory", parent: "seo" });
    expect(categoryFromUrl("https://legiit.com/hire/seo-audit")).toBeNull();
    expect(categoryFromUrl("https://legiit.com/categories/seo/a/b")).toBeNull();
    expect(categoryFromUrl("not a url")).toBeNull();
  });
});
