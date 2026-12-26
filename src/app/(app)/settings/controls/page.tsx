import Link from "next/link";
import { can, context, read } from "../../../_lib/data";
import { channel, words } from "../../../_lib/words";
import { pauseAction, reviewControlAction } from "../../../actions";
import { FAMILIES } from "../../../../families/all";
import { all } from "../../../../db/pool";
import { runningAds, status } from "../../../../web/dashboard/read";
import { familyName } from "../../../../web/dashboard/watching";
import { Form, ScopePick, Submit } from "../../../_ui/client";
import { At, Badge, Card, count, More, PageHead } from "../../../_ui/kit";

export const metadata = { title: "Reviews and pauses" };

const REVIEWS = {
  review_a: { title: "Review replies", what: "Every outgoing reply or requested item waits for a person: email, messages, comments, forum answers, articles someone asked for.", off: "New replies would go out without a person reading them first." },
  review_b: { title: "Review changes to published content", what: "Every change to something already published waits for a person: articles, landing pages, redirects, video titles and thumbnails.", off: "New changes to published content would go live without a person reading them first." },
  review_o: { title: "Approve before publishing", what: "Every new piece Overvoid writes waits for a person before it is published or sent: posts, articles, newsletters, return campaigns, first emails and follow-ups. Replies and changes to published content have their own reviews above.", off: "New pieces would be published on accounts you have authorized without a person reading them first. Pieces already waiting stay waiting." },
} as const;
const CHANNELS = ["x", "facebook", "instagram", "threads", "linkedin", "youtube", "tiktok", "pinterest", "forum", "bluesky", "reddit", "email", "outreach", "legiit_blog", "site"];

export default async function Controls() {
  const { s, now, zone } = await context();
  const d = await read(async (c) => ({ st: await status(c, now), ads: await runningAds(c), accounts: await all<{ id: string; display_name: string; provider: string }>(c, `select id, display_name, provider from ov.accounts order by display_name`) }));
  const operator = can(s, "operator");
  const parts = d.st.pauses.filter((p) => p.scopeKind !== "org");
  const name = (kind: string, id: string) => (kind === "channel" ? channel(id) : kind === "family" ? familyName(id) : kind === "account" ? (d.accounts.find((a) => a.id === id)?.display_name ?? id) : `${words(kind)} ${id}`);
  return (
    <>
      <PageHead title="Reviews and pauses">What waits for a person, and how to stop part or all of the work.</PageHead>
      <Card title="Reviews" id="reviews">
        <div className="stack">
          {d.st.reviewControls.map((r) => {
            const t = REVIEWS[r.control];
            return (
              <div key={r.control} className="setting-row">
                <div className="grow">
                  <p className="row">
                    <strong>{t.title}</strong> <Badge tone={r.enabled ? "good" : "warn"}>{r.enabled ? "On" : "Off"}</Badge>
                  </p>
                  <p className="small muted">{t.what}</p>
                  {r.enabled && s.isOwner && <p className="small muted">If you turn it off: {t.off}</p>}
                </div>
                {r.control === "review_o" ? (
                  <Link className="btn" href="/attention#ask-first" prefetch={false}>
                    Change it on Needs attention
                  </Link>
                ) : s.isOwner ? (
                  <Form action={reviewControlAction} className="inline-form" label={`${t.title}: turn ${r.enabled ? "off" : "on"}`} guard={false}>
                    <input type="hidden" name="control" value={r.control} />
                    <input type="hidden" name="enabled" value={r.enabled ? "false" : "true"} />
                    <Submit className={r.enabled ? "btn" : "btn btn-primary"}>Turn {r.enabled ? "off" : "on"}</Submit>
                  </Form>
                ) : null}
              </div>
            );
          })}
          <div className="setting-row">
            <div className="grow">
              <p className="row">
                <strong>Speaking pitches</strong> <Badge tone="good">Always on</Badge>
              </p>
              <p className="small muted">Any message proposing Chris as a guest or speaker waits for his approval of the exact words and people. There is no switch.</p>
            </div>
          </div>
          <div className="setting-row">
            <div className="grow">
              <p className="row">
                <strong>Ads and purchases</strong> <Badge tone="good">Always on</Badge>
              </p>
              <p className="small muted">Each one needs its own approval of the exact spend. There is no switch.</p>
            </div>
          </div>
        </div>
        <p className="small muted">Turning a review off affects new work only. Anything already waiting stays waiting. Turning it on holds every affected item not yet sent, at once.{!s.isOwner && " Only the owner can change a review."}</p>
      </Card>
      <Card title="Pause" id="pause">
        <p className="muted" id="pause-scope-note">
          A pause holds Overvoid&apos;s queued work. It does not stop approved ads already running on a platform{d.ads.length ? ` (${count(d.ads.length, "ad")} now)` : ""}: they keep spending up to their cap until their end date. {d.ads.length > 0 && <More href="/spending#running">Stop a running ad</More>}
        </p>
        <div className="setting-row">
          <div className="grow">
            <p className="row">
              <strong>Everything</strong> <Badge tone={d.st.orgPaused ? "warn" : "good"}>{d.st.orgPaused ? "Paused" : "Running"}</Badge>
            </p>
            <p className="small muted">{d.st.orgPaused ? "Nothing is searched, written or sent." : "Searching, writing and sending follow your permissions."}</p>
          </div>
          {operator && (
            <Form action={pauseAction} className="inline-form" label={d.st.orgPaused ? "Resume all work" : "Pause all work"} guard={false}>
              <input type="hidden" name="scopeKind" value="org" />
              <input type="hidden" name="scopeId" value="*" />
              <input type="hidden" name="paused" value={d.st.orgPaused ? "false" : "true"} />
              <Submit className={d.st.orgPaused ? "btn btn-primary" : "btn btn-danger"} busy="Working…">
                {d.st.orgPaused ? "Resume all work" : "Pause all work"}
              </Submit>
            </Form>
          )}
        </div>
        {parts.map((p) => (
          <div key={`${p.scopeKind}:${p.scopeId}`} className="setting-row">
            <div className="grow">
              <p className="row">
                <strong>{name(p.scopeKind, p.scopeId)}</strong> <Badge tone="warn">Paused</Badge>
              </p>
              <p className="small muted">
                {p.by ? `${p.by}, ` : ""}
                <At iso={p.changedAt} now={now} zone={zone} />
                {p.reason ? ` · ${p.reason}` : ""}
              </p>
            </div>
            {operator && (
              <Form action={pauseAction} className="inline-form" label={`Resume ${name(p.scopeKind, p.scopeId)}`} guard={false}>
                <input type="hidden" name="scopeKind" value={p.scopeKind} />
                <input type="hidden" name="scopeId" value={p.scopeId} />
                <Submit className="btn" name="paused" value="false" busy="Resuming…">
                  Resume
                </Submit>
              </Form>
            )}
          </div>
        ))}
        {operator ? (
          <>
            <h3>Pause one part</h3>
            <Form action={pauseAction} label="Pause one part">
              <ScopePick
                kinds={[
                  { kind: "channel", label: "A channel", which: "Which channel", options: CHANNELS.map((c) => ({ id: c, label: channel(c) })) },
                  ...(d.accounts.length ? [{ kind: "account", label: "An account", which: "Which account", options: d.accounts.map((a) => ({ id: a.id, label: a.display_name })) }] : []),
                  { kind: "family", label: "A kind of marketing", which: "Which kind", options: FAMILIES.map((f) => ({ id: f.id, label: f.name })) },
                  { kind: "campaign", label: "A campaign", which: "Campaign id", options: null, hint: "Shown on the campaign's work" },
                  { kind: "spend_category", label: "A kind of spending", which: "Category id", options: null, hint: "As Spending names it" },
                ]}
              />
              <label className="field">
                <span className="label">Reason (optional)</span>
                <input name="reason" maxLength={300} />
              </label>
              <Submit className="btn" name="paused" value="true" busy="Pausing…">
                Pause this
              </Submit>
            </Form>
          </>
        ) : (
          <p className="muted">Pausing needs the operator role.</p>
        )}
      </Card>
    </>
  );
}
