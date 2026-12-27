import { redirect } from "next/navigation";
import { context, integrationsNow, one, type Query } from "../../_lib/data";
import { GROUPS } from "../../../connections/integrations";
import { READY, readiness, STATUS, type IntegrationView, type Readiness } from "../../../web/dashboard/integrations";
import { IntegrationCard } from "../../_ui/integration";
import { Icon, ProviderIcon, type IconName } from "../../_ui/icons";
import { OpenTarget } from "../../_ui/client";
import { Badge, Card, count, More, PageHead, Segmented } from "../../_ui/kit";
import Link from "next/link";

export const metadata = { title: "Accounts" };

const SHOWS = ["publishing", "tracking", "all"] as const;
const PUBLISHING = ["social", "email", "outreach"];
const TRACKING = ["analytics", "search"];
const canPublish = (v: IntegrationView) => v.capabilities.some((c) => !c.read && c.state !== "unavailable");
const CAP_ICON: Record<string, IconName> = { discovery: "compass", ai: "cpu", social: "megaphone", tracking: "bars", email: "mail", outreach: "send", search: "search", alerts: "bell", ads: "target", legiit: "globe" };

/** Suggested ones first, then the rest in the order of the list; anything already begun leads. */
const byUse = (a: IntegrationView, b: IntegrationView) => rank(a) - rank(b);
const rank = (v: IntegrationView) => (v.status === "reconnect" ? 0 : !["not_connected", "developer"].includes(v.status) ? 1 : v.spec.suggested ? 2 : v.status === "developer" ? 4 : 3);

function Ready({ r }: { r: Readiness }) {
  return (
    <li className="ready">
      <span className={`tile ${r.state === "working" ? "tile-good" : r.state === "partial" || r.state === "approval" ? "tile-warn" : ""}`}>
        <Icon name={CAP_ICON[r.id] ?? "plug"} />
      </span>
      <div className="grow">
        <div className="row row-between">
          <h3>{r.title}</h3>
          <Badge tone={READY[r.state].tone}>{READY[r.state].label}</Badge>
        </div>
        <p>{r.why}</p>
        {r.state !== "working" && <p className="muted small unlocks">{r.unlocks}</p>}
        {r.state === "working" && r.actions.length > 0 && <p className="muted small unlocks">{r.unlocks}</p>}
        {r.actions.length > 0 && (
          <p className="row">
            {r.actions.map((a, n) => (
              <Link key={a.href + a.label} href={a.href} prefetch={false} className={`btn btn-sm${n === 0 && r.state !== "working" ? " btn-tint" : ""}`}>
                {a.label}
              </Link>
            ))}
          </p>
        )}
      </div>
    </li>
  );
}

/** Accounts: every integration Overvoid supports, what each needs, and what the whole can do today. */
export default async function Accounts({ searchParams }: { searchParams: Query }) {
  const q = await searchParams;
  await context();
  // Overvoid has no public pages of its own (D-113): that card shows only where one was already set up.
  const views = (await integrationsNow()).views.filter((v) => v.spec.id !== "site" || v.accounts.length > 0);
  const account = one(q.account);
  if (account) {
    const v = views.find((x) => x.accounts.some((a) => a.id === account));
    redirect(v ? `/accounts/${v.spec.id}#permissions` : "/accounts?show=all");
  }
  const connection = one(q.connection);
  if (connection) {
    const v = views.find((x) => x.connections.some((k) => k.id === connection));
    redirect(v ? `/accounts/${v.spec.id}` : "/accounts?show=all");
  }
  const wanted = one(q.show);
  const show = SHOWS.find((x) => x === wanted) ?? null;
  const tabs = <Segmented label="Show" current={show ?? "all"} items={[{ id: "publishing", label: "Publishing", href: "/accounts?show=publishing" }, { id: "tracking", label: "Tracking", href: "/accounts?show=tracking" }, { id: "all", label: "All accounts", href: "/accounts?show=all" }]} />;

  if (show === "publishing" || show === "tracking") {
    const groups = show === "publishing" ? PUBLISHING : TRACKING;
    const list = views.filter((v) => groups.includes(v.spec.group) && (show !== "publishing" || canPublish(v))).sort(byUse);
    const first = list.filter((v) => rank(v) <= 2);
    const rest = list.filter((v) => rank(v) > 2);
    return (
      <div className="page">
        <PageHead back={{ href: "/", label: "Overview" }} title={show === "publishing" ? "Connect an account" : "Set up tracking"}>
          {show === "publishing" ? "Choose what you want Overvoid to do. Connecting alone grants no permission to post." : "Choose how Overvoid can see visits to Legiit. One is enough to start."}
        </PageHead>
        {tabs}
        <ul className="int-grid">
          {first.map((v) => (
            <IntegrationCard key={v.spec.id} v={v} />
          ))}
        </ul>
        {rest.length > 0 && (
          <>
            <h2>More choices</h2>
            <ul className="int-grid">
              {rest.map((v) => (
                <IntegrationCard key={v.spec.id} v={v} />
              ))}
            </ul>
          </>
        )}
        <p>
          <More href="/accounts?show=all">View all supported providers</More>
        </p>
      </div>
    );
  }

  const ready = readiness(views);
  const tally = [
    { label: "Working", n: views.filter((v) => v.status === "active").length, dot: "good" },
    { label: "Partly working", n: views.filter((v) => v.status === "limited" || v.status === "reconnect").length, dot: "warn" },
    { label: "Waiting for you", n: views.filter((v) => ["connected", "awaiting_authorization", "setup_required"].includes(v.status)).length, dot: "brand" },
    { label: "Waiting for others", n: views.filter((v) => ["provider_approval", "developer"].includes(v.status)).length, dot: "idle" },
    { label: "Not connected", n: views.filter((v) => v.status === "not_connected").length, dot: "idle" },
  ];
  const fix = views.filter((v) => v.status === "reconnect" || (v.status === "limited" && v.error));
  return (
    <div className="page">
      <OpenTarget />
      <PageHead title="Accounts">Connect what you want Overvoid to work with. Connecting alone grants no permission to act, and nothing here is required for discovery to keep running.</PageHead>
      {tabs}
      <section className="card metrics metrics-5" aria-label="Integrations at a glance">
        {tally.map((t) => (
          <div className="metric" key={t.label}>
            <span className="metric-label">
              <span className={`dot dot-${t.dot}`} /> {t.label}
            </span>
            <span className="metric-value" style={{ display: "block" }}>
              {t.n}
            </span>
          </div>
        ))}
      </section>
      {fix.length > 0 && (
        <section aria-labelledby="h-fix" className="stack">
          <h2 id="h-fix">Needs fixing</h2>
          <ul className="int-grid">
            {fix.map((v) => (
              <IntegrationCard key={v.spec.id} v={v} />
            ))}
          </ul>
        </section>
      )}
      <Card title="What Overvoid can do today" id="readiness" pad={false}>
        <ul className="ready-list">
          {ready.map((r) => (
            <Ready key={r.id} r={r} />
          ))}
        </ul>
      </Card>
      <nav className="chips" aria-label="Jump to a kind of integration">
        {GROUPS.map((g) => (
          <a key={g.id} href={`#group-${g.id}`}>
            {g.title}
          </a>
        ))}
      </nav>
      {GROUPS.map((g) => {
        const list = views.filter((v) => v.spec.group === g.id && !fix.includes(v)).sort(byUse);
        if (!list.length) return null;
        const on = list.filter((v) => v.status === "active").length;
        // A group opens by itself when something in it is in use or half done; the others show what they hold in one row.
        const open = g.id === "social" || list.some((v) => !v.spec.builtIn && !["not_connected", "developer"].includes(v.status));
        return (
          <details key={g.id} id={`group-${g.id}`} className="int-group" open={open || undefined}>
            <summary>
              <span className="grow">
                <h2>{g.title}</h2>
                <span className="muted">{g.what}</span>
              </span>
              <span className="group-icons" aria-hidden="true">
                {list.map((v) => (
                  <ProviderIcon key={v.spec.id} id={v.spec.id} size={30} />
                ))}
              </span>
              <span className="muted small group-count">
                {count(list.length, "integration")}
                {on > 0 && ` · ${on} working`}
              </span>
            </summary>
            <ul className="int-grid">
              {list.map((v) => (
                <IntegrationCard key={v.spec.id} v={v} />
              ))}
            </ul>
          </details>
        );
      })}
      <p className="muted small">
        {STATUS.not_connected.label} is not a fault: connect only what you use. Every key and secret is stored encrypted, checked with the provider first, and never shown again.
      </p>
    </div>
  );
}
