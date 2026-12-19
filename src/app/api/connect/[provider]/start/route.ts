/**
 * Start a sign-in: GET /api/connect/<sign-in>/start?identity=legiit|chris_personal[&products=a,b]
 * For a signed-in person with the operator role (or the owner). Redirects to the provider's consent screen.
 */
import { currentSession } from "../../../../../web/current";
import { connectContext, errorToDashboard } from "../../../../../connections/routes";
import { startConnect } from "../../../../../connections/service";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ provider: string }> }): Promise<Response> {
  try {
    const { provider } = await ctx.params;
    const q = new URL(req.url).searchParams;
    const products = q.get("products")?.split(",").map((p) => p.trim()).filter(Boolean) ?? null;
    const r = await startConnect(await connectContext(), await currentSession(), { signIn: provider, identity: q.get("identity"), products });
    return new Response(null, { status: 302, headers: { location: r.url, "cache-control": "no-store" } });
  } catch (e) {
    return errorToDashboard(req, e, "connect.start");
  }
}
