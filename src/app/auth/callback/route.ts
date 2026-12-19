import type { NextRequest } from "next/server";
import { seeOther } from "../../../web/http";
import { cookieJar } from "../../../web/current";
import { exchangeCode, supabaseServerClient } from "../../../web/auth-supabase";

export const dynamic = "force-dynamic";

/** The sign-in link lands here: exchange the one-time code for a session, then open the dashboard. */
export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get("code");
  const ok = code ? await exchangeCode(supabaseServerClient(await cookieJar()), code) : false;
  return seeOther(ok ? "/" : "/sign-in");
}
