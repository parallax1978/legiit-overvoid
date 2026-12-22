/**
 * Checking a destination must see what a visitor sees without being counted as one, must never blame the site for
 * what the checker did not load, and must work with the browser the deployed function carries (item 4, 2026-12-22).
 * Pages are answered by the test; no request leaves the process.
 */
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { playwrightBrowser, type RenderOutcome } from "@/legiit/render";
import { requestVerdict, siteOf } from "@/legiit/page-requests";
import { isAmazonLinux, launchPackedChromium, removeStaleProfiles } from "@/legiit/chromium";
import { checkDestination } from "@/core/policy/seller-rule";
import { destinationHealth, type RenderedPage } from "@/engine/pipeline/ops";

const L = "https://legiit.com";

/** Render one page from a table of answers; anything else is a 404. Returns the outcome and every host contacted. */
async function render(pages: Record<string, { body: string; type?: string }>, url: string): Promise<{ out: RenderOutcome; asked: string[] }> {
  const asked: string[] = [];
  const session = await playwrightBrowser().open({
    fetch: (async (u: string | URL | Request) => {
      const key = String(u);
      asked.push(key);
      const p = pages[key.split("?")[0]!];
      return p ? new Response(p.body, { status: 200, headers: { "content-type": p.type ?? "text/html" } }) : new Response("not found", { status: 404 });
    }) as never,
    toFetchUrl: (u) => u, toPublicUrl: (u) => u, refuse: () => null, userAgent: "test", timeoutMs: 15_000,
  });
  try {
    return { out: await session.render(url), asked };
  } finally {
    await session.close();
  }
}

describe("what a checked page may load", () => {
  const page = `${L}/marketplace`;
  it.each([
    [`${L}/js/app.js`, "script", "load"],
    [`${L}/api/frontend/header-footer-data`, "xhr", "load"],
    ["https://assets.legiit.com/app.css", "stylesheet", "load"],
    ["https://unpkg.com/alpinejs@3/dist/cdn.min.js", "script", "load"],
    ["https://cdnjs.cloudflare.com/ajax/libs/x.js", "script", "load"],
    ["https://www.googletagmanager.com/gtm.js?id=GTM-X", "script", "skip"],
    ["https://analytics.google.com/g/collect?v=2", "fetch", "skip"],
    ["https://www.facebook.com/tr/", "xhr", "skip"],
    ["https://static.getclicky.com/js", "script", "skip"],
    ["https://t.co/1/i/adsctp", "image", "skip"],
    ["https://analytics.legiit.com/matomo.php?action_name=x", "xhr", "skip"],
    [`${L}/cdn-cgi/rum?`, "xhr", "skip"],
    [`${L}/api/anything`, "ping", "skip"],
    ["https://www.youtube.com/embed/abc", "document", "skip"],
    ["https://unknown-service.example/widget.js", "script", "withheld"],
    ["https://legiit.com.evil.example/x.js", "script", "withheld"],
    ["not a url", "script", "withheld"],
  ])("%s as %s: %s", (url, type, verdict) => {
    expect(requestVerdict(url, type, page)).toBe(verdict);
  });

  it("two projects on one shared host are two sites", () => {
    expect(siteOf("legiit-overvoid.vercel.app")).not.toBe(siteOf("someone-else.vercel.app"));
    expect(siteOf("www.legiit.com")).toBe("legiit.com");
    expect(siteOf("shop.example.co.uk")).toBe("example.co.uk");
    // The app's own tracking endpoint is not told about its own checks.
    expect(requestVerdict("https://legiit-overvoid.vercel.app/api/events", "fetch", "https://legiit-overvoid.vercel.app/tools/x")).toBe("skip");
  });
});

describe("rendering", () => {
  it("fires no measurement code, and still runs the page's own", async () => {
    const { out, asked } = await render(
      {
        [`${L}/p`]: { body: `<html><head><title>P</title><script src="https://www.googletagmanager.com/gtm.js"></script><script src="${L}/app.js"></script></head><body><main></main><script>navigator.sendBeacon("https://www.google-analytics.com/collect","x");fetch("https://www.facebook.com/tr/").catch(()=>{});</script></body></html>` },
        [`${L}/app.js`]: { type: "text/javascript", body: `addEventListener("DOMContentLoaded",()=>{document.querySelector("main").innerHTML="<h1>Hire an SEO freelancer</h1><p>Vetted services</p>"})` },
        ["https://www.googletagmanager.com/gtm.js"]: { type: "text/javascript", body: `document.title="TRACKED"` },
      },
      `${L}/p`,
    );
    expect(out.ok && out.page.mainOffer).toMatch(/^Hire an SEO freelancer/);
    expect(out.ok && out.page.title).toBe("P");
    expect(asked.map((u) => new URL(u).hostname).filter((h) => h !== "legiit.com")).toEqual([]);
  }, 60_000);

  it("reads the region that has content when the page also carries an empty main region", async () => {
    const { out } = await render({ [`${L}/courses`]: { body: `<title>Legiit - Courses</title><div class="main-content-wrapper "> </div><section><h5>How To Make Money On Legiit</h5><p>Exactly how I make 6 figures a month on Legiit</p></section>` } }, `${L}/courses`);
    if (!out.ok) throw new Error(out.reason);
    expect(out.page.appShellEmpty).toBe(false);
    expect(out.page.mainText).toMatch(/How To Make Money On Legiit/);
    // The page opens with recruitment under a neutral title: it may not be a destination.
    const dest = { requestedUrl: `${L}/courses`, redirectChain: [], finalUrl: `${L}/courses`, title: out.page.title, mainOffer: out.page.mainOffer, mainText: out.page.mainText, primaryCtas: [], navLinks: [] };
    expect(checkDestination(dest).map((v) => v.code)).toEqual(["recruitment_destination"]);
    // The same words among the titles of a service listing are other people's; an existing-seller page has its own rule.
    expect(checkDestination({ ...dest, listing: true })).toEqual([]);
    expect(checkDestination({ ...dest, directoryClass: "seller_only" })).toEqual([]);
  }, 60_000);

  it("an empty page is the site's fault only when the checker gave it everything it asked for", async () => {
    const withheld = await render({ [`${L}/a`]: { body: `<title>A</title><main></main><script src="https://unknown-service.example/app.js"></script>` } }, `${L}/a`);
    expect(withheld.out).toMatchObject({ ok: false, kind: "error" });
    expect(!withheld.out.ok && withheld.out.reason).toMatch(/unknown-service\.example.*not known/);
    const empty = await render({ [`${L}/b`]: { body: `<title>B</title><main></main><script src="https://www.googletagmanager.com/gtm.js"></script>` } }, `${L}/b`);
    expect(empty.out.ok && empty.out.page.appShellEmpty).toBe(true);
  }, 60_000);

  it("a page that never goes quiet is read once its text stops changing, well inside its budget", async () => {
    const t = Date.now();
    const { out } = await render({ [`${L}/busy`]: { body: `<title>Busy</title><main><h1>SEO services for shops</h1></main><script>setInterval(()=>fetch("${L}/poll"),50)</script>` }, [`${L}/poll`]: { body: "{}" } }, `${L}/busy`);
    expect(out.ok && out.page.mainOffer).toBe("SEO services for shops");
    expect(Date.now() - t).toBeLessThan(14_000);
  }, 60_000);
});

describe("health of a rendered destination", () => {
  const page = (o: Partial<RenderedPage>): RenderedPage => ({ url: `${L}/categories/a/b`, finalUrl: `${L}/categories/a/b`, redirectChain: [], title: "Lead Generation Sites", mainOffer: "", mainText: "Services Filters", primaryCtas: [], navLinks: [], inventory: { count: 4375, empty: false }, soft404: false, loginGated: false, appShellEmpty: false, ...o });
  it("a category page that lists the whole marketplace is not healthy, however full it is", () => {
    expect(destinationHealth(page({}), "legiit_com")).toMatchObject({ status: "failing", failure: expect.stringMatching(/whole marketplace/) });
    expect(destinationHealth(page({ mainOffer: "Lead generation services" }), "legiit_com").status).toBe("healthy");
    expect(destinationHealth(page({ url: `${L}/marketplace`, finalUrl: `${L}/marketplace` }), "legiit_com").status).toBe("healthy");
  });
  it("a page with a title and nothing else is not healthy", () => {
    expect(destinationHealth(page({ url: `${L}/x`, finalUrl: `${L}/x`, mainText: "", inventory: { count: null, empty: null } }), "legiit_com").status).toBe("failing");
  });
});

describe("the browser the deployed function carries", () => {
  it.runIf(process.platform === "linux" && process.arch === "x64")("starts, runs scripts, keeps web security on, and is unpacked once for callers that arrive together", async () => {
    const [a, b] = await Promise.all([launchPackedChromium({ proxy: { server: "http://127.0.0.1:9" } }), launchPackedChromium({ proxy: { server: "http://127.0.0.1:9" } })]);
    try {
      const p = await a.newPage();
      await p.route("**/*", (r: any) => r.fulfill(r.request().url().includes("other.example") ? { status: 200, contentType: "text/plain", body: "secret" } : { status: 200, contentType: "text/html", body: "<title>x</title><h1>One</h1>" }));
      await p.goto("https://page.example/");
      expect(await p.evaluate("document.querySelector('h1').textContent")).toBe("One");
      // A page may not read into a frame of another site (with the package's --disable-web-security it could).
      expect(await p.evaluate("new Promise((done) => { const f = document.createElement('iframe'); f.onload = () => { let d = null; try { d = f.contentDocument; } catch {} done(d ? 'read' : 'refused'); }; f.src = 'https://other.example/'; document.body.append(f); })")).toBe("refused");
      expect(a.version()).toBe(b.version());
    } finally {
      await Promise.all([a.close(), b.close()]);
    }
  }, 120_000);

  it.runIf(process.platform === "linux" && process.arch === "x64")("replaces a copy that a stopped run left half-written", async () => {
    delete (globalThis as any)[Symbol.for("overvoid.chromium.unpacked")];
    const file = path.join(tmpdir(), "chromium");
    rmSync(file, { force: true });
    writeFileSync(file, "half", { mode: 0o700 });
    const b = await launchPackedChromium({ proxy: { server: "http://127.0.0.1:9" } });
    expect(b.version()).toMatch(/^\d+\./);
    await b.close();
  }, 120_000);

  it("removes only profile folders older than any run", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "profiles-"));
    const now = Date.now();
    for (const [name, ageMin] of [["playwright_chromiumdev_profile-old", 60], ["playwright-artifacts-old", 60], ["playwright_chromiumdev_profile-live", 1], ["something-else", 600]] as const) {
      const p = path.join(dir, name);
      mkdirSync(p);
      const at = new Date(now - ageMin * 60_000);
      utimesSync(p, at, at);
    }
    expect(removeStaleProfiles(dir, now)).toBe(2);
    expect(existsSync(path.join(dir, "playwright_chromiumdev_profile-live"))).toBe(true);
    expect(existsSync(path.join(dir, "something-else"))).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  it("knows Amazon Linux from the system's own description", () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), "osr-")), "os-release");
    writeFileSync(f, 'NAME="Amazon Linux"\nVERSION="2023"\nID="amzn"\nID_LIKE="fedora"\n');
    expect(isAmazonLinux(f)).toBe(true);
    writeFileSync(f, "ID=debian\n");
    expect(isAmazonLinux(f)).toBe(false);
    expect(isAmazonLinux(`${f}.missing`)).toBe(false);
  });
});

describe("the packed browser's files reach the function that runs jobs", () => {
  it("ships every file Playwright reads by a computed path, which file tracing cannot see (production, 2026-12-22)", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const config = readFileSync(path.join(process.cwd(), "next.config.ts"), "utf8");
    for (const file of ["browsers.json", "package.json", "lib/**"]) expect(config).toContain(`./node_modules/.pnpm/playwright-core@*/node_modules/playwright-core/${file}`);
    // The pattern must match the installed package: a renamed store folder would ship nothing, silently.
    const store = path.join(process.cwd(), "node_modules", ".pnpm");
    const installed = readdirSync(store).filter((d) => d.startsWith("playwright-core@"));
    expect(installed.length).toBeGreaterThan(0);
    for (const d of installed) expect(existsSync(path.join(store, d, "node_modules", "playwright-core", "browsers.json"))).toBe(true);
  });
});
