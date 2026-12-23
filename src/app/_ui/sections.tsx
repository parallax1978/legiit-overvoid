import Link from "next/link";
import type * as read from "../../web/dashboard/read";
import { LEGIIT_SUGGESTION, parseKit } from "../../media/brand";
import { familyName, type watching as readWatching } from "../../web/dashboard/watching";
import type { WebSession } from "../../web/session";
import { bindAction, choiceAction, decideAction, directionAction, disconnectAction, factAction, grantAction, importContactsAction, instructionAction, paidValuesAction, pauseAction, personAction, prioritiesAction, rediscoverAction, releaseJobClassAction, replayJobAction, reviewControlAction, setupSettingAction, staffListAction, storeKeyAction, visitOutageAction } from "../actions";
import type { ConnectOptions } from "../../web/dashboard/connect-options";
import { GRANT_GROUPS, grantOptions, type GrantGroup } from "../../web/dashboard/grant-options";
import { CHOICE_KEYS } from "../../core/operating-choices";
import { CHOICE_STATUS_LABEL, DESTINATION_LABEL, EVIDENCE_LABEL, duration, measured, money, pct, pct1, perVisit, plain, when, type Measured } from "./format";
import { PurchaseTerms, RevokeForm, RunningAds } from "./purchase";

type R<F extends (...a: never[]) => unknown> = Awaited<ReturnType<F>>;
const can = (s: WebSession, role: string) => s.isOwner || s.roles.includes(role as never);
const SHORT: Record<string, string> = { review_a: "review A", review_b: "review B", rule_c: "rule C", purchase: "purchase" };
const short = (k: string) => SHORT[k] ?? k.replace(/^exception:/, "").replace(/_/g, " ");

export function Status({ st, stages, isolated, dead, running, s, now }: { st: R<typeof read.status>; stages: R<typeof read.stages>; isolated: R<typeof read.isolatedJobClasses>; dead: R<typeof read.deadJobs>; running: R<typeof read.runningAds>; s: WebSession; now: Date }) {
  return (
    <section id="status" aria-labelledby="h-status" className="card">
      <h2 id="h-status">Status</h2>
      <p className={st.orgPaused ? "state bad" : "state ok"}>{st.orgPaused ? "Everything is paused." : "Running."}</p>
      <RunningAds ads={running} paused={st.orgPaused} canRevoke={can(s, "purchase_approver")} now={now} />
      <ul className="facts">
        <li>
          Scheduler pulse: {st.pulse.last ? `last ${when(st.pulse.last.at, now)}` : "no pulse recorded yet"}
          {st.pulse.intervalSeconds ? ` · interval ${duration(st.pulse.intervalSeconds)} (${CHOICE_STATUS_LABEL[st.pulse.basis ?? ""] ?? "basis unknown"})` : ""}
          {st.health.pulse.state === "late" ? " · late now" : ""}
        </li>
        <li>
          Independent monitor: {st.monitor ? `last check ${when(st.monitor.at, now)}` : "no check recorded yet"}
          {st.health.monitor.state === "unconfigured" ? " · unconfigured: no recorded thresholds" : st.health.monitor.state === "stale" ? " · stale now" : ""}
        </li>
        <li>
          Alerts:{" "}
          {!st.alerts.set
            ? "no destination yet, so an outage is shown only here. Add OV_ALERT_URL in the host's settings (a Slack incoming webhook works) and redeploy."
            : st.alerts.failing
              ? `the destination is not accepting them (${st.alerts.failing})`
              : st.alerts.confirmedAt
                ? `last one accepted ${when(st.alerts.confirmedAt, now)}`
                : "destination set, nothing sent yet"}
        </li>
        {st.reviewControls.map((r) => (
          <li key={r.control}>
            {r.control === "review_a" ? "Review A (replies and requested items)" : "Review B (changes to published content)"}: <strong>{r.enabled ? "on" : "off"}</strong>
          </li>
        ))}
        {st.pauses.filter((p) => p.scopeKind !== "org").map((p) => (
          <li key={`${p.scopeKind}:${p.scopeId}`}>
            Paused {p.scopeKind.replace("_", " ")} {p.scopeId}
            {p.by ? ` by ${p.by}` : ""}
            {p.reason ? ` · ${p.reason}` : ""}
          </li>
        ))}
        {st.openIncidents.map((i) => (
          <li key={i.id} className="bad">
            Incident: {i.kind.replace(/_/g, " ")} ({i.scope}) since {when(i.openedAt, now)}
          </li>
        ))}
      </ul>
      <h3>Stages</h3>
      <ol className="stages">
        {stages.map((x) => (
          <li key={x.key} className={x.state === "done" ? "ok" : "muted"}>
            {x.label}: {x.state === "done" ? `${x.evidence}${x.evidenceClass ? ` (${x.evidenceClass} evidence)` : ""}` : `pending, waiting on ${x.waitingOn}`}
          </li>
        ))}
      </ol>
      {isolated.length > 0 && (
        <>
          <h3>Isolated for unusual usage</h3>
          <ul>
            {isolated.map((j) => (
              <li key={j.jobClass}>
                {j.jobClass} since {when(j.isolatedAt, now)} · {j.reason}
                {can(s, "operator") && (
                  <form action={releaseJobClassAction} className="inline">
                    <input type="hidden" name="jobClass" value={j.jobClass} />
                    <button type="submit" className="secondary">
                      Release
                    </button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {dead.total > 0 && (
        <details id="dead-letter">
          <summary>Dead-letter list: {dead.total} job{dead.total === 1 ? "" : "s"} out of attempts</summary>
          <p className="muted">Each ran out of its recorded attempts and stopped; all other work carried on. A replay starts it again at the next pulse, with every check it always makes.</p>
          <ul>
            {dead.jobs.map((j) => (
              <li key={j.id}>
                <strong>{j.jobClass}</strong>
                {j.subject ? ` · ${j.subject}` : ""} · stopped {when(j.diedAt, now)}
                {j.replays ? ` · replayed ${j.replays}×` : ""}
                {j.error && <span className="muted"> · {j.error}</span>}
                {j.resumedAlready ? (
                  <span className="muted"> · its action was evaluated again by itself</span>
                ) : (
                  can(s, "operator") && (
                    <form action={replayJobAction} className="inline">
                      <input type="hidden" name="jobId" value={j.id} />
                      <button type="submit" className="secondary">
                        Replay
                      </button>
                    </form>
                  )
                )}
              </li>
            ))}
          </ul>
          {dead.total > dead.jobs.length && <p className="muted">Showing the newest {dead.jobs.length}.</p>}
        </details>
      )}
      {can(s, "operator") ? (
        <form action={pauseAction} className="row">
          <input type="hidden" name="scopeKind" value="org" />
          <input type="hidden" name="scopeId" value="*" />
          <input type="hidden" name="paused" value={st.orgPaused ? "false" : "true"} />
          {!st.orgPaused && <input name="reason" placeholder="Reason (optional)" aria-label="Reason for pausing everything" />}
          <button type="submit" className={st.orgPaused ? "" : "danger"}>{st.orgPaused ? "Resume everything" : "Pause everything"}</button>
          {!st.orgPaused && (
            <p className="muted">
              Pausing holds Overvoid&apos;s queued work. It does not stop approved ads already running on a platform
              {running.length ? `: ${running.length} can keep spending up to ${running.length === 1 ? "its" : "their"} platform cap. To stop one, use Revoke approval and stop above` : ""}.
            </p>
          )}
        </form>
      ) : (
        <p className="muted">Pausing needs the operator role.</p>
      )}
    </section>
  );
}

function Requirement({ r }: { r: read.RequirementView }) {
  return (
    <li className={`req ${r.state}`}>
      <span>{r.label}</span> <span className="chip">{r.state === "open" ? "waiting" : r.state}</span>
      {r.state === "open" && <span className="muted"> · decided by {r.whoCanDecide.join(" or ")}{r.youCanDecide ? " · you can decide" : ""}</span>}
      {r.scope.amount && <span> · {money(r.scope.amount.amountMinor, r.scope.amount.currency)}</span>}
    </li>
  );
}

/** A named recipient as the approval binds it: name and address. */
const named = (r: { id: string; name?: string; address?: string }) => (r.name && r.address ? `${r.name} <${r.address}>` : (r.name ?? r.address ?? r.id));

/** A requested item shown whole, exactly as it will be sent, with whether the outgoing message carries it once. */
export function RequestedItems({ items }: { items: Array<{ id: string; kind: string; title: string; body: string; inMessage: number }> }) {
  return (
    <>
      {items.map((x) => (
        <div key={x.id} className="requested-item">
          <p>
            <strong>
              Requested {x.kind}: {x.title}
            </strong>{" "}
            · {x.inMessage === 1 ? "in the message once, exactly as shown" : x.inMessage === 0 ? "not in the message: it will not be sent as the delivery" : `in the message ${x.inMessage} times: it will not be sent`}
          </p>
          <blockquote className="preview full">{x.body}</blockquote>
        </div>
      ))}
    </>
  );
}

/** What a pitch proposing Chris changes against the message he approved, part by part (rule C). */
export function PitchChanges({ changes }: { changes: Array<{ part: string; before: string | null; after: string }> }) {
  if (!changes.length) return null;
  return (
    <div className="pitch-changes">
      <p>
        <strong>Differs from the recorded pitch:</strong>
      </p>
      <ul>
        {changes.map((x, n) => (
          <li key={n}>
            {x.part}: {x.before !== null ? <del>{x.before}</del> : null} {x.before !== null ? "→ " : "new: "}
            <ins>{x.after}</ins>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Decisions({ items, proposals, s, now }: { items: R<typeof read.decisionsWaiting>; proposals: R<typeof read.proposalsNeedingValues>; s: WebSession; now: Date }) {
  const pitches = items.filter((i) => i.requirements.some((r) => r.kind === "rule_c" && r.youCanDecide));
  return (
    <section id="decisions" aria-labelledby="h-decisions" className="card">
      <h2 id="h-decisions">Decisions waiting ({items.length})</h2>
      {items.length === 0 && <p className="muted">Nothing is waiting for a person. Everything that needs no review keeps running.</p>}
      {pitches.length > 1 && (
        <form action={decideAction} className="batch">
          <input type="hidden" name="verdict" value="approve" />
          <input type="hidden" name="kind" value="rule_c" />
          <fieldset>
            <legend>Approve several pitches proposing you at once (exact pitch and named recipients)</legend>
            {pitches.map((p) => (
              <div key={p.id} className="pitch">
                <label className="check">
                  <input type="checkbox" name="itemId" value={p.id} aria-describedby={`pitch-${p.id}`} /> {p.title}
                  {p.action?.accountName ? ` · from ${p.action.accountName}` : ""}
                  {p.action ? <input type="hidden" name="shown" value={`${p.id}:${p.action.id}`} /> : null}
                </label>
                <div id={`pitch-${p.id}`}>
                  <PitchChanges changes={p.preview.ruleCChanges} />
                  {p.preview.subject ? <p>Subject: {p.preview.subject}</p> : null}
                  <blockquote className="preview full">{p.preview.text || p.preview.title || p.summary}</blockquote>
                  <p>To: {p.preview.recipients.map(named).join(", ") || "no named recipient"}</p>
                  {p.preview.attachments.length > 0 && <p>Attachments: {p.preview.attachments.map((a) => a.name ?? a.hash.slice(0, 8)).join(", ")}</p>}
                </div>
              </div>
            ))}
          </fieldset>
          <button type="submit">Approve selected pitches</button>
        </form>
      )}
      <ol className="items">
        {items.map((i) => {
          const mine = i.requirements.filter((r) => r.youCanDecide);
          const step = mine.some((r) => r.needsStepUp) && !s.stepUp;
          return (
            <li key={i.id} className="item">
              <h3>
                <Link href={`/items/${i.id}`}>{i.title}</Link>
              </h3>
              <p className="muted">
                Waiting {when(i.requestedAt, now)}
                {i.expiresAt ? ` · expires ${when(i.expiresAt, now)}` : ""}
                {i.action?.accountName ? ` · ${i.action.accountName}${i.action.identity === "chris_personal" ? " (Chris personal)" : ""}` : ""}
              </p>
              {i.preview.before !== null && i.preview.before !== undefined ? <p className="muted">Change to published content: see the exact before and after.</p> : null}
              {/* A pitch proposing Chris is shown whole, with what it changes against the pitch he approved (rule C). */}
              <PitchChanges changes={i.preview.ruleCChanges} />
              {i.preview.subject ? <p>Subject: {i.preview.subject}</p> : null}
              {i.requirements.some((r) => r.kind === "rule_c") ? (
                <blockquote className="preview full">{i.preview.text || i.preview.title || i.summary}</blockquote>
              ) : (
                <blockquote className="preview">{i.preview.text.slice(0, 600) || i.preview.title || i.summary}</blockquote>
              )}
              <RequestedItems items={i.preview.items} />
              {i.preview.recipients.length > 0 && <p>To: {i.preview.recipients.map(named).join(", ")}</p>}
              {i.preview.attachments.length > 0 && <p>Attachments: {i.preview.attachments.map((a) => a.name ?? a.hash.slice(0, 8)).join(", ")}</p>}
              {i.purchase && <PurchaseTerms t={i.purchase} />}
              <ul className="reqs">
                {i.requirements.map((r) => (
                  <Requirement key={r.kind} r={r} />
                ))}
              </ul>
              {mine.length > 0 ? (
                <form action={decideAction} className="row">
                  <input type="hidden" name="itemId" value={i.id} />
                  {i.action ? <input type="hidden" name="shown" value={`${i.id}:${i.action.id}`} /> : null}
                  {i.purchase ? <input type="hidden" name="purchase" value={`${i.id}:${i.purchase.fingerprint}`} /> : null}
                  {mine.map((r) => (
                    <input key={r.kind} type="hidden" name="kind" value={r.kind} />
                  ))}
                  <input name="note" placeholder="Note (optional)" aria-label="Note" />
                  <button type="submit" name="verdict" value="approve" disabled={!!i.purchase?.problems.length && mine.some((r) => r.kind === "purchase")}>
                    {step ? "Approve (second sign-in step first)" : `Approve ${mine.map((r) => short(r.kind)).join(" + ")}`}
                  </button>
                  <button type="submit" name="verdict" value="reject" className="secondary">
                    Reject
                  </button>
                </form>
              ) : (
                <p className="muted">Nothing here for your role to decide.</p>
              )}
            </li>
          );
        })}
      </ol>
      {proposals.length > 0 && (
        <>
          <h3>Paid proposals that need values before they can be approved</h3>
          {proposals.map((p) => (
            <form key={p.id} action={paidValuesAction} className="stack">
              <input type="hidden" name="proposalId" value={p.id} />
              <p>
                {p.platform} · needs {p.needs.join(", ")}
              </p>
              {p.reason && <p className={p.needs.includes("charges") ? "error" : "muted"}>{p.reason}</p>}
              {p.needs.includes("charges") && (
                <p className="muted">
                  The owner records <code>paid.charges_on_top</code> for <code>account:{p.accountId}</code> under Learning, Record an operating value: the share of ad spend the platform bills on top (tax and other charges) and the billing currency, with the
                  account&apos;s billing evidence. A rate is never assumed. The proposal is then built and offered for approval.
                </p>
              )}
              {p.needs.includes("amount") && (
                <label>
                  Maximum total (including tax and other charges billed on top, and any reserve) <input name="amount" inputMode="decimal" required />
                </label>
              )}
              {p.needs.includes("currency") && (
                <label>
                  Currency <input name="currency" maxLength={3} required />
                </label>
              )}
              {p.needs.includes("locations") && (
                <label>
                  Countries (two-letter codes) <input name="locations" required />
                </label>
              )}
              {p.needs.includes("schedule") && (
                <label>
                  Days to run <input name="runDays" inputMode="numeric" required />
                </label>
              )}
              {p.needs.some((n) => ["amount", "currency", "locations", "schedule"].includes(n)) && (
                <button type="submit" disabled={!can(s, "purchase_approver")}>
                  Record values
                </button>
              )}
            </form>
          ))}
        </>
      )}
    </section>
  );
}

export function Exceptions({ list, now }: { list: R<typeof read.exceptions>; now: Date }) {
  if (!list.length) return null;
  return (
    <section id="exceptions" aria-labelledby="h-exceptions" className="card">
      <h2 id="h-exceptions">Needs attention ({list.length})</h2>
      <ol>
        {list.map((e) => (
          <li key={e.id}>
            <strong>{e.summary}</strong> <span className="muted">({e.scope}, {when(e.at, now)})</span>
            {Array.isArray(e.tried) && e.tried.length > 0 && <p>Tried: {e.tried.map(plain).join("; ")}</p>}
            {e.smallestFix && <p>Smallest fix: {e.smallestFix}</p>}
            <p className="muted">Without a response: {e.ifNoAnswer}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** The first thing on the page: what happened in the last day and what runs next. */
export function RightNow({ w, a, previews, paused, now }: { w: R<typeof readWatching>; a: R<typeof read.activity>; previews: R<typeof read.previews>; paused: boolean; now: Date }) {
  const next = [...w.working, ...w.waiting, ...w.failing].filter((s) => s.nextRunAt).sort((x, y) => x.nextRunAt!.localeCompare(y.nextRunAt!))[0];
  const send = a.upcoming.find((u) => u.at);
  const day = a.delivered.filter((d) => d.verifiedAt && now.getTime() - Date.parse(d.verifiedAt) < 86_400_000).length;
  const ready = previews.filter((p) => p.ready).length;
  const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  return (
    <section id="now" aria-labelledby="h-now" className="card">
      <h2 id="h-now">Right now</h2>
      <ul className="facts">
        <li>
          Last 24 hours: <a href="#watching">{n(w.day.reads, "source read")}</a>, {n(w.day.findings, "finding")}, <a href="#considered">{n(w.day.opportunities, "new opportunity", "new opportunities")}</a>, {n(day, "verified delivery", "verified deliveries")}
        </li>
        <li>
          Finished work to look at: <a href="#previews">{n(ready, "private preview")}</a>
        </li>
        <li>
          Next: {paused ? "nothing, because everything is paused" : next ? `${next.title}, ${when(next.nextRunAt, now)}` : "no source is scheduled yet"}
          {!paused && send ? ` · next send on ${send.channel}, ${when(send.at, now)}` : ""}
        </li>
      </ul>
    </section>
  );
}

/** Every source, what its last read did and when it runs next (D-053). */
export function Watching({ w, now }: { w: R<typeof readWatching>; now: Date }) {
  const row = (s: (typeof w.working)[number]) => (
    <li key={s.id}>
      <strong>{s.title}</strong>
      {s.account ? ` · ${s.account}` : ""} <span className="muted">({s.family})</span>
      <br />
      {s.outcome === "failed" ? `Failed ${when(s.lastRunAt, now)}${s.failures > 1 ? `, ${s.failures} times in a row` : ""}: ${s.detail ?? "no reason given"}. Last good read: ${s.lastSuccessAt ? when(s.lastSuccessAt, now) : "never"}` : s.outcome === null ? "Not run yet" : s.outcome === "held" ? `Waiting: ${s.detail ?? "no reason recorded"}` : `${s.outcome === "read" ? "Read" : "Read, nothing new"} ${when(s.lastRunAt, now)}`}
      {s.day.newItems > 0 ? ` · last 24 hours: ${s.day.newItems} new, ${s.day.findings} findings, ${s.day.opportunities} opportunities` : ""}
      {s.active ? ` · next ${s.nextRunAt ? when(s.nextRunAt, now) : "not scheduled"}` : ""}
    </li>
  );
  const group = (title: string, list: typeof w.working, open: boolean) =>
    list.length > 0 && (
      <details open={open}>
        <summary>
          {title} ({list.length})
        </summary>
        <ul>{list.map(row)}</ul>
      </details>
    );
  return (
    <section id="watching" aria-labelledby="h-watching" className="card">
      <h2 id="h-watching">What it is watching</h2>
      <p>
        In the last 24 hours: reads {w.day.reads}, new items {w.day.newItems}, findings {w.day.findings}, opportunities {w.day.opportunities}.
      </p>
      {group("Failing now", w.failing, true)}
      {group("Working", w.working, false)}
      {group("Waiting for something", w.waiting, false)}
      {group("Off", w.off, false)}
      {w.working.length + w.waiting.length + w.failing.length + w.off.length === 0 && <p className="muted">No sources yet: they are set up at the first pulse.</p>}
    </section>
  );
}

/** The rendered files of a piece of work, exactly as they would be sent. Signed-in people only (/media/<id>). */
export function MediaFiles({ list }: { list: read.MediaView[] }) {
  return list.map((m) =>
    m.kind === "video" ? (
      <video key={m.id} className="media" src={`/media/${m.id}`} width={m.width} height={m.height} controls preload="metadata" aria-label={m.words || "Rendered video"} />
    ) : (
      <img key={m.id} className="media" src={`/media/${m.id}`} width={m.width} height={m.height} loading="lazy" alt={m.words || "Rendered image without words"} />
    ),
  );
}

/** Finished work nobody outside the team has seen, with what is missing before work like it can go out (D-055). */
const DEMAND_LABEL: Record<string, string> = {
  current: "a current request",
  older: "an older discussion, used as a lasting topic and not as a current request",
  undated: "no date on the page, used as a lasting topic and not as a current request",
  closed: "the writer says the need is met, used as a lasting topic and not as a current request",
};

/** The dates of a preview's evidence, each named for what it is: the request is never dated by the search engine. */
function evidenceDates(p: { saidAt: string | null; speakerLastActiveAt: string | null; lastPostAt: string | null; lastPostBy: string | null; searchEngineAt: string | null; freshness: string | null; seenAt: string | null }, now: Date): string {
  const parts: string[] = [];
  if (p.saidAt) parts.push(`written ${fullDate(p.saidAt)}`);
  if (p.saidAt && p.speakerLastActiveAt && p.speakerLastActiveAt > p.saidAt) parts.push(`the writer last posted there ${fullDate(p.speakerLastActiveAt)}`);
  if (p.lastPostAt && p.lastPostBy === "somebody else" && p.lastPostAt > (p.speakerLastActiveAt ?? p.saidAt ?? "")) parts.push(`latest reply, by somebody else, ${fullDate(p.lastPostAt)}`);
  if (!p.saidAt) parts.push("the page gives no date for these words");
  if (p.searchEngineAt) parts.push(`the search engine dated the page ${fullDate(p.searchEngineAt)}`);
  if (p.seenAt) parts.push(`read ${when(p.seenAt, now)}`);
  if (p.freshness && DEMAND_LABEL[p.freshness]) parts.push(DEMAND_LABEL[p.freshness]!);
  return parts.length ? ` · ${parts.join(" · ")}` : "";
}
const fullDate = (isoDate: string) => new Date(isoDate).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export function Previews({ list, now }: { list: R<typeof read.previews>; now: Date }) {
  const ready = list.filter((p) => p.ready);
  const making = list.filter((p) => ["queued", "producing", "repairing"].includes(p.state)).length;
  const dropped = list.filter((p) => p.state === "blocked" || p.state === "retired").length;
  return (
    <section id="previews" aria-labelledby="h-previews" className="card">
      <h2 id="h-previews">Private previews ({ready.length})</h2>
      <p className="muted">
        Finished work for real buyer needs found on the web. Nothing here has been sent or counted, and none of it can be: once an account is connected and granted, the system plans the same need again and checks it from the start.
      </p>
      {ready.length === 0 && <p className="muted">None yet.</p>}
      {ready.map((p) => (
        <article key={p.id} className="item">
          <h3>
            For {p.channelName}: {p.need ?? p.angle}
          </h3>
          {p.quote && (
            <p>
              {p.speaker ? `${p.speaker.name}, who ${p.speaker.role},` : "A buyer"} wrote: “{p.quote}”{" "}
              {p.sourceUrl && (
                <a href={p.sourceUrl} rel="noreferrer nofollow">
                  read the source
                </a>
              )}
              {evidenceDates(p, now)}
            </p>
          )}
          <blockquote className="preview">
            {p.title ? <strong>{p.title}. </strong> : null}
            {(p.text ?? "").slice(0, 1200)}
          </blockquote>
          <MediaFiles list={p.media} />
          <p>
            {p.destination ? (
              <>
                Links to <a href={p.destination}>{p.destination}</a>
              </>
            ) : (
              "No link"
            )}{" "}
            · score {p.score ?? "unknown"} · <Link href={`/work/${p.id}`}>why it was chosen and how it was checked</Link>
          </p>
          <p>
            {p.missing ? (
              <>
                Not sent: {p.missing} <a href="#connections">Connect one</a>
              </>
            ) : (
              "Not sent: this is a preview. The need is planned again on the connected account."
            )}
          </p>
        </article>
      ))}
      {(making > 0 || dropped > 0) && (
        <p className="muted">
          {making} being written, {dropped} stopped by the checks.
        </p>
      )}
    </section>
  );
}

export function Activity({ a, now }: { a: R<typeof read.activity>; now: Date }) {
  return (
    <section id="activity" aria-labelledby="h-activity" className="card">
      <h2 id="h-activity">Activity, last 7 days</h2>
      <p>
        <a href="/export/activity?days=7" download>
          Download every action of the last 7 days (CSV)
        </a>
      </p>
      <h3>Delivered and verified ({a.delivered.length})</h3>
      {a.delivered.length === 0 ? (
        <p className="muted">No verified deliveries in this period.</p>
      ) : (
        <ul>
          {a.delivered.map((d) => (
            <li key={d.id}>
              {d.channel} {d.kind}
              {d.account ? ` · ${d.account}` : ""} · {d.state === "delivered_not_public" ? "delivered, not public" : "verified"} {when(d.verifiedAt, now)} · {EVIDENCE_LABEL[d.evidenceClass] ?? d.evidenceClass}
              {d.url ? (
                <>
                  {" "}
                  · <a href={d.url}>view</a>
                </>
              ) : null}
              {d.workOrderId ? (
                <>
                  {" "}
                  · <Link href={`/work/${d.workOrderId}`}>inspect</Link>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <h3>Pending checks ({a.pendingChecks.length})</h3>
      <ul>
        {a.pendingChecks.map((p) => (
          <li key={p.id}>
            {p.channel} {p.kind} · {p.state === "uncertain" ? "outcome unknown, being reconciled" : p.state} {p.submittedAt ? when(p.submittedAt, now) : ""}
          </li>
        ))}
      </ul>
      {a.notDelivered.length > 0 && (
        <>
          <h3>Not delivered ({a.notDelivered.length})</h3>
          <ul>
            {a.notDelivered.map((p) => (
              <li key={p.id}>
                {p.channel} {p.kind} · {p.state === "unverified" ? "unverified (never retried, no credit)" : "failed"} · {p.reason ?? ""}
              </li>
            ))}
          </ul>
        </>
      )}
      {a.missedOpportunities.length > 0 && (
        <>
          <h3>Missed opportunities ({a.missedOpportunities.length})</h3>
          <ul>
            {a.missedOpportunities.map((m, n) => (
              <li key={n}>
                {m.family} · {m.angle} · {m.inReview ? "expired while waiting for a person" : `stalled at ${m.stage}: ${m.reason}`}
              </li>
            ))}
          </ul>
        </>
      )}
      <h3>Upcoming and follow-ups ({a.upcoming.length})</h3>
      <ul>
        {a.upcoming.map((u) => (
          <li key={u.id}>
            {u.at ? when(u.at, now) : "when its checks pass"} · {u.channel} {u.followUp ? "follow-up" : u.kind}
            {u.family ? ` · ${u.family}` : ""}
            {u.angle ? ` · ${u.angle}` : ""}
          </li>
        ))}
      </ul>
      <h3 id="considered">Being considered ({a.considered.total})</h3>
      <p className="muted">
        The strongest first{a.considered.pageChanges > 0 ? `. ${a.considered.pageChanges} of them are changes to published pages, listed last` : ""}.
      </p>
      <ul className="items">
        {a.opportunities.map((o) => (
          <li key={o.id} className="item">
            <strong>{o.angle}</strong>
            {o.evidence && (
              <p>
                {o.evidence.quote ? `“${o.evidence.quote}” ` : ""}
                <a href={o.evidence.url} rel="noreferrer nofollow">
                  source
                </a>
                {o.evidence.at ? ` · seen ${when(o.evidence.at, now)}` : ""}
              </p>
            )}
            <p className="muted">
              {familyName(o.family)}
              {o.products?.length ? ` · ${o.products.map((p: string) => p.replace(/_/g, " ")).join(", ")}` : ""} · score {o.score === null ? "not scored yet" : o.score.toFixed(2)}
              {o.deadline ? ` · window closes ${when(o.deadline, now)}` : ""}
            </p>
            {o.reason && <p>{o.state === "selected" ? "Chosen" : "Not started"}: {o.reason}</p>}
          </li>
        ))}
      </ul>
      {a.openings.total > 0 && (
        <details>
          <summary>Openings Overvoid can’t pitch by email ({a.openings.total})</summary>
          <p className="muted">Nothing waits for these. A person can still use the page’s own form. Guest and speaker openings are Chris’s decision.</p>
          <ul className="items">
            {a.openings.items.map((o) => (
              <li key={o.url} className="item">
                <strong>
                  {o.kind}: {o.title}
                </strong>
                <p>
                  {o.quote ? `“${o.quote}” ` : ""}
                  <a href={o.url} rel="noreferrer nofollow">
                    open the page
                  </a>
                  {` · seen ${when(o.at, now)}`}
                </p>
                <p className="muted">
                  {o.reason}
                  {o.chrisOnly ? " Chris decides whether to apply." : ""}
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}
      {a.declined.length > 0 && (
        <details>
          <summary>Declined, with reasons ({a.declined.length})</summary>
          <ul>
            {a.declined.map((d, n) => (
              <li key={n}>
                {d.family} · {d.angle} · {d.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

type FunnelView = { eligible: number; measurable: number; qualified: number; coverage: Measured; qualifiedVisitRate: Measured };

function Visits({ v }: { v: unknown }) {
  const x = v as { status: string; reason?: string; byDestination?: Record<string, { new: number; returning: number; unknown: number; qualified: number; filtered: number } | { unmeasured: string }>; funnel?: { overall: FunnelView; byDestination: Record<string, FunnelView> } };
  if (x.status !== "measured" || !x.byDestination) return <p className="muted">Visits: unknown. {x.reason}</p>;
  const f = x.funnel;
  return (
    <>
      <table>
        <caption>Visits by destination and visitor</caption>
        <thead>
          <tr>
            <th scope="col">Destination</th>
            <th scope="col">New</th>
            <th scope="col">Returning</th>
            <th scope="col">Unknown</th>
            <th scope="col">Qualified</th>
            <th scope="col">Filtered out</th>
            <th scope="col">Qualified visit rate</th>
            <th scope="col">Measurement coverage</th>
          </tr>
        </thead>
        <tbody>
          {Object.entries(x.byDestination).map(([g, b]) =>
            "unmeasured" in b ? (
              <tr key={g}>
                <th scope="row">{DESTINATION_LABEL[g] ?? g}</th>
                <td colSpan={7} className="muted">
                  Unknown: {b.unmeasured}
                </td>
              </tr>
            ) : (
            <tr key={g}>
              <th scope="row">{DESTINATION_LABEL[g] ?? g}</th>
              <td>{b.new}</td>
              <td>{b.returning}</td>
              <td>{b.unknown}</td>
              <td>{b.qualified}</td>
              <td>{b.filtered}</td>
              <td>{measured(f?.byDestination[g]?.qualifiedVisitRate, pct1)}</td>
              <td>{measured(f?.byDestination[g]?.coverage, pct1)}</td>
            </tr>
            ),
          )}
        </tbody>
      </table>
      {f && (
        <p>
          All destinations: qualified visit rate {measured(f.overall.qualifiedVisitRate, pct1)} ({f.overall.qualified} of {f.overall.measurable} measurable sessions), measurement coverage {measured(f.overall.coverage, pct1)} ({f.overall.measurable} of {f.overall.eligible} eligible).
        </p>
      )}
    </>
  );
}

type PaidView = { managedCampaignId: string; platform: string; externalCampaignId: string; currency: string | null; spendMinor: number | null; sessions: { qualified: number }; costPerQualifiedVisit: Measured; fullyLoaded: { costPerQualifiedVisit: Measured; included: Array<{ category: string; amountMinor: number | null; basis: string; detail: string }> } };

function Paid({ p }: { p: unknown }) {
  const campaigns = ((p as { campaigns?: PaidView[] } | undefined)?.campaigns ?? []) as PaidView[];
  if (!campaigns.length) return null;
  return (
    <table>
      <caption>Paid campaigns Overvoid launched, to date</caption>
      <thead>
        <tr>
          <th scope="col">Campaign</th>
          <th scope="col">Spend (platform report)</th>
          <th scope="col">Paid qualified visits</th>
          <th scope="col">Cost per qualified visit</th>
          <th scope="col">Fully loaded</th>
        </tr>
      </thead>
      <tbody>
        {campaigns.map((c) => (
          <tr key={c.managedCampaignId}>
            <th scope="row">
              {c.platform} {c.externalCampaignId}
            </th>
            <td>{money(c.spendMinor, c.currency ?? "USD")}</td>
            <td>{c.sessions.qualified}</td>
            <td>{measured(c.costPerQualifiedVisit, perVisit(c.currency))}</td>
            <td>
              {measured(c.fullyLoaded.costPerQualifiedVisit, perVisit(c.currency))}
              <details>
                <summary>Included</summary>
                <ul>
                  {c.fullyLoaded.included.map((l) => (
                    <li key={l.category}>
                      {l.category}: {money(l.amountMinor, l.category === "media" ? (c.currency ?? "USD") : "USD")} ({l.basis.replace("_", " ")}; {l.detail})
                    </li>
                  ))}
                </ul>
              </details>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Results({ r, outages, s, now }: { r: R<typeof read.results>; outages?: R<typeof read.visitOutages>; s?: WebSession; now?: Date }) {
  return (
    <section id="results" aria-labelledby="h-results" className="card">
      <h2 id="h-results">Results</h2>
      {(["day", "week"] as const).map((k) => {
        const b = r[k];
        return (
          <div key={k}>
            <h3>{k === "day" ? "Last 24 hours" : "Last 7 days"}</h3>
            <p>
              Found {b.discovery.findings} signals · delivered and verified {b.delivered.count} · link-free awareness {b.awareness.verifiedMentions} (not visits)
              {b.awareness.verifiedMentions > 0 && (
                <>
                  {" "}
                  · by locale{" "}
                  {Object.entries(b.awareness.byLocale as Record<string, number>)
                    .map(([l, n]) => `${l === "unknown" ? "not localized" : l} ${n}`)
                    .join(", ")}
                </>
              )}
            </p>
            <Visits v={b.visits} />
            <Paid p={b.paid} />
            {b.excludedOutcomes.count > 0 && <p className="muted">{b.excludedOutcomes.count} seller registrations or unclear registrations were excluded and earn no credit.</p>}
          </div>
        );
      })}
      {outages && (
        <>
          <h3 id="outages">Tracking outages</h3>
          <p className="muted">
            Overvoid never guesses an outage from visit counts. If a visits source stopped measuring for part of a day (the tag failed after a release, a property stopped collecting), record it here: a source that did cover that time counts instead, otherwise the time reads unknown and is left out of learning, costs and the paid waste check.
          </p>
          <ul className="items">
            {outages.recent.map((o) => (
              <li key={`${o.source}${o.site}${o.from}${o.to}`} className="item">
                <strong>{o.source}</strong> on {o.site ?? "every site"} · {o.from} to {o.to} (UTC) · {o.reason}
                {now && <span className="muted"> · recorded {when(o.at, now)}</span>}
              </li>
            ))}
            {outages.recent.length === 0 && <li className="muted">None recorded.</li>}
          </ul>
          {s && can(s, "operator") && (
            <form action={visitOutageAction} className="row">
              <label>
                Source{" "}
                <select name="source" required defaultValue="tag">
                  {outages.sources.map((x) => (
                    <option key={x} value={x}>
                      {x}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Site <input name="site" placeholder="legiit.com (empty: every site)" />
              </label>
              <label>
                From (UTC) <input name="from" type="datetime-local" required />
              </label>
              <label>
                To (UTC) <input name="to" type="datetime-local" required />
              </label>
              <label>
                Reason <input name="reason" required minLength={3} maxLength={300} />
              </label>
              <button type="submit">Record outage</button>
            </form>
          )}
        </>
      )}
    </section>
  );
}

/** What a lesson's latest re-evaluation found (D-047); none of these ends a lesson. */
const REVIEW_LABEL: Record<string, string> = {
  confirmed: "still supported by current results",
  not_contradicted: "current results do not contradict it",
  inconclusive: "enough new results, no clear difference either way, consistent with what it was learned from; kept in force",
  insufficient: "new results too few to judge; kept in force",
  no_recent_evidence: "no recent results; kept in force",
};

export function Learning({ l, a, now, s }: { l: R<typeof read.learning>; a: R<typeof read.activity>; now: Date; s?: WebSession }) {
  return (
    <section id="learning" aria-labelledby="h-learning" className="card">
      <h2 id="h-learning">What it learned and what it will do next</h2>
      <h3>Lessons</h3>
      {l.lessons.length === 0 ? (
        <p className="muted">No lessons yet: results are still maturing, and only verified real results count.</p>
      ) : (
        <ul>
          {l.lessons.map((x) => (
            <li key={x.id}>
              {x.statement} <span className="muted">({x.scope}, {x.status}, applied {x.applied} times, {when(x.at, now)})</span>
              {x.lastReview && (
                <div className="muted">
                  Last re-evaluated{x.lastReview.at ? ` ${when(x.lastReview.at, now)}` : ""}: {REVIEW_LABEL[x.lastReview.outcome] ?? x.lastReview.outcome}. {x.lastReview.detail}
                </div>
              )}
              {x.history.length > 0 && (
                <details>
                  <summary>History ({x.history.length})</summary>
                  <ul>
                    {x.history.map((h, n) => (
                      <li key={n}>
                        {when(h.at, now)}: {h.kind.replace(/_/g, " ")}
                        {h.from && h.from !== h.to ? ` (${h.from} to ${h.to})` : ""}
                        {h.why ? `: ${h.why}` : ""}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
      {l.playbooks.length > 0 && (
        <>
          <h3>Playbook versions</h3>
          <ul>
            {l.playbooks.map((p, n) => (
              <li key={n}>
                {p.family} · {p.name} v{p.version} · {p.status}
                {p.rolloutShare !== null ? ` · ${pct(p.rolloutShare)} of new work` : ""}
              </li>
            ))}
          </ul>
        </>
      )}
      {l.experiments.length > 0 && (
        <>
          <h3>Trials</h3>
          <ul>
            {l.experiments.map((e) => (
              <li key={e.id}>
                {e.hypothesis} ·{" "}
                {e.state === "running"
                  ? `running: a labelled assumption, limited to ${e.result?.bound ?? "?"} item(s) until verified results decide it`
                  : e.state === "decided"
                    ? `${e.result?.scale ? "scaled" : "not scaled"} on ${e.result?.n ?? 0} verified outcome(s): ${e.result?.why ?? ""}${e.comparison ? ` · measured: ${e.comparison.verdict === "improved" ? `improved, ${e.comparison.label}` : e.comparison.label}` : ""}`
                    : e.state}
                {e.decisionAt && <span className="muted"> ({e.state === "running" ? "decision due" : "decided"} {when(e.decisionAt, now)})</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      <h3>Next</h3>
      <ul>
        {a.upcoming.slice(0, 8).map((u) => (
          <li key={u.id}>
            {u.at ? when(u.at, now) : "pending checks"} · {u.channel} · {u.angle ?? u.kind}
          </li>
        ))}
        {a.upcoming.length === 0 && <li className="muted">Nothing scheduled. The search continues; nothing is published as filler.</li>}
      </ul>
      <details>
        <summary>Operating choices and their basis ({l.operatingChoices.length})</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">Choice</th>
              <th scope="col">Value</th>
              <th scope="col">Basis</th>
            </tr>
          </thead>
          <tbody>
            {l.operatingChoices.map((c) => (
              <tr key={`${c.key}:${c.scope}`}>
                <th scope="row">
                  {c.key}
                  {c.scope !== "global" ? ` (${c.scope})` : ""}
                </th>
                <td>
                  {plain(c.value)} {c.unit ?? ""}
                </td>
                <td>
                  {CHOICE_STATUS_LABEL[c.status] ?? c.status} · {c.rationale}
                  {c.changeTrigger ? ` Changes when: ${c.changeTrigger}` : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {s?.isOwner && (
          <form action={choiceAction} className="stack" aria-label="Record an operating value">
            <input type="hidden" name="returnTo" value="/" />
            <p className="muted">
              Record a new version of a value. Being editable does not justify a value: it needs its method, the trigger that would change it, a rationale, its uncertainty and where it applies, and a verified or trial value needs a dated source or your own data. Learning keeps tuning it from verified results.
            </p>
            <div>
              <label htmlFor="oc-key">Choice</label>
              <select id="oc-key" name="key" required>
                {CHOICE_KEYS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
            </div>
            <label>
              Scope <input name="scope" defaultValue="global" required />
            </label>
            <label>
              Value <input name="value" required />
            </label>
            <label>
              Unit <input name="unit" required />
            </label>
            <div>
              <label htmlFor="oc-status">Status</label>
              <select id="oc-status" name="status" defaultValue="labelled_assumption">
                <option value="labelled_assumption">labelled assumption</option>
                <option value="trial">limited trial</option>
                <option value="verified">verified</option>
              </select>
            </div>
            <fieldset>
              <legend>Source</legend>
              <div>
                <label htmlFor="oc-source-kind">Kind</label>
                <select id="oc-source-kind" name="sourceKind" defaultValue="providerRequirements">
                  <option value="providerRequirements">provider requirement</option>
                  <option value="research">research</option>
                </select>
              </div>
              <label>
                Source page <input name="sourceUrl" placeholder="https://…" />
              </label>
              <label>
                Source title <input name="sourceTitle" />
              </label>
              <label>
                Read on <input name="sourceReadAt" placeholder="YYYY-MM-DD" />
              </label>
            </fieldset>
            <fieldset>
              <legend>Your own data</legend>
              <label>
                Metric <input name="fpMetric" />
              </label>
              <label>
                Window <input name="fpWindow" />
              </label>
              <label>
                Observations <input name="fpN" inputMode="numeric" />
              </label>
              <label>
                What it showed <input name="fpSummary" />
              </label>
            </fieldset>
            <label>
              Method <input name="method" />
            </label>
            <label>
              Changes when <input name="changeTrigger" />
            </label>
            <label>
              Rationale <textarea name="rationale" />
            </label>
            <label>
              Uncertainty <input name="uncertainty" />
            </label>
            <label>
              Applies to <input name="applicability" />
            </label>
            <label>
              Trial bound <input name="trialBound" placeholder="trial only" />
            </label>
            <label>
              Trial expires <input name="trialExpiresAt" placeholder="YYYY-MM-DD" />
            </label>
            <button type="submit">Record this version</button>
          </form>
        )}
      </details>
    </section>
  );
}

/** What each configured model did in live work: why it was chosen, what it cost and where switching helped or failed. */
export function Models({ m }: { m: R<typeof read.models> }) {
  const count = (o: Record<string, number>) => Object.entries(o).map(([k, n]) => `${k} ${n}`).join(" · ") || "none";
  return (
    <section id="models" aria-labelledby="h-models" className="card">
      <h2 id="h-models">Models, last 30 days</h2>
      <p className="muted">
        Each task goes to the least expensive model certified for its tier of work, ranked by expected cost per usable answer; a model the gate has not certified, or that is not in the configured list, is never used. Cost is an estimate at the recorded rate, or unknown when no rate is recorded; failed calls are counted in it. Private gate results are not shown as live results.
      </p>
      {m.models.length === 0 ? (
        <p className="muted">No model has been certified or used yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Model</th>
              <th scope="col">Certified for</th>
              <th scope="col">Calls (usable)</th>
              <th scope="col">Tiers and outcomes</th>
              <th scope="col">Served as</th>
              <th scope="col">Cost</th>
              <th scope="col">Switching</th>
              <th scope="col">Why demanding work went here</th>
            </tr>
          </thead>
          <tbody>
            {m.models.map((x) => (
              <tr key={x.modelId}>
                <th scope="row">{x.modelId}</th>
                <td>
                  {x.certified.length ? x.certified.map((cc) => `${cc.capability} ${cc.tier}`).join(", ") : "not certified"}
                  {x.disqualified.length ? <div className="muted">disqualified as {x.disqualified.map((d) => (d.role ?? d.capability).replace(/_/g, " ")).join(", ")}: seller recruitment got past it in the recruitment evaluation</div> : null}
                </td>
                <td>
                  {x.calls} ({x.usable}){x.medianMs !== null ? ` · median ${(x.medianMs / 1000).toFixed(1)} s` : ""}
                  {x.byCapability.length ? <div className="muted">{x.byCapability.map((b) => `${b.capability} ${b.usable}/${b.calls}`).join(" · ")}</div> : null}
                </td>
                <td>
                  {count(x.byTier)}
                  <div className="muted">{count(x.byOutcome)}</div>
                </td>
                <td>
                  {count(x.byIdentity)}
                  {x.servedAs.length ? <div className="muted">{x.servedAs.map((sv) => `${sv.served ?? "not reported"} (${sv.identity}, ${sv.calls})`).join(" · ")}</div> : null}
                </td>
                <td>
                  {x.cost.basis === "unknown" ? "unknown (no rate recorded)" : `${money(x.cost.amountMinor)} estimate`}
                  {x.costPerUsableMinor !== null ? <div className="muted">${(x.costPerUsableMinor / 100).toFixed(4)} per usable answer</div> : null}
                  {x.callsWithoutUsage ? <div className="muted">{x.callsWithoutUsage} call(s) with no usage reported</div> : null}
                </td>
                <td>
                  took over {x.tookOver} · escalated to {x.escalatedTo}
                </td>
                <td>{x.whyDemanding.length ? x.whyDemanding.map((w) => `${w.signal} (${w.calls})`).join("; ") : "none"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {m.failedSwitches.length > 0 && (
        <p>
          Switching did not help: {m.failedSwitches.map((f) => `${f.tasks} task(s) tried ${f.models.join(" and ")} with no usable answer`).join("; ")}.
        </p>
      )}
    </section>
  );
}

function costLabel(provider: string, category: string): string {
  const [head, ...rest] = provider.split(":");
  const model = rest.join(":");
  if (head === "model") return model;
  if (head === "search") return `Web search (${model})`;
  if (head === "chat") return `Ask the CMO (${model})`;
  if (head === "workflow") return "Background jobs (Vercel Workflow)";
  if (head === "render") return "Video and image rendering";
  return `${provider} ${category}`;
}

export function Costs({ c, t, p, l, s, now }: { c: R<typeof read.costs>; t: R<typeof read.touches>; p: R<typeof read.purchases>; l: R<typeof read.approvedLaunches>; s: WebSession; now: Date }) {
  const canRevoke = s.isOwner || s.roles.includes("purchase_approver");
  const ads = c.lines.filter((x) => x.category === "ad_spend");
  const ops = c.lines.filter((x) => x.category !== "ad_spend" && x.purpose === "live");
  const checks = c.lines.filter((x) => x.category !== "ad_spend" && x.purpose !== "live");
  const total = (list: typeof ops) => {
    const known = list.reduce((n, x) => n + (x.amountMinor ?? 0), 0);
    const unknown = list.reduce((n, x) => n + x.entriesWithUnknownAmount, 0);
    return `${money(known)}${unknown ? `, plus ${unknown} entr${unknown === 1 ? "y" : "ies"} with no known price` : ""}`;
  };
  const table = (list: typeof ops, label: string) => (
    <div className="scroll">
      <table aria-label={label}>
        <thead>
          <tr>
            <th scope="col">What</th>
            <th scope="col">Calls</th>
            <th scope="col">Amount</th>
            <th scope="col">Source</th>
          </tr>
        </thead>
        <tbody>
          {list.map((x) => (
            <tr key={`${x.provider}:${x.category}:${x.basis}:${x.purpose}`}>
              <th scope="row">{costLabel(x.provider, x.category)}</th>
              <td>{x.calls || "—"}</td>
              <td>
                {money(x.amountMinor, x.currency)}
                {x.entriesWithUnknownAmount ? ` (+${x.entriesWithUnknownAmount} unknown)` : ""}
              </td>
              <td>{x.basis === "provider_report" ? "charged, as the provider reported" : "estimate"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  return (
    <section id="costs" aria-labelledby="h-costs" className="card">
      <h2 id="h-costs">Usage and costs, last 30 days</h2>
      {ops.length === 0 ? (
        <p className="muted">No ongoing usage collected yet.</p>
      ) : (
        <>
          <p>Ongoing work: {total(ops)}.</p>
          {table(ops, "Ongoing work")}
        </>
      )}
      {checks.length > 0 && (
        <details>
          <summary>One-off model checks: {total(checks)}</summary>
          <p className="muted">Each model is tested privately before it may work, and again only when a model or its instructions change.</p>
          {table(checks, "One-off model checks")}
        </details>
      )}
      <p className="muted">Hosting and database plans are billed by Vercel and Supabase directly and are not in these figures.</p>
      <p>Ad spend: {ads.length ? ads.map((x) => `${x.provider} ${money(x.amountMinor, x.currency)}`).join(" · ") : "none (every campaign needs its own approval)"}</p>
      {(p.length > 0 || l.length > 0) && (
        <>
          <h3>Approved purchases and managed campaigns</h3>
          <p className="muted">
            Revoking an approval stops that purchase: a launch not yet sent is never sent, and a running campaign is paused at the platform. It shows as pausing until the platform confirms. A restart needs a new proposal and a fresh approval.
          </p>
          <ul>
            {l.map((x) => (
              <li key={x.actionId}>
                {x.platform} · {x.revoked ? "approval revoked" : launchState(x.state)}
                {x.reason ? ` (${x.reason})` : ""} · approved up to {money(x.approvedMaxMinor, x.currency)}
                {x.endsAt ? ` · ends ${when(x.endsAt, now)}` : ""}
                {canRevoke && !x.revoked && x.state !== "unverified" && <RevokeForm launchActionId={x.actionId} label="Revoke approval" />}
              </li>
            ))}
            {p.map((x) => (
              <li key={x.id}>
                {x.platform} · {x.state}
                {x.reason ? ` (${x.reason})` : ""} · approved up to {money(x.approvedMaxMinor, x.currency)}, platform cap {money(x.enforcedCapMinor, x.currency)}, spent {money(x.spendMinor, x.currency)}
                {x.spendReportedAt ? ` as of ${when(x.spendReportedAt, now)}` : ""}
                {x.endsAt ? ` · ends ${when(x.endsAt, now)}` : ""}
                {x.revoked && x.state === "active" ? " · approval revoked, pausing" : ""}
                {canRevoke && x.launchActionId && !x.revoked && x.state === "active" && <RevokeForm launchActionId={x.launchActionId} label="Revoke approval and stop" />}
              </li>
            ))}
          </ul>
        </>
      )}
      <h3>How much it needed people, last 7 days</h3>
      <ul className="facts">
        <li>
          Decisions: {t.decisions.total} (reviews {t.decisions.reviews}, pitches proposing Chris {t.decisions.speakingPitches}, purchases and ads {t.decisions.purchasesAndAds}, other {t.decisions.other})
        </li>
        <li>Manual steps per delivered campaign: {t.manualStepsPerDeliveredCampaign === null ? "no deliveries yet" : t.manualStepsPerDeliveredCampaign.toFixed(2)}</li>
        <li>
          Time waiting for a person: median {duration(t.waitingForAPerson.medianSeconds)} · {t.waitingForAPerson.waitingNow} waiting now
          {t.waitingForAPerson.oldestWaitingSeconds !== null ? `, oldest ${duration(t.waitingForAPerson.oldestWaitingSeconds)}` : ""}
        </li>
        <li>Diverted to staff (support, refunds, disputes, selling questions): {t.divertedToStaff}</li>
        <li>Automatic recovery: {t.automaticRecovery.troubled ? `${pct(t.automaticRecovery.rate)} of ${t.automaticRecovery.troubled} troubled jobs` : "no job needed recovery"}</li>
        <li>Operating cost per verified outcome: {money(t.costPerVerifiedOutcome.amountMinor)}</li>
        {t.recurringReasons.length > 0 && <li>Recurring reasons: {t.recurringReasons.map((r) => `${r.kind} (${r.n})`).join(", ")}</li>}
      </ul>
    </section>
  );
}

const senderField = (v: unknown, k: "name" | "postalAddress" | "replyAddress") => (v && typeof v === "object" && typeof (v as Record<string, unknown>)[k] === "string" ? String((v as Record<string, unknown>)[k]) : "");
const modelLines = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.entries(v as Record<string, unknown>).map(([k, m]) => `${k} = ${String(m)}`).join("\n") : "");
/** The brand kit form's values: what is recorded, else what legiit.com itself shows, for a person to check. */
function kitFields(v: unknown) {
  const k = v ? parseKit(v) : null;
  return k?.ok ? { name: k.kit.wordmark ?? "", accent: k.kit.colors.accent, text: k.kit.colors.text, background: k.kit.colors.background, logo: !!k.kit.logo } : { ...LEGIIT_SUGGESTION, logo: false };
}
function setupValueLine(key: string, v: unknown): string {
  if (key === "ai.panel.models") return modelLines(v).split("\n").join(" · ");
  if (key === "brand.kit.legiit") {
    const k = kitFields(v);
    return `${k.name} · main colour ${k.accent}, text ${k.text}, background ${k.background} · ${k.logo ? "with a logo" : "no logo"}`;
  }
  const reply = senderField(v, "replyAddress");
  const postal = senderField(v, "postalAddress");
  return [senderField(v, "name"), postal, reply ? `replies to ${reply}` : ""].filter(Boolean).join(" · ");
}

/** What this account may do, as tick boxes in plain words. Ticking grants nothing; the button does. */
function GrantOptions({ account }: { account: { channel: string; provider: string; identity: string; name: string; grant: { operations: string[] } | null } }) {
  const options = grantOptions(account);
  const granted = account.grant?.operations ?? null;
  const unknown = (granted ?? []).filter((id) => !options.some((o) => o.id === id));
  if (!options.length) return <p className="muted">Overvoid has nothing it can do on this kind of account.</p>;
  return (
    <div className="grant">
      {!granted && <p className="muted">The ticks are a suggestion. Untick anything you do not want, then press Grant. Nothing runs before that.</p>}
      {(Object.keys(GRANT_GROUPS) as GrantGroup[]).map((g) => {
        const list = options.filter((o) => o.group === g);
        return (
          list.length > 0 && (
            <fieldset key={g}>
              <legend>{GRANT_GROUPS[g]}</legend>
              {list.map((o) => (
                <label key={o.id} className="tick">
                  <input type="checkbox" name="operations" value={o.id} defaultChecked={granted ? granted.includes(o.id) : o.suggested} />
                  <span>
                    {o.title} <code className="muted">{o.id}</code>
                    {o.note && <small className="muted">{o.note}</small>}
                  </span>
                </label>
              ))}
            </fieldset>
          )
        );
      })}
      {unknown.length > 0 && <p className="muted">Granted before but not available here any more, so it runs nothing: {unknown.join(", ")}. Updating the grant drops it.</p>}
    </div>
  );
}

export function Connections({ c, s, now, connect, setup }: { c: R<typeof read.connections>; s: WebSession; now: Date; connect: ConnectOptions; setup: R<typeof read.setupSettings> }) {
  const mayChange = (identity: string) => can(s, "operator") && (identity !== "chris_personal" || s.isOwner);
  const who = (identity: string) => (identity === "chris_personal" ? "Chris personal" : "Legiit");
  return (
    <section id="connections" aria-labelledby="h-connections" className="card">
      <h2 id="h-connections">Accounts, permissions and connections</h2>
      {c.accounts.length === 0 && <p className="muted">No accounts connected yet. Connecting grants nothing by itself; a person grants each account.</p>}
      <ul className="items">
        {c.accounts.map((a) => (
          <li key={a.id} id={`account-${a.id}`} className="item">
            <strong>{a.name}</strong> · {a.channel} · {a.identity === "chris_personal" ? "Chris personal" : "Legiit"}
            <p>{a.grant ? `Granted: ${a.grant.operations.join(", ")} (by ${a.grant.by ?? "unknown"}, ${when(a.grant.grantedAt, now)})` : "Not granted: nothing runs on this account."}</p>
            {a.grant && <p className="muted">{a.grant.exclusions.length ? `Excluded on this account: ${a.grant.exclusions.join("; ")}` : "Nothing excluded on this account beyond each platform's own rules."}</p>}
            {a.grant && a.channel === "email" && <p className="muted">{a.grant.audiences.length ? `Audiences: ${a.grant.audiences.join(" · ")}` : "No audience recorded: issues wait until one is."}</p>}
            {a.grant && a.grant.exclusionsUnreadable > 0 && <p role="alert">{a.grant.exclusionsUnreadable} exclusion(s) cannot be read: this account's work waits until the grant is updated.</p>}
            {can(s, "operator") && (a.identity !== "chris_personal" || s.isOwner) && (
              <form action={grantAction} className="row">
                <input type="hidden" name="accountId" value={a.id} />
                <GrantOptions account={a} />
                <textarea name="exclusions" rows={2} defaultValue={a.grant?.exclusions.join("\n") ?? ""} aria-label={`Exclusions for ${a.name}, one per line`} placeholder={"exclusions, one per line: topic: …, destination: https://…, country: DE, product: legiit_leads"} />
                {a.channel === "email" && (
                  <textarea name="audiences" rows={3} defaultValue={a.grant?.audiences.join("\n") ?? ""} aria-label={`Audiences for ${a.name}, one per line`} placeholder={"audiences, one per line: customers: name Customers; lists campaign:abc; intents existing_customers; record customer; complete yes"} />
                )}
                <button type="submit" name="op" value="grant">
                  {a.grant ? "Update grant" : "Grant"}
                </button>
                {a.grant && (
                  <button type="submit" name="op" value="revoke" className="secondary">
                    Revoke
                  </button>
                )}
              </form>
            )}
            {a.channel === "email" && a.grant?.operations.some((o) => o.endsWith(".contacts.import")) && mayChange(a.identity) && (
              <form action={importContactsAction} className="row">
                <input type="hidden" name="accountId" value={a.id} />
                <input name="listRef" aria-label={`List to import into for ${a.name}`} placeholder="list, e.g. campaign:abc" required />
                <textarea name="contacts" rows={3} aria-label={`Contacts to import for ${a.name}, one per line`} placeholder={"one per line: email, name"} required />
                <input name="consent" aria-label={`How the people imported for ${a.name} agreed to receive email`} placeholder="consent basis, e.g. signed up at the March webinar" required />
                <button type="submit">Import contacts</button>
              </form>
            )}
          </li>
        ))}
      </ul>
      {connect.unbound.length > 0 && (
        <>
          <h3>Found, not yet bound ({connect.unbound.length})</h3>
          <p className="muted">Binding records an account for the identity whose sign-in found it. It grants nothing.</p>
          <ul className="items">
            {connect.unbound.map((k) => (
              <li key={k.id} className="item">
                <strong>{k.displayName}</strong> · {k.provider} · {who(k.identity)} <span className="muted">({k.externalId})</span>
                {mayChange(k.identity) && (
                  <form action={bindAction} className="row">
                    <input type="hidden" name="candidateId" value={k.id} />
                    <input type="hidden" name="identity" value={k.identity} />
                    <button type="submit">Bind for {who(k.identity)}</button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      <h3>Connections</h3>
      <ul className="items">
        {c.connections.map((x) => (
          <li key={x.id} className={x.status === "connected" ? "item" : "item bad"}>
            {x.provider} ({who(x.identity)}) · {x.status}
            {x.products.length ? ` · ${x.products.join(", ")}` : ""}
            {x.expiresAt ? ` · expires ${when(x.expiresAt, now)}` : ""}
            {x.lastError ? ` · ${x.lastError}` : ""}
            {mayChange(x.identity) && x.status !== "revoked" && (
              <div className="row">
                {x.authKind === "oauth2" && x.status === "connected" && (
                  <form action={rediscoverAction}>
                    <input type="hidden" name="connectionId" value={x.id} />
                    <button type="submit" className="secondary">Look for accounts again</button>
                  </form>
                )}
                {x.authKind === "oauth2" && x.status !== "connected" && (
                  <a href={`/api/connect/${x.provider}/start?identity=${x.identity}`}>Reconnect</a>
                )}
                <form action={disconnectAction}>
                  <input type="hidden" name="connectionId" value={x.id} />
                  <button type="submit" className="secondary">Disconnect</button>
                </form>
              </div>
            )}
          </li>
        ))}
        {c.connections.length === 0 && <li className="muted">None yet.</li>}
      </ul>
      <h3 id="setup">Setup settings</h3>
      <p className="muted">Values the engine reads, none of them secret. Each is needed only for the work it names; keys and tokens go under Paste a key.</p>
      <ul className="items">
        {setup.map((x) => (
          <li key={x.key} className={x.waiting.length ? "item bad" : "item"}>
            <strong>{x.title}</strong> · {x.set ? `set${x.by ? ` by ${x.by}` : ""}${x.at ? `, ${when(x.at, now)}` : ""}` : "not set"}
            <p className="muted">
              Needed for {x.neededFor}. {x.help}
            </p>
            {x.set && <p>{setupValueLine(x.key, x.value)}</p>}
            {x.waiting.map((t) => (
              <p key={t}>Waiting on it: {t}</p>
            ))}
            {can(s, "operator") && x.key === "outreach.sender" && (
              <form action={setupSettingAction} className="row">
                <input type="hidden" name="key" value={x.key} />
                <label>
                  Sender name <input name="name" required defaultValue={senderField(x.value, "name")} />
                </label>
                <label>
                  Postal address <input name="postalAddress" defaultValue={senderField(x.value, "postalAddress")} />
                </label>
                <label>
                  Reply address <input name="replyAddress" type="email" defaultValue={senderField(x.value, "replyAddress")} />
                </label>
                <button type="submit">Save sender identity</button>
              </form>
            )}
            {can(s, "operator") && x.key === "ai.panel.models" && (
              <form action={setupSettingAction} className="row">
                <input type="hidden" name="key" value={x.key} />
                <label>
                  Answer-panel models, one line per surface (surface = model id)
                  <textarea name="models" rows={2} defaultValue={modelLines(x.value)} placeholder="openai = model id" />
                </label>
                <button type="submit">Save panel models</button>
              </form>
            )}
            {can(s, "operator") && x.key === "brand.kit.legiit" && (
              <form action={setupSettingAction} className="row">
                <input type="hidden" name="key" value={x.key} />
                <label>
                  Name shown <input name="name" required maxLength={40} defaultValue={kitFields(x.value).name} />
                </label>
                <label>
                  Main colour <input name="accent" type="color" defaultValue={kitFields(x.value).accent} />
                </label>
                <label>
                  Text colour <input name="text" type="color" defaultValue={kitFields(x.value).text} />
                </label>
                <label>
                  Background colour <input name="background" type="color" defaultValue={kitFields(x.value).background} />
                </label>
                <label>
                  Logo, PNG or JPEG{kitFields(x.value).logo ? " (leave empty to keep the current one)" : ""} <input name="logo" type="file" accept="image/png,image/jpeg" />
                </label>
                <button type="submit">Save brand kit</button>
              </form>
            )}
          </li>
        ))}
      </ul>
      {can(s, "operator") && (
        <details>
          <summary>Connect an account</summary>
          <p className="muted">Sign in at the provider with the account that holds the assets. Legiit and Chris&apos;s personal accounts are separate sign-ins and separate grants; only Chris connects his own.</p>
          <ul>
            {connect.signIns.map((g) => (
              <li key={g.id}>
                <strong>{g.title}</strong> <span className="muted">({g.products.join(", ")})</span>{" "}
                {g.configured ? (
                  <>
                    <a href={`/api/connect/${g.id}/start?identity=legiit`}>Connect for Legiit</a>
                    {s.isOwner && (
                      <>
                        {" · "}
                        <a href={`/api/connect/${g.id}/start?identity=chris_personal`}>Connect for Chris personal</a>
                      </>
                    )}
                  </>
                ) : (
                  <span className="muted">needs OV_OAUTH_{g.envKey}_CLIENT_ID and OV_OAUTH_{g.envKey}_CLIENT_SECRET in the host&apos;s settings</span>
                )}
              </li>
            ))}
          </ul>
          <h4>Paste a key</h4>
          <form action={storeKeyAction} className="stack" autoComplete="off">
            <label>
              Provider
              <select name="provider" required>
                {connect.keyProviders.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
                {connect.appKeys.map((k) => (
                  <option key={k.key} value={k.key}>
                    {k.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              For
              <select name="identity" defaultValue="legiit">
                <option value="legiit">Legiit</option>
                {s.isOwner && <option value="chris_personal">Chris personal</option>}
              </select>
            </label>
            <label>
              Account (handle, site, domain or id; not needed for application keys)
              <input name="externalId" />
            </label>
            <label>
              Display name (optional)
              <input name="displayName" />
            </label>
            {connect.keyProviders.flatMap((p) => p.extra.map((e) => ({ ...e, title: p.title }))).map((e) => (
              <label key={e.name}>
                {e.title}: {e.label} (only if it applies)
                <input name={e.name} />
              </label>
            ))}
            <label>
              Key, token or app password
              <input name="secret" type="password" required autoComplete="new-password" />
            </label>
            <button type="submit">Store in the vault</button>
          </form>
          <details>
            <summary>What each provider needs</summary>
            <ul>
              {connect.keyProviders.map((p) => (
                <li key={p.id}>
                  {p.title}: {p.secret}; the account is the {p.externalId}.
                </li>
              ))}
              {connect.appKeys.map((k) => (
                <li key={k.key}>
                  {k.title}: used by {k.usedBy}.
                </li>
              ))}
            </ul>
          </details>
          {connect.unverified.length > 0 && (
            <p className="muted">Not offered: {connect.unverified.map((u) => u.id).join(", ")}. Their current sign-in documentation could not be verified during the build.</p>
          )}
        </details>
      )}
      <details>
        <summary>Per-operation status ({c.capabilities.length})</summary>
        <ul>
          {c.capabilities.map((x) => (
            <li key={`${x.operation}:${x.accountId}`}>
              {x.operation}
              {x.accountId !== "*" ? ` (${x.accountId})` : ""} · {x.status.replace(/_/g, " ")}
              {x.fix ? ` · fix: ${x.fix}` : ""}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

export function Controls({ st, p, running, s }: { st: R<typeof read.status>; p: R<typeof read.priorities>; running: R<typeof read.runningAds>; s: WebSession }) {
  return (
    <section id="controls" aria-labelledby="h-controls" className="card">
      <h2 id="h-controls">Controls</h2>
      <h3>Reviews (owner only, each on its own)</h3>
      <ul>
        {st.reviewControls.map((r) => (
          <li key={r.control}>
            {r.control === "review_a" ? "Review A: every outgoing reply or requested item waits for a person" : "Review B: every change to published content waits for a person"} · <strong>{r.enabled ? "on" : "off"}</strong>
            {s.isOwner && (
              <form action={reviewControlAction} className="inline">
                <input type="hidden" name="control" value={r.control} />
                <input type="hidden" name="enabled" value={r.enabled ? "false" : "true"} />
                <button type="submit" className="secondary">
                  Turn {r.enabled ? "off" : "on"}
                </button>
              </form>
            )}
          </li>
        ))}
      </ul>
      <p className="muted">Turning a review off applies to new work only; anything already waiting stays waiting. Turning it on holds every affected unsent action at once. Pitches proposing Chris always wait for him.</p>
      <p className="muted" id="pause-scope-note">
        A pause holds Overvoid&apos;s queued work in its scope. It does not stop approved ads already running on a platform{running.length ? ` (${running.length} now)` : ""}: they keep spending up to their platform cap until their end date. To stop one, use Revoke approval and stop under{" "}
        <a href="#status">Status</a>.
      </p>
      {can(s, "operator") && (
        <form action={pauseAction} className="row" aria-describedby="pause-scope-note">
          <label>
            Pause or resume{" "}
            <select name="scopeKind" defaultValue="channel">
              <option value="campaign">campaign</option>
              <option value="account">account</option>
              <option value="channel">channel</option>
              <option value="family">family</option>
              <option value="spend_category">spend category</option>
            </select>
          </label>
          <input name="scopeId" required placeholder="id, e.g. x or 09" aria-label="Scope id" />
          <input name="reason" placeholder="Reason (optional)" aria-label="Reason" />
          <button type="submit" name="paused" value="true">
            Pause
          </button>
          <button type="submit" name="paused" value="false" className="secondary">
            Resume
          </button>
        </form>
      )}
      {p && (
        <details>
          <summary>Priorities (version {p.version})</summary>
          <form action={prioritiesAction} className="stack">
            {Object.entries(p.record.classes as Record<string, string>).map(([prod, cls]) => (
              <label key={prod}>
                <input type="hidden" name="product" value={prod} />
                {prod.replace(/_/g, " ")}{" "}
                <select name={`class:${prod}`} defaultValue={cls} disabled={!s.isOwner}>
                  <option value="primary">primary</option>
                  <option value="distant_third">distant third</option>
                  <option value="eligible">eligible</option>
                  <option value="low">low</option>
                </select>
              </label>
            ))}
            {(["minEvidence", "minRelevance", "maxHoursToClose", "maxPrimaryDelayCost"] as const).map((k) => (
              <label key={k}>
                {k} <input name={k} defaultValue={String(p.record.override[k])} inputMode="decimal" disabled={!s.isOwner} />
              </label>
            ))}
            {(["primary", "distant_third", "eligible", "low"] as const).map((k) => (
              <label key={k}>
                weight {k.replace("_", " ")} <input name={`w:${k}`} defaultValue={String(p.record.weights[k])} inputMode="decimal" disabled={!s.isOwner} />
              </label>
            ))}
            <p className="muted">Basis: {p.record.basis.rationale}</p>
            {s.isOwner && (
              <>
                <label>
                  Why this change <textarea name="rationale" required />
                </label>
                <button type="submit">Save as a new version</button>
              </>
            )}
          </form>
        </details>
      )}
    </section>
  );
}

export function Instructions({ ins, lists, s, now }: { ins: R<typeof read.instructions>; lists: R<typeof read.staffLists>; s: WebSession; now: Date }) {
  const edit = can(s, "instruction_editor");
  return (
    <section id="instructions" aria-labelledby="h-instructions" className="card">
      <h2 id="h-instructions">Direction and shared instructions</h2>
      {edit && (
        <form action={directionAction} className="stack">
          <label>
            Direction for the CMO <textarea name="text" required placeholder="For example: focus on Command Center buyers in the UK this month." />
          </label>
          <button type="submit">Record direction</button>
        </form>
      )}
      <ul>
        {ins.directions.map((d) => (
          <li key={d.id}>
            {d.text} <span className="muted">({d.status}, {d.by ?? "unknown"}, {when(d.at, now)})</span>
            {edit && d.status === "active" && (
              <form action={directionAction} className="inline">
                <input type="hidden" name="id" value={d.id} />
                <button type="submit" name="status" value="withdrawn" className="secondary">
                  Withdraw
                </button>
              </form>
            )}
          </li>
        ))}
      </ul>
      <h3>Shared instructions</h3>
      <ul>
        {ins.shared.map((i) => (
          <li key={i.id} className={i.active ? "" : "muted"}>
            <strong>{i.scope}</strong>: {i.text} <span className="muted">({i.by ?? "unknown"}, {when(i.at, now)}; affects {i.affectedPlaybooks.length ? i.affectedPlaybooks.join(", ") : "future work in this scope"})</span>
            {edit && (
              <form action={instructionAction} className="inline">
                <input type="hidden" name="id" value={i.id} />
                <button type="submit" name="active" value={i.active ? "false" : "true"} className="secondary">
                  {i.active ? "Deactivate" : "Reactivate"}
                </button>
              </form>
            )}
          </li>
        ))}
      </ul>
      {edit && (
        <form action={instructionAction} className="stack">
          <label>
            Scope <input name="scope" defaultValue="global" aria-describedby="scope-help" />
          </label>
          <small id="scope-help" className="muted">
            global, family:NN or channel:name. Instructions steer work inside the owner decisions and cannot change them.
          </small>
          <label>
            Instruction <textarea name="text" required />
          </label>
          <button type="submit">Add instruction</button>
        </form>
      )}
      <h3 id="lists">Lists discovery reads</h3>
      <p className="muted">Beside Legiit&apos;s own categories and verified facts. Wording that looks for people seeking freelance or seller work is refused.</p>
      {lists.map((l) => (
        <details key={l.key}>
          <summary>
            {l.title}: {l.items.length} {l.items.length === 1 ? "item" : "items"}
            {l.at && <span className="muted"> (changed {when(l.at, now)} by {l.by ?? "unknown"})</span>}
          </summary>
          <p className="muted" id={`list-help-${l.key}`}>
            {l.help} At most {l.maxItems}.
          </p>
          {edit ? (
            <form action={staffListAction} className="stack">
              <input type="hidden" name="key" value={l.key} />
              <label>
                {l.title} <textarea name="items" rows={Math.min(12, Math.max(3, l.items.length + 1))} defaultValue={l.items.join("\n")} aria-describedby={`list-help-${l.key}`} inputMode={l.kind === "url" ? "url" : "text"} />
              </label>
              <button type="submit">Save {l.title.toLowerCase()}</button>
            </form>
          ) : l.items.length ? (
            <ul>
              {l.items.map((i) => (
                <li key={i}>{i}</li>
              ))}
            </ul>
          ) : (
            <p className="muted">None yet.</p>
          )}
        </details>
      ))}
    </section>
  );
}

export function Facts({ f, s, now }: { f: R<typeof read.facts>; s: WebSession; now: Date }) {
  const edit = can(s, "instruction_editor");
  return (
    <section id="facts" aria-labelledby="h-facts" className="card">
      <h2 id="h-facts">Facts and events</h2>
      <p className="muted">Work states a claim or uses an event only while it is verified: its source page has been read and shows the excerpt (and an event&apos;s title). An unverified one is used by nothing.</p>
      <ul className="items">
        {f.list.map((x) => (
          <li key={x.key} className="item">
            <strong>{x.text}</strong> <span className="muted">({x.key})</span>
            {x.startsAt && <> · starts {x.startsAt}</>}
            <br />
            Status: <strong>{x.status}</strong> · last verified {x.lastVerified ? when(x.lastVerified, now) : "never"}
            {x.lastRead && <> · page last read {when(x.lastRead, now)}</>}
            <br />
            Source: {x.sourceUrl ? <a href={x.sourceUrl}>{x.sourceUrl}</a> : "none recorded"}
            {x.finalUrl && <> (now at {x.finalUrl})</>}
            {x.recordedBy && (
              <span className="muted">
                {" "}
                · recorded by {x.recordedBy} {when(x.recordedAt, now)}
              </span>
            )}
            {x.note && <p className="muted">{x.note}</p>}
          </li>
        ))}
        {f.list.length === 0 && <li className="muted">None yet.</li>}
      </ul>
      {edit && (
        <>
          <details>
            <summary>Record a claim</summary>
            <form action={factAction} className="stack">
              <input type="hidden" name="kind" value="claim" />
              <label>
                Statement <textarea name="statement" required maxLength={1000} />
              </label>
              <label>
                Source page <input name="sourceUrl" type="url" required />
              </label>
              <label>
                Excerpt copied from the page <textarea name="excerpt" required maxLength={2000} />
              </label>
              <label>
                Key (optional) <input name="key" aria-describedby="fact-claim-key-help" />
              </label>
              <small id="fact-claim-key-help" className="muted">
                claim.name in lower case with hyphens; made from the statement when left empty. Recording an existing key again replaces it and sends it back to unverified.
              </small>
              <button type="submit">Record claim</button>
            </form>
          </details>
          <details>
            <summary>Record an event</summary>
            <form action={factAction} className="stack">
              <input type="hidden" name="kind" value="event" />
              <label>
                Title, as the page shows it <input name="title" required maxLength={300} />
              </label>
              <label>
                Starts at <input name="startsAt" required aria-describedby="fact-starts-help" />
              </label>
              <small id="fact-starts-help" className="muted">
                ISO 8601 with its offset or Z, for example 2027-03-04T17:00:00Z or 2027-03-04T12:00:00-05:00.
              </small>
              <label>
                Source page <input name="sourceUrl" type="url" required />
              </label>
              <label>
                Excerpt copied from the page <textarea name="excerpt" required maxLength={2000} />
              </label>
              <fieldset>
                <legend>Products it is about</legend>
                {f.products.map((p) => (
                  <label key={p.id} className="check">
                    <input type="checkbox" name="product" value={p.id} /> {p.name}
                  </label>
                ))}
              </fieldset>
              <label className="check">
                <input type="checkbox" name="speakerChris" value="true" /> The page names Chris as a speaker
              </label>
              <label>
                Email audience for invitations{" "}
                <select name="audience" defaultValue="" aria-describedby="fact-audience-help">
                  <option value="">None: posts only</option>
                  {f.audiences.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
              <small id="fact-audience-help" className="muted">
                The lists named in an email account&apos;s grant. Without one, invitations and reminders are posted but not emailed.
              </small>
              <label>
                Key (optional) <input name="key" aria-describedby="fact-event-key-help" />
              </label>
              <small id="fact-event-key-help" className="muted">
                event.name in lower case with hyphens; made from the title and date when left empty.
              </small>
              <button type="submit">Record event</button>
            </form>
          </details>
        </>
      )}
    </section>
  );
}

export function People({ list }: { list: R<typeof read.people> }) {
  const roles = ["reviewer", "instruction_editor", "purchase_approver", "operator", "viewer"];
  return (
    <section id="people" aria-labelledby="h-people" className="card">
      <h2 id="h-people">People and roles (owner only)</h2>
      <ul className="items">
        {list.map((p) => (
          <li key={p.id} className="item">
            <strong>{p.name}</strong> {p.email} {p.isOwner ? "· owner" : ""} {p.active ? "" : "· deactivated"} {p.mfaEnrolled ? "· second step enrolled" : ""}
            {!p.isOwner && (
              <form action={personAction} className="row">
                <input type="hidden" name="userId" value={p.id} />
                {roles.map((r) => (
                  <label key={r} className="check">
                    <input type="checkbox" name="role" value={r} defaultChecked={p.roles.includes(r)} /> {r.replace("_", " ")}
                  </label>
                ))}
                <button type="submit" name="op" value="roles">
                  Save roles
                </button>
                <button type="submit" name="op" value={p.active ? "deactivate" : "activate"} className="secondary">
                  {p.active ? "Deactivate" : "Reactivate"}
                </button>
              </form>
            )}
          </li>
        ))}
      </ul>
      <form action={personAction} className="stack">
        <input type="hidden" name="op" value="invite" />
        <label>
          Email <input name="email" type="email" required />
        </label>
        <label>
          Name <input name="name" required />
        </label>
        <fieldset>
          <legend>Roles</legend>
          {roles.map((r) => (
            <label key={r} className="check">
              <input type="checkbox" name="role" value={r} /> {r.replace("_", " ")}
            </label>
          ))}
        </fieldset>
        <button type="submit">Invite</button>
      </form>
    </section>
  );
}

export function Developers({ list, now }: { list: R<typeof read.tickets>; now: Date }) {
  if (!list.length) return null;
  return (
    <section id="developers" aria-labelledby="h-developers" className="card">
      <h2 id="h-developers">For Legiit's developers ({list.length})</h2>
      <p className="muted">URL-level fixes found on legiit.com. Overvoid never changes legiit.com itself.</p>
      <details>
        <summary>Open tickets</summary>
        <ul>
          {list.map((x) => (
            <li key={x.id}>
              {x.kind.replace(/_/g, " ")} · <a href={x.url}>{x.url}</a> · {x.family} · {when(x.at, now)}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

const LAUNCH_STATE: Record<string, string> = {
  eligible: "approved, waiting to launch",
  scheduled: "approved, waiting to launch",
  deferred: "approved, launch deferred",
  pending_review: "purchase approved, another decision still waiting",
  dispatching: "launching",
  submitted: "sent to the platform, confirming",
  uncertain: "sent, outcome being checked with the platform",
  verified: "launched, registering as managed",
  unverified: "launch outcome unconfirmed: check the platform",
};
const launchState = (s: string) => LAUNCH_STATE[s] ?? s;
