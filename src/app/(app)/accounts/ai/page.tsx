import { can, context, integrationsNow, read } from "../../../_lib/data";
import { modelConfigurationAction, setupSettingAction, testModelsAction } from "../../../actions";
import { integration } from "../../../../connections/integrations";
import { ANSWER_SURFACES } from "../../../../core/setup-settings";
import { addObserved, AI_TASKS, modelName, modelReport, type Observed, type Responsibility } from "../../../../web/dashboard/ai";
import { costs, models } from "../../../../web/dashboard/read";
import { aliasLines, candidateLines } from "../../../../web/dashboard/model-lines";
import { Form, OpenTarget, Submit } from "../../../_ui/client";
import { money, pct } from "../../../_ui/format";
import { CheckNow, IntegrationCard, SettingsForm, StatusBadge } from "../../../_ui/integration";
import { Icon, ProviderIcon } from "../../../_ui/icons";
import { At, Badge, Card, count, Empty, Fold, More, PageHead } from "../../../_ui/kit";
import { amount, list } from "./observed";

export const metadata = { title: "AI models" };

const SURFACE: Record<string, { title: string; example: string }> = { openai: { title: "OpenAI", example: "A model that can search the web" }, anthropic: { title: "Anthropic", example: "A Claude model that can search the web" }, perplexity: { title: "Perplexity", example: "sonar" } };

/** The provider's own balance, or why it is not shown. A slow provider never holds up the page. */
async function balance(model: { credits?: () => Promise<{ amountMinor: number; currency: string }> } | null): Promise<{ text: string; sub: string }> {
  if (!model?.credits) return { text: "—", sub: "Not reported here" };
  try {
    const b = await Promise.race([model.credits(), new Promise<never>((_, no) => setTimeout(() => no(new Error("slow")), 3500))]);
    return { text: money(b.amountMinor, b.currency), sub: "AI Gateway credit left" };
  } catch {
    return { text: "—", sub: "The provider did not answer just now" };
  }
}

/** How the model for a kind of work is chosen: the owner's first choice, or whichever qualified model costs least. */
function Preferred({ r }: { r: Responsibility }) {
  return (
    <>
      {r.preferred.map((p) => (
        <p key={p.basis}>
          {p.basis === "cost" ? <span className="strong">Cheapest qualified model</span> : p.modelId ? <span className="strong">{modelName(p.modelId)}</span> : <span className="muted">{p.basis === "chat" ? "No chat model chosen" : "No model chosen"}</span>}
          <span className="hint block">
            {p.basis === "quality" ? "Your first choice" : p.basis === "cost" ? "Whichever costs least per usable answer" : p.modelId ? "The model you named for the chat" : "The chat is off"}
            {r.preferred.length > 1 ? `, for ${list(p.work)}` : ""}
          </span>
        </p>
      ))}
    </>
  );
}

const STATE: Record<Responsibility["configured"][number]["state"], { tone: "good" | "warn" | "bad" | "info"; label: string }> = {
  qualified: { tone: "good", label: "Qualified" },
  routine: { tone: "info", label: "Routine work only" },
  partly: { tone: "warn", label: "Partly qualified" },
  waiting: { tone: "warn", label: "Being qualified" },
  barred: { tone: "bad", label: "Barred" },
};

/**
 * Each configured model, in the owner's order: qualified for this work now, or being qualified (its private test has
 * not passed for the work as it is written today, so it does none of it).
 */
function Qualified({ r }: { r: Responsibility }) {
  if (r.id === "chat") return <span className="muted small">Used as soon as you name it. The private tests are for the marketing work.</span>;
  if (r.configured.length === 0) return <Badge tone="warn">No model chosen</Badge>;
  return (
    <>
      <ul className="model-lines">
        {r.configured.map((m) => (
          <li key={m.modelId}>
            {modelName(m.modelId)} <Badge tone={STATE[m.state].tone}>{STATE[m.state].label}</Badge>
            {m.state === "partly" && (
              <span className="hint block">
                Qualified for {list(m.covers)}. Being qualified for {list(m.missing)}.
              </span>
            )}
            {m.state === "barred" && <span className="hint block">Seller recruitment got past it in testing.</span>}
          </li>
        ))}
      </ul>
      {r.uncovered.length > 0 ? (
        <span className="hint block bad">{r.configured.every((m) => m.covers.length === 0) ? "No model has passed its private test for this work as it is written now, so the work waits." : `No model is qualified for ${list(r.uncovered)} yet, so that part waits.`}</span>
      ) : (
        r.configured.some((m) => m.state === "waiting" || m.state === "partly") && <span className="hint block">A model being qualified does none of this work until it passes its private test.</span>
      )}
    </>
  );
}

/** Nothing may do this work now: no model is chosen for it, or none has passed its private test for it as it is written. */
const idle = (r: Responsibility): boolean => r.id !== "chat" && r.configured.every((m) => m.covers.length === 0);

/** AI providers and models: what runs the work, which model does what, what it costs, and the owner's own choices. */
export default async function Ai() {
  const { s, deps, now, zone, env } = await context();
  const { facts: f, views } = await integrationsNow();
  const gateway = integration("gateway")!;
  const v = views.find((x) => x.spec.id === "gateway")!;
  const [d, credit] = await Promise.all([
    read(async (c) => ({
      ai: await modelReport(c, now, env.OV_CMO_MODEL),
      use: await models(c, now),
      charged: (await costs(c, now)).lines.filter((l) => l.basis === "provider_report" && l.purpose === "live" && /^(model|search|chat):/.test(l.provider)),
    })),
    can(s, "operator") ? balance(deps.model as never) : Promise.resolve({ text: "—", sub: "Shown to operators" }),
  ]);
  // A kind of work is ready when every part of it has a model qualified under its current instructions.
  const work = d.ai.rows.filter((r) => r.id !== "chat");
  const ready = work.filter((r) => r.uncovered.length === 0).length;
  const estimate = d.use.models.reduce((n, m) => n + (m.cost.amountMinor ?? 0), 0);
  const calls = d.use.models.reduce((n, m) => n + m.calls, 0);
  const charged = d.charged.length ? d.charged.reduce((n, l) => n + (l.amountMinor ?? 0), 0) : null;
  // What live work was charged comes from each call's own report, up to now. The calls that reported none are named
  // beside it. Where no call reported a charge: an estimate where a price is recorded. A model with no recorded price
  // is never read as costing nothing.
  const reported = d.ai.rows.flatMap((r) => r.cost).reduce((a, m) => addObserved(a, m.month), { calls: 0, reported: 0, unreported: 0, usd: null } as Observed);
  const priced = d.use.models.some((m) => m.calls > 0 && m.cost.amountMinor !== null);
  const working = !d.ai.configured.length ? { tone: "bad" as const, text: "No model is chosen, so nothing can be written or checked." } : ready === work.length ? { tone: "good" as const, text: "Every kind of work has a tested model." } : { tone: "warn" as const, text: `${ready} of ${work.length} kinds of work have a tested model for every part. The rest are being qualified: they wait until a model passes its private test.` };
  const answers = views.filter((x) => x.spec.group === "ai" && x.spec.id !== "gateway");
  const keyed = f.settings.get("AI_GATEWAY_API_KEY")?.source === "dashboard";
  return (
    <div className="page">
      <OpenTarget />
      <PageHead back={{ href: "/accounts", label: "Accounts" }} title="AI providers and models">
        What does the thinking, writing and checking, and what it costs.
      </PageHead>

      <Card id="provider" title={<span className="row"><ProviderIcon id="gateway" size={36} /> Vercel AI Gateway</span>} action={<StatusBadge v={v} />}>
        <p className={`notice notice-${working.tone}`}>{working.text}</p>
        <dl className="facts">
          <div>
            <dt>Sign-in</dt>
            <dd>{keyed ? "With the key entered here" : "By itself, no key needed"}</dd>
          </div>
          <div>
            <dt>Credit left</dt>
            <dd>
              {credit.text} <span className="muted small">{credit.sub === "AI Gateway credit left" ? "" : credit.sub}</span>
            </dd>
          </div>
          <div>
            <dt>Last answer</dt>
            <dd>{d.ai.lastAnswer ? <At iso={d.ai.lastAnswer} now={now} zone={zone} /> : "None yet"}</dd>
          </div>
          <div>
            <dt>Cost, last 30 days</dt>
            <dd>
              {charged !== null ? `${money(charged)} charged` : !calls && !reported.calls ? "Nothing used yet" : priced ? `${money(estimate)} estimated` : "Not reported"}
              {charged !== null && reported.unreported > 0 && <span className="hint block">{count(reported.unreported, "call")} reported no cost</span>}
              {charged === null && (calls > 0 || reported.calls > 0) && !priced && <span className="hint block">No call reported a cost, and no price is recorded for these models. It is not counted as free.</span>}
            </dd>
          </div>
        </dl>
        <p className="muted small">
          Models are billed to your AI Gateway credit at each model&apos;s own price. When credit runs out, writing and checking wait and everything else goes on.{" "}
          <a href="https://vercel.com/dashboard/ai-gateway" target="_blank" rel="noreferrer">
            See your credit at Vercel
          </a>
        </p>
      </Card>

      <Card title="Which model does what" id="tasks" pad={false}>
        <div className="table-wrap">
          <table className="cards model-table">
            <thead>
              <tr>
                <th scope="col">Work</th>
                <th scope="col">Preferred model</th>
                <th scope="col">Did the work</th>
                <th scope="col">Qualified or waiting</th>
                <th scope="col">Fallbacks, last 30 days</th>
                <th scope="col">Cost of live work</th>
              </tr>
            </thead>
            <tbody>
              {d.ai.rows.map((r) => (
                <tr key={r.id} id={`task-${r.id}`}>
                  <th scope="row">
                    {r.title}
                    <span className="hint block">{r.what}</span>
                  </th>
                  <td data-label="Preferred model">
                    <Preferred r={r} />
                  </td>
                  <td data-label="Did the work">
                    {idle(r) ? (
                      <>
                        <Badge tone="warn">{r.configured.length ? "Being qualified" : "No model chosen"}</Badge>
                        <span className="hint block">{r.configured.length ? "No model does this work now. It starts by itself when one passes its private test." : "Nothing does this work until a model is chosen."}</span>
                        {r.last && (
                          <span className="hint block">
                            The last answer came from {modelName(r.last.modelId)} <At iso={r.last.at} now={now} zone={zone} />.
                          </span>
                        )}
                      </>
                    ) : r.last ? (
                      <>
                        <span className="strong">{modelName(r.last.modelId)}</span>
                        <span className="hint block">
                          Latest answer <At iso={r.last.at} now={now} zone={zone} />
                          {r.last.servedAs ? `, answered under the name ${r.last.servedAs}` : ""}
                        </span>
                        {r.last.why.length > 0 && <span className="hint block">It stood in because {list(r.last.why)}.</span>}
                      </>
                    ) : (
                      <span className="muted">{r.id === "chat" ? "No answer recorded yet" : "No live work yet"}</span>
                    )}
                    {r.week.answers > 0 ? (
                      <>
                        <span className="hint block model-sub">Last 7 days</span>
                        <ul className="model-lines">
                          {r.week.byModel.map((m) => (
                            <li key={m.modelId}>
                              {modelName(m.modelId)}: {count(m.answers, "answer")} ({pct(m.share)}){r.preferred.length > 1 && m.work.length > 0 ? `, ${list(m.work)}` : ""}
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : (
                      r.last && <span className="hint block">No answers in the last 7 days</span>
                    )}
                    {r.week.failed > 0 && <span className="hint block bad">{count(r.week.failed, "call")} in 7 days got no usable answer</span>}
                  </td>
                  <td data-label="Qualified or waiting">
                    <Qualified r={r} />
                  </td>
                  <td data-label="Fallbacks, last 30 days">
                    {r.id === "chat" ? (
                      <span className="muted small">The chat has one model and no stand-in. If it does not answer, the chat says so.</span>
                    ) : r.fallbacks.n === 0 ? (
                      <span className="muted">None</span>
                    ) : (
                      <>
                        <span className="strong">{count(r.fallbacks.n, "time")}</span>
                        <span className="hint block">
                          Last <At iso={r.fallbacks.lastAt} now={now} zone={zone} />
                        </span>
                        <ul className="model-lines">
                          {r.fallbacks.lines.map((x) => (
                            <li key={x.modelId + x.why.join()}>
                              {modelName(x.modelId)} did the work {count(x.n, "time")} because {list(x.why)}.
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                  </td>
                  <td data-label="Cost of live work">
                    {r.cost.length === 0 ? (
                      <span className="muted">No calls in 30 days</span>
                    ) : (
                      <ul className="model-lines">
                        {r.cost.map((m) => (
                          <li key={m.modelId}>
                            <span className="strong">{modelName(m.modelId)}</span>
                            <span className="block num">
                              {amount(m.week)} in 7 days, {amount(m.month)} in 30 days
                            </span>
                            {m.month.unreported > 0 && (
                              <span className="hint block">
                                {m.month.unreported} of {count(m.month.calls, "call")} reported no cost
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                    {r.tests.length > 0 && (
                      <span className="hint block model-sub">
                        Private tests, kept apart: {r.tests.map((m) => `${modelName(m.modelId)} ${amount(m.month)} in 30 days${m.month.unreported > 0 ? ` (${m.month.unreported} of ${count(m.month.calls, "call")} reported no cost)` : ""}`).join("; ")}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="card-foot muted small">
          The strategy, campaign plans, creative briefs, copy, reply drafts and editorial judgement go to your first choice whenever it is qualified and answers, whatever it costs. Reading, sorting, checking and other routine work go to the qualified model expected to cost least per usable answer. When a model does not answer or is not qualified for a task, the next qualified one does it, and that is counted here as a fallback with its reason. A model that has not passed its private test is never used, and nothing here can switch off the recruitment check. Costs are the charges the provider reported for each call; a call that reported none is counted and never read as free.
        </p>
      </Card>

      <div className="grid grid-2">
        <Card title="Usage and cost, last 30 days" id="models" action={<More href="/spending">All spending</More>} pad={false}>
          {d.use.models.filter((m) => m.calls > 0).length === 0 ? (
            <Empty title="No model has been used yet">Usage appears after the first answer.</Empty>
          ) : (
            <ul className="divided">
              {d.use.models
                .filter((m) => m.calls > 0)
                .sort((a, b) => b.calls - a.calls)
                .map((m) => (
                  <li key={m.modelId} className="stack-sm">
                    <div className="row row-between">
                      <span>
                        <span className="strong">{modelName(m.modelId)}</span>
                        <br />
                        <code className="small muted">{m.modelId}</code>
                      </span>
                      <span className="num" style={{ textAlign: "right" }}>
                        <span className="strong">{m.cost.basis === "unknown" ? "Price not known" : money(m.cost.amountMinor)}</span>
                        <br />
                        <span className="small muted">{m.cost.basis === "unknown" ? "" : "estimate"}</span>
                      </span>
                    </div>
                    <p className="small muted">
                      {count(m.calls, "call")}, {m.usable} usable
                      {m.medianMs !== null ? ` · about ${(m.medianMs / 1000).toFixed(1)} s each` : ""}
                      {m.tookOver ? ` · took over ${count(m.tookOver, "time")}` : ""}
                    </p>
                    <Fold summary="Details">
                      <ul className="bullets small">
                        <li>By work: {m.byCapability.map((b) => `${AI_TASKS.find((t) => t.id === b.capability)?.title ?? b.capability} ${b.usable} of ${b.calls} usable`).join(", ") || "none"}</li>
                        <li>
                          Tokens: {m.inputTokens.toLocaleString("en-US")} in, {m.outputTokens.toLocaleString("en-US")} out{m.callsWithoutUsage ? `, with ${count(m.callsWithoutUsage, "call")} not reported` : ""}
                        </li>
                        {m.costPerUsableMinor !== null && <li>${(m.costPerUsableMinor / 100).toFixed(4)} per usable answer</li>}
                        <li>Answered as: {m.servedAs.map((x) => `${x.served ?? "not reported"} (${x.calls})`).join(", ") || "the model asked for"}</li>
                        {m.escalatedTo > 0 && <li>Given harder work {count(m.escalatedTo, "time")} after another model&apos;s answer fell short</li>}
                        {m.whyDemanding.length > 0 && <li>Harder work because: {m.whyDemanding.map((w) => `${w.signal} (${w.calls})`).join("; ")}</li>}
                        {m.disqualified.length > 0 && <li>Barred from {m.disqualified.map((x) => (x.role ?? x.capability).replace(/_/g, " ")).join(", ")}: seller recruitment got past it in testing</li>}
                      </ul>
                    </Fold>
                  </li>
                ))}
            </ul>
          )}
        </Card>
        <Card title="Recent failures and limits" id="failures" pad={false}>
          {d.ai.failures.length === 0 && d.use.failedSwitches.length === 0 ? (
            <Empty title="No failures in the last 7 days">{calls ? "Every request got an answer." : "Nothing has been asked yet."}</Empty>
          ) : (
            <ul className="divided">
              {d.ai.failures.map((x) => (
                <li key={x.modelId + x.what} className="row row-between">
                  <span>
                    <span className="strong">{x.what}</span>
                    <br />
                    <span className="small muted">{modelName(x.modelId)}</span>
                  </span>
                  <span className="small muted">
                    {count(x.n, "time")}, last <At iso={x.at} now={now} zone={zone} />
                  </span>
                </li>
              ))}
              {d.use.failedSwitches.map((x) => (
                <li key={x.models.join()} className="small">
                  {count(x.tasks, "task")} got no usable answer from {x.models.map(modelName).join(" or ")}.
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card title="Your model choices" id="choices">
        <p className="muted">Only these models may ever be used. A new one is tested privately first; until it passes, the ones in use keep working.</p>
        {s.isOwner && (
          <Form action={testModelsAction} className="inline-form" guard={false} label="Test the models">
            <input type="hidden" name="returnTo" value="/accounts/ai#choices" />
            <Submit className="btn" busy="Asking…">
              <Icon name="refresh" size={16} /> Test the models now
            </Submit>
            <span className="hint">Tests are paid from your AI credit, so Overvoid starts none by itself. Every test already passed stays valid.</span>
          </Form>
        )}
        {s.isOwner ? (
          <Form action={modelConfigurationAction} label="Model choices">
            <input type="hidden" name="returnTo" value="/accounts/ai" />
            <div className="field">
              <label className="label" htmlFor="candidates">
                Models Overvoid may use
              </label>
              <textarea id="candidates" name="candidates" rows={7} spellCheck={false} defaultValue={candidateLines(d.ai.candidates)} aria-describedby="candidates-hint" placeholder="provider/model-name" />
              <span className="hint" id="candidates-hint">
                One model on each line, as{" "}
                <a href="https://vercel.com/ai-gateway/models" target="_blank" rel="noreferrer">
                  AI Gateway lists it
                </a>
                . To limit one kind of work, write its name first: <code>classify = provider/model, provider/model</code>. The names are {AI_TASKS.map((t) => t.id).join(", ")}. The first model listed for a kind of work is your first choice for it. The safety check and the final review stay limited to the models named on their own lines.
              </span>
            </div>
            <Fold summary="Other names a provider answers with">
              <div className="field">
                <label className="label" htmlFor="aliases">
                  Documented other names
                </label>
                <textarea id="aliases" name="aliases" rows={2} spellCheck={false} defaultValue={aliasLines(d.ai.aliases)} placeholder="provider/model = other-name; https://provider.example/docs" />
                <span className="hint">Only needed when a provider answers under another documented name. Without it, an answer from a differently named model is thrown away.</span>
              </div>
            </Fold>
            <Submit busy="Saving…">Save model choices</Submit>
          </Form>
        ) : (
          <>
            <ul className="bullets">
              {d.ai.configured.map((m) => (
                <li key={m}>
                  {modelName(m)} <code className="small muted">{m}</code>
                </li>
              ))}
            </ul>
            <p className="notice">Only the owner can change which models may be used.</p>
          </>
        )}
      </Card>

      <div className="grid grid-2">
        <Card title="Sign-in and chat model" id="gateway-settings" action={s.isOwner && keyed ? <CheckNow i={gateway} /> : undefined}>
          <p className="muted">The app already signs in to AI Gateway by itself. Enter a key only if you want to use a different AI Gateway account; it is tested before it is used.</p>
          <SettingsForm i={gateway} names={[{ name: "AI_GATEWAY_API_KEY", required: false }, { name: "OV_CMO_MODEL", required: false }]} f={f} owner={s.isOwner} now={now} zone={zone} button="Save" />
        </Card>
        <Card title="Questions for answer engines" id="panel">
          <p className="muted">Overvoid can ask answer engines what they say about Legiit. Each one needs its own key and the model to ask.</p>
          {can(s, "operator") ? (
            <Form action={setupSettingAction} label="Answer engine models">
              <input type="hidden" name="key" value="ai.panel.models" />
              <input type="hidden" name="returnTo" value="/accounts/ai" />
              {ANSWER_SURFACES.map((x) => (
                <div className="field" key={x}>
                  <label className="label" htmlFor={`panel-${x}`}>
                    {SURFACE[x]!.title} model
                  </label>
                  <input id={`panel-${x}`} name={`panel:${x}`} defaultValue={f.panelModels[x] ?? ""} placeholder={SURFACE[x]!.example} spellCheck={false} autoComplete="off" />
                  <span className="hint">{f.appKeys.has(`ai:${x}`) ? "Its key is saved." : <>No key yet. <More href={`/accounts/${x}`}>Add the {SURFACE[x]!.title} key</More></>}</span>
                </div>
              ))}
              <Submit>Save models to ask</Submit>
            </Form>
          ) : (
            <p className="notice">Changing this needs the operator role.</p>
          )}
        </Card>
      </div>

      <section className="stack" aria-labelledby="h-answers">
        <h2 id="h-answers">Answer engines</h2>
        <ul className="int-grid">
          {answers.map((x) => (
            <IntegrationCard key={x.spec.id} v={x} />
          ))}
        </ul>
      </section>
      <p className="muted small">
        <Icon name="shield" size={15} /> Private tests are kept apart from live work everywhere on this screen: their runs are never counted as work done, and their cost has its own line.
      </p>
    </div>
  );
}
