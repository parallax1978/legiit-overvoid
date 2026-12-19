/**
 * First-party event ingestion (event contract v1, packages/tracking-tag). Public: the tag on Legiit's pages posts here
 * from origins listed in OV_EVENT_ORIGINS. Logic in src/measurement/ingest.ts.
 */
import { ingestEvent, preflight } from "../../../measurement/ingest";
import { measurementConfig, measurementPort } from "../../../measurement/port";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  return ingestEvent(req, measurementPort);
}

export async function OPTIONS(req: Request): Promise<Response> {
  return preflight(req, await measurementConfig());
}
