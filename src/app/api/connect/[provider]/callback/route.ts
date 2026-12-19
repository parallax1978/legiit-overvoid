/**
 * The provider's redirect back: GET /api/connect/<sign-in>/callback?code=…&state=…
 * The state must be the one this person started, unused and unexpired. Tokens go to the vault; assets found are
 * stored as candidates for a person to bind. Nothing is granted. The browser returns to the dashboard's Accounts
 * section with what happened.
 */
import { currentSession } from "../../../../../web/current";
import { connectContext, errorToDashboard, toDashboard } from "../../../../../connections/routes";
import { completeConnect } from "../../../../../connections/service";
import { SIGN_INS, isSignIn } from "../../../../../connections/catalog";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ provider: string }> }): Promise<Response> {
  try {
    const { provider } = await ctx.params;
    const q = new URL(req.url).searchParams;
    const r = await completeConnect(await connectContext(), await currentSession(), { signIn: provider, state: q.get("state"), code: q.get("code"), error: q.get("error") });
    const title = isSignIn(provider) ? SIGN_INS[provider].title : provider;
    const found = r.candidates === 0 ? "no accounts found to bind" : `${r.candidates} account${r.candidates === 1 ? "" : "s"} found; bind the ones to use below`;
    const moved = r.relinked ? `, ${r.relinked} existing binding${r.relinked === 1 ? "" : "s"} moved to it` : "";
    const notes = r.notes.length ? ` Notes: ${r.notes.join(" ")}` : "";
    return toDashboard(req, { notice: `Connected ${title} (${r.products.join(", ") || "no products granted"}): ${found}${moved}. Connecting grants nothing.${notes}` });
  } catch (e) {
    return errorToDashboard(req, e, "connect.callback");
  }
}
