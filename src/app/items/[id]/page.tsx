import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { currentSession } from "../../../web/current";
import { runtime } from "../../../runtime/wiring";
import { webTx } from "../../../web/session";
import { decisionItem } from "../../../web/dashboard/read";
import { decideAction } from "../../actions";
import { plain, when } from "../../_ui/format";

export const dynamic = "force-dynamic";

function Version({ label, v }: { label: string; v: unknown }) {
  if (v === null || v === undefined) return null;
  const o = typeof v === "object" ? (v as Record<string, unknown>) : { text: v };
  return (
    <div className="version">
      <h3>{label}</h3>
      {Object.entries(o).map(([k, x]) => (
        <p key={k}>
          <strong>{k}</strong>: {plain(x)}
        </p>
      ))}
    </div>
  );
}

/** Inspect one waiting decision: the exact content, before and after for a published asset, recipients and scopes. */
export default async function Item({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const s = await currentSession();
  if (!s) redirect("/sign-in");
  const { id } = await params;
  const q = await searchParams;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const deps = await runtime();
  const now = deps.clock.now();
  const d = await webTx(deps.db, s, (c) => decisionItem(c, s, id));
  if (!d) notFound();
  return (
    <main className="narrow">
      <p>
        <Link href="/#decisions">Back to the dashboard</Link>
      </p>
      {q.notice && <p role="status" className="notice">{q.notice}</p>}
      {q.error && <p role="alert" className="error">{q.error}</p>}
      {d.waiting ? (
        <>
          <h1>{d.item.title}</h1>
          <p className="muted">
            Waiting {when(d.item.requestedAt, now)}
            {d.item.expiresAt ? ` · expires ${when(d.item.expiresAt, now)}` : ""}
            {d.item.action ? ` · ${d.item.action.operation} on ${d.item.action.accountName ?? d.item.action.accountId}` : ""}
          </p>
          {d.item.preview.before !== null && d.item.preview.before !== undefined ? (
            <div className="compare">
              <Version label="Live now" v={d.item.preview.before} />
              <Version label="After approval" v={d.item.preview.after} />
            </div>
          ) : (
            <>
              {d.item.preview.title && <h2>{d.item.preview.title}</h2>}
              <blockquote className="preview full">{d.item.preview.text}</blockquote>
            </>
          )}
          <h2>Recipients</h2>
          <ul>
            {d.item.preview.recipients.map((r) => (
              <li key={r.id}>{[r.name, r.address].filter(Boolean).join(" · ") || r.id}</li>
            ))}
            {d.item.preview.recipients.length === 0 && <li className="muted">None (a public change).</li>}
          </ul>
          {d.item.preview.attachments.length > 0 && (
            <>
              <h2>Attachments</h2>
              <ul>
                {d.item.preview.attachments.map((a) => (
                  <li key={a.hash}>{a.name ?? a.hash}</li>
                ))}
              </ul>
            </>
          )}
          <h2>What must be approved</h2>
          <ul>
            {d.item.requirements.map((r) => (
              <li key={r.kind}>
                {r.label}: {r.state === "open" ? "waiting" : r.state} · decided by {r.whoCanDecide.join(" or ")}
                {r.youCanDecide ? " · you can decide" : ""}
              </li>
            ))}
          </ul>
          <p className="muted">An approval covers exactly this content, account, recipients, attachments and live target. Any change voids it and the entry returns once.</p>
          {d.item.requirements.some((r) => r.youCanDecide) && (
            <form action={decideAction} className="row">
              <input type="hidden" name="itemId" value={d.item.id} />
              <input type="hidden" name="returnTo" value={`/items/${d.item.id}`} />
              {d.item.requirements
                .filter((r) => r.youCanDecide)
                .map((r) => (
                  <input key={r.kind} type="hidden" name="kind" value={r.kind} />
                ))}
              <input name="note" placeholder="Note (optional)" aria-label="Note" />
              <button type="submit" name="verdict" value="approve">
                Approve
              </button>
              <button type="submit" name="verdict" value="reject" className="secondary">
                Reject
              </button>
            </form>
          )}
        </>
      ) : (
        <>
          <h1>{d.row.title}</h1>
          <p>
            {d.row.state} · resolved {when(d.row.resolved_at ? new Date(d.row.resolved_at).toISOString() : null, now)}
          </p>
        </>
      )}
      {d.history.length > 0 && (
        <>
          <h2>Decisions so far</h2>
          <ul>
            {d.history.map((h, n) => (
              <li key={n}>
                {h.by} {h.verdict === "approve" ? "approved" : "rejected"} {h.kinds.join(" + ")} {when(h.at, now)}
                {h.stepUp ? " (with second step)" : ""}
                {h.note ? ` · ${h.note}` : ""}
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}
