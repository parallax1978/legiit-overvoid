import { can, context, read } from "../../../_lib/data";
import { words } from "../../../_lib/words";
import { releaseJobClassAction, replayJobAction } from "../../../actions";
import { connections, deadJobs, isolatedJobClasses, stages, status } from "../../../../web/dashboard/read";
import { Form, Submit } from "../../../_ui/client";
import { duration } from "../../../_ui/format";
import { At, Badge, Card, count, Empty, Fold, More, PageHead, type Tone } from "../../../_ui/kit";

export const metadata = { title: "Diagnostics" };

const CAP: Record<string, Tone> = { verified_live: "good", healthy: "good", degraded: "warn", blocked: "bad" };

/** Technical detail: nothing here needs a person in ordinary running. Real problems also appear on Overview. */
export default async function Diagnostics() {
  const { s, now, zone } = await context();
  const d = await read(async (c) => ({ st: await status(c, now), stages: await stages(c, now), isolated: await isolatedJobClasses(c), dead: await deadJobs(c), caps: (await connections(c)).capabilities }));
  const { st } = d;
  const operator = can(s, "operator");
  const late = st.health.pulse.state === "late";
  const monitorOk = st.health.monitor.state !== "stale" && st.health.monitor.state !== "unconfigured";
  return (
    <>
      <PageHead title="Diagnostics">Technical detail for whoever looks after Overvoid. Anything that needs you also appears on Overview.</PageHead>
      <Card title="Is it running?" id="status">
        <dl className="facts">
          <div>
            <dt>Scheduler</dt>
            <dd>
              <Badge tone={late ? "bad" : st.pulse.last ? "good" : "idle"}>{late ? "Late" : st.pulse.last ? "On time" : "No run yet"}</Badge>
            </dd>
            <dd className="small muted">
              {st.pulse.last ? (
                <>
                  Last run <At iso={st.pulse.last.at} now={now} zone={zone} />
                </>
              ) : (
                "No run recorded yet"
              )}
              {st.pulse.intervalSeconds ? `, every ${duration(st.pulse.intervalSeconds)}` : ""}
            </dd>
          </div>
          <div>
            <dt>Independent monitor</dt>
            <dd>
              <Badge tone={monitorOk && st.monitor ? "good" : "warn"}>{st.health.monitor.state === "unconfigured" ? "Not set up" : st.health.monitor.state === "stale" ? "Late" : st.monitor ? "Watching" : "No check yet"}</Badge>
            </dd>
            <dd className="small muted">
              {st.monitor ? (
                <>
                  Last check <At iso={st.monitor.at} now={now} zone={zone} />
                </>
              ) : (
                "No check recorded yet"
              )}
            </dd>
          </div>
          <div>
            <dt>Alerts</dt>
            <dd>
              <Badge tone={!st.alerts.set ? "idle" : st.alerts.failing ? "bad" : "good"}>{!st.alerts.set ? "No destination yet" : st.alerts.failing ? "Not accepted" : "Set up"}</Badge>
            </dd>
            <dd className="small muted">
              {!st.alerts.set ? (
                "An outage is shown only here"
              ) : st.alerts.failing ? (
                st.alerts.failing
              ) : st.alerts.confirmedAt ? (
                <>
                  Last one accepted <At iso={st.alerts.confirmedAt} now={now} zone={zone} />
                </>
              ) : (
                "Nothing has needed one yet"
              )}
            </dd>
            <dd>
              <More href="/accounts/alerts">{st.alerts.set ? "Alert settings" : "Set up alerts"}</More>
            </dd>
          </div>
          <div>
            <dt>All work</dt>
            <dd>
              <Badge tone={st.orgPaused ? "warn" : "good"}>{st.orgPaused ? "Paused" : "Running"}</Badge>
            </dd>
            <dd>
              <More href="/settings/controls#pause">Pause or resume</More>
            </dd>
          </div>
        </dl>
        {st.openIncidents.length > 0 && (
          <ul className="stack-sm">
            {st.openIncidents.map((i) => (
              <li key={i.id} className="notice notice-bad">
                <strong>{words(i.kind)}</strong> ({i.scope}), open since <At iso={i.openedAt} now={now} zone={zone} />
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Stopped jobs" id="dead-letter" pad={false} action={<Badge tone={d.dead.total ? "warn" : "good"}>{d.dead.total ? count(d.dead.total, "job") : "None"}</Badge>}>
        {d.dead.total === 0 ? (
          <Empty title="Nothing has stopped">A job that runs out of attempts is listed here, and everything else carries on.</Empty>
        ) : (
          <>
            <p className="card-pad muted">Each of these used all its attempts and stopped. Everything else carried on. Running one again makes every check it always makes.</p>
            <ul className="divided">
              {d.dead.jobs.map((j) => (
                <li key={j.id} className="row row-between row-top">
                  <span className="grow stack-sm">
                    <span className="strong">{words(j.jobClass)}</span>
                    <br />
                    <span className="small muted">
                      Stopped <At iso={j.diedAt} now={now} zone={zone} />
                      {j.replays ? ` · run again ${count(j.replays, "time")}` : ""}
                    </span>
                    {j.error && <span className="small break block">{j.error}</span>}
                    {j.subject && <span className="small muted break block">{j.subject}</span>}
                  </span>
                  {j.resumedAlready ? (
                    <span className="small muted">Its work has since been picked up again by itself</span>
                  ) : (
                    operator && (
                      <Form action={replayJobAction} className="inline-form" label="Run this job again" guard={false}>
                        <input type="hidden" name="jobId" value={j.id} />
                        <Submit className="btn btn-sm" busy="Starting…">
                          Run again
                        </Submit>
                      </Form>
                    )
                  )}
                </li>
              ))}
            </ul>
            {d.dead.total > d.dead.jobs.length && (
              <p className="card-foot small muted">
                The newest {d.dead.jobs.length} of {d.dead.total}.
              </p>
            )}
          </>
        )}
      </Card>
      {d.isolated.length > 0 && (
        <Card title="Held for unusual usage" id="isolated">
          <ul className="stack">
            {d.isolated.map((j) => (
              <li key={j.jobClass} className="setting-row">
                <div className="grow">
                  <strong>{words(j.jobClass)}</strong>
                  <p className="small muted">
                    Since <At iso={j.isolatedAt} now={now} zone={zone} /> · {j.reason}
                  </p>
                </div>
                {operator && (
                  <Form action={releaseJobClassAction} className="inline-form" label={`Release ${j.jobClass}`} guard={false}>
                    <input type="hidden" name="jobClass" value={j.jobClass} />
                    <Submit className="btn">Release</Submit>
                  </Form>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card title="Stages of going live" id="stages">
        <ol className="stages">
          {d.stages.map((x) => (
            <li key={x.key} className="stack-sm">
              <p className="row">
                <strong>{x.label}</strong> <Badge tone={x.state === "done" ? "good" : "idle"}>{x.state === "done" ? "Proven" : "Pending"}</Badge>
              </p>
              <p className="small muted break">
                {x.state === "done" ? x.evidence : `Waiting on ${x.waitingOn}`}
                {x.evidenceClass && x.state === "done" ? ` (${x.evidenceClass} evidence)` : ""}
              </p>
            </li>
          ))}
        </ol>
      </Card>
      <Card title="Every provider operation" id="operations">
        <Fold summary={`Show all ${d.caps.length}`}>
          {d.caps.length === 0 ? (
            <p className="muted">None recorded yet.</p>
          ) : (
            <ul className="divided flush small">
              {d.caps.map((x) => (
                <li key={`${x.operation}:${x.accountId}`} className="row row-between row-top">
                  <span className="grow break">
                    <code>{x.operation}</code>
                    {x.accountId !== "*" ? ` (${x.accountId})` : ""}
                    {x.fix ? <span className="muted block">{x.fix}</span> : null}
                  </span>
                  <Badge tone={CAP[x.status] ?? "idle"}>{words(x.status)}</Badge>
                </li>
              ))}
            </ul>
          )}
        </Fold>
      </Card>
    </>
  );
}
