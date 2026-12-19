/**
 * Disconnect: POST /api/connect/<provider>/disconnect with connection_id (provider "app": key).
 * The connection is revoked, its secrets deleted, and the operations of the accounts that used it wait as needing a
 * connection. Same-origin form posts from a person with the operator role (or the owner).
 */
import { currentSession } from "../../../../../web/current";
import { connectContext, errorResponse, formOf, sameOrigin } from "../../../../../connections/routes";
import { disconnect, removeAppKey } from "../../../../../connections/service";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ provider: string }> }): Promise<Response> {
  try {
    if (!sameOrigin(req)) return Response.json({ ok: false, error: "cross-origin form posts are refused" }, { status: 403 });
    const { provider } = await ctx.params;
    const f = await formOf(req);
    const x = await connectContext();
    const session = await currentSession();
    if (provider === "app") return Response.json({ ok: true, ...(await removeAppKey(x, session, f.key ?? "")) });
    return Response.json({ ok: true, ...(await disconnect(x, session, { connectionId: f.connection_id ?? "", provider })) });
  } catch (e) {
    return errorResponse(e, "connect.disconnect");
  }
}
