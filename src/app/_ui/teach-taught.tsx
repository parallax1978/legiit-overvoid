/**
 * What people taught Overvoid about writing: standing preferences, examples of good work and of what to avoid, and
 * what was answered on pieces. Kept apart from the lessons, which come only from verified results. Anything here can
 * be switched off; nothing is ever deleted.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { preferenceAction } from "../teach-actions";
import { EXAMPLE_LENGTH, PREFERENCE_LENGTH, READ_LIMITS, REQUEST_WORDS, type FeedbackItem, type TaughtItem } from "../../web/dashboard/teach";
import { piece } from "../_lib/words";
import { Form, Submit } from "./client";
import { At, Badge, Card, count, Empty, More } from "./kit";
import { READ_WORDS, Said } from "./teach-story";

type When = { now: Date; zone: string };
export interface TaughtData {
  preferences: TaughtItem[];
  good: TaughtItem[];
  bad: TaughtItem[];
  feedback: FeedbackItem[];
  active: number;
}

function Switch({ i }: { i: TaughtItem }) {
  const short = i.text.replace(/\s+/g, " ").slice(0, 60);
  return (
    <Form action={preferenceAction} guard={false} className="inline-form" label={`${i.active ? "Switch off" : "Switch back on"}: ${short}`}>
      <input type="hidden" name="id" value={i.id} />
      <input type="hidden" name="active" value={i.active ? "false" : "true"} />
      <Submit className="btn btn-sm" busy="Saving…" label={`${i.active ? "Switch off" : "Switch back on"}: ${short}`}>
        {i.active ? "Switch off" : "Switch back on"}
      </Submit>
    </Form>
  );
}

function Items({ list, mayTeach, now, zone, verb }: { list: TaughtItem[]; mayTeach: boolean; verb: string } & When) {
  return (
    <ul className="divided">
      {list.map((i) => (
        <li key={i.id} className={i.active ? "teach-item" : "teach-item off"}>
          <div className="teach-line">
            <Badge tone={i.active ? "good" : "idle"}>{i.active ? "In use" : "Switched off"}</Badge>
            {mayTeach && <Switch i={i} />}
          </div>
          <p className="teach-text">{i.text}</p>
          <p className="small muted">
            {verb} by {i.by ?? "a person no longer on record"}, <At iso={i.at} now={now} zone={zone} />
            {i.origin && (
              <>
                {" · "}
                {piece(i.origin.channel)}
                {" · "}
                <Link href={`/work/${i.origin.workOrderId}`} prefetch={false}>
                  Open the piece
                </Link>
              </>
            )}
          </p>
        </li>
      ))}
    </ul>
  );
}

const over = (list: TaughtItem[], limit: number) => list.filter((i) => i.active).length > limit;

/** The "What you taught Overvoid" view of the Learning screen. */
export function TaughtView({ t, me, mayTeach, now, zone }: { t: TaughtData; me: string; mayTeach: boolean } & When) {
  const examples = (list: TaughtItem[], id: string, title: string, none: ReactNode) => (
    <Card id={id} title={title} pad={false}>
      {list.length === 0 ? (
        none
      ) : (
        <>
          {over(list, READ_LIMITS.examples) && (
            <p className="card-pad small muted">
              {count(list.filter((i) => i.active).length, "example")} in use. Overvoid is given {READ_LIMITS.examples} at a time: first those from the same kind of piece, then the newest.
            </p>
          )}
          <Items list={list} mayTeach={mayTeach} now={now} zone={zone} verb="Saved" />
        </>
      )}
    </Card>
  );
  return (
    <>
      <div className="notice" id="taught">
        <p>
          <strong>Preferences are what you like; lessons are what results showed.</strong> Everything on this screen comes from people: the preferences you wrote, the examples you saved and what you answered on pieces. Lessons, on the first tab, come only from verified real results.
        </p>
        <p className="small">{READ_WORDS} Nothing taught here can lift a review, an approval or the ban on recruiting sellers.</p>
      </div>

      <Card id="preferences" title="Your preferences" pad={false}>
        {mayTeach ? (
          <div className="card-pad">
            <Form action={preferenceAction} label="Add a preference">
              <label className="field">
                <span className="label">Add a preference, in a sentence</span>
                <input name="text" required minLength={3} maxLength={PREFERENCE_LENGTH} placeholder="For example: Never open with a question." autoComplete="off" />
                <span className="hint">It applies to everything Overvoid writes, from the next piece on. A rule for one channel or one kind of marketing goes under <Link href="/settings/instructions">Settings, Instructions</Link>.</span>
              </label>
              <Submit>Add preference</Submit>
            </Form>
          </div>
        ) : (
          <p className="card-pad small muted">Only the owner, or a person who may write shared instructions, can add a preference or switch one off.</p>
        )}
        {t.preferences.length === 0 ? (
          <Empty title="No preferences yet">Say what you like in a sentence, such as “Never open with a question” or “Write like a person, not a brochure”.</Empty>
        ) : (
          <>
            {over(t.preferences, READ_LIMITS.preferences) && (
              <p className="card-pad small muted">
                {count(t.preferences.filter((i) => i.active).length, "preference")} in use. Overvoid is given the {READ_LIMITS.preferences} newest preferences and instructions for a piece, so the oldest may not be read. Switch off the ones you no longer need.
              </p>
            )}
            <Items list={t.preferences} mayTeach={mayTeach} now={now} zone={zone} verb="Added" />
          </>
        )}
      </Card>

      {examples(
        t.good,
        "good",
        "Examples of good work",
        <Empty title="No examples of good work yet">
          Open a piece under <Link href="/content">Content</Link> and save it as an example of good work.
        </Empty>,
      )}
      {examples(
        t.bad,
        "bad",
        "Examples of what to avoid",
        <Empty title="No examples of what to avoid yet">
          Open a piece under <Link href="/content">Content</Link> and save it as an example of what to avoid.
        </Empty>,
      )}

      <Card id="feedback" title="What you said about pieces" pad={false}>
        <p className="card-pad small muted">
          A request for a rewrite or another angle is followed when that piece is written again. Liking a piece, rejecting it or writing it yourself is kept on record here and tells the writer nothing about other pieces: to make it count everywhere, add a preference above or save the piece as an example.
        </p>
        {t.feedback.length === 0 ? (
          <Empty title="Nothing yet">Open a private draft under Content and say what you think of it.</Empty>
        ) : (
          <ul className="divided">
            {t.feedback.map((f, n) => (
              <li key={n} className="teach-item">
                <span className="teach-said">
                  {f.status !== "done" && (
                    <Badge tone={f.status === "failed" ? "bad" : "brand"} icon={f.status === "failed" ? "alert" : "clock"}>
                      {f.status === "failed" ? "Could not be carried out" : REQUEST_WORDS[f.kind].waiting}
                    </Badge>
                  )}
                  <span>
                    <Said r={f} me={me} />
                  </span>
                </span>
                <p className="small muted">
                  <At iso={f.at} now={now} zone={zone} />
                  {" · "}
                  <Link href={`/work/${f.workOrderId}`} prefetch={false}>
                    {piece(f.channel)}
                    {f.excerpt ? `: ${f.excerpt.length > 90 ? `${f.excerpt.slice(0, 90).trimEnd()}…` : f.excerpt}` : ""}
                  </Link>
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <p className="small muted">
        A preference is read up to {PREFERENCE_LENGTH} characters and an example up to {EXAMPLE_LENGTH}. What you switch off stays here with who added it and when.
      </p>
      <More href="/learning">Lessons learned from results</More>
    </>
  );
}
