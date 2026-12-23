import { context, one, read, type Query } from "../../_lib/data";
import { plainQuote } from "../../_lib/words";
import { opportunityCounts, opportunityList, type OpportunityFilter } from "../../../web/dashboard/overview";
import { openings } from "../../../web/dashboard/read";
import { watching } from "../../../web/dashboard/watching";
import { OpenTarget } from "../../_ui/client";
import { Icon } from "../../_ui/icons";
import { At, Badge, Card, count, Empty, Fold, More, PageHead, Pager, Segmented, Tabs, type Tone } from "../../_ui/kit";
import { OpportunityItem } from "../../_ui/rows";

export const metadata = { title: "Opportunities" };

const SIZE = 20;
const OPENINGS = 10;
const TABS: Array<{ id: OpportunityFilter; label: string; none: string }> = [
  { id: "demand", label: "Buyer requests", none: "No open request right now. Overvoid keeps looking and publishes nothing just to fill a gap." },
  { id: "older", label: "Older topics", none: "No older discussion is being used as a topic." },
  { id: "pages", label: "Page updates", none: "No published page needs a change." },
  { id: "open", label: "All open", none: "Nothing is open right now." },
  { id: "declined", label: "Turned down", none: "Nothing has been turned down." },
];
type Source = Awaited<ReturnType<typeof watching>>["working"][number];

function SourceRow({ s, now, zone }: { s: Source; now: Date; zone: string }) {
  const tone: Tone = !s.active ? "idle" : s.outcome === "failed" ? "bad" : s.outcome === "read" || s.outcome === "unchanged" ? "good" : "idle";
  return (
    <li className="stack-sm">
      <div className="row row-between row-top">
        <span className="strong grow">
          {s.title}
          {s.account ? ` · ${s.account}` : ""}
        </span>
        <Badge tone={tone}>{!s.active ? "Off" : s.outcome === "failed" ? "Failing" : s.outcome === null ? "Not run yet" : s.outcome === "held" ? "Waiting" : "Working"}</Badge>
      </div>
      {(s.outcome === "failed" || s.outcome === "held" || !s.active) && s.detail && (
        <p className="small">
          {s.detail.replace(/^./, (x) => x.toUpperCase())}
          {/[.!?]$/.test(s.detail) ? "" : "."}
        </p>
      )}
      <p className="small muted">
        {s.outcome === "failed" ? (
          <>
            Failed <At iso={s.lastRunAt} now={now} zone={zone} />
            {s.failures > 1 ? `, ${s.failures} times in a row` : ""} · last good read {s.lastSuccessAt ? <At iso={s.lastSuccessAt} now={now} zone={zone} /> : "never"}
          </>
        ) : s.lastRunAt ? (
          <>
            Checked <At iso={s.lastRunAt} now={now} zone={zone} />
            {s.outcome === "unchanged" ? ", nothing new" : ""}
          </>
        ) : (
          "Never checked"
        )}
        {s.day.reads > 0 ? ` · today: ${count(s.day.reads, "read")}, ${s.day.newItems} new, ${count(s.day.findings, "finding")}, ${count(s.day.opportunities, "opportunity", "opportunities")}` : ""}
        {s.active && s.nextRunAt ? (
          <>
            {" "}
            · next <At iso={s.nextRunAt} now={now} zone={zone} />
          </>
        ) : null}
      </p>
    </li>
  );
}

/** What Overvoid found that Legiit could act on, and every place it looks. */
export default async function Opportunities({ searchParams }: { searchParams: Query }) {
  const q = await searchParams;
  const { now, zone } = await context();
  if (one(q.view) === "sources") {
    const w = await read((c) => watching(c, now));
    const groups: Array<[string, string, Source[], boolean]> = [
      ["failing", "Failing", w.failing, true],
      ["working", "Working", w.working, true],
      ["waiting", "Waiting for something", w.waiting, w.waiting.length <= 6],
      ["off", "Off", w.off, false],
    ];
    const total = groups.reduce((n, g) => n + g[2].length, 0);
    return (
      <div className="page">
        <OpenTarget />
        <PageHead title="Opportunities">Every place Overvoid looks, and what each last check did.</PageHead>
        <Segmented label="What to show" current="sources" items={[{ id: "found", label: "Opportunities", href: "/opportunities" }, { id: "sources", label: `Sources (${total})`, href: "/opportunities?view=sources" }]} />
        <dl className="metrics card" id="watching">
          {(
            [
              ["Source checks", w.day.reads],
              ["New items", w.day.newItems],
              ["Findings", w.day.findings],
              ["Led to opportunities", w.day.opportunities],
            ] as const
          ).map(([label, n]) => (
            <div className="metric" key={label}>
              <dt className="metric-label">{label}</dt>
              <dd className="metric-value">{n.toLocaleString("en-US")}</dd>
              <dd className="metric-sub">last 24 hours</dd>
            </div>
          ))}
        </dl>
        <p className="muted small">A check is one read of a source. A finding is something worth noting in it. An opportunity is a finding Legiit could act on.</p>
        {total === 0 && (
          <div className="card">
            <Empty title="No sources yet">They are set up when the scheduler first runs.</Empty>
          </div>
        )}
        {groups.map(
          ([id, title, list, open]) =>
            list.length > 0 && (
              <Card key={id} id={id} title={`${title} (${list.length})`} pad={false}>
                {open ? (
                  <ul className="divided">
                    {list.map((s) => (
                      <SourceRow key={s.id} s={s} now={now} zone={zone} />
                    ))}
                  </ul>
                ) : (
                  <div className="card-pad">
                    <Fold summary={`Show ${count(list.length, "source")}`}>
                      <ul className="divided flush">
                        {list.map((s) => (
                          <SourceRow key={s.id} s={s} now={now} zone={zone} />
                        ))}
                      </ul>
                    </Fold>
                  </div>
                )}
              </Card>
            ),
        )}
      </div>
    );
  }
  const page = Math.max(1, Math.trunc(Number(one(q.page)) || 1));
  const at = Math.max(1, Math.trunc(Number(one(q.openings)) || 1));
  const d = await read(async (c) => {
    const counts = await opportunityCounts(c);
    const wanted = one(q.show) as OpportunityFilter | undefined;
    const tab = TABS.find((t) => t.id === wanted) ?? (counts.demand ? TABS[0]! : counts.older ? TABS[1]! : TABS[3]!);
    return { counts, tab, list: await opportunityList(c, tab.id, SIZE, (page - 1) * SIZE), open: await openings(c, now, OPENINGS, (at - 1) * OPENINGS) };
  });
  return (
    <div className="page">
      <OpenTarget />
      <PageHead title="Opportunities">What people need that Legiit can help with, where they said it, and what happens next.</PageHead>
      <Segmented label="What to show" current="found" items={[{ id: "found", label: "Opportunities", href: "/opportunities" }, { id: "sources", label: "Sources", href: "/opportunities?view=sources" }]} />
      <Card pad={false}>
        <Tabs label="Kind of opportunity" current={d.tab.id} items={TABS.map((t) => ({ id: t.id, label: t.label, count: d.counts[t.id], href: `/opportunities?show=${t.id}` }))} />
        {d.list.rows.length === 0 ? (
          <Empty title="Nothing here">{d.tab.none}</Empty>
        ) : (
          <ul className="divided" id="considered">
            {d.list.rows.map((o) => (
              <OpportunityItem key={o.id} o={o} now={now} zone={zone} />
            ))}
          </ul>
        )}
        <Pager page={page} size={SIZE} total={d.list.total} noun="opportunities" href={(p) => `/opportunities?show=${d.tab.id}&page=${p}`} />
      </Card>
      {d.open.total > 0 && (
        <Card id="openings" title={`Openings you could answer yourself (${d.open.total})`} pad={false}>
          <p className="card-pad muted">Overvoid cannot email these: the page gives no address, or the contact rules are not settled. Nothing waits for them. Guest and speaker openings are your decision.</p>
          <ul className="divided">
            {d.open.items.map((o) => {
              const quote = plainQuote(o.quote);
              return (
                <li key={o.url} className="stack-sm">
                  <p className="strong">
                    {o.kind}: {o.title}
                  </p>
                  {quote && <blockquote className="quote"><span className="clamp-3">“{quote}”</span></blockquote>}
                  <p className="small muted">
                    <Icon name="info" size={14} /> {o.reason}
                    {o.chrisOnly ? " Chris decides whether to apply." : ""} · seen <At iso={o.at} now={now} zone={zone} />
                  </p>
                  <More href={o.url} external>
                    Open the page
                  </More>
                </li>
              );
            })}
          </ul>
          <Pager page={at} size={OPENINGS} total={d.open.total} noun="openings" href={(p) => `/opportunities?show=${d.tab.id}&page=${page}&openings=${p}#openings`} />
        </Card>
      )}
    </div>
  );
}
