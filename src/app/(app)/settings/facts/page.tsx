import { can, context, one, read, type Query } from "../../../_lib/data";
import { exact } from "../../../_lib/time";
import { host } from "../../../_lib/words";
import { factAction } from "../../../actions";
import { facts } from "../../../../web/dashboard/read";
import { Form, Submit } from "../../../_ui/client";
import { At, Badge, Card, Empty, Fold, PageHead, Pager, Tabs, type Tone } from "../../../_ui/kit";

export const metadata = { title: "Facts and events" };

const STATE: Record<string, { label: string; tone: Tone }> = { verified: { label: "Verified", tone: "good" }, unverified: { label: "Not checked yet", tone: "warn" }, blocked: { label: "Blocked", tone: "bad" }, conflict: { label: "Sources disagree", tone: "bad" }, stale: { label: "Needs a new check", tone: "warn" } };
const SIZE = 20;

export default async function Facts({ searchParams }: { searchParams: Query }) {
  const q = await searchParams;
  const { s, now, zone } = await context();
  const f = await read((c) => facts(c));
  const edit = can(s, "instruction_editor");
  const kinds = { claim: f.list.filter((x) => x.kind !== "event"), event: f.list.filter((x) => x.kind === "event") };
  const kind = one(q.show) === "event" ? "event" : "claim";
  const list = kinds[kind];
  const page = Math.min(Math.max(1, Number(one(q.page)) || 1), Math.max(1, Math.ceil(list.length / SIZE)));
  return (
    <>
      <PageHead title="Facts and events">Overvoid states a claim or promotes an event only after it has read the source page and found the words there.</PageHead>
      <Card title="On record" id="facts" pad={false}>
        <div className="card-pad">
          <Tabs label="What to show" current={kind} items={[{ id: "claim", label: "Facts and claims", count: kinds.claim.length, href: "/settings/facts" }, { id: "event", label: "Events", count: kinds.event.length, href: "/settings/facts?show=event" }]} />
        </div>
        {list.length === 0 ? (
          <Empty title={kind === "event" ? "No events yet" : "No facts yet"}>{kind === "event" ? "Record one below and Overvoid checks its page before promoting it." : "Facts read from Legiit's own pages appear here."}</Empty>
        ) : (
          <ul className="items divided">
            {list.slice((page - 1) * SIZE, page * SIZE).map((x) => {
              const st = STATE[x.status] ?? { label: x.status, tone: "idle" as const };
              return (
                <li key={x.key} className="item stack-sm">
                  <div className="row row-between row-top">
                    <p className="strong grow break">{x.text}</p>
                    <Badge tone={st.tone}>{st.label}</Badge>
                  </div>
                  {x.startsAt && <p>Starts {exact(x.startsAt, zone)}</p>}
                  <p className="small muted">
                    {x.lastVerified ? (
                      <>
                        Confirmed <At iso={x.lastVerified} now={now} zone={zone} />
                      </>
                    ) : (
                      "Never confirmed"
                    )}
                    {x.sourceUrl && (
                      <>
                        {" · "}
                        <a href={x.sourceUrl} target="_blank" rel="noreferrer nofollow">
                          {host(x.sourceUrl) ?? "source"}
                        </a>
                      </>
                    )}
                    {x.recordedBy && (
                      <>
                        {" "}
                        · added by {x.recordedBy} <At iso={x.recordedAt} now={now} zone={zone} />
                      </>
                    )}
                  </p>
                  {x.note && <p className="small">{x.note}</p>}
                  <Fold summary="Details">
                    <p className="small break">
                      Key: <code>{x.key}</code>
                      {x.lastRead && (
                        <>
                          {" · "}page last read <At iso={x.lastRead} now={now} zone={zone} />
                        </>
                      )}
                      {x.sourceUrl && <> · {x.sourceUrl}</>}
                      {x.finalUrl && <> (now at {x.finalUrl})</>}
                    </p>
                  </Fold>
                </li>
              );
            })}
          </ul>
        )}
        <Pager page={page} size={SIZE} total={list.length} noun={kind === "event" ? "events" : "facts"} href={(p) => `/settings/facts?show=${kind}&page=${p}`} />
      </Card>
      {edit && (
        <>
          <Card title="Add a claim" id="new-claim">
            <Fold summary="Open the form">
              <Form action={factAction} label="Add a claim">
                <input type="hidden" name="kind" value="claim" />
                <label className="field">
                  <span className="label">Statement</span>
                  <textarea name="statement" required maxLength={1000} rows={2} />
                </label>
                <label className="field">
                  <span className="label">Source page</span>
                  <input name="sourceUrl" type="url" required placeholder="https://" />
                </label>
                <label className="field">
                  <span className="label">The words on that page that prove it</span>
                  <textarea name="excerpt" required maxLength={2000} rows={3} />
                  <span className="hint">Copy them exactly. The claim stays unused until this page shows them.</span>
                </label>
                <label className="field">
                  <span className="label">Key (optional)</span>
                  <input name="key" spellCheck={false} />
                  <span className="hint">claim.name in lower case with hyphens. Made for you when left empty. Using an existing key replaces that claim.</span>
                </label>
                <Submit>Record claim</Submit>
              </Form>
            </Fold>
          </Card>
          <Card title="Add an event" id="new-event">
            <Fold summary="Open the form">
              <Form action={factAction} label="Add an event">
                <input type="hidden" name="kind" value="event" />
                <label className="field">
                  <span className="label">Title, as its page shows it</span>
                  <input name="title" required maxLength={300} />
                </label>
                <label className="field">
                  <span className="label">Starts at</span>
                  <input name="startsAt" required spellCheck={false} placeholder="2027-03-04T12:00:00-05:00" />
                  <span className="hint">Date, time and offset from UTC, for example 2027-03-04T17:00:00Z or 2027-03-04T12:00:00-05:00</span>
                </label>
                <label className="field">
                  <span className="label">Source page</span>
                  <input name="sourceUrl" type="url" required placeholder="https://" />
                </label>
                <label className="field">
                  <span className="label">The words on that page that prove it</span>
                  <textarea name="excerpt" required maxLength={2000} rows={3} />
                </label>
                <fieldset>
                  <legend>Products it is about</legend>
                  <div className="checks">
                    {f.products.map((p) => (
                      <label key={p.id} className="check">
                        <input type="checkbox" name="product" value={p.id} /> {p.name}
                      </label>
                    ))}
                  </div>
                </fieldset>
                <label className="check">
                  <input type="checkbox" name="speakerChris" value="true" /> The page names Chris as a speaker
                </label>
                <div className="field">
                  <label className="label" htmlFor="ev-audience">
                    Email invitations go to
                  </label>
                  <select id="ev-audience" name="audience" defaultValue="">
                    <option value="">Nobody: posts only</option>
                    {f.audiences.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                  <span className="hint">Lists come from an email account&apos;s permissions.</span>
                </div>
                <label className="field">
                  <span className="label">Key (optional)</span>
                  <input name="key" spellCheck={false} />
                  <span className="hint">event.name in lower case with hyphens. Made for you when left empty.</span>
                </label>
                <Submit>Record event</Submit>
              </Form>
            </Fold>
          </Card>
        </>
      )}
    </>
  );
}
