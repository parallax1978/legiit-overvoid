/**
 * Short-link redirect. Records the click with its filter reason, then 302 to the stored target (410 for a retired
 * link, 404 for an unknown code). Logic in src/measurement/redirect.ts.
 */
import { redirectLink } from "../../../measurement/redirect";
import { measurementPort } from "../../../measurement/port";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ code: string }> };

export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  return redirectLink(req, (await ctx.params).code, measurementPort);
}

export async function HEAD(req: Request, ctx: Ctx): Promise<Response> {
  return redirectLink(req, (await ctx.params).code, measurementPort);
}
