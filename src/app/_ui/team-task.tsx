/** One team task as a person reads it: the assignment in its eight parts, where it stands, and what can be done with it. */
import Link from "next/link";
import type { ReactNode } from "react";
import { DEPARTMENT_NAMES, taskStatus, type TeamTask } from "../../web/dashboard/team";
import { assignTaskAction, completeTaskAction, dismissTaskAction, reopenTaskAction } from "../team-actions";
import { Form, Submit } from "./client";
import { Icon } from "./icons";
import { At, Badge } from "./kit";
import { CopyForSlack } from "./team-copy";

/** A screen of Overvoid, a page on the web, or a file in the repository: each shown as what it is. */
export function Ref({ url, children }: { url: string; children: ReactNode }) {
  if (url.startsWith("/"))
    return (
      <Link href={url} prefetch={false}>
        {children}
      </Link>
    );
  if (/^https?:\/\//.test(url))
    return (
      <a href={url} target="_blank" rel="noreferrer nofollow">
        {children}
      </a>
    );
  return <>{children}</>;
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="part">
      <h4>{title}</h4>
      {children}
    </div>
  );
}

/** The assignment itself, in the order a person needs it. */
export function Assignment({ t }: { t: TeamTask }) {
  const b = t.body;
  return (
    <div className="assignment">
      {b.problem && (
        <Part title="The problem">
          <p>{b.problem}</p>
        </Part>
      )}
      {b.evidence.length > 0 && (
        <Part title="What Overvoid saw">
          <ul className="bullets">
            {b.evidence.map((e, n) => (
              <li key={n} className="break">
                {e.url ? <Ref url={e.url}>{e.text}</Ref> : e.text}
              </li>
            ))}
          </ul>
        </Part>
      )}
      {b.importance && (
        <Part title="Why it matters">
          <p>{b.importance}</p>
        </Part>
      )}
      {b.instructions.length > 0 && (
        <Part title="What to do">
          <ol className="numbered">
            {b.instructions.map((s, n) => (
              <li key={n} className="break">
                {s}
              </li>
            ))}
          </ol>
        </Part>
      )}
      {b.urls.length > 0 && (
        <Part title="Links and files">
          <ul className="bullets">
            {b.urls.map((u, n) => (
              <li key={n} className="break">
                {u.url.startsWith("/") || /^https?:\/\//.test(u.url) ? (
                  <Ref url={u.url}>{u.label}</Ref>
                ) : (
                  <>
                    {u.label}: <code>{u.url}</code>
                  </>
                )}
              </li>
            ))}
          </ul>
        </Part>
      )}
      <Part title="Who should do it">
        <p>{DEPARTMENT_NAMES[t.department].who}.</p>
      </Part>
      {b.expected && (
        <Part title="Expected outcome">
          <p>{b.expected}</p>
        </Part>
      )}
      {b.criteria.length > 0 && (
        <Part title="Done when">
          <ul className="bullets">
            {b.criteria.map((s, n) => (
              <li key={n}>{s}</li>
            ))}
          </ul>
        </Part>
      )}
      {b.unlocks && (
        <Part title="What it unlocks">
          <p>{b.unlocks}</p>
        </Part>
      )}
      {b.meanwhile && (
        <Part title="Until then">
          <p>{b.meanwhile}</p>
        </Part>
      )}
      {t.valueBasis && (
        <Part title="How it is ranked">
          <p className="muted">{t.valueBasis}</p>
        </Part>
      )}
    </div>
  );
}

/** Where the task stands and, when Overvoid checked it, what the check found. */
export function TaskStanding({ t, now, zone }: { t: TeamTask; now: Date; zone: string }) {
  const st = taskStatus(t);
  if (!st.line && !t.completedAt) return null;
  const checked = t.state === "verified" || (t.state === "done" && t.checkable && !!t.check);
  return (
    <p className={`notice ${st.tone === "good" ? "notice-good" : st.tone === "warn" ? "notice-warn" : ""}`}>
      <strong>{st.label}.</strong> {st.line}{" "}
      <span className="muted small">
        {t.state === "done" || t.state === "verified" ? (
          <>
            {t.completedBy ? `Marked done by ${t.completedBy} ` : t.completedAt ? "Marked done " : ""}
            {t.completedAt && <At iso={t.completedAt} now={now} zone={zone} />}
            {checked && t.check?.at && (
              <>
                {t.completedAt ? " · " : ""}checked <At iso={t.check.at} now={now} zone={zone} />
              </>
            )}
          </>
        ) : t.state === "dismissed" && t.completedAt ? (
          <>
            {t.completedBy ? `By ${t.completedBy} ` : ""}
            <At iso={t.completedAt} now={now} zone={zone} />
          </>
        ) : null}
      </span>
    </p>
  );
}

/** What a person can do with the task. Copying is open to everyone who can read it; the rest needs a working role. */
export function TaskActions({ t, slack, mayChange, returnTo }: { t: TeamTask; slack: string; mayChange: boolean; returnTo: string }) {
  const open = t.state === "open" || t.state === "assigned";
  const reopenable = t.state === "done" || (t.state === "dismissed" && !t.check?.withdrawn);
  const hidden = (
    <>
      <input type="hidden" name="taskId" value={t.id} />
      <input type="hidden" name="returnTo" value={returnTo} />
    </>
  );
  return (
    <div className="task-actions">
      <div className="row">
        <CopyForSlack text={slack} title={t.title} className={open ? "btn btn-primary" : "btn"} />
        {mayChange && open && (
          <Form action={completeTaskAction} className="inline-form" guard={false} label={`Mark done: ${t.title}`}>
            {hidden}
            <Submit className="btn" busy="Saving…" label={`Mark done: ${t.title}`}>
              <Icon name="done" size={17} /> Mark done
            </Submit>
          </Form>
        )}
        {mayChange && (open || t.state === "done") && (
          <Form action={dismissTaskAction} className="inline-form" guard={false} label={`Dismiss: ${t.title}`}>
            {hidden}
            <Submit className="btn btn-quiet" busy="Saving…" label={`Dismiss: ${t.title}`}>
              Dismiss
            </Submit>
          </Form>
        )}
        {mayChange && reopenable && (
          <Form action={reopenTaskAction} className="inline-form" guard={false} label={`Reopen: ${t.title}`}>
            {hidden}
            <Submit className="btn" busy="Saving…" label={`Reopen: ${t.title}`}>
              Reopen
            </Submit>
          </Form>
        )}
      </div>
      {mayChange && open && (
        <Form action={assignTaskAction} className="assign" guard={false} label={`Hand to a person: ${t.title}`}>
          {hidden}
          <label className="field grow">
            <span className="label">Who has it</span>
            <input name="assignee" defaultValue={t.assignee ?? ""} maxLength={120} list="team-people" placeholder="A name, as you would say it" autoComplete="off" aria-label={`Who has it: ${t.title}`} />
          </label>
          <Submit className="btn" busy="Saving…" label={`Save who has it: ${t.title}`}>
            {t.assignee ? "Change" : "Hand over"}
          </Submit>
        </Form>
      )}
      <p className="muted small">Copying puts the assignment on your clipboard. Overvoid sends nothing and tells nobody: you hand it over yourself.{!mayChange && " Your role can read tasks but cannot change them."}</p>
    </div>
  );
}

/** A task in a list: its title and standing, opening to the whole assignment. */
export function TaskCard({ t, slack, mayChange, returnTo, now, zone, open }: { t: TeamTask; slack: string; mayChange: boolean; returnTo: string; now: Date; zone: string; open?: boolean }) {
  const st = taskStatus(t);
  return (
    <details className="task" id={`task-${t.id}`} open={open}>
      <summary>
        <span className="task-title">{t.title}</span>
        <span className="task-meta">
          <Badge tone={st.tone}>{st.label}</Badge>
          <span className="task-open">Open the assignment</span>
        </span>
      </summary>
      <div className="task-body">
        <TaskStanding t={t} now={now} zone={zone} />
        <Assignment t={t} />
        <TaskActions t={t} slack={slack} mayChange={mayChange} returnTo={returnTo} />
      </div>
    </details>
  );
}
