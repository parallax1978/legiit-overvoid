import { describe, expect, it } from "vitest";
import { buildHandoff, handoffFiles, unzip, zip } from "../../scripts/handoff-zip";

describe("developer handoff zip", () => {
  it("round-trips entries byte for byte", () => {
    const entries = [{ name: "a.txt", data: Buffer.from("hello\n") }, { name: "dir/b.json", data: Buffer.from(JSON.stringify({ x: "é" })) }, { name: "empty", data: Buffer.alloc(0) }];
    expect(unzip(zip(entries))).toEqual(entries);
  });

  it("holds the handoff, every contract file, the checker and the tag, with a manifest, and builds the same bytes twice", () => {
    const names = handoffFiles().map(([n]) => n);
    for (const n of ["LEGIIT-OVERVOID-DEVELOPER-HANDOFF.md", "contracts/catalog-feed.md", "contracts/blog-api.md", "contracts/placements-api.md", "contracts/openapi/catalog-feed.openapi.json", "contracts/schemas/tag-event-v1.schema.json", "contracts/tools/overvoid-contract-check.mjs", "tracking-tag/README.md", "tracking-tag/overvoid-tag.min.js"]) expect(names).toContain(n);
    expect(names.some((n) => /\.env|src\/|supabase\//.test(n))).toBe(false);
    const a = buildHandoff();
    const b = buildHandoff();
    expect(a.archive.equals(b.archive)).toBe(true);
    const back = unzip(a.archive);
    expect(back[0]!.name).toBe("MANIFEST.txt");
    expect(back.length).toBe(names.length + 1);
    for (const n of names) expect(a.manifest).toContain(`  ${n}`);
  });
});
