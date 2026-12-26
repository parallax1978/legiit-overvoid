import Link from "next/link";
import { can, context, read } from "../../_lib/data";
import { product } from "../../_lib/words";
import { modelReport } from "../../../web/dashboard/ai";
import { citedItems, citedText, wordingOf, type CitedRefs } from "../../../web/dashboard/cited";
import { modelName } from "../../../web/dashboard/model-lines";
import { all, one } from "../../../db/pool";
import { campaignList, currentStrategy, strategyHistory, strategyVersion, waitingStrategy, type CampaignView, type StrategyView } from "../../../web/dashboard/strategy";
import { directionAction } from "../../actions";
import { decidePlanAction, tellOvervoidAction } from "../../strategy-actions";
import { CampaignButtons, ProposedButtons } from "../../_ui/campaign-buttons";
import { Cited, CitedList } from "../../_ui/cited";
import { Form, Submit } from "../../_ui/client";
import { Icon } from "../../_ui/icons";
import { At, Badge, Card, count, Fold, More, PageHead } from "../../_ui/kit";
import { list } from "../accounts/ai/observed";
import { CAMPAIGN_STATE, CHANNEL_STATE, Evidence, Facts, PERSON, piecesWords, planWaitWords, RESPONSE, sentence, THEME_STATUS, WrittenBy } from "./parts";
import { strategyGround, strategyRequest, type StrategyGround, type StrategyRequest } from "./request";

export const metadata = { title: "Strategy" };

const paragraphs = (text: string | null | undefined): string[] => (text ?? "").split(/\n+/).map((p) => p.trim()).filter(Boolean);
const STATUS_ORDER: Record<string, number> = { pursue: 0, watch: 1, drop: 2 };
const WHY: Record<string, string> = { pursue: "Why pursue it", watch: "Why only watch it", drop: "Why drop it" };
/** Why a version was written, for a record that holds only the trigger. */
const TRIGGER: Record<string, string> = {
  first: "It is the first strategy.",
  weekly: "It was due for its weekly review, and what it reads had changed.",
  new_evidence: "Enough new evidence had arrived to be worth a fresh look.",
  direction: "The owner's directions changed.",
  channels: "What an account can do changed.",
  owner: "The owner asked for a fresh one.",
};

/** What became of the owner's request for a fresh strategy, until a newer version answers it. */
function Asked({ r, now, zone }: { r: StrategyRequest; now: Date; zone: string }) {
  const asked = (
    <>
      You asked for a rewritten plan <At iso={r.askedAt} now={now} zone={zone} />.
    </>
  );
  return (
    <p className={r.state === "failed" ? "notice notice-bad" : "notice"} id="asked">
      {r.state === "working" ? (
        <>{asked} Overvoid is writing it now. It shows here when it is ready, and it waits for your approval.</>
      ) : r.state === "waiting" ? (
        <>
          {asked} {r.note ? `It is waiting: ${sentence(r.note)}` : "Overvoid has not started on it yet. It shows here when it is ready."}
        </>
      ) : r.state === "finished" ? (
        <>
          {asked} Overvoid wrote no new plan{r.note ? `: ${sentence(r.note)}` : ". It recorded no reason."}
        </>
      ) : (
        <>
          {asked} The attempt stopped on an error, so no new plan was written. <Link href="/settings/diagnostics">See diagnostics</Link>
        </>
      )}
    </p>
  );
}

/** Before the first strategy: what Overvoid needs, and how much of it is on record. */
function Ground({ g, qualified, now, zone }: { g: StrategyGround; qualified: boolean | null; now: Date; zone: string }) {
  const rows: Array<{ ok: boolean | null; title: string; have: string; href: string; link: string }> = [
    { ok: g.verifiedFacts > 0, title: "Verified facts about a Legiit product", have: g.verifiedFacts ? `${count(g.verifiedFacts, "verified fact is", "verified facts are")} on record.` : "None is on record yet. Overvoid reads them from Legiit's own pages, and a person can add one.", href: "/settings/facts", link: "Facts and events" },
    { ok: g.buyerEvidence > 0, title: "Something prospective customers said", have: g.buyerEvidence ? `${count(g.buyerEvidence, "statement by a prospective customer is", "statements by prospective customers are")} on record.` : "None is on record yet. Overvoid looks for them in public sources through the day.", href: "/opportunities", link: "Opportunities" },
    { ok: qualified, title: "A model that has passed its private test for strategy work", have: qualified === null ? "Whether one has is not on record." : qualified ? "One has." : "None has yet. A model does no strategy work until it has passed.", href: "/accounts/ai#tasks", link: "Which model does what" },
  ];
  return (
    <Card id="first" title="No strategy yet">
      <p className="lede">Overvoid has not written a strategy yet. It writes the first one by itself once it has what it needs, and it never writes one from nothing.</p>
      <h3 className="sub">What it needs first</h3>
      <ul className="ground">
        {rows.map((r) => (
          <li key={r.title}>
            <Badge tone={r.ok ? "good" : r.ok === null ? "idle" : "warn"} icon={r.ok ? "check" : undefined}>
              {r.ok ? "On record" : r.ok === null ? "Unknown" : "Missing"}
            </Badge>
            <div className="stack-sm">
              <p className="strong">{r.title}</p>
              <p>{r.have}</p>
              <More href={r.href}>{r.link}</More>
            </div>
          </li>
        ))}
      </ul>
      {g.lastTry && (
        <p className="small muted">
          Overvoid last looked <At iso={g.lastTry.at} now={now} zone={zone} />
          {g.lastTry.note ? ` and wrote nothing: ${sentence(g.lastTry.note)}` : " and wrote nothing. It recorded no reason."}
        </p>
      )}
    </Card>
  );
}

function CampaignRow({ k, now, zone, may }: { k: CampaignView; now: Date; zone: string; may: boolean }) {
  // A plan that waits says what for, and a plan that is written says its pieces are next, in place of "Being planned".
  const set = k.state === "proposed" && !!k.decidedAt;
  const st = set
    ? { label: "Set to run", tone: "good" as const, means: "It starts by itself as soon as its pieces are written. Nothing more to decide." }
    : (planWaitWords(k.planWait) ?? piecesWords(k.pieces) ?? CAMPAIGN_STATE[k.state] ?? { label: k.state, tone: "idle" as const, means: "" });
  // Closed by Overvoid before a plan was written: its record says why ("Not planned. <reason>").
  const unplanned = k.state !== "proposed" && !k.proposal?.research;
  return (
    <li className="stack-sm" id={`campaign-${k.key}`}>
      <div className="row row-between row-top">
        <h3 className="grow">
          <Link href={`/strategy/${k.key}`} prefetch={false}>
            {k.proposal?.title || k.title}
          </Link>
        </h3>
        <Badge tone={st.tone}>{st.label}</Badge>
      </div>
      {k.seed?.whyNow && <p>{sentence(k.seed.whyNow)}</p>}
      <p className="small muted">
        {product(k.product)}
        {k.strategyVersion !== null ? ` · from version ${k.strategyVersion} of the plan` : ""} · <At iso={k.createdAt} now={now} zone={zone} />
        {k.decidedAt && k.decidedBy ? ` · ${k.state === "declined" ? "left out" : "approved"} by ${k.decidedBy}` : ""}
      </p>
      <p className="small">
        {unplanned ? (k.decisionNote ? sentence(k.decisionNote) : "Overvoid closed it before a plan was written.") : st.means} <More href={`/strategy/${k.key}`}>Read it</More>
      </p>
      <CampaignButtons k={k} returnTo="/strategy" may={may} />
    </li>
  );
}

/** Where a plan stands, in a badge and one sentence. */
function standing(s: StrategyView, inUse: StrategyView | null): { tone: "good" | "warn" | "idle" | "bad"; label: string; means: string } {
  if (s.state === "waiting")
    return { tone: "warn", label: "Waiting for your approval", means: inUse ? `Nothing changes until you approve it. Overvoid keeps working from version ${inUse.version} meanwhile.` : "Nothing in it starts until you approve it. Research and anything already running carry on meanwhile." };
  if (s.state === "rejected") return { tone: "idle", label: "Rejected", means: "Overvoid does not work from this plan." };
  if (s.state === "replaced") return { tone: "idle", label: "Replaced", means: "A newer plan was written before this one was decided." };
  if (!s.inUse) return { tone: "idle", label: "Earlier plan", means: "A newer plan is in use." };
  return { tone: "good", label: "In use", means: s.decidedBy ? "Overvoid works from this plan." : "Overvoid works from this plan. It was put to work before plans needed your approval, so nobody has approved it yet." };
}

/** The plan in a few lines, where it stands, and Approve · Edit · Reject right under it. */
function Plan({ s, inUse, waiting, owner, refs, now, zone }: { s: StrategyView; inUse: StrategyView | null; waiting: StrategyView | null; owner: boolean; refs: CitedRefs; now: Date; zone: string }) {
  const st = standing(s, inUse);
  const live = s.state === "waiting" || s.inUse;
  const approvable = s.state === "waiting" || (s.inUse && !s.decidedBy);
  const starts = (s.body.campaigns ?? []).filter((k) => !s.leftOut.includes(k.key)).length;
  return (
    <Card id="plan" title={`The plan (version ${s.version})`} action={<Badge tone={st.tone}>{st.label}</Badge>}>
      {paragraphs(s.body.summary).map((p, n) => (
        <p key={n} className="lede">
          <Cited text={p} refs={refs} />
        </p>
      ))}
      <p className="small muted">
        {st.means}
        {s.decidedAt && s.decidedBy ? (
          <>
            {" "}
            {s.state === "rejected" ? "Rejected" : "Approved"} by {s.decidedBy} <At iso={s.decidedAt} now={now} zone={zone} />.
          </>
        ) : null}
        {s.edited ? (
          <>
            {" "}
            Wording changed by {s.edited.by ?? "a person"} <At iso={s.edited.at} now={now} zone={zone} />.
          </>
        ) : null}
      </p>
      {s.decisionNote && <blockquote className="quote">{s.decisionNote}</blockquote>}
      {owner && live && (
        <>
          <div className="row decide-row">
            {approvable && (
              <Form action={decidePlanAction} className="inline-form" guard={false} label="Approve this plan">
                <input type="hidden" name="version" value={s.version} />
                <Submit name="verdict" value="approve" busy="Approving…">
                  Approve
                </Submit>
              </Form>
            )}
            <Link className="btn" href={`/strategy/edit?v=${s.version}`} prefetch={false}>
              Edit
            </Link>
            <Form action={decidePlanAction} className="inline-form" guard={false} label="Reject this plan">
              <input type="hidden" name="version" value={s.version} />
              <Submit name="verdict" value="reject" className="btn btn-danger" busy="Rejecting…">
                Reject
              </Submit>
            </Form>
          </div>
          <p className="small muted">
            {approvable
              ? `Approve: Overvoid works from this plan${starts ? ` and starts ${starts === 1 ? "the campaign" : `the ${starts} campaigns`} below that you did not leave out` : ""}. Nothing is published by approving. `
              : ""}
            Edit: change the wording yourself, free. Reject: {s.inUse ? "Overvoid stops working from this plan, and its campaigns that are not running yet are left out." : "this plan is dropped and nothing changes."}
          </p>
        </>
      )}
      {!owner && live && <p className="small muted">Only the owner approves, edits or rejects the plan.</p>}
      {s.state !== "waiting" && waiting && waiting.version !== s.version && (
        <p className="notice notice-warn">
          A newer plan (version {waiting.version}) is waiting for approval. <Link href="/strategy">Open it</Link>
        </p>
      )}
      {s.state === "waiting" && inUse && (
        <p className="small">
          <More href={`/strategy?v=${inUse.version}`}>See the plan in use (version {inUse.version})</More>
        </p>
      )}
    </Card>
  );
}

export type Direction = { id: string; text: string; by: string | null; at: string };

/** "Tell Overvoid what to change": the one place a person changes the plan in words. */
function Tell({ owner, editor, directions, lastCost, open, now, zone }: { owner: boolean; editor: boolean; directions: Direction[]; lastCost: number | null; open: boolean; now: Date; zone: string }) {
  return (
    <Card id="tell" title="Tell Overvoid what to change">
      {editor ? (
        <Form action={tellOvervoidAction} label="Tell Overvoid what to change">
          <label className="field">
            <span className="label">What should change?</span>
            <textarea name="text" rows={3} required maxLength={4000} placeholder="For example: drop the AI-tools campaign and put everything into guest posts for local businesses." />
            <span className="hint">
              {owner
                ? `Overvoid rewrites the plan to follow this. The new plan shows here and waits for your approval. A rewrite uses AI credit${lastCost !== null ? ` (the last one cost $${lastCost.toFixed(2)})` : ""}. Editing the plan yourself is free.`
                : "Overvoid follows this the next time the plan is written."}
            </span>
          </label>
          <Submit busy="Sending…">{owner ? (open ? "Send (a rewrite is already under way)" : "Send and rewrite the plan") : "Send"}</Submit>
        </Form>
      ) : (
        <p className="muted">The owner, or a person who may write shared instructions, tells Overvoid what to change.</p>
      )}
      {directions.length > 0 && (
        <>
          <h3 className="sub">What you told it so far</h3>
          <ul className="divided">
            {directions.map((d) => (
              <li key={d.id} className="row row-between row-top">
                <div className="grow stack-sm">
                  <p>{d.text}</p>
                  <p className="small muted">
                    {d.by ?? "Someone"} · <At iso={d.at} now={now} zone={zone} />
                  </p>
                </div>
                {editor && (
                  <Form action={directionAction} className="inline-form" guard={false} label="Remove this">
                    <input type="hidden" name="id" value={d.id} />
                    <input type="hidden" name="status" value="withdrawn" />
                    <Submit className="btn" busy="Removing…">
                      Remove
                    </Submit>
                  </Form>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

function Document({ s, campaigns, history, now, zone, owner, reviewer }: { s: StrategyView; campaigns: CampaignView[]; history: Awaited<ReturnType<typeof strategyHistory>>; now: Date; zone: string; owner: boolean; reviewer: boolean }) {
  const b = s.body;
  const evidence = s.inputs.evidence ?? [];
  const facts = s.inputs.facts ?? [];
  const search = s.inputs.search ?? [];
  const audiences = new Map((b.audiences ?? []).map((a) => [a.id, a]));
  const themes = [...(b.themes ?? [])].sort((x, y) => (STATUS_ORDER[x.status] ?? 3) - (STATUS_ORDER[y.status] ?? 3));
  const earlier = history.filter((h) => h.version !== s.version);
  // The campaigns of this plan first, as it proposes them; then any other campaign still on record.
  const proposes = new Set((b.campaigns ?? []).map((k) => k.key));
  const known = new Set(campaigns.map((k) => k.key));
  const unstarted = (b.campaigns ?? []).filter((k) => !known.has(k.key));
  const mine = campaigns.filter((k) => proposes.has(k.key) || k.strategyId === s.id);
  const others = campaigns.filter((k) => !mine.includes(k) && (k.state === "proposed" || k.state === "ready" || k.state === "approved"));
  const live = s.state === "waiting" || s.inUse;
  const available = Object.entries(s.inputs.evidenceAvailable ?? {});
  const readFor = (p: string) => evidence.filter((e) => e.product === p).length;
  const why = s.reason.trim() ? sentence(s.reason) : (TRIGGER[s.inputs.trigger] ?? null);
  // The model cites what it read by short ids. A reader is shown words, each leading to the item in "What it cites".
  const refs: CitedRefs = { evidence, search, facts };
  const cited = citedItems(wordingOf(b), refs);
  const T = (t: string | null | undefined) => <Cited text={t} refs={refs} />;
  /** The same wording without links, for a heading or the text of a link. */
  const W = (t: string | null | undefined) => citedText(t, refs);
  return (
    <>
      <nav className="chips" aria-label="On this page">
        {[["campaigns", "Campaigns"], ["changed", s.version > 1 ? "What changed" : "What it rests on"], ["positioning", "Positioning"], ["audiences", "Who it is for"], ["themes", "Themes"], ["research", "Research next"], ["needs", "What it needs"], ...(cited.length ? [["cited", "What it cites"]] : []), ["written", "How it was written"]].map(([id, label]) => (
          <a key={id} href={`#${id}`}>
            {label}
          </a>
        ))}
      </nav>

      <Card id="campaigns" title="Campaigns" pad={false}>
        {mine.length === 0 && unstarted.length === 0 && others.length === 0 ? (
          <p className="card-pad muted">{(b.campaigns ?? []).length ? "The campaigns this plan proposes are not on record yet." : "This plan proposes no campaign: the evidence supports none yet."}</p>
        ) : (
          <>
            <p className="card-pad muted">Each campaign is one push Overvoid prepared from the plan. Run it, or leave it out. Running one publishes nothing by itself: each piece still waits for every approval that applies.</p>
            <ul className="divided">
              {mine.map((k) => (
                <CampaignRow key={k.id} k={k} now={now} zone={zone} may={reviewer} />
              ))}
              {unstarted.map((k) => {
                const out = s.leftOut.includes(k.key);
                return (
                  <li key={k.key} className="stack-sm" id={`campaign-${k.key}`}>
                    <div className="row row-between row-top">
                      <h3 className="grow">{W(k.title)}</h3>
                      <Badge tone={out ? "idle" : s.state === "waiting" ? "warn" : "idle"}>{out ? "Left out" : s.state === "waiting" ? "Starts when you approve the plan" : s.inUse ? "Being set up" : "Not started"}</Badge>
                    </div>
                    <p>{T(sentence(k.whyNow))}</p>
                    <p className="small muted">
                      {product(k.product)} · {out ? "you left it out, so nothing is prepared for it" : s.state === "waiting" ? "nothing is prepared for it until you approve the plan" : s.inUse ? "Overvoid is setting it up" : "this plan proposed it and it was never prepared"}
                    </p>
                    {live && <ProposedButtons version={s.version} campaign={k.key} out={out} may={owner} />}
                  </li>
                );
              })}
              {others.map((k) => (
                <CampaignRow key={k.id} k={k} now={now} zone={zone} may={reviewer} />
              ))}
            </ul>
          </>
        )}
      </Card>

      <Card id="changed" title={s.version > 1 ? "What changed since the last version, and why" : "What this first strategy rests on"}>
        {paragraphs(b.changed).length ? paragraphs(b.changed).map((p, n) => <p key={n}>{T(p)}</p>) : <p className="muted">This version does not say.</p>}
        {why && <p className="small muted">Why it was written now: {why}</p>}
      </Card>

      <Card id="positioning" title="Positioning">
        {(b.positioning ?? []).length === 0 && <p className="muted">This version sets no positioning.</p>}
        {(b.positioning ?? []).map((p, n) => (
          <div key={`${p.product}${n}`} className="doc-item stack-sm">
            <h3>{product(p.product)}</h3>
            <p>{T(p.statement)}</p>
            <Facts ids={p.factIds ?? []} facts={facts} />
          </div>
        ))}
      </Card>

      <Card id="audiences" title="Who it is for">
        {(b.audiences ?? []).length === 0 && <p className="muted">This version names no audience.</p>}
        {(b.audiences ?? []).map((a) => (
          <div key={a.id} id={`audience-${a.id}`} className="doc-item stack-sm">
            <div className="row row-between row-top">
              <h3 className="grow">{W(sentence(a.who).slice(0, -1))}</h3>
              <Badge>{product(a.product)}</Badge>
            </div>
            <dl className="glance">
              <div>
                <dt>Their problem</dt>
                <dd>{T(a.problem)}</dd>
              </div>
              <div>
                <dt>What they want</dt>
                <dd>{a.motivation ? T(a.motivation) : <span className="muted">Not stated in this version.</span>}</dd>
              </div>
              <div>
                <dt>What makes them hesitate</dt>
                <dd>
                  {(a.objections ?? []).length ? (
                    <ul className="bullets">
                      {a.objections.map((o, n) => (
                        <li key={n}>{T(o)}</li>
                      ))}
                    </ul>
                  ) : (
                    <span className="muted">Nothing is recorded.</span>
                  )}
                </dd>
              </div>
            </dl>
            <Evidence ids={a.evidenceIds ?? []} evidence={evidence} search={search} label="What they said" />
          </div>
        ))}
      </Card>

      <Card id="themes" title="Themes">
        {themes.length === 0 && <p className="muted">This version sets no theme.</p>}
        {themes.map((t) => {
          const st = THEME_STATUS[t.status] ?? { label: t.status, tone: "idle" as const, means: "" };
          const who = audiences.get(t.audienceId);
          const responses = (t.responses ?? []).filter((r) => r !== "none").map((r) => RESPONSE[r] ?? r.replace(/_/g, " "));
          return (
            <div key={t.id} id={`theme-${t.id}`} className="doc-item stack-sm">
              <div className="row row-between row-top">
                <h3 className="grow">{W(t.title)}</h3>
                <Badge tone={st.tone}>{st.label}</Badge>
              </div>
              <p>{T(t.insight)}</p>
              <p>
                <strong>{WHY[t.status] ?? "Why"}:</strong> {T(t.why)}
              </p>
              <p className="small">
                {product(t.product)}
                {who && (
                  <>
                    {" "}
                    · audience: <a href={`#audience-${who.id}`}>{W(sentence(who.who).slice(0, -1))}</a>
                  </>
                )}
              </p>
              <p className="small">{responses.length ? `How Overvoid will respond: ${list(responses)}.` : t.status === "pursue" ? "No kind of response is chosen yet." : "No response is planned."}</p>
              <Evidence ids={t.evidenceIds ?? []} evidence={evidence} search={search} />
            </div>
          );
        })}
      </Card>

      <Card id="research" title="What it is researching next">
        {(b.research ?? []).length === 0 ? (
          <p className="muted">This version asks for no further research.</p>
        ) : (
          <>
            <p className="muted">Questions this strategy could not answer from what it read. The listening sources run each search.</p>
            {b.research.map((r, n) => (
              <div key={n} className="doc-item stack-sm">
                <h3>{W(r.question)}</h3>
                <p>{T(r.why)}</p>
                <p className="small muted">
                  <Icon name="search" size={14} /> Searching for “{r.query}” · {product(r.product)}
                </p>
              </div>
            ))}
          </>
        )}
      </Card>

      <Card id="needs" title="What it needs from people" action={(b.needs ?? []).length ? <More href="/team">Team tasks</More> : undefined}>
        {(b.needs ?? []).length === 0 ? (
          <p className="muted">This version asks nothing of anyone.</p>
        ) : (
          <>
            <p className="muted">Things only a person can do. Each is also a task on the Team tasks screen.</p>
            {b.needs.map((n, i) => (
              <div key={i} className="doc-item stack-sm">
                <h3>{W(sentence(n.what).slice(0, -1))}</h3>
                <p>{T(n.why)}</p>
                <dl className="glance">
                  <div>
                    <dt>Who</dt>
                    <dd>{PERSON[n.who] ?? n.who}</dd>
                  </div>
                  <div>
                    <dt>What that would unlock</dt>
                    <dd>{T(n.unlocks)}</dd>
                  </div>
                </dl>
              </div>
            ))}
          </>
        )}
      </Card>

      {cited.length > 0 && (
        <Card id="cited" title="What it cites">
          <p className="muted">
            Each statement, search figure and fact this strategy names, under the number it uses. A statement is what a prospective customer wrote, as Overvoid read it. A search figure comes from Legiit&apos;s own search
            data. A fact was checked against a Legiit page.
          </p>
          <CitedList items={cited} />
        </Card>
      )}

      <Card id="written" title="How this was written">
        <WrittenBy model={s.model} at={s.createdAt} now={now} zone={zone}>
          <dt>Version</dt>
          <dd>{s.version}</dd>
          <dt>What it read</dt>
          <dd>
            {count(evidence.length, "statement")} from prospective customers, {count(facts.length, "verified fact")} and {count(search.length, "search figure")}.
            {available.length > 0 && (
              <span className="hint block">
                {available.map(([p, n]) => `${product(p)}: read ${readFor(p)} of ${n} on record`).join(" · ")}
              </span>
            )}
          </dd>
        </WrittenBy>
        {(s.inputs.channels ?? []).length > 0 && (
          <Fold summary={`The channels as they stood (${s.inputs.channels.length})`}>
            <ul className="evidence">
              {s.inputs.channels.map((c) => {
                const st = CHANNEL_STATE[c.state] ?? { label: c.state, tone: "idle" as const };
                return (
                  <li key={c.channel} className="stack-sm">
                    <div className="row row-between row-top">
                      <span className="strong grow">{c.name}</span>
                      <Badge tone={st.tone}>{st.label}</Badge>
                    </div>
                    {c.note && <p className="small">{sentence(c.note)}</p>}
                  </li>
                );
              })}
            </ul>
          </Fold>
        )}
        {(s.inputs.directions ?? []).length > 0 && (
          <Fold summary={`The owner's directions in force when it was written (${s.inputs.directions.length})`}>
            <ul className="bullets">
              {s.inputs.directions.map((d, n) => (
                <li key={n}>{d}</li>
              ))}
            </ul>
          </Fold>
        )}
      </Card>

      <Card id="history" title="Other versions" pad={false}>
        {earlier.length === 0 ? (
          <p className="card-pad muted">This is the only version.</p>
        ) : (
          <ul className="divided">
            {earlier.map((h) => (
              <li key={h.version} className="stack-sm">
                <p className="strong">
                  <Link href={`/strategy?v=${h.version}`} prefetch={false}>
                    Version {h.version}
                  </Link>{" "}
                  · {h.state === "waiting" ? "waiting for approval" : h.state === "rejected" ? "rejected" : h.state === "replaced" ? "replaced before it was decided" : "approved"} · <At iso={h.createdAt} now={now} zone={zone} />
                </p>
                {h.reason && <p className="small muted">Why it was written: {sentence(h.reason)}</p>}
                {h.changed && <p>{h.changed}</p>}
                {h.summary && (
                  <Fold summary="What it said">
                    {paragraphs(h.summary).map((p, n) => (
                      <p key={n}>{p}</p>
                    ))}
                  </Fold>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

/** The plan: where it stands, its buttons, the box that changes it in words, its campaigns, then the full document. */
export default async function Strategy({ searchParams }: { searchParams: Promise<{ v?: string }> }) {
  const { s, now, zone, env } = await context();
  const asked = Number((await searchParams).v);
  const d = await read(async (c) => {
    const inUse = await currentStrategy(c);
    const waiting = await waitingStrategy(c);
    // The plan that waits for a decision comes first; a version asked for by number is shown as asked.
    const shown = (Number.isInteger(asked) && asked > 0 ? await strategyVersion(c, asked) : null) ?? waiting ?? inUse ?? (await strategyVersion(c));
    const cost = await one<{ cost: string | null }>(c, `select r.cost_usd as cost from ov.strategies s join ov.role_runs r on r.id = s.role_run_id where r.cost_usd is not null order by s.version desc limit 1`);
    return {
      inUse,
      waiting,
      strategy: shown,
      history: shown ? await strategyHistory(c, 12) : [],
      campaigns: await campaignList(c),
      request: await strategyRequest(c),
      ground: shown ? null : await strategyGround(c),
      // Whether any model may write a strategy today, for the screen shown before the first one exists.
      strategyRow: shown ? null : ((await modelReport(c, now, env.OV_CMO_MODEL)).rows.find((r) => r.id === "strategy") ?? null),
      directions: (await all<{ id: string; text: string; by: string | null; at: Date }>(c, `select d.id, d.text, u.display_name as by, d.created_at as at from ov.cmo_directions d left join ov.users u on u.id = d.created_by where d.status = 'active' order by d.created_at desc limit 30`)).map(
        (r): Direction => ({ id: String(r.id), text: String(r.text), by: r.by ?? null, at: new Date(r.at).toISOString() }),
      ),
      lastCost: cost?.cost !== null && cost?.cost !== undefined && Number.isFinite(Number(cost.cost)) ? Number(cost.cost) : null,
    };
  });
  const open = d.request?.state === "waiting" || d.request?.state === "working";
  const st = d.strategy;
  const reviewer = can(s, "reviewer");
  const editor = can(s, "instruction_editor");
  return (
    <div className="page page-narrow strategy">
      <PageHead title="Strategy">The plan Overvoid works from, and its campaigns. Approve it, change it, or reject it here.</PageHead>
      {d.request && <Asked r={d.request} now={now} zone={zone} />}
      {st ? (
        <>
          <Plan s={st} inUse={d.inUse} waiting={d.waiting} owner={s.isOwner} refs={{ evidence: st.inputs.evidence ?? [], search: st.inputs.search ?? [], facts: st.inputs.facts ?? [] }} now={now} zone={zone} />
          <Tell owner={s.isOwner} editor={editor} directions={d.directions} lastCost={d.lastCost} open={open} now={now} zone={zone} />
          <p className="small muted" id="version">
            Version {st.version}, written <At iso={st.createdAt} now={now} zone={zone} />
            {st.model ? ` by ${modelName(st.model.modelId)}` : ""}. <a href="#written">How it was written</a>
          </p>
          <Document s={st} campaigns={d.campaigns} history={d.history} now={now} zone={zone} owner={s.isOwner} reviewer={reviewer} />
        </>
      ) : (
        <>
          <Ground g={d.ground!} qualified={d.strategyRow ? !d.strategyRow.uncovered.includes("the strategy") : null} now={now} zone={zone} />
          <Tell owner={s.isOwner} editor={editor} directions={d.directions} lastCost={d.lastCost} open={open} now={now} zone={zone} />
          {d.campaigns.length > 0 && (
            <Card id="campaigns" title="Campaigns" pad={false}>
              <ul className="divided">
                {d.campaigns.map((k) => (
                  <CampaignRow key={k.id} k={k} now={now} zone={zone} may={reviewer} />
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
