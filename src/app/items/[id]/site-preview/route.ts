/**
 * Private preview of a waiting change to Overvoid's own site, for the reviewer only: the live or proposed version,
 * control or variant, rendered by the public template. Signed-in dashboard members only; framed by the dashboard
 * (frame-ancestors 'self') in a sandboxed frame; never indexed and never cached.
 */
import { currentSession } from "../../../../web/current";
import { runtime } from "../../../../runtime/wiring";
import { webTx } from "../../../../web/session";
import { decisionItem } from "../../../../web/dashboard/read";
import { previewHtml } from "../../../../site/preview";
import { PREVIEW_CSP } from "../../../../site/render";

export const dynamic = "force-dynamic";

const HEADERS = { "content-type": "text/html; charset=utf-8", "content-security-policy": PREVIEW_CSP, "x-content-type-options": "nosniff", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" };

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
  const html = previewHtml(site, side, arm);
  return html ? new Response(html, { status: 200, headers: HEADERS }) : new Response("No such version in this decision.", { status: 404, headers: { "cache-control": "no-store" } });
}
