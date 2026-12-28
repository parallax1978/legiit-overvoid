import { context, frame, one, read, type Query } from "../../_lib/data";
import { words } from "../../_lib/words";
import { actionCounts, actionList, overvoidDid, type ActionFilter } from "../../../web/dashboard/work";
import { one as sql } from "../../../db/pool";
import { activity } from "../../../web/dashboard/read";
import { familyName } from "../../../web/dashboard/watching";
import { OpenTarget, Pick } from "../../_ui/client";
import { Icon } from "../../_ui/icons";
import { Did } from "../../_ui/did";
import { At, Card, Empty, More, PageHead, Pager, Segmented, Tabs } from "../../_ui/kit";
import { ActionItem } from "../../_ui/rows";

export const metadata = { title: "Activity" };

const SIZE = 25;
const TABS: Array<{ id: ActionFilter; label: string; none: string }> = [
  { id: "all", label: "All", none: "Overvoid has not prepared anything to send in this period." },
  { id: "delivered", label: "Delivered", none: "No verified deliveries in this period." },
  { id: "upcoming", label: "Coming up", none: "Nothing is scheduled." },
  { id: "waiting", label: "Waiting for approval", none: "Nothing is waiting for a person." },
  { id: "checking", label: "Being confirmed", none: "Nothing is waiting to be confirmed." },
  { id: "failed", label: "Failed", none: "Nothing failed in this period." },
  { id: "ended", label: "Not sent", none: "Nothing was rejected, replaced or left to expire in this period." },
];
const DAYS: Record<string, { label: string; days: number | null }> = { "7": { label: "Last 7 days", days: 7 }, "30": { label: "Last 30 days", days: 30 }, all: { label: "All time", days: null } };

/** What went out, what is coming and what went wrong, with its evidence. */
export default async function Activity({ searchParams }: { searchParams: Query }) {
  const q = await searchParams;
  const { now, zone } = await context();
  const f = await frame();
  const tab = TABS.find((t) => t.id === one(q.view)) ?? TABS[0]!;
  const span = DAYS[one(q.days) ?? "7"] ? (one(q.days) ?? "7") : "7";
  const page = Math.max(1, Math.trunc(Number(one(q.page)) || 1));
  const since = DAYS[span]!.days === null ? null : new Date(now.getTime() - DAYS[span]!.days! * 86_400_000);
  const periods = (to: (k: string) => string) => <Pick label="Period" value={span} options={Object.entries(DAYS).map(([k, v]) => ({ value: k, label: v.label, href: to(k) }))} />;
  const view = (current: "did" | "sent") => (
    <Segmented
      label="What to show"
      current={current}
      items={[
        { id: "did", label: "What Overvoid did", href: `/activity?days=${span}` },
        { id: "sent", label: "Posts and messages", href: `/activity?view=all&days=${span}` },
      ]}
    />
  );
  // Without a view asked for, the page answers its own question: what has Overvoid been doing (D-120).
  if (!TABS.some((t) => t.id === one(q.view))) {
    const x = await read(async (c) => ({ days: await overvoidDid(c, zone, since), ask: (await sql<{ enabled: boolean }>(c, `select enabled from ov.review_controls where control = 'review_o'`))?.enabled === true }));
    return (
      <div className="page">
        <OpenTarget />
        <PageHead title="Activity" action={periods((k) => `/activity?days=${k}`)}>
          What Overvoid did by itself, day and night.
        </PageHead>
        {view("did")}
        {x.ask && (
          <p className="notice">
            Overvoid does not post anything until a person approves it, because “Approve before publishing” is on. <More href="/settings/controls">Change this</More>
          </p>
        )}
        {x.days.length ? (
          <Did days={x.days} now={now} zone={zone} />
        ) : (
          <div className="card">
            <Empty title="Nothing in this period">What Overvoid looks for, writes and sends is listed here as it happens.</Empty>
          </div>
        )}
      </div>
    );
  }
  const d = await read(async (c) => ({ counts: await actionCounts(c, since), rows: await actionList(c, tab.id, since, SIZE, (page - 1) * SIZE), missed: (await activity(c, now)).missedOpportunities }));
  const href = (x: { view?: string; days?: string; page?: number }) => `/activity?view=${x.view ?? tab.id}&days=${x.days ?? span}${x.page && x.page > 1 ? `&page=${x.page}` : ""}`;
  return (
    <div className="page">
      <OpenTarget />
      <PageHead title="Activity" action={periods((k) => href({ days: k }))}>
        Everything prepared to go out, and how each one ended.
      </PageHead>
      {view("sent")}
      <Card pad={false} id="activity">
        <Tabs label="What to show" current={tab.id} items={TABS.map((t) => ({ id: t.id, label: t.label, count: d.counts[t.id], href: href({ view: t.id }) }))} />
        {d.rows.length === 0 ? (
          <Empty title={tab.none}>
            {f.publishing.tone !== "good" && d.counts.all === 0 ? (
              <>
                <p>{f.publishing.label === "Publishing off" ? "Publishing is off until you allow an account. Finding opportunities and writing private drafts carry on." : "Publishing is getting ready."}</p>
                <p className="row" style={{ justifyContent: "center" }}>
                  <More href="/content">See private drafts</More>
                  <More href="/accounts?show=publishing">Connect an account</More>
                </p>
              </>
            ) : null}
          </Empty>
        ) : (
          <ul className="divided">
            {d.rows.map((a) => (
              <ActionItem key={a.id} a={a} now={now} zone={zone} />
            ))}
          </ul>
        )}
        <Pager page={page} size={SIZE} total={d.counts[tab.id]} noun="actions" href={(p) => href({ page: p })} />
      </Card>
      {d.missed.length > 0 && (
        <Card id="missed" title={`Missed windows, last 7 days (${d.missed.length}${d.missed.length === 30 ? " or more" : ""})`} pad={false}>
          <ul className="divided">
            {d.missed.map((m, n) => (
              <li key={n} className="stack-sm">
                <p className="strong">{m.angle}</p>
                <p className="small muted">
                  {familyName(m.family)} · {m.inReview ? "Expired while waiting for a person" : `Stopped at ${words(m.stage).toLowerCase()}: ${m.reason}`} · <At iso={m.at} now={now} zone={zone} />
                </p>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card id="download" title="Download the record">
        <p>Every action of the period as a spreadsheet file (CSV), with its state, reason and evidence. Up to 10,000 of the most recent.</p>
        <p className="row">
          <a className="btn" href="/export/activity?days=7" download>
            <Icon name="download" size={17} /> Last 7 days
          </a>
          <a className="btn" href="/export/activity?days=30" download>
            <Icon name="download" size={17} /> Last 30 days
          </a>
        </p>
      </Card>
    </div>
  );
}
