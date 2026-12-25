import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { can, context, frame, read as query } from "../_lib/data";
import { runningAds } from "../../web/dashboard/read";
import { pauseAction } from "../actions";
import { Dialog, Drawer, Form, MenuButton, NavLinks, Notices, OpenTarget, Submit, Updated, Zone, type NavItem } from "../_ui/client";
import { Icon, Mark } from "../_ui/icons";
import { money } from "../_ui/format";

export const dynamic = "force-dynamic";

const ROLE: Record<string, string> = { owner: "Owner", reviewer: "Reviewer", instruction_editor: "Instruction editor", purchase_approver: "Purchase approver", operator: "Operator", viewer: "Viewer" };

/** The frame around every screen: navigation, the operating state, the pause control and the account menu. */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const { s, now, zone } = await context();
  const f = await frame();
  const ads = await query((c) => runningAds(c));
  const operator = can(s, "operator");
  const groups: Array<{ label: string; items: NavItem[] }> = [
    { label: "Workspace", items: [{ href: "/", label: "Overview", icon: "overview" }, { href: "/attention", label: "Needs attention", icon: "inbox", count: f.attention }, { href: "/strategy", label: "Strategy", icon: "sparkle" }, { href: "/team", label: "Team tasks", icon: "check" }, { href: "/opportunities", label: "Opportunities", icon: "compass" }, { href: "/content", label: "Content", icon: "file" }, { href: "/activity", label: "Activity", icon: "pulse" }] },
    { label: "Performance", items: [{ href: "/results", label: "Results", icon: "bars" }, { href: "/learning", label: "Learning", icon: "bulb" }, { href: "/spending", label: "Spending", icon: "wallet" }] },
    { label: "Manage", items: [{ href: "/accounts", label: "Accounts", icon: "plug" }, { href: "/settings", label: "Settings", icon: "gear" }] },
  ];
  const role = s.isOwner ? "Owner" : s.roles.map((r) => ROLE[r] ?? r).join(", ") || "No role yet";
  const initials = s.displayName.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  const sidebar = (
    <>
      <Link className="brand" href="/" prefetch={false}>
        <Mark /> Legiit Overvoid
      </Link>
      <NavLinks groups={groups} />
      <div className="side-foot">
        <details className="account">
          <summary>
            <span className="avatar" aria-hidden="true">
              {initials}
            </span>
            <span>
              <b>{s.displayName}</b>
              {role.toLowerCase() !== s.displayName.toLowerCase() && <small>{role}</small>}
            </span>
            <Icon name="down" size={16} />
          </summary>
          <div className="account-menu">
            {s.stepUp ? <small style={{ padding: "4px 10px" }}>Second sign-in step done</small> : <a href="/auth/mfa?next=/">Do the second sign-in step</a>}
            <form action="/auth/sign-out" method="post">
              <button type="submit">Sign out</button>
            </form>
          </div>
        </details>
      </div>
    </>
  );
  const adsNote = ads.length ? (
    <p className="notice notice-warn">
      <strong>
        {ads.length} approved ad{ads.length === 1 ? "" : "s"} can keep spending.
      </strong>{" "}
      A pause does not stop ads already running on a platform. {ads.every((a) => a.enforcedCapMinor !== null && a.currency === ads[0]!.currency) && `Together they can reach ${money(ads.reduce((n, a) => n + a.enforcedCapMinor!, 0), ads[0]!.currency)}. `}
      <Link href="/spending#running" prefetch={false}>
        See them and stop one
      </Link>
    </p>
  ) : (
    <p className="muted">A pause does not stop ads already running on a platform. No approved ad is running now.</p>
  );
  return (
    <Drawer sidebar={sidebar}>
      <div className="main-wrap main">
        <header className="topbar">
          <MenuButton />
          <Link className="brand" href="/" prefetch={false}>
            Legiit Overvoid
          </Link>
          <div className="states" aria-label="Operating state">
            {[f.discovery, f.publishing].map((x) => (
              <Link key={x.label} className="state" href={x.href} title={x.why} prefetch={false}>
                <span className={`dot dot-${x.tone}`} /> {x.label}
              </Link>
            ))}
          </div>
          <div className="top-actions">
            <Updated at={now.toISOString()} />
            {operator && (
              <Dialog
                className="btn"
                title={f.paused ? "Resume everything?" : "Pause everything?"}
                button={
                  <>
                    <Icon name={f.paused ? "play" : "pause"} size={17} /> {f.paused ? "Resume" : "Pause"}
                  </>
                }
              >
                <p>
                  {f.paused
                    ? "Work continues from where it stopped. Every review and permission stays exactly as it was."
                    : "Overvoid stops searching, writing and sending at once, and holds everything it has queued. Nothing is lost, and you can resume at any time."}
                </p>
                {!f.paused && adsNote}
                <Form action={pauseAction} guard={false} label={f.paused ? "Resume everything" : "Pause everything"}>
                  <input type="hidden" name="scopeKind" value="org" />
                  <input type="hidden" name="scopeId" value="*" />
                  <input type="hidden" name="paused" value={f.paused ? "false" : "true"} />
                  <input type="hidden" name="returnTo" value="/settings/controls" />
                  {!f.paused && (
                    <label>
                      Reason (optional)
                      <input name="reason" maxLength={300} />
                    </label>
                  )}
                  <Submit className={f.paused ? "btn btn-primary" : "btn btn-danger"} busy={f.paused ? "Resuming…" : "Pausing…"}>
                    {f.paused ? "Resume everything" : "Pause everything"}
                  </Submit>
                </Form>
              </Dialog>
            )}
            <Link className="btn btn-primary" href="/ask" prefetch={false}>
              <Icon name="sparkle" size={18} /> <span>Ask Overvoid</span>
            </Link>
          </div>
        </header>
        <main id="content" className="content" tabIndex={-1}>
          <Suspense>
            <Notices />
          </Suspense>
          {f.paused && (
            <p className="notice notice-warn paused">
              <strong>Everything is paused.</strong> Nothing is searched, written or sent until you resume.{ads.length > 0 && ` ${ads.length} approved ad${ads.length === 1 ? "" : "s"} can still spend.`}{" "}
              <Link href={ads.length ? "/spending#running" : "/settings/controls"} prefetch={false}>
                {ads.length ? "See running ads" : "See controls"}
              </Link>
            </p>
          )}
          {children}
        </main>
      </div>
      <Zone zone={zone} />
      <OpenTarget />
    </Drawer>
  );
}
