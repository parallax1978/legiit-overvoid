import { notFound } from "next/navigation";
import { cache } from "react";
import { can, context, read } from "../../../_lib/data";
import { waitingFor } from "../../../_lib/opportunity-words";
import { channel as channelName, piece, product, reasonFor, WORK_STATE, words } from "../../../_lib/words";
import { APPROACH_NAMES } from "../../../../roles/voice";
import { campaignDetail, type CampaignAsset } from "../../../../web/dashboard/strategy";
import { MODEL_WAIT_FIX, type ModelWait } from "../../../../web/dashboard/work-blockers";
import { decideCampaignAction } from "../../../strategy-actions";
import { CitedList } from "../../../_ui/cited";
import { Form, Submit } from "../../../_ui/client";
import { At, Badge, Card, count, Fold, More, PageHead, type Tone } from "../../../_ui/kit";
import { CAMPAIGN_STATE, CHANNEL_STATE, CREDIT_BLOCKER_HREF, Evidence, Facts, PERSON, piecesWords, planWaitWords, sentence, WrittenBy } from "../parts";

const KEY = /^[a-z0-9][a-z0-9_-]{0,79}$/;
/** One read of the campaign for the page and for its title. */
const load = cache((key: string) => read((c) => campaignDetail(c, key)));

export async function generateMetadata({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const d = KEY.test(key) ? await load(key) : null;
  return { title: d ? d.campaign.proposal?.title || d.campaign.title : "Campaign" };
}

const REGISTER: Record<string, string> = { serious: "Serious, no jokes", dry: "Dry, understated", playful: "Playful" };
const SELL: Record<string, string> = { none: "No pitch", soft: "Legiit appears once, where it is the honest next step", direct: "Makes the offer and asks for the action" };
const paragraphs = (text: string | null | undefined): string[] => (text ?? "").split(/\n+/).map((p) => p.trim()).filter(Boolean);
const wordCount = (t: string): number => t.trim().split(/\s+/).filter(Boolean).length;
const SHOWN = 520;
/** A piece set aside with its campaign: the engine records "campaign declined", "its campaign was closed" and the like. */
const setAside = (held: string): string | null => (/campaign( was)? declined/i.test(held) ? "Set aside: this campaign was declined." : /campaign( was)? closed/i.test(held) ? "Set aside: this campaign was closed." : null);

/** The editor's verdict on the latest version, in one line. The decision is the one code made from the editor's reading. */
function verdict(editor: Record<string, unknown> | null): { tone: Tone; label: string; line: string } | null {
  if (!editor) return null;
  const decision = (editor.decision ?? {}) as { outcome?: string; why?: string };
  const outcome = decision.outcome ?? (editor.verdict as string | undefined);
  const why = sentence(String(decision.why || editor.note || ""));
  if (outcome === "publish") return { tone: "good", label: "The editor would publish it", line: why };
  if (outcome === "reject") return { tone: "bad", label: "The editor turned it down", line: why };
  if (outcome === "revise") return { tone: "warn", label: "The editor asked for changes", line: why };
  return null;
}

/**
 * Why a piece with nothing written is not being written now. A model does a kind of work for Legiit only after it has
 * passed its test with the current instructions; while the test for a kind of work a piece passes through is under
 * way, stopped for credit or ended in a problem, the piece waits, and "Overvoid is writing it now" would not be true.
 */
const NOT_WRITING: Record<ModelWait["why"], string> = {
  credit: "It is not being written yet. The model chosen for this work has to pass its test first, and that test stopped because AI credit ran short. Overvoid writes the piece by itself once credit is added and the test has passed.",
  testing: "It is not being written yet. The models chosen for this work are being tested now. Overvoid writes the piece by itself once one has passed; nothing is needed from you.",
  problem: "It is not being written yet. The test of the models chosen for this work ended in a problem, which is listed with its own fix. Overvoid writes the piece by itself once a model has passed.",
};

/** One piece of the campaign: what it is for, what was written, how it stands and what the editor made of it. */
function Piece({ n, plan, made, formName, channelLabel, blocked, wait }: { n: number; plan: { key: string; form: string; channel: string; purpose: string; angle: string; sell: string; approach: string } | null; made: CampaignAsset | null; formName: string; channelLabel: string; blocked: string | null; wait: ModelWait | null }) {
  const wo = made?.workOrderState ? (WORK_STATE[made.workOrderState] ?? { label: words(made.workOrderState), tone: "idle" as const }) : null;
  const v = verdict(made?.editor ?? null);
  const text = made?.text?.trim() || "";
  const long = text.length > SHOWN;
  // Why there is nothing to read yet, from what the records say about this piece.
  const waiting = !made
    ? (blocked ?? "Overvoid has not started this piece yet.")
    : made.held
      ? made.held.startsWith("editor: ") && v
        ? null // the editor's own line below says it
        : (setAside(made.held) ?? waitingFor(made.held) ?? reasonFor(made.held.replace(/^editor: /, "the editor turned it down: "), made.opportunityState) ?? sentence(made.held))
      : !made.workOrderId
        ? "It is planned and waits to be written."
        : !text
          ? made.workOrderState === "queued" || made.workOrderState === "producing" || made.workOrderState === "checking" || made.workOrderState === "repairing"
            ? wait && made.workOrderState === "queued"
              ? NOT_WRITING[wait.why]
              : "Overvoid is writing it now."
            : "Nothing has been written for it yet."
          : null;
  const state: { label: string; tone: Tone } = !made ? { label: blocked ? "Not created" : "Not started", tone: "idle" } : made.held && !text ? { label: made.opportunityState === "retired" || made.workOrderState === "retired" ? "Set aside" : "Not written yet", tone: "idle" } : (wo ?? { label: "Not written yet", tone: "idle" });
  return (
    <li className="piece stack-sm" id={`piece-${plan?.key ?? made?.assetKey ?? n}`}>
      <div className="row row-between row-top">
        <h3 className="grow">
          {formName}
          <span className="muted piece-on"> · {channelLabel}</span>
        </h3>
        <Badge tone={state.tone}>{state.label}</Badge>
      </div>
      {plan && (
        <dl className="glance">
          <div>
            <dt>Its job</dt>
            <dd>{plan.purpose || <span className="muted">Not stated in the plan.</span>}</dd>
          </div>
          <div>
            <dt>The angle</dt>
            <dd>{plan.angle}</dd>
          </div>
          <div>
            <dt>How it is written</dt>
            <dd>
              {APPROACH_NAMES[plan.approach as keyof typeof APPROACH_NAMES] ?? words(plan.approach)} · {SELL[plan.sell] ?? words(plan.sell)}
            </dd>
          </div>
        </dl>
      )}
      {text ? (
        <div className="post piece-text">
          {made?.title && <p className="strong">{made.title}</p>}
          {long ? (
            <>
              <p className="post-text">{text.slice(0, SHOWN).trimEnd()}…</p>
              <Fold summary={`Read the whole piece (${count(wordCount(text), "word")})`}>
                <p className="post-text">{text}</p>
              </Fold>
            </>
          ) : (
            <p className="post-text">{text}</p>
          )}
        </div>
      ) : (
        <p className="notice">
          {waiting}
          {waiting && wait && waiting === NOT_WRITING[wait.why] && (
            <>
              {" "}
              <More href={MODEL_WAIT_FIX[wait.why].link.href}>{MODEL_WAIT_FIX[wait.why].link.label}</More>
            </>
          )}
        </p>
      )}
      {text && waiting && <p className="small">{waiting}</p>}
      {text && made?.workOrderState === "preview" && <p className="small muted">A private draft. It can never be sent.</p>}
      {text &&
        (v ? (
          <p className="small">
            <Badge tone={v.tone}>{v.label}</Badge> {v.line}
          </p>
        ) : (
          <p className="small muted">The editor has not read this version.</p>
        ))}
      {made?.workOrderId && (
        <p className="row small">
          <More href={`/work/${made.workOrderId}`}>{made.workOrderState === "preview" ? "Inspect this draft" : "Inspect this piece"}</More>
          {made.versions > 1 && <span className="muted">{count(made.versions, "version")} written</span>}
        </p>
      )}
    </li>
  );
}

/** One campaign as a document: the eleven things a marketing lead would put in front of the owner, then the decision. */
export default async function Campaign({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  if (!KEY.test(key)) notFound();
  const { s, now, zone } = await context();
  const d = await load(key);
  if (!d) notFound();
  const k = d.campaign;
  const stored = k.proposal && typeof k.proposal === "object" && k.proposal.research && k.proposal.opportunity ? k.proposal : null;
  const inputs = k.inputs ?? null;
  const evidence = inputs?.evidence ?? [];
  const facts = inputs?.facts ?? [];
  const search = inputs?.search ?? [];
  // The planner cites what it was given by short ids ("e3"). The plan is shown in a reader's words ("statement 3"),
  // and what it cites is listed under those words at the end. The strategy's reason for the campaign is read in the
  // same numbering, the plan's (D-093). The stored plan is not changed.
  const p = stored ? k.wording.plan : null;
  const cited = stored ? k.wording.cited : [];
  const whyNow = k.wording.reason;
  const channels = new Map((inputs?.channels ?? []).map((c) => [c.channel, c]));
  const forms = inputs?.forms ?? [];
  const st = planWaitWords(k.planWait) ?? piecesWords(k.pieces) ?? CAMPAIGN_STATE[k.state] ?? { label: k.state, tone: "idle" as const, means: "" };
  const reviewer = can(s, "reviewer");
  const nameOf = (c: string) => channels.get(c)?.name ?? channelName(c);
  const formOf = (form: string, c: string) => forms.find((f) => f.form === form && f.channel === c)?.name ?? forms.find((f) => f.form === form)?.name ?? (form ? words(form) : piece(c));
  // Pieces the plan lists that the intake checks refused are recorded beside the plan, not created.
  const blockedList = (((inputs as unknown as { blocked?: unknown } | null)?.blocked ?? []) as unknown[]).flatMap((b) => {
    if (typeof b === "string") return [{ key: b, why: null as string | null }];
    if (!b || typeof b !== "object") return [];
    const o = b as Record<string, unknown>;
    const id = [o.assetKey, o.key, o.asset].find((x) => typeof x === "string") as string | undefined;
    const why = [o.reason, o.why, o.detail].find((x) => typeof x === "string") as string | undefined;
    return id ? [{ key: id, why: why ?? null }] : [];
  });
  const blockedFor = (assetKey: string): string | null => {
    const b = blockedList.find((x) => x.key === assetKey);
    return b ? `Overvoid's checks refused this piece before it was written${b.why ? `: ${sentence(b.why)}` : "."}` : null;
  };
  const planned = p?.assets ?? [];
  const extra = d.assets.filter((a) => !planned.some((x) => x.key === a.assetKey));
  const written = d.assets.filter((a) => a.text?.trim()).length;
  const usedChannels = [...new Set([...(p?.channels ?? []).map((c) => c.channel), ...planned.map((a) => a.channel)])];
  // A campaign Overvoid could not plan is closed with the reason on its record ("Not planned. <reason>").
  const notPlanned = !p && k.state !== "proposed" ? (k.decisionNote ?? "").replace(/^not planned\.\s*/i, "").trim() : "";
  return (
    <div className="page page-narrow strategy">
      <PageHead back={{ href: "/strategy#campaigns", label: "Strategy" }} title={p?.title || k.title}>
        {whyNow ? sentence(whyNow) : undefined}
      </PageHead>
      <p className="row">
        <Badge tone={st.tone}>{st.label}</Badge>
        <span className="muted small">
          {product(k.product)}
          {k.strategyVersion !== null ? ` · proposed by version ${k.strategyVersion} of the strategy` : ""} · <At iso={k.createdAt} now={now} zone={zone} />
        </span>
      </p>
      {k.state === "ready" && (
        <p className="notice" id="waiting">
          This campaign waits for a decision. Approving it publishes nothing by itself. <a href="#decision">Go to the decision</a>
        </p>
      )}

      {!p && k.state !== "proposed" ? (
        <Card id="plan" title="This campaign was not planned">
          <p>The strategy proposed this campaign, and no plan was written for it, so there is nothing to decide.</p>
          <p>
            <strong>Why:</strong> {notPlanned ? sentence(notPlanned) : "No reason is on record."}
          </p>
          {whyNow && <p className="small muted">Why the strategy proposed it: {sentence(whyNow)}</p>}
          <p className="small muted">
            A later version of the strategy can propose the theme again. <More href="/strategy#themes">See the strategy&apos;s themes</More>
          </p>
        </Card>
      ) : !p ? (
        <Card id="plan" title="The plan is not written yet">
          <p>The strategy proposed this campaign. Overvoid has not written its plan yet, so there is nothing to decide.</p>
          {k.planWait?.credit ? (
            <p>
              <strong>It waits for AI credit.</strong> The model provider refuses requests while the account has no credit left. Overvoid asks again by itself
              {k.planWait.nextTryAt ? (
                <>
                  , next <At iso={k.planWait.nextTryAt} now={now} zone={zone} />
                </>
              ) : null}
              , and writes the plan as soon as the provider answers. <More href={CREDIT_BLOCKER_HREF}>Why, and what to do</More>
            </p>
          ) : k.planWait ? (
            <p>It is waiting: {sentence(k.planWait.reason)}</p>
          ) : null}
          {whyNow && (
            <p>
              <strong>Why now:</strong> {sentence(whyNow)}
            </p>
          )}
          <p className="small muted">
            {/* What the plan waits for is said in full above: not a second time here. */}
            {k.planWait ? null : `${st.means} `}
            <More href="/strategy#themes">See the strategy&apos;s themes</More>
          </p>
        </Card>
      ) : (
        <>
          <nav className="chips" aria-label="On this page">
            {[["research", "Research"], ["opportunity", "Opportunity"], ["customer", "Customer"], ["problem", "Problem"], ["reasoning", "Reasoning"], ["positioning", "Positioning"], ["concept", "Concept"], ["channels", "Channels"], ["pieces", "Pieces"], ["measurement", "Measurement"], ["needs", "What it needs"], ["decision", "Decision"]].map(([id, label]) => (
              <a key={id} href={`#${id}`}>
                {label}
              </a>
            ))}
          </nav>

          <Card id="research" title="1. Market research">
            {paragraphs(p.research.summary).map((x, n) => (
              <p key={n} className={n ? undefined : "lede"}>
                {x}
              </p>
            ))}
            <Evidence ids={p.research.evidenceIds ?? []} evidence={evidence} search={search} label="The evidence it read" />
          </Card>

          <Card id="opportunity" title="2. The commercial opportunity">
            {paragraphs(p.opportunity).map((x, n) => (
              <p key={n}>{x}</p>
            ))}
          </Card>

          <Card id="customer" title="3. The intended customer">
            {paragraphs(p.customer).map((x, n) => (
              <p key={n}>{x}</p>
            ))}
          </Card>

          <Card id="problem" title="4. Their problem and motivation">
            <dl className="glance">
              <div>
                <dt>The problem</dt>
                <dd>{p.problem}</dd>
              </div>
              <div>
                <dt>What moves them to act</dt>
                <dd>{p.motivation || <span className="muted">Not stated in the plan.</span>}</dd>
              </div>
            </dl>
          </Card>

          <Card id="reasoning" title="5. Strategic reasoning">
            {paragraphs(p.reasoning).map((x, n) => (
              <p key={n}>{x}</p>
            ))}
          </Card>

          <Card id="positioning" title="6. Competitive positioning">
            {p.positioning?.statement ? <p className="lede">{p.positioning.statement}</p> : <p className="muted">The plan states no positioning.</p>}
            {(p.positioning?.alternatives ?? []).length === 0 && <p className="muted">The plan names no alternative the customer would turn to.</p>}
            {(p.positioning?.alternatives ?? []).map((a, n) => (
              <div key={n} className="doc-item stack-sm">
                <h3>Instead of Legiit: {a.name}</h3>
                <dl className="glance">
                  <div>
                    <dt>Where it falls short</dt>
                    <dd>{a.weakness || <span className="muted">Not stated.</span>}</dd>
                  </div>
                  <div>
                    <dt>Legiit&apos;s answer</dt>
                    <dd>{a.answer || <span className="muted">Not stated.</span>}</dd>
                  </div>
                </dl>
                <Evidence ids={a.evidenceIds ?? []} evidence={evidence} search={search} label="The evidence for the weakness" />
                <Facts ids={a.factIds ?? []} facts={facts} label="The facts behind the answer" />
              </div>
            ))}
          </Card>

          <Card id="concept" title="7. The creative concept">
            {p.concept.name && <h3 className="concept-name">{p.concept.name}</h3>}
            {paragraphs(p.concept.idea).map((x, n) => (
              <p key={n}>{x}</p>
            ))}
            {p.concept.line && (
              <blockquote className="quote working-line">
                <span className="hint block">Working line</span>
                {p.concept.line}
              </blockquote>
            )}
            <dl className="glance">
              <div>
                <dt>Approach</dt>
                <dd>{APPROACH_NAMES[p.concept.approach] ?? words(p.concept.approach)}</dd>
              </div>
              <div>
                <dt>Tone</dt>
                <dd>{REGISTER[p.concept.register] ?? words(p.concept.register)}</dd>
              </div>
            </dl>
          </Card>

          <Card id="channels" title="8. Recommended channels, and each one's job">
            {(p.channels ?? []).map((c, n) => {
              const state = channels.get(c.channel);
              const cs = state ? (CHANNEL_STATE[state.state] ?? { label: state.state, tone: "idle" as const }) : null;
              return (
                <div key={n} className="doc-item stack-sm">
                  <div className="row row-between row-top">
                    <h3 className="grow">{nameOf(c.channel).replace(/^./, (x) => x.toUpperCase())}</h3>
                    {cs && <Badge tone={cs.tone}>{cs.label}</Badge>}
                  </div>
                  <p>
                    <strong>Its job:</strong> {c.role}
                  </p>
                  <p>{c.why}</p>
                </div>
              );
            })}
          </Card>

          <Card id="pieces" title="9. The finished pieces" pad={false}>
            <p className="card-pad muted">
              {k.state === "approved"
                ? "The campaign is approved, so Overvoid can prepare each piece for publishing on an account that is allowed to publish it. Nothing goes out without the approvals in force."
                : "While the campaign is a proposal, Overvoid writes each piece once as a private draft, in its own form, so the campaign can be read whole. A private draft can never be sent."}{" "}
              {count(written, "piece")} of {planned.length + extra.length} written so far.
            </p>
            <ul className="divided pieces">
              {planned.map((a, n) => (
                <Piece key={a.key} n={n} plan={a} made={d.assets.find((x) => x.assetKey === a.key) ?? null} formName={formOf(a.form, a.channel)} channelLabel={nameOf(a.channel)} blocked={blockedFor(a.key)} wait={d.writingWaits} />
              ))}
              {extra.map((a, n) => (
                <Piece key={a.opportunityId} n={planned.length + n} plan={null} made={a} formName={a.form ? formOf(a.form, a.channel ?? "") : piece(a.channel)} channelLabel={a.channel ? nameOf(a.channel) : "No channel yet"} blocked={null} wait={d.writingWaits} />
              ))}
            </ul>
          </Card>

          <Card id="measurement" title="10. Proposed measurement">
            <ul className="measures">
              {(p.measurement ?? []).map((m, n) => (
                <li key={n} className="stack-sm">
                  <p className="strong">{sentence(m.metric).slice(0, -1)}</p>
                  <p>{m.how}</p>
                </li>
              ))}
            </ul>
            {(inputs?.measurable ?? []).length > 0 && (
              <Fold summary="What can be measured today">
                <ul className="evidence">
                  {inputs!.measurable.map((m, n) => (
                    <li key={n} className="stack-sm">
                      <div className="row row-between row-top">
                        <span className="strong grow">{sentence(m.metric).slice(0, -1)}</span>
                        <Badge tone={m.available ? "good" : "idle"}>{m.available ? "Measured" : "Not measured"}</Badge>
                      </div>
                      {m.note && <p className="small">{sentence(m.note)}</p>}
                    </li>
                  ))}
                </ul>
              </Fold>
            )}
          </Card>

          <Card id="needs" title="11. Permissions and help from people">
            <h3>From people</h3>
            {(p.people ?? []).length === 0 ? (
              <p className="muted">The plan asks nothing of anyone.</p>
            ) : (
              <>
                {p.people.map((x, n) => (
                  <div key={n} className="doc-item stack-sm">
                    <p>
                      <strong>{PERSON[x.who] ?? x.who}:</strong> {x.task}
                    </p>
                    {x.why && <p className="small">{x.why}</p>}
                  </div>
                ))}
                <p className="small">
                  <More href="/team">See these as team tasks</More>
                </p>
              </>
            )}
            <h3 className="sub">Permissions</h3>
            <p className="muted">Each channel the plan uses, as it stood when the plan was written. Giving an account permission publishes nothing by itself.</p>
            <ul className="evidence">
              {usedChannels.map((c) => {
                const state = channels.get(c);
                const cs = state ? (CHANNEL_STATE[state.state] ?? { label: state.state, tone: "idle" as const }) : { label: "Not recorded", tone: "idle" as const };
                return (
                  <li key={c} className="stack-sm">
                    <div className="row row-between row-top">
                      <span className="strong grow">{nameOf(c).replace(/^./, (x) => x.toUpperCase())}</span>
                      <Badge tone={cs.tone}>{cs.label}</Badge>
                    </div>
                    {state?.note && <p className="small">{sentence(state.note)}</p>}
                  </li>
                );
              })}
            </ul>
            <p className="small">
              <More href="/accounts?show=publishing">See publishing options</More>
            </p>
          </Card>

          {cited.length > 0 && (
            <Card id="cited" title="What it cites">
              <p className="muted">
                Each statement, search figure and fact this plan names, under the number it uses. A statement is what a prospective customer wrote, as Overvoid read it. A search figure comes from Legiit&apos;s own search
                data. A fact was checked against a Legiit page.
              </p>
              <CitedList items={cited} />
            </Card>
          )}

          <Card id="planned" title="How this plan was written">
            <WrittenBy model={k.model} at={k.model?.at ?? k.updatedAt} now={now} zone={zone} verb="Planned" />
          </Card>
        </>
      )}

      <Card id="decision" title="The decision">
        {k.state === "ready" ? (
          <>
            <p>
              <strong>Approving this campaign publishes nothing.</strong> It lets Overvoid prepare the pieces for publishing where an account is allowed to publish them. Every piece still needs every approval that applies before it goes out.
            </p>
            <p>Declining it stops the campaign: nothing more is written for it and none of its pieces is sent. Drafts already written are kept on record. A decision is recorded with the name of the person who made it and cannot be changed here afterwards.</p>
            {reviewer ? (
              <Form action={decideCampaignAction} label="Decide this campaign">
                <input type="hidden" name="key" value={k.key} />
                <div className="field">
                  <label className="label" htmlFor="decision-note">
                    Note <span className="hint">(optional)</span>
                  </label>
                  <textarea id="decision-note" name="note" maxLength={2000} rows={3} aria-describedby="decision-note-hint" />
                  <span className="hint" id="decision-note-hint">
                    Say why, for the record. Overvoid keeps it with the decision.
                  </span>
                </div>
                <div className="row">
                  <Submit name="verdict" value="approve" busy="Approving…">
                    Approve this campaign
                  </Submit>
                  <Submit name="verdict" value="decline" className="btn btn-danger" busy="Declining…">
                    Decline this campaign
                  </Submit>
                </div>
              </Form>
            ) : (
              <p className="muted">A reviewer or the owner decides this. You can read it.</p>
            )}
          </>
        ) : k.state === "proposed" ? (
          <p>
            {k.pieces
              ? "Nothing to decide yet. Its plan is written. A reviewer or the owner can approve or decline this campaign once its pieces are written as private drafts."
              : "Nothing to decide yet. A reviewer or the owner can approve or decline this campaign once its plan is written."}
          </p>
        ) : (
          <>
            <p>
              <Badge tone={st.tone}>{st.label}</Badge>{" "}
              {k.decidedAt ? (
                <>
                  {k.state === "approved" ? "Approved" : k.state === "declined" ? "Declined" : "Decided"} by {k.decidedBy ?? "a person who is no longer on record"} <At iso={k.decidedAt} now={now} zone={zone} />.
                </>
              ) : (
                st.means
              )}
            </p>
            {k.decisionNote && p && <blockquote className="quote">{k.decisionNote}</blockquote>}
            {(k.state === "approved" || k.state === "declined" || k.decidedAt) && (
              <p className="small muted">
                {k.state === "approved"
                  ? "Approval published nothing. Overvoid can prepare each piece for publishing where an account is allowed to publish it, and each piece still needs every approval that applies."
                  : k.state === "declined"
                    ? "Nothing more is written for this campaign and none of its pieces is sent. Drafts already written are kept on record."
                    : st.means}
              </p>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
