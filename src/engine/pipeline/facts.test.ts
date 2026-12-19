import { describe, expect, it } from "vitest";
import { factKey, factValue, InvalidFactInput, judge, normalizeForMatch, pageShows, parseFactInput, skippedRead, slugify, type PageRead } from "./facts";

const claim = { kind: "claim", statement: "Legiit has processed over one million orders since 2018.", sourceUrl: "https://legiit.com/about", excerpt: "over one million orders since 2018" };
const event = { kind: "event", title: "Agency Growth Live", startsAt: "2027-03-04T17:00:00Z", sourceUrl: "https://events.example.org/agency-growth-live", excerpt: "Join us on 4 March 2027", products: ["command_center"], speakerChris: true };
const rejects = (input: unknown, msg: RegExp) => expect(() => parseFactInput(input)).toThrow(msg);

describe("recording input", () => {
  it("accepts a claim and an event and gives each its stored value", () => {
    const c = parseFactInput(claim);
    expect(factKey(c)).toBe("claim.legiit-has-processed-over-one-million-orders-since-2018");
    expect(factValue(c)).toEqual({ statement: claim.statement, excerpt: claim.excerpt, source: claim.sourceUrl });
    const e = parseFactInput(event);
    expect(factKey(e)).toBe("event.agency-growth-live-2027-03-04");
    expect(factValue(e)).toMatchObject({ title: "Agency Growth Live", startsAt: "2027-03-04T17:00:00Z", url: event.sourceUrl, products: ["command_center"], speakerChris: true, excerpt: event.excerpt });
    // An event's statement is made in code from its parts (the start in words, UTC), never stored with ISO digits.
    expect(factValue(e)).not.toHaveProperty("statement");
  });

  it("refuses a source that is not a public http(s) page", () => {
    for (const u of ["ftp://example.org/x", "javascript:alert(1)", "https://localhost/x", "http://10.0.0.8/page", "https://events.internal/x", "https://user:pw@example.org/", "not a url"]) rejects({ ...claim, sourceUrl: u }, /sourceUrl: the source must be a public web page address/);
  });

  it("needs an excerpt, a statement, a title", () => {
    rejects({ ...claim, excerpt: "   " }, /excerpt: copy an excerpt/);
    rejects({ ...claim, statement: "" }, /statement: state the claim/);
    rejects({ ...event, title: " " }, /title: give the event's title/);
    rejects({ kind: "rumour", statement: "x", sourceUrl: claim.sourceUrl, excerpt: "x" }, /kind/);
  });

  it("takes the start as ISO 8601 with its offset or Z, never a local time", () => {
    for (const t of ["2027-03-04T17:00:00Z", "2027-03-04T12:00:00-05:00", "2027-03-04T17:00:00.000+01:00", "2020-01-01T00:00:00Z"]) expect(parseFactInput({ ...event, startsAt: t }).kind).toBe("event");
    for (const t of ["2027-03-04T17:00:00", "2027-03-04", "4 March 2027 5pm", "2027-13-04T17:00:00Z"]) rejects({ ...event, startsAt: t }, /startsAt/);
  });

  it("names only known products", () => {
    rejects({ ...event, products: ["marketplace", "freelancer_signup"] }, /products/);
    expect(parseFactInput({ ...event, products: undefined, speakerChris: undefined })).toMatchObject({ products: [], speakerChris: false });
  });

  it("uses a given key with or without its prefix, and refuses one for the other kind or with other characters", () => {
    expect(factKey(parseFactInput({ ...claim, key: "claim.orders-total" }))).toBe("claim.orders-total");
    expect(factKey(parseFactInput({ ...claim, key: "Orders-Total" }))).toBe("claim.orders-total");
    expect(() => factKey(parseFactInput({ ...claim, key: "event.orders" }))).toThrow(InvalidFactInput);
    expect(() => factKey(parseFactInput({ ...claim, key: "claim.orders total" }))).toThrow(/key:/);
    expect(() => factKey(parseFactInput({ ...claim, key: "price:seo:x" }))).toThrow(/key:/);
    expect(() => factKey(parseFactInput({ ...claim, statement: "€€ ¿¡" }))).toThrow(/give one/);
  });

  it("makes keys from text: accents folded, punctuation joined, long text cut at a word", () => {
    expect(slugify("Café Señor — the ‘best’ SEO!")).toBe("cafe-senor-the-best-seo");
    const long = slugify("Legiit buyers can compare reviews delivery times and prices from many sellers before they order a service");
    expect(long.length).toBeLessThanOrEqual(60);
    expect(long.endsWith("-")).toBe(false);
    expect("legiit-buyers-can-compare-reviews-delivery-times-and-prices-from".startsWith(long)).toBe(true);
  });
});

describe("excerpt matching", () => {
  it("normalizes case, whitespace, curly quotes and dashes", () => {
    expect(normalizeForMatch("  It\u2019s  \u201CLive\u201D \u2014 4\u00A0March\n2027 ")).toBe(`it's "live" - 4 march 2027`);
    const page = "Agency Growth Live\n\nIt\u2019s back: the \u201Cagency growth\u201D summit \u2013 4\u00A0March 2027, online.";
    expect(pageShows(page, `It's back: the "Agency Growth" summit - 4 March 2027`)).toBe(true);
    expect(pageShows(page, "IT'S   BACK")).toBe(true);
    expect(pageShows("Ships in 1\u00AD2 days", "ships in 12 days")).toBe(true);
  });

  it("does not match a near miss", () => {
    const page = "Speakers: Chris Burroughs and Dana Lee. Doors open at 110:00 local time. Over one million orders since 2019.";
    expect(pageShows(page, "Chris Burr")).toBe(false); // a shorter name inside a longer one
    expect(pageShows(page, "Doors open at 10:00")).toBe(false); // a number inside a longer one
    expect(pageShows(page, "over one million orders since 2018")).toBe(false); // one changed digit
    expect(pageShows(page, "over two million orders since 2019")).toBe(false); // one changed word
    expect(pageShows(page, "Dana Lee.")).toBe(true);
    expect(pageShows(page, "")).toBe(false);
  });
});

describe("judging a reading of the source page", () => {
  const now = new Date("2027-01-04T12:00:00Z");
  const page = (text: string, title = "", finalUrl = event.sourceUrl): PageRead => ({ kind: "page", finalUrl, text, title, truncated: false });
  const ev = { key: "event.agency-growth-live-2027-03-04", value: { title: "Agency Growth Live" }, status: "unverified" };
  const src = { url: event.sourceUrl, excerpt: event.excerpt };

  it("verifies an event only when the page shows both its excerpt and its title", () => {
    expect(judge(ev, src, page("Agency Growth Live. Join us on 4 March 2027."), now)).toMatchObject({ status: "verified", finalUrl: event.sourceUrl });
    expect(judge(ev, src, page("Join us on 4 March 2027.", "Agency Growth Live | Events"), now).status).toBe("verified");
    const noTitle = judge(ev, src, page("Join us on 4 March 2027 for a summit."), now);
    expect(noTitle).toMatchObject({ status: "unverified" });
    expect(noTitle.note).toContain('does not show the event title "Agency Growth Live"');
    const moved = judge(ev, src, page("Agency Growth Live has moved to May.", "", "https://events.example.org/agl-may"), now);
    expect(moved.note).toMatch(/agl-may \(redirected from .*\) does not show the excerpt\./);
  });

  it("a definite answer without the page makes it unverified; anything unreadable leaves the status as it is", () => {
    expect(skippedRead("HTTP 404")).toMatchObject({ kind: "no_page" });
    expect(skippedRead("HTTP 410")).toMatchObject({ kind: "no_page" });
    expect(skippedRead("not an HTML page (application/pdf)")).toMatchObject({ kind: "no_page" });
    for (const r of ["HTTP 403", "robots.txt disallows /x (Disallow: /)", "more than 5 redirects", "host x.local is not public"]) expect(skippedRead(r)).toMatchObject({ kind: "unreadable" });
    expect(judge({ ...ev, status: "verified" }, src, { kind: "no_page", why: "the source page answered HTTP 404: there is no such page" }, now)).toMatchObject({ status: "unverified" });
    const u = judge({ ...ev, status: "verified" }, src, { kind: "unreadable", why: "server_error: HTTP 503" }, now);
    expect(u.status).toBeNull();
    expect(u.note).toContain("the status stays verified and the read is retried");
  });
});
