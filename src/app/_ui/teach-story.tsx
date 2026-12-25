/**
 * One piece of work as a person judges it: why it was written this way, what the editor thought, the checks, and
 * every version with what changed it. Read only: nothing here can send, change or answer the piece.
 */
import { Fragment, type ReactNode } from "react";
import Link from "next/link";
import { EDITOR_BAR } from "../../roles/voice";
import { READ_LIMITS, REQUEST_WORDS, type BriefView, type Cause, type PieceStory, type RequestView, type VersionView } from "../../web/dashboard/teach";
import { Linked } from "./content";
import { Icon } from "./icons";
import { At, Badge, Card, count, Fold, More } from "./kit";

type When = { now: Date; zone: string };
/** The person by name, or "You" for the one reading. A person no longer on record is "A person". */
export const person = (byId: string | null, by: string | null, me: string) => (byId && byId === me ? "You" : (by ?? "A person"));
const quoted = (note: string) => (note ? `“${note.replace(/[“”]/g, '"')}”` : "");

/** Who did what, as the start of a sentence: "You asked for a rewrite", "Riley wrote it in their own words". */
const did = (r: RequestView, me: string) => {
  const who = person(r.byId, r.by, me);
  return `${who} ${r.kind === "edit" && who === "You" ? "wrote it in your own words" : REQUEST_WORDS[r.kind].did}`;
};

/** What somebody answered, in a sentence: who, what they did and what they said. */
export function Said({ r, me }: { r: RequestView; me: string }) {
  return (
    <>
      <strong>{did(r, me)}</strong>
      {r.note ? `: ${quoted(r.note)}` : "."}
    </>
  );
}

function Rows({ rows }: { rows: Array<[string, ReactNode]> }) {
  return (
    <dl className="terms teach-terms">
      {rows.map(([k, v]) => (
        <Fragment key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

const lines = (xs: string[]) =>
  xs.length === 1 ? (
    xs[0]
  ) : (
    <ul className="bullets">
      {xs.map((x, n) => (
        <li key={n}>{x}</li>
      ))}
    </ul>
  );

function Brief({ b, campaign }: { b: BriefView; campaign: PieceStory["campaign"] }) {
  const rows: Array<[string, ReactNode]> = [];
  const add = (k: string, v: string) => v && rows.push([k, v]);
  add("Who it is for", b.reader);
  add("Their problem", b.problem);
  if (b.theirWords.length) rows.push(["How they put it", lines(b.theirWords.map(quoted))]);
  add("What they want", b.motivation);
  if (b.objections.length) rows.push(["What could hold them back", lines(b.objections)]);
  add("How Legiit helps", b.help);
  add("Why Legiit and not someone else", b.difference);
  add("The idea", b.concept);
  if (b.approach)
    rows.push([
      "The approach",
      <>
        <strong>{b.approach.name}.</strong> {b.approach.means}
      </>,
    ]);
  if (b.register) rows.push(["The tone", b.register]);
  if (b.sell) rows.push(["How much it sells", b.sell]);
  rows.push(["The proof it used", b.proof.length ? lines(b.proof.map((p) => p.statement ?? "A fact that is no longer on record.")) : "No verified fact: it makes no claim that needs one."]);
  add("What it asks the reader to do", b.action);
  add("Why on this channel", b.whyHere);
  const title = campaign?.title ?? b.campaign?.title ?? "";
  const taught = b.taught.guidance.length + b.taught.good.length + b.taught.bad.length + b.taught.feedback.length;
  return (
    <>
      <Rows rows={rows} />
      <h3 className="sub">The campaign it belongs to</h3>
      {title ? (
        <>
          <p>
            {campaign ? (
              <Link href={`/strategy/${encodeURIComponent(campaign.key)}`} prefetch={false}>
                {title}
              </Link>
            ) : (
              <strong>{title}</strong>
            )}
            {b.campaign?.concept ? `: ${b.campaign.concept}` : ""}
          </p>
          {b.campaign?.role && (
            <p>
              <span className="muted">Its part in the campaign: </span>
              {b.campaign.role}
            </p>
          )}
        </>
      ) : (
        <p className="muted">None: it answers one need by itself.</p>
      )}
      <h3 className="sub">What Overvoid had been taught when it wrote this</h3>
      {taught === 0 ? (
        <p className="muted">Nothing yet. Preferences and examples you add are read from the next piece on.</p>
      ) : (
        <ul className="bullets">
          {b.taught.guidance.length > 0 && (
            <li>
              {count(b.taught.guidance.length, "standing preference or instruction", "standing preferences and instructions")}
              <Fold summary="Read them">{lines(b.taught.guidance)}</Fold>
            </li>
          )}
          {b.taught.good.length + b.taught.bad.length > 0 && (
            <li>
              {[b.taught.good.length ? count(b.taught.good.length, "example of good work", "examples of good work") : "", b.taught.bad.length ? count(b.taught.bad.length, "example of what to avoid", "examples of what to avoid") : ""].filter(Boolean).join(" and ")}
              <Fold summary="Read them">
                {b.taught.good.map((x, n) => (
                  <blockquote key={`g${n}`} className="quote teach-example">
                    <strong className="small">Good work</strong>
                    {x}
                  </blockquote>
                ))}
                {b.taught.bad.map((x, n) => (
                  <blockquote key={`b${n}`} className="quote teach-example teach-avoid">
                    <strong className="small">What to avoid</strong>
                    {x}
                  </blockquote>
                ))}
              </Fold>
            </li>
          )}
          {b.taught.feedback.length > 0 && (
            <li>
              What people had asked for on this piece:
              <ul className="bullets">
                {b.taught.feedback.map((x, n) => (
                  <li key={n}>{quoted(x)}</li>
                ))}
              </ul>
            </li>
          )}
        </ul>
      )}
      <More href="/learning?view=taught">What you taught Overvoid</More>
    </>
  );
}

/** The creative brief in plain words: who the piece is for, the idea, the approach, the proof and what it asks. */
export function WhyWritten({ story, me }: { story: PieceStory; me: string }) {
  const latest = story.versions[0];
  if (!latest) return null;
  const from = story.versions.find((v) => v.brief);
  const older = from && from !== latest ? ` What follows is the brief version ${from.n} was written from.` : "";
  return (
    <Card title="Why it was written this way" id="written">
      {latest.cause.kind === "own" ? (
        <p>
          The newest version is {person(latest.cause.byId, latest.cause.by, me) === "You" ? "your" : `${person(latest.cause.byId, latest.cause.by, me)}’s`} own wording, so Overvoid wrote no brief for it.{older}
        </p>
      ) : latest.brief ? (
        <p>Before it writes, Overvoid decides who a piece is for and what it should do. This is the brief the newest version was written from.</p>
      ) : latest.briefWithheld.length ? (
        <>
          <p>Overvoid&apos;s brief for the newest version read as recruiting sellers, so the writer never saw it. The piece was written from the need and the verified facts alone.{older}</p>
          {lines(latest.briefWithheld)}
        </>
      ) : (
        <p className="muted">No brief is on record for the newest version.{older}</p>
      )}
      {from?.brief && <Brief b={from.brief} campaign={story.campaign} />}
    </Card>
  );
}

const OUTCOME: Record<string, { label: string; tone: "good" | "warn" | "bad" }> = { publish: { label: "Good to go", tone: "good" }, revise: { label: "Asked for changes", tone: "warn" }, reject: { label: "Turned down", tone: "bad" } };
const ten = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/** The editor's verdict on the newest version: the decision in words, its six scores and what it asked to change. */
export function EditorCard({ story, me }: { story: PieceStory; me: string }) {
  const v = story.versions[0];
  if (!v) return null;
  const e = v.editor;
  return (
    <Card title="What the editor thought" id="editor" action={e ? <Badge tone={OUTCOME[e.outcome]!.tone}>{OUTCOME[e.outcome]!.label}</Badge> : undefined}>
      <p className="small muted">The editor reads a finished piece the way a demanding reader would and judges its quality. It does not check facts or rules: the checks below do that.</p>
      {!e ? (
        <p>
          {v.cause.kind === "own"
            ? `The editor did not judge the newest version. It is ${person(v.cause.byId, v.cause.by, me) === "You" ? "your" : `${person(v.cause.byId, v.cause.by, me)}’s`} own wording: it was checked for facts, policy and the seller rule, and it was not rewritten.`
            : v.passed
              ? "No verdict from the editor is on record for the newest version."
              : "The editor did not read the newest version, because it had not passed its checks. The editor only reads a piece the checks have passed."}
        </p>
      ) : (
        <>
          <p className="lede">{e.says}</p>
          {e.note && <blockquote className="quote teach-note">{e.note}</blockquote>}
          <ul className="teach-scores" aria-label="The editor's six scores">
            {e.scores.map((s) => (
              <li key={s.key} className={s.low ? "teach-score low" : "teach-score"}>
                <span>{s.name}</span>
                <span className="num strong">
                  {ten(s.outOfTen)} out of 10{s.low ? ", too low" : ""}
                </span>
                <span className="hbar-track" aria-hidden="true">
                  <span className="hbar-fill" style={{ width: `${Math.max(0, Math.min(100, s.outOfTen * 10))}%` }} />
                </span>
              </li>
            ))}
          </ul>
          <p className="small muted">
            To go out as written, every score must reach {ten(EDITOR_BAR.minEach * 10)} out of 10 and the average {ten(EDITOR_BAR.minMean * 10)}.{e.average !== null ? ` This version averages ${ten(e.average)}.` : ""}
          </p>
          {e.best && (
            <p>
              <span className="muted">What it liked best: </span>
              {e.best}
            </p>
          )}
          <p>
            <span className="muted">Would it work just as well under a competitor&apos;s name? </span>
            {e.swap.generic ? `Yes${e.swap.why ? `: ${e.swap.why}` : "."}` : "No."}
          </p>
          <h3 className="sub">What it asked to change</h3>
          {e.problems.length ? (
            <ul className="stack-sm teach-problems">
              {e.problems.map((p, n) => (
                <li key={n}>
                  <strong>{p.name}.</strong> {p.detail}
                  {p.fix && (
                    <>
                      <br />
                      <span className="muted">How to fix it: </span>
                      {p.fix}
                    </>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Nothing.</p>
          )}
        </>
      )}
    </Card>
  );
}

function Check({ ok, title, children }: { ok: boolean | null; title: string; children: ReactNode }) {
  return (
    <li className="teach-check">
      <span className={ok === null ? "muted" : ok ? "good" : "bad"}>
        <Icon name={ok === null ? "info" : ok ? "done" : "alert"} size={20} />
      </span>
      <div>
        <strong>{title}</strong>
        <div>{children}</div>
      </div>
    </li>
  );
}

/** The factual review, the seller rule and the rules checked in code, kept apart from the editor's judgement. */
export function ChecksCard({ story, children }: { story: PieceStory; children?: ReactNode }) {
  const v = story.versions[0];
  if (!v)
    return (
      <Card title="Checks" id="checks">
        <p className="muted">Nothing to check yet.</p>
        {children}
      </Card>
    );
  const c = v.checks;
  const found = (c.facts && !c.facts.pass) || c.sellerRule?.recruits || c.rules.length > 0;
  return (
    <Card title="Checks" id="checks" action={<Badge tone={c.passed ? "good" : found ? "bad" : "idle"}>{c.passed ? "Passed" : found ? "Did not pass" : "Nothing found"}</Badge>}>
      <p className="small muted">The editor judges quality. The checks judge facts and rules, and a good verdict from the editor never overrules them.</p>
      <ul className="teach-checks">
        <Check ok={c.facts ? c.facts.pass : null} title="Facts and policy">
          {!c.facts ? "No review is on record for the newest version." : c.facts.pass ? "A separate review read it against the verified facts and found nothing wrong." : c.facts.problems.length ? lines(c.facts.problems) : "The review did not pass it, and recorded no reason."}
        </Check>
        <Check ok={c.sellerRule ? !c.sellerRule.recruits : null} title="The seller rule">
          {!c.sellerRule
            ? "No check is on record for the newest version."
            : c.sellerRule.recruits
              ? `It reads as recruiting freelancers or sellers${c.sellerRule.reason ? `: ${c.sellerRule.reason}` : "."} Overvoid never does that, so this version can never go out.`
              : "It does not recruit freelancers or sellers."}
        </Check>
        <Check ok={c.rules.length === 0} title="Rules checked in code">
          {c.rules.length ? lines(c.rules) : "Length, links, claims and the channel's own limits: nothing is broken."}
        </Check>
      </ul>
      {!c.passed && !found && <p>{v.editor && v.editor.outcome !== "publish" ? "The checks found nothing wrong. This version is held back by the editor's verdict, not by a check." : "This version is recorded as not passed, and the records do not say which check stopped it."}</p>}
      {c.relied.length > 0 && (
        <Fold summary={`The facts it states (${c.relied.length})`}>
          <ul className="bullets">
            {c.relied.map((f) => (
              <li key={f.key}>{f.statement ?? "A fact that is no longer on record."}</li>
            ))}
          </ul>
        </Fold>
      )}
      {children}
    </Card>
  );
}

function causeOf(c: Cause, me: string): { short: string; long: ReactNode } {
  if (c.kind === "first") return { short: "the first version", long: "The first version Overvoid wrote." };
  if (c.kind === "own") {
    const who = person(c.byId, c.by, me);
    return {
      short: `${who === "You" ? "your" : `${who}’s`} own wording`,
      long: (
        <>
          <strong>{who} wrote this version in {who === "You" ? "your" : "their"} own words.</strong> It was checked for facts, policy and the seller rule. It was not rewritten, and the editor did not judge it.{c.note ? ` ${who === "You" ? "You" : "They"} noted: ${quoted(c.note)}` : ""}
        </>
      ),
    };
  }
  if (c.kind === "request") {
    return {
      short: did(c.request, me),
      long: (
        <>
          <Said r={c.request} me={me} /> Overvoid wrote it again.
        </>
      ),
    };
  }
  return {
    short: "Overvoid wrote it again",
    long: c.after === "checks" ? "Overvoid wrote it again, because the version before had not passed its checks." : c.after === "editor" ? "Overvoid wrote it again after the editor turned the version before down." : "Overvoid wrote it again. The records do not say what prompted it.",
  };
}

function VersionText({ v, label }: { v: VersionView; label: string }) {
  return (
    <div>
      <h4>{label}</h4>
      {v.subject && (
        <p className="small">
          <span className="muted">Subject:</span> <strong>{v.subject}</strong>
        </p>
      )}
      {v.title && v.title !== v.subject && <p className="strong">{v.title}</p>}
      <div className="post-text">
        <Linked text={v.text || "No text was recorded."} />
      </div>
    </div>
  );
}

function Judged({ v }: { v: VersionView }) {
  const editor = v.editor ? v.editor.says : v.cause.kind === "own" ? "The editor did not judge it." : "The editor did not read it.";
  const c = v.checks;
  const stopped = [c.facts && !c.facts.pass ? "the factual review" : "", c.sellerRule?.recruits ? "the seller rule" : "", c.rules.length ? "a rule checked in code" : ""].filter(Boolean);
  const checks = c.passed ? "It passed every check." : stopped.length ? `It did not pass: ${stopped.join(" and ")} stopped it.` : v.editor && v.editor.outcome !== "publish" ? "The checks found nothing wrong." : "It is recorded as not passed.";
  return (
    <p className="small muted">
      {editor} {checks}
    </p>
  );
}

function Corrections({ v }: { v: VersionView }) {
  const k = v.corrections;
  if (!k.count && !k.editor.length && !k.checks.length) return null;
  return (
    <Fold summary={k.count ? `Corrected ${count(k.count, "time")} before it was kept` : "Corrected before it was kept"}>
      <p className="small muted">While writing, Overvoid sends a piece back to the writer when the editor or a check asks for a change. Only the result is kept as a version.</p>
      {k.editor.length > 0 && (
        <>
          <p className="strong">The editor asked for</p>
          <ul className="bullets">
            {k.editor.map((x, n) => (
              <li key={n}>{x}</li>
            ))}
          </ul>
        </>
      )}
      {k.checks.length > 0 && (
        <>
          <p className="strong">The checks asked for</p>
          <ul className="bullets">
            {k.checks.map((x, n) => (
              <li key={n}>{x}</li>
            ))}
          </ul>
        </>
      )}
    </Fold>
  );
}

/** Every version, newest first, with what changed it, and the text before and after side by side. */
export function VersionsCard({ story, me, now, zone }: { story: PieceStory; me: string } & When) {
  const vs = story.versions;
  if (!vs.length) return null;
  return (
    <Card title="Versions" id="versions" action={<span className="muted small">{count(vs.length, "version")}</span>}>
      {vs.length === 1 && <p className="small muted">This is the only version. When it is written again, this text stays here so you can compare the two.</p>}
      <div className="teach-pairs">
        {vs.map((v, i) => {
          const before = vs[i + 1];
          const cause = causeOf(v.cause, me);
          const body = (
            <>
              <p>{cause.long}</p>
              <Judged v={v} />
              <Corrections v={v} />
              <div className={before ? "teach-ba" : "teach-ba teach-one"}>
                {before && <VersionText v={before} label={`Before: version ${before.n}`} />}
                <VersionText v={v} label={before ? `After: version ${v.n}` : `Version ${v.n}`} />
              </div>
            </>
          );
          const head = (
            <>
              Version {v.n}
              {i === 0 && vs.length > 1 ? ", the newest" : ""}: {cause.short}
            </>
          );
          return i === 0 ? (
            <section key={v.id} className="teach-version" aria-labelledby={`v-${v.id}`}>
              <div className="row row-between">
                <h3 id={`v-${v.id}`}>{head}</h3>
                <span className="small muted">
                  <At iso={v.at} now={now} zone={zone} />
                </span>
              </div>
              {body}
            </section>
          ) : (
            <details key={v.id} className="fold teach-version">
              <summary>
                <span>
                  {head}
                  <span className="muted small">
                    {" · "}
                    <At iso={v.at} now={now} zone={zone} />
                  </span>
                </span>
              </summary>
              {body}
            </details>
          );
        })}
      </div>
    </Card>
  );
}

/** How many examples and preferences the writer is given, in words, from what the reader of them does. */
export const READ_WORDS = `Each time it writes, Overvoid is given the ${READ_LIMITS.preferences} newest preferences and instructions that apply, and up to ${READ_LIMITS.examples} examples of good work and ${READ_LIMITS.examples} of what to avoid, starting with examples of the same kind of piece.`;
