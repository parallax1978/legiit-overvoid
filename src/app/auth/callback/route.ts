import type { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { seeOther } from "../../../web/http";
import { cookieJar } from "../../../web/current";
import { exchangeCode, supabaseServerClient } from "../../../web/auth-supabase";
import { RETURN_COOKIE, safeReturn } from "../../../web/return-path";

export const dynamic = "force-dynamic";

/**
 * The sign-in link lands here: exchange the one-time code for a session, then open the screen the person first asked
 * for (kept in this browser when the link was requested), or Overview. A link that was used
 * before, has expired or was opened in another browser says so on the sign-in page instead of just showing it again.
 */
export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get("code");
  const ok = code ? await exchangeCode(supabaseServerClient(await cookieJar()), code) : false;
  if (!ok) return seeOther("/sign-in?failed=1");
  const jar = await cookies();
  const to = safeReturn(jar.get(RETURN_COOKIE)?.value);
  jar.delete({ name: RETURN_COOKIE, path: "/auth" });
  return seeOther(to);
}
