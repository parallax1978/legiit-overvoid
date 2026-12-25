/**
 * Records like those a running installation holds, for the browser tests and for screenshots: a day of source reads,
 * buyer requests with their pages and dates, and one finished private draft. Local test data only; every address and
 * name is made up, and nothing here reaches a provider.
 */
import type { TestDb } from "../support/db";
import { EVIDENCE_RULE } from "../../src/families/evidence";

const HOUR = 3_600_000;

export async function seedDiscovery(t: TestDb): Promise<{ draft: string; opportunity: string }> {
  const q = (sql: string, params: unknown[] = []) => t.su.query(sql, params);
  const now = Date.now();
  const at = (hoursAgo: number) => new Date(now - hoursAgo * HOUR);
  await q(`insert into ov.heartbeats (name, at, detail) values ('tick', $1, '{}'), ('monitor', $1, '{}') on conflict (name) do update set at = excluded.at`, [at(0.03)]);
  const source = async (id: string, family: string, kind: string, o: { outcome: string; detail?: string; failures?: number; active?: boolean; next?: number }) =>
    q(
      `insert into ov.sources (id, family, kind, config, active, last_run_at, last_success_at, last_outcome, last_outcome_detail, consecutive_failures, next_run_at) values ($1, $2, $3, '{}', $4, $5, $6, $7, $8, $9, $10)`,
      [id, family, kind, o.active ?? true, at(0.1), o.outcome === "read" ? at(0.1) : null, o.outcome, o.detail ?? null, o.failures ?? 0, new Date(now + (o.next ?? HOUR))],
    );
  await source("seed:web", "02-research-listening", "web.search", { outcome: "read" });
  await source("seed:demand", "09-organic-social", "web.demand", { outcome: "read" });
  await source("seed:sitemap", "03-product-marketing", "legiit.sitemap", { outcome: "read" });
  await source("seed:reddit", "02-research-listening", "reddit.search", { outcome: "held", detail: "no Reddit account is granted" });
  await source("seed:podcast", "16-digital-pr", "podcast.shows", { outcome: "failed", detail: "the page answered 403", failures: 3 });
  // One read an hour or so for the last day, with what each brought.
  const found = [6, 9, 4, 12, 7, 5, 18, 3, 8, 6, 40, 4, 11, 9, 22, 6, 5, 14, 3, 8, 7, 19, 6];
  for (const [i, n] of found.entries()) {
    await q(`insert into ov.source_reads (source_id, at, outcome, items, new_items, findings, opportunities, next_run_at) values ('seed:web', $1, 'read', 30, $2, $2, $3, $4)`, [at(23 - i - 0.5), n, n > 10 ? 3 : n > 7 ? 1 : 0, at(22 - i)]);
    if (i % 2 === 0) await q(`insert into ov.source_reads (source_id, at, outcome, items, new_items, findings, opportunities, next_run_at) values ('seed:sitemap', $1, 'unchanged', 0, 0, 0, 0, $2)`, [at(23 - i - 0.2), at(22 - i)]);
  }
  const opportunity = async (key: string, o: { kind: string; need: string; quote: string; title: string; path: string; angle: string; products: string; score: number; saidDays: number; freshness: string; service: string; page: string; origin?: string; reason?: string; state?: string }) => {
    const url = `https://community.shopify.com/t/${o.path}`;
    const said = at(o.saidDays * 24).toISOString();
    const f = (
      await q(`insert into ov.findings (family, signal_ids, kind, summary, quote, url, observed_at, evidence_strength, meta) values ('09-organic-social', '{}', $1, $2, $3, $4, $5, 0.9, $6) returning id`, [
        o.kind, o.need, o.quote, url, at(3),
        { title: o.title, service: o.service, freshness: o.freshness, evidenceRule: EVIDENCE_RULE, publishedAt: said, dates: { said, opened: said, lastPost: at(26).toISOString(), lastPostBy: "somebody else", speakerLastActive: at(o.saidDays * 24 - 20).toISOString(), searchEngine: said }, speaker: { name: "Sample buyer", role: "opened the discussion" }, discussion: { board: "Ask & Offer", posts: 6, title: o.title } },
      ])
    ).rows[0].id;
    const gate = (await q(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome) values ('intake', 'opportunity', $1, 'h', 'seller-rule/5', true, 'pass') returning id`, [key])).rows[0].id;
    return (
      await q(
        `insert into ov.opportunities (family, dedupe_key, origin, objective, owner_role, angle, products, channel, state, work_kind, score_value, finding_ids, decision, intake_gate_id, next_check_at, deadline, created_at, updated_at, meta)
         values ('02-research-listening', $1, 'listening', 'buyer_acquisition', 'strategist', $2, $3, null, $4, 'original', $5, $6, $7, $8, now() + interval '1 hour', now() + interval '12 days', $9, $9, $10) returning id`,
        [key, o.angle, o.products, o.state ?? "scored", o.score, [f], { reason: o.reason ?? "not ready: no granted channel or verified destination", priorityClass: "primary" }, gate, at(3), { demand: o.freshness, saidAt: said, service: o.service, sourceUrl: url, findingKind: o.kind, servicePage: o.page, evidenceRule: EVIDENCE_RULE, serviceEvidence: `Legiit's verified category "${o.service}"` }],
      )
    ).rows[0].id as string;
  };
  await opportunity("seed:meta", { kind: "demand", need: "A pet shop wants a Meta ads specialist paid on commission", quote: "We are looking for someone who can take responsibility for our Meta advertising.", title: "Looking for a Meta ads specialist", path: "sample-meta-ads/1", angle: "Hiring a Meta ads specialist on commission", products: "{marketplace}", score: 0.61, saidDays: 2, freshness: "current", service: "facebook ads", page: "https://legiit.com/categories/internet-marketing/facebook-ads" });
  await opportunity("seed:gift", { kind: "question", need: "A new gift shop asks where its first visitors should come from", quote: "What should a small UK gift shop do first to get traffic?", title: "First traffic for a gift shop", path: "sample-gift-shop/2", angle: "First traffic sources for a UK gift shop", products: "{command_center}", score: 0.52, saidDays: 5, freshness: "current", service: "seo", page: "https://legiit.com/categories/seo" });
  const vet = await opportunity("seed:vet", { kind: "demand", need: "A merchant is vetting Shopify developers for ongoing work", quote: "I'm looking for a Shopify developer to work with on an ongoing basis.", title: "Shopify developer, ongoing", path: "sample-developer/3", angle: "Vetting a Shopify developer for ongoing work", products: "{marketplace}", score: 0.7, saidDays: 12, freshness: "older_open", service: "shopify & woocommerce", page: "https://legiit.com/categories/ecommerce/shopify-woocommerce", state: "acted" });
  const gate = (await q(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome) values ('work_order', 'work_order', 'seed:vet', 'h', 'seller-rule/5', true, 'pass') returning id`)).rows[0].id;
  const draft = (
    await q(
      `insert into ov.work_orders (opportunity_id, family, channel, kind, audience, evidence, angle, destination_url, measurement, role, next_decision_at, state, work_order_gate_id, preview, products, objective, created_at)
       values ($1, '02-research-listening', 'x', 'original', '{"intents": ["buyers_of_services"]}', '{}', 'Vetting a Shopify developer for ongoing work', 'https://legiit.com/categories/ecommerce/shopify-woocommerce', '{"metrics": ["engagements", "qualified_visits"]}', 'copywriter', now() + interval '1 day', 'preview', $2, true, '{marketplace}', 'buyer_acquisition', $3) returning id`,
      [vet, gate, at(2)],
    )
  ).rows[0].id as string;
  const asset = (await q(`insert into ov.assets (work_order_id, kind, channel) values ($1, 'post', 'x') returning id`, [draft])).rows[0].id;
  await q(`insert into ov.asset_versions (asset_id, version, content, content_hash, quality_passed, quality) values ($1, 1, $2, 'h-seed-draft', true, '{}')`, [
    asset,
    { text: "Hiring a Shopify developer? Go beyond the CV: ask about past projects, their specific role, and post-launch update plans.\n\nBrowse Shopify & WooCommerce services on Legiit: https://legiit.com/categories/ecommerce/shopify-woocommerce" },
  ]);
  return { draft, opportunity: vet };
}
