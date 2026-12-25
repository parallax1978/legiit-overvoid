/** One thing prepared work waits for, as a person reads it: the seven parts, the buttons, and the pieces behind it. */
import Link from "next/link";
import type { ReactNode } from "react";
import type { BlockerGroup, Resolver } from "../../web/dashboard/blockers";
import { taskHref, type TeamTask } from "../../web/dashboard/team";
import { Icon } from "./icons";
import { At, Badge, count, More, type Tone } from "./kit";

const WHO: Record<Resolver, { label: string; tone: Tone }> = {
  owner: { label: "Needs you", tone: "warn" },
  developer: { label: "Needs Legiit's developers", tone: "warn" },
  provider: { label: "Waits for the provider", tone: "info" },
  overvoid: { label: "Overvoid is checking", tone: "info" },
  nobody: { label: "Nothing to do", tone: "idle" },
};
export const whoBadge = (g: BlockerGroup) => WHO[g.who.resolver];

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <dt>{title}</dt>
      <dd>{children}</dd>
    </>
  );
}

/** The seven parts the owner asked for, in his order, and the buttons that resolve it. */
export function BlockerParts({ g, task }: { g: BlockerGroup; task: TeamTask | null }) {
  return (
    <>
      <dl className="parts">
        <Part title="What Overvoid wants to do">{g.wants}</Part>
        <Part title="What is missing">{g.missing}</Part>
        <Part title="Why it matters">{g.why}</Part>
        <Part title="Who can resolve it">{g.who.text}</Part>
        <Part title="How to resolve it">
          {g.how.length === 1 ? (
            g.how[0]
          ) : (
            <ol className="numbered">
              {g.how.map((s, n) => (
                <li key={n}>{s}</li>
              ))}
            </ol>
          )}
        </Part>
        <Part title="What resolving it unlocks">{g.unlocks}</Part>
        <Part title="What Overvoid does in the meantime">{g.meanwhile}</Part>
      </dl>
      {(g.action || task || g.more.length > 0) && (
        <p className="row">
          {g.action && (
            <Link className="btn btn-primary" href={g.action.href} prefetch={false}>
              {g.action.label}
            </Link>
          )}
          {task && (
            <Link className={g.action ? "btn" : "btn btn-primary"} href={taskHref(task)} prefetch={false}>
              <Icon name="users" size={17} /> {task.department === "owner" ? "Open the task" : "Open the assignment to hand over"}
            </Link>
          )}
          {g.more.map((m) => (
            <More key={m.href} href={m.href}>
              {m.label}
            </More>
          ))}
        </p>
      )}
      {g.alternatives.length > 0 && <p className="muted small">{g.alternatives.join(", ")} could carry some of these as well.</p>}
    </>
  );
}

/** The pieces behind a group, the most valuable first: each opens to its evidence. */
export function BlockerPieces({ g, now, zone, limit = 25 }: { g: BlockerGroup; now: Date; zone: string; limit?: number }) {
  const shown = g.pieces.slice(0, limit);
  return (
    <>
      <ul className="pieces">
        {shown.map((p) => (
          <li key={p.id}>
            <Link href={p.href} prefetch={false} className="item-title">
              {p.title || p.noun}
            </Link>
            <span className="item-sub">
              {p.noun.replace(/^./, (ch) => ch.toUpperCase())} · {p.familyName} · found <At iso={p.since} now={now} zone={zone} />
              {p.drafted && " · a private draft is written"}
              {p.also && ` · ${p.also}`}
            </span>
          </li>
        ))}
      </ul>
      {g.count > shown.length && <p className="muted small">And {count(g.count - shown.length, "more piece")}, in the same order. Every one is listed under Opportunities.</p>}
    </>
  );
}

/** A group in a list: what it is and who it needs, opening to the seven parts. */
export function BlockerCard({ g, task, now, zone, open, pieces = true }: { g: BlockerGroup; task: TeamTask | null; now: Date; zone: string; open?: boolean; pieces?: boolean }) {
  const who = whoBadge(g);
  return (
    <details className="task blocker" id={`blocker-${g.key}`} open={open}>
      <summary>
        <span className="task-title">{g.title}</span>
        <span className="task-meta">
          <Badge tone={who.tone}>{who.label}</Badge>
          <span className="muted small">{g.what.replace(/^./, (ch) => ch.toUpperCase())} {g.count === 1 ? "waits" : "wait"}</span>
          <span className="task-open">Why, and what to do</span>
        </span>
      </summary>
      <div className="task-body">
        <BlockerParts g={g} task={task} />
        {pieces && (
          <details className="fold">
            <summary>
              The {count(g.count, "piece")} behind this
            </summary>
            <BlockerPieces g={g} now={now} zone={zone} />
            <p className="muted small">{g.valueBasis}</p>
          </details>
        )}
      </div>
    </details>
  );
}
