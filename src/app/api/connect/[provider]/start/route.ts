/**
 * Start a sign-in: GET /api/connect/<sign-in>/start?identity=legiit|chris_personal[&products=a,b][&from=<integration>]
 * For a signed-in person with the operator role (or the owner). Redirects to the provider's consent screen.
 */
import { currentSession } from "../../../../../web/current";
import { connectContext, errorToDashboard, rememberFrom } from "../../../../../connections/routes";
import { startConnect } from "../../../../../connections/service";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ provider: string }> }): Promise<Response> {
  const { provider } = await ctx.params;
  try {
    const q = new URL(req.url).searchParams;
    const products = q.get("products")?.split(",").map((p) => p.trim()).filter(Boolean) ?? null;
    const r = await startConnect(await connectContext(), await currentSession(), { signIn: provider, identity: q.get("identity"), products });
    const headers = new Headers({ location: r.url, "cache-control": "no-store" });
    const from = rememberFrom(q.get("from"));
    if (from) headers.append("set-cookie", from);
    return new Response(null, { status: 302, headers });
  } catch (e) {
    return errorToDashboard(req, e, "connect.start", provider);
  }
}
