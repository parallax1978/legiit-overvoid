/**
 * What a person can answer about a private draft, and keeping a piece as an example. Each control asks for one thing
 * and none of them can send the piece. Rendered by the server; the forms post to the teach actions.
 */
import Link from "next/link";
import { exampleAction, reworkAction } from "../teach-actions";
import { draftStage, EXAMPLE_LENGTH, NOTE_LENGTH, REQUEST_WORDS, type PendingView, type PieceStory } from "../../web/dashboard/teach";
import { Dialog, Form, Submit } from "./client";
import { Icon } from "./icons";
import { At, Badge, Card, More } from "./kit";
import { person, READ_WORDS, Said } from "./teach-story";

type When = { now: Date; zone: string };
const CHANGES = ["rewrite", "angle", "edit"];
const SET_ASIDE: Record<string, string> = {
  person: "This draft was rejected and set aside",
  editor: "The editor turned this draft down, so it was set aside",
  seller_rule: "The seller rule ended this draft. Overvoid never recruits freelancers or sellers, and a draft it ends is never opened again.",
  replaced: "A newer draft replaced this one after its evidence was read again. It is never opened again.",
  other: "This draft was set aside",
};

function Target({ id, kind }: { id: string; kind: string }) {
  return (
    <>
      <input type="hidden" name="workOrderId" value={id} />
      <input type="hidden" name="kind" value={kind} />
    </>
  );
}

function Asked({ list, me, now, zone }: { list: PendingView[]; me: string } & When) {
  return (
    <ul className="stack-sm teach-asked">
      {list.map((p) => (
        <li key={p.id} className="teach-said">
          <Badge tone={p.status === "failed" ? "bad" : "brand"} icon={p.status === "failed" ? "alert" : "clock"}>
            {p.status === "failed" ? "Could not be carried out" : REQUEST_WORDS[p.kind].waiting}
          </Badge>
          <span>
            <Said r={p} me={me} />{" "}
            <span className="small muted">
              <At iso={p.at} now={now} zone={zone} />
            </span>
            {p.status === "failed" && (
              <>
                <br />
                <span className="small">Overvoid tried and could not do this. You can ask again.</span>
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The answer to a private draft: like it, reject it, ask for a rewrite or another angle, or write it yourself. */
export function Answer({ story, me, mayAnswer, mayTeach, now, zone }: { story: PieceStory; me: string; mayAnswer: boolean; mayTeach: boolean } & When) {
  const stage = draftStage(story);
  const latest = story.versions[0];
  if (stage === "empty" || !latest) return null;
  const waiting = story.pending.filter((p) => p.status === "waiting");
  const failed = story.pending.filter((p) => p.status === "failed");
  const changing = stage === "writing" || waiting.some((p) => CHANGES.includes(p.kind));
  const liked = stage === "open" && story.answer?.kind === "approve" && (story.answer.at ?? "") >= (latest.at ?? "") ? story.answer : null;
  const likeAsked = waiting.some((p) => p.kind === "approve");
  const open = mayAnswer && !changing && (stage === "open" || stage === "set_aside");
  const id = story.id;
  return (
    <Card title="What do you think of it?" id="verdict">
      <p>
        <strong>A private draft is never sent.</strong> Nothing you answer here publishes anything.{" "}
        {mayTeach
          ? "Telling Overvoid you like it as written, and keeping it as an example of good work, teaches Overvoid what you like: it reads its examples every time it writes."
          : "Telling Overvoid you like it as written is kept with the draft. Keeping it as an example, which is what Overvoid reads every time it writes, is for the owner or a person who may write shared instructions."}
      </p>

      {story.setAside && (
        <p className={stage === "closed" ? "notice notice-bad" : "notice notice-warn"}>
          {SET_ASIDE[story.setAside.by]}
          {stage === "closed" ? "" : story.setAside.why ? `: ${story.setAside.why}` : "."}
          {stage === "set_aside" ? " Asking for a rewrite, another angle or writing it yourself opens it again." : ""}
        </p>
      )}
      {story.state === "blocked" && (
        <p className="notice notice-warn">
          This version did not pass its checks. What they found is under <a href="#checks">Checks</a>. Asking for a rewrite gives it another try.
        </p>
      )}
      {liked && (
        <p className="notice notice-good">
          <strong>{person(liked.byId, liked.by, me)} liked this version as written</strong>, <At iso={liked.at} now={now} zone={zone} />. Nothing was sent.
        </p>
      )}
      {changing && <p className="notice">Overvoid is preparing a new version of this draft. It appears on this page when it is ready, usually within a few minutes, and you can answer it then.</p>}

      {waiting.length > 0 && <Asked list={waiting} me={me} now={now} zone={zone} />}
      {failed.length > 0 && <Asked list={failed} me={me} now={now} zone={zone} />}

      {open && (
        <div className="teach-answers">
          {stage === "open" && !liked && !likeAsked && (
            <Dialog
              className="btn btn-primary"
              title="You like this draft as written"
              button={
                <>
                  <Icon name="check" size={17} /> I like this as written
                </>
              }
            >
              <p>Nothing is sent: a private draft never is. Your answer is kept with the draft.</p>
              <Form action={reworkAction} guard={false} label="I like this draft as written">
                <Target id={id} kind="approve" />
                {mayTeach && (
                  <label className="check">
                    <input type="checkbox" name="saveAs" value="example_good" defaultChecked />
                    <span>
                      Keep it as an example of good work
                      <span className="hint">This is what teaches Overvoid what you like. Without it, your answer is recorded and the writer is told nothing.</span>
                    </span>
                  </label>
                )}
                <Submit busy="Asking…">Yes, I like it</Submit>
              </Form>
            </Dialog>
          )}
          <Dialog className="btn" title="Ask for a rewrite" button="Ask for a rewrite">
            <p>Overvoid writes it again and follows what you say here. The new version appears on this page, and this one stays under Versions.</p>
            <Form action={reworkAction} guard={false} label="Ask for a rewrite">
              <Target id={id} kind="rewrite" />
              <label className="field">
                <span className="label">What should change?</span>
                <textarea name="note" rows={4} required maxLength={NOTE_LENGTH} placeholder="For example: lead with the price, and cut the last line." />
              </label>
              <Submit busy="Asking…">Ask for the rewrite</Submit>
            </Form>
          </Dialog>
          <Dialog className="btn" title="Try another angle" button="Try another angle">
            <p>Overvoid starts again from the same need with a different idea. The new version appears on this page, and this one stays under Versions.</p>
            <Form action={reworkAction} guard={false} label="Try another angle">
              <Target id={id} kind="angle" />
              <label className="field">
                <span className="label">Which angle? (optional)</span>
                <textarea name="note" rows={3} maxLength={NOTE_LENGTH} placeholder="For example: write it for agency owners." />
                <span className="hint">Leave it empty and Overvoid picks a different angle from this one.</span>
              </label>
              <Submit busy="Asking…">Try another angle</Submit>
            </Form>
          </Dialog>
          <Dialog className="btn" title="Edit the text" button="Edit the text">
            <div className="teach-edit">
              <p>Your wording replaces Overvoid&apos;s. It is checked for facts, policy and the seller rule. It is not rewritten, and the editor does not judge it. The version you see now stays under Versions.</p>
              <Form action={reworkAction} label="Edit the text">
                <Target id={id} kind="edit" />
                {latest.title && (
                  <label className="field">
                    <span className="label">Title</span>
                    <input name="title" defaultValue={latest.title} maxLength={300} />
                  </label>
                )}
                <label className="field">
                  <span className="label">Text</span>
                  <textarea name="text" rows={12} required maxLength={60000} defaultValue={latest.text} />
                </label>
                <label className="field">
                  <span className="label">What you changed (optional)</span>
                  <input name="note" maxLength={NOTE_LENGTH} />
                </label>
                <Submit busy="Saving…">Save my wording</Submit>
              </Form>
            </div>
          </Dialog>
          {stage === "open" && (
            <Dialog className="btn btn-danger" title="Reject this draft?" button="Reject">
              <p>The draft is set aside and Overvoid stops working on it. You can open it again later by asking for a rewrite.</p>
              <Form action={reworkAction} guard={false} label="Reject this draft">
                <Target id={id} kind="reject" />
                <label className="field">
                  <span className="label">What do you dislike about it?</span>
                  <textarea name="note" rows={4} required maxLength={NOTE_LENGTH} placeholder="For example: it sounds like a brochure." />
                  <span className="hint">
                    Your reason is kept with this draft. To make it a rule for everything Overvoid writes, add it as a preference under <Link href="/learning?view=taught">Learning</Link>.
                  </span>
                </label>
                {mayTeach && (
                  <label className="check">
                    <input type="checkbox" name="saveAs" value="example_bad" />
                    <span>
                      Also keep it as an example of what to avoid
                      <span className="hint">Tick this when the writing itself is the problem. Overvoid reads its examples every time it writes.</span>
                    </span>
                  </label>
                )}
                <Submit className="btn btn-danger" busy="Asking…">
                  Reject this draft
                </Submit>
              </Form>
            </Dialog>
          )}
        </div>
      )}
      {!mayAnswer && (stage === "open" || stage === "set_aside") && <p className="small muted">Only a reviewer or the owner can answer a draft.</p>}

      <h3 className="sub" id="examples">
        Use it as an example
      </h3>
      <ExampleControls story={story} me={me} mayTeach={mayTeach} now={now} zone={zone} />

      {story.requests.length > 0 && (
        <>
          <h3 className="sub">What people have said about this draft</h3>
          <ul className="stack-sm">
            {story.requests.map((r, n) => (
              <li key={n}>
                <Said r={r} me={me} />{" "}
                <span className="small muted">
                  <At iso={r.at} now={now} zone={zone} />
                </span>
                {r.unchanged && (
                  <>
                    <br />
                    <span className="small">
                      Nothing was changed: {r.unchanged}
                      {/[.!?]$/.test(r.unchanged) ? "" : "."}
                    </span>
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

const KEPT: Record<string, string> = { example_good: "an example of good work", example_bad: "an example of what to avoid" };

/** The two buttons that keep a piece as an example, with what is already kept. It changes nothing about the piece. */
function ExampleControls({ story, me, mayTeach, now, zone }: { story: PieceStory; me: string; mayTeach: boolean } & When) {
  const active = story.examples.find((e) => e.active) ?? null;
  const save = (kind: "example_good" | "example_bad") => (
    <Form action={exampleAction} guard={false} className="inline-form" label={`Save as ${KEPT[kind]}`}>
      <Target id={story.id} kind={kind} />
      <Submit className="btn" busy="Saving…">
        Save as {KEPT[kind]}
      </Submit>
    </Form>
  );
  return (
    <>
      <p>
        An example shows Overvoid what you mean better than a rule does. {READ_WORDS} Saving one changes nothing about this piece{story.preview ? "." : " or about what was approved for it."}
      </p>
      {active && (
        <p className="notice notice-good">
          <strong>Saved as {KEPT[active.kind]}</strong> by {person(null, active.by, me)}, <At iso={active.at} now={now} zone={zone} />.
        </p>
      )}
      {mayTeach ? (
        <div className="teach-answers">
          {active?.kind !== "example_good" && save("example_good")}
          {active?.kind !== "example_bad" && save("example_bad")}
        </div>
      ) : (
        <p className="small muted">Only the owner, or a person who may write shared instructions, can keep examples.</p>
      )}
      <p className="small muted">A long piece is kept up to its first {EXAMPLE_LENGTH} characters, which is as much of an example as the writer is given. One piece is one example: saving it the other way replaces the first.</p>
      <More href="/learning?view=taught">{active ? "See it, or switch it off, under What you taught Overvoid" : "What you taught Overvoid"}</More>
    </>
  );
}

/** Keep a piece that is not a private draft as an example. Its own approval and what was sent are not touched. */
export function Examples(p: { story: PieceStory; me: string; mayTeach: boolean } & When) {
  if (!p.story.versions.length) return null;
  return (
    <Card title="Use it as an example" id="examples">
      <ExampleControls {...p} />
    </Card>
  );
}
