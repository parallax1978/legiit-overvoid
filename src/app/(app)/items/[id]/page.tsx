import { notFound } from "next/navigation";
import { context, read } from "../../../_lib/data";
import { words } from "../../../_lib/words";
import { decisionItem } from "../../../../web/dashboard/read";
import { DecideForm, DecisionBody, DecisionMeta, Requirements, Reworded, RewordForm, reviewName } from "../../../_ui/decisions";
import { At, Badge, Card, PageHead } from "../../../_ui/kit";

export const metadata = { title: "Decision" };

/** One decision: the exact content, before and after for a published asset, recipients and what must be approved. */
export default async function Item({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const { s, now, zone } = await context();
  const d = await read((c) => decisionItem(c, s, id));
  if (!d) notFound();
  const wide = d.waiting && d.item.preview.before !== null && d.item.preview.before !== undefined;
  return (
    <div className={wide || (d.waiting && d.item.preview.site) ? "page" : "page page-narrow"}>
      <PageHead back={{ href: "/attention", label: "Needs attention" }} title={d.waiting ? d.item.title : d.row.title} />
      {d.waiting ? (
        <>
          <DecisionMeta i={d.item} now={now} zone={zone} />
          <Card title="What you are deciding on" id="content">
            <DecisionBody i={d.item} media={d.media} full now={now} zone={zone} />
          </Card>
          <Card title="Your decision" id="decide">
            <Requirements i={d.item} />
            <p className="muted small">An approval covers exactly this content, account, recipients, attachments and live page. If any of them changes, the approval no longer counts and this is asked again, once.</p>
            <Reworded i={d.item} />
            <DecideForm i={d.item} s={s} returnTo={`/items/${d.item.id}`} />
          </Card>
          {d.item.piece?.rewordable && !d.item.piece.checking && (s.isOwner || s.roles.includes("reviewer")) && d.item.requirements.some((r) => r.youCanDecide) ? (
            <Card title="Edit the wording" id="edit">
              <p className="muted small">Your wording replaces this text. Overvoid checks it (length, links, facts and the seller rule) and does not rewrite it. It then shows here in place of the earlier text, a few minutes later, and still waits for approval. Nothing goes out until then.</p>
              <RewordForm i={d.item} />
            </Card>
          ) : null}
        </>
      ) : (
        <Card title="Decided" id="decided">
          <p className="row">
            <Badge tone={d.row.state === "approved" ? "good" : "idle"}>{words(String(d.row.state))}</Badge>
            <At iso={d.row.resolved_at ? new Date(d.row.resolved_at).toISOString() : null} now={now} zone={zone} />
          </p>
          <p>{d.row.summary}</p>
        </Card>
      )}
      {d.history.length > 0 && (
        <Card title="Decisions so far" id="history">
          <ul className="timeline">
            {d.history.map((h, n) => (
              <li key={n} className={h.verdict === "approve" ? "t-good" : ""}>
                <strong>
                  {h.by} {h.verdict === "approve" ? "approved" : "rejected"}
                </strong>{" "}
                {h.kinds.map(reviewName).join(" + ")} <At iso={h.at} now={now} zone={zone} />
                {h.stepUp ? ", with the second sign-in step" : ""}
                {h.note ? <span className="muted"> · {h.note}</span> : ""}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
