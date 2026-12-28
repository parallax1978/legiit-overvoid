/**
 * Public pages, served only on the configured marketing host (OV_SITE_ORIGIN). The request proxy rewrites every path
 * on that host to /site/...; this handler checks the host again and answers 404 on any other host, so the dashboard's
 * host never serves a public page.
 *
 * - /<slug>: the page. While a variant runs, each view is shown the variant with the recorded share's probability
 *   (no cookie and no stored identifier). A tool page answers its calculator from the query string.
 * - /<slug>/go?v=<version hash>: the page's call to action, counted for that version, then 302 to its target.
 * - any path with a redirect: the redirect (a seller-recruitment target, or one the directory's last render saw
 *   redirect to seller sign-up, is never followed: 410, OD-10; the same holds for a call to action).
 *
 * Counters (views, calls to action followed, calculator uses) are kept per version and day; requests the ingest
 * classification filters (crawlers, link scanners, prefetches, HEAD) are counted apart, never as views. A counter that
 * cannot be written never stops the page from being served.
 */
import { one } from "../db/pool";
import { recruitsAtServe } from "../core/policy/serve-check";
import { classifyRequest } from "../measurement/classify";
import { requestHost } from "./config";
import { contentHash, isRedirectPath, isSlug, type PageDocument } from "./document";
import { renderPage, cspFor } from "./render";
import type { SitePort } from "./port";

const TEXT = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const notFound = (head: boolean) => new Response(head ? null : "Not found", { status: 404, headers: TEXT });

interface PublicPage {
  id: string;
  slug: string;
  stateHash: string;
  control: { document: PageDocument; hash: string };
  variant: { document: PageDocument; hash: string; share: number } | null;
}

async function loadPublicPage(port: SitePort, slug: string): Promise<PublicPage | null> {
  return port.db.tx("ov_ingest", async (c) => {
    const p = await one<any>(c, `select id, slug, state_hash, live_version_id, variant_version_id, variant_share from ov.site_pages where slug = $1`, [slug]);
    if (!p) return null;
    const cv = await one<any>(c, `select document, content_hash from ov.site_page_versions where id = $1`, [p.live_version_id]);
    const vv = p.variant_version_id ? await one<any>(c, `select document, content_hash from ov.site_page_versions where id = $1`, [p.variant_version_id]) : null;
    if (!cv) return null;
    return { id: p.id, slug: p.slug, stateHash: p.state_hash, control: { document: cv.document, hash: cv.content_hash }, variant: vv ? { document: vv.document, hash: vv.content_hash, share: Number(p.variant_share) } : null };
  });
}

async function count(port: SitePort, pageId: string, versionHash: string, field: "views" | "cta_clicks" | "tool_uses" | "filtered", extra: "tool_uses" | null = null): Promise<void> {
  const day = port.now().toISOString().slice(0, 10);
  const cols = { views: 0, cta_clicks: 0, tool_uses: 0, filtered: 0 };
  cols[field] = 1;
  if (extra) cols[extra] = 1;
  try {
    await port.db.tx("ov_ingest", (c) =>
      c.query(
        `insert into ov.site_page_stats (page_id, version_hash, day, views, cta_clicks, tool_uses, filtered) values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (page_id, version_hash, day) do update set views = ov.site_page_stats.views + excluded.views, cta_clicks = ov.site_page_stats.cta_clicks + excluded.cta_clicks,
           tool_uses = ov.site_page_stats.tool_uses + excluded.tool_uses, filtered = ov.site_page_stats.filtered + excluded.filtered`,
        [pageId, versionHash, day, cols.views, cols.cta_clicks, cols.tool_uses, cols.filtered],
      ),
    );
  } catch (e) {
    port.log("site_count_not_recorded", { field, message: e instanceof Error ? e.message.slice(0, 200) : String(e).slice(0, 200) });
  }
}

export async function handleSitePublic(req: Request, segments: string[], getPort: () => Promise<SitePort>): Promise<Response> {
  const head = req.method === "HEAD";
  if (req.method !== "GET" && !head) return new Response(null, { status: 405, headers: { ...TEXT, allow: "GET, HEAD" } });
  let port: SitePort;
  try {
    port = await getPort();
  } catch {
    return new Response(null, { status: 503, headers: TEXT });
  }
  const origin = port.config.origin;
  if (!origin || requestHost(req.headers) !== new URL(origin).host) return notFound(head);
  const path = `/${segments.join("/")}`;
  const url = new URL(req.url);
  const cls = classifyRequest(req);
  try {
    // A call to action, counted for the version that showed it.
    const go = /^\/([a-z0-9-]+)\/go$/.exec(path);
    if (go && isSlug(go[1])) {
      const page = await loadPublicPage(port, go[1]);
      const v = url.searchParams.get("v");
      const version = page && (page.control.hash === v ? page.control : page.variant?.hash === v ? page.variant : null);
      const href = version?.document.cta?.href;
      if (!page || !version || !href) return notFound(head);
      if (await port.db.tx("ov_ingest", (c) => recruitsAtServe(c, href))) return new Response(head ? null : "This link is not available.", { status: 410, headers: TEXT });
      await count(port, page.id, version.hash, cls.filter ? "filtered" : "cta_clicks");
      return new Response(null, { status: 302, headers: { location: href, "cache-control": "no-store", "referrer-policy": "strict-origin-when-cross-origin" } });
    }
    // A picture of a live page an agent built.
    const pic = /^\/i\/([0-9a-f-]{36})$/.exec(path)?.[1];
    if (pic) {
      const entry = await port.db.tx("ov_ingest", (c) => one<{ entry: { key: string; contentType: string } }>(c, `select entry from ov.agent_images where id = $1 and exists (select 1 from ov.site_page_versions v join ov.site_pages p on p.live_version_id = v.id where position('image:' || $1::text in v.document->>'html') > 0)`, [pic]));
      const body = entry ? await port.picture?.(entry.entry.key) : null;
      if (!entry || !body) return notFound(head);
      return new Response(head ? null : new Blob([new Uint8Array(body)]).stream(), { status: 200, headers: { "content-type": entry.entry.contentType, "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff" } });
    }
    // A redirect at this path.
    if (isRedirectPath(path)) {
      const r = await port.db.tx("ov_ingest", (c) => one<any>(c, `select v.target, v.status from ov.site_redirects r join ov.site_redirect_versions v on v.id = r.current_version_id where r.path = $1`, [path]));
      if (r?.target) {
        if (await port.db.tx("ov_ingest", (c) => recruitsAtServe(c, r.target))) return new Response(head ? null : "This link is not available.", { status: 410, headers: TEXT });
        return new Response(null, { status: Number(r.status), headers: { location: r.target, "cache-control": "no-store" } });
      }
    }
    // A page.
    const slug = segments.length === 1 ? segments[0]! : "";
    if (!isSlug(slug)) return notFound(head);
    const page = await loadPublicPage(port, slug);
    if (!page) return notFound(head);
    const shown = page.variant && port.random() < page.variant.share ? page.variant : page.control;
    const pageUrl = `${origin}/${slug}`;
    const { html, toolUsed } = renderPage(shown.document, { url: pageUrl, stateHash: page.stateHash, versionHash: shown.hash, mode: "public", ctaHref: shown.document.cta ? `${pageUrl}/go?v=${shown.hash}` : undefined, query: url.searchParams });
    if (contentHash(shown.document) !== shown.hash) port.log("site_version_hash_mismatch", { slug, version: shown.hash });
    await count(port, page.id, shown.hash, cls.filter ? "filtered" : "views", !cls.filter && toolUsed ? "tool_uses" : null);
    return new Response(head ? null : html, {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": cspFor(shown.document, "public"),
        "x-content-type-options": "nosniff",
        "referrer-policy": "strict-origin-when-cross-origin",
        "cache-control": "no-store",
        "x-overvoid-state": page.stateHash,
        "x-overvoid-version": shown.hash,
      },
    });
  } catch (e) {
    port.log("site_public_error", { message: e instanceof Error ? e.message.slice(0, 200) : String(e).slice(0, 200) });
    return new Response(null, { status: 503, headers: TEXT });
  }
}
