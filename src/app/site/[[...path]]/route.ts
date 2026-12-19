/**
 * Public marketing-site pages. Reached only through the request proxy's rewrite on the configured marketing host
 * (OV_SITE_ORIGIN); the handler answers 404 on every other host. Logic in src/site/public.ts.
 */
import { handleSitePublic } from "../../../site/public";
import { sitePort } from "../../../site/port";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ path?: string[] }> };

export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  return handleSitePublic(req, (await ctx.params).path ?? [], sitePort);
}

export async function HEAD(req: Request, ctx: Ctx): Promise<Response> {
  return handleSitePublic(req, (await ctx.params).path ?? [], sitePort);
}
