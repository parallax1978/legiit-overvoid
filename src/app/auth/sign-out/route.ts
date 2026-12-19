import { seeOther } from "../../../web/http";
import { cookies } from "next/headers";
import { cookieJar } from "../../../web/current";
import { supabaseServerClient, AuthNotConfigured } from "../../../web/auth-supabase";
import { LOCAL_SESSION_COOKIE } from "../../../web/auth-local";

export const dynamic = "force-dynamic";

export async function POST() {
  (await cookies()).delete(LOCAL_SESSION_COOKIE);
  if (process.env.OV_AUTH !== "local") {
    try {
      await supabaseServerClient(await cookieJar()).auth.signOut();
    } catch (e) {
      if (!(e instanceof AuthNotConfigured)) throw e;
    }
  }
  return seeOther("/sign-in");
}
