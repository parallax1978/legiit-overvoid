/**
 * Tag event ingestion (/api/events). Only allowlisted site origins may send (OV_EVENT_ORIGINS, exact origins, no
 * wildcard); the Origin header is checked on the request itself, not only through CORS, because a beacon is delivered
 * whatever the CORS answer. Bodies over the contract's size are refused. A malformed event is quarantined with its
 * reason. A valid event is stored once (its event_id de-duplicates replays) with what the request proves about its
 * sender (prefetch, crawler, preview, automation) as a filter and reason: never dropped, so raw and filtered counts
 * both stay countable. Visits are made later from stored events by the tag_visits job.
 */
import { MAX_BODY_BYTES } from "@overvoid/tracking-tag";
import { parseEvent } from "./contract";
import { classifyRequest } from "./classify";
import { normalizeOrigin, type MeasurementConfig, type MeasurementPort } from "./port";
import { jsonLog } from "../runtime/production";

function allowedOrigin(req: Request, cfg: MeasurementConfig): string | null {
  const o = req.headers.get("origin");
  if (!o) return null;
  const n = normalizeOrigin(o);
  return n && cfg.eventOrigins.has(n) ? n : null;
}

function cors(origin: string): Record<string, string> {
  return { "Access-Control-Allow-Origin": origin, "Access-Control-Expose-Headers": "X-Overvoid-Receipt, X-Overvoid-Filter", Vary: "Origin" };
}

/** CORS preflight. The tag sends text/plain (no preflight), but a site may post JSON itself. */
export function preflight(req: Request, cfg: MeasurementConfig): Response {
  const origin = allowedOrigin(req, cfg);
  if (!origin) return new Response(null, { status: 403, headers: { Vary: "Origin" } });
  const method = req.headers.get("access-control-request-method");
  if (method && method !== "POST") return new Response(null, { status: 405, headers: { ...cors(origin), Allow: "POST, OPTIONS" } });
  return new Response(null, { status: 204, headers: { ...cors(origin), "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" } });
}

async function readCapped(req: Request, cap: number): Promise<string | null> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > cap) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

async function quarantine(port: MeasurementPort, origin: string, reason: string, body: string | null): Promise<void> {
  await port.db.tx("ov_ingest", (c) => c.query(`insert into ov.events_quarantine (source, received_at, origin, reason, body) values ('tag', $1, $2, $3, $4)`, [port.now(), origin, reason, body]));
}

export async function ingestEvent(req: Request, getPort: () => Promise<MeasurementPort>): Promise<Response> {
  let port: MeasurementPort;
  try {
    port = await getPort();
  } catch (e) {
    jsonLog("events_no_database", { message: e instanceof Error ? e.message : String(e) });
    return new Response("unavailable", { status: 503 });
  }
  const origin = allowedOrigin(req, port.config);
  if (!origin) return new Response("origin not allowed", { status: 403, headers: { Vary: "Origin" } });
  const headers = cors(origin);
  try {
    const text = await readCapped(req, MAX_BODY_BYTES);
    if (text === null) {
      await quarantine(port, origin, `body over ${MAX_BODY_BYTES} bytes`, null);
      return new Response("event too large", { status: 413, headers });
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      await quarantine(port, origin, "body is not JSON", text);
      return Response.json({ error: "malformed", reason: "body is not JSON" }, { status: 400, headers });
    }
    const parsed = parseEvent(json);
    if (!parsed.ok) {
      await quarantine(port, origin, parsed.reason, text);
      return Response.json({ error: "malformed", reason: parsed.reason }, { status: 400, headers });
    }
    // The tag reports the page it runs on, so its page is on the origin that sent it.
    if (new URL(parsed.event.page_url).origin !== origin) {
      const reason = "page_url is not on the sending origin";
      await quarantine(port, origin, reason, text);
      return Response.json({ error: "malformed", reason }, { status: 400, headers });
    }
    const cls = classifyRequest(req);
    const payload = { ...parsed.event, ingest: { filter: cls.filter, reason: cls.reason, origin, ...(parsed.stripped.length ? { stripped: parsed.stripped } : {}) } };
    const r = await port.db.tx("ov_ingest", (c) => c.query(`insert into ov.events_raw (event_id, source, received_at, payload) values ($1, 'tag', $2, $3) on conflict (event_id) do nothing`, [parsed.event.event_id, port.now(), payload]));
    return new Response(null, { status: 204, headers: { ...headers, "X-Overvoid-Receipt": r.rowCount ? "stored" : "duplicate", "X-Overvoid-Filter": cls.filter ?? "none" } });
  } catch (e) {
    jsonLog("events_ingest_failed", { message: e instanceof Error ? e.message : String(e) });
    return new Response("unavailable", { status: 503, headers });
  }
}
