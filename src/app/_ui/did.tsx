/** What Overvoid did by itself, day by day (D-120): the counts of the day in one sentence, then what it made and sent. */
import Link from "next/link";
import type { DidDay, DidEvent } from "../../web/dashboard/work";
import { ACTION_KIND, channel, piece, words } from "../_lib/words";
import { Icon, type IconName } from "./icons";
import { At, Card, count, More } from "./kit";

const ICON: Record<DidEvent["what"], IconName> = { wrote: "file", sent: "check", saved: "mail", plan: "sparkle", campaign: "megaphone" };

function said(e: DidEvent): string {
  if (e.what === "plan") return "Wrote a marketing plan";
  if (e.what === "campaign") return "Planned a campaign";
  if (e.what === "saved") return "Saved an email as a draft in GetResponse";
  if (e.what === "wrote") {
    if (e.kind === "reply") return `Wrote a reply on ${channel(e.channel)}`;
    if (e.kind === "video_metadata") return `Wrote a new title and description for a ${channel(e.channel)} video`;
    const p = piece(e.channel);
    return `Wrote ${/^[aeiou]|^X /i.test(p) ? "an" : "a"} ${p.replace(/^(Email|Outreach|Forum|Blog|Marketing|Pin)\b/, (x) => x.toLowerCase())}`;
  }
  return e.kind === "original" ? `Posted on ${channel(e.channel)}` : e.kind === "modify_published" ? `Updated a ${channel(e.channel)} video` : `Sent: ${(ACTION_KIND[e.kind ?? ""] ?? words(e.kind ?? "")).toLowerCase()} on ${channel(e.channel)}`;
}

const dayName = (day: string, now: Date, zone: string): string => {
  const iso = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  if (day === iso(now)) return "Today";
  if (day === iso(new Date(now.getTime() - 86_400_000))) return "Yesterday";
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(new Date(`${day}T12:00:00Z`));
};

export function Did({ days, now, zone }: { days: DidDay[]; now: Date; zone: string }) {
  return (
    <>
      {days.map((d) => {
        const more = d.events.length < d.wrote + d.sent;
        return (
          <Card key={d.day} id={`day-${d.day}`} title={dayName(d.day, now, zone)} pad={false}>
            <p className="card-pad">
              Looked for buyers <strong>{count(d.looks, "time")}</strong>, noted <strong>{count(d.found, "thing")}</strong>, got <strong>{count(d.ideas, "idea")}</strong> from them, wrote <strong>{count(d.wrote, "piece")}</strong> and sent <strong>{d.sent.toLocaleString("en-US")}</strong>.
            </p>
            {d.events.length > 0 && (
              <ul className="divided">
                {d.events.map((e, n) => (
                  <li key={`${e.at}-${n}`} className="action-row">
                    <Icon name={ICON[e.what]} size={20} />
                    <div className="grow stack-sm">
                      <span className="strong">{said(e)}</span>
                      {e.title && <p className="small clamp-2">{e.href ? <Link href={e.href} prefetch={false}>{e.title}</Link> : e.title}</p>}
                      <div className="row small muted">
                        <span>
                          <At iso={e.at} now={now} zone={zone} />
                          {e.approved ? " · after your team approved it" : ""}
                        </span>
                        {e.url && (
                          <More href={e.url} external>
                            See it
                          </More>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
                {more && (
                  <li className="small muted">Only the newest {d.events.length} are listed. The rest are under Content.</li>
                )}
              </ul>
            )}
          </Card>
        );
      })}
    </>
  );
}
