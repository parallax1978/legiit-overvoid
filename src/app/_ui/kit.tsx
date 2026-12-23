/** Small server-rendered building blocks shared by every dashboard screen. */
import type { ReactNode } from "react";
import Link from "next/link";
import { ago, exact } from "../_lib/time";
import { Icon, type IconName } from "./icons";

export type Tone = "good" | "warn" | "bad" | "idle" | "info" | "brand";

export function PageHead({ title, children, back, action }: { title: ReactNode; children?: ReactNode; back?: { href: string; label: string }; action?: ReactNode }) {
  return (
    <div className="page-head">
      <div className="grow">
        {back && (
          <Link className="crumb" href={back.href} prefetch={false}>
            <Icon name="back" size={16} /> {back.label}
          </Link>
        )}
        <h1>{title}</h1>
        {children && <p>{children}</p>}
      </div>
      {action}
    </div>
  );
}

export function Card({ title, action, children, id, pad = true, foot, level = 2, className = "" }: { title?: ReactNode; action?: ReactNode; children: ReactNode; id?: string; pad?: boolean; foot?: ReactNode; level?: 2 | 3; className?: string }) {
  const H = level === 2 ? "h2" : "h3";
  const hid = id ? `h-${id}` : undefined;
  return (
    <section className={`card ${className}`} id={id} aria-labelledby={title && hid ? hid : undefined}>
      {title && (
        <div className="card-head">
          <H id={hid}>{title}</H>
          {action}
        </div>
      )}
      {pad ? <div className="card-pad">{children}</div> : children}
      {foot && <div className="card-foot">{foot}</div>}
    </section>
  );
}

export function Badge({ tone = "idle", icon, children }: { tone?: Tone; icon?: IconName; children: ReactNode }) {
  return (
    <span className={`badge badge-${tone}`}>
      {icon && <Icon name={icon} size={13} />}
      {children}
    </span>
  );
}

export function More({ href, children, external }: { href: string; children: ReactNode; external?: boolean }) {
  return external ? (
    <a className="more" href={href} target="_blank" rel="noreferrer nofollow">
      {children} <Icon name="external" size={15} />
    </a>
  ) : (
    <Link className="more" href={href} prefetch={false}>
      {children} <Icon name="arrow" size={16} />
    </Link>
  );
}

/** A time in words, with the exact time and its zone on hover and for screen readers. */
export function At({ iso, now, zone, exactly }: { iso: string | null | undefined; now: Date; zone: string; exactly?: boolean }) {
  if (!iso) return <span className="muted">not recorded</span>;
  const full = exact(iso, zone);
  return (
    <time dateTime={iso} title={full}>
      {exactly ? full : ago(iso, now, zone)}
    </time>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <b className="strong">{title}</b>
      {children}
    </div>
  );
}

export function Tabs({ label, items, current }: { label: string; items: Array<{ id: string; label: ReactNode; href: string; count?: number }>; current: string }) {
  return (
    <nav className="tabs" aria-label={label}>
      {items.map((t) => (
        <Link key={t.id} className="tab" href={t.href} aria-current={t.id === current ? "page" : undefined} prefetch={false} scroll={false}>
          {t.label}
          {t.count !== undefined && <span className="num muted">{t.count.toLocaleString("en-US")}</span>}
        </Link>
      ))}
    </nav>
  );
}

export function Segmented({ label, items, current }: { label: string; items: Array<{ id: string; label: string; href: string }>; current: string }) {
  return (
    <nav className="segmented" aria-label={label}>
      {items.map((t) => (
        <Link key={t.id} href={t.href} aria-current={t.id === current ? "true" : undefined} prefetch={false} scroll={false}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

export function Fold({ summary, children, id, open }: { summary: ReactNode; children: ReactNode; id?: string; open?: boolean }) {
  return (
    <details className="fold" id={id} open={open}>
      <summary>{summary}</summary>
      {children}
    </details>
  );
}

/** Previous and next pages of a long list, stating what is shown out of the true total. */
export function Pager({ page, size, total, href, noun }: { page: number; size: number; total: number; href: (page: number) => string; noun: string }) {
  if (total <= size) return null;
  const from = (page - 1) * size + 1;
  const to = Math.min(total, page * size);
  return (
    <div className="card-foot row row-between">
      <span className="muted small num">
        {from.toLocaleString("en-US")} to {to.toLocaleString("en-US")} of {total.toLocaleString("en-US")} {noun}
      </span>
      <span className="row">
        {page > 1 && (
          <Link className="btn btn-sm" href={href(page - 1)} prefetch={false}>
            Previous
          </Link>
        )}
        {to < total && (
          <Link className="btn btn-sm" href={href(page + 1)} prefetch={false}>
            Next
          </Link>
        )}
      </span>
    </div>
  );
}

/** Instruction text where **words** are what the provider's screen says. */
export function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\*\*[^*]+\*\*)/).map((t, n) => (t.startsWith("**") ? <strong key={n}>{t.slice(2, -2)}</strong> : t))}
    </>
  );
}

export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
