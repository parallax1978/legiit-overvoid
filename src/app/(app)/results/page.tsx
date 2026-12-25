import { Fragment, type ReactNode } from "react";
import Link from "next/link";
import { can, context, integrationsNow, one, read, type Query } from "../../_lib/data";
import { channel, product } from "../../_lib/words";
import { visitOutageAction } from "../../actions";
import { PERIODS, periodOf, series, trackingOn, VISIT_SOURCE_NAMES } from "../../../web/dashboard/overview";
import { readiness } from "../../../web/dashboard/integrations";
import { trafficSplit, type GoalLine } from "../../../web/dashboard/traffic";
import { visitOutages } from "../../../web/dashboard/read";
import { matomoGaps } from "../../../measurement/matomo-gaps";
import { periodSummary } from "../../../engine/pipeline/reports";
import { LineChart } from "../../_ui/chart";
import { Form, OpenTarget, Pick, Submit } from "../../_ui/client";
import { DESTINATION_LABEL, measured, money, pct1, perVisit, type Measured } from "../../_ui/format";
import { At, Card, count, Empty, Fold, More, PageHead } from "../../_ui/kit";

export const metadata = { title: "Results" };

type Paid = { managedCampaignId: string; platform: string; externalCampaignId: string; currency: string | null; spendMinor: number | null; sessions: { qualified: number }; costPerQualifiedVisit: Measured; fullyLoaded: { costPerQualifiedVisit: Measured; included: Array<{ category: string; amountMinor: number | null; basis: string; detail: string }> } };
const SOURCE: Record<string, string> = VISIT_SOURCE_NAMES;
const RANK = ["marketplace", "command_center"];
const n = (x: number) => x.toLocaleString("en-US");
const stop = (x: string) => (/[.!?]$/.test(x) ? x : `${x}.`);
const sentence = (x: string) => stop(`${x.charAt(0).toUpperCase()}${x.slice(1)}`);

/** An amount in the currency Matomo reports it in; the bare number where the currency is not one the browser knows. */
function amount(v: number | null, currency: string | null): string {
  if (v === null) return "Not known";
  if (currency && /^[A-Za-z]{3}$/.test(currency)) {
    try {
      return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(v);
    } catch {
      // not a currency code this runtime formats
    }
  }
  return `${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}${currency ? ` ${currency}` : ""}`;
}

function Change({ now, before, label }: { now: number; before: number | null; label: string }) {
  if (before === null) return <>No earlier period to compare</>;
  if (before === 0) return <>{now === 0 ? "None before either" : `None in the ${label} before`}</>;
  const d = (now - before) / before;
  return <>{Math.abs(d) < 0.005 ? `Level with the ${label} before` : `${d > 0 ? "Up" : "Down"} ${Math.round(Math.abs(d) * 100)}% on the ${label} before`}</>;
}

/** Unknown is said as unknown, with the reason, and never drawn as a zero. */
function NotKnown({ children }: { children: ReactNode }) {
  return (
    <p className="notice notice-warn">
      <strong>Not known.</strong> {children}
    </p>
  );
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
              <strong>{n(r.n)}</strong> <span className="muted small">{n(r.q)} qualified</span>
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

/** Goals other than orders, each on its own line: one visit can reach several, so they are never added together. */
function Goals({ goals, currency }: { goals: GoalLine[]; currency: string | null }) {
  const rest = goals.filter((g) => !g.ecommerce);
  if (!rest.length) return null;
  return (
    <ul className="bullets small">
      {rest.map((g) => (
        <li key={g.goal}>
          {g.name}: <strong className="num">{n(g.conversions)}</strong>
          {g.revenue ? ` (${amount(g.revenue, g.currency ?? currency)})` : ""}
        </li>
      ))}
    </ul>
  );
}

/**
 * Four things, kept apart and in this order: the traffic Legiit has anyway, the visits Overvoid's own links brought,
 * what came of each, and what is not known. Existing business activity is never shown as Overvoid's.
 */
export default async function Results({ searchParams }: { searchParams: Query }) {
  const q = await searchParams;
  const { s, now, zone } = await context();
  const { views } = await integrationsNow();
  const period = periodOf(one(q.period) ?? "7d");
  const len = { "24h": "24 hours", "7d": "7 days", "30d": "30 days" }[period];
  const d = await read(async (c) => {
    const on = await trackingOn(c);
    const sp = await trafficSplit(c, now, period);
    return {
      on, sp,
      // Mentions and paid campaigns over the same period as the visits above them.
      r: await periodSummary(c, new Date(sp.period.after), now),
      // A period of exact hours is charted by the hour or the day it was read in; whole days come with the split.
      timed: sp.period.byDay ? null : { visits: on && sp.site.visits !== null ? await series(c, now, period, "visits") : null, deliveries: await series(c, now, period, "deliveries") },
      outages: await visitOutages(c),
      gaps: await matomoGaps(c),
    };
  });
  const { sp } = d;
  const paid = ((d.r.paid as { campaigns?: Paid[] }).campaigns ?? []) as Paid[];
  const ready = readiness(views).find((x) => x.id === "tracking");
  const products = [...sp.overvoid.products].sort((a, b) => (RANK.includes(a.product) ? 0 : a.product === "legiit_leads" ? 2 : 1) - (RANK.includes(b.product) ? 0 : b.product === "legiit_leads" ? 2 : 1) || b.visits - a.visits);
  const aware = d.r.awareness;
  const conv = sp.conversions;
  const cur = conv.currency;
  const knownKind = sp.site.visits !== null && (sp.site.fresh ?? 0) + (sp.site.returning ?? 0) > 0;
  const ourKind = sp.overvoid.visits !== null && (sp.overvoid.fresh ?? 0) + (sp.overvoid.returning ?? 0) > 0;
  const at = (day: string) => `${day}T00:00:00.000Z`;
  const sitePoints = sp.days ? sp.days.map((x) => ({ at: at(x.day), value: x.site })) : (d.timed?.visits?.points ?? []);
  const ourPoints = sp.days && sp.overvoid.visits ? sp.days.map((x) => ({ at: at(x.day), value: x.overvoid })) : [];
  const outPoints = sp.days ? sp.days.map((x) => ({ at: at(x.day), value: x.delivered })) : (d.timed?.deliveries.points ?? []);
  const outTotal = sp.days ? sp.days.reduce((a, x) => a + x.delivered, 0) : (d.timed?.deliveries.total ?? 0);
  const step = sp.days ? "day" : (d.timed?.deliveries.step ?? "day");
  // The period in words, the same for every figure on the screen.
  const during = sp.period.byDay ? (period === "24h" ? "yesterday and today so far" : `in the last ${sp.period.days.length} days, today included`) : `in the last ${len}`;
  const inZone = step === "day" ? (sp.period.byDay ? ` in the site's time zone (${sp.period.zone})` : " (UTC)") : "";
  const judged = sp.site.destinations.some((x) => x.visits > 0 || x.filtered > 0);
  const uncredited = conv.overvoid.orders !== null && conv.overvoid.marked.orders !== null ? conv.overvoid.marked.orders - conv.overvoid.orders : 0;
  return (
    <div className="page">
      <OpenTarget />
      <PageHead title="Results" action={<Pick label="Period" value={period} options={Object.entries(PERIODS).map(([k, p]) => ({ value: k, label: p.label, href: `/results?period=${k}` }))} />}>
        What Legiit gets anyway, what Overvoid brought, what came of it, and what is not known.
      </PageHead>
      <p className="muted small" id="period">
        <strong>{sp.period.label}.</strong> {sp.period.note ?? "Every figure covers exactly this time, up to now."}
      </p>

      {!d.on && (
        <Card id="untracked" title="Traffic is not being measured yet">
          <p>Visits read as unknown, not as zero. Overvoid needs one connection that can see visits to Legiit: the Matomo Legiit already runs, Google Analytics, Clicky or Legiit&apos;s own tracking tag. Everything else keeps working without it.</p>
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
          <dt className="metric-label">
            <a href="#site">All visits to Legiit</a>
          </dt>
          <dd className="metric-value">{sp.site.visits === null ? "—" : n(sp.site.visits)}</dd>
          <dd className="metric-sub">{sp.site.visits === null ? "Not measured" : `Counted from ${sp.site.source ?? "the connected source"}`}</dd>
        </div>
        <div className="metric">
          <dt className="metric-label">
            <a href="#overvoid">Visits Overvoid brought</a>
          </dt>
          <dd className="metric-value">{sp.overvoid.visits === null ? "—" : n(sp.overvoid.visits)}</dd>
          <dd className="metric-sub">{sp.overvoid.visits === null ? "Not known" : sp.overvoid.visits === 0 ? (sp.overvoid.delivered === 0 ? "Nothing published yet" : "None in this period") : `${n(sp.overvoid.qualified ?? 0)} qualified`}</dd>
        </div>
        <div className="metric">
          <dt className="metric-label">
            <a href="#conversions">Orders from Overvoid&apos;s work</a>
          </dt>
          <dd className="metric-value">{conv.overvoid.orders === null ? "—" : n(conv.overvoid.orders)}</dd>
          <dd className="metric-sub">{conv.overvoid.orders === null ? "Not known" : `${amount(conv.overvoid.revenue, cur)} in revenue`}</dd>
        </div>
        <div className="metric">
          <dt className="metric-label">
            <a href="#unknown">Not known</a>
          </dt>
          <dd className="metric-value">{n(sp.unknown.length)}</dd>
          <dd className="metric-sub">{sp.unknown.length ? `${sp.unknown.length === 1 ? "measurement" : "measurements"}, with the reason` : "Nothing is missing"}</dd>
        </div>
      </dl>

      <Card id="site" title="1. All visits to Legiit">
        <div className="stack-sm">
          <p className="muted">Everyone who came to Legiit in this period, whatever brought them. This is the traffic Legiit already has. None of it is credited to Overvoid here.</p>
          {sp.site.visits === null ? (
            <NotKnown>{sp.site.why}</NotKnown>
          ) : (
            <>
              <dl className="facts">
                <div>
                  <dt>Visits</dt>
                  <dd className="num">{n(sp.site.visits)}</dd>
                </div>
                <div>
                  <dt>Qualified visits</dt>
                  <dd className="num">{sp.site.qualified === null ? "Not known" : sp.site.qualifiedOf !== null && sp.site.qualifiedOf < sp.site.visits ? `${n(sp.site.qualified)} of the ${n(sp.site.qualifiedOf)} that could be judged` : n(sp.site.qualified)}</dd>
                </div>
                <div>
                  <dt>New visitors</dt>
                  <dd className="num">{knownKind ? n(sp.site.fresh ?? 0) : "Not known"}</dd>
                </div>
                <div>
                  <dt>Returning visitors</dt>
                  <dd className="num">{knownKind ? n(sp.site.returning ?? 0) : "Not known"}</dd>
                </div>
              </dl>
              <p className="small muted">
                {sp.site.source ? `Counted from ${sp.site.source}. ` : ""}
                {sp.site.previous === null ? (
                  "The same length of time before was not measured throughout, so there is nothing fair to compare with."
                ) : sp.site.previous.days === null ? (
                  <Change now={sp.site.visits} before={sp.site.previous.visits} label={len} />
                ) : (
                  `The ${sp.site.previous.days} days before had ${count(sp.site.previous.visits, "visit")}. Those days are complete and today is not, so this period can still grow.`
                )}
              </p>
              {sp.site.qualifiedWhy && <p className="small muted">{sp.site.qualifiedWhy}</p>}
              {sitePoints.some((x) => x.value) && (
                <LineChart points={sitePoints} step={step} zone={zone} unit="visits" title={`Visits to Legiit from every source each ${step}, ${during}`} legend={`Visits to Legiit from every source, not only from Overvoid, each ${step}${inZone}. A gap is time that was not measured.`} />
              )}
            </>
          )}
          {sp.site.sources.length > 0 && (
            <div id="sources" className="stack-sm">
              <h3 className="sub">Each visit is counted once</h3>
              <ul className="bullets small">
                {sp.site.sources.map((x) => (
                  <li key={x.source}>
                    <strong>{x.name}</strong> reported {count(x.visits, "visit")}.{" "}
                    {x.counted === x.visits
                      ? x.visits === 1
                        ? "It is counted."
                        : "All of them are counted."
                      : x.counted === 0
                        ? "None is counted: another source is the counted one for the same site and days, so no visit is counted twice."
                        : `${n(x.counted)} ${x.counted === 1 ? "is" : "are"} counted. The rest fall on days when another source is the counted one for the same site, so no visit is counted twice.`}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {d.on && (
            <div id="results" className="stack-sm">
              <h3 className="sub">Where they went</h3>
              <dl className="terms">
                {sp.site.destinations.map((x) => (
                  <Fragment key={x.group}>
                    <dt>{DESTINATION_LABEL[x.group] ?? x.group}</dt>
                    <dd>{x.why === null ? count(x.visits, "visit") : x.visits > 0 ? `${count(x.visits, "visit")} counted. Part of this period is not known: ${stop(x.why)}` : `Not known: ${stop(x.why)}`}</dd>
                  </Fragment>
                ))}
              </dl>
              {judged && (
                <Fold summary="New, returning and qualified, by destination">
                  <div className="table-wrap inset">
                    <table className="cards">
                      <caption className="visually-hidden">Visits by destination and visitor</caption>
                      <thead>
                        <tr>
                          <th scope="col">Destination</th>
                          <th scope="col" className="num">New</th>
                          <th scope="col" className="num">Returning</th>
                          <th scope="col" className="num">Not known which</th>
                          <th scope="col" className="num">Qualified</th>
                          <th scope="col" className="num">Qualified rate</th>
                          <th scope="col" className="num">Could be judged</th>
                          <th scope="col" className="num">Bots and staff, left out</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sp.site.destinations.map((x) =>
                          x.visits === 0 && x.filtered === 0 && x.why !== null ? (
                            <tr key={x.group}>
                              <th scope="row">{DESTINATION_LABEL[x.group] ?? x.group}</th>
                              <td colSpan={7} className="muted">
                                Not known: {stop(x.why)}
                              </td>
                            </tr>
                          ) : (
                            <tr key={x.group}>
                              <th scope="row">{DESTINATION_LABEL[x.group] ?? x.group}</th>
                              <td data-label="New" className="num">{n(x.fresh)}</td>
                              <td data-label="Returning" className="num">{n(x.returning)}</td>
                              <td data-label="Not known which" className="num">{n(x.visits - x.fresh - x.returning)}</td>
                              <td data-label="Qualified" className="num">{x.measurable > 0 ? n(x.qualified) : "Not known"}</td>
                              <td data-label="Qualified rate" className="num">{x.measurable > 0 ? pct1(x.qualified / x.measurable) : "Not known"}</td>
                              <td data-label="Could be judged" className="num">{x.visits > 0 ? pct1(x.measurable / x.visits) : "Not known"}</td>
                              <td data-label="Bots and staff, left out" className="num">{n(x.filtered)}</td>
                            </tr>
                          ),
                        )}
                      </tbody>
                    </table>
                  </div>
                  <p className="small muted">
                    A visit can be judged when its source reported how long it lasted or how many pages it viewed. The qualified rate is out of those visits only. New or returning is read from each visit itself, never from the campaign that brought it.
                  </p>
                </Fold>
              )}
            </div>
          )}
        </div>
      </Card>

      <Card id="overvoid" title="2. Visits Overvoid brought">
        <div className="stack-sm">
          <p className="muted">Only visits that arrived through a link Overvoid placed. Every such link carries its own marker, and a visit without one is never counted here, however it reached Legiit. These visits are part of the total above, not on top of it.</p>
          {sp.overvoid.visits === null ? (
            <NotKnown>{sp.overvoid.why}</NotKnown>
          ) : sp.overvoid.visits === 0 ? (
            <Empty title={sp.overvoid.delivered === 0 ? "Nothing to attribute yet" : "No visits in this period"}>{sp.overvoid.note}</Empty>
          ) : (
            <>
              <dl className="facts">
                <div>
                  <dt>Visits</dt>
                  <dd className="num">{n(sp.overvoid.visits)}</dd>
                </div>
                <div>
                  <dt>Qualified visits</dt>
                  <dd className="num">{n(sp.overvoid.qualified ?? 0)}</dd>
                </div>
                <div>
                  <dt>New visitors</dt>
                  <dd className="num">{ourKind ? n(sp.overvoid.fresh ?? 0) : "Not known"}</dd>
                </div>
                <div>
                  <dt>Returning visitors</dt>
                  <dd className="num">{ourKind ? n(sp.overvoid.returning ?? 0) : "Not known"}</dd>
                </div>
              </dl>
              {ourPoints.length > 0 && (
                <LineChart points={ourPoints} step="day" zone={zone} unit="visits" title={`Visits through Overvoid's links each day, ${during}`} legend={`Visits that arrived through a link Overvoid placed, each day${inZone}.`} />
              )}
              <div className="grid grid-2">
                <div id="families" className="stack-sm">
                  <h3>By kind of work</h3>
                  <Bars rows={sp.overvoid.families.map((r) => ({ id: r.family || "none", label: r.name, n: r.visits, q: r.qualified }))} none="No visit is tied to a kind of work." />
                </div>
                <div id="channels" className="stack-sm">
                  <h3>By channel</h3>
                  <Bars rows={sp.overvoid.channels.map((r) => ({ id: r.channel, label: channel(r.channel), n: r.visits, q: r.qualified }))} none="No visit is tied to a channel." />
                </div>
              </div>
              <div id="products" className="stack-sm">
                <h3>By product</h3>
                <Bars rows={products.map((r) => ({ id: r.product, label: product(r.product), n: r.visits, q: r.qualified }))} none="No visit is tied to a product." />
                {products.length > 1 && <p className="small muted">Work for two products counts for each, so these can add up to more than the visits.</p>}
              </div>
              <div id="campaigns" className="stack-sm">
                <h3>By piece</h3>
                <ul className="divided flush">
                  {sp.overvoid.pieces.map((w) => (
                    <li key={w.id}>
                      <Link className="item-row" href={`/work/${w.id}`} prefetch={false}>
                        <span className="grow">
                          <span className="item-title clamp-2">{w.angle}</span>
                          <br />
                          <span className="small muted">{channel(w.channel)}</span>
                        </span>
                        <span className="num" style={{ textAlign: "right" }}>
                          <strong>{count(w.visits, "visit")}</strong>
                          <br />
                          <span className="small muted">{n(w.qualified)} qualified</span>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
                {sp.overvoid.piecesTotal > sp.overvoid.pieces.length && (
                  <p className="small muted">
                    The {sp.overvoid.pieces.length} pieces with the most visits, of {n(sp.overvoid.piecesTotal)} that brought any.
                  </p>
                )}
              </div>
            </>
          )}
          {sp.overvoid.markedNotCredited > 0 && (
            <p className="small muted">
              {count(sp.overvoid.markedNotCredited, "more visit")} carried a marker but {sp.overvoid.markedNotCredited === 1 ? "is" : "are"} credited to no piece: the visit came after that piece&apos;s attribution window had closed, or the marker matches nothing Overvoid delivered. {sp.overvoid.markedNotCredited === 1 ? "It is" : "They are"} in the site&apos;s total and not in the figure above.
            </p>
          )}
        </div>
      </Card>

      <Card id="conversions" title="3. Conversions and revenue">
        <div className="stack-sm">
          <p className="muted">What visitors went on to do: the orders, revenue and goals Matomo records for each day. The first figures are all of Legiit&apos;s business. The second are only what happened in a visit that arrived through one of Overvoid&apos;s links.</p>
          {conv.source === null ? (
            <NotKnown>{conv.why}</NotKnown>
          ) : (
            <>
              <div className="grid grid-2">
                <div className="stack-sm">
                  <h3>All of Legiit</h3>
                  {conv.site.orders === null ? (
                    <NotKnown>{conv.site.why}</NotKnown>
                  ) : (
                    <dl className="facts">
                      <div>
                        <dt>Orders</dt>
                        <dd className="num">{n(conv.site.orders)}</dd>
                      </div>
                      <div>
                        <dt>Revenue</dt>
                        <dd className="num">{amount(conv.site.revenue, cur)}</dd>
                      </div>
                    </dl>
                  )}
                  <Goals goals={conv.site.goals} currency={cur} />
                </div>
                <div className="stack-sm">
                  <h3>From Overvoid&apos;s work</h3>
                  {conv.overvoid.orders === null ? (
                    <NotKnown>{conv.overvoid.why}</NotKnown>
                  ) : (
                    <>
                      <dl className="facts">
                        <div>
                          <dt>Orders</dt>
                          <dd className="num">{n(conv.overvoid.orders)}</dd>
                        </div>
                        <div>
                          <dt>Revenue</dt>
                          <dd className="num">{amount(conv.overvoid.revenue, cur)}</dd>
                        </div>
                      </dl>
                      <Goals goals={conv.overvoid.goals} currency={cur} />
                      {conv.overvoid.orders === 0 && conv.overvoid.goals.length === 0 && <p className="small muted">{sp.overvoid.delivered === 0 ? "Nothing Overvoid made has been published yet, so no order can be attributed to it." : "No order or goal was recorded in a visit through one of Overvoid's links in this period."}</p>}
                      {uncredited > 0 && (
                        <p className="small muted">
                          {count(uncredited, "more order")} came in visits that carried a marker but {uncredited === 1 ? "is" : "are"} credited to no piece: the visit came after the piece&apos;s attribution window, or Matomo was asked about the busiest pieces only.
                        </p>
                      )}
                    </>
                  )}
                </div>
              </div>
              <p className="small muted">Goals are listed one by one and never added together: one visit can reach several.{conv.daysRead < conv.daysInPeriod ? ` Matomo's figures were read for ${conv.daysRead} of the ${conv.daysInPeriod} days in this period.` : ""}</p>
              {conv.overvoid.pieces.length > 0 && (
                <div className="table-wrap inset" id="orders-by-piece">
                  <table className="cards">
                    <caption>Orders by piece of Overvoid&apos;s work</caption>
                    <thead>
                      <tr>
                        <th scope="col">Piece</th>
                        <th scope="col" className="num">Orders</th>
                        <th scope="col" className="num">Revenue</th>
                        <th scope="col" className="num">Other goals reached</th>
                      </tr>
                    </thead>
                    <tbody>
                      {conv.overvoid.pieces.map((w) => (
                        <tr key={w.id}>
                          <th scope="row">
                            <Link href={`/work/${w.id}`} prefetch={false}>
                              {w.angle ?? "A piece that is no longer on record"}
                            </Link>
                            {w.channel && <span className="small muted"> · {channel(w.channel)}</span>}
                          </th>
                          <td data-label="Orders" className="num">{n(w.orders)}</td>
                          <td data-label="Revenue" className="num">{amount(w.revenue ?? 0, cur)}</td>
                          <td data-label="Other goals reached" className="num">{n(w.others)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {conv.overvoid.families.length > 0 && (
                <p className="small">
                  By kind of work:{" "}
                  {conv.overvoid.families.map((f) => `${f.name} ${count(f.orders, "order")}${f.revenue === null ? "" : ` (${amount(f.revenue, cur)})`}`).join(", ")}
                  .
                </p>
              )}
            </>
          )}
          {conv.notCounted.length > 0 && (
            <div id="not-counted" className="stack-sm">
              <h3 className="sub">Recorded, never counted as results</h3>
              <ul className="bullets small">
                {conv.notCounted.map((g) => (
                  <li key={g.goal}>
                    <strong>{g.name}</strong>: {g.site === null ? "not read for the whole site" : `${n(g.site)} on the whole site`}
                    {g.overvoid === null ? "" : `, ${n(g.overvoid)} in visits through Overvoid's links`}. {sentence(g.reason)}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {(conv.events.length > 0 || conv.excludedEvents > 0) && (
            <div id="events" className="stack-sm">
              <h3 className="sub">Reported by Legiit&apos;s own event feed</h3>
              {conv.events.length > 0 && (
                <ul className="bullets small">
                  {conv.events.map((e) => (
                    <li key={e.type}>
                      {e.name}: <strong className="num">{n(e.site)}</strong> in all, {n(e.overvoid)} credited to Overvoid&apos;s work
                    </li>
                  ))}
                </ul>
              )}
              <p className="small muted">
                These come from Legiit itself, not from Matomo, and are not added to the figures above.
                {conv.excludedEvents > 0 ? ` ${count(conv.excludedEvents, "seller registration or unclear registration", "seller registrations or unclear registrations")} left out. They earn no credit.` : ""}
              </p>
            </div>
          )}
        </div>
      </Card>

      <Card id="unknown" title="4. Not known or not available">
        <div className="stack-sm">
          {sp.unknown.length === 0 ? (
            <p>Nothing is missing for this period: every figure above was measured.</p>
          ) : (
            <>
              <p className="muted">Unknown is never shown as zero. Each of these is missing for the reason beside it.</p>
              <dl className="terms">
                {sp.unknown.map((u, i) => (
                  <Fragment key={`${i}:${u.what}`}>
                    <dt>{u.what}</dt>
                    <dd>{u.why}</dd>
                  </Fragment>
                ))}
              </dl>
            </>
          )}
          {d.gaps.length > 0 && (
            <div id="missing" className="stack-sm">
              <h3 className="sub">Tracking a developer needs to add or fix</h3>
              <p className="muted">Each of these is fixed in the Matomo Legiit already runs, or with the Matomo tracking code that is already on Legiit&apos;s pages. No second tracking script or analytics account is needed.</p>
              <ul className="items stack">
                {d.gaps.map((g) => (
                  <li key={g.code} className="item stack-sm">
                    <strong>{g.title}</strong>
                    <p>{g.why}</p>
                    <Fold id={`fix-${g.code}`} summary={`Steps for a developer (${g.instructions.length})`}>
                      <ol className="numbered">
                        {g.instructions.map((line) => (
                          <li key={line} className="break">
                            {line}
                          </li>
                        ))}
                      </ol>
                      <p className="small">
                        <strong>How to tell it worked:</strong> {g.verify}
                      </p>
                    </Fold>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </Card>

      <Card id="over-time" title="Deliveries over time" action={<More href={`/activity?view=delivered&days=${period === "30d" ? 30 : 7}`}>See each one</More>}>
        {outTotal === 0 ? (
          <Empty title={`Nothing was delivered ${during}`}>Deliveries appear once an account is allowed and work goes out.</Empty>
        ) : (
          <LineChart points={outPoints} step={step} zone={zone} unit="deliveries" title={`Verified deliveries each ${step}, ${during}`} legend={`${count(outTotal, "verified delivery", "verified deliveries")} ${during}, each ${step}${inZone}`} />
        )}
      </Card>

      <div className="grid grid-2">
        <Card id="awareness" title="Mentions without a link">
          <p className="big num">{aware.verifiedMentions.toLocaleString("en-US")}</p>
          <p className="muted">Confirmed mentions of Legiit {during}. They raise awareness and are never counted as visits.</p>
          {aware.verifiedMentions > 0 && (
            <p className="small">
              By language or country:{" "}
              {Object.entries(aware.byLocale)
                .map(([l, m]) => `${l === "unknown" ? "not localized" : l} ${m}`)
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
