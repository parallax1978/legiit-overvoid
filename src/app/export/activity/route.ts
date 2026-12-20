/**
 * Activity export: every action of the last 7 days (or ?days=1..90) as a CSV for a person to open in a spreadsheet.
 * Signed-in dashboard members only; read under the web role, so row-level security applies. Cells that a spreadsheet
 * would run as a formula are neutralised (src/core/export.ts). Delivery state and evidence class are separate
 * columns, so verified deliveries, pending checks, waiting decisions and assisted records are never mixed.
 */
import { currentSession } from "../../../web/current";
import { runtime } from "../../../runtime/wiring";
import { webTx } from "../../../web/session";
import { activityExport } from "../../../web/dashboard/read";
import { toCsv } from "../../../core/export";

export const dynamic = "force-dynamic";

const COLUMNS = [
  { key: "updatedAt", label: "Updated (UTC)" },
  { key: "channel", label: "Channel" },
  { key: "operation", label: "Operation" },
  { key: "kind", label: "Kind" },
  { key: "state", label: "State" },
  { key: "reason", label: "Reason" },
  { key: "evidence", label: "Evidence class" },
  { key: "account", label: "Account" },
  { key: "family", label: "Family" },
  { key: "angle", label: "Angle" },
  { key: "destination", label: "Destination" },
  { key: "publicUrl", label: "Public URL" },
  { key: "externalId", label: "Provider id" },
  { key: "submittedAt", label: "Submitted (UTC)" },
  { key: "verifiedAt", label: "Verified (UTC)" },
  { key: "workOrderId", label: "Work order" },
  { key: "actionId", label: "Action" },
] as const;

export async function GET(req: Request): Promise<Response> {
  const s = await currentSession();
  if (!s) return new Response("Sign in to export.", { status: 401, headers: { "cache-control": "no-store" } });
  const days = Number(new URL(req.url).searchParams.get("days") ?? "7");
  if (!Number.isInteger(days) || days < 1 || days > 90) return new Response("days must be a whole number from 1 to 90", { status: 400, headers: { "cache-control": "no-store" } });
  const deps = await runtime();
  const now = deps.clock.now();
  const rows = await webTx(deps.db, s, (c) => activityExport(c, new Date(now.getTime() - days * 86_400_000), now));
  const name = `overvoid-activity-${now.toISOString().slice(0, 10)}-${days}d.csv`;
  return new Response(toCsv(COLUMNS, rows), {
    status: 200,
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}
