import { redirect } from "next/navigation";
import { currentSession } from "../web/current";
import { runtime } from "../runtime/wiring";
import { webTx } from "../web/session";
import * as read from "../web/dashboard/read";
import { watching } from "../web/dashboard/watching";
import { connectOptions } from "../web/dashboard/connect-options";
import { CmoChat } from "./_ui/chat";
import { Activity, Connections, Controls, Costs, Decisions, Developers, Exceptions, Facts, Instructions, Learning, Models, People, Previews, Results, RightNow, Status, Watching } from "./_ui/sections";

export const dynamic = "force-dynamic";

/**
 * The one dashboard (brief section 3): private, mobile-first, no separate management screens. The system runs the
 * same whether or not anyone opens it.
 */
export default async function Dashboard({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const s = await currentSession();
  if (!s) redirect("/sign-in");
  const q = await searchParams;
  const deps = await runtime();
  const now = deps.clock.now();
  const d = await webTx(deps.db, s, async (c) => ({
    status: await read.status(c, now),
    stages: await read.stages(c, now),
    isolated: await read.isolatedJobClasses(c),
    dead: await read.deadJobs(c),
    purchases: await read.purchases(c),
    launches: await read.approvedLaunches(c),
    running: await read.runningAds(c),
    tickets: await read.tickets(c),
    decisions: await read.decisionsWaiting(c, s),
    proposals: await read.proposalsNeedingValues(c),
    exceptions: await read.exceptions(c),
    activity: await read.activity(c, now),
    watching: await watching(c, now),
    previews: await read.previews(c),
    results: await read.results(c, now),
    outages: await read.visitOutages(c),
    learning: await read.learning(c),
    costs: await read.costs(c, now),
    models: await read.models(c, now),
    touches: await read.touches(c, now),
    connections: await read.connections(c),
    setup: await read.setupSettings(c),
    instructions: await read.instructions(c),
    lists: await read.staffLists(c),
    facts: await read.facts(c),
    priorities: await read.priorities(c),
    people: s.isOwner ? await read.people(c) : null,
  }));
  const connect = await connectOptions(deps, s, process.env);
  return (
    <>
      <header className="top">
        <h1>Legiit Overvoid</h1>
        <p className="muted">
          {s.displayName} · {s.isOwner ? "owner" : s.roles.join(", ") || "no role"} · {s.stepUp ? "second step done" : <a href="/auth/mfa?next=/">second sign-in step</a>}
        </p>
        <form action="/auth/sign-out" method="post">
          <button type="submit" className="secondary">Sign out</button>
        </form>
        <nav aria-label="Sections">
          <a href="#decisions">Decisions ({d.decisions.length})</a> <a href="#previews">Previews</a> <a href="#watching">Watching</a> <a href="#activity">Activity</a> <a href="#results">Results</a> <a href="#learning">Learning</a> <a href="#costs">Costs</a> <a href="#models">Models</a>{" "}
          <a href="#connections">Accounts</a> <a href="#controls">Controls</a> <a href="#instructions">Direction</a> <a href="#facts">Facts</a> <a href="#chat">Ask</a>
        </nav>
      </header>
      <main>
        {q.notice && <p role="status" className="notice">{q.notice}</p>}
        {q.error && <p role="alert" className="error">{q.error}</p>}
        <RightNow w={d.watching} a={d.activity} previews={d.previews} paused={d.status.orgPaused} now={now} />
        <Status st={d.status} stages={d.stages} isolated={d.isolated} dead={d.dead} running={d.running} s={s} now={now} />
        <Decisions items={d.decisions} proposals={d.proposals} s={s} now={now} />
        <Exceptions list={d.exceptions} now={now} />
        <Previews list={d.previews} now={now} />
        <Watching w={d.watching} now={now} />
        <Activity a={d.activity} now={now} />
        <Results r={d.results} outages={d.outages} s={s} now={now} />
        <Learning l={d.learning} a={d.activity} now={now} s={s} />
        <Costs c={d.costs} t={d.touches} p={d.purchases} l={d.launches} s={s} now={now} />
        <Models m={d.models} />
        <Connections c={d.connections} s={s} now={now} connect={connect} setup={d.setup} />
        <Developers list={d.tickets} now={now} />
        <Controls st={d.status} p={d.priorities} running={d.running} s={s} />
        <Instructions ins={d.instructions} lists={d.lists} s={s} now={now} />
        <Facts f={d.facts} s={s} now={now} />
        <section id="chat" aria-labelledby="h-chat" className="card">
          <h2 id="h-chat">Ask the CMO (optional)</h2>
          <p className="muted">
            Answers come from the same records as this page. A direction given here steers work already running; the chat cannot approve, release, buy, advertise or switch a review, which are decided above.
          </p>
          {process.env.OV_CMO_MODEL ? <CmoChat /> : <p className="muted">Off: no chat model is configured (OV_CMO_MODEL). Everything else runs without it.</p>}
        </section>
        {d.people && <People list={d.people} />}
      </main>
    </>
  );
}
