import { can, context, one, read, type Query } from "../../_lib/data";
import { FILTER, GROUP_ORDER } from "../../_lib/opportunity-words";
import { plainQuote } from "../../_lib/words";
import { opportunityCounts, opportunityList, type OpportunityFilter } from "../../../web/dashboard/overview";
import { openings } from "../../../web/dashboard/read";
import { watching } from "../../../web/dashboard/watching";
import { OpenTarget } from "../../_ui/client";
import { Icon } from "../../_ui/icons";
import { At, Badge, Card, count, Empty, Fold, More, PageHead, Pager, Segmented, Tabs, type Tone } from "../../_ui/kit";
import { OpportunityLine } from "./item";

export const metadata = { title: "Opportunities" };

const SIZE = 20;
const OPENINGS = 10;
/** Every open item is in exactly one of the groups, so the groups add up to "All open". */
const TABS: OpportunityFilter[] = [...GROUP_ORDER, "open", "declined"];
/** Shown even when empty; the other groups appear once they hold something. */
const ALWAYS: OpportunityFilter[] = ["demand", "older", "other", "pages", "open", "declined"];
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
        {s.day.reads > 0 ? ` · last 24 hours: ${count(s.day.reads, "completed read")}, ${count(s.day.newItems, "new item")}, ${count(s.day.findings, "finding")}, ${count(s.day.opportunities, "opportunity", "opportunities")}` : ""}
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
  const { s: me, now, zone } = await context();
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
        <p className="muted small">
          Source checks counts the reads that completed in the last 24 hours, whether or not they found anything new. Attempts that failed or are waiting for something are not counted. New items are items a read had not seen before. A finding is something worth noting in an item. Led to opportunities counts what those reads
          turned into something Legiit could act on.
        </p>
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
    const tab: OpportunityFilter = TABS.find((t) => t === wanted) ?? (counts.demand ? "demand" : "open");
    return { counts, tab, list: await opportunityList(c, tab, SIZE, (page - 1) * SIZE), open: await openings(c, now, OPENINGS, (at - 1) * OPENINGS) };
  });
  const tabs = TABS.filter((t) => ALWAYS.includes(t) || d.counts[t] > 0 || t === d.tab);
  return (
    <div className="page">
      <OpenTarget />
      <PageHead title="Opportunities">What Overvoid found. It picks the best ones itself. Tell it to go after one now, or drop the ones you do not want.</PageHead>
      <Segmented label="What to show" current="found" items={[{ id: "found", label: "Opportunities", href: "/opportunities" }, { id: "sources", label: "Sources", href: "/opportunities?view=sources" }]} />
      <Card pad={false}>
        <Tabs label="Kind of opportunity" current={d.tab} items={tabs.map((t) => ({ id: t, label: FILTER[t].label, count: d.counts[t], href: `/opportunities?show=${t}` }))} />
        <p className="card-pad small muted" id="counted">
          <strong>{FILTER[d.tab].label}</strong> counts: {FILTER[d.tab].counts.replace(/^./, (x) => x.toLowerCase())}
        </p>
        {d.list.rows.length === 0 ? (
          <Empty title="Nothing here">{FILTER[d.tab].empty}</Empty>
        ) : (
          <ul className="divided" id="considered">
            {d.list.rows.map((o) => (
              <OpportunityLine key={o.id} o={o} now={now} zone={zone} may={can(me, "reviewer")} returnTo={`/opportunities?show=${d.tab}&page=${page}`} />
            ))}
          </ul>
        )}
        <Pager page={page} size={SIZE} total={d.list.total} noun="opportunities" href={(p) => `/opportunities?show=${d.tab}&page=${p}`} />
      </Card>
      {d.open.total > 0 && (
        <Card id="openings" title={`Openings you could answer yourself (${d.open.total})`} pad={false}>
          <p className="card-pad muted">Pages read in the last 30 days where someone could ask on Legiit&apos;s behalf: a show that takes guests, a speaking slot, a site that takes guest articles, a possible partner, a resource list or a mention that leaves Legiit out. Each page is counted once. Overvoid cannot email these: the page gives no address, or the contact rules are not settled. Nothing waits for them. Guest and speaker openings are your decision.</p>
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
          <Pager page={at} size={OPENINGS} total={d.open.total} noun="openings" href={(p) => `/opportunities?show=${d.tab}&page=${page}&openings=${p}#openings`} />
        </Card>
      )}
    </div>
  );
}
