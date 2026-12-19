import type { NextConfig } from "next";
import { withWorkflow } from "workflow/next";
import { withEve } from "eve/next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  serverExternalPackages: ["pg", "@resvg/resvg-js", "playwright", "playwright-core"],
  transpilePackages: ["@overvoid/tracking-tag"],
  // The media renderer passes its bundled font files to resvg by path (src/media/font.ts).
  outputFileTracingIncludes: { "/**": ["./src/media/fonts/**"] },
};

export default withEve(withWorkflow(nextConfig));
