/** The whole list of ready-made links as a CSV, one row per link (D-122). Signed-in dashboard members only. */
import { currentSession } from "../../../web/current";
import { runtime } from "../../../runtime/wiring";
import { webTx } from "../../../web/session";
import { readyLinks } from "../../../web/dashboard/links";
import { toCsv } from "../../../core/export";

export const dynamic = "force-dynamic";

const COLUMNS = [
  { key: "article", label: "Article" },
  { key: "address", label: "Article address" },
  { key: "sentence", label: "Find this sentence" },
  { key: "words", label: "Link these words" },
  { key: "to", label: "To this page" },
] as const;

export async function GET(): Promise<Response> {
  const s = await currentSession();
  if (!s) return new Response("Sign in to export.", { status: 401, headers: { "cache-control": "no-store" } });
  const deps = await runtime();
  const { articles } = await webTx(deps.db, s, (c) => readyLinks(c, 2000));
  const rows = articles.flatMap((a) => a.edits.map((e) => ({ article: a.title, address: a.url, sentence: e.sentence, words: e.words, to: e.url })));
  return new Response(toCsv(COLUMNS, rows), {
    status: 200,
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="legiit-blog-links-${deps.clock.now().toISOString().slice(0, 10)}.csv"`, "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}
