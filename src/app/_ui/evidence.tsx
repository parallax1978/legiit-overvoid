/** Where a buyer said what, and when: every date under its own name, never one guessed from another (D-067). */
import type { opportunityDetail } from "../../web/dashboard/overview";
import { FRESHNESS, host, plainQuote } from "../_lib/words";
import { day } from "../_lib/time";
import { At, More } from "./kit";

type Evidence = NonNullable<Awaited<ReturnType<typeof opportunityDetail>>>["evidence"][number];

export function EvidenceBlock({ e, now, zone }: { e: Evidence; now: Date; zone: string }) {
  const quote = plainQuote(e.quote);
  return (
    <div className="stack-sm">
      {quote && <blockquote className="quote">“{quote}”</blockquote>}
      <p className="small muted">
        {e.speaker ? `${e.speaker.name}${e.speaker.role ? `, who ${e.speaker.role}` : ""}` : "The writer is not named"}
        {e.withdrawn && " · this evidence no longer stands and is not used"}
      </p>
      {e.url && (
        <More href={e.url} external>
          {e.title ? `${host(e.url)}: ${e.title.slice(0, 80)}` : `Open ${host(e.url)}`}
        </More>
      )}
      <dl className="facts">
        <div>
          <dt>{e.freshness === "current" ? "Original request" : "Originally written"}</dt>
          <dd>{e.saidAt ? day(e.saidAt, "UTC") : "The page gives no date"}</dd>
        </div>
        {e.speakerLastActiveAt && e.speakerLastActiveAt > (e.saidAt ?? "") && (
          <div>
            <dt>Writer last posted there</dt>
            <dd>{day(e.speakerLastActiveAt, "UTC")}</dd>
          </div>
        )}
        {e.lastPostAt && e.lastPostBy === "somebody else" && (
          <div>
            <dt>Latest reply, by somebody else</dt>
            <dd>{day(e.lastPostAt, "UTC")}</dd>
          </div>
        )}
        {e.searchEngineAt && (
          <div>
            <dt>Date a search engine gives the page</dt>
            <dd>{day(e.searchEngineAt, "UTC")}</dd>
          </div>
        )}
        <div>
          <dt>Read by Overvoid</dt>
          <dd>
            <At iso={e.readAt} now={now} zone={zone} />
          </dd>
        </div>
      </dl>
      {e.freshness && FRESHNESS[e.freshness] && <p className="small muted">{FRESHNESS[e.freshness]!.means}</p>}
    </div>
  );
}
