/**
 * Short-link redirect (/r/[code]). Every request for a known code is recorded in events_raw as a click (source
 * 'redirect') with what the request proves about its sender (HEAD resolution, prefetch, crawler, preview) and the
 * reason, then answered: 302 to the stored target, 410 for a retired link. Unknown codes get 404. Only stored targets
 * are ever redirected to (no open redirect). A click is never a visit: visits come only from landing evidence.
 */
import { randomUUID } from "node:crypto";
import { one } from "../db/pool";
import { recruitsAtServe } from "../core/policy/serve-check";
import { classifyRequest } from "./classify";
import { normalizeCode } from "./codes";
import type { MeasurementPort } from "./port";
import { jsonLog } from "../runtime/production";

const NO_STORE = { "Cache-Control": "private, no-store" };

function refererOrigin(h: string | null): string | null {
  if (!h) return null;
  try {
    const u = new URL(h);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

export async function redirectLink(req: Request, rawCode: string, getPort: () => Promise<MeasurementPort>): Promise<Response> {
  const head = req.method === "HEAD";
  const notFound = () => new Response(head ? null : "Not found", { status: 404, headers: { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8" } });
  const code = normalizeCode(rawCode);
  if (!code) return notFound();
  let port: MeasurementPort;
  let link: any;
  try {
    port = await getPort();
    link = await port.db.tx("ov_ingest", async (c) => {
      const l = await one(c, `select id, code, target_url, active, work_order_id, campaign_id, asset_id, placement_id, variant_id from ov.links where code = $1`, [code]);
      return l ? { ...l, recruits: await recruitsAtServe(c, String(l.target_url)) } : null;
    });
  } catch (e) {
    jsonLog("redirect_no_database", { message: e instanceof Error ? e.message : String(e) });
    return new Response(null, { status: 503, headers: NO_STORE });
  }
  if (!link) return notFound();
  // A redirect to a seller-recruitment destination is blocked by the seller rule (OD-10) even if one was stored,
  // including a target the directory's last render saw redirect to seller sign-up.
  const outcome = !link.active ? "gone" : link.recruits ? "blocked" : "redirected";
  const cls = classifyRequest(req);
  const now = port.now();
  const payload = {
    v: 1,
    type: "click",
    source: "redirect",
    occurred_at: now.toISOString(),
    code,
    link_id: link.id,
    work_order_id: link.work_order_id,
    campaign_id: link.campaign_id,
    asset_id: link.asset_id,
    placement_id: link.placement_id,
    variant_id: link.variant_id,
    method: req.method,
    referrer: refererOrigin(req.headers.get("referer")),
    outcome,
    ingest: { filter: cls.filter, reason: cls.reason },
  };
  try {
    await port.db.tx("ov_ingest", (c) => c.query(`insert into ov.events_raw (event_id, source, received_at, payload) values ($1, 'redirect', $2, $3)`, [randomUUID(), now, payload]));
  } catch (e) {
    // The visitor still reaches the page; the missing click is logged (counts read unknown, never zero).
    jsonLog("redirect_click_not_recorded", { code, message: e instanceof Error ? e.message : String(e) });
  }
  if (outcome === "redirected") return new Response(null, { status: 302, headers: { ...NO_STORE, Location: link.target_url } });
  return new Response(head ? null : "This link is no longer available.", { status: 410, headers: { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8" } });
}
