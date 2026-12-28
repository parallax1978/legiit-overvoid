import { notFound } from "next/navigation";
import { can, context, frame, integrationsNow, read } from "../../../_lib/data";
import { ACTION_KIND, ACTION_STATE, channel, host, piece, products, reasonFor, WORK_STATE, words } from "../../../_lib/words";
import { opportunityDetail, trackingOn } from "../../../../web/dashboard/overview";
import { publishingAccounts } from "../../../../web/dashboard/integrations";
import { savedDraft, workOrder } from "../../../../web/dashboard/read";
import { pieceStory } from "../../../../web/dashboard/teach";
import { OpenTarget } from "../../../_ui/client";
import { PostPreview } from "../../../_ui/content";
import { EvidenceBlock } from "../../../_ui/evidence";
import { DESTINATION_LABEL, EVIDENCE_LABEL, plain } from "../../../_ui/format";
import { Icon } from "../../../_ui/icons";
import { At, Badge, Card, count, Fold, More, PageHead } from "../../../_ui/kit";
import { Answer, Examples } from "../../../_ui/teach-answer";
import { ChecksCard, EditorCard, VersionsCard, WhyWritten } from "../../../_ui/teach-story";

export const metadata = { title: "Work" };

const isoOf = (d: unknown) => (d ? new Date(d as string).toISOString() : null);

/**
 * Inspect one piece of work: what it says, why it was chosen, where it went or why it has not gone, what it brought,
 * and why it was written the way it was: its brief, the editor's verdict, the checks and every version. A private
 * draft can be answered here; nothing on this page can send it.
 */
export default async function Work({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const { s, now, zone } = await context();
  const f = await frame();
  const { views } = await integrationsNow();
  const d = await read(async (c) => {
    const w = await workOrder(c, id);
    return w && { w, o: w.opportunity ? await opportunityDetail(c, String(w.opportunity.id)) : null, tracked: await trackingOn(c), story: await pieceStory(c, id, now), saved: await savedDraft(c, id) };
  });
  if (!d) notFound();
  const { w, o, story, saved } = d;
  const mayTeach = can(s, "instruction_editor");
  const wo = w.workOrder;
  const isPreview = wo.preview === true;
  const versions = w.assets.toReversed();
  const latest = versions[0];
  const text = latest?.content?.text ? String(latest.content.text) : null;
  const evidence = o?.evidence.find((e) => !e.withdrawn) ?? o?.evidence[0];
  const allowed = publishingAccounts(views).allowed > 0;
  const state = WORK_STATE[wo.state] ?? { label: words(String(wo.state)), tone: "idle" as const };
  const blocked = wo.meta?.blocked?.reason as string | undefined;
  const sent = w.actions.filter((a) => ["submitted", "uncertain", "verified", "delivered_not_public"].includes(a.state));
  const waiting = w.actions.find((a) => a.state === "pending_review");
  const why = o?.evidence.length ? `Someone described a need Legiit can meet: ${o.title.replace(/\.$/, "")}.` : (w.opportunity?.angle ?? wo.angle);
  return (
    <div className="page page-narrow">
      <OpenTarget />
      <PageHead back={isPreview ? { href: "/content", label: "Content" } : { href: "/activity", label: "Activity" }} title={isPreview ? "Inspect draft" : "Inspect work"}>
        {piece(wo.channel)} · {products(w.opportunity?.products ?? [])}
      </PageHead>

      <Card title="Post preview" action={isPreview ? <Badge icon="lock">Private preview</Badge> : <Badge tone={state.tone}>{state.label}</Badge>} id="preview">
        {latest ? (
          <PostPreview ch={String(wo.channel)} title={latest.content?.title ? String(latest.content.title) : null} subject={latest.content?.subject ? String(latest.content.subject) : null} text={text ?? (latest.content?.title ? "" : plain(latest.content))} media={w.media} />
        ) : (
          <p className="muted">Nothing has been written yet.</p>
        )}
        <p>
          <span className="muted">Sends people to: </span>
          {wo.destination_url ? (
            <a href={wo.destination_url} target="_blank" rel="noreferrer nofollow">
              {wo.destination_url}
            </a>
          ) : (
            `No link${wo.mention_target ? `, a mention of ${wo.mention_target}` : ""}`
          )}
        </p>
        {wo.meta?.agent?.html && (
          <a className="btn btn-primary" href={`/work/${wo.id}/page-preview`} target="_blank" rel="noreferrer">
            Open the page
          </a>
        )}
        {latest?.kind === "article" && (
          <a className="btn" href={`/work/${wo.id}/cms/${latest.id}`} download>
            <Icon name="download" size={17} /> CMS export (JSON)
          </a>
        )}
      </Card>

      {isPreview && story && <Answer story={story} me={s.userId} mayAnswer={can(s, "reviewer")} mayTeach={mayTeach} now={now} zone={zone} />}

      <Card title={isPreview ? "Why this draft?" : "Why this was chosen"} id="why">
        {wo.meta?.agent ? (
          <>
            <p>
              {wo.meta.agent.reachWhy} It could reach about {Number(wo.meta.agent.reach).toLocaleString("en-US")} people.
            </p>
            {wo.meta.agent.place && <p>Where it goes: {wo.meta.agent.place}</p>}
            {w.opportunity?.meta?.contact && <p>Goes to: {[w.opportunity.meta.contactName, w.opportunity.meta.contact].filter(Boolean).join(", ")}</p>}
            {(wo.meta.agent.sources ?? []).length > 0 && (
              <Fold summary="What it is based on">
                <ul className="bullets small">
                  {(wo.meta.agent.sources as string[]).map((u) => (
                    <li key={u}>{/^https?:/.test(u) ? <a href={u} target="_blank" rel="noreferrer nofollow">{u}</a> : u}</li>
                  ))}
                </ul>
              </Fold>
            )}
          </>
        ) : (
          <p>{why}</p>
        )}
        {evidence ? <EvidenceBlock e={evidence} now={now} zone={zone} /> : wo.meta?.agent ? null : <p className="muted">No outside source: it comes from Legiit&apos;s own records.</p>}
        {o && <More href={`/opportunities/${o.id}`}>See the whole opportunity</More>}
      </Card>

      {isPreview ? (
        <Card title="Why hasn't this been sent?" id="not-sent">
          {saved && (
            <p>
              <strong>{saved.saved ? "Saved in GetResponse as a draft." : "Being saved in GetResponse as a draft."}</strong> A person opens it there, checks it and presses send. Overvoid cannot send it. Changes you make here are saved there as a new draft.
            </p>
          )}
          <p>This private preview can never be sent. {allowed ? "The same need is planned again on the account you allowed, and checked from the start." : "You can allow a publishing account for future work."} Your existing review rules will still apply.</p>
          {!allowed && (
            <a className="btn btn-primary btn-block" href="/accounts?show=publishing">
              See publishing options
            </a>
          )}
        </Card>
      ) : (
        <Card title={sent.length ? "Where it went" : "Why it has not been sent"} id="sent">
          {!sent.length && (
            <p>
              {waiting ? "It waits for a person's approval." : blocked ? `The checks stopped it: ${blocked}.` : f.paused ? "Everything is paused." : !allowed ? "No account is allowed to send it." : (reasonFor(w.opportunity?.decision?.reason ?? null, "") ?? "It is still being prepared.")}
            </p>
          )}
          {waiting && <More href="/attention">Open the decision</More>}
          {!sent.length && !waiting && !allowed && <More href="/accounts?show=publishing">See publishing options</More>}
          {w.actions.length > 0 && (
            <ul className="stack-sm">
              {w.actions.map((a) => {
                const st = ACTION_STATE[a.state] ?? { label: words(a.state), tone: "idle" as const };
                const proof = w.receipts.filter((r) => r.action_id === a.id);
                return (
                  <li key={a.id} className="post">
                    <div className="row row-between">
                      <span className="strong">
                        {ACTION_KIND[a.kind] ?? words(a.kind)} on {channel(a.channel)}
                      </span>
                      <Badge tone={st.tone}>{st.label}</Badge>
                    </div>
                    {a.state_reason && <p>{a.state_reason}</p>}
                    <p className="small muted">
                      {a.verified_at ? (
                        <>
                          Confirmed <At iso={isoOf(a.verified_at)} now={now} zone={zone} exactly />
                        </>
                      ) : a.submitted_at ? (
                        <>
                          Sent <At iso={isoOf(a.submitted_at)} now={now} zone={zone} exactly />
                        </>
                      ) : (
                        "Not sent"
                      )}{" "}
                      · {EVIDENCE_LABEL[a.evidence_class] ?? a.evidence_class}
                    </p>
                    {a.public_url && (
                      <More href={a.public_url} external>
                        Open it on {host(a.public_url)}
                      </More>
                    )}
                    {proof.length > 0 && (
                      <Fold summary={`Evidence (${proof.length})`}>
                        <ul className="bullets small">
                          {proof.map((r, n) => (
                            <li key={n}>
                              {words(r.kind)}, <At iso={isoOf(r.observed_at)} now={now} zone={zone} exactly />
                              {r.external_id ? ` · provider reference ${r.external_id}` : ""}
                            </li>
                          ))}
                        </ul>
                      </Fold>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      )}

      {sent.length > 0 && (
        <Card title="What it brought" id="visits">
          {w.visits.length ? (
            <ul className="stack-sm">
              {w.visits.map((v, n) => (
                <li key={n} className="row row-between">
                  <span>
                    {DESTINATION_LABEL[v.destination_group] ?? v.destination_group}, {v.visitor_status === "unknown" ? "new or returning not known" : `${v.visitor_status} visitors`}
                  </span>
                  <span className="strong num">
                    {count(v.n, "visit")}, {v.q} qualified
                  </span>
                </li>
              ))}
            </ul>
          ) : d.tracked ? (
            <p className="muted">No visit has been traced to this work so far.</p>
          ) : (
            <>
              <p className="muted">Visits are unknown, not zero: no tracking is connected.</p>
              <More href="/accounts?show=tracking">Set up tracking</More>
            </>
          )}
          <p className="small muted">Its share of operating costs is not measured per piece of work; Spending shows the totals.</p>
        </Card>
      )}

      {story && <WhyWritten story={story} me={s.userId} />}
      {story && <EditorCard story={story} me={s.userId} />}
      {story && (
        <ChecksCard story={story}>
          <Fold summary="Technical details">
            <dl className="facts">
              <div>
                <dt>Work</dt>
                <dd>
                  {wo.family} · {wo.kind} · {state.label}
                </dd>
              </div>
              <div>
                <dt>Next decision</dt>
                <dd>
                  <At iso={isoOf(wo.next_decision_at)} now={now} zone={zone} exactly />
                </dd>
              </div>
              <div>
                <dt>Score</dt>
                <dd>{w.opportunity?.score_value ? Number(w.opportunity.score_value).toFixed(2) : "not scored"}</dd>
              </div>
            </dl>
            <p className="small">Angle: {wo.angle}</p>
            <p className="small">Audience: {plain(wo.audience)}</p>
            <p className="small">Measurement: {plain(wo.measurement)}</p>
            <p className="small">Evidence record: {plain(wo.evidence)}</p>
          </Fold>
        </ChecksCard>
      )}
      {story && <VersionsCard story={story} me={s.userId} now={now} zone={zone} />}
      {!isPreview && story && <Examples story={story} me={s.userId} mayTeach={mayTeach} now={now} zone={zone} />}
    </div>
  );
}
