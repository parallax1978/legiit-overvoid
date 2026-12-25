/**
 * A verified post from earlier work, recorded as produce.ts records one: the action's payload holds the delivered
 * text and its tracked link. Fixture rows for tests that need a delivered piece without running the whole pipeline
 * (the send-gate trigger is bypassed for this one superuser session). The account it names must already exist.
 */
import type pg from "pg";
import { trackedUrl } from "../../src/engine/pipeline/produce";

export interface DeliveredPost {
  /** The work order, which is also the value of ov_c in the tracked link. */
  wo: string;
  action: string;
  /** The link as it was published, or null for a piece without one. */
  link: string | null;
}

export async function deliveredPost(su: pg.Pool, p: { at: Date; destination: string; linked?: boolean; family?: string; account?: string; angle?: string }): Promise<DeliveredPost> {
  const c = await su.connect();
  try {
    await c.query(`set session_replication_role = replica`);
    const gate = (await c.query(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('send', 'fixture', 'fixture', 'h', 'test', true, 'pass', '[]') returning id`)).rows[0].id;
    const family = p.family ?? "09-organic-social";
    const account = p.account ?? "x-legiit";
    const variant = { link: p.linked !== false };
    const wo = (await c.query(
      `insert into ov.work_orders (family, channel, account_id, kind, audience, evidence, angle, destination_url, measurement, role, next_decision_at, state, work_order_gate_id, operation, form, action_kind, variant, meta, products, objective, evidence_class)
       values ($1, 'x', $6, 'original', '{"intents":[],"descriptors":[],"sellerOnly":false}', '{}', $7, $2, '{"metrics":["engagements","qualified_visits"],"dependsOn":[]}', 'copywriter', $3, 'closed', $4, 'x.posts.create', 'post', 'original', $5, '{}', '{marketplace}', 'buyer_acquisition', 'simulated') returning id`,
      [family, p.destination, p.at, gate, variant, account, p.angle ?? "How to brief an SEO provider"],
    )).rows[0].id as string;
    const link = p.linked === false ? null : trackedUrl(p.destination, { id: wo, channel: "x", family });
    const text = `FIXTURE post ${wo.slice(0, 8)}${link ? ` ${link}` : ""}`;
    const payload = { text, title: null, links: link ? [link] : [], ctas: [], destinations: link ? [p.destination] : [], family, campaignId: wo, variant, request: { text, link, destination: link } };
    const action = (await c.query(
      `insert into ov.actions (action_key, work_order_id, channel, operation, account_id, kind, content_hash, state, send_gate_id, verified_at, submitted_at, external_id, payload, evidence_class, created_at)
       values (gen_random_uuid()::text, $1, 'x', 'x.posts.create', $5, 'original', 'h', 'verified', $2, $3, $3, gen_random_uuid()::text, $4, 'simulated', $3) returning id`,
      [wo, gate, p.at, payload, account],
    )).rows[0].id as string;
    return { wo, action, link };
  } finally {
    await c.query(`set session_replication_role = origin`);
    c.release();
  }
}
