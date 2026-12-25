import Link from "next/link";
import { can, context, one, origin, read, type Query } from "../../_lib/data";
import { DEPARTMENTS } from "../../../engine/team-tasks";
import { assignableNames, DEPARTMENT_NAMES, isToDo, ORDER_BASIS, slackText, teamTasks, type TeamTask } from "../../../web/dashboard/team";
import { TASK_ROLES } from "../../../web/dashboard/team-write";
import { count, Empty, More, PageHead, Segmented } from "../../_ui/kit";
import { CopyForSlack } from "../../_ui/team-copy";
import { TaskCard } from "../../_ui/team-task";

export const metadata = { title: "Team tasks" };

/** Ready-to-use assignments for people, grouped by who should do each one, the most valuable first. */
export default async function Team({ searchParams }: { searchParams: Query }) {
  const { s, now, zone } = await context();
  const show = one((await searchParams).show) === "finished" ? "finished" : "todo";
  const { tasks, names } = await read(async (c) => ({ tasks: await teamTasks(c), names: await assignableNames(c) }));
  const base = await origin();
  const mayChange = TASK_ROLES.some((r) => can(s, r));
  const todo = tasks.filter(isToDo);
  const finished = tasks.filter((t) => !isToDo(t));
  const list = show === "todo" ? todo : finished;
  const returnTo = show === "todo" ? "/team" : "/team?show=finished";
  // The one job that holds back the most prepared work stands above everything else until someone has finished it.
  const first = show === "todo" ? (todo.find((t) => t.sourceKind === "handoff" && t.department === "developer") ?? null) : null;
  const card = (t: TeamTask) => <TaskCard key={t.id} t={t} slack={slackText(t, base)} mayChange={mayChange} returnTo={returnTo} now={now} zone={zone} />;
  return (
    <div className="page page-narrow">
      <PageHead title="Team tasks">Work that needs a person, written so you can hand it straight to them. Overvoid contacts nobody: you copy an assignment and send it yourself.</PageHead>
      <Segmented
        label="Which tasks"
        current={show}
        items={[
          { id: "todo", label: `To do (${todo.length})`, href: "/team" },
          { id: "finished", label: `Finished (${finished.length})`, href: "/team?show=finished" },
        ]}
      />
      <datalist id="team-people">
        {names.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>

      {first && (
        <section className="card first-task" aria-labelledby="h-first">
          <div className="card-pad">
            <p className="eyebrow">Hand this to Legiit's developers first</p>
            <h2 id="h-first">{first.title}</h2>
            <p>{first.body.problem}</p>
            <p className="muted">{first.body.unlocks}</p>
            <p className="row">
              <CopyForSlack text={slackText(first, base)} title={first.title} />
              <Link className="btn" href={`#task-${first.id}`} prefetch={false}>
                Read the whole assignment
              </Link>
              <More href="/settings/developers">Every developer ticket</More>
            </p>
            <p className="muted small">{first.state === "assigned" && first.assignee ? `With ${first.assignee}. ` : "Not handed out yet. "}Copying puts it on your clipboard. Overvoid sends nothing: you hand it over yourself.</p>
          </div>
        </section>
      )}

      {list.length === 0 ? (
        <div className="card">
          {show === "todo" ? (
            <Empty title="Nothing to hand out">When something needs a person, the assignment appears here. Overvoid writes one only from a record that shows a person is needed.</Empty>
          ) : (
            <Empty title="Nothing finished yet">Tasks marked done, checked by Overvoid or dismissed are kept here.</Empty>
          )}
        </div>
      ) : (
        DEPARTMENTS.map((d) => {
          const mine = list.filter((t) => t.department === d);
          if (!mine.length) return null;
          const waiting = mine.filter((t) => t.state === "open").length;
          return (
            <section key={d} className="stack-sm" aria-labelledby={`h-${d}`} id={`for-${d}`}>
              <div className="row row-between">
                <h2 id={`h-${d}`}>
                  {DEPARTMENT_NAMES[d].heading} ({mine.length})
                </h2>
                {show === "todo" && waiting > 0 && d !== "owner" && <span className="muted small">{count(waiting, "task")} not handed out yet</span>}
              </div>
              <div className="tasks">{mine.map(card)}</div>
            </section>
          );
        })
      )}
      {list.length > 0 && <p className="muted small">{show === "todo" ? ORDER_BASIS : "A task Overvoid checked says what the check found. A dismissed task is not asked for again."}</p>}
      <p className="muted small">
        What holds prepared work back, and why, is on <Link href="/team/blockers" prefetch={false}>What is blocked</Link>.
      </p>
    </div>
  );
}
