import { describe, expect, it } from "vitest";
import { destinationHealth, droppedParameters, type RenderedPage } from "./ops";

const page = (url: string, finalUrl: string): RenderedPage => ({ url, finalUrl, redirectChain: finalUrl === url ? [] : [finalUrl], title: "SEO audit", mainOffer: "Order an audit", primaryCtas: [], navLinks: [], inventory: { count: null, empty: null }, soft404: false, loginGated: false, appShellEmpty: false });

describe("a link's own parameters must reach the page", () => {
  it("keeps a destination healthy when a redirect carries every parameter (others may be added)", () => {
    expect(droppedParameters("https://legiit.com/a/s?ref=a7", "https://legiit.com/a/s-new?ref=a7&lang=en")).toEqual([]);
    expect(destinationHealth(page("https://legiit.com/a/s?ref=a7", "https://legiit.com/a/s-new?ref=a7"), "legiit_com")).toEqual({ status: "healthy", failure: null });
  });
  it("fails a destination whose redirect drops or changes a parameter", () => {
    expect(droppedParameters("https://legiit.com/a/s?ref=a7&utm_source=x", "https://legiit.com/a/s-new?ref=b1")).toEqual(["ref", "utm_source"]);
    const h = destinationHealth(page("https://legiit.com/a/s?ref=a7", "https://legiit.com/a/s-new"), "legiit_com");
    expect(h.status).toBe("failing");
    expect(h.failure).toMatch(/drops the link's ref parameter/);
  });
  it("ignores URLs without parameters", () => {
    expect(droppedParameters("https://legiit.com/a/s", "https://legiit.com/a/s-new")).toEqual([]);
  });
});
