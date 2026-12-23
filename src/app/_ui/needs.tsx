import type { Need } from "./attention";
import { Icon } from "./icons";
import { More } from "./kit";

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
