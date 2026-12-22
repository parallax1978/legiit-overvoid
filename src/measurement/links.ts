/**
 * Short links (brief section 7: short links and QR links for linked activity; plan section 10). A link points at a
 * work order's tracked URL and never changes: a changed destination is a new link (the database refuses edits, and
 * changing what a live published link points to would be a change to published content under review B). Code
 * design and the collision analysis are in ./codes.ts.
 */
import type pg from "pg";
import { one } from "../db/pool";
import { trackedUrl } from "../engine/pipeline/produce";
import { checkTarget, generateCode, LinkRefused, MAX_DRAWS, shortLinkUrl } from "./codes";
import { qrForLink } from "./qr";

export { LinkRefused };

export interface CreatedLink {
  id: string;
  code: string;
  url: string;
  targetUrl: string;
  created: boolean;
}

/**
 * The short link for a work order's tracked URL (`trackedUrl`: utm_* and ov_c added to its destination). One link per
 * work order, asset, placement and variant: calling again returns the same link. Runs as the application role.
 */
export async function createLinkForWorkOrder(
  c: pg.PoolClient,
  input: { workOrderId: string; assetId?: string | null; placementId?: string | null; variantId?: string | null },
  opts: { base: string; random?: (n: number) => Uint8Array },
): Promise<CreatedLink> {
  const wo = await one(c, `select id, channel, family, destination_url, state, work_order_gate_id from ov.work_orders where id = $1`, [input.workOrderId]);
  if (!wo) throw new LinkRefused(`no work order ${input.workOrderId}`);
  if (!wo.destination_url) throw new LinkRefused("the work order has no destination (a link-free placement needs no link)");
  if (!wo.work_order_gate_id || wo.state === "retired" || wo.state === "blocked") throw new LinkRefused(`work order is ${wo.state} and has not passed the seller gate`);
  const target = trackedUrl(wo.destination_url, wo);
  const refused = checkTarget(target, opts.base);
  if (refused) throw new LinkRefused(refused);
  const ids = [wo.id, input.assetId ?? null, input.placementId ?? null, input.variantId ?? null, target];
  const existing = () =>
    one(c, `select id, code from ov.links where work_order_id = $1 and coalesce(asset_id::text, '') = coalesce($2::text, '') and coalesce(placement_id, '') = coalesce($3, '') and coalesce(variant_id, '') = coalesce($4, '') and target_url = $5`, ids);
  const found = await existing();
  if (found) return { id: found.id, code: found.code, url: shortLinkUrl(opts.base, found.code), targetUrl: target, created: false };
  const campaignId = new URL(target).searchParams.get("ov_c");
  for (let draw = 0; draw < MAX_DRAWS; draw++) {
    const code = generateCode(opts.random);
    const row = await one(
      c,
      `insert into ov.links (code, target_url, work_order_id, campaign_id, asset_id, placement_id, variant_id) values ($1, $5, $2, $6, $3, $4, $7)
       on conflict do nothing returning id`,
      [code, wo.id, input.assetId ?? null, input.placementId ?? null, target, campaignId, input.variantId ?? null],
    );
    if (row) return { id: row.id, code, url: shortLinkUrl(opts.base, code), targetUrl: target, created: true };
    const raced = await existing(); // a concurrent call created the same link
    if (raced) return { id: raced.id, code: raced.code, url: shortLinkUrl(opts.base, raced.code), targetUrl: target, created: false };
  }
  throw new LinkRefused(`no free code after ${MAX_DRAWS} draws`);
}

/**
 * A scannable QR code for work that carries one (event invitations, print: brief section 4 family 20). The code
 * encodes the work order's short link, never the long tracked URL, so scans are counted by the redirect like any
 * other click; the PNG goes to the media store and the work order records what was made. Without a short-link base
 * or a media store nothing is made and the reason is recorded: the send itself never waits for a QR code.
 * Runs inside the caller's transaction behind a savepoint, so a refused link leaves the rest of the work intact.
 */
export async function attachQrToWorkOrder(
  c: pg.PoolClient,
  input: { workOrderId: string; now: Date },
  deps: { base: string | null; store: { put(body: Buffer, contentType: string): Promise<{ key: string; url: string; sha256: string }>; publishIn?(message: unknown): Promise<string[]> } | null },
): Promise<{ made: true; code: string; shortUrl: string; targetUrl: string } | { made: false; reason: string }> {
  const record = async (qr: Record<string, unknown>) => {
    await c.query(`update ov.work_orders set meta = meta || $2, updated_at = $3 where id = $1`, [input.workOrderId, { qrCode: qr }, input.now]);
  };
  if (!deps.base) {
    const reason = "no short-link base is configured (OV_SHORT_LINK_BASE or OV_PUBLIC_URL)";
    await record({ unavailable: reason });
    return { made: false, reason };
  }
  if (!deps.store) {
    const reason = "no media store is configured for the QR image";
    await record({ unavailable: reason });
    return { made: false, reason };
  }
  await c.query("savepoint ov_qr");
  try {
    const link = await createLinkForWorkOrder(c, { workOrderId: input.workOrderId }, { base: deps.base });
    const qr = await qrForLink(link.code, { env: { OV_SHORT_LINK_BASE: deps.base } });
    // The PNG is stored (the media store takes raster images); the SVG is made from the same code on demand.
    const png = await deps.store.put(qr.png, "image/png");
    // A code holds only its public short link, and people place it themselves: its image is public from the start.
    await deps.store.publishIn?.(png.url);
    await c.query("release savepoint ov_qr");
    await record({ code: link.code, shortUrl: link.url, targetUrl: link.targetUrl, linkId: link.id, png: { key: png.key, url: png.url, sha256: png.sha256 }, madeAt: input.now.toISOString() });
    return { made: true, code: link.code, shortUrl: link.url, targetUrl: link.targetUrl };
  } catch (e) {
    await c.query("rollback to savepoint ov_qr");
    const reason = e instanceof Error ? e.message : String(e);
    await record({ failed: reason.slice(0, 300) });
    return { made: false, reason };
  }
}
