/**
 * Everything a person needs to decide one waiting item: what would go out, from where, to whom, what it changes, what
 * must be approved and by whom. Nothing that matters to the decision is cut short.
 */
import Link from "next/link";
import type * as read from "../../web/dashboard/read";
import type { WebSession } from "../../web/session";
import type { SitePreview } from "../../site/preview";
import { describeRedirect } from "../../site/render";
import { decideAction } from "../actions";
import { rewordAction } from "../teach-actions";
import { ACTION_KIND, channel, REVIEW, words } from "../_lib/words";
import { Form, Submit } from "./client";
import { MediaFiles, PostPreview } from "./content";
import { money, plain } from "./format";
import { At, Badge, Fold, More } from "./kit";
import { PurchaseTerms } from "./purchase";

type Item = Awaited<ReturnType<typeof read.decisionsWaiting>>[number];
const ROLE: Record<string, string> = { owner: "Chris", reviewer: "a reviewer", purchase_approver: "a purchase approver", operator: "an operator", instruction_editor: "an instruction editor" };
export const reviewName = (k: string) => REVIEW[k] ?? words(k.replace(/^exception:/, ""));
/** A named recipient as the approval binds it: name and address. */
const named = (r: { id: string; name?: string; address?: string }) => (r.name && r.address ? `${r.name} <${r.address}>` : (r.name ?? r.address ?? r.id));

/** A requested item shown whole, exactly as it will be sent, with whether the outgoing message carries it once. */
export function RequestedItems({ items }: { items: Array<{ id: string; kind: string; title: string; body: string; inMessage: number }> }) {
  return items.map((x) => (
    <div key={x.id} className="requested-item stack-sm">
      <p>
        <strong>
          Requested {x.kind}: {x.title}
        </strong>
        <br />
        <span className={x.inMessage === 1 ? "small muted" : "small bad"}>{x.inMessage === 1 ? "In the message once, exactly as shown." : x.inMessage === 0 ? "Not in the message: it will not be sent as the delivery." : `In the message ${x.inMessage} times: it will not be sent.`}</span>
      </p>
      <blockquote className="quote">{x.body}</blockquote>
    </div>
  ));
}

/** What a pitch proposing Chris changes against the message he approved, part by part. */
export function PitchChanges({ changes }: { changes: Array<{ part: string; before: string | null; after: string }> }) {
  if (!changes.length) return null;
  return (
    <div className="pitch-changes notice notice-warn">
      <p>
        <strong>{changes.some((x) => x.before !== null) ? "Differs from the recorded pitch" : "No earlier pitch is recorded, so all of this is new"}</strong>
      </p>
      <ul className="bullets">
        {changes.map((x, n) => (
          <li key={n}>
            {words(x.part)}: {x.before !== null ? <del>{x.before}</del> : null} {x.before !== null ? "→ " : "new: "}
            <ins>{x.after}</ins>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Version({ label, v }: { label: string; v: unknown }) {
  if (v === null || v === undefined) return null;
  const o = typeof v === "object" ? (v as Record<string, unknown>) : { text: v };
  return (
    <div className="version stack-sm">
      <h3>{label}</h3>
      {Object.entries(o).map(([k, x]) => (
        <div key={k}>
          <span className="muted small">{words(k)}</span>
          <p className="post-text">{plain(x)}</p>
        </div>
      ))}
    </div>
  );
}

/**
 * A change to Overvoid's own site: the live state the approval binds to and the state after approval, each version
 * rendered by the public template in a private, sandboxed frame (no scripts, no forms, no navigation).
 */
function SiteChange({ id, site }: { id: string; site: SitePreview }) {
  const problems = site.problems.length > 0 && (
    <ul role="alert" className="notice notice-bad">
      {site.problems.map((p) => (
        <li key={p}>{p}</li>
      ))}
    </ul>
  );
  if (site.kind === "redirect") {
    return (
      <>
        {problems}
        <div className="ba compare">
          <div className="version stack-sm">
            <h3>Live now</h3>
            <p>{site.live ? describeRedirect(site.live.state) : "Not known"}</p>
          </div>
          <div className="version stack-sm">
            <h3>After approval</h3>
            <p>{site.proposed ? describeRedirect(site.proposed.state) : "No valid change"}</p>
          </div>
        </div>
      </>
    );
  }
  const arms = (["control", "variant"] as const).filter((arm) => arm === "control" || site.live?.state.variant || site.proposed?.state.variant);
  return (
    <>
      {problems}
      {arms.map((arm) => (
        <div className="ba compare" key={arm}>
          {(["live", "proposed"] as const).map((side) => {
            const st = site[side];
            const shown = st && (arm === "control" || st.state.variant);
            const label = `${side === "live" ? "Live now" : "After approval"}${arms.length > 1 ? ` · ${arm}` : ""}`;
            return (
              <div className="version stack-sm" key={side}>
                <h3>{label}</h3>
                {shown ? (
                  <iframe title={`${label}: /${site.slug}`} src={`/items/${id}/site-preview?side=${side}&arm=${arm}`} sandbox="" loading="lazy" className="site-preview preview-frame" />
                ) : (
                  <p className="muted">{side === "live" && !st ? "Not live yet: a new page." : arm === "variant" ? "No variant." : "No valid change."}</p>
                )}
              </div>
            );
          })}
        </div>
      ))}
      <p className="muted small">
        /{site.slug} · state {site.live?.stateHash.slice(0, 12) ?? "new"} → {site.proposed?.stateHash.slice(0, 12) ?? "none"}. The approval covers the live page shown here. If the page changes first, the change is refused and prepared again.
      </p>
    </>
  );
}

/** Longer than this, a post is shown by the sentence the reply answers, with the whole post one press away. */
const WHOLE = 700;

/** The message a reply answers, with who wrote it, when, and where it can be read (D-119). */
function Original({ i, now, zone }: { i: Item; now: Date; zone: string }) {
  const o = i.answers;
  if (!o) return null;
  const where = channel(i.preview.channel || i.action?.channel);
  const long = o.text.length > WHOLE;
  return (
    <div className="original stack-sm">
      <p>
        <strong>{o.who ?? "Somebody"} wrote</strong>
        <span className="muted small">
          {" "}
          on {where}
          {o.at ? (
            <>
              {" "}
              · <At iso={o.at} now={now} zone={zone} />
            </>
          ) : null}
        </span>
      </p>
      {o.text ? <blockquote className="quote">{long ? (o.asks ?? `${o.text.slice(0, WHOLE).trimEnd()}…`) : o.text}</blockquote> : <p className="muted">Its text is no longer kept here.</p>}
      {long && (
        <Fold summary="Read all of what they wrote">
          <p className="post-text">{o.text}</p>
        </Fold>
      )}
      {o.url && (
        <p>
          <More href={o.url} external>
            See it on {where}
          </More>
        </p>
      )}
      <p>
        <strong>The reply waiting for you</strong>
      </p>
    </div>
  );
}

export function DecisionBody({ i, media = [], full, now, zone }: { i: Item; media?: read.MediaView[]; full?: boolean; now: Date; zone: string }) {
  const p = i.preview;
  // The heading and the message above already say who a public reply answers.
  const toKnown = !!i.answers && p.recipients.every((r) => (r.address ?? r.id) === i.answers!.who);
  const changes = p.before !== null && p.before !== undefined;
  return (
    <>
      <Original i={i} now={now} zone={zone} />
      <PitchChanges changes={p.ruleCChanges} />
      {p.site ? (
        full ? (
          <SiteChange id={i.id} site={p.site} />
        ) : (
          <p>
            Change to published content. <More href={`/items/${i.id}`}>See the exact before and after</More>
          </p>
        )
      ) : changes ? (
        <div className="ba compare">
          <Version label="Live now" v={p.before} />
          <Version label="After approval" v={p.after} />
        </div>
      ) : (
        <PostPreview ch={p.channel || i.action?.channel || ""} account={i.action?.accountName ?? undefined} title={p.title} subject={p.subject} text={p.text || i.summary} media={media} />
      )}
      {(p.site || changes) && <MediaFiles list={media} />}
      <RequestedItems items={p.items} />
      <dl className="facts">
        {!toKnown && (
          <div>
            <dt>Goes to</dt>
            <dd>
              {p.recipients.length ? p.recipients.map((r) => (
                <span key={r.id} className="recipient" style={{ display: "block" }}>
                  {named(r)}
                </span>
              )) : "No named person (public)"}
            </dd>
          </div>
        )}
        {p.attachments.length > 0 && (
          <div>
            <dt>Attachments</dt>
            <dd>{p.attachments.map((a) => a.name ?? a.hash.slice(0, 8)).join(", ")}</dd>
          </div>
        )}
      </dl>
      {i.purchase && <PurchaseTerms t={i.purchase} />}
    </>
  );
}

export function Requirements({ i }: { i: Item }) {
  return (
    <ul className="reqs stack-sm">
      {i.requirements.map((r) => (
        <li key={r.kind} className={`req ${r.state} row`}>
          <Badge tone={r.state === "open" ? "warn" : r.state === "satisfied" || r.state === "approved" ? "good" : "idle"}>{r.state === "open" ? "Waiting" : words(r.state)}</Badge>
          <span>
            {reviewName(r.kind)}
            {r.scope.amount ? ` · up to ${money(r.scope.amount.amountMinor, r.scope.amount.currency)}` : ""}
            {r.state === "open" && <span className="muted">{r.youCanDecide ? " · yours to decide" : ` · decided by ${r.whoCanDecide.map((x) => ROLE[x] ?? words(x)).join(" or ")}`}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The form names the draft and, for a purchase, the exact terms it displayed: a decision covers exactly those. */
/** What became of wording a person gave for this piece (D-104): being checked, or not used and why. */
export function Reworded({ i }: { i: Item }) {
  const p = i.piece;
  if (!p) return null;
  if (p.checking) return <p className="notice">New wording for this piece is being checked. It takes this text&apos;s place here in a few minutes. Nothing goes out until it is approved.</p>;
  if (p.refused)
    return (
      <div className="notice notice-bad stack-sm">
        <p>
          <strong>Your wording was not used.</strong> The text above is the earlier wording.
        </p>
        {p.refused.reasons.length > 0 && (
          <ul className="bullets">
            {p.refused.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        )}
      </div>
    );
  return null;
}

export function DecideForm({ i, s, returnTo }: { i: Item; s: WebSession; returnTo?: string }) {
  const mine = i.requirements.filter((r) => r.youCanDecide);
  if (i.piece?.checking) return null;
  if (!mine.length) return <p className="notice">Nothing here is for your role to decide.</p>;
  const reword = i.piece?.rewordable && (s.isOwner || s.roles.includes("reviewer"));
  const step = mine.some((r) => r.needsStepUp) && !s.stepUp;
  return (
    <Form action={decideAction} label={`Decide: ${i.title}`}>
      <input type="hidden" name="itemId" value={i.id} />
      {i.action ? <input type="hidden" name="shown" value={`${i.id}:${i.action.id}`} /> : null}
      {i.purchase ? <input type="hidden" name="purchase" value={`${i.id}:${i.purchase.fingerprint}`} /> : null}
      {returnTo ? <input type="hidden" name="returnTo" value={returnTo} /> : null}
      {mine.map((r) => (
        <input key={r.kind} type="hidden" name="kind" value={r.kind} />
      ))}
      <div className="field">
        <label className="label" htmlFor={`note-${i.id}`}>
          Note or reason <span className="muted">(optional)</span>
        </label>
        <input id={`note-${i.id}`} name="note" aria-label="Note" autoComplete="off" />
      </div>
      <div className="row">
        <Submit name="verdict" value="approve" busy="Approving…" disabled={!!i.purchase?.problems.length && mine.some((r) => r.kind === "purchase")}>
          {step ? "Approve (second sign-in step first)" : i.purchase ? `Approve up to ${money(i.purchase.maxTotalMinor, i.purchase.currency)}` : "Approve"}
        </Submit>
        {reword ? (
          <Link className="btn" href={`/items/${i.id}#edit`} prefetch={false}>
            Edit
          </Link>
        ) : null}
        <Submit name="verdict" value="reject" className="btn" busy="Rejecting…">
          Reject
        </Submit>
      </div>
    </Form>
  );
}

/** The wording of a new post or article that waits for approval, for a person to change (D-104). */
export function RewordForm({ i }: { i: Item }) {
  const p = i.piece!;
  return (
    <Form action={rewordAction} label="Edit the wording" className="form stack-sm">
      <input type="hidden" name="workOrderId" value={p.workOrderId} />
      <input type="hidden" name="returnTo" value={`/items/${i.id}`} />
      <input type="hidden" name="anchor" value="decide" />
      {p.title ? (
        <label className="field">
          <span className="label">Title</span>
          <input name="title" defaultValue={p.title} maxLength={300} />
        </label>
      ) : null}
      <label className="field">
        <span className="label">Text</span>
        <textarea name="text" rows={Math.min(24, Math.max(6, Math.ceil(p.text.length / 70) + 2))} required maxLength={60000} defaultValue={p.text} />
      </label>
      <label className="field">
        <span className="label">
          What you changed <span className="muted">(optional)</span>
        </span>
        <input name="note" maxLength={600} autoComplete="off" />
      </label>
      <Submit busy="Saving…">Save my wording</Submit>
    </Form>
  );
}

export function DecisionMeta({ i, now, zone }: { i: Item; now: Date; zone: string }) {
  return (
    <p className="muted small">
      {i.action ? `${ACTION_KIND[i.action.kind] ?? words(i.action.kind)} on ${channel(i.action.channel)}` : "Decision"}
      {i.action?.accountName ? ` · ${i.action.accountName}${i.action.identity === "chris_personal" ? " (Chris personal)" : ""}` : ""} · asked <At iso={i.requestedAt} now={now} zone={zone} />
      {i.expiresAt ? (
        <>
          {" "}
          · <strong>expires <At iso={i.expiresAt} now={now} zone={zone} /></strong>
        </>
      ) : null}
    </p>
  );
}

export function DecisionCard({ i, s, now, zone }: { i: Item; s: WebSession; now: Date; zone: string }) {
  return (
    <li className="item card" id={`item-${i.id}`}>
      <div className="card-head">
        <h3>
          <Link href={`/items/${i.id}`} prefetch={false}>
            {i.title}
          </Link>
        </h3>
        <Badge tone="warn" icon="clock">
          Waiting for you
        </Badge>
      </div>
      <div className="card-pad stack-sm">
        <DecisionMeta i={i} now={now} zone={zone} />
        <DecisionBody i={i} now={now} zone={zone} />
        <Reworded i={i} />
        <Requirements i={i} />
        <DecideForm i={i} s={s} />
      </div>
    </li>
  );
}

/** Several pitches proposing Chris at once: each shown whole, each bound to its exact text and named recipients. */
export function PitchBatch({ pitches }: { pitches: Item[] }) {
  if (pitches.length < 2) return null;
  return (
    <section className="card" aria-labelledby="h-batch">
      <div className="card-head">
        <h3 id="h-batch">Approve several speaking pitches at once</h3>
      </div>
      <div className="card-pad">
        <Form action={decideAction} className="form batch" label="Approve several pitches">
          <input type="hidden" name="verdict" value="approve" />
          <input type="hidden" name="kind" value="rule_c" />
          <fieldset>
            <legend>Each approval covers the exact pitch and the people named in it.</legend>
            {pitches.map((p) => (
              <div key={p.id} className="pitch stack-sm">
                <label className="check">
                  <input type="checkbox" name="itemId" value={p.id} aria-describedby={`pitch-${p.id}`} />
                  <span>
                    {p.title}
                    {p.action?.accountName ? ` · from ${p.action.accountName}` : ""}
                  </span>
                </label>
                {p.action ? <input type="hidden" name="shown" value={`${p.id}:${p.action.id}`} /> : null}
                <div id={`pitch-${p.id}`} className="stack-sm" style={{ paddingLeft: 32 }}>
                  <PitchChanges changes={p.preview.ruleCChanges} />
                  {p.preview.subject ? <p>Subject: {p.preview.subject}</p> : null}
                  <blockquote className="quote">{p.preview.text || p.preview.title || p.summary}</blockquote>
                  <p>To: {p.preview.recipients.map(named).join(", ") || "no named recipient"}</p>
                  {p.preview.attachments.length > 0 && <p>Attachments: {p.preview.attachments.map((a) => a.name ?? a.hash.slice(0, 8)).join(", ")}</p>}
                </div>
              </div>
            ))}
          </fieldset>
          <Submit busy="Approving…">Approve selected pitches</Submit>
        </Form>
      </div>
    </section>
  );
}
