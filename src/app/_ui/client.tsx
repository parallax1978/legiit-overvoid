"use client";
/** The dashboard's interactive pieces. None of them holds a secret or a record the server did not already render. */
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, useTransition, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Icon, type IconName } from "./icons";

export interface NavItem {
  href: string;
  label: string;
  icon: IconName;
  count?: number;
}

const active = (path: string, href: string) => (href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`));
const PARENT: Array<[RegExp, string]> = [[/^\/work\//, "/content"], [/^\/items\//, "/attention"]];

export function NavLinks({ groups }: { groups: Array<{ label: string; items: NavItem[] }> }) {
  const path = usePathname();
  const at = PARENT.find(([re]) => re.test(path))?.[1] ?? path;
  return (
    <nav aria-label="Main">
      {groups.map((g) => (
        <div className="nav-group" key={g.label}>
          <p>{g.label}</p>
          {g.items.map((i) => (
            <Link key={i.href} className="nav-link" href={i.href} aria-current={active(at, i.href) ? "page" : undefined} prefetch={false}>
              <Icon name={i.icon} />
              {i.label}
              {!!i.count && (
                <span className="count">
                  {i.count}
                  <span className="visually-hidden"> waiting</span>
                </span>
              )}
            </Link>
          ))}
        </div>
      ))}
    </nav>
  );
}

/** Opens and closes the menu on small screens: Escape, the backdrop and following a link all close it. */
export function Drawer({ sidebar, children }: { sidebar: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  const side = useRef<HTMLElement>(null);
  useEffect(() => {
    setOpen(false);
  }, [path]);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
      if (e.key !== "Tab" || !side.current) return;
      const xs = [...side.current.querySelectorAll<HTMLElement>("a[href], button, summary")].filter((x) => x.offsetParent !== null);
      const first = xs[0];
      const last = xs.at(-1);
      const wrap = e.shiftKey ? (document.activeElement === first ? last : null) : document.activeElement === last ? first : null;
      if (!wrap) return;
      e.preventDefault();
      wrap.focus();
    };
    document.addEventListener("keydown", key);
    document.body.style.overflow = "hidden";
    side.current?.querySelector<HTMLElement>("a[href]")?.focus();
    return () => {
      document.removeEventListener("keydown", key);
      document.body.style.overflow = "";
      // Back to the button that opened it, so the keyboard is never left inside a closed menu.
      document.querySelector<HTMLElement>(".menu-btn")?.focus();
    };
  }, [open]);
  useEffect(() => {
    const toggle = () => setOpen((x) => !x);
    window.addEventListener("ov:menu", toggle);
    return () => window.removeEventListener("ov:menu", toggle);
  }, []);
  return (
    <div className={open ? "app nav-open" : "app"}>
      <a className="skip" href="#content">
        Skip to the page
      </a>
      <aside className="sidebar" id="menu" ref={side} aria-label="Menu">
        {sidebar}
      </aside>
      <button type="button" className="scrim" aria-label="Close the menu" onClick={() => setOpen(false)} />
      {children}
    </div>
  );
}

export function MenuButton() {
  return (
    <button type="button" className="menu-btn" aria-label="Open the menu" aria-controls="menu" onClick={() => window.dispatchEvent(new Event("ov:menu"))}>
      <Icon name="menu" size={24} />
    </button>
  );
}

const minutes = (at: string, now: number) => {
  const m = Math.floor((now - new Date(at).getTime()) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ago`;
};

/** When this screen was read, with a button that reads it again. It never refreshes by itself under someone's hands. */
export function Updated({ at }: { at: string }) {
  const router = useRouter();
  const path = usePathname();
  const [now, setNow] = useState(() => new Date(at).getTime());
  const [busy, setBusy] = useState(false);
  const seen = useRef(path);
  useEffect(() => {
    setNow(Date.now());
    setBusy(false);
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [at]);
  // Moving to another screen reads the frame's counts again once they are older than a minute.
  useEffect(() => {
    if (seen.current === path) return;
    seen.current = path;
    if (Date.now() - new Date(at).getTime() > 60_000) router.refresh();
  }, [path, at, router]);
  return (
    <button type="button" className="updated" title="Read the latest" onClick={() => (setBusy(true), router.refresh())}>
      {busy ? <span className="spin" /> : <Icon name="refresh" size={15} />} Updated {minutes(at, now)}
    </button>
  );
}

/** Tells the server which time zone to write times in. The zone is not an identifier and holds nothing else. */
export function Zone({ zone }: { zone: string }) {
  const router = useRouter();
  useEffect(() => {
    const z = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!z || z === zone || document.cookie.includes(`ov_tz=${encodeURIComponent(z)}`)) return;
    document.cookie = `ov_tz=${encodeURIComponent(z)}; path=/; max-age=31536000; samesite=lax${location.protocol === "https:" ? "; secure" : ""}`;
    if (document.cookie.includes("ov_tz=")) router.refresh();
  }, [zone, router]);
  return null;
}

/**
 * The result of the last action, once: it leaves the address so a refresh or a shared link does not repeat it. It
 * stays in view wherever the page is scrolled to; a success stops following after a while, a refusal when dismissed.
 */
export function Notices() {
  const q = useSearchParams();
  const [shown, setShown] = useState<{ notice: string | null; error: string | null; n: number }>({ notice: q.get("notice"), error: q.get("error"), n: 0 });
  const [follow, setFollow] = useState(true);
  const path = usePathname();
  const from = useRef(path);
  useEffect(() => {
    const notice = q.get("notice");
    const error = q.get("error");
    if (notice || error) {
      from.current = path;
      setShown((x) => ({ notice, error, n: x.n + 1 }));
      setFollow(true);
      const u = new URL(location.href);
      u.searchParams.delete("notice");
      u.searchParams.delete("error");
      window.history.replaceState(window.history.state, "", u);
      window.dispatchEvent(new CustomEvent("ov:answered", { detail: error ? "error" : "notice" }));
    } else if (from.current !== path) {
      from.current = path;
      setShown((x) => ({ notice: null, error: null, n: x.n }));
    }
  }, [q, path]);
  useEffect(() => {
    if (!shown.notice || shown.error) return;
    const t = setTimeout(() => setFollow(false), 10_000);
    return () => clearTimeout(t);
  }, [shown]);
  const line = (role: "status" | "alert", text: string) => (
    <p role={role} key={`${role}${shown.n}`} className={follow ? "follow" : undefined}>
      {text}
      <button type="button" className="dismiss" aria-label="Dismiss this message" onClick={() => setShown((x) => ({ notice: null, error: null, n: x.n }))}>
        <Icon name="close" size={16} />
      </button>
    </p>
  );
  return (
    <>
      {shown.notice && line("status", shown.notice)}
      {shown.error && line("alert", shown.error)}
    </>
  );
}

const Sending = createContext<{ pending: boolean; name?: string; value?: string } | null>(null);

/** A submit button that shows it is working and cannot be pressed twice. */
export function Submit({ children, className = "btn btn-primary", name, value, busy, disabled, formNoValidate, label }: { children: ReactNode; className?: string; name?: string; value?: string; busy?: string; disabled?: boolean; formNoValidate?: boolean; label?: string }) {
  const plain = useFormStatus();
  const form = useContext(Sending);
  const pending = form?.pending ?? plain.pending;
  const mine = pending && (!name || (form ? form.name === name && form.value === value : plain.data?.get(name) === value));
  return (
    <button type="submit" className={className} name={name} value={value} disabled={disabled} aria-disabled={pending || undefined} aria-label={label} formNoValidate={formNoValidate} onClick={(e) => pending && e.preventDefault()}>
      {mine ? (
        <>
          <span className="spin" /> {busy ?? "Saving…"}
        </>
      ) : (
        children
      )}
    </button>
  );
}

/** The address a server action asked for, out of the redirect it answered with. */
function redirectOf(e: unknown): string | null {
  const d = (e as { digest?: unknown } | null)?.digest;
  return typeof d === "string" && d.startsWith("NEXT_REDIRECT") ? d.split(";").slice(2, -2).join(";") : null;
}

/**
 * A form that keeps what was typed when the server refuses it, warns before unsaved entries are lost by leaving the
 * page, and blocks a second submission while the first is on its way. The action and every field reach the server
 * exactly as in a plain form, which is what this is until the page's script has loaded.
 */
export function Form({ action, children, className = "form", label, guard = true, id, autoComplete }: { action: (f: FormData) => void | Promise<void>; children: ReactNode; className?: string; label?: string; guard?: boolean; id?: string; autoComplete?: string }) {
  const router = useRouter();
  const ref = useRef<HTMLFormElement>(null);
  const sending = useRef(false);
  const dirty = useRef(false);
  const sent = useRef(false);
  const [pending, start] = useTransition();
  const [by, setBy] = useState<{ name?: string; value?: string }>({});
  useEffect(() => {
    if (!pending) sending.current = false;
  }, [pending]);
  useEffect(() => {
    // An accepted form goes back to what the records now say; a refused one keeps the entries for correction.
    const done = (e: Event) => {
      if (!sent.current) return;
      sent.current = false;
      if ((e as CustomEvent<string>).detail !== "notice") return;
      ref.current?.reset();
      dirty.current = false;
    };
    window.addEventListener("ov:answered", done);
    return () => window.removeEventListener("ov:answered", done);
  }, []);
  useEffect(() => {
    if (!guard) return;
    const leave = (e: BeforeUnloadEvent) => {
      if (dirty.current && !sending.current) e.preventDefault();
    };
    const click = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || !dirty.current || sending.current || a.target === "_blank" || a.origin !== location.origin || (a.pathname === location.pathname && a.hash)) return;
      if (window.confirm("Leave this page? What you typed has not been saved.")) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("beforeunload", leave);
    document.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("beforeunload", leave);
      document.removeEventListener("click", click, true);
    };
  }, [guard]);
  return (
    <form
      ref={ref}
      id={id}
      className={className}
      aria-label={label}
      autoComplete={autoComplete}
      action={action}
      onChange={() => (dirty.current = true)}
      onSubmit={(e) => {
        e.preventDefault();
        if (sending.current) return;
        sending.current = true;
        sent.current = true;
        const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        const data = new FormData(e.currentTarget, submitter);
        setBy({ name: submitter?.name || undefined, value: submitter?.value || undefined });
        start(async () => {
          try {
            await action(data);
          } catch (err) {
            const to = redirectOf(err);
            if (to === null) throw err;
            router.push(to, { scroll: false });
          }
        });
      }}
    >
      <Sending.Provider value={{ pending, ...by }}>{children}</Sending.Provider>
    </form>
  );
}

export function Copy({ value, label }: { value: string; label: string }) {
  const [state, set] = useState<"idle" | "done" | "manual">("idle");
  const code = useRef<HTMLElement>(null);
  const id = useId();
  return (
    <div className="field">
      <span className="label" id={id}>
        {label}
      </span>
      <div className="copyable">
        <code ref={code} aria-labelledby={id}>
          {value}
        </code>
        <button
          type="button"
          aria-label={`Copy ${label}`}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              set("done");
            } catch {
              // No clipboard access: select the text so the person can copy it.
              const r = document.createRange();
              r.selectNodeContents(code.current!);
              const s = getSelection();
              s?.removeAllRanges();
              s?.addRange(r);
              set("manual");
            }
            setTimeout(() => set("idle"), 2500);
          }}
        >
          <span aria-live="polite">{state === "done" ? "Copied" : state === "manual" ? "Selected" : "Copy"}</span>
        </button>
      </div>
    </div>
  );
}

/** A button that opens a dialog. The dialog's content (and any form in it) is rendered by the server. */
export function Dialog({ button, title, children, className = "btn", label }: { button: ReactNode; title: string; children: ReactNode; className?: string; label?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const close = useCallback(() => ref.current?.close(), []);
  // Its form has been answered: the answer is on the page, so the question goes away.
  useEffect(() => {
    window.addEventListener("ov:answered", close);
    return () => window.removeEventListener("ov:answered", close);
  }, [close]);
  return (
    <>
      <button type="button" className={className} aria-haspopup="dialog" aria-label={label} onClick={() => ref.current?.showModal()}>
        {button}
      </button>
      <dialog ref={ref} aria-labelledby={id} onClick={(e) => e.target === ref.current && close()}>
        <div className="dialog-body">
          <h2 id={id}>{title}</h2>
          {children}
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={close}>
              Close
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}

/** A select that goes to the chosen view at once. */
export function Pick({ label, value, options }: { label: string; value: string; options: Array<{ value: string; label: string; href: string }> }) {
  const router = useRouter();
  return (
    <select aria-label={label} value={value} style={{ width: "auto" }} onChange={(e) => router.push(options.find((o) => o.value === e.target.value)!.href, { scroll: false })}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/** Carries the screen someone asked for through sign-in, with the part after "#" that only the browser knows. */
export function ReturnField({ to }: { to: string }) {
  const [at, setAt] = useState(to);
  useEffect(() => {
    if (location.hash) setAt(`${to.split("#")[0]}${location.hash}`);
  }, [to]);
  return <input type="hidden" name="next" value={at} />;
}

/** Old one-page addresses ("/#connections") open the screen that now holds that section. */
const OLD: Record<string, string> = {
  decisions: "/attention", exceptions: "/attention?view=problems", status: "/settings/diagnostics", now: "/", connections: "/accounts", setup: "/settings/brand", previews: "/content", considered: "/opportunities", watching: "/opportunities?view=sources", activity: "/activity", results: "/results", outages: "/results#outages", learning: "/learning", costs: "/spending", models: "/accounts/ai", developers: "/settings/developers",
  controls: "/settings/controls", instructions: "/settings/direction", lists: "/settings/lists", facts: "/settings/facts", people: "/settings/people", chat: "/ask", "dead-letter": "/settings/diagnostics#dead-letter",
  // The sections of the briefing the Overview held before it became one screen.
  ...Object.fromEntries(["since", "working", "next", "strategy", "recommendations", "blocked", "needs", "team", "measured", "activities", "recent", "draft", "technical", "chart"].map((id) => [id, `/briefing#${id}`])),
};
export function OldLinks() {
  const router = useRouter();
  useEffect(() => {
    const go = () => {
      const h = location.hash.slice(1);
      const to = h.startsWith("account-") ? `/accounts?account=${encodeURIComponent(h.slice(8))}` : OLD[h];
      if (!to || to === "/") return;
      const u = new URL(to, location.origin);
      for (const k of ["notice", "error"]) {
        const v = new URLSearchParams(location.search).get(k);
        if (v) u.searchParams.set(k, v);
      }
      router.replace(`${u.pathname}${u.search}${u.hash}`);
    };
    go();
    window.addEventListener("hashchange", go);
    return () => window.removeEventListener("hashchange", go);
  }, [router]);
  return null;
}

/** Opens the <details> an address points into, so a link to something folded away shows it. */
export function OpenTarget() {
  const path = usePathname();
  useEffect(() => {
    const show = () => {
      const el = location.hash ? document.getElementById(decodeURIComponent(location.hash.slice(1))) : null;
      if (!el) return;
      for (let d: Element | null = el; d; d = d.parentElement) if (d instanceof HTMLDetailsElement) d.open = true;
      el.scrollIntoView({ block: "start" });
    };
    show();
    window.addEventListener("hashchange", show);
    return () => window.removeEventListener("hashchange", show);
  }, [path]);
  return null;
}

/** The settings menu, with the open screen marked. */
export function SubNav({ label, items }: { label: string; items: Array<{ href: string; label: string }> }) {
  const path = usePathname();
  const at = useRef<HTMLAnchorElement>(null);
  // In braces on purpose: the browser's call returns a promise, and an effect may return only its own clean-up.
  useEffect(() => {
    at.current?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [path]);
  return (
    <nav className="subnav" aria-label={label}>
      {items.map((i) => (
        <Link key={i.href} href={i.href} ref={path === i.href ? at : undefined} aria-current={path === i.href ? "page" : undefined} prefetch={false}>
          {i.label}
        </Link>
      ))}
    </nav>
  );
}

/** Choose what a pause covers: first the kind, then which one, by name where the records know the names. */
export function ScopePick({ kinds }: { kinds: Array<{ kind: string; label: string; which: string; options: Array<{ id: string; label: string }> | null; hint?: string }> }) {
  const [kind, setKind] = useState(kinds[0]!.kind);
  const k = kinds.find((x) => x.kind === kind)!;
  const id = useId();
  return (
    <div className="form-row">
      <div className="field">
        <label className="label" htmlFor={`${id}k`}>
          What to pause
        </label>
        <select id={`${id}k`} name="scopeKind" value={kind} onChange={(e) => setKind(e.target.value)}>
          {kinds.map((x) => (
            <option key={x.kind} value={x.kind}>
              {x.label}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label className="label" htmlFor={`${id}s`}>
          {k.which}
        </label>
        {k.options ? (
          <select id={`${id}s`} key={kind} name="scopeId" required>
            {k.options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        ) : (
          <input id={`${id}s`} key={kind} name="scopeId" required spellCheck={false} />
        )}
        {k.hint && <span className="hint">{k.hint}</span>}
      </div>
    </div>
  );
}
