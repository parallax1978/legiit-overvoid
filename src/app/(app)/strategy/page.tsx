import Link from "next/link";
import { context, read } from "../../_lib/data";
import { product } from "../../_lib/words";
import { modelReport } from "../../../web/dashboard/ai";
import { citedItems, citedText, wordingOf, type CitedRefs } from "../../../web/dashboard/cited";
import { modelName } from "../../../web/dashboard/model-lines";
import { campaignList, currentStrategy, strategyHistory, type CampaignView, type StrategyView } from "../../../web/dashboard/strategy";
import { refreshStrategyAction } from "../../strategy-actions";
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
      A fresh strategy was asked for <At iso={r.askedAt} now={now} zone={zone} />.
    </>
  );
  return (
    <p className={r.state === "failed" ? "notice notice-bad" : "notice"} id="asked">
      {r.state === "working" ? (
        <>{asked} Overvoid is writing it now. This page shows it when it is ready.</>
      ) : r.state === "waiting" ? (
        <>
          {asked} {r.note ? `It is waiting: ${sentence(r.note)}` : "Overvoid has not started on it yet. This page shows it when it is ready."}
        </>
      ) : r.state === "finished" ? (
        <>
          {asked} Overvoid looked and wrote no new version{r.note ? `: ${sentence(r.note)}` : ". It recorded no reason."}
        </>
      ) : (
        <>
          {asked} The attempt stopped on an error, so no new version was written. <Link href="/settings/diagnostics">See diagnostics</Link>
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

function CampaignRow({ k, now, zone }: { k: CampaignView; now: Date; zone: string }) {
  // A plan that waits says what for, and a plan that is written says its pieces are next, in place of "Being planned".
  const st = planWaitWords(k.planWait) ?? piecesWords(k.pieces) ?? CAMPAIGN_STATE[k.state] ?? { label: k.state, tone: "idle" as const, means: "" };
  // Closed by Overvoid before a plan was written: its record says why ("Not planned. <reason>").
  const unplanned = k.state !== "proposed" && !k.proposal?.research;
  return (
    <li className="stack-sm">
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
        {k.strategyVersion !== null ? ` · proposed by version ${k.strategyVersion} of the strategy` : ""} · <At iso={k.createdAt} now={now} zone={zone} />
        {k.decidedAt && k.decidedBy ? ` · ${k.state === "approved" ? "approved" : k.state === "declined" ? "declined" : "decided"} by ${k.decidedBy}` : ""}
      </p>
      <p className="small">
        {unplanned ? (k.decisionNote ? sentence(k.decisionNote) : "Overvoid closed it before a plan was written.") : st.means}{" "}
        <More href={`/strategy/${k.key}`}>{k.state === "ready" ? "Read the plan and decide" : k.state === "proposed" || unplanned ? "Open the campaign" : "Read the plan"}</More>
      </p>
    </li>
  );
}

function Document({ s, campaigns, history, now, zone }: { s: StrategyView; campaigns: CampaignView[]; history: Awaited<ReturnType<typeof strategyHistory>>; now: Date; zone: string }) {
  const b = s.body;
  const evidence = s.inputs.evidence ?? [];
  const facts = s.inputs.facts ?? [];
  const search = s.inputs.search ?? [];
  const audiences = new Map((b.audiences ?? []).map((a) => [a.id, a]));
  const themes = [...(b.themes ?? [])].sort((x, y) => (STATUS_ORDER[x.status] ?? 3) - (STATUS_ORDER[y.status] ?? 3));
  const earlier = history.filter((h) => h.version !== s.version);
  const known = new Set(campaigns.map((k) => k.key));
  const unstarted = (b.campaigns ?? []).filter((k) => !known.has(k.key));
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
        {[["summary", "In short"], ["changed", s.version > 1 ? "What changed" : "What it rests on"], ["positioning", "Positioning"], ["audiences", "Who it is for"], ["themes", "Themes"], ["research", "Research next"], ["needs", "What it needs"], ["campaigns", "Campaigns"], ...(cited.length ? [["cited", "What it cites"]] : []), ["written", "How it was written"]].map(([id, label]) => (
          <a key={id} href={`#${id}`}>
            {label}
          </a>
        ))}
      </nav>

      <Card id="summary" title="In short">
        {paragraphs(b.summary).map((p, n) => (
          <p key={n} className="lede">
            {T(p)}
          </p>
        ))}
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

      <Card id="campaigns" title="Campaigns" pad={false}>
        {campaigns.length === 0 && unstarted.length === 0 ? (
          <p className="card-pad muted">{(b.campaigns ?? []).length ? "The campaigns this version proposes are not on record yet." : "This version proposes no campaign: the evidence supports none yet."}</p>
        ) : (
          <>
            <p className="card-pad muted">A campaign is a plan Overvoid prepared from a theme. Approving one publishes nothing by itself.</p>
            <ul className="divided">
              {campaigns.map((k) => (
                <CampaignRow key={k.id} k={k} now={now} zone={zone} />
              ))}
              {unstarted.map((k) => (
                <li key={k.key} className="stack-sm">
                  <div className="row row-between row-top">
                    <h3 className="grow">{W(k.title)}</h3>
                    <Badge>Not started</Badge>
                  </div>
                  <p>{T(sentence(k.whyNow))}</p>
                  <p className="small muted">{product(k.product)} · this version proposes it, and no plan is on record yet</p>
                </li>
              ))}
            </ul>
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

      <Card id="history" title="Earlier versions" pad={false}>
        {earlier.length === 0 ? (
          <p className="card-pad muted">This is the first version.</p>
        ) : (
          <ul className="divided">
            {earlier.map((h) => (
              <li key={h.version} className="stack-sm">
                <p className="strong">
                  Version {h.version} · <At iso={h.createdAt} now={now} zone={zone} />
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

/** The current marketing strategy as a document, and the campaigns prepared from it. */
export default async function Strategy() {
  const { s, now, zone, env } = await context();
  const d = await read(async (c) => {
    const strategy = await currentStrategy(c);
    return {
      strategy,
      history: strategy ? await strategyHistory(c, 12) : [],
      campaigns: await campaignList(c),
      request: await strategyRequest(c),
      ground: strategy ? null : await strategyGround(c),
      // Whether any model may write a strategy today, for the screen shown before the first one exists.
      strategyRow: strategy ? null : ((await modelReport(c, now, env.OV_CMO_MODEL)).rows.find((r) => r.id === "strategy") ?? null),
    };
  });
  const open = d.request?.state === "waiting" || d.request?.state === "working";
  const st = d.strategy;
  return (
    <div className="page page-narrow strategy">
      <PageHead
        title="Strategy"
        action={
          s.isOwner && !open ? (
            <Form action={refreshStrategyAction} className="inline-form" guard={false} label="Refresh the strategy">
              <Submit className="btn" busy="Asking…">
                <Icon name="refresh" size={16} /> Refresh the strategy now
              </Submit>
            </Form>
          ) : undefined
        }
      >
        What Overvoid is trying to do for Legiit, why, and the campaigns it has prepared.
      </PageHead>
      {st && (
        <p className="small muted" id="version">
          Version {st.version}, written <At iso={st.createdAt} now={now} zone={zone} />
          {st.model ? ` by ${modelName(st.model.modelId)}` : ""}. Overvoid rewrites it when what it reads changes enough. <a href="#written">How it was written</a>
        </p>
      )}
      {d.request && <Asked r={d.request} now={now} zone={zone} />}
      {st ? (
        <Document s={st} campaigns={d.campaigns} history={d.history} now={now} zone={zone} />
      ) : (
        <>
          <Ground g={d.ground!} qualified={d.strategyRow ? !d.strategyRow.uncovered.includes("the strategy") : null} now={now} zone={zone} />
          {d.campaigns.length > 0 && (
            <Card id="campaigns" title="Campaigns" pad={false}>
              <ul className="divided">
                {d.campaigns.map((k) => (
                  <CampaignRow key={k.id} k={k} now={now} zone={zone} />
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
