/**
 * The provider's redirect back: GET /api/connect/<sign-in>/callback?code=…&state=…
 * The state must be the one this person started, unused and unexpired. Tokens go to the vault; assets found are
 * stored as candidates for a person to bind. Nothing is granted. The browser returns to the integration's own page
 * with what happened.
 */
import { currentSession } from "../../../../../web/current";
import { connectContext, errorToDashboard, toDashboard } from "../../../../../connections/routes";
import { completeConnect } from "../../../../../connections/service";
import { SIGN_INS, isSignIn } from "../../../../../connections/catalog";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ provider: string }> }): Promise<Response> {
  const { provider } = await ctx.params;
  try {
    const q = new URL(req.url).searchParams;
    const r = await completeConnect(await connectContext(), await currentSession(), { signIn: provider, state: q.get("state"), code: q.get("code"), error: q.get("error") });
    const title = isSignIn(provider) ? SIGN_INS[provider].title : provider;
    const found = r.candidates && r.inUse === r.candidates ? "the accounts you already use are connected again" : r.candidates === 0 ? "it showed no account Overvoid can use" : `${r.candidates} account${r.candidates === 1 ? "" : "s"} found${r.inUse ? `, ${r.inUse} already in use` : ""}. Choose which one to use below`;
    const missing = r.products.length ? "" : " It granted none of the permissions Overvoid asked for, so connect again and leave every box ticked.";
    const notes = r.notes.length ? ` ${r.notes.join(" ")}` : "";
    return toDashboard(req, { notice: `Connected to ${title}: ${found}. Connecting alone gives Overvoid no permission to act.${missing}${notes}` }, provider);
  } catch (e) {
    return errorToDashboard(req, e, "connect.callback", provider);
  }
}
