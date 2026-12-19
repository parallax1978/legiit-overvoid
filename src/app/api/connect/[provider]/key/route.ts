/**
 * Store a key from a form: POST /api/connect/<provider>/key
 * - API-key providers: identity, external_id, display_name (optional), secret, and the provider's extra fields
 *   (GetResponse: x_domain). The asset is recorded as a candidate to bind.
 * - provider "app": key (app:x, app:youtube, …) and secret.
 * Same-origin form posts from a signed-in person with the operator role (or the owner). The value is never echoed.
 */
import { currentSession } from "../../../../../web/current";
import { connectContext, errorResponse, formOf, sameOrigin } from "../../../../../connections/routes";
import { storeApiKey, storeAppKey } from "../../../../../connections/service";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ provider: string }> }): Promise<Response> {
  try {
    if (!sameOrigin(req)) return Response.json({ ok: false, error: "cross-origin form posts are refused" }, { status: 403 });
    const { provider } = await ctx.params;
    const f = await formOf(req);
    const x = await connectContext();
    const session = await currentSession();
    if (provider === "app") {
      await storeAppKey(x, session, { key: f.key ?? "", secret: f.secret });
      return Response.json({ ok: true, key: f.key });
    }
    const r = await storeApiKey(x, session, { provider, identity: f.identity, externalId: f.external_id, displayName: f.display_name, secret: f.secret, meta: { x_domain: f.x_domain } });
    return Response.json({ ok: true, ...r });
  } catch (e) {
    return errorResponse(e, "connect.key");
  }
}
