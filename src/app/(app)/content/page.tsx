import Link from "next/link";
import { context, integrationsNow, one, read, type Query } from "../../_lib/data";
import { publishingAccounts } from "../../../web/dashboard/integrations";
import { approveBeforePublishing, editorRejected, editorRejections } from "../../../web/dashboard/teach";
import { workCounts, workList, type WorkFilter, type WorkRow } from "../../../web/dashboard/work";
import { Icon } from "../../_ui/icons";
import { Empty, More, PageHead, Pager, Tabs } from "../../_ui/kit";
import { WorkItem } from "../../_ui/rows";

export const metadata = { title: "Content" };

const SIZE = 12;
/** The kinds of work, and one more view over the stopped ones: the pieces the editor turned down. */
type TabId = WorkFilter | "editor";
const TABS: Array<{ id: TabId; label: string; none: string }> = [
  { id: "previews", label: "Private previews", none: "When Overvoid finds a real buyer need that fits, it writes a private draft here." },
  { id: "making", label: "In progress", none: "Nothing is being written at this moment." },
  { id: "approval", label: "Waiting for approval", none: "No finished work is waiting for a person." },
  { id: "scheduled", label: "Scheduled", none: "Nothing is scheduled to go out." },
  { id: "sent", label: "Sent", none: "Nothing has been sent yet." },
  { id: "stopped", label: "Stopped", none: "Nothing has been stopped by the checks." },
  { id: "editor", label: "Turned down by the editor", none: "The editor has not turned any piece down." },
];
const turnedDown = (why: string) => `The editor turned it down${why ? `: ${why}` : "."}`;

/** Every piece of work, shown the way it would look where it goes. */
export default async function Content({ searchParams }: { searchParams: Query }) {
  const q = await searchParams;
  const { now, zone } = await context();
  const { views } = await integrationsNow();
  const page = Math.max(1, Math.trunc(Number(one(q.page)) || 1));
  const d = await read(async (c) => {
    const counts: Record<TabId, number> = { ...(await workCounts(c)), editor: (await editorRejected(c, 0)).total };
    const tab = TABS.find((t) => t.id === one(q.show)) ?? TABS.find((t) => counts[t.id] > 0) ?? TABS[0]!;
    const approve = await approveBeforePublishing(c);
    if (tab.id === "editor") {
      const r = await editorRejected(c, SIZE, (page - 1) * SIZE);
      return { counts, tab, approve, list: { total: r.total, rows: r.rows.map((w): WorkRow => ({ ...w, reason: turnedDown(w.editorWhy) })) } };
    }
    const list = await workList(c, tab.id, SIZE, (page - 1) * SIZE);
    // A piece the editor turned down says so, with the editor's reason, wherever it is listed.
    const why = await editorRejections(c, list.rows.filter((w) => w.state === "retired").map((w) => w.id));
    return { counts, tab, approve, list: { total: list.total, rows: list.rows.map((w) => (why.has(w.id) ? { ...w, reason: turnedDown(why.get(w.id)!) } : w)) } };
  });
  const allowed = publishingAccounts(views).allowed > 0;
  return (
    <div className="page">
      <PageHead title="Content">What Overvoid has written, is writing and has sent.</PageHead>
      <p className="notice" id="approve-first">
        {d.approve === null ? (
          "Whether new pieces wait for a person before they are published is not recorded. "
        ) : d.approve ? (
          <>
            <strong>Approve before publishing is on.</strong> Every new piece waits for a person before it is published or sent.{" "}
          </>
        ) : (
          <>
            <strong>Approve before publishing is off.</strong> A new piece that passes its checks goes out on an account you have allowed without a person reading it first.{allowed ? " " : " No account is allowed to publish, so nothing goes out now. "}
          </>
        )}
        <Link href="/settings/controls#reviews" prefetch={false}>
          {d.approve === null ? "Open the setting" : "Change this in Settings"}
        </Link>
      </p>
      <Tabs label="Kind of work" current={d.tab.id} items={TABS.map((t) => ({ id: t.id, label: t.label, count: d.counts[t.id], href: `/content?show=${t.id}` }))} />
      {d.tab.id === "previews" && (
        <p className="notice" id="previews">
          <Icon name="lock" size={16} /> Private previews are examples for you to read. They can never be sent.{" "}
          {allowed ? "The same need is planned again on an account you allowed, and checked from the start." : <More href="/accounts?show=publishing">See publishing options</More>}
        </p>
      )}
      {d.tab.id === "editor" && d.list.rows.length > 0 && (
        <p className="notice" id="editor">
          The editor reads every finished piece and turns down the ones it would not put Legiit&apos;s name to. These were set aside, each with its reason. Open one to read the verdict; a private draft can be given another try there by asking for a rewrite.
        </p>
      )}
      {d.list.rows.length === 0 ? (
        <div className="card">
          <Empty title="Nothing here yet">{d.tab.none}</Empty>
        </div>
      ) : (
        <ul className="grid grid-2">
          {d.list.rows.map((w) => (
            <WorkItem key={w.id} w={w} now={now} zone={zone} />
          ))}
        </ul>
      )}
      <Pager page={page} size={SIZE} total={d.list.total} noun="pieces" href={(p) => `/content?show=${d.tab.id}&page=${p}`} />
    </div>
  );
}
