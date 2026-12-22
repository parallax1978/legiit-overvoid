/**
 * A rendered image or video, for signed-in dashboard members only. Until its message is sent a file is in private
 * storage (src/media/store.ts), so this is how the people who decide about it see it. Only files recorded for a work
 * order can be asked for, by record id, and the bytes are checked against the recorded checksum.
 */
import { currentSession } from "../../../web/current";
import { runtime } from "../../../runtime/wiring";
import { webTx } from "../../../web/session";
import { mediaFile } from "../../../web/dashboard/read";
import { sha256 } from "../../../media/render";

export const dynamic = "force-dynamic";

const plain = (text: string, status: number) => new Response(text, { status, headers: { "cache-control": "no-store" } });

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const s = await currentSession();
  if (!s) return plain("Sign in to see this file.", 401);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return plain("Not found", 404);
  const deps = await runtime();
  const file = await webTx(deps.db, s, (c) => mediaFile(c, id));
  if (!file) return plain("Not found", 404);
  const body = (await deps.media?.store?.get(file.key)) ?? null;
  if (!body) return plain("The file is not in storage.", 404);
  if (sha256(body) !== file.sha256) return plain("The stored file is not the one that was checked.", 409);
  const headers: Record<string, string> = {
    "content-type": file.contentType, "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox", "accept-ranges": "bytes",
  };
  // Safari plays a video only from a server that answers byte ranges.
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get("range") ?? "");
  const from = range ? Number(range[1]) : 0;
  if (from >= body.length) return new Response(null, { status: 416, headers: { "content-range": `bytes */${body.length}` } });
  const to = range?.[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
  if (to < from) return new Response(null, { status: 416, headers: { "content-range": `bytes */${body.length}` } });
  // Streamed: a whole response body may hold 4.5 MB on the host, a stream has no such limit.
  const part = new Uint8Array(body.subarray(from, to + 1));
  return new Response(new Blob([part]).stream(), {
    status: range ? 206 : 200,
    headers: { ...headers, "content-length": String(part.length), ...(range ? { "content-range": `bytes ${from}-${to}/${body.length}` } : {}) },
  });
}
