/**
 * Private preview of a waiting change to Overvoid's own site, for the reviewer only: the live or proposed version,
 * control or variant, rendered by the public template. Signed-in dashboard members only; framed by the dashboard
 * (frame-ancestors 'self') in a sandboxed frame; never indexed and never cached.
 */
import { currentSession } from "../../../../web/current";
import { runtime } from "../../../../runtime/wiring";
import { webTx } from "../../../../web/session";
import { decisionItem } from "../../../../web/dashboard/read";
import { previewPage } from "../../../../site/preview";
import { picturesOf, withPictures } from "../../../../web/built-page";

export const dynamic = "force-dynamic";

const HEADERS = { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" };

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const s = await currentSession();
  if (!s) return new Response("Sign in to see this preview.", { status: 401, headers: { "cache-control": "no-store" } });
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return new Response("Not found", { status: 404 });
  const q = new URL(req.url).searchParams;
  const side = q.get("side") === "live" ? "live" : "proposed";
  const arm = q.get("arm") === "variant" ? "variant" : "control";
  const deps = await runtime();
  const d = await webTx(deps.db, s, (c) => decisionItem(c, s, id));
  const site = d ? (d.waiting ? d.item.preview.site : d.row.preview?.site) : null;
  const page = previewPage(site, side, arm);
  const html = page ? await withPictures(deps, page.html, await webTx(deps.db, s, (c) => picturesOf(c, page.html))) : null;
  return html ? new Response(new Blob([html]).stream(), { status: 200, headers: { ...HEADERS, "content-security-policy": page!.csp } }) : new Response("No such version in this decision.", { status: 404, headers: { "cache-control": "no-store" } });
}
