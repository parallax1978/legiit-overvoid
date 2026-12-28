import Link from "next/link";
import { can, context, integrationsNow, one, origin, read, standingNow, type Query } from "../../_lib/data";
import { channel } from "../../_lib/words";
import { all as rows, one as row } from "../../../db/pool";
import { paidValuesAction, reviewControlAction } from "../../actions";
import { CampaignButtons, PickCampaign } from "../../_ui/campaign-buttons";
import { attention, incidentNeed } from "../../_ui/attention";
import { Form, OpenTarget, Submit } from "../../_ui/client";
import { DecisionCard, PitchBatch } from "../../_ui/decisions";
import { PeopleAsking } from "../../_ui/asking";
import { EmailReview } from "../../_ui/email-review";
import { Icon } from "../../_ui/icons";
import { At, Badge, Card, Empty, Fold, More, PageHead, Segmented } from "../../_ui/kit";
import { AskRows, NeedRow } from "../../_ui/needs";
import { plain } from "../../_ui/format";
import { TaskCard } from "../../_ui/team-task";
import { DEPARTMENTS } from "../../../engine/team-tasks";
import { waitingCampaigns } from "../../../engine/pipeline/big-campaigns";
import { emailsToReview, peopleAsking } from "../../../web/dashboard/read";
import { assignableNames, DEPARTMENT_NAMES, isToDo, slackText, teamTasks } from "../../../web/dashboard/team";
import { TASK_ROLES } from "../../../web/dashboard/team-write";

export const metadata = { title: "Needs attention" };

const NEED: Record<string, string> = { amount: "a maximum total", currency: "a currency", locations: "the countries", schedule: "how many days to run", charges: "the charges the platform bills on top" };

/** Decisions only a person can make, apart from things that went wrong and setup that holds something back. */
export default async function Attention({ searchParams }: { searchParams: Query }) {
  const { s, now, zone } = await context();
  const view = one((await searchParams).view) === "problems" ? "problems" : "decisions";
  const { views } = await integrationsNow();
  const a = await read((c) => attention(c, s, now, views));
  // The plan and the campaigns that wait for a click (D-103), and whether new pieces wait for approval.
  const w = await read(async (c) => ({
    plan: await row<{ version: number }>(c, `select version from (select version, state from ov.strategies order by version desc limit 1) s where state = 'waiting'`),
    campaigns: await rows<{ key: string; title: string; why: string | null }>(c, `select key, coalesce(nullif(proposal->>'title', ''), title) as title, seed->>'whyNow' as why from ov.campaigns where state = 'ready' order by updated_at`),
    // The week's three big campaigns, until one is picked (D-123).
    big: await waitingCampaigns(c),
    askFirst: (await row<{ enabled: boolean }>(c, `select enabled from ov.review_controls where control = 'review_o'`))?.enabled ?? null,
    // Email drafts and jobs for the team are listed here too, so this is the one page to look at (D-119).
    emails: await emailsToReview(c),
    asking: await peopleAsking(c),
    jobs: (await teamTasks(c)).filter(isToDo),
    people: await assignableNames(c),
  }));
  const base = await origin();
  const mayChange = TASK_ROLES.some((r) => can(s, r));
  const reviewer = can(s, "reviewer");
  // What needs this reader apart from what is listed below: the same items the menu's count and the Overview show.
  const asks = (await standingNow()).needs.filter((g) => g.id !== "plan" && g.id !== "emails" && g.id !== "asking" && !g.id.startsWith("decision-") && !g.id.startsWith("campaign-"));
  const pitches = a.decisions.filter((i) => i.requirements.some((r) => r.kind === "rule_c" && r.youCanDecide));
  const planRows = (reviewer && w.big.length ? 1 : 0) + (w.plan && s.isOwner ? 1 : 0) + (reviewer ? w.campaigns.length : 0);
  const toDecide = a.decisions.length + a.proposals.length + planRows + w.emails.length + w.asking.length;
  const wrong = a.problems.length + a.incidents.length;
  return (
    <div className="page">
      <OpenTarget />
      <PageHead title="Needs attention">Only what a person has to decide or fix. Everything else keeps running.</PageHead>
      <Segmented
        label="What to show"
        current={view}
        items={[
          { id: "decisions", label: `Decisions (${toDecide})`, href: "/attention" },
          // No count: nothing under it waits for the reader, so it is not a number to work down.
          { id: "problems", label: "Problems and setup", href: "/attention?view=problems" },
        ]}
      />
      {view === "decisions" ? (
        <>
          {asks.length > 0 && (
            <section className="card home-needs needs-some" id="needs" aria-labelledby="h-asks">
              <h2 id="h-asks">
                Needs you <span className="home-count">{asks.length}</span>
              </h2>
              <AskRows needs={asks} />
            </section>
          )}
          <PickCampaign list={w.big} may={reviewer} />
          <PeopleAsking list={w.asking} may={reviewer} now={now} zone={zone} />
          {w.askFirst !== null && (
            <div className="card setting-row" id="ask-first">
              <div className="grow">
                <p className="row">
                  <strong>Approve before publishing</strong> <Badge tone={w.askFirst ? "good" : "warn"}>{w.askFirst ? "On" : "Off"}</Badge>
                </p>
                <p className="small muted">
                  {w.askFirst
                    ? "Every new post, article and email waits here for a person before it goes out."
                    : "New posts, articles and emails go out on the accounts you allowed without waiting here. Replies, changes to published content, speaking pitches and purchases still wait."}
                </p>
              </div>
              {s.isOwner && (
                <Form action={reviewControlAction} className="inline-form" label={`Approve before publishing: turn ${w.askFirst ? "off" : "on"}`} guard={false}>
                  <input type="hidden" name="control" value="review_o" />
                  <input type="hidden" name="enabled" value={w.askFirst ? "false" : "true"} />
                  <input type="hidden" name="returnTo" value="/attention" />
                  <Submit className={w.askFirst ? "btn" : "btn btn-primary"}>Turn {w.askFirst ? "off" : "on"}</Submit>
                </Form>
              )}
            </div>
          )}
          {(w.campaigns.length > 0 && reviewer) || (w.plan && s.isOwner) ? (
            <section id="plan" className="stack" aria-labelledby="h-plan">
              <h2 id="h-plan">The plan and its campaigns ({(w.plan && s.isOwner ? 1 : 0) + (reviewer ? w.campaigns.length : 0)})</h2>
              <div className="card">
                <ul className="divided">
                  {w.plan && s.isOwner && (
                    <li className="row row-between row-top">
                      <div className="grow stack-sm">
                        <p className="strong">A new plan is waiting for your approval</p>
                        <p className="small muted">Version {w.plan.version}. Nothing changes until you approve it.</p>
                      </div>
                      <Link className="btn btn-primary" href="/strategy" prefetch={false}>
                        Open the plan
                      </Link>
                    </li>
                  )}
                  {reviewer &&
                    w.campaigns.map((k) => (
                      <li key={k.key} className="stack-sm" id={`campaign-${k.key}`}>
                        <p className="strong">
                          <Link href={`/strategy/${k.key}`} prefetch={false}>
                            {k.title}
                          </Link>
                        </p>
                        {k.why && <p className="small muted">{k.why}</p>}
                        <CampaignButtons k={{ key: k.key, state: "ready", decidedAt: null }} returnTo="/attention" may />
                      </li>
                    ))}
                </ul>
              </div>
            </section>
          ) : null}
          <section id="decisions" className="stack" aria-labelledby="h-decisions">
            <h2 id="h-decisions">Decisions waiting ({a.decisions.length})</h2>
            {a.decisions.length === 0 && (
              <div className="card">
                <Empty title="No approvals waiting">Posts, replies, changes to published content, speaking pitches and purchases appear here when one needs you.</Empty>
              </div>
            )}
            <PitchBatch pitches={pitches} />
            {a.decisions.length > 0 && (
              <ol className="items stack">
                {a.decisions.map((i) => (
                  <DecisionCard key={i.id} i={i} s={s} now={now} zone={zone} />
                ))}
              </ol>
            )}
          </section>
          <EmailReview list={w.emails} may={reviewer} now={now} zone={zone} />
          {a.proposals.length > 0 && (
            <section className="stack" id="values" aria-labelledby="h-values">
              <h2 id="h-values">Ad proposals missing a value</h2>
              {a.proposals.map((p) => {
                const fields = p.needs.filter((n) => ["amount", "currency", "locations", "schedule"].includes(n));
                return (
                  <Card key={p.id} level={3} title={`${channel(p.platform)} proposal`} action={<Badge tone="warn">Needs values</Badge>}>
                    <p>Overvoid needs {p.needs.map((n) => NEED[n] ?? n).join(", ")} before this can be offered for approval. Nothing is spent until you approve the exact terms.</p>
                    {p.reason && <p className={p.needs.includes("charges") ? "notice notice-bad" : "muted"}>{p.reason}</p>}
                    {p.needs.includes("charges") && (
                      <p>
                        The owner records the share of ad spend this platform bills on top (tax and other charges) and the billing currency, with the account&apos;s own billing evidence. A rate is never assumed.{" "}
                        <More href={`/learning?view=values&key=paid.charges_on_top&scope=${encodeURIComponent(`account:${p.accountId}`)}#record`}>Record the charges</More>
                      </p>
                    )}
                    {fields.length > 0 &&
                      (can(s, "purchase_approver") ? (
                        <Form action={paidValuesAction} label={`Values for the ${channel(p.platform)} proposal`}>
                          <input type="hidden" name="proposalId" value={p.id} />
                          <div className="form-row">
                            {fields.includes("amount") && (
                              <label className="field">
                                <span className="label">Maximum total</span>
                                <input name="amount" inputMode="decimal" required />
                                <span className="hint">Including tax, other charges billed on top and any reserve</span>
                              </label>
                            )}
                            {fields.includes("currency") && (
                              <label className="field">
                                <span className="label">Currency</span>
                                <input name="currency" maxLength={3} placeholder="USD" required />
                              </label>
                            )}
                            {fields.includes("locations") && (
                              <label className="field">
                                <span className="label">Countries</span>
                                <input name="locations" placeholder="US, GB" required />
                                <span className="hint">Two-letter codes</span>
                              </label>
                            )}
                            {fields.includes("schedule") && (
                              <label className="field">
                                <span className="label">Days to run</span>
                                <input name="runDays" inputMode="numeric" required />
                              </label>
                            )}
                          </div>
                          <Submit busy="Saving…">Record values</Submit>
                        </Form>
                      ) : (
                        <p className="notice">A purchase approver or the owner records these.</p>
                      ))}
                  </Card>
                );
              })}
            </section>
          )}
          <section id="team" className="stack" aria-labelledby="h-team">
            <h2 id="h-team">Jobs for your team ({w.jobs.length})</h2>
            {w.jobs.length === 0 ? (
              <div className="card">
                <Empty title="Nothing to hand out">When something needs a person, the job appears here.</Empty>
              </div>
            ) : (
              <p className="muted">Nothing here needs your approval. Open a job, copy it and send it to the person who should do it.</p>
            )}
            <datalist id="team-people">
              {w.people.map((x) => (
                <option key={x} value={x} />
              ))}
            </datalist>
            {DEPARTMENTS.map((d) => {
              const mine = w.jobs.filter((t) => t.department === d);
              return mine.length ? (
                <div key={d} className="stack-sm" id={`for-${d}`}>
                  <h3>
                    {DEPARTMENT_NAMES[d].heading} ({mine.length})
                  </h3>
                  <div className="tasks">
                    {mine.map((t) => (
                      <TaskCard key={t.id} t={t} slack={slackText(t, base)} mayChange={mayChange} returnTo="/attention" now={now} zone={zone} />
                    ))}
                  </div>
                </div>
              ) : null;
            })}
            <p>
              <More href="/team?show=finished">Finished jobs</More>
            </p>
          </section>
        </>
      ) : (
        <>
          {wrong > 0 && (
            <Card title="Problems" id="exceptions" pad={false}>
              {a.incidents.map((i) => (
                <NeedRow key={i.id} n={incidentNeed(i)} />
              ))}
              <ul className="divided">
                {a.problems.map((e) => (
                  <li key={e.id} id={`e-${e.id}`} className="stack-sm">
                    <p className="strong">
                      <Icon name="alert" size={16} /> {e.summary}
                    </p>
                    {e.smallestFix && <p className="notice notice-warn">To fix it: {e.smallestFix}</p>}
                    {e.link && (
                      <p>
                        <Link className="btn btn-sm btn-tint" href={e.link.href} prefetch={false}>{e.link.label}</Link>
                      </p>
                    )}
                    <p className="small muted">
                      If nothing is done: {e.ifNoAnswer} · since <At iso={e.at} now={now} zone={zone} />
                    </p>
                    {Array.isArray(e.tried) && e.tried.length > 0 && (
                      <Fold summary="What Overvoid already tried">
                        <ul className="bullets small">
                          {e.tried.map((t: unknown, n: number) => (
                            <li key={n}>{plain(t)}</li>
                          ))}
                        </ul>
                      </Fold>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {a.setup.length > 0 && (
            <Card title="Setup that would unlock more" id="setup-next" action={<More href="/accounts">All accounts</More>} pad={false}>
              {a.setup.map((n) => (
                <NeedRow key={n.id} n={n} />
              ))}
            </Card>
          )}
          {wrong === 0 && (
            <div className="card">
              <Empty title="No problems right now">If something breaks that Overvoid cannot repair by itself, it appears here once, with the smallest fix.</Empty>
            </div>
          )}
        </>
      )}
    </div>
  );
}
