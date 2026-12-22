import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { currentSession } from "../../../web/current";
import { runtime } from "../../../runtime/wiring";
import { webTx } from "../../../web/session";
import { workOrder } from "../../../web/dashboard/read";
import { MediaFiles } from "../../_ui/sections";
import { DESTINATION_LABEL, EVIDENCE_LABEL, plain, when } from "../../_ui/format";

export const dynamic = "force-dynamic";

/** Inspect one campaign: why it was chosen, what was made, where it went, how it was verified and what it brought. */
export default async function Work({ params }: { params: Promise<{ id: string }> }) {
  const s = await currentSession();
  if (!s) redirect("/sign-in");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const deps = await runtime();
  const now = deps.clock.now();
  const w = await webTx(deps.db, s, (c) => workOrder(c, id));
  if (!w) notFound();
  const wo = w.workOrder;
  return (
    <main className="narrow">
      <p>
        <Link href="/#activity">Back to the dashboard</Link>
      </p>
      <h1>
        {wo.family} · {wo.angle}
      </h1>
      <p className="muted">
        {wo.channel} · {wo.kind} · next decision {when(new Date(wo.next_decision_at).toISOString(), now)}
      </p>
      {wo.preview && (
        <p className="notice">
          Private preview: written and checked, never sent, and not able to be sent. Once an account is granted, the same need is planned again on that account.
        </p>
      )}
      <h2>Why</h2>
      {w.opportunity ? (
        <p>
          {w.opportunity.objective} · products {(w.opportunity.products ?? []).join(", ")} · score {w.opportunity.score_value ?? "unknown"} · {w.opportunity.decision?.reason ?? ""}
        </p>
      ) : (
        <p className="muted">No opportunity record.</p>
      )}
      <p>Evidence: {plain(wo.evidence)}</p>
      <p>Audience: {plain(wo.audience)}</p>
      <p>Destination: {wo.destination_url ?? (wo.mention_target ? `link-free mention: ${wo.mention_target}` : "none")}</p>
      <p>Measurement: {plain(wo.measurement)}</p>
      <h2>Assets</h2>
      <ul>
        {w.assets.map((a) => (
          <li key={a.id}>
            {a.kind} v{a.version} · checks {a.quality_passed ? "passed" : "not passed"}
            {a.kind === "article" ? (
              <>
                {" "}
                · <a href={`/work/${wo.id}/cms/${a.id}`} download>
                  CMS export (JSON)
                </a>
              </>
            ) : null}
            <blockquote className="preview">{String(a.content?.text ?? a.content?.title ?? plain(a.content)).slice(0, 1200)}</blockquote>
          </li>
        ))}
      </ul>
      <MediaFiles list={w.media} />
      <h2>Actions and evidence</h2>
      <ul>
        {w.actions.map((a) => (
          <li key={a.id}>
            {a.operation} · {a.state}
            {a.state_reason ? ` (${a.state_reason})` : ""} · {EVIDENCE_LABEL[a.evidence_class] ?? a.evidence_class}
            {a.public_url ? (
              <>
                {" "}
                · <a href={a.public_url}>view</a>
              </>
            ) : null}
            <ul>
              {w.receipts
                .filter((r) => r.action_id === a.id)
                .map((r, n) => (
                  <li key={n}>
                    {r.kind.replace(/_/g, " ")} {when(new Date(r.observed_at).toISOString(), now)}
                  </li>
                ))}
            </ul>
          </li>
        ))}
      </ul>
      <h2>Visits</h2>
      {w.visits.length === 0 ? (
        <p className="muted">None measured (unknown if no analytics source is connected).</p>
      ) : (
        <ul>
          {w.visits.map((v, n) => (
            <li key={n}>
              {DESTINATION_LABEL[v.destination_group] ?? v.destination_group} · {v.visitor_status}: {v.n} ({v.q} qualified)
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
