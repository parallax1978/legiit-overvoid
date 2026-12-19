import { redirect } from "next/navigation";
import { currentSession, cookieJar } from "../../../web/current";
import { clearUnverifiedFactors, enrolTotp, listTotpFactors, supabaseServerClient, verifyTotp } from "../../../web/auth-supabase";

export const dynamic = "force-dynamic";

const safe = (p: string) => (p.startsWith("/") && !p.startsWith("//") ? p : "/");

async function verify(form: FormData) {
  "use server";
  const next = safe(String(form.get("next") ?? "/"));
  const ok = await verifyTotp(supabaseServerClient(await cookieJar()), String(form.get("factorId") ?? ""), String(form.get("code") ?? "").replace(/\s/g, ""));
  redirect(ok ? next : `/auth/mfa?next=${encodeURIComponent(next)}&error=1`);
}

/** The second sign-in step, required for purchase and ad approvals. */
export default async function Mfa({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const next = safe(q.next ?? "/");
  const s = await currentSession();
  if (!s) redirect("/sign-in");
  if (s.stepUp) redirect(next);
  if (process.env.OV_AUTH === "local") {
    return (
      <main className="narrow">
        <h1>Second sign-in step</h1>
        <form action="/auth/local" method="post" className="stack">
          <p className="muted">Local second step for tests and simulation only.</p>
          <input type="hidden" name="email" value={s.email} />
          <input type="hidden" name="aal" value="aal2" />
          <input type="hidden" name="next" value={next} />
          <button type="submit">Complete second step</button>
        </form>
      </main>
    );
  }
  const client = supabaseServerClient(await cookieJar());
  const verified = (await listTotpFactors(client)).find((f) => f.status === "verified");
  let enrol: Awaited<ReturnType<typeof enrolTotp>> = null;
  if (!verified) {
    await clearUnverifiedFactors(client);
    enrol = await enrolTotp(client);
  }
  const factorId = verified?.id ?? enrol?.factorId ?? "";
  return (
    <main className="narrow">
      <h1>Second sign-in step</h1>
      {q.error && <p role="alert" className="error">That code did not work. Try the current one.</p>}
      {enrol && (
        <>
          <p>Scan this with an authenticator app, then enter the six-digit code.</p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={enrol.qrSvg} alt="QR code for your authenticator app" width={200} height={200} />
          <p className="muted">
            Or enter this key: <code>{enrol.secret}</code>
          </p>
        </>
      )}
      {factorId ? (
        <form action={verify} className="stack">
          <input type="hidden" name="factorId" value={factorId} />
          <input type="hidden" name="next" value={next} />
          <label>
            Code <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required />
          </label>
          <button type="submit">Verify</button>
        </form>
      ) : (
        <p role="alert" className="error">The second step is unavailable right now.</p>
      )}
    </main>
  );
}
