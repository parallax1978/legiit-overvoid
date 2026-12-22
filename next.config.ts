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
    "/.well-known/workflow/v1/flow": ["./node_modules/.pnpm/@sparticuz+chromium@*/node_modules/@sparticuz/chromium/bin/**", "./media-tools/*.gz"],
  },
};

export default withEve(withWorkflow(nextConfig));
