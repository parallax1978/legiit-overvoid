/**
 * Pieces shared by the Strategy screen and a campaign's page: the evidence and the facts behind a claim, one click
 * away, and who wrote a document, when and at what cost. Everything shown is what was stored beside the strategy or the
 * campaign when it was written (src/engine/pipeline/strategy-types.ts); an id that was not stored says so.
 */
import type { ReactNode } from "react";
import type { EvidenceRef, FactRef, SearchRef } from "../../../engine/pipeline/strategy-types";
import { fallbackWords, modelName } from "../../../web/dashboard/model-lines";
import type { ModelUse } from "../../../web/dashboard/strategy";
import { statementKind } from "../../_lib/opportunity-words";
import { day } from "../../_lib/time";
import { host, plainQuote, product } from "../../_lib/words";
import { At, count, Fold, More, type Tone } from "../../_ui/kit";
import { list, usd } from "../accounts/ai/observed";

export const sentence = (s: string): string => {
  const t = s.trim();
  return t ? `${t.replace(/^./, (c) => c.toUpperCase())}${/[.!?…]$/.test(t) ? "" : "."}` : "";
};
/** A web address that is safe to link, or null. */
const web = (u: string | null | undefined): string | null => (u && /^https?:\/\//i.test(u) ? u : null);
const dated = (iso: string | null | undefined): string | null => (iso && !Number.isNaN(Date.parse(iso)) ? day(iso, "UTC") : null);
const number = (n: number | null | undefined, digits = 0): string => (n === null || n === undefined ? "not measured" : n.toLocaleString("en-US", { maximumFractionDigits: digits }));

/** The words a strategy uses for its own decisions, as a person reads them. */
export const THEME_STATUS: Record<string, { label: string; tone: Tone; means: string }> = {
  pursue: { label: "Pursue", tone: "good", means: "Overvoid is acting on this now." },
  watch: { label: "Watch", tone: "warn", means: "Not acted on yet. Overvoid keeps reading for more evidence." },
  drop: { label: "Drop", tone: "idle", means: "Set aside." },
};
export const RESPONSE: Record<string, string> = {
  article: "an article", post: "social posts", newsletter: "a newsletter", email: "an email", landing_page: "a landing page", comparison_page: "a comparison page", video: "a video", reply: "replies where people ask",
  outreach: "outreach", partnership: "a partnership", site_change: "a change to the site", assignment: "a task for a person", research: "more research", none: "nothing yet",
};
export const PERSON: Record<string, string> = { owner: "Chris", developer: "A developer", marketer: "A marketer", writer: "A writer", designer: "A designer" };
/** The reasoning effort a run asked for, as a person would say it. */
const EFFORT: Record<string, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Maximum" };
export const CAMPAIGN_STATE: Record<string, { label: string; tone: Tone; means: string }> = {
  proposed: { label: "Being planned", tone: "idle", means: "The strategy proposed it. Its plan is not written yet." },
  ready: { label: "Waiting for a decision", tone: "warn", means: "Its plan is written. It waits for a reviewer or the owner: run it, or leave it out." },
  approved: { label: "Approved", tone: "good", means: "A person set it to run. Its pieces can be prepared for publishing where an account allows it." },
  declined: { label: "Declined", tone: "idle", means: "A person left it out. Nothing more is written for it and none of its pieces is sent." },
  closed: { label: "Closed", tone: "idle", means: "Overvoid closed it. Nothing more is written for it." },
};
/** Where the credit blocker is told in full (src/web/dashboard/work-blockers.ts, CREDIT_KEY). */
export const CREDIT_BLOCKER_HREF = "/team/blockers?open=credit%3Aai";
/** A campaign whose plan waits: the badge and the sentence, in place of "Being planned". */
export function planWaitWords(w: { credit: boolean; reason: string } | null): { label: string; tone: Tone; means: string } | null {
  if (!w) return null;
  if (w.credit) return { label: "Waiting for AI credit", tone: "warn", means: "The strategy proposed it. Its plan waits for AI credit: the model provider refuses requests while the account has none." };
  return { label: "Plan waiting", tone: "idle", means: `The strategy proposed it. Its plan is not written yet. It is waiting: ${sentence(w.reason)}` };
}

/**
 * A campaign whose plan is written and whose pieces are not all written yet: the badge and the sentence, in place of
 * "Being planned". When a model's test stands in the way of the pieces, the words say so.
 */
export function piecesWords(p: { wait: "credit" | "testing" | "problem" | null } | null): { label: string; tone: Tone; means: string } | null {
  if (!p) return null;
  if (p.wait === "credit")
    return { label: "Pieces wait for AI credit", tone: "warn", means: "Its plan is written. Its pieces are not written yet: the model chosen for that work has to pass its test first, and the test stopped because AI credit ran short." };
  if (p.wait === "problem")
    return { label: "Pieces waiting", tone: "warn", means: "Its plan is written. Its pieces are not written yet: the test of the models chosen for that work ended in a problem, which is listed with its own fix." };
  if (p.wait === "testing")
    return { label: "Pieces waiting", tone: "idle", means: "Its plan is written. Its pieces are not written yet: the models chosen for that work are being tested, and Overvoid writes the pieces by itself once one has passed." };
  return { label: "Writing its pieces", tone: "idle", means: "Its plan is written. Overvoid is writing its pieces as private drafts; a reviewer or the owner can decide once they are written." };
}

export const CHANNEL_STATE: Record<string, { label: string; tone: Tone }> = {
  ready: { label: "Ready", tone: "good" },
  needs_permission: { label: "Connected, not allowed to publish", tone: "warn" },
  needs_connection: { label: "Not connected", tone: "idle" },
  needs_developer: { label: "Needs a developer", tone: "idle" },
  off: { label: "Off", tone: "idle" },
};

function Said({ e }: { e: EvidenceRef }) {
  const quote = plainQuote(e.quote);
  const url = web(e.url);
  const kind = statementKind(e.signal);
  const on = dated(e.observed);
  return (
    <li className="stack-sm">
      {quote ? <blockquote className="quote">“{quote}”</blockquote> : <p className="small muted">The words quoted are page code and are not shown.</p>}
      <p className="small">
        <span className="strong">{e.speaker ? sentence(e.speaker).slice(0, -1) : "The text does not show who is writing"}</span>
        {kind ? ` · ${kind}` : ""}
        {e.wants ? ` · wants: ${e.wants}` : ""}
      </p>
      <p className="small muted row">
        {url ? (
          <More href={url} external>
            {host(url) || "Open the source"}
          </More>
        ) : (
          <span>No link is recorded</span>
        )}
        <span>{on ? `said or last seen ${on}` : "date not recorded"}</span>
        <span>{product(e.product)}</span>
      </p>
    </li>
  );
}

function Searched({ s }: { s: SearchRef }) {
  const page = web(s.page);
  return (
    <li className="stack-sm">
      <p>
        People search for <strong>“{s.query}”</strong>
      </p>
      <p className="small">
        Shown {number(s.impressions)} times · clicked {number(s.clicks)} times · average position {number(s.position, 1)}
      </p>
      <p className="small muted row">
        <span>{s.source}</span>
        {page && (
          <More href={page} external>
            The page it leads to
          </More>
        )}
      </p>
    </li>
  );
}

/**
 * The evidence behind one claim, folded away and one click from it: each quote with who said it, what kind of statement
 * it is, the link and the date. Search figures cited the same way are shown as figures.
 */
export function Evidence({ ids, evidence, search = [], label = "The evidence" }: { ids: readonly string[]; evidence: readonly EvidenceRef[]; search?: readonly SearchRef[]; label?: string }) {
  if (!ids.length) return <p className="small muted">No evidence is cited for this.</p>;
  const said = new Map(evidence.map((e) => [e.id, e]));
  const searched = new Map(search.map((s) => [s.id, s]));
  const found = [...new Set(ids)].map((id) => said.get(id) ?? searched.get(id)).filter((x): x is EvidenceRef | SearchRef => !!x);
  const missing = new Set(ids).size - found.length;
  return (
    <Fold summary={`${label} (${found.length})`}>
      <ul className="evidence">{found.map((x) => ("quote" in x ? <Said key={x.id} e={x} /> : <Searched key={x.id} s={x} />))}</ul>
      {missing > 0 && <p className="small muted">{count(missing, "more cited item was", "more cited items were")} not stored with this version, so they cannot be shown.</p>}
    </Fold>
  );
}

/** The verified facts behind one claim, folded away and one click from it, each with the page it was checked against. */
export function Facts({ ids, facts, label = "The facts it rests on" }: { ids: readonly string[]; facts: readonly FactRef[]; label?: string }) {
  if (!ids.length) return <p className="small muted">No verified fact is cited for this.</p>;
  const by = new Map(facts.map((f) => [f.id, f]));
  const found = [...new Set(ids)].map((id) => by.get(id)).filter((f): f is FactRef => !!f);
  const missing = new Set(ids).size - found.length;
  return (
    <Fold summary={`${label} (${found.length})`}>
      <ul className="evidence">
        {found.map((f) => {
          const source = web(f.source);
          return (
            <li key={f.id} className="stack-sm">
              <p>{sentence(f.statement)}</p>
              <p className="small muted row">
                {source ? (
                  <More href={source} external>
                    Checked against {host(source)}
                  </More>
                ) : (
                  <span>No source page is recorded for this fact</span>
                )}
                <span>{product(f.product)}</span>
              </p>
            </li>
          );
        })}
      </ul>
      {missing > 0 && <p className="small muted">{count(missing, "more cited fact was", "more cited facts were")} not stored with this version, so they cannot be shown.</p>}
    </Fold>
  );
}

/** "Fallback for <model> because …", when another model than the first choice wrote it; null otherwise. */
export function fallbackLine(m: ModelUse): string | null {
  if (!m.fallbackFor) return null;
  const first = modelName(m.fallbackFor);
  const why = fallbackWords({ fallbackFor: m.fallbackFor, fallbackWhy: m.fallbackWhy }).map((w) => (w.startsWith(`${first} `) ? `it ${w.slice(first.length + 1)}` : w));
  return `Fallback for ${first}${why.length ? ` because ${list(why)}` : ""}.`;
}

/** When a document was written, by which model and what the provider charged for it. */
export function WrittenBy({ model, at, now, zone, children, verb = "Written" }: { model: ModelUse | null; at: string; now: Date; zone: string; children?: ReactNode; verb?: string }) {
  const fallback = model ? fallbackLine(model) : null;
  return (
    <dl className="terms written">
      <dt>{verb}</dt>
      <dd>
        <At iso={at} now={now} zone={zone} exactly />
      </dd>
      <dt>Model</dt>
      <dd>
        {model ? (
          <>
            {modelName(model.modelId)}
            <span className="hint block break">
              {model.modelId}
              {model.servedModelId && model.servedModelId !== model.modelId ? `, answered as ${model.servedModelId}` : ""}
            </span>
            {fallback && <span className="block">{fallback}</span>}
          </>
        ) : (
          <span className="muted">Not recorded</span>
        )}
      </dd>
      {model?.effort && (
        <>
          <dt>Reasoning effort</dt>
          <dd>{EFFORT[model.effort] ?? sentence(model.effort).slice(0, -1)}</dd>
        </>
      )}
      <dt>Cost</dt>
      <dd>
        {model ? sentence(usd(model.costUsd)).slice(0, -1) : "Not reported"}
        {model && model.costUsd === null && <span className="hint block">The provider reported no charge for this call. It is not counted as free.</span>}
      </dd>
      {children}
    </dl>
  );
}
