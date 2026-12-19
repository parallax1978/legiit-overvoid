/**
 * The site API (docs/contracts/site-api.md): publish pages, change a live page to an exact new version, set
 * redirects, read live state. Bearer-key authenticated; logic in src/site/api.ts.
 */
import { handleSiteApi } from "../../../../../site/api";
import { sitePort } from "../../../../../site/port";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ path: string[] }> };

export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  return handleSiteApi(req, (await ctx.params).path, sitePort);
}

export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  return handleSiteApi(req, (await ctx.params).path, sitePort);
}

export async function PUT(req: Request, ctx: Ctx): Promise<Response> {
  return handleSiteApi(req, (await ctx.params).path, sitePort);
}
