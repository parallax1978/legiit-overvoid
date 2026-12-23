/** The screen kept through sign-in: only addresses inside the dashboard are followed. */
import { describe, expect, it } from "vitest";
import { safeReturn, signInPath } from "../../../src/web/return-path";

describe("return after sign-in", () => {
  it("keeps a dashboard address with its query and fragment", () => {
    for (const p of ["/accounts/x", "/accounts?show=tracking", "/results#outages", "/#connections", "/items/0b1c?x=1#y"]) expect(safeReturn(p)).toBe(p);
    expect(signInPath("/accounts?show=tracking")).toBe("/sign-in?next=%2Faccounts%3Fshow%3Dtracking");
    expect(signInPath("/")).toBe("/sign-in");
  });
  it("never leaves the app, starts a sign-in loop or calls a machine route", () => {
    for (const p of ["//evil.test", "/\\evil.test", "https://evil.test", "evil.test", "/a\\b", "/a b", "/a\nb", "", null, undefined, 5, "/sign-in", "/sign-in?next=/x", "/auth/sign-out", "/api/connect/x/start", "/r/abc", "/eve/v1", `/${"a".repeat(600)}`])
      expect(safeReturn(p), String(p)).toBe("/");
  });
});
