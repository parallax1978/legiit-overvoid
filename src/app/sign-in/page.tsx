import { redirect } from "next/navigation";
import { currentSession, cookieJar } from "../../web/current";
import { publicBaseUrl, sendSignInLink, supabaseServerClient } from "../../web/auth-supabase";
import { isInvited } from "../../web/session";
import { runtime } from "../../runtime/wiring";

export const dynamic = "force-dynamic";

async function sendLink(form: FormData) {
  "use server";
  const email = String(form.get("email") ?? "").trim();
  const base = publicBaseUrl();
  if (!email || !base) redirect("/sign-in?sent=1");
  // Only an invited, active person is sent a link (and, on the first one, given a Supabase account).
  if (await isInvited((await runtime()).db, email).catch(() => false)) await sendSignInLink(supabaseServerClient(await cookieJar()), email, `${base}/auth/callback`);
  redirect("/sign-in?sent=1");
}

/** Invite-only sign-in. The answer is the same whether or not an address is invited. */
export default async function SignIn({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  if (await currentSession().catch(() => null)) redirect("/");
  const local = process.env.OV_AUTH === "local";
  return (
    <main className="narrow">
      <h1>Legiit Overvoid</h1>
      <p className="muted">Private. Access is by invitation.</p>
      {q.sent && (
        <p role="status" className="notice">
          If that address is invited, a sign-in link is on its way. Open it in this same browser. It can take a few minutes, works once, and only two an hour can be sent.
        </p>
      )}
      {q.failed && (
        <p role="alert" className="error">
          That sign-in link did not work. A link works once, for an hour, and only in the browser that asked for it. Ask for a new one here, then open it in this browser.
        </p>
      )}
      {local ? (
        <form action="/auth/local" method="post" className="stack">
          <p className="muted">Local sign-in for tests and simulation only.</p>
          <label>
            Email <input name="email" type="email" required autoComplete="email" />
          </label>
          <input type="hidden" name="next" value="/" />
          <button type="submit">Sign in</button>
        </form>
      ) : (
        <form action={sendLink} className="stack">
          <label>
            Email <input name="email" type="email" required autoComplete="email" />
          </label>
          <button type="submit">Email me a sign-in link</button>
        </form>
      )}
    </main>
  );
}
