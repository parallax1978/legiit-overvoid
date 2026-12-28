/** Finished email drafts on Needs attention (D-119): each whole, with who it is for, and a yes or no that sends nothing. */
import Link from "next/link";
import type { EmailToReview } from "../../web/dashboard/read";
import { emailAnswerAction } from "../teach-actions";
import { Form, Submit } from "./client";
import { PostPreview } from "./content";
import { At, Badge, More } from "./kit";

export function EmailReview({ list, may, now, zone }: { list: EmailToReview[]; may: boolean; now: Date; zone: string }) {
  if (!list.length) return null;
  return (
    <section id="emails" className="stack" aria-labelledby="h-emails">
      <h2 id="h-emails">Emails to review ({list.length})</h2>
      <p className="muted">Overvoid does not send these. Approve the ones you like; you send them yourself.</p>
      <ol className="items stack">
        {list.map((e) => (
          <li key={e.id} className="item card" id={`email-${e.id}`}>
            <div className="card-head">
              <h3>
                <Link href={`/work/${e.id}`} prefetch={false}>
                  {e.subject}
                </Link>
              </h3>
              <Badge tone="warn" icon="clock">
                Waiting for you
              </Badge>
            </div>
            <div className="card-pad stack-sm">
              <p className="muted small">
                {e.kind === "list" ? `Email to your past customers${e.saved ? " · saved as a draft in GetResponse" : ""}` : `Email to ${e.to ?? "one person; no address was found"}`} · written <At iso={e.madeAt} now={now} zone={zone} />
              </p>
              <PostPreview ch={e.kind === "list" ? "email" : "outreach"} subject={e.subject} text={e.text} isPrivate />
              {e.page && (
                <p>
                  <More href={e.page} external>
                    See the page it answers
                  </More>
                </p>
              )}
              {may && (
                <Form action={emailAnswerAction} label={`Decide: ${e.subject}`}>
                  <input type="hidden" name="workOrderId" value={e.id} />
                  <input type="hidden" name="returnTo" value="/attention" />
                  <div className="field">
                    <label className="label" htmlFor={`email-note-${e.id}`}>
                      Note or reason <span className="muted">(optional)</span>
                    </label>
                    <input id={`email-note-${e.id}`} name="note" autoComplete="off" maxLength={800} />
                  </div>
                  <div className="row">
                    <Submit name="kind" value="approve" busy="Approving…">
                      Approve
                    </Submit>
                    <Link className="btn" href={`/work/${e.id}#verdict`} prefetch={false}>
                      Edit
                    </Link>
                    <Submit name="kind" value="reject" className="btn" busy="Rejecting…">
                      Reject
                    </Submit>
                  </div>
                </Form>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
