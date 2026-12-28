/**
 * One opportunity in the list: what was said, who is speaking, what they want, what kind of statement it is and whether
 * that is buyer demand, then what happens next. Everything shown is read from the records; what was not recorded says so.
 */
import Link from "next/link";
import type { OpportunityRow } from "../../../web/dashboard/overview";
import { groupBadge, speaking, whyWaiting } from "../../_lib/opportunity-words";
import { OPPORTUNITY_STATE, plainQuote, products, words } from "../../_lib/words";
import { At, Badge, More } from "../../_ui/kit";
import { OpportunityChoice } from "../../_ui/opportunity-choice";

/** Who is speaking, what they want and the kind of statement, as three short labelled lines. */
export function Speaker({ e }: { e: Parameters<typeof speaking>[0] }) {
  const s = speaking(e);
  return (
    <>
      <dl className="facts speaker">
        <div>
          <dt>Who is speaking</dt>
          <dd>{s.who}</dd>
        </div>
        <div>
          <dt>What they want</dt>
          <dd>{s.wants}</dd>
        </div>
        <div>
          <dt>Kind of statement</dt>
          <dd>{s.kind}</dd>
        </div>
      </dl>
      <p className="small">{s.verdict}</p>
    </>
  );
}

export function OpportunityLine({ o, now, zone, may, returnTo }: { o: OpportunityRow; now: Date; zone: string; may: boolean; returnTo: string }) {
  const badge = groupBadge(o);
  const outside = o.demand !== null;
  const quote = o.group === "pages" ? "" : plainQuote(o.quote);
  const next = o.workId ? (o.preview ? "A private draft was written. It can never be sent." : "Work has started on it.") : o.asked && o.reason === "asked for by a person" ? "You asked for this one. Overvoid starts on it within about five minutes." : whyWaiting(o);
  return (
    <li className="stack-sm">
      <div className="row row-between row-top">
        <h3 className="grow">
          <Link href={`/opportunities/${o.id}`} prefetch={false}>
            {o.title}
          </Link>
        </h3>
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </div>
      {quote && (
        <blockquote className="quote">
          <span className="clamp-3">“{quote}”</span>
        </blockquote>
      )}
      {outside && o.group !== "pages" && <Speaker e={o} />}
      {o.group === "own" && <p className="small">It cites no statement from outside: it comes from Legiit&apos;s own records.</p>}
      {o.group === "unclear" && !outside && <p className="small">The evidence it rested on no longer stands, so nothing is claimed about who is speaking.</p>}
      {o.campaignKey && (
        <p className="small">
          <More href={`/strategy/${o.campaignKey}`}>See its campaign</More>
        </p>
      )}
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
      <OpportunityChoice o={o} may={may} returnTo={returnTo} />
    </li>
  );
}
