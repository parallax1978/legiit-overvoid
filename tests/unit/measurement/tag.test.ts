/**
 * The tag's release file, run unchanged in a minimal browser: contract v1 events, consent behaviour (no identifier
 * without granted consent; denied removes them), new and returning visitors, landing detection, engagement readings,
 * campaign parameters, prerendering. Every event it sends passes the server's contract validation.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { FakeBrowser, RELEASE_TAG } from "../../support/fake-browser";
import { parseEvent } from "../../../src/measurement/contract";
import { buildTag } from "../../../packages/tracking-tag/build";
import { readConsent, TAG_DEFAULTS, TAG_DEFAULT_VALUES } from "@overvoid/tracking-tag";

const LANDING = "https://legiit.com/categories/seo?utm_source=overvoid&utm_medium=x&utm_campaign=03&ov_c=wo-1&ref=abc#reviews";
const GRANTED = [["consent", "default", { analytics_storage: "granted" }]];

function allValid(b: FakeBrowser) {
  for (const e of b.events()) {
    const r = parseEvent(e);
    expect(r.ok, JSON.stringify(r)).toBe(true);
  }
}

describe("tracking tag release", () => {
  it("is the build of the current source", async () => {
    expect(readFileSync(RELEASE_TAG, "utf8")).toBe(await buildTag());
  }, 60_000);

  it("without a consent signal sends no identifier, writes no cookie, and still measures the landing", () => {
    const b = new FakeBrowser();
    const page = b.open(LANDING, { referrer: "https://t.co/abc?x=1" });
    page.leaveAfter(14.2);
    const [pv] = b.events("page_view");
    expect(pv).toMatchObject({ v: 1, source: "tag", type: "page_view", consent: "unknown", landing: true, referrer: "https://t.co/abc", page_url: "https://legiit.com/categories/seo?utm_source=overvoid&utm_medium=x&utm_campaign=03&ov_c=wo-1&ref=abc" });
    expect(pv.campaign).toEqual({ utm_source: "overvoid", utm_medium: "x", utm_campaign: "03", ov_c: "wo-1" });
    expect(pv.session_key).toBeUndefined();
    expect(pv.visitor).toBeUndefined();
    const [eng] = b.events("engagement");
    expect(eng).toMatchObject({ page_event_id: pv.event_id, engaged_seconds: 14.2, consent: "unknown" });
    expect(eng.session_key).toBeUndefined();
    expect(b.cookieWrites).toEqual([]);
    expect(b.beacons.every((x) => x.url === b.endpoint)).toBe(true);
    allValid(b);
  });

  it("with consent granted marks a first visit new, a later visit returning, and keeps one session key per visit", () => {
    const b = new FakeBrowser();
    const first = b.open(LANDING, { referrer: "https://www.youtube.com/", dataLayer: GRANTED });
    const pv1 = b.events("page_view")[0];
    expect(pv1).toMatchObject({ consent: "granted", landing: true, visitor: { seen_before: false } });
    expect(typeof pv1.session_key).toBe("string");
    expect(b.cookieWrites.find((c) => c.startsWith("_ov_v=1;"))).toContain(`Max-Age=${TAG_DEFAULT_VALUES.visitorCookieDays * 86400}`);
    expect(b.cookieWrites.find((c) => c.startsWith("_ov_s="))).toContain(`Max-Age=${TAG_DEFAULT_VALUES.sessionTimeoutMinutes * 60}`);
    expect(b.cookieWrites.every((c) => c.includes("Secure") && c.includes("SameSite=Lax"))).toBe(true);
    first.leaveAfter(3);

    // An internal navigation continues the visit: not a landing, same session.
    b.open("https://legiit.com/services/seo-audit", { referrer: "https://legiit.com/categories/seo", dataLayer: GRANTED }).leaveAfter(20);
    const pv2 = b.events("page_view")[1];
    expect(pv2).toMatchObject({ landing: false, session_key: pv1.session_key });
    expect(pv2.visitor).toBeUndefined();

    // A day later the same browser arrives again from outside: returning, with a new session key.
    b.advance(86_400);
    b.open(LANDING, { referrer: "https://www.google.com/", dataLayer: GRANTED });
    const pv3 = b.events("page_view")[2];
    expect(pv3).toMatchObject({ landing: true, visitor: { seen_before: true } });
    expect(pv3.session_key).not.toBe(pv1.session_key);
    // The visitor marker was set once and never extended.
    expect(b.cookieWrites.filter((c) => c.startsWith("_ov_v=")).length).toBe(1);
    allValid(b);
  });

  it("removes its cookies when consent is denied and sends no identifier", () => {
    const b = new FakeBrowser();
    b.open(LANDING, { dataLayer: GRANTED });
    expect(b.cookies.has("_ov_v")).toBe(true);
    b.open(LANDING, { consent: "denied" });
    expect(b.cookies.has("_ov_v")).toBe(false);
    expect(b.cookies.has("_ov_s")).toBe(false);
    const last = b.events("page_view").at(-1);
    expect(last.consent).toBe("denied");
    expect(last.session_key).toBeUndefined();
  });

  it("takes consent given on the landing page into that page's engagement reading", () => {
    const b = new FakeBrowser();
    const page = b.open(LANDING, { referrer: "", dataLayer: [["consent", "default", { analytics_storage: "denied" }]] });
    expect(b.events("page_view")[0]).toMatchObject({ consent: "denied", landing: true });
    page.consentUpdate("granted");
    page.leaveAfter(30);
    const eng = b.events("engagement")[0];
    expect(eng).toMatchObject({ consent: "granted", visitor: { seen_before: false } });
    expect(typeof eng.session_key).toBe("string");
    allValid(b);
  });

  it("reads consent from the site's explicit signal first and ignores region-specific defaults", () => {
    expect(readConsent({ overvoidConsent: "granted", dataLayer: [] })).toBe("granted");
    expect(readConsent({ dataLayer: [["consent", "default", { analytics_storage: "denied", region: ["ES"] }]] })).toBe("unknown");
    expect(readConsent({ dataLayer: [["consent", "default", { analytics_storage: "denied" }], ["consent", "update", { analytics_storage: "granted" }]] })).toBe("granted");
    expect(readConsent({ dataLayer: [{ event: "gtm.js" }] })).toBe("unknown");
    expect(readConsent({})).toBe("unknown");
  });

  it("counts no landing for a reload, a back navigation or an internal referrer, and waits for a prerendered page to open", () => {
    const b = new FakeBrowser();
    b.open(LANDING, { navType: "reload", referrer: "https://t.co/x" });
    b.open(LANDING, { navType: "back_forward", referrer: "https://t.co/x" });
    b.open("https://legiit.com/a", { referrer: "https://www.legiit.com/b" });
    expect(b.events("page_view").map((e) => e.landing)).toEqual([false, false, false]);
    const pre = b.open(LANDING, { prerendering: true, referrer: "https://www.google.com/" });
    expect(b.events("page_view").length).toBe(3);
    pre.activate();
    expect(b.events("page_view").at(-1)).toMatchObject({ landing: true });
  });

  it("sends one engagement reading per increase, cumulative per page", () => {
    const b = new FakeBrowser();
    const page = b.open(LANDING);
    b.advance(4);
    page.hide();
    b.advance(100); // hidden time does not count
    page.show();
    b.advance(8);
    page.hide();
    page.hide();
    expect(b.events("engagement").map((e) => e.engaged_seconds)).toEqual([4, 12]);
  });

  it("documents the basis of its default settings", () => {
    expect(TAG_DEFAULTS.sessionTimeoutMinutes.source.url).toMatch(/^https:\/\/support\.google\.com\/analytics/);
    expect(TAG_DEFAULTS.visitorCookieDays.source.url).toMatch(/^https:\/\/www\.cnil\.fr\//);
    expect(TAG_DEFAULTS.visitorCookieDays.value).toBeLessThanOrEqual(365 + 28);
  });
});
