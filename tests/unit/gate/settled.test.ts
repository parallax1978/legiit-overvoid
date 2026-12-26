/**
 * Whether a capability's test is started again (src/gate/runner.ts). A finished attempt that tested this exact
 * configuration is not repeated while its certificates stand: asking the same questions again costs the same and
 * ends the same. Seen in production on 2026-12-26 (D-091): an attempt ended by restoring an earlier configuration
 * of a model the owner no longer listed, no listed model was certified, and the same test started again at every
 * check, about a dollar a round.
 */
import { describe, expect, it } from "vitest";
import { settled, type Situation } from "../../../src/gate/runner";

const sit = (x: Partial<Situation>): Situation => ({ instructions: { copywriter: "Write." }, candidates: ["a", "b"], held: { a: null, b: null }, triggerHash: "now", last: null, running: null, ...x });
const last = (status: string, x: Partial<NonNullable<Situation["last"]>> = {}): Situation["last"] => ({ status, trigger: { hash: "now" }, settledHash: null, certificatesValid: true, ...x });

describe("when a capability's test is started again", () => {
  it("is started when nothing was tested yet, and when the configuration changed since the last attempt", () => {
    expect(settled(sit({}))).toBeNull();
    expect(settled(sit({ last: last("failed", { trigger: { hash: "before" } }) }))).toBeNull();
    expect(settled(sit({ last: last("reverted", { trigger: { hash: "before" }, settledHash: "also before" }) }))).toBeNull();
  });

  it("is not started again for the same configuration after it failed, whether or not an earlier configuration was restored", () => {
    expect(settled(sit({ last: last("failed") }))).toBe("failed");
    expect(settled(sit({ last: last("reverted") }))).toBe("failed");
    // The configuration an attempt settled on (its instructions after a restore or a repair) counts as tested too.
    expect(settled(sit({ last: last("reverted", { trigger: { hash: "before" }, settledHash: "now" }) }))).toBe("failed");
  });

  it("is settled as certified while a listed model holds a certificate from that attempt, and complete when every one holds the demanding tier", () => {
    expect(settled(sit({ held: { a: "routine", b: null }, last: last("passed") }))).toBe("certified");
    expect(settled(sit({ held: { a: "demanding", b: null }, last: last("reverted") }))).toBe("certified");
    expect(settled(sit({ held: { a: "demanding", b: "demanding" } }))).toBe("certified");
  });

  it("is started again after an attempt a deploy overtook, and when a certificate that attempt issued no longer stands", () => {
    expect(settled(sit({ last: last("superseded") }))).toBeNull();
    expect(settled(sit({ held: { a: "routine", b: null }, last: last("passed", { certificatesValid: false }) }))).toBeNull();
  });
});
