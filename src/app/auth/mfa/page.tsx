import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { signInPath } from "../../../web/return-path";
import { currentSession, cookieJar } from "../../../web/current";
import { clearUnverifiedFactors, enrolTotp, listTotpFactors, supabaseServerClient, verifyTotp } from "../../../web/auth-supabase";
import { Submit } from "../../_ui/client";
import { Mark } from "../../_ui/icons";

export const metadata = { title: "Second step" };

export const dynamic = "force-dynamic";

const safe = (p: string) => (p.startsWith("/") && !p.startsWith("//") ? p : "/");

async function verify(form: FormData) {
  "use server";
  const next = safe(String(form.get("next") ?? "/"));
  const ok = await verifyTotp(supabaseServerClient(await cookieJar()), String(form.get("factorId") ?? ""), String(form.get("code") ?? "").replace(/\s/g, ""));
  redirect(ok ? next : `/auth/mfa?next=${encodeURIComponent(next)}&error=1`);
}

function Back({ next }: { next: string }) {
  return (
    <p className="small">
      <a href={next}>Go back without it</a>
    </p>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <main className="auth">
      <div>
        <p className="brand">
          <Mark /> Legiit Overvoid
        </p>
        <div className="card auth-card">
          <h1>Second sign-in step</h1>
          {children}
        </div>
      </div>
    </main>
  );
}

/** The second sign-in step, required for purchase and ad approvals. */
export default async function Mfa({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const next = safe(q.next ?? "/");
  const s = await currentSession();
  if (!s) redirect(signInPath(next));
  if (s.stepUp) redirect(next);
  if (process.env.OV_AUTH === "local") {
    return (
      <Frame>
        <p className="muted">Approving an ad or a purchase needs this step as well as your sign-in link.</p>
        <form action="/auth/local" method="post" className="form">
          <input type="hidden" name="email" value={s.email} />
          <input type="hidden" name="aal" value="aal2" />
          <input type="hidden" name="next" value={next} />
          <button type="submit" className="btn btn-primary btn-block">
            Complete second step
          </button>
          <p className="hint">Local second step for tests and simulation only.</p>
        </form>
        <Back next={next} />
      </Frame>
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
    <Frame>
      <p className="muted">Approving an ad or a purchase needs this step as well as your sign-in link.</p>
      {q.error && (
        <p role="alert" className="notice notice-bad">
          That code did not work. Codes change every 30 seconds, so try the one showing now.
        </p>
      )}
      {enrol && (
        <>
          <p>This is the first time, so set it up once. Open an authenticator app on your phone, such as Google Authenticator or 1Password, scan this code, then type the six digits it shows.</p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="qr" src={enrol.qrSvg} alt="QR code for your authenticator app" width={200} height={200} />
          <p className="small muted break">
            On this phone already? Add this key by hand: <code>{enrol.secret}</code>
          </p>
        </>
      )}
      {factorId ? (
        <form action={verify} className="form">
          <input type="hidden" name="factorId" value={factorId} />
          <input type="hidden" name="next" value={next} />
          <label className="field">
            <span className="label">Six-digit code</span>
            <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required />
          </label>
          <Submit className="btn btn-primary btn-block" busy="Checking…">
            Verify
          </Submit>
        </form>
      ) : (
        <p role="alert" className="notice notice-bad">
          The second step is unavailable right now. Try again in a few minutes. Nothing was approved.
        </p>
      )}
      <Back next={next} />
    </Frame>
  );
}
