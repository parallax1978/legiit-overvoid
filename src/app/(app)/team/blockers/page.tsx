import Link from "next/link";
import { context, integrationsNow, one, read, type Query } from "../../../_lib/data";
import { blockers } from "../../../../web/dashboard/blockers";
import { workBlockers } from "../../../../web/dashboard/work-blockers";
import { taskForBlocker, teamTasks } from "../../../../web/dashboard/team";
import { BlockerCard } from "../../../_ui/briefing-blocker";
import { count, Empty, Fold, PageHead } from "../../../_ui/kit";

export const metadata = { title: "What is blocked" };

/** Everything prepared that cannot go ahead, grouped by the one thing each group waits for, with how to resolve it. */
export default async function Blocked({ searchParams }: { searchParams: Query }) {
  const { now, zone } = await context();
  const open = one((await searchParams).open);
  const { views } = await integrationsNow();
  const { b, tasks, work } = await read(async (c) => ({ b: await blockers(c, now, views), tasks: await teamTasks(c), work: await workBlockers(c) }));
  // A whole kind of work that waits comes first: it holds back more than any group of single pieces.
  const people = [...work, ...b.groups.filter((g) => g.who.resolver === "owner" || g.who.resolver === "developer" || g.who.resolver === "provider")];
  const rest = b.groups.filter((g) => !people.includes(g));
  const other = b.queued + b.reading + b.kept + b.proposed.reduce((n, p) => n + p.pieces, 0);
  return (
    <div className="page page-narrow">
      <PageHead back={{ href: "/", label: "Overview" }} title="What is blocked, and why">
        {work.length > 0 && "A whole kind of work waits, shown first. "}
        {b.blocked
          ? `${count(b.blocked, "prepared piece")} cannot go ahead. They are grouped by the one thing each group waits for, so one change resolves a whole group.`
          : work.length
            ? "No single prepared piece is waiting for a person right now."
            : "Nothing prepared is waiting for a person right now."}
      </PageHead>

      {people.length > 0 && (
        <section className="stack-sm" aria-labelledby="h-people">
          <h2 id="h-people">Waiting for a person ({people.length})</h2>
          <div className="tasks">
            {people.map((g) => (
              <BlockerCard key={g.key} g={g} task={taskForBlocker(tasks, g.key)} now={now} zone={zone} open={open === g.key || (!open && people.length === 1)} pieces={g.pieces.length > 0} />
            ))}
          </div>
          <p className="muted small">{b.basis}</p>
        </section>
      )}

      {rest.length > 0 && (
        <section className="stack-sm" aria-labelledby="h-rest">
          <h2 id="h-rest">Nothing for you to do ({rest.length})</h2>
          <div className="tasks">
            {rest.map((g) => (
              <BlockerCard key={g.key} g={g} task={null} now={now} zone={zone} open={open === g.key} />
            ))}
          </div>
        </section>
      )}

      {b.blocked === 0 && work.length === 0 && (
        <div className="card">
          <Empty title="Nothing is blocked">When prepared work cannot go ahead, this page says what it waits for and who can provide it.</Empty>
        </div>
      )}

      {other > 0 && (
        <section className="card" aria-labelledby="h-other">
          <div className="card-head">
            <h2 id="h-other">Held for another reason</h2>
          </div>
          <div className="card-pad">
            <ul className="bullets">
              {b.queued > 0 && (
                <li>
                  <strong>{count(b.queued, "piece")}</strong> can go ahead and {b.queued === 1 ? "waits" : "wait"} only for {b.queued === 1 ? "its" : "their"} turn: a free place in the schedule, or something more urgent first.
                </li>
              )}
              {b.reading > 0 && (
                <li>
                  <strong>{count(b.reading, "piece")}</strong> {b.reading === 1 ? "waits" : "wait"} for something Overvoid reads or checks by itself.
                </li>
              )}
              {b.proposed.map((p) => (
                <li key={p.id}>
                  <strong>{count(p.pieces, "piece")}</strong> of the campaign{" "}
                  <Link href={`/strategy/${encodeURIComponent(p.key)}`} prefetch={false}>
                    {p.title}
                  </Link>{" "}
                  {p.ready ? `${p.pieces === 1 ? "waits" : "wait"} for your decision on the campaign.` : `${p.pieces === 1 ? "is" : "are"} being written. The campaign comes to you for a decision once its plan is written.`}
                </li>
              ))}
              {b.kept > 0 && (
                <li>
                  <strong>{count(b.kept, "request")}</strong> from one person each, somewhere Overvoid cannot answer, {b.kept === 1 ? "is" : "are"} kept as evidence on purpose. Overvoid does not make a public post about one person's thread. The strategy reads them.
                </li>
              )}
            </ul>
            <p>
              <Link href="/opportunities" prefetch={false}>
                See every opportunity
              </Link>
            </p>
          </div>
        </section>
      )}

      <Fold summary="Technical details">
        <p className="muted small">
          {count(b.open, "open opportunity", "open opportunities")} read. Blocked {b.blocked}, waiting their turn {b.queued}, waiting for Overvoid's own read {b.reading}, kept as evidence {b.kept}, pieces of campaigns not yet approved {b.proposed.reduce((n, p) => n + p.pieces, 0)}.
        </p>
        <ul className="bullets small muted">
          {b.groups.map((g) => (
            <li key={g.key} className="break">
              <code>{g.key}</code> · {g.count} · weight {g.value.toFixed(2)}
              {g.pieces[0]?.recorded ? ` · recorded as “${g.pieces[0].recorded}”` : ""}
            </li>
          ))}
        </ul>
      </Fold>
    </div>
  );
}
