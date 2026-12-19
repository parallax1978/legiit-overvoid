import { NextResponse, type NextRequest } from "next/server";
import { seeOther } from "../../../web/http";
import { cookies } from "next/headers";
import { LOCAL_SESSION_COOKIE, localAuthAllowed, signLocalSession } from "../../../web/auth-local";
import type { EnvironmentName } from "../../../core/policy/engine";

export const dynamic = "force-dynamic";

/**
 * Local sign-in for browser tests and simulation. Refused unless OV_AUTH is "local" and the environment is test or
 * simulation; the session still maps only to an invited, active person in the database.
 */
export async function POST(req: NextRequest) {
  const env = process.env.OV_ENV as EnvironmentName;
  const secret = process.env.OV_LOCAL_AUTH_SECRET ?? "";
  if (process.env.OV_AUTH !== "local" || !localAuthAllowed(env) || secret.length < 32) return new NextResponse("not found", { status: 404 });
  const form = await req.formData();
  const email = String(form.get("email") ?? "").trim();
  const aal = form.get("aal") === "aal2" ? "aal2" : "aal1";
  const next = String(form.get("next") ?? "/");
  (await cookies()).set(LOCAL_SESSION_COOKIE, signLocalSession({ email, aal }, secret), { httpOnly: true, sameSite: "lax", path: "/", secure: req.nextUrl.protocol === "https:" });
  return seeOther(next.startsWith("/") && !next.startsWith("//") ? next : "/");
}
