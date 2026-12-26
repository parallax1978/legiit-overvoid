import Link from "next/link";
import type { HomeNeed } from "../../web/dashboard/home";
import type { Need } from "./attention";
import { Icon } from "./icons";
import { More } from "./kit";

/** What needs the reader in person: one row each, with the one button that deals with it. */
export function AskRows({ needs, limit }: { needs: HomeNeed[]; limit?: number }) {
  const shown = limit ? needs.slice(0, limit) : needs;
  return (
    <ul>
      {shown.map((g) => (
        <li key={g.id} className="home-need">
          <span className={`tile tile-${g.tone}`}>
            <Icon name={g.icon} />
          </span>
          <span className="grow">
            <strong>{g.title}</strong>
            <span className="home-note">{g.note}</span>
          </span>
          {g.link.external ? (
            <a className="btn btn-primary btn-sm" href={g.link.href} target="_blank" rel="noreferrer" aria-label={`${g.link.label}: ${g.title}`}>
              {g.link.label} <Icon name="external" size={15} />
            </a>
          ) : (
            <Link className="btn btn-sm" href={g.link.href} prefetch={false} aria-label={`${g.link.label}: ${g.title}`}>
              {g.link.label}
            </Link>
          )}
        </li>
      ))}
      {limit !== undefined && needs.length > limit && (
        <li>
          <Link className="more" href="/attention" prefetch={false}>
            {needs.length - limit} more <Icon name="arrow" size={16} />
          </Link>
        </li>
      )}
    </ul>
  );
}

export function NeedRow({ n }: { n: Need }) {
  return (
    <div className="need">
      <span className={`tile tile-${n.tone}`}>
        <Icon name={n.icon} />
      </span>
      <h3>{n.title}</h3>
      {n.text && <p>{n.text}</p>}
      <div>
        <More href={n.link.href}>{n.link.label}</More>
      </div>
    </div>
  );
}
