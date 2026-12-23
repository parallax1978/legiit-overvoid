import Link from "next/link";
import { context, frame, integrationsNow, one, read, type Query } from "../_lib/data";
import { channel, FRESHNESS, piece, products } from "../_lib/words";
import { figures, opportunityList, PERIODS, periodOf, series, startOf, type SeriesKey } from "../../web/dashboard/overview";
import { activity, learning, previews } from "../../web/dashboard/read";
import { publishingAccounts } from "../../web/dashboard/integrations";
import { attention, incidentNeed, problemNeed, type Need } from "../_ui/attention";
import { NeedRow } from "../_ui/needs";
import { LineChart } from "../_ui/chart";
import { OldLinks, Pick } from "../_ui/client";
import { PostPreview } from "../_ui/content";
import { money } from "../_ui/format";
import { Icon, type IconName } from "../_ui/icons";
import { At, Badge, Card, count, Empty, More, Tabs } from "../_ui/kit";

export const metadata = { title: "Overview" };

const CHART: Record<string, { key: SeriesKey; label: string; unit: string; line: string }> = {
  visits: { key: "visits", label: "Site visits", unit: "visits", line: "Visits to Legiit from every source" },
  reads: { key: "reads", label: "Source reads", unit: "reads", line: "Pages and feeds read" },
  findings: { key: "findings", label: "Findings", unit: "findings", line: "Findings" },
  opportunities: { key: "opportunities", label: "Opportunities", unit: "opportunities", line: "New opportunities" },
};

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

/** Overview: is it working, what did it find, make and send, what did it cost, and does anything need a person. */
export default async function Overview({ searchParams }: { searchParams: Query }) {
  const q = await searchParams;
  const { now, zone } = await context();
  const period = periodOf(one(q.period));
  const { views } = await integrationsNow();
  const f = await frame();
  const d = await read(async (c, { s }) => {
    const fig = await figures(c, now, period);
    const wanted = one(q.chart);
    const tab = wanted && CHART[wanted] && (wanted !== "visits" || fig.visits.value !== null) ? wanted : fig.visits.value ? "visits" : "findings";
    return {
      fig,
      tab,
      chart: await series(c, now, period, CHART[tab]!.key, { cumulative: tab !== "visits" }),
      needs: await attention(c, s, now, views),
      opportunities: (await opportunityList(c, "open", 6)).rows.filter((o) => o.workKind !== "modify_published").slice(0, 4),
      drafts: (await previews(c, 4)).filter((p) => p.ready),
      activity: await activity(c, now),
      lessons: (await learning(c)).lessons.filter((l) => l.status === "active").slice(0, 3),
    };
  });
  const { fig, chart, needs } = d;
  const href = (o: Record<string, string>) => `/?${new URLSearchParams({ period, chart: d.tab, ...o })}`;
  const tabs = ["visits", "reads", "findings", "opportunities"].filter((k) => k !== "visits" || fig.visits.value !== null);
  const totals: Record<string, number> = { visits: fig.visits.value ?? 0, reads: fig.reads, findings: fig.findings, opportunities: fig.opportunities };
  const list: Need[] = [
    ...needs.incidents.map(incidentNeed),
    ...(needs.decisions.length ? [{ id: "decisions", icon: "inbox" as const, tone: "warn" as const, title: `${count(needs.decisions.length, "decision")} waiting`, text: needs.decisions[0]!.title, link: { href: "/attention", label: "Review now" } }] : []),
    ...(needs.proposals.length ? [{ id: "values", icon: "wallet" as const, tone: "warn" as const, title: `${count(needs.proposals.length, "ad proposal")} missing details`, text: "It cannot be approved before they are filled in.", link: { href: "/attention#values", label: "Fill in the details" } }] : []),
    ...needs.problems.map(problemNeed),
    ...needs.setup,
  ];
  const draft = d.drafts[0];
  const delivered = d.activity.delivered.slice(0, 4);
  const cost = fig.charged ?? null;
  const shareable = chart.points.some((p) => p.value);
  const started = chart.points.find((p) => p.value !== null)?.at;
  const partial = started && new Date(started).getTime() - startOf(period, now).getTime() > 2 * 3_600_000 && d.tab !== "visits";
  return (
    <div className="page">
      <OldLinks />
      <div className="page-head">
        <h1>Marketing overview</h1>
        <Pick label="Period" value={period} options={Object.entries(PERIODS).map(([value, p]) => ({ value, label: p.label, href: `/?${new URLSearchParams({ period: value, chart: d.tab })}` }))} />
      </div>
      <p className="states phone-only" aria-label="Operating state">
        {[f.discovery, f.publishing].map((x) => (
          <Link key={x.label} className="state" href={x.href} prefetch={false}>
            <span className={`dot dot-${x.tone}`} /> {x.label}
          </Link>
        ))}
      </p>

      <section className="card metrics" aria-label={`Headline figures, ${PERIODS[period].label.toLowerCase()}`}>
        <Metric href={fig.visits.value === null ? "/accounts?show=tracking" : `/results?period=${period}`} icon="bars" tone="brand" label="Site visits" value={fig.visits.value === null ? "—" : fig.visits.value.toLocaleString("en-US")} sub={fig.visits.value === null ? fig.visits.why! : `${fig.visits.qualified!.toLocaleString("en-US")} qualified`} />
        <Metric href="/opportunities" icon="target" tone="good" label="Opportunities" value={fig.opportunities.toLocaleString("en-US")} sub={fig.opportunities ? `${count(fig.buyers, "buyer request")}${fig.pages ? ` · ${count(fig.pages, "page update")}` : ""}` : count(fig.findings, "finding")} />
        <Metric href={fig.verified ? "/activity?view=delivered" : "/content"} icon="done" tone="good" label="Verified deliveries" value={fig.verified.toLocaleString("en-US")} sub={count(fig.drafts, "private draft")} />
        <Metric href="/spending" icon="wallet" tone="warn" label="Operating costs" value={cost === null ? "Pending" : money(cost)} sub={fig.estimate === null ? (cost === null ? "No provider report yet" : "Reported by providers") : `AI estimate · ${money(fig.estimate)}`} />
      </section>

      <div className="grid grid-wide">
        <Card title={fig.visits.value ? "Performance" : "Discovery activity"} action={<More href="/opportunities?view=sources">View sources</More>} pad={false} id="chart">
          <div style={{ padding: "0 22px" }}>
            <Tabs label="What the chart shows" current={d.tab} items={tabs.map((k) => ({ id: k, label: CHART[k]!.label, count: totals[k], href: href({ chart: k }) }))} />
          </div>
          <div className="card-pad">
            {shareable ? (
              <>
                <LineChart points={chart.points} step={chart.step} zone={zone} unit={CHART[d.tab]!.unit} title={`${CHART[d.tab]!.line}, ${PERIODS[period].label.toLowerCase()}`} legend={<>{d.tab === "visits" ? "Visits each " + chart.step : `Cumulative ${CHART[d.tab]!.unit}`}{partial ? <> since records began on <At iso={started} now={now} zone={zone} exactly /></> : `, ${PERIODS[period].label.toLowerCase()}`}</>} />
              </>
            ) : (
              <Empty title={`No ${CHART[d.tab]!.unit} in this period`}>{f.paused ? "Everything is paused." : "The search continues. Choose a longer period to see earlier work."}</Empty>
            )}
          </div>
        </Card>

        <Card title="Needs attention" action={list.length > 0 && <Badge tone="warn">{f.attention}</Badge>} pad={false} id="needs" foot={!needs.decisions.length && <span className="row good"><Icon name="done" size={18} /> <span className="muted">No approvals waiting</span></span>}>
          {list.length ? list.slice(0, 4).map((n) => <NeedRow key={n.id} n={n} />) : <Empty title="Nothing needs you">Overvoid keeps working by itself.</Empty>}
          {list.length > 4 && (
            <div className="card-foot">
              <More href="/attention">See all {f.attention}</More>
            </div>
          )}
        </Card>
      </div>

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
                {o.freshness && FRESHNESS[o.freshness] && <Badge tone={FRESHNESS[o.freshness]!.tone}>{FRESHNESS[o.freshness]!.label}</Badge>}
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
          ) : delivered[0] ? (
            <Delivered d={delivered[0]} now={now} zone={zone} />
          ) : (
            <Empty title="No finished draft yet">
              {f.paused ? "Everything is paused." : d.opportunities.length ? "Overvoid writes one when an opportunity is strong enough and has a page on Legiit to send people to." : "A draft needs an opportunity with real evidence. The search is running."}
            </Empty>
          )}
        </Card>
      </div>

      <div className="grid grid-3">
        <Card title="Activity" action={<More href="/activity">View all</More>} id="latest">
          {delivered.length + d.activity.upcoming.length === 0 ? (
            <p className="muted">Nothing has been sent yet, and nothing is scheduled.{publishingAccounts(views).allowed ? "" : " Publishing is off until you allow an account."}</p>
          ) : (
            <ul className="timeline">
              {d.activity.upcoming.slice(0, 2).map((u) => (
                <li key={u.id} className="t-brand">
                  <span className="strong">{u.angle ?? channel(u.channel)}</span>
                  <br />
                  <span className="muted small">
                    {channel(u.channel)} · {u.at ? <At iso={u.at} now={now} zone={zone} /> : "when its checks pass"}
                  </span>
                </li>
              ))}
              {delivered.map((x) => (
                <li key={x.id} className="t-good">
                  <span className="strong">{x.angle ?? channel(x.channel)}</span>
                  <br />
                  <span className="muted small">
                    {channel(x.channel)} · confirmed <At iso={x.verifiedAt} now={now} zone={zone} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="What it learned" action={<More href="/learning">View all</More>} id="lessons">
          {d.lessons.length ? (
            <ul className="stack-sm">
              {d.lessons.map((l) => (
                <li key={l.id}>
                  <span className="strong">{l.statement}</span>
                  <br />
                  <span className="muted small">Used {count(l.applied, "time")}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No lessons yet. Overvoid learns only from verified real results, and nothing has gone out.</p>
          )}
        </Card>
        <Card title="Advertising" action={<More href="/spending">View spending</More>} id="ads">
          {fig.adSpend.length ? (
            fig.adSpend.map((x) => (
              <p key={x.currency}>
                <span className="metric-value">{money(x.minor, x.currency)}</span>
                <br />
                <span className="muted">reported by the ad platforms, {PERIODS[period].label.toLowerCase()}</span>
              </p>
            ))
          ) : (
            <p className="muted">{f.runningAds ? `${count(f.runningAds, "approved ad")} running. The platform has not reported any spend for this period.` : "No ads are running. Every campaign needs your approval of its exact spend."}</p>
          )}
        </Card>
      </div>
    </div>
  );
}

function Delivered({ d, now, zone }: { d: Awaited<ReturnType<typeof activity>>["delivered"][number]; now: Date; zone: string }) {
  return (
    <>
      <p className="strong">{d.angle ?? channel(d.channel)}</p>
      <p className="muted">
        {channel(d.channel)}
        {d.account ? ` · ${d.account}` : ""} · confirmed <At iso={d.verifiedAt} now={now} zone={zone} />
      </p>
      {d.workOrderId && <More href={`/work/${d.workOrderId}`}>Inspect this work</More>}
    </>
  );
}
