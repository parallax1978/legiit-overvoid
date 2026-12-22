/**
 * The browser the deployed functions carry with them. A serverless host has no Chromium installed and nowhere to
 * download one at run time, so the build packs one: `@sparticuz/chromium` (the package Vercel's function limits page
 * names for headless Chromium, https://vercel.com/docs/functions/limitations, read 2026-12-22) driven by
 * `playwright-core`. The compressed files travel with the function (next.config.ts traces them); the first render on
 * an instance unpacks them to its temporary folder, later renders on that instance reuse them.
 *
 * What this adds around the package:
 * - one unpacking per instance: several jobs can share an instance, and the package hands out its target file as soon
 *   as the file exists, complete or not;
 * - a copy left half-written by a stopped run is thrown away and unpacked again, once;
 * - the system libraries the browser needs on Amazon Linux are chosen from the operating system itself, not from
 *   environment variables a project may not expose;
 * - the browser's web-security checks stay on: the package turns them off for scraping, and nothing here needs that;
 * - profile folders of runs that were stopped before they could tidy up are removed, so a warm instance cannot fill
 *   its temporary folder.
 */
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

/** Flags of the package that weaken the browser and that rendering our own destinations does not need. */
const NOT_NEEDED = new Set(["--disable-web-security", "--allow-running-insecure-content", "--disable-site-isolation-trials"]);
const PROFILE = /^(?:playwright_chromiumdev_profile-|playwright-artifacts-)/;
/** Longer than any function may run (Vercel's longest configurable duration is 800 s), so no live run's folder is touched. */
const STALE_PROFILE_MS = 20 * 60_000;

/** Amazon Linux, the system behind Vercel Functions and AWS Lambda; anything else brings its own libraries. */
export function isAmazonLinux(osRelease = "/etc/os-release"): boolean {
  try {
    return /^ID="?amzn"?$/m.test(readFileSync(/*turbopackIgnore: true*/ osRelease, "utf8"));
  } catch {
    return false;
  }
}

/** Remove browser profile folders whose run ended without closing its browser. Returns how many went. */
export function removeStaleProfiles(dir = tmpdir(), now = Date.now()): number {
  let n = 0;
  let names: string[] = [];
  try {
    names = readdirSync(/*turbopackIgnore: true*/ dir).filter((f) => PROFILE.test(f));
  } catch {
    return 0;
  }
  for (const f of names) {
    const p = path.join(dir, f);
    try {
      if (now - statSync(p).mtimeMs < STALE_PROFILE_MS) continue;
      rmSync(p, { recursive: true, force: true });
      n++;
    } catch {
      // another run removed it, or it belongs to someone else: neither stops a render
    }
  }
  return n;
}

/** Where the packed browser files are: beside the package, or in the places a bundler may have left them. */
function packedFiles(): string | undefined {
  const req = createRequire(import.meta.url);
  const places: string[] = [];
  try {
    places.push(path.join(path.dirname(req.resolve(/*turbopackIgnore: true*/ "@sparticuz/chromium")), "..", "bin"));
  } catch {
    // resolved below, or by the package itself
  }
  places.push(path.join(/*turbopackIgnore: true*/ process.cwd(), "node_modules", "@sparticuz", "chromium", "bin"));
  const store = path.join(/*turbopackIgnore: true*/ process.cwd(), "node_modules", ".pnpm");
  try {
    for (const d of readdirSync(store)) if (d.startsWith("@sparticuz+chromium@")) places.push(path.join(store, d, "node_modules", "@sparticuz", "chromium", "bin"));
  } catch {
    // no pnpm store here
  }
  return places.find((p) => existsSync(path.join(p, "chromium.br")));
}

const UNPACKED = Symbol.for("overvoid.chromium.unpacked");
type Shared = { [UNPACKED]?: Promise<string> };

/** Unpack the browser once per instance; every caller waits for the same unpacking. */
function unpacked(): Promise<string> {
  const g = globalThis as Shared;
  g[UNPACKED] ??= (async () => {
    const { default: chromium, inflate, setupLambdaEnvironment } = await import("@sparticuz/chromium");
    // Pages are read, not drawn in 3D: without WebGL there is less to unpack and to run.
    chromium.setGraphicsMode = false;
    const files = packedFiles();
    if (isAmazonLinux() && files) {
      await inflate(path.join(files, "al2023.tar.br"));
      setupLambdaEnvironment(path.join(tmpdir(), "al2023", "lib"));
    }
    return await chromium.executablePath(files);
  })();
  g[UNPACKED].catch(() => {
    delete g[UNPACKED];
  });
  return g[UNPACKED];
}

/** Forget the unpacked browser and delete its file, so the next call unpacks it again. */
function discard(file: string): void {
  delete (globalThis as Shared)[UNPACKED];
  rmSync(file, { force: true });
}

/** Launch the packed Chromium. */
export async function launchPackedChromium(launchOptions: Record<string, unknown> = {}): Promise<any> {
  const { chromium: driver } = await import("playwright-core");
  const { default: packed } = await import("@sparticuz/chromium");
  removeStaleProfiles();
  const start = async () => {
    const executablePath = await unpacked();
    try {
      const args = [...packed.args.filter((a: string) => !NOT_NEEDED.has(a)), ...((launchOptions.args as string[] | undefined) ?? [])];
      return { browser: await driver.launch({ ...launchOptions, args, executablePath }) };
    } catch (error) {
      return { error, executablePath };
    }
  };
  const first = await start();
  if (first.browser) return first.browser;
  discard(first.executablePath!);
  const second = await start();
  if (second.browser) return second.browser;
  throw second.error;
}
