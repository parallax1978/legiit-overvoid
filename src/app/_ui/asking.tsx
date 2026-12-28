/** People asking on X now for work Legiit does (D-121): their words, the answer Overvoid wrote, and X's reply box one press away. */
import type { PersonAsking } from "../../web/dashboard/read";
import { askingAction } from "../teach-actions";
import { Form, Submit } from "./client";
import { PostPreview } from "./content";
import { Icon } from "./icons";
import { At, Badge, More } from "./kit";

export function PeopleAsking({ list, may, now, zone }: { list: PersonAsking[]; may: boolean; now: Date; zone: string }) {
  if (!list.length) return null;
  return (
    <section id="asking" className="stack" aria-labelledby="h-asking">
      <h2 id="h-asking">People asking right now ({list.length})</h2>
      <p className="muted">X does not let an app reply to people who have not written to it first, so a person posts these. Press Reply on X: the reply is already typed in. Check that you are signed in as Legiit, then post it.</p>
      <ol className="items stack">
        {list.map((r) => (
          <li key={r.id} className="item card" id={`asking-${r.id}`}>
            <div className="card-head">
              <h3>{`${r.who} needs: ${r.service}`}</h3>
              <Badge tone="warn" icon="clock">
                Waiting for you
              </Badge>
            </div>
            <div className="card-pad stack-sm">
              <p className="small muted">
                {r.who} wrote on X · <At iso={r.at} now={now} zone={zone} />
              </p>
              <blockquote className="quote">{r.said}</blockquote>
              <p>
                <More href={r.url} external>
                  See it on X
                </More>
              </p>
              <p className="strong small">Your reply</p>
              <PostPreview ch="x" text={r.answer} isPrivate />
              {may && (
                <div className="row">
                  <a className="btn btn-primary" href={r.replyLink} target="_blank" rel="noreferrer" aria-label={`Reply on X to ${r.who}`}>
                    Reply on X <Icon name="external" size={16} />
                  </a>
                  <Form action={askingAction} className="inline-form row" label={`Answer to ${r.who}`} guard={false}>
                    <input type="hidden" name="workOrderId" value={r.id} />
                    <input type="hidden" name="returnTo" value="/attention" />
                    <Submit name="kind" value="posted" className="btn" busy="Saving…">
                      I posted it
                    </Submit>
                    <Submit name="kind" value="skip" className="btn" busy="Skipping…">
                      Skip
                    </Submit>
                  </Form>
                </div>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
