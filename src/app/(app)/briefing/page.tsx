import Link from "next/link";
import { context, frame, integrationsNow, one, origin, read, type Query } from "../../_lib/data";
import { groupBadge } from "../../_lib/opportunity-words";
import { piece, products } from "../../_lib/words";
import { blockers, integrationRanking } from "../../../web/dashboard/blockers";
import { ACTIVITY_STATES, briefing, noteVisit, type ActivityState, type Line } from "../../../web/dashboard/briefing";
import { figures, opportunityList, PERIODS, periodOf, series, startOf, type SeriesKey } from "../../../web/dashboard/overview";
import { previews, status } from "../../../web/dashboard/read";
import { workBlockers } from "../../../web/dashboard/work-blockers";
import { DEPARTMENT_NAMES, isToDo, slackText, taskHref, taskStatus, teamSummary, teamTasks } from "../../../web/dashboard/team";
import { attention, carriedByStaff, incidentNeed, problemNeed, TOLD_AS_BLOCKER, workNeed, type Need } from "../../_ui/attention";
import { BlockerCard } from "../../_ui/briefing-blocker";
import { NeedRow } from "../../_ui/needs";
import { LineChart } from "../../_ui/chart";
import { Pick } from "../../_ui/client";
import { PostPreview } from "../../_ui/content";
import { money } from "../../_ui/format";
import { Icon, type IconName } from "../../_ui/icons";
import { At, Badge, Card, count, Empty, More, Tabs, type Tone } from "../../_ui/kit";
import { CopyForSlack } from "../../_ui/team-copy";

export const metadata = { title: "Briefing" };

const CHART: Record<string, { key: SeriesKey; label: string; unit: string; line: string }> = {
  visits: { key: "visits", label: "Site visits", unit: "visits", line: "Visits to Legiit from every source" },
  reads: { key: "reads", label: "Source reads", unit: "reads", line: "Pages and feeds read" },
  findings: { key: "findings", label: "Findings", unit: "findings", line: "Findings" },
  opportunities: { key: "opportunities", label: "Opportunities", unit: "opportunities", line: "New opportunities" },
};
const STATE_TONE: Record<ActivityState, Tone> = { operating: "good", awaiting_approval: "warn", blocked: "bad", preparing: "info", off: "idle" };

function Metric({ href, icon, tone, label, value, sub }: { href: string; icon: IconName; tone: string; label: string; value: string; sub: string }) {
  return (
    <Link className="metric" href={href} prefetch={false}>
      <span className="metric-top">
        <span className={`tile tile-${tone}`}>
          <Icon name={icon} />
        </span>
        <span className="metric-label">{label}</span>
      </span>
      <span className="metric-value" style={{ display: "block" }}>
        {value}
      </span>
      <span className="metric-sub" style={{ display: "block" }}>
        {sub}
      </span>
    </Link>
  );
}

/** Short lines of the briefing: what each is about, one sentence from the records, and one way in. */
function Lines({ lines, now, zone }: { lines: Line[]; now: Date; zone: string }) {
  return (
    <dl className="brief">
      {lines.map((l) => (
        <div key={l.key}>
          <dt>{l.label}</dt>
          <dd>
            {l.text}
            {l.at && (
              <>
                {" "}
                <At iso={l.at} now={now} zone={zone} />.
              </>
            )}
            {l.link && (
              <>
                {" "}
                <More href={l.link.href}>{l.link.label}</More>
              </>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The full briefing, one press from the Overview. In order: what Overvoid did since the reader's last visit, what it is working on,
 * what comes next, its strategy, its recommendations, what is blocked and why, what it needs from the reader and
 * from the team, what it has measurably produced, and the state of every marketing activity. Technical figures are
 * folded away at the end.
 */
export default async function Briefing({ searchParams }: { searchParams: Query }) {
  const q = await searchParams;
  const { now, zone } = await context();
  const period = periodOf(one(q.period));
  const { views } = await integrationsNow();
  const f = await frame();
  const base = await origin();
  const d = await read(async (c, { s }) => {
    const previousVisit = await noteVisit(c, now);
    const b = await blockers(c, now, views);
    const tasks = await teamTasks(c);
    const work = await workBlockers(c);
    const st = await status(c, now);
    const fig = await figures(c, now, period);
    const wanted = one(q.chart);
    const tab = wanted && CHART[wanted] && (wanted !== "visits" || fig.visits.value !== null) ? wanted : fig.visits.value ? "visits" : "findings";
    return {
      brief: await briefing(c, now, { views, period, previousVisit, blockers: b, tasks, orgPaused: st.orgPaused, pulsed: !!st.pulse.last, pauses: st.pauses }),
      needs: await attention(c, s, now, views, b),
      ranking: integrationRanking(b),
      work,
      tasks,
      fig,
      tab,
      chart: await series(c, now, period, CHART[tab]!.key, { cumulative: tab !== "visits" }),
      opportunities: (await opportunityList(c, "open", 6)).rows.filter((o) => o.workKind !== "modify_published").slice(0, 4),
      drafts: (await previews(c, 4)).filter((p) => p.ready),
    };
  });
  const { brief, fig, chart, needs } = d;
  const label = PERIODS[period].label.toLowerCase();
  const withChart: Record<string, string> = one(q.chart) ? { chart: d.tab } : {};
  const href = (o: Record<string, string>) => `/briefing?${new URLSearchParams({ period, chart: d.tab, ...o })}#chart`;
  const tabs = ["visits", "reads", "findings", "opportunities"].filter((k) => k !== "visits" || fig.visits.value !== null);
  const totals: Record<string, number> = { visits: fig.visits.value ?? 0, reads: fig.reads, findings: fig.findings, opportunities: fig.opportunities };

  // What needs the reader. Work that waits for Legiit's developers or for a provider is the team's, further down.
  const notYours = new Set(d.ranking.filter((u) => u.kind === "developer" || u.kind === "provider").map((u) => `unlock-${u.integration}`));
  const yours: Need[] = [
    ...needs.incidents.map(incidentNeed),
    ...d.work.map(workNeed),
    ...(needs.decisions.length ? [{ id: "decisions", icon: "inbox" as const, tone: "warn" as const, title: `${count(needs.decisions.length, "decision")} waiting`, text: needs.decisions[0]!.title, link: { href: "/attention", label: "Review now" } }] : []),
    ...(needs.proposals.length ? [{ id: "values", icon: "wallet" as const, tone: "warn" as const, title: `${count(needs.proposals.length, "ad proposal")} missing details`, text: "It cannot be approved before they are filled in.", link: { href: "/attention#values", label: "Fill in the details" } }] : []),
    ...brief.campaigns.map((k) => ({ id: `campaign-${k.key}`, icon: "megaphone" as const, tone: "warn" as const, title: `Decide the campaign “${k.title}”`, text: k.text, link: { href: k.href, label: "Read the proposal" } })),
    // A problem the credit blocker explains, or one that only says work waits for a model whose reason is told
    // elsewhere on this screen (the blocker, or "Testing" under Working on now), is not asked of the reader twice.
    // One that an assignment for staff carries is the team's, in the next column.
    ...needs.problems.filter((e) => !(TOLD_AS_BLOCKER.has(e.kind) && d.work.length) && !e.told && !carriedByStaff(e, d.tasks)).map(problemNeed),
    ...needs.setup.filter((n) => !notYours.has(n.id)),
  ];

  const team = teamSummary(d.tasks, 4);
  const handoff = d.tasks.find((t) => t.sourceKind === "handoff" && isToDo(t)) ?? null;
  const staff = team.byDepartment.filter((x) => x.department !== "owner");
  const staffToDo = staff.reduce((n, x) => n + x.count, 0);
  const topTasks = team.top.filter((t) => t.id !== handoff?.id).slice(0, 3);

  const draft = d.drafts[0];
  // What providers charged for this period's ordinary work, from the calls themselves. A period in which a call was
  // answered without reporting a charge reads as pending, never as free; one with no paid call reads as nothing charged.
  const cost = fig.charged ?? null;
  const costValue = cost !== null ? money(cost) : fig.unreportedCalls > 0 ? "Pending" : money(0);
  const costSub = [
    cost !== null ? "Reported by providers" : fig.unreportedCalls === 0 ? "No paid AI call in this period" : fig.estimate === null ? "Calls reported no charge yet" : `AI estimate · ${money(fig.estimate)}`,
    fig.testsCharged ? `model tests ${money(fig.testsCharged)} apart` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const shareable = chart.points.some((p) => p.value);
  const started = chart.points.find((p) => p.value !== null)?.at;
  const partial = started && new Date(started).getTime() - startOf(period, now).getTime() > 2 * 3_600_000 && d.tab !== "visits";
  // Site traffic and Overvoid's own visits. Where the figures reader tells the two apart itself (it reads whole days
  // when the analytics source reports by day, and names the source), its figures are shown. Otherwise the briefing's
  // own count is, which has the same definition over the exact period.
  type Visits = { value: number | null; qualified: number | null; why: string | null; source?: string | null; note?: string | null };
  const told = fig as typeof fig & { siteTraffic?: Visits; overvoidVisits?: Visits };
  const site: Visits = told.siteTraffic ?? brief.results.site;
  const own: Visits = told.overvoidVisits ?? brief.results.own;
  const unmeasured = (x: Visits) => `Not measured. ${x.why ?? "No source reports it"}`;
  const measured = (x: Visits) => [x.qualified === null ? null : `${n(x.qualified)} qualified`, x.source ?? null].filter(Boolean).join(" · ");
  const n = (x: number) => x.toLocaleString("en-US");
  return (
    <div className="page briefing">
      <div className="page-head">
        <h1>Full briefing</h1>
        <Pick label="Period" value={period} options={Object.entries(PERIODS).map(([value, p]) => ({ value, label: p.label, href: `/briefing?${new URLSearchParams({ period: value, ...withChart })}` }))} />
      </div>
      <p className="states phone-only" aria-label="Operating state">
        {[f.discovery, f.publishing].map((x) => (
          <Link key={x.label} className="state" href={x.href} prefetch={false}>
            <span className={`dot dot-${x.tone}`} /> {x.label}
          </Link>
        ))}
      </p>

      <Card
        title={brief.since.previousVisit ? "Since your last visit" : `What Overvoid did, ${label}`}
        id="since"
        pad={false}
        action={
          <span className="muted small">
            {brief.since.previousVisit ? (
              <>
                You were last here <At iso={brief.since.previousVisit} now={now} zone={zone} />
              </>
            ) : (
              "No earlier visit of yours is on record"
            )}
          </span>
        }
      >
        <Lines lines={brief.accomplished} now={now} zone={zone} />
      </Card>

      <div className="grid grid-2">
        <Card title="Working on now" id="working" pad={false}>
          <Lines lines={brief.working} now={now} zone={zone} />
        </Card>
        <Card title="Planned next" id="next" pad={false}>
          <Lines lines={brief.next} now={now} zone={zone} />
        </Card>
      </div>

      <div className="grid grid-2">
        <Card
          title="Current strategy"
          id="strategy"
          action={<More href="/strategy">Open the strategy</More>}
          foot={
            brief.strategy ? (
              <span className="muted small">
                Version {brief.strategy.version}, written <At iso={brief.strategy.writtenAt} now={now} zone={zone} />.
                {brief.strategyDue && (
                  <>
                    {" "}
                    Reviewed next <At iso={brief.strategyDue} now={now} zone={zone} />.
                  </>
                )}
              </span>
            ) : undefined
          }
        >
          {brief.strategy ? (
            <>
              <p>{brief.strategy.summary}</p>
              {brief.strategy.themes.length > 0 && (
                <>
                  <h3 className="eyebrow">Its main themes</h3>
                  <ul className="themes">
                    {brief.strategy.themes.map((t) => (
                      <li key={t.title}>
                        <span className="strong">{t.title}</span> <span className="muted">· {t.product}</span>
                        {t.why && (
                          <>
                            <br />
                            <span className="muted small">{t.why}</span>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                  {brief.strategy.more > 0 && <p className="muted small">And {count(brief.strategy.more, "more theme")} in the strategy.</p>}
                </>
              )}
            </>
          ) : (
            <Empty title="No strategy has been written yet">
              {brief.strategyWait ? (
                brief.strategyWait
              ) : brief.strategyDue ? (
                <>
                  Overvoid writes the first one <At iso={brief.strategyDue} now={now} zone={zone} />, from what it has read by then.
                </>
              ) : (
                "Overvoid writes the first one at its next strategy run, from what it has read by then."
              )}
            </Empty>
          )}
        </Card>

        <Card title="Most valuable recommendations" id="recommendations" pad={false} foot={brief.recommendations.length > 0 ? <span className="muted small">{brief.recommendationBasis}</span> : undefined}>
          {brief.recommendations.length ? (
            <ol className="recs">
              {brief.recommendations.map((r) => (
                <li key={r.key}>
                  <span className="strong">{r.title}</span>
                  <span className="muted">{r.text}</span>
                  <span>
                    <More href={r.action.href}>{r.action.label}</More>
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <Empty title="No recommendation right now">Nothing Overvoid has prepared is waiting for a person.</Empty>
          )}
        </Card>
      </div>

      <section className="stack-sm" id="blocked" aria-labelledby="h-blocked">
        <div className="row row-between">
          <h2 id="h-blocked">Blocked, and why</h2>
          {(brief.blocked.groups > 0 || d.work.length > 0) && <More href="/team/blockers">See everything that is blocked</More>}
        </div>
        {d.work.length > 0 && (
          <div className="tasks">
            {d.work.map((g) => (
              <BlockerCard key={g.key} g={g} task={null} now={now} zone={zone} pieces={false} />
            ))}
          </div>
        )}
        {brief.blocked.top.length ? (
          <>
            <p className="muted">
              {count(brief.blocked.pieces, "prepared piece")} cannot go ahead, for {count(brief.blocked.groups, "reason")}.{brief.blocked.groups > brief.blocked.top.length ? ` These ${brief.blocked.top.length} hold back the most.` : ""} Open one for what is missing, who can
              resolve it and how.
            </p>
            <div className="tasks">
              {brief.blocked.top.map(({ group, task }) => (
                <BlockerCard key={group.key} g={group} task={task} now={now} zone={zone} pieces={false} />
              ))}
            </div>
          </>
        ) : d.work.length ? null : (
          <div className="card">
            <Empty title="Nothing is blocked">{f.paused ? "Everything is paused." : "Every prepared piece can go ahead, or waits only for its turn."}</Empty>
          </div>
        )}
      </section>

      <div className="grid grid-2">
        <Card title="What it needs from you" action={yours.length > 0 && <Badge tone="warn">{yours.length}</Badge>} pad={false} id="needs" foot={<More href="/attention">Everything that needs a person</More>}>
          {yours.length ? yours.slice(0, 5).map((x) => <NeedRow key={x.id} n={x} />) : <Empty title="Nothing needs you">Overvoid keeps working by itself.</Empty>}
          {yours.length > 5 && <p className="card-pad muted small">And {count(yours.length - 5, "more")}, under Needs attention.</p>}
        </Card>

        <Card title="What it needs from your team" action={staffToDo > 0 && <Badge tone="warn">{staffToDo}</Badge>} pad={false} id="team" foot={<More href="/team">Open team tasks</More>}>
          {staffToDo === 0 ? (
            <Empty title="Nothing for your team right now">Overvoid writes an assignment when a record shows that something needs a person.</Empty>
          ) : (
            <>
              {handoff && (
                <div className="handoff">
                  <p className="eyebrow">Hand this to Legiit&apos;s developers first</p>
                  <p className="strong">{handoff.title}</p>
                  <p className="muted">{handoff.body.unlocks}</p>
                  <p className="row">
                    <CopyForSlack text={slackText(handoff, base)} title={handoff.title} className="btn btn-primary btn-sm" />
                    <Link className="btn btn-sm" href={taskHref(handoff)} prefetch={false}>
                      Read the assignment
                    </Link>
                  </p>
                  <p className="muted small">{handoff.state === "assigned" && handoff.assignee ? `With ${handoff.assignee}. ` : "Not handed out yet. "}Copying sends nothing: you hand it over yourself.</p>
                </div>
              )}
              <p className="pills">
                {staff.map((x) => (
                  <Link key={x.department} className="badge badge-brand" href={`/team#for-${x.department}`} prefetch={false}>
                    {count(x.count, "task")} for {DEPARTMENT_NAMES[x.department].short}
                  </Link>
                ))}
              </p>
              <ul className="divided">
                {topTasks.map((t) => (
                  <li key={t.id}>
                    <Link className="item-title" href={taskHref(t)} prefetch={false}>
                      {t.title}
                    </Link>
                    <span className="item-sub" style={{ display: "block" }}>
                      {DEPARTMENT_NAMES[t.department].heading} · {taskStatus(t).label}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
      </div>

      <section className="stack-sm" id="measured" aria-labelledby="h-measured">
        <h2 id="h-measured">Results, {label}</h2>
        <div className="card metrics">
          <Metric
            href={site.value === null ? "/accounts?show=tracking" : `/results?period=${period}`}
            icon="globe"
            tone="idle"
            label="Site visits, all sources"
            value={site.value === null ? "—" : n(site.value)}
            sub={site.value === null ? unmeasured(site) : measured(site)}
          />
          <Metric
            href={own.value === null ? "/accounts?show=tracking" : `/results?period=${period}`}
            icon="link"
            tone="brand"
            label="Visits from Overvoid's links"
            value={own.value === null ? "—" : n(own.value)}
            sub={own.value === null ? unmeasured(own) : own.value ? measured(own) : brief.results.delivered ? "None in this period" : "Nothing it wrote is published yet"}
          />
          <Metric href={brief.results.delivered ? "/activity?view=delivered" : "/content"} icon="done" tone="good" label="Verified deliveries" value={n(brief.results.delivered)} sub="Published or sent, and confirmed" />
          <Metric href="/spending" icon="wallet" tone="warn" label="Operating costs" value={costValue} sub={costSub} />
        </div>
        <p className="muted small">
          Site visits count everyone who came to Legiit, whoever brought them. Only visits that arrived through a link Overvoid placed are its own.
          {site.note ? ` ${site.note}` : ""}
          {brief.results.credited !== null && brief.results.credited > 0 ? ` ${count(brief.results.credited, "result")} ${brief.results.credited === 1 ? "is" : "are"} credited to its work in this period.` : ""}{" "}
          {fig.adSpend.length
            ? `Ad spend reported by the platforms: ${fig.adSpend.map((x) => money(x.minor, x.currency)).join(", ")}.`
            : f.runningAds
              ? `${count(f.runningAds, "approved ad")} running. The platform has reported no spend for this period.`
              : "No ads are running. Every campaign needs your approval of its exact spend."}{" "}
          <Link href={`/results?period=${period}`} prefetch={false}>
            See the results
          </Link>
        </p>
      </section>

      <Card title="Every marketing activity" id="activities" pad={false}>
        <p className="pills" aria-label="Activities by state">
          {ACTIVITY_STATES.map((st) => (
            <Badge key={st.id} tone={STATE_TONE[st.id]}>
              {st.label}: {brief.activities.filter((x) => x.state === st.id).length}
            </Badge>
          ))}
        </p>
        {ACTIVITY_STATES.map((st) => {
          const mine = brief.activities.filter((x) => x.state === st.id);
          if (!mine.length) return null;
          return (
            <section key={st.id} className="acts" aria-labelledby={`h-act-${st.id}`}>
              <h3 id={`h-act-${st.id}`}>{st.label}</h3>
              <ul>
                {mine.map((x) => (
                  <li key={x.id}>
                    <Link className="item-title" href={x.href} prefetch={false}>
                      {x.name}
                    </Link>
                    <span className="item-sub">{x.why}</span>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        <details className="fold card-pad">
          <summary>How these states are decided</summary>
          <dl className="facts">
            {ACTIVITY_STATES.map((st) => (
              <div key={st.id}>
                <dt>{st.label}</dt>
                <dd className="muted">{st.means}</dd>
              </div>
            ))}
          </dl>
        </details>
      </Card>

      <div className="grid grid-2">
        <Card title="Recent opportunities" action={<More href="/opportunities">View all</More>} pad={false} id="recent">
          {d.opportunities.length === 0 ? (
            <Empty title="No open opportunity right now">{fig.reads ? "Overvoid is reading its sources and will list what it finds here." : "Sources are being read for the first time."}</Empty>
          ) : (
            d.opportunities.map((o) => (
              <Link key={o.id} className="item-row" href={`/opportunities/${o.id}`} prefetch={false}>
                <span className="tile">
                  <Icon name={o.products.includes("command_center") ? "bars" : "cart"} />
                </span>
                <span className="grow">
                  <span className="item-title clamp-2">{o.title}</span>
                  <span className="item-sub">{[o.place, products(o.products)].filter(Boolean).join(" · ")}</span>
                </span>
                <Badge tone={groupBadge(o).tone}>{groupBadge(o).label}</Badge>
                <Icon name="chevron" size={18} />
              </Link>
            ))
          )}
        </Card>

        <Card title={draft ? "Latest draft" : "Latest work"} action={draft && <Badge icon="lock">Private preview</Badge>} id="draft">
          {draft ? (
            <>
              <p className="row">
                <span className="strong">{piece(draft.channel)}</span> <span className="muted">· {products(draft.products)}</span>
              </p>
              <PostPreview ch={draft.channel} title={draft.title} text={draft.text} destination={draft.destination} media={draft.media.slice(0, 1)} clamp={420} />
              <More href={`/work/${draft.id}`}>Inspect draft</More>
            </>
          ) : (
            <Empty title="No finished draft yet">
              {f.paused ? "Everything is paused." : d.opportunities.length ? "Overvoid writes one when an opportunity is strong enough and has a page on Legiit to send people to." : "A draft needs an opportunity with real evidence. The search is running."}
            </Empty>
          )}
        </Card>
      </div>

      <details className="fold tech" id="technical" open={!!one(q.chart)}>
        <summary>Technical details</summary>
        <div className="stack">
          <section className="card metrics" aria-label={`Discovery figures, ${label}`}>
            <Metric href="/opportunities" icon="target" tone="good" label="Opportunities" value={n(fig.opportunities)} sub={fig.opportunities ? `${count(fig.buyers, "buyer request")}${fig.pages ? ` · ${count(fig.pages, "page update")}` : ""}` : "None in this period"} />
            <Metric href="/opportunities?view=sources" icon="search" tone="idle" label="Source reads" value={n(fig.reads)} sub="Pages and feeds read" />
            <Metric href="/opportunities?view=sources" icon="bulb" tone="idle" label="Findings" value={n(fig.findings)} sub="Before scoring" />
            <Metric href="/content" icon="lock" tone="idle" label="Private drafts" value={n(fig.drafts)} sub="Finished, never sendable" />
          </section>
          <Card title={fig.visits.value ? "Performance" : "Discovery activity"} action={<More href="/opportunities?view=sources">View sources</More>} pad={false} id="chart">
            <div style={{ padding: "0 22px" }}>
              <Tabs label="What the chart shows" current={d.tab} items={tabs.map((k) => ({ id: k, label: CHART[k]!.label, count: totals[k], href: href({ chart: k }) }))} />
            </div>
            <div className="card-pad">
              {shareable ? (
                <LineChart points={chart.points} step={chart.step} zone={zone} unit={CHART[d.tab]!.unit} title={`${CHART[d.tab]!.line}, ${label}`} legend={<>{d.tab === "visits" ? "Visits each " + chart.step : `Cumulative ${CHART[d.tab]!.unit}`}{partial ? <> since records began on <At iso={started} now={now} zone={zone} exactly /></> : `, ${label}`}</>} />
              ) : (
                <Empty title={`No ${CHART[d.tab]!.unit} in this period`}>{f.paused ? "Everything is paused." : "The search continues. Choose a longer period to see earlier work."}</Empty>
              )}
            </div>
          </Card>
          <p className="row">
            <More href="/settings/diagnostics">Diagnostics</More>
            <More href="/opportunities?view=sources">Every source</More>
            <More href="/activity">Activity log</More>
            <More href="/spending">Spending</More>
          </p>
        </div>
      </details>
    </div>
  );
}
