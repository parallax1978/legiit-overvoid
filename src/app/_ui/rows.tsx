/** Rows shared by lists on several screens. */
import Link from "next/link";
import type { OpportunityRow } from "../../web/dashboard/overview";
import type { ActionRow, WorkRow } from "../../web/dashboard/work";
import { ACTION_KIND, ACTION_STATE, channel, FRESHNESS, host, OPPORTUNITY_STATE, piece, plainQuote, products, reasonFor, WORK_STATE, words } from "../_lib/words";
import { PostPreview, providerOf } from "./content";
import { EVIDENCE_LABEL } from "./format";
import { ProviderIcon } from "./icons";
import { At, Badge, More } from "./kit";

export function OpportunityItem({ o, now, zone }: { o: OpportunityRow; now: Date; zone: string }) {
  const page = o.workKind === "modify_published";
  const fresh = page ? { label: "Page update", tone: "idle" as const } : o.freshness ? FRESHNESS[o.freshness] : null;
  const quote = page ? "" : plainQuote(o.quote);
  const next = o.workId ? (o.preview ? "A private draft was written." : "Work has started on it.") : reasonFor(o.reason, o.state);
  return (
    <li className="stack-sm">
      <div className="row row-between row-top">
        <h3 className="grow">
          <Link href={`/opportunities/${o.id}`} prefetch={false}>
            {o.title}
          </Link>
        </h3>
        {fresh && <Badge tone={fresh.tone}>{fresh.label}</Badge>}
      </div>
      {quote && <blockquote className="quote"><span className="clamp-3">“{quote}”</span></blockquote>}
      <p className="small muted">
        {[products(o.products), o.place, OPPORTUNITY_STATE[o.state] ?? words(o.state)].filter(Boolean).join(" · ")} ·{" "}
        {o.saidAt ? (
          <>
            written <At iso={o.saidAt} now={now} zone="UTC" />
          </>
        ) : (
          <>
            found <At iso={o.foundAt} now={now} zone={zone} />
          </>
        )}
      </p>
      {next && <p className="small">{next}</p>}
    </li>
  );
}

export function WorkItem({ w, now, zone }: { w: WorkRow; now: Date; zone: string }) {
  const st = w.action ? (ACTION_STATE[w.action.state] ?? { label: words(w.action.state), tone: "idle" as const }) : (WORK_STATE[w.state] ?? { label: words(w.state), tone: "idle" as const });
  const why = w.action?.reason ?? w.reason;
  return (
    <li className="card work-card">
      <div className="card-head">
        <h3>
          <Link href={`/work/${w.id}`} prefetch={false}>
            {piece(w.channel)}
          </Link>{" "}
          <span className="muted" style={{ fontWeight: 450 }}>
            · {products(w.products)}
          </span>
        </h3>
        {w.preview && w.state === "preview" ? <Badge icon="lock">Private preview</Badge> : <Badge tone={st.tone}>{st.label}</Badge>}
      </div>
      <div className="card-pad stack-sm">
        {(w.need ?? w.angle) && <p className="small muted clamp-2">For: {w.need ?? w.angle}</p>}
        {w.text || w.title || w.media.length ? <PostPreview ch={w.channel} title={w.title} subject={w.subject} text={w.text} destination={w.destination} media={w.media} account={w.account ?? undefined} clamp={420} /> : <p className="muted">Nothing has been written yet.</p>}
        {why && !(w.preview && w.state === "preview") && <p className="small">{reasonFor(why, "") ?? why}</p>}
      </div>
      <div className="card-foot row row-between">
        <More href={`/work/${w.id}`}>{w.preview ? "Inspect draft" : "Inspect"}</More>
        <span className="small muted">
          Written <At iso={w.madeAt} now={now} zone={zone} />
        </span>
      </div>
    </li>
  );
}

export function ActionItem({ a, now, zone }: { a: ActionRow; now: Date; zone: string }) {
  const st = ACTION_STATE[a.state] ?? { label: words(a.state), tone: "idle" as const };
  const upcoming = ["scheduled", "eligible", "deferred"].includes(a.state);
  return (
    <li className="action-row">
      <ProviderIcon id={providerOf(a.channel)} size={36} />
      <div className="grow stack-sm">
        <div className="row row-between row-top">
          <span className="strong">
            {a.followUp ? "Follow-up" : (ACTION_KIND[a.kind] ?? words(a.kind))} on {channel(a.channel)}
            {a.account && <span className="muted" style={{ fontWeight: 450 }}> · {a.account}</span>}
          </span>
          <Badge tone={st.tone}>{st.label}</Badge>
        </div>
        {a.angle && <p className="small clamp-2">{a.angle}</p>}
        {a.reason && a.state !== "verified" && <p className="small muted">{a.reason}</p>}
        <div className="row small muted">
          <span>
            {upcoming && !a.at ? "Goes out when its checks pass" : <At iso={a.at} now={now} zone={zone} />}
            {a.evidenceClass !== "live" ? ` · ${EVIDENCE_LABEL[a.evidenceClass] ?? a.evidenceClass}` : ""}
          </span>
          {a.itemId && a.state === "pending_review" && <More href={`/items/${a.itemId}`}>Open the decision</More>}
          {a.workId && <More href={`/work/${a.workId}`}>Inspect</More>}
          {a.url && (
            <More href={a.url} external>
              View on {host(a.url)}
            </More>
          )}
        </div>
      </div>
    </li>
  );
}
