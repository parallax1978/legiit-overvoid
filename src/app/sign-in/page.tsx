import { redirect } from "next/navigation";
import { currentSession, cookieJar } from "../../web/current";
import { publicBaseUrl, sendSignInLink, supabaseServerClient } from "../../web/auth-supabase";

export const dynamic = "force-dynamic";

async function sendLink(form: FormData) {
  "use server";
  const email = String(form.get("email") ?? "").trim();
  const base = publicBaseUrl();
  if (!email || !base) redirect("/sign-in?sent=1");
  await sendSignInLink(supabaseServerClient(await cookieJar()), email, `${base}/auth/callback`);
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
      {q.sent && <p role="status" className="notice">If that address is invited, a sign-in link is on its way.</p>}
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
