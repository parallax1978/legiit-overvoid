import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { currentSession, cookieJar } from "../../web/current";
import { publicBaseUrl, sendSignInLink, supabaseServerClient } from "../../web/auth-supabase";
import { isInvited } from "../../web/session";
import { runtime } from "../../runtime/wiring";
import { RETURN_COOKIE, safeReturn } from "../../web/return-path";
import { ReturnField, Submit } from "../_ui/client";
import { Mark } from "../_ui/icons";

export const metadata = { title: "Sign in" };

export const dynamic = "force-dynamic";

async function sendLink(form: FormData) {
  "use server";
  const email = String(form.get("email") ?? "").trim();
  const base = publicBaseUrl();
  const next = safeReturn(form.get("next"));
  if (next !== "/") (await cookies()).set(RETURN_COOKIE, next, { httpOnly: true, sameSite: "lax", path: "/auth", maxAge: 3600, secure: base?.startsWith("https:") ?? false });
  if (!email || !base) redirect("/sign-in?sent=1");
  // Only an invited, active person is sent a link (and, on the first one, given a Supabase account).
  if (await isInvited((await runtime()).db, email).catch(() => false)) await sendSignInLink(supabaseServerClient(await cookieJar()), email, `${base}/auth/callback`);
  redirect("/sign-in?sent=1");
}

/** Invite-only sign-in. The answer is the same whether or not an address is invited. */
export default async function SignIn({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const next = safeReturn(q.next);
  if (await currentSession().catch(() => null)) redirect(next);
  const local = process.env.OV_AUTH === "local";
  return (
    <main className="auth">
      <div>
        <p className="brand">
          <Mark /> Legiit Overvoid
        </p>
        <div className="card auth-card">
          <h1>Sign in</h1>
          <p className="muted">Private. Access is by invitation.</p>
          {q.sent && (
            <p role="status" className="notice notice-good">
              If that address is invited, a sign-in link is on its way. Open it in this same browser. It can take a few minutes, works once, and only two an hour can be sent.
            </p>
          )}
          {q.failed && (
            <p role="alert" className="notice notice-bad">
              That sign-in link did not work. A link works once, for an hour, and only in the browser that asked for it. Ask for a new one here, then open it in this browser.
            </p>
          )}
          {local ? (
            <form action="/auth/local" method="post" className="form">
              <label className="field">
                <span className="label">Email</span>
                <input name="email" type="email" required autoComplete="email" />
              </label>
              <ReturnField to={next} />
              <button type="submit" className="btn btn-primary btn-block">
                Sign in
              </button>
              <p className="hint">Local sign-in for tests and simulation only.</p>
            </form>
          ) : (
            <form action={sendLink} className="form">
              <label className="field">
                <span className="label">Email</span>
                <input name="email" type="email" required autoComplete="email" />
              </label>
              <ReturnField to={next} />
              <Submit className="btn btn-primary btn-block" busy="Sending…">
                Email me a sign-in link
              </Submit>
            </form>
          )}
        </div>
      </div>
    </main>
  );
}
