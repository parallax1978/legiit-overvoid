/**
 * Attribution window (attribution.window_hours, per channel). A visit through an action's own tracked link is
 * credited to that action (its asset and variant) when it starts within the recorded hours after the action's
 * delivery; a later visit keeps its campaign id but earns the action no credit. Without a record every visit through
 * the link is credited.
 */
import { describe, expect, it } from "vitest";
import { familyWorld, type FamilyWorld, HOUR } from "../families/kit";
import type { DiscoveryItem } from "../../src/providers/types";

const SEO = "https://legiit.com/categories/seo";

function session(id: string, landingUrl: string, at: Date): DiscoveryItem {
  return { externalId: id, observedAt: at.toISOString(), url: landingUrl, text: "", kind: "session", meta: { eventId: id, landingUrl, source: "ga4", engagementSeconds: 45, pageViews: 3 } } as DiscoveryItem;
}

async function collectVisits(w: FamilyWorld) {
  await w.h.su(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'visits_collect', '{}', $2)`, [`visits:attr:${w.h.clock.now().toISOString()}`, w.h.clock.now()]);
  await w.run(1);
}

async function deliveredPost(w: FamilyWorld) {
  await w.account("x-legiit", "x", ["x.posts.create"]);
  await w.account("ga-legiit", "analytics", ["ga4.sessions.read"]);
  await w.choice("posting.max_per_day", "account:x-legiit", 8);
  await w.destination({ url: SEO, product: "marketplace" });
  await w.ingest("02-research-listening", [{ kind: "question", summary: "ATTRIB Who can recommend an SEO agency for a dentist?", products: ["marketplace"], meta: { buyerIntent: "buyer" } }]);
  for (let i = 0; i < 8 && !(await w.q(`select id from ov.actions where account_id = 'x-legiit' and state = 'verified'`)).length; i++) await w.run(1);
  const [a] = await w.q(`select id, work_order_id, coalesce(submitted_at, verified_at) as delivered from ov.actions where account_id = 'x-legiit' and state = 'verified'`);
  expect(a).toBeTruthy();
  return { actionId: String(a.id), landing: `${SEO}?ov_c=${a.work_order_id}`, campaignId: String(a.work_order_id), delivered: new Date(a.delivered) };
}

describe("attribution window", () => {
  for (const recorded of [true, false]) {
    it(recorded ? "a visit inside the channel's recorded window credits the action; a later one keeps its campaign but credits nothing" : "without a recorded window every visit through the action's link is credited", async () => {
      const w = await familyWorld({ media: true });
      if (recorded) await w.choice("attribution.window_hours", "channel:x", 48);
      else await w.q(`update ov.operating_choices set superseded_at = $1 where key = 'attribution.window_hours' and superseded_at is null`, [w.h.clock.now()]);
      const post = await deliveredPost(w);
      w.pushInbound("ga4.sessions.read", session("ga4:attr:inside", post.landing, new Date(post.delivered.getTime() + 2 * HOUR * 1000)));
      await collectVisits(w);
      w.h.clock.advance(72 * HOUR);
      w.pushInbound("ga4.sessions.read", session("ga4:attr:late", post.landing, new Date(post.delivered.getTime() + 70 * HOUR * 1000)));
      await collectVisits(w);
      const visits = await w.q(`select event_id, campaign_id, action_id, qualified from ov.visits where event_id like 'ga4:attr:%' order by event_id`);
      expect(visits).toEqual([
        { event_id: "ga4:attr:inside", campaign_id: post.campaignId, action_id: post.actionId, qualified: true },
        { event_id: "ga4:attr:late", campaign_id: post.campaignId, action_id: recorded ? null : post.actionId, qualified: true },
      ]);
    });
  }
});
