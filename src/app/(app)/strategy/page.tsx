import Link from "next/link";
import { can, context, read } from "../../_lib/data";
import { all } from "../../../db/pool";
import { AGENT_CHANNELS } from "../../../agents/roles";
import { latestPlans, latestStrategy, piecesOf } from "../../../agents/store";
import { directionAction } from "../../actions";
import { tellOvervoidAction } from "../../strategy-actions";
import { Form, Submit } from "../../_ui/client";
import { At, Badge, Card, count, Fold, PageHead } from "../../_ui/kit";

export const metadata = { title: "Strategy" };

const paragraphs = (t: string | null | undefined) => (t ?? "").split(/\n+/).map((p) => p.trim()).filter(Boolean);
const STATE: Record<string, { label: string; tone: "good" | "warn" | "idle" | "bad" }> = {
  preview: { label: "Finished draft", tone: "good" }, scheduled: { label: "Ready to go out", tone: "good" }, measuring: { label: "Published", tone: "good" }, learning: { label: "Published", tone: "good" }, closed: { label: "Published", tone: "good" },
  queued: { label: "Being checked", tone: "idle" }, producing: { label: "Being checked", tone: "idle" }, blocked: { label: "Stopped by the checks", tone: "bad" }, retired: { label: "Dropped", tone: "idle" },
};

/** The strategy the marketing lead works from, what every channel chose, made and turned down, and what they need. */
export default async function Strategy() {
  const { s, now, zone } = await context();
  const d = await read(async (c) => ({
    strategy: await latestStrategy(c),
    plans: new Map((await latestPlans(c)).map((p) => [p.channel, p])),
    pieces: await piecesOf(c, { limit: 400 }),
    runs: await all(c, `select id, role, channel, state, goal, doing, report, error, created_at, last_seen_at from ov.agent_runs where state in ('queued', 'running') or created_at > ov.now() - interval '2 days' order by created_at desc limit 300`),
    asks: await all(c, `select key, channel, what, why, steps from ov.agent_asks where closed_at is null order by created_at`),
    directions: await all(c, `select d.id, d.text, u.display_name as by, d.created_at as at from ov.cmo_directions d left join ov.users u on u.id = d.created_by where d.status = 'active' order by d.created_at desc limit 20`),
  }));
  const st = d.strategy;
  const editor = s.isOwner || can(s, "instruction_editor");
  const name = (k: string) => AGENT_CHANNELS.find((c) => c.key === k)?.name ?? k;
  const lead = d.runs.find((r) => r.role === "marketing_lead");
  const working = d.runs.filter((r) => r.state === "running");
  return (
    <div className="page page-narrow strategy">
      <PageHead title="Strategy">What the marketing lead decided, and what every channel is doing about it.</PageHead>
      <Card id="plan" title={st ? "The strategy" : "The first strategy is being made"} action={<Badge tone={working.length ? "good" : "idle"}>{working.length ? `${count(working.length, "agent")} working` : "Waiting for the next check"}</Badge>}>
        {st ? (
          <>
            {paragraphs(st.summary).map((p, n) => (
              <p key={n} className="lede">{p}</p>
            ))}
            <h3 className="sub">Why</h3>
            {paragraphs(st.why).map((p, n) => (
              <p key={n}>{p}</p>
            ))}
            <p className="small muted">
              Version {st.version}, <At iso={new Date(st.created_at).toISOString()} now={now} zone={zone} />. It is checked against the results every day and changes when they say to.
            </p>
            {st.changed && <p>What changed: {st.changed}</p>}
          </>
        ) : (
          <p className="lede">{lead?.state === "running" ? `The marketing lead is at work on it now${lead.doing ? ` (${lead.doing})` : ""}.` : lead?.error ? `The marketing lead could not start: ${lead.error}` : "The marketing lead starts within a few minutes."}</p>
        )}
      </Card>
      {st && (
        <Card id="bets" title="The big bets" pad={false}>
          <ul className="divided">
            {st.bets.map((b) => (
              <li key={b.key} className="stack-sm">
                <h3>{b.name}</h3>
                <p><strong>Who it is for:</strong> {b.who}</p>
                <p><strong>How many:</strong> {b.reach}</p>
                <p><strong>Why they would care:</strong> {b.whyCare}</p>
                <p><strong>Why Legiit:</strong> {b.whyLegiit}</p>
                <Fold summary="What every channel does for it">
                  <ul className="bullets">
                    {b.channels.map((c, n) => (
                      <li key={n}><strong>{name(c.channel)}:</strong> {c.job}</li>
                    ))}
                  </ul>
                </Fold>
                <p className="small muted">Who spreads it: {b.spreads} In six months: {b.lasts} How we will know: {b.measure}</p>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card id="tell" title="Change it">
        {editor ? (
          <Form action={tellOvervoidAction} label="Tell Overvoid what to change">
            <label className="field">
              <span className="label">What should change?</span>
              <textarea name="text" rows={3} required maxLength={4000} />
              <span className="hint">The marketing lead starts on it within a few minutes.</span>
            </label>
            <Submit busy="Sending…">Send</Submit>
          </Form>
        ) : (
          <p className="muted">The owner, or a person who may write shared instructions, changes the strategy.</p>
        )}
        {d.directions.length > 0 && (
          <Fold summary={`What you said before (${d.directions.length})`}>
            <ul className="stack-sm">
              {d.directions.map((x) => (
                <li key={x.id} className="stack-sm">
                  <p>{x.text}</p>
                  <div className="row row-between">
                    <span className="small muted">{x.by ?? "Somebody"}, <At iso={new Date(x.at).toISOString()} now={now} zone={zone} /></span>
                    {editor && (
                      <Form action={directionAction} className="inline-form" guard={false} label="Withdraw this">
                        <input type="hidden" name="id" value={x.id} />
                        <input type="hidden" name="status" value="withdrawn" />
                        <Submit busy="…" className="btn btn-small">Withdraw</Submit>
                      </Form>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </Fold>
        )}
      </Card>
      {d.asks.length > 0 && (
        <Card id="asks" title="What the channels need from you" pad={false}>
          <ul className="divided">
            {d.asks.map((a) => (
              <li key={a.key} className="stack-sm">
                <h3>{a.what}</h3>
                <p>{a.why}</p>
                {a.steps && <pre className="wrap">{a.steps}</pre>}
                <p className="small muted">{name(a.channel)}. The channel keeps working meanwhile.</p>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {st && (st.stop.length > 0 || st.turned_down.length > 0) && (
        <Card id="stop" title="What to stop, and what was turned down">
          <ul className="bullets">
            {st.stop.map((x, n) => (
              <li key={`s${n}`}>Stop: {x}</li>
            ))}
            {st.turned_down.map((x, n) => (
              <li key={`t${n}`}>Turned down: {x.idea} {x.why}</li>
            ))}
          </ul>
        </Card>
      )}
      {AGENT_CHANNELS.map((ch) => {
        const plan = d.plans.get(ch.key);
        const made = d.pieces.filter((p) => p.lead === ch.key);
        const runs = d.runs.filter((r) => r.channel === ch.key);
        const now_ = runs.filter((r) => r.state === "running");
        const next = runs.filter((r) => r.state === "queued");
        const failed = runs.find((r) => r.state === "failed");
        return (
          <Card key={ch.key} id={ch.key} title={ch.name} action={<Badge tone={now_.length ? "good" : "idle"}>{now_.length ? "Working" : next.length ? "Starts soon" : made.length ? count(made.length, "piece") : "Not started"}</Badge>}>
            {plan ? (
              <>
                <p className="lede">{plan.summary}</p>
                <h4 className="sub">Chose</h4>
                <ul className="bullets">
                  {plan.chosen.map((x, n) => (
                    <li key={n}><strong>{x.what}</strong> {x.why} Reach: {x.reach}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="muted">{now_[0] ? `Its lead is at work${now_[0].doing ? ` (${now_[0].doing})` : ""}.` : next.length ? "Its lead is next in line." : failed ? `Its lead stopped: ${failed.error ?? "no reason recorded"}. It starts again by itself.` : "Its lead starts when the strategy is ready."}</p>
            )}
            {made.length > 0 && (
              <>
                <h4 className="sub">Made</h4>
                <ul className="stack-sm">
                  {made.slice(0, 40).map((p) => (
                    <li key={p.id} className="row row-between">
                      <Link href={`/work/${p.id}`} prefetch={false}>{p.title ?? "Untitled"}</Link>
                      <Badge tone={STATE[p.state]?.tone ?? "idle"}>{p.public_url ? "Published" : p.action_state === "pending_review" ? "Needs your approval" : (STATE[p.state]?.label ?? p.state)}</Badge>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {plan && plan.turned_down.length > 0 && (
              <Fold summary={`Turned down (${plan.turned_down.length})`}>
                <ul className="bullets">
                  {plan.turned_down.map((x, n) => (
                    <li key={n}><strong>{x.idea}</strong> {x.why}</li>
                  ))}
                </ul>
              </Fold>
            )}
          </Card>
        );
      })}
    </div>
  );
}
