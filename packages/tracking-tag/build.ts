/**
 * Builds the release file Legiit's developers add through Tag Manager: one minified IIFE with no imports.
 *   pnpm tag:build            write release/overvoid-tag.min.js
 *   pnpm tag:build --check    fail if the committed file differs from a fresh build
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { build } from "vite";

export const RELEASE_FILE = path.resolve(import.meta.dirname, "release/overvoid-tag.min.js");

export async function buildTag(): Promise<string> {
  const out = await build({
    configFile: false,
    logLevel: "silent",
    root: import.meta.dirname,
    build: {
      write: false,
      minify: true,
      target: "es2018",
      emptyOutDir: false,
      lib: { entry: path.resolve(import.meta.dirname, "src/browser.ts"), formats: ["iife"], name: "overvoidTagRelease", fileName: () => "overvoid-tag.min.js" },
    },
  });
  const results = Array.isArray(out) ? out : [out];
  for (const r of results) {
    if (!("output" in r)) continue;
    for (const chunk of r.output) if (chunk.type === "chunk" && chunk.isEntry) return chunk.code.trim() + "\n";
  }
  throw new Error("the tag build produced no entry chunk");
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const code = await buildTag();
  if (process.argv.includes("--check")) {
    const committed = readFileSync(RELEASE_FILE, "utf8");
    if (committed !== code) {
      console.error("release/overvoid-tag.min.js is out of date: run pnpm tag:build");
      process.exit(1);
    }
    console.log("release/overvoid-tag.min.js matches the source");
  } else {
    mkdirSync(path.dirname(RELEASE_FILE), { recursive: true });
    writeFileSync(RELEASE_FILE, code);
    console.log(`wrote ${path.relative(process.cwd(), RELEASE_FILE)} (${Buffer.byteLength(code)} bytes)`);
  }
}
