import { decideCampaignAction, leaveOutAction, pickCampaignAction } from "../strategy-actions";
import { Dialog, Form, Submit } from "./client";

/**
 * "Run it / Leave it out" for one campaign, wherever a campaign is shown (D-103): the Strategy page, the campaign's
 * own page and Needs attention.
 *
 * A campaign nobody decided yet gets both. One that runs, or is set to run when its pieces are written, gets the way
 * out only. Leaving out a campaign that exists cannot be undone from here, so it asks once before it does it.
 */
export function CampaignButtons({ k, returnTo, may }: { k: { key: string; state: string; decidedAt: string | null }; returnTo: string; may: boolean }) {
  if (!may) return null;
  const undecided = k.state === "ready" || (k.state === "proposed" && !k.decidedAt);
  const live = k.state === "approved" || (k.state === "proposed" && !!k.decidedAt);
  if (!undecided && !live) return null;
  const out = live ? "Stop it" : "Leave it out";
  return (
    <div className="row decide-row">
      {undecided && (
        <Form action={decideCampaignAction} className="inline-form" guard={false} label="Run this campaign">
          <input type="hidden" name="key" value={k.key} />
          <input type="hidden" name="returnTo" value={returnTo} />
          <Submit name="verdict" value="approve" busy="Saving…">
            Run it
          </Submit>
        </Form>
      )}
      <Dialog className="btn" title={live ? "Stop this campaign?" : "Leave this campaign out?"} button={out}>
        <p>Nothing more is written for it, and what has not gone out for it is set aside. Anything that already went out stays out.</p>
        <p>This cannot be undone here. To get it back later, tell Overvoid on the Strategy page to plan it again.</p>
        <Form action={decideCampaignAction} guard={false} label={out}>
          <input type="hidden" name="key" value={k.key} />
          <input type="hidden" name="returnTo" value={returnTo} />
          <Submit name="verdict" value="decline" className="btn btn-danger" busy="Saving…">
            {out}
          </Submit>
        </Form>
      </Dialog>
    </div>
  );
}

/** The same choice for a campaign a plan proposes that is not prepared yet: a switch the owner can flip back. */
export function ProposedButtons({ version, campaign, out, may }: { version: number; campaign: string; out: boolean; may: boolean }) {
  if (!may) return null;
  return (
    <Form action={leaveOutAction} className="inline-form" guard={false} label={out ? "Put this campaign back" : "Leave this campaign out"}>
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="key" value={campaign} />
      <input type="hidden" name="out" value={out ? "false" : "true"} />
      <Submit className={out ? "btn btn-primary" : "btn"} busy="Saving…">
        {out ? "Put it back" : "Leave it out"}
      </Submit>
    </Form>
  );
}

/** The week's big campaigns (D-123): one paragraph and one button each. Without a pick in 24 hours the biggest is built. */
export function PickCampaign({ list, may }: { list: Array<{ key: string; title: string; pitch: string; reachMonth: number }>; may: boolean }) {
  if (!list.length) return null;
  return (
    <section id="pick" className="stack" aria-labelledby="h-pick">
      <h2 id="h-pick">Pick this week&apos;s big campaign</h2>
      <p className="muted">Everything made this week pushes the one you pick. Without a pick in 24 hours, the biggest is built.</p>
      <div className="card">
        <ul className="divided">
          {list.map((k) => (
            <li key={k.key} className="stack-sm" id={`pick-${k.key}`}>
              <p className="strong">
                {k.title} <span className="muted">· up to {k.reachMonth.toLocaleString("en-US")} people a month</span>
              </p>
              <p>{k.pitch}</p>
              {may && (
                <Form action={pickCampaignAction} className="inline-form" guard={false} label={`Build ${k.title}`}>
                  <input type="hidden" name="key" value={k.key} />
                  <input type="hidden" name="returnTo" value="/attention" />
                  <Submit busy="Saving…">Build this one</Submit>
                </Form>
              )}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
