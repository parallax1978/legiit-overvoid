import Link from "next/link";
import { can, context, integrationsNow, one, read, standingNow, type Query } from "../../_lib/data";
import { channel } from "../../_lib/words";
import { paidValuesAction } from "../../actions";
import { attention, incidentNeed } from "../../_ui/attention";
import { Form, OpenTarget, Submit } from "../../_ui/client";
import { DecisionCard, PitchBatch } from "../../_ui/decisions";
import { Icon } from "../../_ui/icons";
import { At, Badge, Card, Empty, Fold, More, PageHead, Segmented } from "../../_ui/kit";
import { AskRows, NeedRow } from "../../_ui/needs";
import { plain } from "../../_ui/format";

export const metadata = { title: "Needs attention" };

const NEED: Record<string, string> = { amount: "a maximum total", currency: "a currency", locations: "the countries", schedule: "how many days to run", charges: "the charges the platform bills on top" };

/** Decisions only a person can make, apart from things that went wrong and setup that holds something back. */
export default async function Attention({ searchParams }: { searchParams: Query }) {
  const { s, now, zone } = await context();
  const view = one((await searchParams).view) === "problems" ? "problems" : "decisions";
  const { views } = await integrationsNow();
  const a = await read((c) => attention(c, s, now, views));
  // What needs this reader apart from the decisions listed below: the same items the menu's count and the Overview show.
  const asks = (await standingNow()).needs.filter((g) => g.id !== "decisions");
  const pitches = a.decisions.filter((i) => i.requirements.some((r) => r.kind === "rule_c" && r.youCanDecide));
  const toDecide = a.decisions.length + a.proposals.length;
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
          <section id="decisions" className="stack" aria-labelledby="h-decisions">
            <h2 id="h-decisions">Decisions waiting ({a.decisions.length})</h2>
            {a.decisions.length === 0 && (
              <div className="card">
                <Empty title="No approvals waiting">Replies, changes to published content, speaking pitches and purchases appear here when one needs you.</Empty>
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
