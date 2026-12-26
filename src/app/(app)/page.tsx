import Link from "next/link";
import { context, frame, integrationsNow, one, read, type Query } from "../_lib/data";
import { noteVisit } from "../../web/dashboard/briefing";
import { home, type HomeStage, type HomeTone } from "../../web/dashboard/home";
import { PERIODS, series, type Period, type SeriesKey } from "../../web/dashboard/overview";
import { LineChart } from "../_ui/chart";
import { OldLinks } from "../_ui/client";
import { money } from "../_ui/format";
import { Icon, type IconName } from "../_ui/icons";
import { At } from "../_ui/kit";

export const metadata = { title: "Overview" };

const STATUS_ICON: Record<HomeTone, IconName> = { good: "done", warn: "clock", bad: "alert", idle: "pause" };
const STAGE_ICON: Record<HomeStage["id"], IconName> = { find: "search", plan: "sparkle", create: "file", publish: "send", measure: "bars" };
const TONE_WORD: Record<HomeTone, string> = { good: "running", warn: "waiting", bad: "stopped", idle: "off" };
const CHARTS: Record<string, { key: SeriesKey; tab: string; unit: string; title: string }> = {
  found: { key: "opportunities", tab: "Found", unit: "opportunities", title: "Opportunities found" },
  published: { key: "deliveries", tab: "Published", unit: "pieces", title: "Pieces published" },
  visits: { key: "visits", tab: "Site visits", unit: "visits", title: "Visits to Legiit" },
};
const SHORT: Record<Period, string> = { "24h": "24 hours", "7d": "7 days", "30d": "30 days" };
/** As many needs as the screen lists; the count beside the heading is always the whole number. */
const NEEDS_SHOWN = 3;

/** The balance at the model provider, in cents. Null when it is not reported in time: the screen never waits for it. */
async function creditNow(model: { credits?: () => Promise<{ amountMinor: number; currency: string } | null> } | null): Promise<number | null> {
  if (!model?.credits) return null;
  try {
    const b = await Promise.race([model.credits(), new Promise<null>((ok) => setTimeout(() => ok(null), 2500))]);
    return b && b.currency === "USD" ? b.amountMinor : null;
  } catch {
    return null;
  }
}

function Kpi({ href, icon, tone, value, label, sub }: { href: string; icon: IconName; tone: string; value: string; label: string; sub: string }) {
  return (
    <Link className="kpi" href={href} prefetch={false}>
      <span className={`tile tile-${tone}`}>
        <Icon name={icon} />
      </span>
      <span className="kpi-value">{value}</span>
      <span className="kpi-label">{label}</span>
      <span className="kpi-sub">{sub}</span>
    </Link>
  );
}

/**
 * Overview: one screen that answers five things. Is Overvoid working, what has it done, what did that bring, what is
 * it doing now, and does anything need the reader in person. Everything else is one press away.
 */
export default async function Overview({ searchParams }: { searchParams: Query }) {
  const q = await searchParams;
  const { s, deps, now, zone } = await context();
  const asked = one(q.period);
  const period: Period = asked === "24h" || asked === "30d" ? asked : "7d";
  const f = await frame();
  const { views } = await integrationsNow();
  const credit = s.isOwner ? await creditNow(deps.model as never) : null;
  const d = await read(async (c) => {
    await noteVisit(c, now);
    const h = await home(c, now, { period, frame: f, views, isOwner: s.isOwner, roles: s.roles, creditMinor: credit });
    const tracked = h.figures.siteTraffic.value !== null;
    const wanted = one(q.chart);
    const tab = wanted && CHARTS[wanted] && (wanted !== "visits" || tracked) ? wanted : h.figures.verified > 0 ? "published" : "found";
    return { h, tab, tracked, chart: await series(c, now, period, CHARTS[tab]!.key, { cumulative: false }) };
  });
  const { h, chart } = d;
  const fig = h.figures;
  const n = (v: number) => v.toLocaleString("en-US");
  const tabs = ["found", "published", "visits"].filter((k) => k !== "visits" || d.tracked);
  const own = fig.overvoidVisits;
  const spent = fig.charged !== null ? money(fig.charged) : fig.unreportedCalls > 0 ? "…" : money(0);
  const most = Math.max(1, ...h.team.by.map((g) => g.count));
  const drawn = chart.points.some((p) => p.value);
  return (
    <div className="page home">
      <OldLinks />
      <div className="page-head">
        <h1>Overview</h1>
        <div className="row">
          <Link className="more" href={asked ? `/briefing?period=${period}` : "/briefing"} prefetch={false}>
            Full briefing <Icon name="arrow" size={16} />
          </Link>
          <nav className="segmented segmented-sm" aria-label="Period">
            {(Object.keys(PERIODS) as Period[]).map((p) => (
              <Link key={p} href={`/?${new URLSearchParams({ period: p, ...(one(q.chart) ? { chart: d.tab } : {}) })}`} aria-current={p === period ? "page" : undefined} prefetch={false} scroll={false}>
                {SHORT[p]}
              </Link>
            ))}
          </nav>
        </div>
      </div>

      <div className="home-top">
        <section className="card home-status" aria-labelledby="h-status">
          <div className="home-head">
            <Link className={`home-state state-${h.status.tone}`} href={h.status.href} prefetch={false}>
              <span className="home-light">
                <Icon name={STATUS_ICON[h.status.tone]} size={28} />
              </span>
              <span>
                <span className="home-eyebrow">Overvoid is</span>
                <strong id="h-status">{h.status.label}</strong>
                <span className="home-note">{h.status.note}</span>
              </span>
            </Link>
            {h.status.lastCheckAt && (
              <p className="home-check">
                <Icon name="pulse" size={15} /> Last check <At iso={h.status.lastCheckAt} now={now} zone={zone} />
              </p>
            )}
          </div>
          <ol className="flow" aria-label="What Overvoid is doing now">
            {h.stages.map((g) => (
              <li key={g.id}>
                <Link className={`stage stage-${g.tone}`} href={g.href} prefetch={false} aria-label={`${g.label}: ${g.value} ${g.note}, ${TONE_WORD[g.tone]}`}>
                  <span className="stage-top">
                    <span className="stage-icon">
                      <Icon name={STAGE_ICON[g.id]} size={17} />
                    </span>
                    <span className="stage-label">{g.label}</span>
                  </span>
                  <span className="stage-value">{g.value}</span>
                  <span className="stage-note">{g.note}</span>
                </Link>
              </li>
            ))}
          </ol>
        </section>

        <section className={`card home-needs ${h.needs.length ? "needs-some" : "needs-none"}`} id="needs" aria-labelledby="h-needs">
          <h2 id="h-needs">
            Needs you <span className="home-count">{h.needs.length}</span>
          </h2>
          {h.needs.length ? (
            <ul>
              {h.needs.slice(0, NEEDS_SHOWN).map((g) => (
                <li key={g.id} className="home-need">
                  <span className={`tile tile-${g.tone}`}>
                    <Icon name={g.icon} />
                  </span>
                  <span className="grow">
                    <strong>{g.title}</strong>
                    <span className="home-note">{g.note}</span>
                  </span>
                  {g.link.external ? (
                    <a className="btn btn-primary btn-sm" href={g.link.href} target="_blank" rel="noreferrer" aria-label={`${g.link.label}: ${g.title}`}>
                      {g.link.label} <Icon name="external" size={15} />
                    </a>
                  ) : (
                    <Link className="btn btn-sm" href={g.link.href} prefetch={false} aria-label={`${g.link.label}: ${g.title}`}>
                      {g.link.label}
                    </Link>
                  )}
                </li>
              ))}
              {h.needs.length > NEEDS_SHOWN && (
                <li>
                  <Link className="more" href="/attention" prefetch={false}>
                    {h.needs.length - NEEDS_SHOWN} more <Icon name="arrow" size={16} />
                  </Link>
                </li>
              )}
            </ul>
          ) : (
            <p className="home-clear">
              <Icon name="done" size={34} />
              <strong>Nothing needs you</strong>
            </p>
          )}
        </section>
      </div>

      <div className="card home-kpis">
        <section aria-labelledby="h-done">
          <div className="kpi-head">
            <h2 id="h-done" className="home-eyebrow">
              Work done · {SHORT[period]}
            </h2>
            {h.latest && (
              <Link className="more small" href={`/work/${h.latest}`} prefetch={false}>
                Latest draft <Icon name="arrow" size={15} />
              </Link>
            )}
          </div>
          <div className="kpis">
            <Kpi href="/opportunities?view=sources" icon="search" tone="idle" value={n(fig.reads)} label="Source checks" sub={`${n(fig.findings)} findings`} />
            <Kpi href="/opportunities" icon="target" tone="idle" value={n(fig.opportunities)} label="Opportunities" sub={`${n(fig.buyers)} buyer requests`} />
            <Kpi href="/content" icon="file" tone="idle" value={n(h.ready)} label="Drafts ready" sub={h.ready ? "to read and use" : "none yet"} />
          </div>
        </section>
        <section aria-labelledby="h-results">
          <div className="kpi-head">
            <h2 id="h-results" className="home-eyebrow">
              Results · {SHORT[period]}
            </h2>
          </div>
          <div className="kpis">
            <Kpi href={fig.verified ? "/activity?view=delivered" : "/content"} icon="send" tone="brand" value={n(fig.verified)} label="Published" sub="verified live" />
            <Kpi href={own.value === null ? "/accounts?show=tracking" : `/results?period=${period}`} icon="link" tone="brand" value={own.value === null ? "—" : n(own.value)} label="Visits earned" sub={own.value === null ? "not tracked" : `${n(own.qualified ?? 0)} qualified`} />
            <Kpi href="/spending" icon="wallet" tone="brand" value={spent} label="Spent" sub="AI and tools" />
          </div>
        </section>
      </div>

      <div className="home-bottom">
        <section className="card home-chart" aria-labelledby="h-chart">
          <div className="card-head">
            <h2 id="h-chart">{CHARTS[d.tab]!.title}</h2>
            <nav className="segmented segmented-sm" aria-label="What the chart shows">
              {tabs.map((k) => (
                <Link key={k} href={`/?${new URLSearchParams({ period, chart: k })}`} aria-current={k === d.tab ? "page" : undefined} prefetch={false} scroll={false}>
                  {CHARTS[k]!.tab}
                </Link>
              ))}
            </nav>
          </div>
          <div className="card-pad">
            {drawn ? (
              <LineChart points={chart.points} step={chart.step} zone={zone} unit={CHARTS[d.tab]!.unit} title={`${CHARTS[d.tab]!.title}, ${PERIODS[period].label.toLowerCase()}`} height={146} />
            ) : (
              <p className="home-empty">
                <Icon name="bars" size={26} /> None in the {PERIODS[period].label.toLowerCase()}
              </p>
            )}
          </div>
        </section>

        <section className="card home-team" aria-labelledby="h-team">
          <div className="card-head">
            <h2 id="h-team">
              Your team <span className="home-count count-quiet">{n(h.team.total)}</span>
            </h2>
            <Link className="more" href="/team" prefetch={false}>
              Team tasks <Icon name="arrow" size={16} />
            </Link>
          </div>
          <div className="card-pad">
            {h.team.by.length ? (
              <ul className="team-bars" aria-label="Open work for your team, by group">
                {h.team.by.map((g) => (
                  <li key={g.id}>
                    <span>{g.label}</span>
                    <span className="hbar-track">
                      <span className="hbar-fill" style={{ width: `${Math.round((g.count / most) * 100)}%` }} />
                    </span>
                    <span className="num strong">{n(g.count)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="home-empty">
                <Icon name="done" size={26} /> Nothing open
              </p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
