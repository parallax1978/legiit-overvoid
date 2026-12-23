/** How a piece of work looks where it would appear, with its media, words and link. Never a control that could send it. */
import type { MediaView } from "../../web/dashboard/read";
import { channel, host, piece } from "../_lib/words";
import { Badge } from "./kit";
import { Icon, ProviderIcon } from "./icons";

export const providerOf = (c: string | null | undefined): string => ({ email: "getresponse", outreach: "gmail", discourse: "forum", legiit_blog: "blog", marketing_site: "site", google_ads: "googleads", meta_ads: "metaads" })[c ?? ""] ?? c ?? "web";

export function MediaFiles({ list }: { list: MediaView[] }) {
  return list.map((m) =>
    m.kind === "video" ? (
      <video key={m.id} className="media" src={`/media/${m.id}`} width={m.width} height={m.height} controls preload="metadata" aria-label={m.words || "Rendered video"} />
    ) : (
      <img key={m.id} className="media" src={`/media/${m.id}`} width={m.width} height={m.height} loading="lazy" alt={m.words || "Rendered image without words"} />
    ),
  );
}

/** The text with its web addresses as links that open the page itself. */
export function Linked({ text }: { text: string }) {
  return (
    <>
      {text.split(/(https?:\/\/[^\s<>"]+)/).map((t, n) =>
        /^https?:\/\//.test(t) ? (
          <a key={n} href={t} target="_blank" rel="noreferrer nofollow">
            {t}
          </a>
        ) : (
          t
        ),
      )}
    </>
  );
}

export function PostPreview({ ch, title, subject, text, destination, media = [], isPrivate, account, clamp }: { ch: string; title?: string | null; subject?: string | null; text: string | null; destination?: string | null; media?: MediaView[]; isPrivate?: boolean; account?: string | null; clamp?: number }) {
  const t = text ?? "";
  const shown = clamp && t.length > clamp ? `${t.slice(0, clamp).trimEnd()}…` : t;
  return (
    <div className="post">
      <div className="post-head">
        <ProviderIcon id={providerOf(ch)} size={36} />
        <span className="grow">
          <span className="strong">{account ?? piece(ch)}</span>
          {account && (
            <>
              <br />
              <span className="muted small">{channel(ch)}</span>
            </>
          )}
        </span>
        {isPrivate && (
          <Badge icon="lock">
            Private preview
          </Badge>
        )}
      </div>
      {subject && (
        <p className="small">
          <span className="muted">Subject:</span> <strong>{subject}</strong>
        </p>
      )}
      {title && title !== subject && <h3>{title}</h3>}
      <div className="post-text">
        <Linked text={shown || "No text was recorded."} />
      </div>
      <MediaFiles list={media} />
      {destination && !shown.includes(destination) && (
        <p className="small">
          <Icon name="link" size={14} /> Goes to{" "}
          <a href={destination} target="_blank" rel="noreferrer nofollow">
            {host(destination)}
          </a>
        </p>
      )}
    </div>
  );
}
