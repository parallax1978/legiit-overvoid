import type { NextConfig } from "next";
import { withWorkflow } from "workflow/next";
import { withEve } from "eve/next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  serverExternalPackages: ["pg", "@resvg/resvg-js", "playwright", "playwright-core", "@sparticuz/chromium"],
  transpilePackages: ["@overvoid/tracking-tag"],
  outputFileTracingIncludes: {
    // The media renderer passes its bundled font files to resvg by path (src/media/font.ts).
    "/**": ["./src/media/fonts/**"],
    // The packed browser, unpacked by path (src/legiit/chromium.ts). Only the function that runs jobs carries it.
    // So do the packed video tools (src/media/tools.ts).
    // Playwright reads browsers.json by a computed path when it loads, which the build's file tracing does not see:
    // without it the function has no browser at all ("Cannot find module …/browsers.json", production 2026-12-22).
    "/.well-known/workflow/v1/flow": [
      "./node_modules/.pnpm/@sparticuz+chromium@*/node_modules/@sparticuz/chromium/bin/**",
      "./node_modules/.pnpm/playwright-core@*/node_modules/playwright-core/browsers.json",
      "./node_modules/.pnpm/playwright-core@*/node_modules/playwright-core/package.json",
      "./node_modules/.pnpm/playwright-core@*/node_modules/playwright-core/lib/**",
      "./media-tools/*.gz",
    ],
  },
};

export default withEve(withWorkflow(nextConfig));
