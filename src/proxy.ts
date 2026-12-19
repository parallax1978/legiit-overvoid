/**
 * Refreshes dashboard sign-in cookies before pages render (Supabase sessions rotate their tokens). It never decides
 * access: pages and dashboard routes verify the person themselves. Machine routes are excluded: the pulse, recovery,
 * event ingestion, short links, the durable-run endpoints and the chat agent's own mount.
 *
 * On the configured marketing host (OV_SITE_ORIGIN) every path is rewritten to the public site route (/site/...),
 * so that host serves public pages and redirects only, never the dashboard. Short links (/r/...) are excluded from
 * this proxy and keep working on every host. The site API (/api/site/...) authenticates its own bearer key and needs
 * no sign-in cookie.
 */
import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { marketingHost, requestHost } from "./site/config";

export async function proxy(request: NextRequest) {
  const site = marketingHost(process.env);
  if (site && requestHost(request.headers) === site) {
    const path = request.nextUrl.pathname === "/" ? "" : request.nextUrl.pathname;
    return NextResponse.rewrite(new URL(`/site${path}${request.nextUrl.search}`, request.url));
  }
  if (request.nextUrl.pathname.startsWith("/api/site/")) return NextResponse.next();
  const response = NextResponse.next({ request });
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (process.env.OV_AUTH === "local" || !url || !key) return response;
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(list, headers) {
        for (const c of list) response.cookies.set(c.name, c.value, c.options);
        for (const [k, v] of Object.entries(headers ?? {})) response.headers.set(k, v);
      },
    },
  });
  await supabase.auth.getClaims();
  return response;
}

export const config = {
  matcher: ["/((?!api/tick|api/recover|api/events|r/|\\.well-known/workflow/|eve/|_next/static|_next/image|favicon.ico).*)"],
};
