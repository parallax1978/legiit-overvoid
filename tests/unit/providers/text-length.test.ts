/**
 * D-051: post length is checked the way the provider counts it, and a follow-on keeps the angle of the work it builds
 * on. CI run 50995215228 (seed chosen at random) failed scenario 1 on one X post: a follow-on of a follow-on of a
 * follow-on whose angle had stacked "Build on what worked: " three times. Two causes, each covered here:
 *
 * 1. X counts every URL as 23 characters (docs.x.com/fundamentals/counting-characters; twitter-text config/v3.json,
 *    read 2026-12-22). Overvoid counted the tracked URL at its full length (about 130 characters), so a linked X post
 *    was squeezed into about 150 characters of copy and the writer cut the angle short.
 * 2. Each generation of follow-on prefixed the previous angle again, so by the third the prefixes and the summary's
 *    140-character cut left none of the original conversation in the angle the writer was given.
 */
import { describe, expect, it } from "vitest";
import { textLength } from "@/providers/text-length";
import { createRouter } from "../../../packages/emulators/src/router";
import { createXEmulator } from "../../../packages/emulators/src/x";
import { xAdapter, X_OPERATIONS } from "@/providers/x";
import { ROLE_SPECS } from "@/roles/specs";
import { followOnAngle } from "@/families/all";
import { trackedUrl } from "@/engine/pipeline/produce";

const URL_LONG = trackedUrl("https://legiit.com/categories/seo", { id: "0f8e7c55-6c1f-4b8a-9a1e-3f0d2c1b4a5e", channel: "x", family: "09-organic-social" });

describe("D-051: X's weighted length", () => {
  it("counts every URL as 23, Latin text as 1 a character, CJK and emoji as 2, and stops a URL before trailing punctuation", () => {
    expect(URL_LONG.length).toBeGreaterThan(100);
    expect(textLength(URL_LONG, "x_weighted")).toBe(23);
    expect(textLength(`Compare SEO services: ${URL_LONG}`, "x_weighted")).toBe(22 + 23);
    expect(textLength(`${URL_LONG}.`, "x_weighted")).toBe(24);
    expect(textLength("日本語", "x_weighted")).toBe(6);
    expect(textLength("🙂", "x_weighted")).toBe(2);
    // U+2014 (em dash) and U+201C/D (curly quotes) are in X's weight-1 ranges; U+2026 (ellipsis) is not.
    expect(textLength("“a” — b", "x_weighted")).toBe(7);
    expect(textLength("…", "x_weighted")).toBe(2);
    // A bare domain counts at least 23, because X may link it.
    expect(textLength("Visit legiit.com today", "x_weighted")).toBe(6 + 23 + 6);
    // Characters are counted as before where the provider documents no other rule.
    expect(textLength(`a ${URL_LONG}`)).toBe(2 + URL_LONG.length);
  });

  it("the X operations declare X's rule with its source, so the writer and the checks count as X does", () => {
    for (const id of ["x.posts.create", "x.posts.reply"]) {
      const op = X_OPERATIONS.find((o) => o.id === id)!;
      expect(op.textLimit).toMatchObject({ maxChars: 280, rule: "x_weighted", ruleSource: { url: "https://docs.x.com/fundamentals/counting-characters" } });
    }
  });

  it("a linked post that fits X's count passes the writer's check and the provider accepts it; one past it is refused by both", async () => {
    const router = createRouter();
    const x = createXEmulator({ now: () => new Date("2027-01-04T12:00:00Z") });
    router.register("x.emulator.local", x.handle);
    x.addUser({ id: "1000000001", username: "legiit", followers: 5_000 });
    x.userTokens.set("x-user-token", "1000000001");
    const ctx = { fetch: router.fetch, baseUrl: (k: string) => `https://${k}.emulator.local`, credential: async (id: string) => (id === "acct-x" ? "x-user-token" : null), now: () => new Date("2027-01-04T12:00:00Z") };

    const body = (n: number) => "Omaha PPC agency here, looking for a reliable white-label SEO partner for local clients. ".repeat(4).slice(0, n).trimEnd();
    const fits = `${body(250)} ${URL_LONG}`; // 250 + 1 + 23 = 274 by X's count, about 380 characters long
    const over = `${body(260)} ${URL_LONG}`; // 260 + 1 + 23 = 284
    expect(fits.length).toBeGreaterThan(280);
    expect(textLength(fits, "x_weighted")).toBeLessThanOrEqual(280);
    expect(textLength(over, "x_weighted")).toBeGreaterThan(280);

    const cw = ROLE_SPECS.copywriter.validate!;
    const brief = { angle: "a", channel: "x", form: "post", language: "en" as const, locale: null, facts: [], destinationUrl: URL_LONG, pageUrl: null, cta: "none" as const, maxChars: 280, lengthRule: "x_weighted" as const, voice: "legiit_brand" as const, recipientName: null, requestedItem: null, hook: null };
    const codes = (text: string, b: object) => (cw({ title: null, text, altText: null, factIds: [] } as never, { brief: b } as never) as Array<{ code: string }>).map((d) => d.code);
    expect(codes(fits, brief)).not.toContain("too_long");
    expect(codes(over, brief)).toContain("too_long");
    // Counted as plain characters, the post that fits would have been refused: the cause of the cut copy.
    expect(codes(fits, { ...brief, lengthRule: undefined })).toContain("too_long");

    const send = (text: string, key: string) => xAdapter.execute(ctx, { operation: "x.posts.create", accountId: "acct-x", externalAccountId: "1000000001", actionKey: key, payload: { text } });
    const ok = await send(fits, "act-fits");
    expect(ok.outcome, JSON.stringify(ok)).toBe("submitted");
    const no = await send(over, "act-over");
    expect(no.outcome).not.toBe("submitted");
  });
});

describe("D-051: a follow-on keeps the angle it builds on", () => {
  it("three generations of follow-on carry the original angle once, with one prefix", () => {
    const original = "Omaha PPC agency here, looking for a white-label SEO partner who reports in plain English";
    let summary = `Worked on x: ${original}`;
    let angle = "";
    for (let g = 0; g < 3; g++) {
      angle = `Build on what worked: ${followOnAngle(summary)}`;
      // The next generation's finding summarises this work's angle, cut at 140 characters as RESULTS_REVIEW does.
      summary = `Worked on x: ${angle.slice(0, 140)}`;
    }
    expect(angle).toBe(`Build on what worked: ${original}`);
    expect(followOnAngle("Build on what worked: Build on what worked: x")).toBe("x");
  });
});
