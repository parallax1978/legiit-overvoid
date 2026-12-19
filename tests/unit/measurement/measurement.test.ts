/**
 * Event contract v1 validation, ingest classification (prefetch, crawlers, previews, scanners), short-link codes with
 * their collision analysis, link targets, QR round trip, and the pure tag-visit derivation.
 */
import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import { parseEvent } from "../../../src/measurement/contract";
import { classifyRequest, classifyUserAgent, UA_PATTERNS } from "../../../src/measurement/classify";
import { CODE_ALPHABET, CODE_LENGTH, LINK_VOLUME_CEILING, checkTarget, codeLengthFor, expectedCollisions, generateCode, normalizeCode, perDrawCollision, shortLinkBase } from "../../../src/measurement/codes";
import { qrForLink } from "../../../src/measurement/qr";
import { normalizeOrigin, readMeasurementConfig } from "../../../src/measurement/port";
import { tagVisitItem, type StoredTagEvent } from "../../../src/engine/pipeline/tag-visits";
import { classifyVisit } from "../../../src/engine/pipeline/visits";
import { QUALIFIED_VISIT_V1 } from "../../../src/db/bootstrap";

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function pageView(over: Record<string, unknown> = {}) {
  return { v: 1, event_id: randomUUID(), source: "tag", type: "page_view", occurred_at: "2027-01-04T12:00:00.000Z", consent: "unknown", page_url: "https://legiit.com/?ov_c=wo-1", referrer: null, campaign: { ov_c: "wo-1" }, tag_version: "1.0.0", landing: true, ...over };
}

describe("event contract v1", () => {
  it("accepts page views and engagement readings", () => {
    expect(parseEvent(pageView()).ok).toBe(true);
    const eng = { ...pageView(), type: "engagement", page_event_id: randomUUID(), engaged_seconds: 12.5 } as Record<string, unknown>;
    delete eng.landing;
    expect(parseEvent(eng).ok).toBe(true);
    expect(parseEvent(pageView({ consent: "granted", session_key: randomUUID(), visitor: { seen_before: true }, occurred_at: "2027-01-04T13:00:00+01:00" })).ok).toBe(true);
  });

  it("rejects malformed events with a reason", () => {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [pageView({ v: 2 }), /^v:/],
      [pageView({ event_id: "not-a-uuid" }), /^event_id:/],
      [pageView({ page_url: "javascript:alert(1)" }), /^page_url:/],
      [pageView({ page_url: "https://legiit.com/" + "a".repeat(8001) }), /^page_url:/],
      [pageView({ consent: "yes" }), /^consent:/],
      [pageView({ source: "redirect" }), /^source:/],
      [pageView({ email: "someone@example.com" }), /unrecognized/i],
      [pageView({ campaign: { gclid: "x" } }), /^campaign/],
      [pageView({ landing: undefined }), /^landing:/],
      [pageView({ type: "purchase" }), /^type:/],
      [{ ...pageView(), type: "engagement", page_event_id: randomUUID(), engaged_seconds: -1 }, /engaged_seconds|landing/],
    ];
    for (const [ev, re] of cases) {
      const r = parseEvent(ev);
      expect(r.ok, JSON.stringify(ev).slice(0, 80)).toBe(false);
      if (!r.ok) expect(r.reason).toMatch(re);
    }
    expect(parseEvent("text").ok).toBe(false);
    expect(parseEvent(null).ok).toBe(false);
  });

  it("accepts the test payload the integration note gives Legiit's developers", () => {
    const readme = readFileSync(path.resolve(import.meta.dirname, "../../../packages/tracking-tag/README.md"), "utf8");
    const sample = readme.match(/--data '(\{.*\})'/)?.[1];
    expect(sample).toBeTruthy();
    expect(parseEvent(JSON.parse(sample!)).ok).toBe(true);
  });

  it("removes identifiers that arrive without granted consent", () => {
    const r = parseEvent(pageView({ consent: "unknown", session_key: randomUUID(), visitor: { seen_before: true } }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.event.session_key).toBeUndefined();
      expect(r.event.visitor).toBeUndefined();
      expect(r.stripped).toEqual(["session_key", "visitor"]);
    }
  });
});

describe("ingest classification", () => {
  const req = (headers: Record<string, string>, method = "POST") => new Request("https://overvoid.example/api/events", { method, headers });
  it("recognises what the request proves", () => {
    expect(classifyRequest(req({ "user-agent": CHROME })).filter).toBeNull();
    expect(classifyRequest(req({ "user-agent": CHROME, "sec-purpose": "prefetch" })).filter).toBe("prefetch");
    expect(classifyRequest(req({ "user-agent": CHROME, "sec-purpose": "prefetch;prerender" })).reason).toMatch(/prerender/);
    expect(classifyRequest(req({ "user-agent": CHROME, purpose: "prefetch" })).filter).toBe("prefetch");
    expect(classifyRequest(req({ "user-agent": CHROME }, "HEAD")).filter).toBe("link_scanner");
    expect(classifyRequest(req({})).filter).toBe("bot");
  });

  it("classes crawlers, previews and automation clients by user agent, with the matched pattern and its source", () => {
    const cases: Array<[string, string | null]> = [
      ["Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "bot"],
      ["Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)", "bot"],
      ["facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)", "preview"],
      ["Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)", "preview"],
      ["Twitterbot/1.0", "preview"],
      ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)", "bot"],
      ["curl/8.5.0", "bot"],
      ["python-requests/2.32.3", "bot"],
      ["Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36", "bot"],
      ["SomeNewCrawler/0.1 (+https://example.com/crawler)", "bot"],
      [CHROME, null],
      ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", null],
      ["Mozilla/5.0 (Linux; Android 13; CUBOT KINGKONG 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36", null],
    ];
    for (const [ua, want] of cases) {
      const c = classifyUserAgent(ua);
      expect(c.filter, ua).toBe(want);
      if (want) expect(c.reason).toMatch(/https:\/\//);
    }
    for (const p of UA_PATTERNS) expect(p.source).toMatch(/^https:\/\//);
  });
});

describe("short-link codes", () => {
  it("chooses the length from the link volume ceiling and the per-draw collision target", () => {
    expect(CODE_ALPHABET).toHaveLength(32);
    expect(CODE_LENGTH).toBe(8);
    expect(codeLengthFor(LINK_VOLUME_CEILING, 1e-4)).toBe(8);
    expect(perDrawCollision(LINK_VOLUME_CEILING)).toBeLessThan(1e-4);
    expect(perDrawCollision(LINK_VOLUME_CEILING, 7)).toBeGreaterThan(1e-4); // one character shorter would miss the target
    expect(expectedCollisions(LINK_VOLUME_CEILING)).toBeGreaterThan(250);
    expect(expectedCollisions(LINK_VOLUME_CEILING)).toBeLessThan(400);
  });

  it("generates uniform codes from the alphabet and reads them back as typed", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const c = generateCode();
      expect(c).toMatch(/^[0-9a-hjkmnp-tv-z]{8}$/);
      seen.add(c);
    }
    expect(seen.size).toBe(2000);
    expect(normalizeCode("AB1O0ILK")).toBe("ab10011k");
    expect(normalizeCode(" 7hq3x2mv ")).toBe("7hq3x2mv");
    expect(normalizeCode("7hq3x2mu")).toBeNull(); // u is not in the alphabet
    expect(normalizeCode("short")).toBeNull();
    expect(normalizeCode("../etc/passwd")).toBeNull();
  });

  it("accepts only https targets without credentials, loops or seller recruitment", () => {
    const base = "https://go.overvoid.example";
    expect(checkTarget("https://legiit.com/categories/seo?ov_c=1", base)).toBeNull();
    expect(checkTarget("http://legiit.com/", base)).toMatch(/https/);
    expect(checkTarget("https://user:pw@legiit.com/", base)).toMatch(/credentials/);
    expect(checkTarget("https://go.overvoid.example/r/abcdefgh", base)).toMatch(/loop/);
    expect(checkTarget("https://legiit.com/register?type=seller", base)).toMatch(/seller/);
    expect(checkTarget("not a url", base)).toMatch(/absolute/);
  });
});

describe("settings", () => {
  it("allows only exact origins, never a wildcard", () => {
    const cfg = readMeasurementConfig({ OV_EVENT_ORIGINS: "https://legiit.com, https://www.legiit.com/ ,*, https://*.legiit.com, https://legiitleads.com/path, ftp://x.com" });
    expect([...cfg.eventOrigins]).toEqual(["https://legiit.com", "https://www.legiit.com"]);
    expect(normalizeOrigin("https://LEGIIT.com:443")).toBe("https://legiit.com");
    expect(readMeasurementConfig({}).eventOrigins.size).toBe(0);
  });

  it("serves short links from OV_SHORT_LINK_BASE, else OV_PUBLIC_URL", () => {
    expect(shortLinkBase({ OV_SHORT_LINK_BASE: "https://go.example/", OV_PUBLIC_URL: "https://app.example" })).toBe("https://go.example");
    expect(shortLinkBase({ OV_PUBLIC_URL: "https://app.example" })).toBe("https://app.example");
    expect(shortLinkBase({})).toBeNull();
  });
});

describe("QR codes for short links", () => {
  it("encode exactly the short link, as PNG and SVG", async () => {
    const q = await qrForLink("7HQ3X2MV", { env: { OV_PUBLIC_URL: "https://overvoid.example" } });
    expect(q.url).toBe("https://overvoid.example/r/7hq3x2mv");
    const png = PNG.sync.read(q.png);
    const decoded = jsQR(new Uint8ClampedArray(png.data.buffer, png.data.byteOffset, png.data.byteLength), png.width, png.height);
    expect(decoded?.data).toBe(q.url);
    expect(q.svg).toMatch(/^<svg[\s\S]*<\/svg>\s*$/);
    const wide = await qrForLink("7hq3x2mv", { env: { OV_SHORT_LINK_BASE: "https://go.example" }, width: 600, errorCorrectionLevel: "H" });
    expect(PNG.sync.read(wide.png).width).toBe(600);
    const decodedWide = PNG.sync.read(wide.png);
    expect(jsQR(new Uint8ClampedArray(decodedWide.data.buffer, decodedWide.data.byteOffset, decodedWide.data.byteLength), decodedWide.width, decodedWide.height)?.data).toBe("https://go.example/r/7hq3x2mv");
  });

  it("refuses a code that cannot be one, or a missing base", async () => {
    await expect(qrForLink("nope", { env: { OV_PUBLIC_URL: "https://x.example" } })).rejects.toThrow(/short-link code/);
    await expect(qrForLink("7hq3x2mv", { env: {} })).rejects.toThrow(/OV_SHORT_LINK_BASE/);
  });
});

describe("tag visit derivation", () => {
  const def = QUALIFIED_VISIT_V1.rule;
  const at = (s: number) => new Date(Date.parse("2027-01-04T12:00:00Z") + s * 1000);
  const ev = (eventId: string, s: number, payload: Record<string, unknown>): StoredTagEvent => ({ eventId, receivedAt: at(s), payload });

  it("without consent: visitor unknown, page views unknown, engagement from the landing page's latest reading", () => {
    const landing = ev("L", 0, { type: "page_view", landing: true, consent: "unknown", page_url: "https://legiit.com/x?ov_c=wo-1", ingest: { filter: null } });
    const readings = [ev("E1", 5, { type: "engagement", page_event_id: "L", engaged_seconds: 4, consent: "unknown" }), ev("E2", 30, { type: "engagement", page_event_id: "L", engaged_seconds: 14, consent: "unknown" })];
    const item = tagVisitItem(landing, readings);
    expect(item.meta).toMatchObject({ consent: "unknown", firstPartyId: null, pageViews: null, engagementSeconds: 14, sessionKey: null });
    const row = classifyVisit(item, def, null);
    expect(row).toMatchObject({ visitorStatus: "unknown", measurable: true, qualified: true, destinationGroup: "legiit_com", campaignId: "wo-1" });
    // No reading yet: not measurable, so it counts against coverage rather than as unqualified.
    expect(classifyVisit(tagVisitItem(landing, []), def, null)).toMatchObject({ measurable: false, qualified: false });
  });

  it("with consent: the session's pages and readings belong to the visit; visitor status from the marker", () => {
    const s = "11111111-1111-4111-8111-111111111111";
    const landing = ev("L", 0, { type: "page_view", landing: true, consent: "granted", session_key: s, visitor: { seen_before: true }, page_url: "https://legiitleads.com/", ingest: { filter: null } });
    const p2 = ev("P2", 4, { type: "page_view", landing: false, consent: "granted", session_key: s, page_url: "https://legiitleads.com/pricing" });
    const e1 = ev("E1", 3, { type: "engagement", page_event_id: "L", engaged_seconds: 3, consent: "granted", session_key: s });
    const e2 = ev("E2", 9, { type: "engagement", page_event_id: "P2", engaged_seconds: 5, consent: "granted", session_key: s });
    const item = tagVisitItem(landing, [p2, e1, e2]);
    expect(item.meta).toMatchObject({ pageViews: 2, engagementSeconds: 8, sessionKey: s, firstPartyId: { seenBefore: true } });
    expect(classifyVisit(item, def, null)).toMatchObject({ visitorStatus: "returning", qualified: true, destinationGroup: "legiit_leads" });
  });

  it("consent given after landing: the first consented reading of the landing page sets the evidence", () => {
    const s = "22222222-2222-4222-8222-222222222222";
    const landing = ev("L", 0, { type: "page_view", landing: true, consent: "denied", page_url: "https://legiit.com/", ingest: { filter: null } });
    const e1 = ev("E1", 20, { type: "engagement", page_event_id: "L", engaged_seconds: 20, consent: "granted", session_key: s, visitor: { seen_before: false } });
    expect(classifyVisit(tagVisitItem(landing, [e1]), def, null)).toMatchObject({ visitorStatus: "new", sessionKey: s });
  });

  it("a landing the ingest route proved to be a crawler is a filtered visit", () => {
    const landing = ev("L", 0, { type: "page_view", landing: true, consent: "unknown", page_url: "https://legiit.com/", ingest: { filter: "bot", reason: "user agent matched" } });
    expect(classifyVisit(tagVisitItem(landing, [ev("E", 30, { type: "engagement", page_event_id: "L", engaged_seconds: 30 })]), def, null)).toMatchObject({ filterReason: "bot", qualified: false });
  });
});
