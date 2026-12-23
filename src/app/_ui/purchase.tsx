import type * as read from "../../web/dashboard/read";
import type { PurchaseView } from "../../engine/pipeline/paid-terms";
import { revokePurchaseAction } from "../actions";
import { channel } from "../_lib/words";
import { Form, Submit } from "./client";
import { money, plain, when } from "./format";

type R<F extends (...a: never[]) => unknown> = Awaited<ReturnType<F>>;

const list = (xs: string[], none = "none") => (xs.length ? xs.join(", ") : none);
const share = (x: number) => `${+(x * 100).toFixed(4)}%`;
const utc = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;

function Sources({ basis }: { basis: unknown }) {
  const b = (basis ?? {}) as { scope?: string; version?: number; status?: string; sources?: Array<{ url: string; title: string; readAt: string }>; firstParty?: Array<{ metric: string; window: string; summary: string }> };
  return (
    <>
      {b.scope ? `${b.scope}, version ${b.version ?? "?"} (${b.status ?? "unknown status"})` : "no record"}
      {(b.sources ?? []).map((x) => (
        <span key={x.url}>
          {" · "}
          {x.title} ({x.url}, read {x.readAt.slice(0, 10)})
        </span>
      ))}
      {(b.firstParty ?? []).map((x) => (
        <span key={`${x.metric}:${x.window}`}>
          {" · "}
          {x.metric} over {x.window}: {x.summary}
        </span>
      ))}
    </>
  );
}

/**
 * The full fixed proposal a purchase approval binds to, exactly as the launch request will send it: shown before the
 * approve button, and named by its fingerprint in the form, so the server refuses an approval of anything else.
 */
export function PurchaseTerms({ t }: { t: PurchaseView }) {
  const x = t.targeting.expansion as Record<string, unknown>;
  const expansion = Object.entries(x).filter(([, on]) => on === true).map(([k]) => k);
  return (
    <section className="terms-block stack-sm" aria-label={`Purchase terms, version ${t.version}`}>
      <h4>Exact purchase: version {t.version}</h4>
      {t.problems.length > 0 && (
        <ul role="alert" className="notice notice-bad">
          {t.problems.map((p) => (
            <li key={p}>{p}: this purchase cannot be approved.</li>
          ))}
        </ul>
      )}
      <p className={`notice notice-${t.guaranteeNow.ok ? "good" : "bad"}`} role={t.guaranteeNow.ok ? undefined : "alert"}>
        {t.guaranteeNow.ok ? `Maximum guaranteed now: ${t.guaranteeNow.detail}.` : `Maximum not guaranteed now: ${t.guaranteeNow.detail}. An approval is recorded, but nothing launches while this holds; the reason stays shown here and under Spending.`}
      </p>
      <dl className="terms">
        <dt>Maximum total</dt>
        <dd>
          <strong>{money(t.maxTotalMinor, t.currency)}</strong> including tax and other charges billed on top of ad spend
        </dd>
        <dt>Platform-enforced cap</dt>
        <dd>{money(t.capMinor, t.currency)} of ad spend (the platform stops spending there)</dd>
        <dt>Reserve</dt>
        <dd>
          {money(t.reserveMinor, t.currency)}
          {t.charges ? ` · charges billed on top at most ${money(t.charges.maxChargesMinor, t.currency)} (${share(t.charges.share)} of ad spend)` : " · no record of charges billed on top"}
          {t.furtherReserveMinor > 0 ? ` · further reserve ${money(t.furtherReserveMinor, t.currency)}` : ""}
          {t.reserveBasis ? <span className="muted"> · {t.reserveBasis}</span> : null}
        </dd>
        <dt>Charges evidence</dt>
        <dd>{t.charges ? <Sources basis={t.charges.basis} /> : "none"}</dd>
        <dt>Currency</dt>
        <dd>{t.currency}</dd>
        <dt>Dates</dt>
        <dd>
          {utc(t.startsAt)} to {utc(t.endsAt)}
        </dd>
        <dt>Account</dt>
        <dd>
          {t.account.name ?? t.account.id} ({t.account.id}) · platform account {t.account.externalId ?? "unknown"} · {t.account.identity === "chris_personal" ? "Chris personal" : t.account.identity ?? "identity unknown"}
        </dd>
        <dt>Platform</dt>
        <dd>
          {t.platform} · {t.operation}
        </dd>
        <dt>Objective</dt>
        <dd>{t.objective ?? "—"}</dd>
        <dt>Destination</dt>
        <dd>
          <code>{t.destination ?? "none"}</code>
        </dd>
        <dt>Creative</dt>
        <dd>
          {t.creative.form ? `${t.creative.form} · ` : ""}headline: {t.creative.headline ?? "—"}
          {t.creative.text ? <blockquote className="quote">{t.creative.text}</blockquote> : null}
        </dd>
        <dt>Headlines ({t.creative.headlines.length})</dt>
        <dd>
          <ol>
            {t.creative.headlines.map((h, n) => (
              <li key={n}>{h}</li>
            ))}
          </ol>
        </dd>
        <dt>Descriptions ({t.creative.descriptions.length})</dt>
        <dd>
          <ol>
            {t.creative.descriptions.map((d, n) => (
              <li key={n}>{d}</li>
            ))}
          </ol>
        </dd>
        <dt>Targeting</dt>
        <dd>
          locations {list(t.targeting.locations)} · languages {list(t.targeting.languages, "all")}
          {t.targeting.locales.length ? ` · locales ${list(t.targeting.locales)}` : ""} · keywords {list(t.targeting.keywords)}
          {t.targeting.intents.length ? ` · intents ${list(t.targeting.intents)}` : ""} · expansion {list(expansion)}
        </dd>
        <dt>Placements</dt>
        <dd>{plain(t.placements)}</dd>
        <dt>Bidding</dt>
        <dd>
          {plain(t.bidding)} · {t.budget.shared ? "shared budget" : "own budget"} · {t.budget.portfolioBidding ? "portfolio bidding" : "no portfolio bidding"}
        </dd>
        {Object.keys(t.settings).length > 0 && (
          <>
            <dt>Account settings sent</dt>
            <dd>{plain(t.settings)}</dd>
          </>
        )}
        {Object.keys(t.otherRequest).length > 0 && (
          <>
            <dt>Other request fields</dt>
            <dd>{plain(t.otherRequest)}</dd>
          </>
        )}
        <dt>Amount basis</dt>
        <dd>{plain(t.amountBasis)}</dd>
        <dt>Version hash</dt>
        <dd>
          <code>{t.versionHash}</code>
        </dd>
      </dl>
      <p className="muted">The approval covers exactly these terms. Any change makes a new version that needs its own approval; this one can no longer launch.</p>
    </section>
  );
}

export function RevokeForm({ launchActionId, label, returnTo = "/spending" }: { launchActionId: string; label: string; returnTo?: string }) {
  return (
    <Form action={revokePurchaseAction} className="form inline-form" label={label}>
      <input type="hidden" name="returnTo" value={returnTo} />
      <input type="hidden" name="launchActionId" value={launchActionId} />
      <input name="note" placeholder="Reason (optional)" aria-label="Reason for revoking" autoComplete="off" />
      <Submit className="btn btn-danger" busy="Revoking…">
        {label}
      </Submit>
    </Form>
  );
}

/**
 * Approved ads that can still be spending. A pause never stops them (it holds Overvoid's queued work only), so this
 * says so next to the pause controls and shows how to stop each one.
 */
export function RunningAds({ ads, paused, canRevoke, now, returnTo }: { ads: R<typeof read.runningAds>; paused: boolean; canRevoke: boolean; now: Date; returnTo?: string }) {
  if (!ads.length) return <p className="muted">No approved ad is running on a platform now.</p>;
  return (
    <section className={`notice notice-${paused ? "bad" : "warn"} running-ads stack-sm`} aria-label="Approved ads still running">
      <p>
        <strong>
          {ads.length} approved ad{ads.length === 1 ? "" : "s"} can still spend{paused ? " although everything is paused" : ""}.
        </strong>{" "}
        A pause holds Overvoid&apos;s queued work. It does not stop a campaign already running on a platform, which keeps spending up to its platform cap until its end date
        {paused ? ", and Overvoid's scheduled waste and cap checks on it wait while everything is paused" : ""}. To stop one, use its stop control below.
      </p>
      <ul className="stack-sm">
        {ads.map((a) => (
          <li key={a.id ?? a.launchActionId ?? a.externalCampaignId} className="stack-sm">
            <p>
              <strong>
                {channel(a.platform)} · {a.accountName ?? a.accountId}
              </strong>
              {a.externalCampaignId ? ` · campaign ${a.externalCampaignId}` : " · launch sent, confirming"} · spent {money(a.spendMinor, a.currency)}
              {a.spendReportedAt ? ` as of ${when(a.spendReportedAt, now)}` : ""} of a platform cap of {money(a.enforcedCapMinor, a.currency)} (approved maximum {money(a.approvedMaxMinor, a.currency)} with charges)
              {a.endsAt ? ` · ends ${when(a.endsAt, now)}` : ""}
              {a.stopping ? " · stopping: approval revoked, pausing at the platform" : ""}
            </p>
            {a.stopping ? null : a.stop === "revoke" && a.launchActionId ? (
              canRevoke ? (
                <RevokeForm launchActionId={a.launchActionId} label="Revoke approval and stop" returnTo={returnTo} />
              ) : (
                <p className="small">To stop it, a purchase approver or the owner uses Revoke approval and stop.</p>
              )
            ) : (
              <p className="small">Not launched by Overvoid: stop it in the platform&apos;s own ads manager.</p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
