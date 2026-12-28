/**
 * A page, tool or study an agent built, as a private preview for signed-in people. It runs in an opaque origin: its
 * scripts work, and nothing in it can reach the dashboard, a session, or any other address.
 */
import { currentSession } from "../../../../web/current";
import { runtime } from "../../../../runtime/wiring";
import { webTx } from "../../../../web/session";
import { one } from "../../../../db/pool";
import { picturesOf, withPictures } from "../../../../web/built-page";

export const dynamic = "force-dynamic";

const CSP = "sandbox allow-scripts allow-popups; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const no = (t: string, status: number) => new Response(t, { status, headers: { "cache-control": "no-store" } });
  const s = await currentSession();
  if (!s) return no("Sign in to see this page.", 401);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return no("Not found", 404);
  const deps = await runtime();
  const w = await webTx(deps.db, s, async (c) => {
    const r = await one<{ html: string | null }>(c, `select meta->'agent'->>'html' as html from ov.work_orders where id = $1`, [id]);
    return { html: r?.html ?? null, images: await picturesOf(c, r?.html ?? "") };
  });
  if (!w.html) return no("Not found", 404);
  const html = await withPictures(deps, w.html, w.images);
  return new Response(new Blob([html]).stream(), { status: 200, headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": CSP, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store" } });
}
