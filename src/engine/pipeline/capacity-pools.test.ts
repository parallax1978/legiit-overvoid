import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { poolKey, poolParts } from "./capacity-pools";

describe("capacity pool keys", () => {
  it("keep an account bound through a sign-in or a pasted key (<provider>:<external id>) as one part", () => {
    for (const [kind, parts] of [
      ["outreach", ["gmail:outreach@legiit.example"]],
      ["post", ["x:1500000000000000001", "x"]],
      ["newsletter", ["getresponse:list:42", "existing_customers"]],
      ["modify", ["youtube:UC_abc", "asset:1"]],
    ] as const) {
      expect(poolParts(poolKey(kind, ...parts))).toEqual([kind, ...parts]);
    }
  });

  it("leave plain account ids as they were, so stored decisions keep their form", () => {
    expect(poolKey("post", "x-legiit", "x")).toBe("post:x-legiit:x");
    expect(poolKey("outreach", "mail-legiit")).toBe("outreach:mail-legiit");
    expect(poolKey("newsletter", "gr-legiit", "all")).toBe("newsletter:gr-legiit:all");
  });

  it("are built in one place by selection and by learning, which counts the days a pool held work back", () => {
    // Learning matches ov.opportunities.decision->>'pool' written by selection: both must use poolKey.
    for (const f of ["select.ts", "learn.ts"]) {
      const src = readFileSync(join(import.meta.dirname, f), "utf8");
      expect(src, f).toMatch(/from "\.\/capacity-pools"/);
      expect(src, f).not.toMatch(/`(post|outreach|newsletter|respond|paid|internal|modify):\$\{/);
    }
  });
});
