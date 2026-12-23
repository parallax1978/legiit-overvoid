import Link from "next/link";
import { can, context, integrationsNow, one, read, type Query } from "../../_lib/data";
import { channel, product } from "../../_lib/words";
import { visitOutageAction } from "../../actions";
import { PERIODS, periodOf, series, startOf, trackingOn } from "../../../web/dashboard/overview";
import { readiness } from "../../../web/dashboard/integrations";
import { traffic } from "../../../web/dashboard/traffic";
import { visitOutages } from "../../../web/dashboard/read";
import { periodSummary } from "../../../engine/pipeline/reports";
import { LineChart } from "../../_ui/chart";
import { Form, OpenTarget, Pick, Submit } from "../../_ui/client";
import { DESTINATION_LABEL, measured, money, pct1, perVisit, type Measured } from "../../_ui/format";
import { At, Card, count, Empty, Fold, More, PageHead, Tabs } from "../../_ui/kit";

export const metadata = { title: "Results" };

type Funnel = { eligible: number; measurable: number; qualified: number; coverage: Measured; qualifiedVisitRate: Measured };
type Split = { new: number; returning: number; unknown: number; qualified: number; filtered: number };
type Visits = { status: string; reason?: string; byDestination?: Record<string, Split | { unmeasured: string }>; funnel?: { overall: Funnel; byDestination: Record<string, Funnel> } };
type Paid = { managedCampaignId: string; platform: string; externalCampaignId: string; currency: string | null; spendMinor: number | null; sessions: { qualified: number }; costPerQualifiedVisit: Measured; fullyLoaded: { costPerQualifiedVisit: Measured; included: Array<{ category: string; amountMinor: number | null; basis: string; detail: string }> } };
const SOURCE: Record<string, string> = { tag: "Legiit's tracking tag", "ga4.sessions.read": "Google Analytics", "clicky.visitors.read": "Clicky" };
const RANK = ["marketplace", "command_center"];

function Change({ now, before, label }: { now: number; before: number | null; label: string }) {
  if (before === null) return <>No earlier period to compare</>;
  if (before === 0) return <>{now === 0 ? "None before either" : `None in the ${label} before`}</>;
  const d = (now - before) / before;
  return <>{Math.abs(d) < 0.005 ? `Level with the ${label} before` : `${d > 0 ? "Up" : "Down"} ${Math.round(Math.abs(d) * 100)}% on the ${label} before`}</>;
}

function Bars({ rows, none }: { rows: Array<{ id: string; label: string; n: number; q: number }>; none: string }) {
  if (!rows.length) return <p className="muted">{none}</p>;
  const top = Math.max(...rows.map((r) => r.n), 1);
  return (
    <ul className="hbars">
      {rows.map((r) => (
        <li key={r.id} className="hbar">
          <div>
            <span>{r.label}</span>
            <span className="num">
              <strong>{r.n.toLocaleString("en-US")}</strong> <span className="muted small">{r.q.toLocaleString("en-US")} qualified</span>
            </span>
          </div>
          <div className="hbar-track">
            <div className="hbar-fill" style={{ width: `${(r.n / top) * 100}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Traffic first: all visits to Legiit, and apart from them the visits Overvoid's own work brought. */
export default async function Results({ searchParams }: { searchParams: Query }) {
  const q = await searchParams;
  const { s, now, zone } = await context();
  const { views } = await integrationsNow();
  const period = periodOf(one(q.period) ?? "7d");
  const len = { "24h": "24 hours", "7d": "7 days", "30d": "30 days" }[period];
  const d = await read(async (c) => {
    const on = await trackingOn(c);
    const tab = one(q.chart) === "deliveries" || !on ? "deliveries" : "visits";
    return { on, tab, t: on ? await traffic(c, now, period) : null, chart: await series(c, now, period, tab as "visits" | "deliveries"), r: await periodSummary(c, startOf(period, now), now), outages: await visitOutages(c) };
  });
  const v = d.r.visits as unknown as Visits;
  const paid = ((d.r.paid as { campaigns?: Paid[] }).campaigns ?? []) as Paid[];
  const ready = readiness(views).find((x) => x.id === "tracking");
  const products = d.t ? [...d.t.products].sort((a, b) => (RANK.includes(a.k) ? 0 : a.k === "legiit_leads" ? 2 : 1) - (RANK.includes(b.k) ? 0 : b.k === "legiit_leads" ? 2 : 1) || b.n - a.n) : [];
  const href = (x: { period?: string; chart?: string }) => `/results?period=${x.period ?? period}&chart=${x.chart ?? d.tab}`;
  const aware = d.r.awareness;
  return (
    <div className="page">
      <OpenTarget />
      <PageHead title="Results" action={<Pick label="Period" value={period} options={Object.entries(PERIODS).map(([k, p]) => ({ value: k, label: p.label, href: href({ period: k }) }))} />}>
        Traffic first, then what brought it.
      </PageHead>

      {!d.on && (
        <Card id="untracked" title="Traffic is not being measured yet">
          <p>Visits read as unknown, not as zero. Overvoid needs one connection that can see visits to Legiit: Google Analytics, Clicky or Legiit&apos;s own tracking tag. Everything else keeps working without it.</p>
          <p className="row">
            <Link className="btn btn-primary" href="/accounts?show=tracking" prefetch={false}>
              Set up tracking
            </Link>
            {ready?.actions?.slice(0, 2).map((a) => (
              <Link key={a.href} className="btn" href={a.href} prefetch={false}>
                {a.label}
              </Link>
            ))}
          </p>
        </Card>
      )}

      <dl className="metrics card">
        <div className="metric">
          <dt className="metric-label">Site visits, all sources</dt>
          <dd className="metric-value">{d.t ? d.t.now.visits.toLocaleString("en-US") : "—"}</dd>
          <dd className="metric-sub">{d.t ? <Change now={d.t.now.visits} before={d.t.previous?.visits ?? null} label={len} /> : "Not measured"}</dd>
        </div>
        <div className="metric">
          <dt className="metric-label">Qualified visits, all sources</dt>
          <dd className="metric-value">{d.t ? d.t.now.qualified.toLocaleString("en-US") : "—"}</dd>
          <dd className="metric-sub">{d.t ? (v.funnel ? `${measured(v.funnel.overall.qualifiedVisitRate, pct1)} of measurable visits` : "") : "Not measured"}</dd>
        </div>
        <div className="metric">
          <dt className="metric-label">Visits from Overvoid&apos;s work</dt>
          <dd className="metric-value">{d.t ? d.t.now.ours.toLocaleString("en-US") : "—"}</dd>
          <dd className="metric-sub">{d.t ? `${d.t.now.ours_qualified.toLocaleString("en-US")} qualified` : "Not measured"}</dd>
        </div>
        <div className="metric">
          <dt className="metric-label">Verified deliveries</dt>
          <dd className="metric-value">{d.r.delivered.count.toLocaleString("en-US")}</dd>
          <dd className="metric-sub">
            <Link href={`/activity?view=delivered&days=${period === "30d" ? 30 : 7}`} prefetch={false}>
              See each one
            </Link>
          </dd>
        </div>
      </dl>

      <Card id="over-time" title={d.on ? "Over time" : "Deliveries over time"}>
        {d.on && (
          <Tabs
            label="What to chart"
            current={d.tab}
            items={[
              { id: "visits", label: "Site visits", count: d.t!.now.visits, href: href({ chart: "visits" }) },
              { id: "deliveries", label: "Deliveries", count: d.r.delivered.count, href: href({ chart: "deliveries" }) },
            ]}
          />
        )}
        {d.chart.total === 0 ? (
          <Empty title={d.tab === "visits" ? `No visits were recorded in the last ${len}` : `Nothing was delivered in the last ${len}`}>{d.tab === "visits" ? "Tracking is on. Visits appear as soon as they are counted." : "Deliveries appear once an account is allowed and work goes out."}</Empty>
        ) : (
          <LineChart
            points={d.chart.points}
            step={d.chart.step}
            zone={zone}
            unit={d.tab === "visits" ? "visits" : "deliveries"}
            title={`${d.tab === "visits" ? "Visits to Legiit from every source" : "Verified deliveries"} each ${d.chart.step}, last ${len}`}
            legend={`${d.tab === "visits" ? "Visits to Legiit from every source, not only from Overvoid" : "Verified deliveries"}, each ${d.chart.step}${d.chart.step === "day" ? " (UTC)" : ""}`}
          />
        )}
      </Card>

      {d.t && (
        <div className="grid grid-2">
          <Card id="products" title="Overvoid's visits by product">
            <Bars rows={products.map((r) => ({ id: r.k, label: product(r.k), n: r.n, q: r.q }))} none={`No visit came through a link Overvoid placed in the last ${len}.`} />
          </Card>
          <Card id="channels" title="Overvoid's visits by channel">
            <Bars rows={d.t.channels.map((r) => ({ id: r.k, label: channel(r.k), n: r.n, q: r.q }))} none={`No visit came through a link Overvoid placed in the last ${len}.`} />
          </Card>
        </div>
      )}
      {d.t && d.t.work.length > 0 && (
        <Card id="campaigns" title="Work that brought visits" pad={false}>
          <ul>
            {d.t.work.map((w) => (
              <li key={w.id}>
                <Link className="item-row" href={`/work/${w.id}`} prefetch={false}>
                  <span className="grow">
                    <span className="item-title clamp-2">{w.angle}</span>
                    <br />
                    <span className="small muted">{channel(w.channel)}</span>
                  </span>
                  <span className="num" style={{ textAlign: "right" }}>
                    <strong>{count(w.n, "visit")}</strong>
                    <br />
                    <span className="small muted">{w.q} qualified</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {d.on && (
        <Card id="results" title="Where visitors went" pad={false}>
          {v.status !== "measured" || !v.byDestination ? (
            <p className="card-pad muted">Visits: unknown. {v.reason}</p>
          ) : (
            <>
              <div className="table-wrap">
                <table className="cards">
                  <caption className="visually-hidden">Visits by destination and visitor</caption>
                  <thead>
                    <tr>
                      <th scope="col">Destination</th>
                      <th scope="col" className="num">New</th>
                      <th scope="col" className="num">Returning</th>
                      <th scope="col" className="num">Unknown</th>
                      <th scope="col" className="num">Qualified</th>
                      <th scope="col" className="num">Qualified rate</th>
                      <th scope="col" className="num">Could be measured</th>
                      <th scope="col" className="num">Bots and staff, left out</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(v.byDestination).map(([g, b]) =>
                      "unmeasured" in b ? (
                        <tr key={g}>
                          <th scope="row">{DESTINATION_LABEL[g] ?? g}</th>
                          <td colSpan={7} className="muted">
                            Unknown: {b.unmeasured}
                          </td>
                        </tr>
                      ) : (
                        <tr key={g}>
                          <th scope="row">{DESTINATION_LABEL[g] ?? g}</th>
                          <td data-label="New" className="num">{b.new}</td>
                          <td data-label="Returning" className="num">{b.returning}</td>
                          <td data-label="Unknown" className="num">{b.unknown}</td>
                          <td data-label="Qualified" className="num">{b.qualified}</td>
                          <td data-label="Qualified rate" className="num">{measured(v.funnel?.byDestination[g]?.qualifiedVisitRate, pct1)}</td>
                          <td data-label="Could be measured" className="num">{measured(v.funnel?.byDestination[g]?.coverage, pct1)}</td>
                          <td data-label="Bots and staff, left out" className="num">{b.filtered}</td>
                        </tr>
                      ),
                    )}
                  </tbody>
                </table>
              </div>
              {v.funnel && (
                <p className="card-foot small muted">
                  In all, {measured(v.funnel.overall.qualifiedVisitRate, pct1)} of measurable visits were qualified ({v.funnel.overall.qualified} of {v.funnel.overall.measurable}), and {measured(v.funnel.overall.coverage, pct1)} of visits could be measured ({v.funnel.overall.measurable} of {v.funnel.overall.eligible}). New or returning is read from each visit itself, never from the campaign that brought it.
                </p>
              )}
            </>
          )}
        </Card>
      )}

      <div className="grid grid-2">
        <Card id="awareness" title="Mentions without a link">
          <p className="big num">{aware.verifiedMentions.toLocaleString("en-US")}</p>
          <p className="muted">Confirmed mentions of Legiit in the last {len}. They raise awareness and are never counted as visits.</p>
          {aware.verifiedMentions > 0 && (
            <p className="small">
              By language or country:{" "}
              {Object.entries(aware.byLocale)
                .map(([l, n]) => `${l === "unknown" ? "not localized" : l} ${n}`)
                .join(", ")}
            </p>
          )}
        </Card>
        <Card id="paid" title="Paid campaigns, to date" action={<More href="/spending#running">Spending</More>}>
          {paid.length === 0 ? (
            <p className="muted">No ads have run. Every campaign needs your approval of its exact spend first.</p>
          ) : (
            <ul className="stack">
              {paid.map((p) => (
                <li key={p.managedCampaignId} className="stack-sm">
                  <p className="strong">
                    {channel(p.platform)} <span className="muted small">{p.externalCampaignId}</span>
                  </p>
                  <dl className="facts">
                    <div>
                      <dt>Spend, as the platform reports</dt>
                      <dd>{money(p.spendMinor, p.currency ?? "USD")}</dd>
                    </div>
                    <div>
                      <dt>Qualified visits</dt>
                      <dd>{p.sessions.qualified}</dd>
                    </div>
                    <div>
                      <dt>Cost of each</dt>
                      <dd>{measured(p.costPerQualifiedVisit, perVisit(p.currency))}</dd>
                    </div>
                    <div>
                      <dt>With every other cost</dt>
                      <dd>{measured(p.fullyLoaded.costPerQualifiedVisit, perVisit(p.currency))}</dd>
                    </div>
                  </dl>
                  <Fold summary="What is included">
                    <ul className="bullets small">
                      {p.fullyLoaded.included.map((l) => (
                        <li key={l.category}>
                          {l.category}: {money(l.amountMinor, l.category === "media" ? (p.currency ?? "USD") : "USD")} ({l.basis.replace("_", " ")}; {l.detail})
                        </li>
                      ))}
                    </ul>
                  </Fold>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {d.r.excludedOutcomes.count > 0 && <p className="muted small">{count(d.r.excludedOutcomes.count, "seller registration or unclear registration", "seller registrations or unclear registrations")} left out. They earn no credit.</p>}

      <Card id="outages" title="Times tracking was broken">
        <p className="muted">Overvoid never guesses an outage from low numbers. If a tracking source stopped for a while, record it: that time then reads as unknown and is left out of learning and costs.</p>
        {d.outages.recent.length > 0 && (
          <ul className="items stack-sm">
            {d.outages.recent.map((o) => (
              <li key={`${o.source}${o.site}${o.from}${o.to}`} className="item">
                <strong>{SOURCE[o.source] ?? o.source}</strong> on {o.site ?? "every site"}, <At iso={o.from} now={now} zone="UTC" exactly /> to <At iso={o.to} now={now} zone="UTC" exactly />
                <br />
                <span className="muted small">
                  {o.reason} · recorded <At iso={o.at} now={now} zone={zone} />
                </span>
              </li>
            ))}
          </ul>
        )}
        {can(s, "operator") ? (
          <Fold summary="Record an outage">
            <Form action={visitOutageAction} label="Record an outage">
              <input type="hidden" name="returnTo" value={`/results?period=${period}`} />
              <div className="form-row">
                <label className="field">
                  <span className="label">Source</span>
                  <select name="source" required defaultValue="tag">
                    {d.outages.sources.map((x) => (
                      <option key={x} value={x}>
                        {SOURCE[x] ?? x}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span className="label">Site</span>
                  <input name="site" placeholder="legiit.com" />
                  <span className="hint">Leave empty for every site</span>
                </label>
              </div>
              <div className="form-row">
                <label className="field">
                  <span className="label">From (UTC)</span>
                  <input name="from" type="datetime-local" required />
                </label>
                <label className="field">
                  <span className="label">To (UTC)</span>
                  <input name="to" type="datetime-local" required />
                </label>
              </div>
              <label className="field">
                <span className="label">Reason</span>
                <input name="reason" required minLength={3} maxLength={300} />
              </label>
              <Submit>Record outage</Submit>
            </Form>
          </Fold>
        ) : (
          d.outages.recent.length === 0 && <p>None recorded.</p>
        )}
      </Card>
    </div>
  );
}
