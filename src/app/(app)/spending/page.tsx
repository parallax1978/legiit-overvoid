import Link from "next/link";
import { can, context, read } from "../../_lib/data";
import { channel, words } from "../../_lib/words";
import { approvedLaunches, costs, purchases, runningAds, status, touches } from "../../../web/dashboard/read";
import { modelName } from "../../../web/dashboard/ai";
import { OpenTarget } from "../../_ui/client";
import { duration, money, pct } from "../../_ui/format";
import { At, Badge, Card, count, Empty, Fold, More, PageHead } from "../../_ui/kit";
import { RevokeForm, RunningAds } from "../../_ui/purchase";

export const metadata = { title: "Spending" };

type Line = Awaited<ReturnType<typeof costs>>["lines"][number];
function label(provider: string, category: string): string {
  const [head, ...rest] = provider.split(":");
  const model = modelName(rest.join(":"));
  if (head === "model") return model;
  if (head === "search") return `Web search with ${model}`;
  if (head === "chat") return `Ask Overvoid with ${model}`;
  if (head === "workflow") return "Background jobs (Vercel Workflow)";
  if (head === "render") return "Making images and videos";
  return `${channel(provider)}, ${words(category).toLowerCase()}`;
}
const LAUNCH: Record<string, string> = { eligible: "Approved, about to start", scheduled: "Approved, waiting for its start", deferred: "Approved, waiting for a check", pending_review: "Waiting for another approval", dispatching: "Starting now", submitted: "Sent to the platform, not confirmed yet", uncertain: "Outcome unknown, being checked with the platform", verified: "Started", unverified: "Could not be confirmed. Check the platform's own ads manager" };
const CAMPAIGN: Record<string, { label: string; tone: "good" | "warn" | "idle" }> = { active: { label: "Running", tone: "good" }, paused_created: { label: "Created, not started", tone: "idle" }, paused_by_system: { label: "Paused by Overvoid", tone: "warn" }, ended: { label: "Ended", tone: "idle" } };

const known = (list: Line[]) => list.reduce((n, x) => n + (x.amountMinor ?? 0), 0);
const unknown = (list: Line[]) => list.reduce((n, x) => n + x.entriesWithUnknownAmount, 0);

function Lines({ list, title }: { list: Line[]; title: string }) {
  const top = Math.max(...list.map((x) => x.amountMinor ?? 0), 0.0001);
  return (
    <ul className="hbars" aria-label={title}>
      {[...list]
        .sort((a, b) => (b.amountMinor ?? 0) - (a.amountMinor ?? 0))
        .map((x) => (
          <li key={`${x.provider}:${x.category}:${x.basis}:${x.purpose}`} className="hbar">
            <div>
              <span>
                {label(x.provider, x.category)} <span className="muted small">{x.calls ? count(x.calls, "call") : ""}</span>
              </span>
              <span className="num">
                <strong>{money(x.amountMinor, x.currency)}</strong> <span className="muted small">{x.basis === "provider_report" ? "charged" : "estimate"}</span>
              </span>
            </div>
            <div className="hbar-track">
              <div className="hbar-fill" style={{ width: `${((x.amountMinor ?? 0) / top) * 100}%` }} />
            </div>
            {x.entriesWithUnknownAmount > 0 && <span className="small muted">Plus {count(x.entriesWithUnknownAmount, "entry", "entries")} with no known price.</span>}
          </li>
        ))}
    </ul>
  );
}

/** What running Overvoid costs, apart from ads and purchases, each with who said so. */
export default async function Spending() {
  const { s, now, zone } = await context();
  const d = await read(async (c) => ({ c: await costs(c, now), t: await touches(c, now), p: await purchases(c), l: await approvedLaunches(c), ads: await runningAds(c), st: await status(c, now) }));
  const ads = d.c.lines.filter((x) => x.category === "ad_spend");
  const ops = d.c.lines.filter((x) => x.category !== "ad_spend" && x.purpose === "live");
  const checks = d.c.lines.filter((x) => x.category !== "ad_spend" && x.purpose !== "live");
  const charged = ops.filter((x) => x.basis === "provider_report");
  const ai = ops.filter((x) => /^(model|search|chat):/.test(x.provider));
  const canRevoke = can(s, "purchase_approver");
  const { t } = d;
  return (
    <div className="page">
      <OpenTarget />
      <PageHead title="Spending">The last 30 days. Everyday running costs need no approval. Every ad and purchase does.</PageHead>
      <dl className="metrics card">
        <div className="metric">
          <dt className="metric-label">Running costs</dt>
          <dd className="metric-value">{ops.length ? money(known(ops)) : "Pending"}</dd>
          <dd className="metric-sub">{ops.length ? `${money(known(charged))} charged${charged.length < ops.length ? `, ${money(known(ops) - known(charged))} estimated` : ""}${unknown(ops) ? `, plus ${unknown(ops)} with no known price` : ""}` : "The first daily report has not arrived"}</dd>
        </div>
        <div className="metric">
          <dt className="metric-label">AI, part of that</dt>
          <dd className="metric-value">{ai.length ? money(known(ai)) : "Pending"}</dd>
          <dd className="metric-sub">
            <Link href="/accounts/ai" prefetch={false}>
              Models and credit
            </Link>
          </dd>
        </div>
        <div className="metric">
          <dt className="metric-label">Ad spend</dt>
          <dd className="metric-value">{ads.length ? ads.map((x) => money(x.amountMinor, x.currency)).join(" + ") : money(0)}</dd>
          <dd className="metric-sub">{ads.length ? ads.map((x) => channel(x.provider)).join(", ") : "No ads have run"}</dd>
        </div>
        <div className="metric">
          <dt className="metric-label">Cost of each verified outcome</dt>
          <dd className="metric-value">{t.costPerVerifiedOutcome.amountMinor === null ? "—" : money(t.costPerVerifiedOutcome.amountMinor)}</dd>
          <dd className="metric-sub">{t.costPerVerifiedOutcome.amountMinor === null ? "Nothing delivered in 7 days" : "running costs, last 7 days"}</dd>
        </div>
      </dl>

      <Card id="running" title="Ads and purchases">
        <RunningAds ads={d.ads} paused={d.st.orgPaused} canRevoke={canRevoke} now={now} />
        {d.p.length + d.l.length === 0 ? (
          <p>Nothing has been bought. A proposal appears under Needs attention with its exact terms, and nothing is spent until you approve it.</p>
        ) : (
          <>
            <p className="muted small">Revoking an approval stops that purchase. A launch not yet sent is never sent, and a running campaign is paused at the platform; it shows as pausing until the platform confirms. Starting again needs a new proposal and a fresh approval.</p>
            <ul className="stack">
              {d.l.map((x) => (
                <li key={x.actionId} className="post">
                  <div className="row row-between">
                    <span className="strong">{channel(x.platform)}</span>
                    <Badge tone={x.revoked ? "idle" : "brand"}>{x.revoked ? "Approval revoked" : (LAUNCH[x.state] ?? words(x.state))}</Badge>
                  </div>
                  {x.reason && <p className="small">{x.reason}</p>}
                  <p>
                    Approved up to <strong>{money(x.approvedMaxMinor, x.currency)}</strong>, everything included
                    {x.endsAt ? (
                      <>
                        {" "}
                        · ends <At iso={x.endsAt} now={now} zone={zone} />
                      </>
                    ) : null}
                  </p>
                  {canRevoke && !x.revoked && x.state !== "unverified" && <RevokeForm launchActionId={x.actionId} label="Revoke approval" />}
                </li>
              ))}
              {d.p.map((x) => {
                const st = x.revoked && x.state === "active" ? { label: "Approval revoked, pausing", tone: "warn" as const } : (CAMPAIGN[x.state] ?? { label: words(x.state), tone: "idle" as const });
                return (
                  <li key={x.id} className="post">
                    <div className="row row-between">
                      <span className="strong">{channel(x.platform)}</span>
                      <Badge tone={st.tone}>{st.label}</Badge>
                    </div>
                    {x.reason && <p className="small">{x.reason}</p>}
                    <dl className="facts">
                      <div>
                        <dt>Spent</dt>
                        <dd>{money(x.spendMinor, x.currency)}</dd>
                        {x.spendReportedAt && (
                          <dd className="small muted">
                            as of <At iso={x.spendReportedAt} now={now} zone={zone} />
                          </dd>
                        )}
                      </div>
                      <div>
                        <dt>The platform stops at</dt>
                        <dd>{money(x.enforcedCapMinor, x.currency)}</dd>
                      </div>
                      <div>
                        <dt>Approved up to</dt>
                        <dd>{money(x.approvedMaxMinor, x.currency)}</dd>
                      </div>
                      <div>
                        <dt>Ends</dt>
                        <dd>
                          <At iso={x.endsAt} now={now} zone={zone} />
                        </dd>
                      </div>
                    </dl>
                    {canRevoke && x.launchActionId && !x.revoked && x.state === "active" && <RevokeForm launchActionId={x.launchActionId} label="Revoke approval and stop" />}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </Card>

      <Card id="costs" title="Running costs, by what was used">
        {ops.length === 0 ? <Empty title="No costs recorded yet">Providers report once a day. The first figures appear after the first report.</Empty> : <Lines list={ops} title="Running costs" />}
        <p className="muted small">Hosting and database plans are billed by Vercel and Supabase directly and are not in these figures. Amounts marked &ldquo;charged&rdquo; are what the provider reported; estimates use the recorded prices.</p>
        {checks.length > 0 && (
          <Fold summary={`One-off tests of the models: ${money(known(checks))}`}>
            <p className="muted small">Each model is tested privately before it may work, and again only when a model or its instructions change.</p>
            <Lines list={checks} title="One-off model tests" />
          </Fold>
        )}
      </Card>

      <Card id="touches" title="How much it needed people, last 7 days">
        <dl className="facts">
          <div>
            <dt>Decisions made</dt>
            <dd>{t.decisions.total}</dd>
            <dd className="small muted">
              {t.decisions.reviews} reviews, {t.decisions.speakingPitches} speaking pitches, {t.decisions.purchasesAndAds} purchases and ads, {t.decisions.other} other
            </dd>
          </div>
          <div>
            <dt>Waiting now</dt>
            <dd>{t.waitingForAPerson.waitingNow}</dd>
            <dd className="small muted">{t.waitingForAPerson.oldestWaitingSeconds !== null ? `the oldest for ${duration(t.waitingForAPerson.oldestWaitingSeconds)}` : "nothing waits"}</dd>
          </div>
          <div>
            <dt>Usual wait for a person</dt>
            <dd>{t.waitingForAPerson.medianSeconds === null ? "No decisions yet" : duration(t.waitingForAPerson.medianSeconds)}</dd>
          </div>
          <div>
            <dt>Steps by hand for each delivery</dt>
            <dd>{t.manualStepsPerDeliveredCampaign === null ? "No deliveries yet" : t.manualStepsPerDeliveredCampaign.toFixed(2)}</dd>
          </div>
          <div>
            <dt>Passed to staff</dt>
            <dd>{t.divertedToStaff}</dd>
            <dd className="small muted">support, refunds, disputes and questions about selling</dd>
          </div>
          <div>
            <dt>Problems it fixed by itself</dt>
            <dd>{t.automaticRecovery.troubled ? `${pct(t.automaticRecovery.rate)} of ${t.automaticRecovery.troubled}` : "None needed"}</dd>
          </div>
        </dl>
        {t.recurringReasons.length > 0 && <p className="small muted">Reasons that came up more than once: {t.recurringReasons.map((r) => `${words(String(r.kind)).toLowerCase()} (${r.n})`).join(", ")}.</p>}
        {t.waitingForAPerson.waitingNow > 0 && <More href="/attention">Open what is waiting</More>}
      </Card>
    </div>
  );
}
