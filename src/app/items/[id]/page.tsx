import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { currentSession } from "../../../web/current";
import { runtime } from "../../../runtime/wiring";
import { webTx } from "../../../web/session";
import { decisionItem } from "../../../web/dashboard/read";
import { decideAction } from "../../actions";
import { plain, when } from "../../_ui/format";
import type { SitePreview } from "../../../site/preview";
import { describeRedirect } from "../../../site/render";
import { PurchaseTerms } from "../../_ui/purchase";
import { MediaFiles, PitchChanges, RequestedItems } from "../../_ui/sections";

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

/**
 * A change to Overvoid's own site: the live state the approval binds to and the state after approval, each version
 * rendered by the public template in a private, sandboxed frame (no scripts, no forms, no navigation).
 */
function SiteChange({ id, site }: { id: string; site: SitePreview }) {
  const problems = site.problems.length > 0 && (
    <ul role="alert" className="error">
      {site.problems.map((p) => (
        <li key={p}>{p}</li>
      ))}
    </ul>
  );
  if (site.kind === "redirect") {
    return (
      <>
        {problems}
        <div className="compare">
          <div className="version">
            <h3>Live now</h3>
            <p>{site.live ? describeRedirect(site.live.state) : "Not known"}</p>
          </div>
          <div className="version">
            <h3>After approval</h3>
            <p>{site.proposed ? describeRedirect(site.proposed.state) : "No valid change"}</p>
          </div>
        </div>
      </>
    );
  }
  const arms = (["control", "variant"] as const).filter((arm) => arm === "control" || site.live?.state.variant || site.proposed?.state.variant);
  return (
    <>
      {problems}
      {arms.map((arm) => (
        <div className="compare" key={arm}>
          {(["live", "proposed"] as const).map((side) => {
            const st = site[side];
            const shown = st && (arm === "control" || st.state.variant);
            const label = `${side === "live" ? "Live now" : "After approval"}${arms.length > 1 ? ` · ${arm}` : ""}`;
            return (
              <div className="version" key={side}>
                <h3>{label}</h3>
                {shown ? (
                  <iframe title={`${label}: /${site.slug}`} src={`/items/${id}/site-preview?side=${side}&arm=${arm}`} sandbox="" loading="lazy" className="site-preview" />
                ) : (
                  <p className="muted">{side === "live" && !st ? "Not live yet: a new page." : arm === "variant" ? "No variant." : "No valid change."}</p>
                )}
              </div>
            );
          })}
        </div>
      ))}
      <p className="muted">
        /{site.slug} · state {site.live?.stateHash.slice(0, 12) ?? "new"} → {site.proposed?.stateHash.slice(0, 12) ?? "none"}. The approval binds to the live state shown; if the page changes first, the change is refused and prepared again.
      </p>
    </>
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
          {d.item.preview.site ? (
            <SiteChange id={d.item.id} site={d.item.preview.site} />
          ) : d.item.preview.before !== null && d.item.preview.before !== undefined ? (
            <div className="compare">
              <Version label="Live now" v={d.item.preview.before} />
              <Version label="After approval" v={d.item.preview.after} />
            </div>
          ) : (
            <>
              <PitchChanges changes={d.item.preview.ruleCChanges} />
              {d.item.preview.title && <h2>{d.item.preview.title}</h2>}
              {d.item.preview.subject && d.item.preview.subject !== d.item.preview.title ? <p>Subject: {d.item.preview.subject}</p> : null}
              <blockquote className="preview full">{d.item.preview.text}</blockquote>
            </>
          )}
          <MediaFiles list={d.media} />
          {d.item.purchase && <PurchaseTerms t={d.item.purchase} />}
          {d.item.preview.items.length > 0 && (
            <>
              <h2>Requested item, exactly as it will be sent</h2>
              <RequestedItems items={d.item.preview.items} />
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
              {d.item.action ? <input type="hidden" name="shown" value={`${d.item.id}:${d.item.action.id}`} /> : null}
              {d.item.purchase ? <input type="hidden" name="purchase" value={`${d.item.id}:${d.item.purchase.fingerprint}`} /> : null}
              <input type="hidden" name="returnTo" value={`/items/${d.item.id}`} />
              {d.item.requirements
                .filter((r) => r.youCanDecide)
                .map((r) => (
                  <input key={r.kind} type="hidden" name="kind" value={r.kind} />
                ))}
              <input name="note" placeholder="Note (optional)" aria-label="Note" />
              <button type="submit" name="verdict" value="approve" disabled={!!d.item.purchase?.problems.length && d.item.requirements.some((r) => r.youCanDecide && r.kind === "purchase")}>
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
