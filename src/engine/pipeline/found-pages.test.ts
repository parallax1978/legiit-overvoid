import { describe, expect, it } from "vitest";
import { normalizePageUrl } from "./found-pages";

describe("the page a found URL stands for", () => {
  it("drops the fragment and the utm_* parameters answer engines add, and keeps every other parameter", () => {
    expect(normalizePageUrl("https://guide.example/seo-vendors?utm_source=chatgpt.com#vendors")).toBe("https://guide.example/seo-vendors");
    expect(normalizePageUrl(" https://guide.example/list?page=2&utm_medium=x ")).toBe("https://guide.example/list?page=2");
    expect(normalizePageUrl("HTTPS://Guide.Example/List")).toBe("https://guide.example/List");
  });
  it("refuses what the public fetcher may not read", () => {
    for (const u of ["ftp://guide.example/", "http://localhost/", "http://10.0.0.1/", "https://user:pw@guide.example/", "https://guide.example:8443/", "not a url", "", 7]) expect(normalizePageUrl(u)).toBeNull();
  });
  it("never takes Legiit's own pages, or pages on networks read only through their APIs, as prospects", () => {
    for (const u of ["https://legiit.com/categories/seo", "https://www.legiit.com/", "https://blog.legiit.net/old", "https://legiitleads.com/", "https://www.reddit.com/r/SEO/comments/abc/", "https://t.co/xyz", "https://youtu.be/abc", "https://www.youtube.com/watch?v=abc", "https://bsky.app/profile/a", "https://www.linkedin.com/in/a"]) expect(normalizePageUrl(u)).toBeNull();
    expect(normalizePageUrl("https://notlegiit.com.example/")).toBe("https://notlegiit.com.example/");
  });
});
