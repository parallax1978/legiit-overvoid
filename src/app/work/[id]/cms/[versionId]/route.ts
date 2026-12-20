/**
 * Structured CMS export of one article version (brief: "structured CMS export, draft preview, publication checklist"),
 * as JSON for a person to publish in Legiit's CMS while the blog has no publishing interface. Assisted material: an
 * export is never a delivery or a result. Signed-in dashboard members only, under row-level security.
 */
import { currentSession } from "../../../../../web/current";
import { runtime } from "../../../../../runtime/wiring";
import { webTx } from "../../../../../web/session";
import { cmsSource } from "../../../../../web/dashboard/read";
import { cmsExport, fileSlug } from "../../../../../core/export";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f-]{36}$/;

export async function GET(_req: Request, { params }: { params: Promise<{ id: string; versionId: string }> }): Promise<Response> {
  const s = await currentSession();
  if (!s) return new Response("Sign in to export.", { status: 401, headers: { "cache-control": "no-store" } });
  const { id, versionId } = await params;
  if (!UUID.test(id) || !UUID.test(versionId)) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  const deps = await runtime();
  const src = await webTx(deps.db, s, (c) => cmsSource(c, id, versionId));
  if (!src) return new Response("No article version with that id in this work order.", { status: 404, headers: { "cache-control": "no-store" } });
  const doc = cmsExport(src);
  const name = `${fileSlug(doc.title ?? doc.angle, "article")}-v${doc.version}.cms.json`;
  return new Response(`${JSON.stringify(doc, null, 2)}\n`, {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}
