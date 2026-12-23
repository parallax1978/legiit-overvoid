import { can, context, integrationsNow, read } from "../../../_lib/data";
import { modelConfigurationAction, setupSettingAction } from "../../../actions";
import { integration } from "../../../../connections/integrations";
import { ANSWER_SURFACES } from "../../../../core/setup-settings";
import { AI_TASKS, aiTasks, modelName } from "../../../../web/dashboard/ai";
import { costs, models } from "../../../../web/dashboard/read";
import { aliasLines, candidateLines } from "../../../../web/dashboard/model-lines";
import { Form, OpenTarget, Submit } from "../../../_ui/client";
import { money } from "../../../_ui/format";
import { CheckNow, IntegrationCard, SettingsForm, StatusBadge } from "../../../_ui/integration";
import { Icon, ProviderIcon } from "../../../_ui/icons";
import { At, Badge, Card, count, Empty, Fold, More, PageHead } from "../../../_ui/kit";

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

/** AI providers and models: what runs the work, which model does what, what it costs, and the owner's own choices. */
export default async function Ai() {
  const { s, deps, now, zone } = await context();
  const { facts: f, views } = await integrationsNow();
  const gateway = integration("gateway")!;
  const v = views.find((x) => x.spec.id === "gateway")!;
  const [d, credit] = await Promise.all([
    read(async (c) => ({
      ai: await aiTasks(c, now),
      use: await models(c, now),
      charged: (await costs(c, now)).lines.filter((l) => l.basis === "provider_report" && l.purpose === "live" && /^(model|search|chat):/.test(l.provider)),
    })),
    can(s, "operator") ? balance(deps.model as never) : Promise.resolve({ text: "—", sub: "Shown to operators" }),
  ]);
  const ready = d.ai.tasks.filter((t) => t.qualified.length > 0).length;
  const estimate = d.use.models.reduce((n, m) => n + (m.cost.amountMinor ?? 0), 0);
  const calls = d.use.models.reduce((n, m) => n + m.calls, 0);
  const charged = d.charged.length ? d.charged.reduce((n, l) => n + (l.amountMinor ?? 0), 0) : null;
  const working = !d.ai.configured.length ? { tone: "bad" as const, text: "No model is chosen, so nothing can be written or checked." } : ready === d.ai.tasks.length ? { tone: "good" as const, text: "Every kind of work has a tested model." } : { tone: "warn" as const, text: `${ready} of ${d.ai.tasks.length} kinds of work have a tested model. The rest wait until one passes.` };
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
            <dd>{charged !== null ? `${money(charged)} charged` : calls ? `${money(estimate)} estimated` : "Nothing used yet"}</dd>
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
          <table className="cards">
            <thead>
              <tr>
                <th scope="col">Work</th>
                <th scope="col">Used last</th>
                <th scope="col">Qualified, in your order</th>
                <th scope="col">Last 7 days</th>
              </tr>
            </thead>
            <tbody>
              {d.ai.tasks.map((t) => (
                <tr key={t.id}>
                  <th scope="row">
                    {t.title}
                    <span className="hint" style={{ display: "block" }}>
                      {t.what}
                    </span>
                  </th>
                  <td data-label="Used last">
                    {t.last ? (
                      <>
                        {modelName(t.last.modelId)}
                        <span className="hint" style={{ display: "block" }}>
                          <At iso={t.last.at} now={now} zone={zone} />
                        </span>
                      </>
                    ) : (
                      <span className="muted">Not used yet</span>
                    )}
                  </td>
                  <td data-label="Qualified">
                    {t.qualified.length ? (
                      <span className="row">
                        {t.qualified.map((q) => (
                          <Badge key={q.modelId} tone="good" icon="check">
                            {modelName(q.modelId)}
                            {!q.demanding && " (simple work)"}
                          </Badge>
                        ))}
                      </span>
                    ) : (
                      <Badge tone="warn">None yet</Badge>
                    )}
                    {t.waiting.length > 0 && (
                      <span className="hint" style={{ display: "block" }}>
                        Not qualified for this: {t.waiting.map(modelName).join(", ")}
                      </span>
                    )}
                  </td>
                  <td data-label="Last 7 days">
                    {t.week.calls ? count(t.week.calls, "answer") : <span className="muted">None</span>}
                    {t.week.failed > 0 && <span className="hint bad" style={{ display: "block" }}>{t.week.failed} failed</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="card-foot muted small">
          For each task Overvoid takes the qualified model expected to cost least per good answer. If it fails or is busy, the next qualified one takes over. A model that has not passed the private tests is never used, and nothing here can switch off the recruitment check.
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
                . To limit one kind of work, write its name first: <code>classify = provider/model, provider/model</code>. The names are {AI_TASKS.map((t) => t.id).join(", ")}. The safety check and the final review stay limited to the models named on their own lines.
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
        <Icon name="shield" size={15} /> Private test results are kept apart from live results and are not counted here.
      </p>
    </div>
  );
}
