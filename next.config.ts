import type { NextConfig } from "next";
import { withWorkflow } from "workflow/next";
import { withEve } from "eve/next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  serverExternalPackages: ["pg", "@resvg/resvg-js"],
  transpilePackages: ["@overvoid/tracking-tag"],
};

export default withEve(withWorkflow(nextConfig));
