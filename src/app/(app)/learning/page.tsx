import { can, context, one, read, type Query } from "../../_lib/data";
import { CHOICE_ORDER, choiceGroup, choiceName, choiceValue, scopeName } from "../../_lib/choices";
import { ACTION_KIND, channel, words } from "../../_lib/words";
import { choiceAction } from "../../actions";
import { CHOICE_KEYS } from "../../../core/operating-choices";
import { all } from "../../../db/pool";
import { activity, learning } from "../../../web/dashboard/read";
import { taught } from "../../../web/dashboard/teach";
import { familyName } from "../../../web/dashboard/watching";
import { Form, OpenTarget, Submit } from "../../_ui/client";
import { pct } from "../../_ui/format";
import { At, Badge, Card, count, Empty, Fold, More, PageHead, Tabs, type Tone } from "../../_ui/kit";
import { TaughtView } from "../../_ui/teach-taught";

export const metadata = { title: "Learning" };

/** What a lesson's latest re-evaluation found (D-047); none of these ends a lesson. */
const REVIEW_LABEL: Record<string, string> = {
  confirmed: "Still supported by current results",
  not_contradicted: "Current results do not contradict it",
  inconclusive: "Enough new results, but no clear difference either way, so it stays in force",
  insufficient: "Too few new results to judge, so it stays in force",
  no_recent_evidence: "No recent results, so it stays in force",
};
const LESSON: Record<string, { label: string; tone: Tone }> = { active: { label: "In use", tone: "good" }, promoted: { label: "In use everywhere", tone: "good" }, trial: { label: "Being tried", tone: "brand" }, rolled_back: { label: "Reversed", tone: "warn" }, withdrawn: { label: "Withdrawn", tone: "idle" }, replaced: { label: "Replaced", tone: "idle" }, expired: { label: "Ended", tone: "idle" } };
const BASIS: Record<string, { label: string; tone: Tone }> = { verified: { label: "Verified", tone: "good" }, trial: { label: "Limited trial", tone: "brand" }, labelled_assumption: { label: "Assumption", tone: "warn" } };
const VIEWS = ["lessons", "taught", "tests", "playbooks", "values"] as const;

/**
 * What worked, what failed, what changed because of it, what is being tested and why each operating value is what it
 * is; and, kept apart from those lessons, what people taught Overvoid themselves about writing.
 */
export default async function Learning({ searchParams }: { searchParams: Query }) {
  const q = await searchParams;
  const { s, now, zone } = await context();
  const view = VIEWS.find((v) => v === one(q.view)) ?? "lessons";
  const d = await read(async (c) => ({ l: await learning(c), t: await taught(c, now), next: (await activity(c, now)).upcoming, accounts: new Map((await all<{ id: string; display_name: string }>(c, `select id, display_name from ov.accounts`)).map((a) => [a.id, a.display_name])) }));
  const { l } = d;
  const running = l.experiments.filter((e) => e.state === "running").length;
  const groups = new Map<string, typeof l.operatingChoices>();
  for (const c of l.operatingChoices) groups.set(choiceGroup(c.key), [...(groups.get(choiceGroup(c.key)) ?? []), c]);
  const ordered = [...CHOICE_ORDER.filter((g) => groups.has(g)), ...[...groups.keys()].filter((g) => !CHOICE_ORDER.includes(g)).sort()];
  const wantKey = one(q.key);
  const wantScope = one(q.scope);
  return (
    <div className="page">
      <OpenTarget />
      <PageHead title="Learning">What real results taught Overvoid, what you taught it yourself, and what it does differently because of both.</PageHead>
      <Tabs
        label="What to show"
        current={view}
        items={[
          { id: "lessons", label: "Lessons", count: l.lessons.length, href: "/learning" },
          { id: "taught", label: "What you taught Overvoid", count: d.t.active, href: "/learning?view=taught" },
          { id: "tests", label: "Tests", count: l.experiments.length, href: "/learning?view=tests" },
          { id: "playbooks", label: "Playbooks", count: l.playbooks.length, href: "/learning?view=playbooks" },
          { id: "values", label: "Operating values", count: l.operatingChoices.length, href: "/learning?view=values" },
        ]}
      />
      {view === "lessons" && (
        <>
          <Card id="learning" title="Lessons" pad={false}>
            {l.lessons.length === 0 ? (
              <Empty title="No lessons yet">Overvoid learns only from verified real results. Nothing has gone out and been measured long enough to teach anything.</Empty>
            ) : (
              <ul className="divided">
                {l.lessons.map((x) => {
                  const st = LESSON[x.status] ?? { label: words(x.status), tone: "idle" as const };
                  return (
                    <li key={x.id} className="stack-sm">
                      <div className="row row-between row-top">
                        <p className="strong grow">{x.statement}</p>
                        <Badge tone={st.tone}>{st.label}</Badge>
                      </div>
                      <p className="small muted">
                        {scopeName(x.scope, d.accounts)} · used {count(x.applied, "time")} · learned <At iso={x.at} now={now} zone={zone} />
                      </p>
                      {x.lastReview && (
                        <p className="small">
                          {REVIEW_LABEL[x.lastReview.outcome] ?? words(x.lastReview.outcome)}
                          {x.lastReview.at ? (
                            <>
                              , checked <At iso={x.lastReview.at} now={now} zone={zone} />
                            </>
                          ) : null}
                          . {x.lastReview.detail}
                        </p>
                      )}
                      {x.history.length > 0 && (
                        <Fold summary={`History (${x.history.length})`}>
                          <ul className="timeline small">
                            {x.history.map((h, n) => (
                              <li key={n}>
                                <strong>{words(h.kind)}</strong>
                                {h.from && h.from !== h.to ? `, from ${words(h.from).toLowerCase()} to ${words(h.to ?? "").toLowerCase()}` : ""} · <At iso={h.at} now={now} zone={zone} />
                                {h.why ? <span className="muted"> · {h.why}</span> : ""}
                              </li>
                            ))}
                          </ul>
                        </Fold>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
          <Card id="next" title="What it does next" action={<More href="/activity?view=upcoming">Everything coming up</More>} pad={false}>
            {d.next.length === 0 ? (
              <Empty title="Nothing is scheduled">The search goes on. Nothing is published just to fill a gap.</Empty>
            ) : (
              <ul className="divided">
                {d.next.slice(0, 8).map((u) => (
                  <li key={u.id}>
                    <strong>
                      {u.followUp ? "Follow-up" : (ACTION_KIND[u.kind] ?? words(u.kind))} on {channel(u.channel)}
                    </strong>
                    , {u.at ? <At iso={u.at} now={now} zone={zone} /> : "when its checks pass"}
                    {u.angle && <span className="muted"> · {u.angle}</span>}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
      {view === "taught" && <TaughtView t={d.t} me={s.userId} mayTeach={can(s, "instruction_editor")} now={now} zone={zone} />}
      {view === "tests" && (
        <Card id="tests" title={running ? `Tests (${running} running)` : "Tests"} pad={false}>
          {l.experiments.length === 0 ? (
            <Empty title="No tests yet">When evidence is thin, Overvoid tries something on a small scale first and keeps it only if real results are better.</Empty>
          ) : (
            <ul className="divided">
              {l.experiments.map((e) => (
                <li key={e.id} className="stack-sm">
                  <div className="row row-between row-top">
                    <p className="strong grow">{e.hypothesis}</p>
                    <Badge tone={e.state === "running" ? "brand" : e.comparison?.verdict === "improved" ? "good" : e.comparison?.verdict === "losing" ? "warn" : "idle"}>
                      {e.state === "running" ? "Running" : e.comparison?.verdict === "improved" ? "Better" : e.comparison?.verdict === "losing" ? "Worse, stopped" : e.state === "decided" ? "No clear answer" : words(e.state)}
                    </Badge>
                  </div>
                  <p>
                    {e.state === "running"
                      ? `Limited to ${e.result?.bound ?? "a few"} items until verified results decide it.`
                      : e.state === "decided"
                        ? `${e.result?.scale ? "Kept and used more widely" : "Not used further"}, on ${count(Number(e.result?.n ?? 0), "verified outcome")}.${e.result?.why ? ` ${e.result.why}` : ""}`
                        : words(e.state)}
                  </p>
                  {e.comparison && <p className="small muted">Measured: {e.comparison.label}.</p>}
                  {e.decisionAt && (
                    <p className="small muted">
                      {e.state === "running" ? "Decision due" : "Decided"} <At iso={e.decisionAt} now={now} zone={zone} />
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      {view === "playbooks" && (
        <Card id="playbooks" title="Playbook versions" pad={false}>
          {l.playbooks.length === 0 ? (
            <Empty title="No playbooks yet">A playbook is the set of steps Overvoid follows for one kind of work.</Empty>
          ) : (
            <ul className="divided">
              {l.playbooks.map((p, n) => {
                const st = LESSON[p.status] ?? { label: words(p.status), tone: "idle" as const };
                return (
                  <li key={n} className="row row-between">
                    <span>
                      <span className="strong">{p.name}</span>
                      <br />
                      <span className="small muted">
                        {familyName(p.family)} · version {p.version}
                        {p.rolloutShare !== null ? ` · used for ${pct(p.rolloutShare)} of new work` : ""} · <At iso={p.at} now={now} zone={zone} />
                      </span>
                    </span>
                    <Badge tone={st.tone}>{st.label}</Badge>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      )}
      {view === "values" && (
        <>
          <p className="muted">Every limit and timing Overvoid uses, and what it rests on. Learning keeps adjusting them from verified results.</p>
          {ordered.map((g) => (
            <Card key={g} id={`v-${g.toLowerCase().replace(/\W+/g, "-")}`} title={g} pad={false}>
              {groups.get(g)!.length > 6 && <p className="card-pad muted small">{groups.get(g)!.length} values. Open one to see its basis.</p>}
              <ul className={groups.get(g)!.length > 6 ? "divided tall" : "divided"} tabIndex={groups.get(g)!.length > 6 ? 0 : undefined} aria-label={g}>
                {groups.get(g)!.map((c) => (
                  <li key={`${c.key}:${c.scope}`} className="stack-sm">
                    <div className="choice-line">
                      <span className="choice-name">
                        <span className="strong">{choiceName(c.key)}</span>
                        <br />
                        <span className="small muted">{scopeName(c.scope, d.accounts)}</span>
                      </span>
                      <span className="choice-value">
                        <span className="strong num">{choiceValue(c.value, c.unit)}</span>
                        <Badge tone={BASIS[c.status]?.tone}>{BASIS[c.status]?.label ?? words(c.status)}</Badge>
                      </span>
                    </div>
                    <Fold summary="Why this value">
                      <div className="small stack-sm">
                        <p>{c.rationale}</p>
                        {c.uncertainty && <p>What is uncertain: {c.uncertainty}</p>}
                        {c.changeTrigger && <p>It changes when: {c.changeTrigger}</p>}
                        <p className="muted">
                          Recorded as <code>{c.key}</code>, version {c.version}
                        </p>
                      </div>
                    </Fold>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
          {s.isOwner && (
            <Card id="record" title="Record a value yourself">
              <Fold summary="Open the form" id="record-form" open={!!wantKey}>
                <Form action={choiceAction} label="Record an operating value">
                  <input type="hidden" name="returnTo" value="/learning?view=values" />
                  <p className="muted">A value needs a reason. Say how you arrived at it, what would change it and how sure you are. A verified or trial value also needs a dated source or your own data.</p>
                  <div className="form-row">
                    <div className="field">
                      <label className="label" htmlFor="oc-key">Choice</label>
                      <select id="oc-key" name="key" required defaultValue={wantKey && (CHOICE_KEYS as readonly string[]).includes(wantKey) ? wantKey : undefined}>
                        {[...new Set(CHOICE_KEYS.map(choiceGroup))].map((g) => (
                          <optgroup key={g} label={g}>
                            {CHOICE_KEYS.filter((k) => choiceGroup(k) === g).map((k) => (
                              <option key={k} value={k}>
                                {choiceName(k)} ({k})
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                    </div>
                    <label className="field">
                      <span className="label">Applies to (scope)</span>
                      <input name="scope" defaultValue={wantScope && /^[\w:.-]{1,120}$/.test(wantScope) ? wantScope : "global"} required spellCheck={false} />
                      <span className="hint">global, or for example account:your-account</span>
                    </label>
                  </div>
                  <div className="form-row">
                    <label className="field">
                      <span className="label">Value</span>
                      <input name="value" required spellCheck={false} />
                      {wantKey === "paid.charges_on_top" && <span className="hint">{`For example {"share": 0.08, "currency": "USD"}`}</span>}
                    </label>
                    <label className="field">
                      <span className="label">Unit</span>
                      <input name="unit" required />
                    </label>
                    <div className="field">
                      <label className="label" htmlFor="oc-status">Status</label>
                      <select id="oc-status" name="status" defaultValue="labelled_assumption">
                        <option value="labelled_assumption">labelled assumption</option>
                        <option value="trial">limited trial</option>
                        <option value="verified">verified</option>
                      </select>
                    </div>
                  </div>
                  <label className="field">
                    <span className="label">Reason</span>
                    <textarea name="rationale" rows={3} />
                  </label>
                  <div className="form-row">
                    <label className="field">
                      <span className="label">How you worked it out</span>
                      <input name="method" />
                    </label>
                    <label className="field">
                      <span className="label">What would change it</span>
                      <input name="changeTrigger" />
                    </label>
                  </div>
                  <div className="form-row">
                    <label className="field">
                      <span className="label">How uncertain it is</span>
                      <input name="uncertainty" />
                    </label>
                    <label className="field">
                      <span className="label">Where it holds</span>
                      <input name="applicability" />
                    </label>
                  </div>
                  <fieldset>
                    <legend>Outside source</legend>
                    <div className="form-row">
                      <div className="field">
                        <label className="label" htmlFor="oc-source-kind">Kind</label>
                        <select id="oc-source-kind" name="sourceKind" defaultValue="providerRequirements">
                          <option value="providerRequirements">provider requirement</option>
                          <option value="research">research</option>
                        </select>
                      </div>
                      <label className="field">
                        <span className="label">Source page</span>
                        <input name="sourceUrl" placeholder="https://" />
                      </label>
                      <label className="field">
                        <span className="label">Source title</span>
                        <input name="sourceTitle" />
                      </label>
                      <label className="field">
                        <span className="label">Read on</span>
                        <input name="sourceReadAt" placeholder="YYYY-MM-DD" />
                      </label>
                    </div>
                  </fieldset>
                  <fieldset>
                    <legend>Your own data</legend>
                    <div className="form-row">
                      <label className="field">
                        <span className="label">Metric</span>
                        <input name="fpMetric" />
                      </label>
                      <label className="field">
                        <span className="label">Window</span>
                        <input name="fpWindow" />
                      </label>
                      <label className="field">
                        <span className="label">Observations</span>
                        <input name="fpN" inputMode="numeric" />
                      </label>
                      <label className="field">
                        <span className="label">What it showed</span>
                        <input name="fpSummary" />
                      </label>
                    </div>
                  </fieldset>
                  <fieldset>
                    <legend>Only for a trial</legend>
                    <div className="form-row">
                      <label className="field">
                        <span className="label">Trial bound</span>
                        <input name="trialBound" />
                      </label>
                      <label className="field">
                        <span className="label">Trial expires</span>
                        <input name="trialExpiresAt" placeholder="YYYY-MM-DD" />
                      </label>
                    </div>
                  </fieldset>
                  <Submit>Record this version</Submit>
                </Form>
              </Fold>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
