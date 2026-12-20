/**
 * The pure parts of counting one real visit once (src/measurement/visit-sources.ts): the site a URL is on, which
 * source's visits count where two sources cover the same days of a site, and the attributable paths a delivered piece
 * of work actually carries. The database side (overlap, replay, missing coverage, two different visits) is in
 * tests/db/visit-sources.test.ts.
 */
import { describe, expect, it } from "vitest";
import { convertDays, dayIn, dayStartIn, mergeRanges, precedenceFor, PRECEDENCE_KEY, resolveSite, siteOf, trackedPaths } from "../../../src/measurement/visit-sources";
import { seedChoices } from "../../../src/core/choice-seed";
import { validateChoice, type ChoiceReader, type OperatingChoice } from "../../../src/core/operating-choices";
import { trackedUrl } from "../../../src/engine/pipeline/produce";

const NOW = new Date("2027-01-04T12:00:00Z");
const HOST = { name: "test-host", minPulseSeconds: 60, maxFunctionSeconds: 300, source: { url: "https://vercel.com/docs/cron-jobs", title: "Cron jobs", readAt: "2026-12-19", applicability: "pulse minimum" } };

describe("siteOf", () => {
  it("is the lower-cased host without a leading www., for http(s) URLs only", () => {
    expect(siteOf("https://WWW.Legiit.com/categories/seo?ov_c=wo-1")).toBe("legiit.com");
    expect(siteOf("http://legiitleads.com/pricing")).toBe("legiitleads.com");
    expect(siteOf("https://blog.legiit.com/")).toBe("blog.legiit.com");
    for (const x of ["", "(not set)", "mailto:a@legiit.com", "legiit.com/no-scheme", null, undefined, 42]) expect(siteOf(x)).toBeNull();
  });
});

describe("resolveSite", () => {
  const P = ["tag", "clicky.visitors.read", "ga4.sessions.read"];

  it("where two ranked sources cover the same days, only the lower-ranked one's visits on those days are set aside", () => {
    const r = resolveSite(
      [
        { source: "ga4.sessions.read", first: "2027-01-01", last: "2027-01-10" },
        { source: "tag", first: "2027-01-05", last: "2027-01-12" },
      ],
      P,
    );
    expect(r).toEqual({ suppressed: { "ga4.sessions.read": [["2027-01-05", "2027-01-10"]] }, unresolved: [] });
  });

  it("sources whose days do not meet, and a single source, set nothing aside", () => {
    expect(resolveSite([{ source: "ga4.sessions.read", first: "2027-01-01", last: "2027-01-04" }, { source: "tag", first: "2027-01-05", last: "2027-01-12" }], P)).toEqual({ suppressed: {}, unresolved: [] });
    expect(resolveSite([{ source: "ga4.sessions.read", first: "2027-01-01", last: "2027-01-04" }], P)).toEqual({ suppressed: {}, unresolved: [] });
  });

  it("three overlapping sources: each counts only where no higher-ranked source covers the day", () => {
    const r = resolveSite(
      [
        { source: "ga4.sessions.read", first: "2027-01-01", last: "2027-01-20" },
        { source: "clicky.visitors.read", first: "2027-01-03", last: "2027-01-15" },
        { source: "tag", first: "2027-01-10", last: "2027-01-20" },
      ],
      P,
    );
    expect(r.suppressed).toEqual({ "ga4.sessions.read": [["2027-01-03", "2027-01-20"]], "clicky.visitors.read": [["2027-01-10", "2027-01-15"]] });
    expect(r.unresolved).toEqual([]);
  });

  it("a source the precedence does not list never wins over one it lists; two unlisted sources leave the overlap unknown", () => {
    expect(resolveSite([{ source: "fixture", first: "2027-01-01", last: "2027-01-10" }, { source: "ga4.sessions.read", first: "2027-01-05", last: "2027-01-06" }], P)).toEqual({ suppressed: { fixture: [["2027-01-05", "2027-01-06"]] }, unresolved: [] });
    const r = resolveSite([{ source: "a.read", first: "2027-01-01", last: "2027-01-10" }, { source: "b.read", first: "2027-01-05", last: "2027-01-12" }], P);
    expect(r.suppressed).toEqual({ "a.read": [["2027-01-05", "2027-01-10"]], "b.read": [["2027-01-05", "2027-01-10"]] });
    expect(r.unresolved).toEqual([{ from: "2027-01-05", to: "2027-01-10", sources: ["a.read", "b.read"] }]);
    // With no precedence recorded at all, nothing is ranked: any overlap reads unknown rather than counting twice.
    expect(resolveSite([{ source: "tag", first: "2027-01-01", last: "2027-01-02" }, { source: "ga4.sessions.read", first: "2027-01-02", last: "2027-01-03" }], []).unresolved).toEqual([{ from: "2027-01-02", to: "2027-01-02", sources: ["ga4.sessions.read", "tag"] }]);
  });

  it("a source that reports days in its own time zone is compared on the days the other source's coverage touches, so a visit both saw never counts twice", () => {
    // The tag (UTC) starts on 6 January. 00:00 UTC that day is 19:00 on 5 January in New York, so GA4's 5 January (its
    // property's day) may hold a session the tag timed on 6 January: that day is set aside too.
    const ny = resolveSite(
      [
        { source: "ga4.sessions.read", first: "2027-01-01", last: "2027-01-05", calendar: "America/New_York" },
        { source: "tag", first: "2027-01-06", last: "2027-01-06", calendar: "UTC" },
      ],
      P,
    );
    expect(ny.suppressed).toEqual({ "ga4.sessions.read": [["2027-01-05", "2027-01-05"]] });
    // East of UTC the edge falls the other way: the tag's last UTC day reaches into Berlin's next day.
    const berlin = resolveSite(
      [
        { source: "ga4.sessions.read", first: "2027-01-01", last: "2027-01-20", calendar: "Europe/Berlin" },
        { source: "tag", first: "2027-01-06", last: "2027-01-10", calendar: "UTC" },
      ],
      P,
    );
    expect(berlin.suppressed).toEqual({ "ga4.sessions.read": [["2027-01-06", "2027-01-11"]] });
    // Same calendar on both sides (unset reads as UTC): exactly the shared days, as before.
    expect(resolveSite([{ source: "ga4.sessions.read", first: "2027-01-01", last: "2027-01-10", calendar: "UTC" }, { source: "tag", first: "2027-01-05", last: "2027-01-12" }], P).suppressed).toEqual({ "ga4.sessions.read": [["2027-01-05", "2027-01-10"]] });
    // A reporting zone nobody recorded is bounded by the widest offsets in use: a day either side.
    expect(resolveSite([{ source: "ga4.sessions.read", first: "2027-01-01", last: "2027-01-20", calendar: null }, { source: "tag", first: "2027-01-06", last: "2027-01-10" }], P).suppressed).toEqual({ "ga4.sessions.read": [["2027-01-05", "2027-01-11"]] });
  });

  it("converts days between calendars by the instants they share, across a daylight-saving change", () => {
    expect(dayIn(Date.parse("2027-01-06T02:00:00Z"), "America/New_York")).toBe("2027-01-05");
    expect(new Date(dayStartIn("2027-01-05", "America/New_York")).toISOString()).toBe("2027-01-05T05:00:00.000Z");
    expect(new Date(dayStartIn("2027-07-05", "America/New_York")).toISOString()).toBe("2027-07-05T04:00:00.000Z");
    expect(new Date(dayStartIn("2027-03-14", "America/New_York")).toISOString()).toBe("2027-03-14T05:00:00.000Z"); // the change is at 02:00 local
    expect(convertDays(["2027-01-05", "2027-01-05"], "America/New_York", "UTC")).toEqual(["2027-01-05", "2027-01-06"]);
    expect(convertDays(["2027-01-06", "2027-01-06"], "UTC", "America/New_York")).toEqual(["2027-01-05", "2027-01-06"]);
    expect(convertDays(["2027-01-06", "2027-01-08"], "Asia/Tokyo", "Asia/Tokyo")).toEqual(["2027-01-06", "2027-01-08"]);
  });

  it("mergeRanges joins overlapping and adjacent days", () => {
    expect(mergeRanges([["2027-01-05", "2027-01-06"], ["2027-01-01", "2027-01-02"], ["2027-01-03", "2027-01-04"], ["2027-01-06", "2027-01-08"], ["2027-01-10", "2027-01-10"]])).toEqual([["2027-01-01", "2027-01-08"], ["2027-01-10", "2027-01-10"]]);
  });
});

describe("the precedence choice", () => {
  const seeded = seedChoices(HOST, "simulated", "install", NOW).filter((c) => c.key === PRECEDENCE_KEY);

  it("is seeded once, globally, with a complete recorded basis, ranking the per-visit sources before GA4's aggregates", () => {
    expect(seeded).toHaveLength(1);
    expect(seeded[0]).toMatchObject({ scope: "global", value: ["tag", "clicky.visitors.read", "ga4.sessions.read"], status: "labelled_assumption" });
    expect(validateChoice(seeded[0]!)).toEqual([]);
  });

  it("a site record takes precedence over the global one", () => {
    const site: OperatingChoice = { ...seeded[0]!, scope: "site:legiitleads.com", value: ["ga4.sessions.read", "tag"] };
    const reader: ChoiceReader = { get: <V>(key: string, scope: string) => [seeded[0]!, site].find((c) => c.key === key && c.scope === scope) as OperatingChoice<V> | undefined };
    expect(precedenceFor(reader, "legiitleads.com", NOW, "other")).toEqual(["ga4.sessions.read", "tag"]);
    expect(precedenceFor(reader, "legiit.com", NOW, "other")).toEqual(["tag", "clicky.visitors.read", "ga4.sessions.read"]);
    expect(precedenceFor({ get: () => undefined }, "legiit.com", NOW, "other")).toEqual([]);
  });
});

describe("trackedPaths: the attributable paths delivered content carries", () => {
  const wo = "wo-123";
  const link = trackedUrl("https://legiit.com/categories/seo", { id: wo, channel: "x", family: "09-organic-social" });

  it("finds this work order's tracked links anywhere in the delivered payload", () => {
    const payload = { text: `Hire an SEO freelancer: ${link}.`, links: [link], ctas: [{ href: link }], request: { body: `<a href="${link.replace(/&/g, "&amp;")}">Hire</a>` } };
    expect(trackedPaths(payload, wo)).toEqual([link]);
  });

  it("a link of another work order, an untracked link and a planned destination the content left out are not paths", () => {
    const other = trackedUrl("https://legiit.com/categories/seo", { id: "wo-999", channel: "x", family: "09-organic-social" });
    expect(trackedPaths({ text: `See ${other} and https://legiit.com/categories/seo`, links: [], destinations: [] }, wo)).toEqual([]);
    expect(trackedPaths({ text: "A link-free post", links: [], request: { link: null } }, wo)).toEqual([]);
    expect(trackedPaths(null, wo)).toEqual([]);
  });
});
