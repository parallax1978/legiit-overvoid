/**
 * The provider's redirect back: GET /api/connect/<sign-in>/callback?code=…&state=…
 * The state must be the one this person started, unused and unexpired. Tokens go to the vault; assets found are
 * stored as candidates for a person to bind. Nothing is granted.
 */
import { currentSession } from "../../../../../web/current";
import { connectContext, errorResponse } from "../../../../../connections/routes";
import { completeConnect } from "../../../../../connections/service";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ provider: string }> }): Promise<Response> {
  try {
    const { provider } = await ctx.params;
    const q = new URL(req.url).searchParams;
    const r = await completeConnect(await connectContext(), await currentSession(), { signIn: provider, state: q.get("state"), code: q.get("code"), error: q.get("error") });
    return Response.json({ ok: true, ...r }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return errorResponse(e, "connect.callback");
  }
}
