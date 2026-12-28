/**
 * A page, tool or study an agent built, as a private preview for signed-in people. It runs in an opaque origin: its
 * scripts work, and nothing in it can reach the dashboard, a session, or any other address.
 */
import { currentSession } from "../../../../web/current";
import { runtime } from "../../../../runtime/wiring";
import { webTx } from "../../../../web/session";
import { all, one } from "../../../../db/pool";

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
    const ids = [...new Set([...(r?.html ?? "").matchAll(/image:([0-9a-f-]{36})/g)].map((m) => m[1]!))];
    return { html: r?.html ?? null, images: ids.length ? await all<{ id: string; entry: { key: string; contentType: string } }>(c, `select id, entry from ov.agent_images where id = any($1::uuid[])`, [ids]) : [] };
  });
  if (!w.html) return no("Not found", 404);
  let html = w.html;
  for (const i of w.images) {
    const body = await deps.media?.store?.get(i.entry.key);
    if (body) html = html.replaceAll(`image:${i.id}`, `data:${i.entry.contentType};base64,${body.toString("base64")}`);
  }
  return new Response(new Blob([html]).stream(), { status: 200, headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": CSP, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store" } });
}
