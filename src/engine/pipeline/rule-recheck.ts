/**
 * Recheck of open work after the seller rule changed (OD-09, OD-10; D-056). Every opportunity judged by an earlier
 * version is judged again, with the existing content it rests on and the latest version of what was made from it:
 * recruiting work is retired with everything unsent, and the rest carries the current version. The directory's pages
 * are rendered and judged again as well. Nothing is deleted, and nothing already sent is touched.
 */
import type { Handler } from "../runner";
import { enqueue } from "../jobs";
import { one } from "../../db/pool";
import { SELLER_RULE_VERSION } from "../../core/policy/seller-rule";
import { outdated, recheckOpportunity, type Open } from "../content-clearance";
import { intakeGate, topicIn } from "./discover";
import { settlePages } from "./page-changes";
import type { OpportunityDraft } from "../../families/types";

const BATCH = 50;

/** The intake gate on an opportunity as it is stored. */
export const storedGate = (o: Open) =>
  intakeGate({ objective: o.objective as OpportunityDraft["objective"], products: o.products as OpportunityDraft["products"], angle: o.angle, destinationUrl: o.destination_url, audienceIntents: o.audience_intents as OpportunityDraft["audienceIntents"], topic: topicIn(o.meta) });

export const ruleRecheckHandler: Handler = async (ctx) => {
  const { now } = ctx;
  let checked = 0;
  let retired = 0;
  const leaseUntil = ctx.job.lease_until ? new Date(ctx.job.lease_until).getTime() : null;
  for (;;) {
    // Stop with a third of the lease left; the next pulse queues the rest.
    if (leaseUntil !== null && leaseUntil - ctx.deps.clock.now().getTime() < (leaseUntil - now.getTime()) / 3) break;
    const n = await ctx.tx("ov_app", async (c) => {
      const open = await outdated(c, BATCH);
      for (const o of open) if (await recheckOpportunity(c, o, storedGate, now)) retired++;
      return open.length;
    });
    checked += n;
    if (n < BATCH) break;
  }
  // The same pass brings proposals made before D-057 to one per page, without the reasons that no longer hold.
  const pages = await ctx.tx("ov_app", (c) => settlePages(c, null, now));
  await ctx.tx("ov_app", async (c) => {
    if (await one(c, `select 1 from ov.destinations limit 1`)) {
      await enqueue(c, { key: `destination_check:rule:${SELLER_RULE_VERSION}`, class: "destination_check", payload: { via: "rule_change" }, dueAt: now, fairnessKey: "destination_check" });
    }
  });
  return { kind: "done", result: { version: SELLER_RULE_VERSION, checked, retired, pages } };
};
