/**
 * What cannot go ahead, grouped by the one thing each group waits for.
 *
 * Selection (src/engine/pipeline/select.ts) holds an opportunity when the family's own plan for it comes back empty
 * or the page it would link to is not verified, and records one sentence for all of those cases. This read model
 * finds the actual cause the same way selection does, by running the family's plan, and then runs it again with what
 * is missing pretended in (a permission on a connected account, an account that is not connected yet, a read of the
 * live page, a healthy page). Whatever makes the plan work is exactly what the piece waits for.
 *
 * Selection records the same answer on the opportunity when it holds one (decision.needs: the write operations that
 * would have to be allowed, and whether a verified page is missing). Where that record exists it is what the piece is
 * grouped by; a piece selection has not read since, or holds for another reason, is worked out here the same way.
 *
 * Two kinds of held work are not blockers and are counted apart: a piece kept as evidence on purpose (one person's
 * request somewhere Overvoid cannot answer), and a piece of a campaign that waits for a person's decision.
 *
 * Nothing is written and nothing is released here. When a dependency is resolved the pipeline re-reads every held
 * opportunity itself and checks its relevance, quality and permissions again before anything is made from it.
 */
import type pg from "pg";
import { all, one } from "../../db/pool";
import { priorityClass, type PriorityClass, type PriorityRecord } from "../../core/priority";
import type { Product } from "../../core/types";
import { familyContext } from "../../engine/pipeline/context";
import { WRITE_OPS } from "../../families/kit";
import { familyById } from "../../families/registry";
import type { FamilyContext, GrantedOperation, LiveState, OpportunityRow, WorkOrderDraft } from "../../families/types";
import { ADAPTERS } from "../../providers/registry";
import type { IntegrationView } from "./integrations";
import { operationName } from "./operations";
import { familyName } from "./watching";

/**
 * Integrations Overvoid never recommends connecting or allowing. The owner has no Bluesky account, does not want
 * Overvoid to have public pages of its own ("site", 2026-12-27, D-113), and asked that
 * Meta's networks (Facebook, Instagram, Threads and Meta Ads) not be touched (Chris, 2026-12-25). An account of one
 * of them that is already connected keeps working exactly as it does; it is only never put forward as the next step.
 */
export const NEVER_RECOMMENDED: ReadonlySet<string> = new Set(["bluesky", "facebook", "threads", "metaads", "site"]);

export type BlockerKind = "developer" | "permission" | "connection" | "provider" | "check" | "page" | "parked" | "unavailable" | "other";
export type Resolver = "owner" | "developer" | "overvoid" | "provider" | "nobody";

export interface BlockedPiece {
  id: string;
  family: string;
  familyName: string;
  /** What the piece is, in a few words ("post for X", "improvement to a published article"). */
  noun: string;
  title: string;
  url: string | null;
  products: string[];
  priority: PriorityClass;
  /** The score selection recorded for it; null when it has never been scored (unknown, never zero). */
  score: number | null;
  since: string;
  href: string;
  /** The sentence selection recorded when it held the piece, kept for the technical details. */
  recorded: string | null;
  /** A private draft of it already exists (it can never be sent). */
  drafted: boolean;
  /** A second thing it will need after this one. */
  also: string | null;
}

export interface BlockerGroup {
  /** Stable across reads: the dependency, never a row id. */
  key: string;
  kind: BlockerKind;
  /** The integration that resolves it, where one does. */
  integration: string | null;
  integrationTitle: string | null;
  operation: string | null;
  /** Whose account it concerns: Legiit's, or the owner's own (only the owner can change those). */
  identity: "legiit" | "chris_personal";
  title: string;
  /** The seven parts, in the owner's order. */
  wants: string;
  missing: string;
  why: string;
  who: { resolver: Resolver; text: string };
  how: string[];
  unlocks: string;
  meanwhile: string;
  action: { label: string; href: string } | null;
  more: Array<{ label: string; href: string }>;
  /** What waits, counted by what each piece is ("34 posts for X"). */
  what: string;
  /** Other integrations that could carry the same pieces, by title. */
  alternatives: string[];
  count: number;
  drafted: number;
  pieces: BlockedPiece[];
  /** What the ranking rests on. */
  value: number;
  valueBasis: string;
}

export interface Blockers {
  /** Most valuable to resolve first. */
  groups: BlockerGroup[];
  /** Pieces that wait for something a person or a provider has to do. */
  blocked: number;
  /** Pieces that can go ahead and wait only for their turn (a posting slot, a cooldown, something more urgent). */
  queued: number;
  /** Pieces that wait for something Overvoid reads or checks itself. */
  reading: number;
  /** Pieces kept as evidence on purpose: one person's request where Overvoid cannot answer. Nothing to resolve. */
  kept: number;
  /**
   * Campaigns no person has approved yet, with the pieces written for each as private drafts. `ready` once the plan is
   * written and the campaign waits for a person's decision; until then it is still being planned.
   */
  proposed: Array<{ id: string; key: string; title: string; pieces: number; ready: boolean }>;
  /** Every open opportunity read. */
  open: number;
  basis: string;
}

type Row = OpportunityRow & { state: string; score_value: string | number | null; decision: Record<string, unknown> | null; created_at: Date };
type Candidate = { operation: string; channel: string; accountId: string; identity: "legiit" | "chris_personal"; kind: string };

const WRITE_SPECS = ADAPTERS.flatMap((a) => a.operations.filter((o) => !o.isRead && WRITE_OPS[o.id]).map((o) => ({ id: o.id, provider: o.provider, channel: o.channel })));
const PRETEND = "pretend:";
const PRETEND_PAGE = "https://pretend.invalid/";

/** What selection recorded the piece waits for, where it has. */
function needsOf(o: Row): { operations: Array<{ channel: string; operation: string; kind: string }>; destination: boolean } | null {
  const x = o.decision?.needs as { operations?: unknown; destination?: unknown } | undefined;
  if (!x || !Array.isArray(x.operations)) return null;
  const operations = (x.operations as Array<Record<string, unknown>>).filter((k) => !!k && typeof k.operation === "string" && typeof k.channel === "string").map((k) => ({ channel: String(k.channel), operation: String(k.operation), kind: typeof k.kind === "string" ? k.kind : String(o.work_kind) }));
  return { operations, destination: x.destination === true };
}
/** A piece the campaign planner created (src/families/campaign-forms.ts): it names its campaign and its form. */
const campaignOf = (o: Row): string | null => (o.meta?.campaignAsset === true && typeof o.meta.campaignId === "string" && typeof o.meta.form === "string" ? o.meta.campaignId : null);

/** How close an integration is to carrying a piece: the smaller, the less a person has to do. */
function nearness(v: IntegrationView, operation: string, identity: string): { rank: number; kind: BlockerKind } {
  const cap = v.capabilities.find((c) => c.id === operation);
  const mine = v.accounts.filter((a) => a.identity === identity);
  if (v.spec.unavailable) return { rank: 90, kind: "unavailable" };
  if (cap?.state === "unavailable") return v.status === "developer" ? { rank: 80, kind: "developer" } : { rank: 90, kind: "unavailable" };
  if (v.status === "developer") return { rank: 80, kind: "developer" };
  if (v.status === "provider_approval") return { rank: 70, kind: "provider" };
  if (mine.length && mine.some((a) => a.grant?.operations.includes(operation))) return { rank: 10, kind: "check" };
  if (mine.length && v.status !== "reconnect") return { rank: 20, kind: "permission" };
  if (v.status === "connected" || v.status === "active" || v.status === "limited") return { rank: 30, kind: "connection" };
  if (v.status === "awaiting_authorization" || v.status === "reconnect") return { rank: 40, kind: "connection" };
  if (v.status === "setup_required") return { rank: 50, kind: "connection" };
  return { rank: 60, kind: "connection" };
}

const safePlan = (o: Row, ctx: FamilyContext): WorkOrderDraft[] => {
  try {
    return familyById(o.family)?.plan(ctx, o) ?? [];
  } catch {
    return [];
  }
};

const lower = (s: string) => s.replace(/^./, (c) => c.toLowerCase());
const n = (count: number, one_: string, many = `${one_}s`) => `${count.toLocaleString("en-US")} ${count === 1 ? one_ : many}`;
const list = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

const NOUNS: Record<string, [string, string]> = {
  "x.posts.create": ["post for X", "posts for X"],
  "x.posts.reply": ["reply on X", "replies on X"],
  "linkedin.org.posts.create": ["LinkedIn post", "LinkedIn posts"],
  "linkedin.org.comments.reply": ["reply on LinkedIn", "replies on LinkedIn"],
  "discourse.topics.create": ["forum topic", "forum topics"],
  "discourse.posts.reply": ["forum reply", "forum replies"],
  "blog.posts.create": ["new blog article", "new blog articles"],
  "blog.posts.update": ["improvement to a published article", "improvements to published articles"],
  "youtube.videos.insert": ["video", "videos"],
  "youtube.videos.update": ["change to a published video", "changes to published videos"],
  "youtube.comments.reply": ["reply to a YouTube comment", "replies to YouTube comments"],
  "tiktok.video.publish": ["TikTok video", "TikTok videos"],
  "pinterest.pins.create": ["Pin", "Pins"],
  "site.pages.publish": ["marketing page", "marketing pages"],
  "site.pages.update": ["change to a marketing page", "changes to marketing pages"],
  "site.redirects.set": ["redirect", "redirects"],
  "push.campaigns.send": ["push message", "push messages"],
  "placements.create": ["on-site message", "on-site messages"],
  "googleads.campaigns.create": ["Google Ads proposal", "Google Ads proposals"],
};
const KIND_NOUNS: Record<string, [string, string]> = {
  original: ["original piece", "original pieces"], modify_published: ["change to published content", "changes to published content"], reply: ["reply", "replies"], cold_outreach: ["first email", "first emails"],
  follow_up: ["follow-up email", "follow-up emails"], newsletter: ["newsletter", "newsletters"], return_campaign: ["return campaign", "return campaigns"], requested_item: ["requested item", "requested items"], paid_launch: ["ad proposal", "ad proposals"],
};
const nounOf = (operation: string | null, kind: string): [string, string] =>
  (operation && !/^(gmail|getresponse|activecampaign)\./.test(operation) ? NOUNS[operation] : undefined) ?? KIND_NOUNS[kind] ?? ["piece", "pieces"];

const ABILITY: Record<string, string> = {
  "x.posts.create": "publish posts on X",
  "x.posts.reply": "reply on X",
  "linkedin.org.posts.create": "publish posts on LinkedIn",
  "linkedin.org.comments.reply": "reply to comments on LinkedIn",
  "discourse.topics.create": "start topics on the Legiit forum",
  "discourse.posts.reply": "reply on the Legiit forum",
  "blog.posts.create": "publish new articles on the Legiit blog",
  "blog.posts.update": "change published articles on the Legiit blog",
  "youtube.videos.insert": "upload videos to YouTube",
  "youtube.videos.update": "change published YouTube videos",
  "youtube.comments.reply": "reply to YouTube comments",
  "tiktok.video.publish": "publish videos on TikTok",
  "pinterest.pins.create": "publish Pins on Pinterest",
  "getresponse.newsletters.send": "send newsletters through GetResponse",
  "activecampaign.campaigns.send": "send newsletters through ActiveCampaign",
  "push.campaigns.send": "send push messages",
  "placements.create": "show messages on Legiit.com",
  "googleads.campaigns.create": "prepare Google Ads campaigns for your approval",
  "site.pages.publish": "publish pages on Overvoid's marketing site",
  "site.pages.update": "change pages on Overvoid's marketing site",
  "site.redirects.set": "set redirects on Overvoid's marketing site",
};
const abilityOf = (operation: string, kinds: ReadonlySet<string>, integrationTitle: string): string =>
  operation === "gmail.messages.send" ? (kinds.has("cold_outreach") ? "send first emails" : "send emails from a mailbox") : (ABILITY[operation] ?? `${lower(operationName(operation))} (${integrationTitle})`);

/** What still stands between a resolved dependency and anything going out, from the review controls as they are. */
function afterwards(kinds: ReadonlySet<string>, reviews: ReadonlyMap<string, boolean>): string {
  const parts: string[] = [];
  if (kinds.has("modify_published") && reviews.get("review_b")) parts.push("a person approves the exact before and after of every change to something published");
  if ((kinds.has("reply") || kinds.has("requested_item")) && reviews.get("review_a")) parts.push("a person approves every reply before it is sent");
  if ((kinds.has("original") || kinds.has("newsletter") || kinds.has("return_campaign") || kinds.has("cold_outreach")) && reviews.get("review_o")) parts.push("a person approves every piece before it is published or sent");
  if (kinds.has("paid_launch")) parts.push("every ad needs its own approval of the exact spend");
  return `Nothing is released by the change itself: Overvoid checks each waiting piece again for relevance, quality and permission${parts.length ? `, and ${list(parts)}` : ""}.`;
}

const pieceTitle = (o: Row): string => {
  const t = String(o.angle ?? "").replace(/\s+/g, " ").trim();
  return t.length > 160 ? `${t.slice(0, 157)}…` : t;
};

export async function blockers(c: pg.PoolClient, now: Date, views: IntegrationView[]): Promise<Blockers> {
  const rows = await all<Row>(
    c,
    `select id, family, origin, finding_ids, products, objective, audience_intents, angle, work_kind, channel, account_id, destination_url, mention_target, locale, deadline, meta, evidence_class,
            state, score_value, decision, created_at
       from ov.opportunities where state in ('detected', 'scored') order by created_at limit 5000`,
  );
  const priorities = ((await one(c, `select record from ov.priorities order by version desc limit 1`))?.record ?? null) as PriorityRecord | null;
  const reviews = new Map((await all<{ control: string; enabled: boolean }>(c, `select control, enabled from ov.review_controls`)).map((r) => [r.control, r.enabled] as const));
  const accounts = await all<{ id: string; identity: "legiit" | "chris_personal"; channel: string; provider: string }>(c, `select id, identity, channel, provider from ov.accounts order by id`);
  const previews = new Set((rows.length ? await all<{ opportunity_id: string }>(c, `select distinct opportunity_id from ov.work_orders where state = 'preview' and opportunity_id = any($1::uuid[])`, [rows.map((r) => r.id)]) : []).map((r) => String(r.opportunity_id)));
  const pages = new Map((await all<{ url: string; status: string; failure: string | null; product: string | null }>(c, `select url, status, failure, product from ov.destinations`)).map((d) => [d.url, d] as const));
  const campaignIds = [...new Set(rows.map(campaignOf).filter((x): x is string => !!x))];
  const campaigns = new Map((campaignIds.length ? await all<{ id: string; key: string; title: string; state: string }>(c, `select id, key, title, state from ov.campaigns where id = any($1::uuid[])`, [campaignIds]) : []).map((r) => [String(r.id), r] as const));
  const liveUrls = rows.filter((o) => o.work_kind === "modify_published" && o.meta?.liveUrl).map((o) => String(o.meta.liveUrl));
  const real = await familyContext(c, now, liveUrls);
  const healthy = new Set(real.destinations.map((d) => d.url));

  // Everything a person could still provide, pretended in. Real accounts come first, so a piece that a connected
  // account could carry names that account; then one imagined account per integration, nearest first.
  const viewOf = (operation: string) => views.find((v) => v.capabilities.some((k) => k.id === operation)) ?? null;
  const order = (operation: string, identity: string) => {
    const v = viewOf(operation);
    return v ? nearness(v, operation, identity).rank + (NEVER_RECOMMENDED.has(v.spec.id) ? 1000 : 0) : 2000;
  };
  const pretendGrants: GrantedOperation[] = [
    ...accounts.flatMap((a) => WRITE_SPECS.filter((s) => s.provider === a.provider && s.channel === a.channel).map((s) => ({ accountId: a.id, identity: a.identity, channel: s.channel, operation: s.id, status: "pretend" }))),
    ...(["legiit", "chris_personal"] as const).flatMap((identity) =>
      [...WRITE_SPECS].sort((x, y) => order(x.id, identity) - order(y.id, identity)).map((s) => ({ accountId: `${PRETEND}${s.provider}:${identity}`, identity, channel: s.channel, operation: s.id, status: "pretend" })),
    ),
  ];
  const identityOf = (accountId: string): Candidate["identity"] => accounts.find((a) => a.id === accountId)?.identity ?? (accountId.endsWith(":chris_personal") ? "chris_personal" : "legiit");
  const pretendLive = new Map<string, LiveState>(real.live ?? []);
  for (const u of liveUrls) if (!pretendLive.has(u)) pretendLive.set(u, { stateHash: "pretend", before: {}, observedAt: now.toISOString() });
  const pretendPages = (o: Row): FamilyContext["destinations"] => {
    const awaiting = !o.destination_url && Array.isArray(o.meta?.awaitingDestination) ? (o.meta.awaitingDestination as string[]) : [];
    const exact = typeof o.meta?.exactDestination === "string" ? o.meta.exactDestination : null;
    const out: FamilyContext["destinations"] = [];
    if (awaiting.length) out.push(...(exact ? [{ url: exact, product: awaiting[0] ?? null, group: "legiit_com", status: "healthy", destinationClass: "buyer", title: null }] : awaiting.map((p) => ({ url: `${PRETEND_PAGE}${p}`, product: p, group: "legiit_com", status: "healthy", destinationClass: "buyer", title: null }))));
    if (o.destination_url && !healthy.has(o.destination_url)) out.push({ url: o.destination_url, product: o.products?.[0] ?? null, group: "legiit_com", status: "healthy", destinationClass: "buyer", title: null });
    return out;
  };

  const scores = rows.map((o) => (o.score_value === null || o.score_value === undefined ? null : Number(o.score_value))).filter((x): x is number => x !== null && Number.isFinite(x));
  const meanScore = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
  const classOf = (o: Row): PriorityClass => (priorities ? priorityClass(priorities, (o.products ?? []) as Product[]) : "eligible");
  const worth = (o: Row): number => (priorities?.weights[classOf(o)] ?? 1) * (o.score_value === null || o.score_value === undefined ? (meanScore ?? 1) : Number(o.score_value));

  type Found = { o: Row; cause: "page" | "resolver" | "other"; candidates: Candidate[]; pageUrl: string | null; pageProduct: string | null; also: string | null };
  const found: Found[] = [];
  let queued = 0;
  let reading = 0;
  let kept = 0;
  const proposed = new Map<string, { id: string; key: string; title: string; pieces: number; ready: boolean }>();
  for (const o of rows) {
    // A campaign is a proposal until a person approves it: its pieces are written as private drafts and wait for that
    // decision, whatever accounts exist. A declined or closed campaign's pieces are set aside on selection's next run.
    const campaignId = campaignOf(o);
    if (campaignId) {
      const camp = campaigns.get(campaignId);
      if (!camp || camp.state === "declined" || camp.state === "closed") continue;
      if (camp.state !== "approved") {
        proposed.set(camp.id, { id: String(camp.id), key: camp.key, title: camp.title, pieces: (proposed.get(camp.id)?.pieces ?? 0) + 1, ready: camp.state === "ready" });
        continue;
      }
    }
    const plan = safePlan(o, real);
    const unverified = [o.destination_url, ...plan.map((d) => d.destinationUrl)].find((u) => !!u && !healthy.has(u)) ?? null;
    if (plan.length && !unverified) {
      queued++;
      continue;
    }
    const extra = pretendPages(o);
    const awaiting = !o.destination_url && Array.isArray(o.meta?.awaitingDestination) ? (o.meta.awaitingDestination as string[]) : [];
    const pageUrl = unverified ?? (typeof o.meta?.exactDestination === "string" && awaiting.length ? o.meta.exactDestination : null);
    const pageProduct = awaiting[0] ?? (unverified ? (pages.get(unverified)?.product ?? o.products?.[0] ?? null) : null);
    if (plan.length) {
      found.push({ o, cause: "page", candidates: [], pageUrl, pageProduct, also: null });
      continue;
    }
    // Kept on purpose: one person's request somewhere Overvoid cannot answer is evidence, never a post about them.
    if (typeof o.decision?.reason === "string" && o.decision.reason.startsWith("kept as evidence")) {
      kept++;
      continue;
    }
    // What selection recorded it waits for: the permissions that would let the family plan it, and the page.
    const needs = needsOf(o);
    if (needs?.operations.length) {
      const identity: Candidate["identity"] = o.account_id ? identityOf(o.account_id) : o.meta?.identity === "chris_personal" ? "chris_personal" : "legiit";
      const candidates = needs.operations.map((k) => ({ operation: k.operation, channel: k.channel, accountId: o.account_id ?? "", identity, kind: k.kind }));
      found.push({ o, cause: "resolver", candidates, pageUrl, pageProduct, also: extra.length ? "The page it links to also has to pass its check." : null });
      continue;
    }
    if (needs?.destination && extra.length) {
      found.push({ o, cause: "page", candidates: [], pageUrl, pageProduct, also: null });
      continue;
    }
    // With the accounts as they are: does only a page, or only Overvoid's own read of the live page, stand in the way?
    if (safePlan(o, { ...real, live: pretendLive, destinations: [...real.destinations, ...extra] }).length) {
      if (extra.length) found.push({ o, cause: "page", candidates: [], pageUrl, pageProduct, also: null });
      else reading++;
      continue;
    }
    const sim = safePlan(o, { ...real, granted: pretendGrants, poorFit: [], live: pretendLive, destinations: [...real.destinations, ...extra] });
    const candidates = [...new Map(sim.map((d) => [d.operation, { operation: d.operation, channel: d.channel, accountId: d.accountId ?? "", identity: identityOf(d.accountId ?? ""), kind: d.actionKind }] as const)).values()];
    found.push({ o, cause: candidates.length ? "resolver" : "other", candidates, pageUrl, pageProduct, also: candidates.length && extra.length ? "The page it links to also has to pass its check." : null });
  }

  // Which integration resolves each piece: the nearest one that may be recommended; between equally near ones, the
  // one that could carry the most value across everything that waits.
  const potential = new Map<string, number>();
  for (const f of found) for (const id of new Set(f.candidates.map((k) => viewOf(k.operation)?.spec.id).filter((x): x is string => !!x))) potential.set(id, (potential.get(id) ?? 0) + worth(f.o));
  type Bucket = { key: string; kind: BlockerKind; view: IntegrationView | null; operation: string | null; identity: Candidate["identity"]; items: Array<{ f: Found; candidate: Candidate | null }>; alternatives: Set<string>; page: { product: string | null } | null };
  const buckets = new Map<string, Bucket>();
  const put = (key: string, init: Omit<Bucket, "key" | "items" | "alternatives">, f: Found, candidate: Candidate | null, alternatives: string[] = []) => {
    const b = buckets.get(key) ?? { key, ...init, items: [], alternatives: new Set<string>() };
    b.items.push({ f, candidate });
    for (const a of alternatives) b.alternatives.add(a);
    buckets.set(key, b);
  };
  for (const f of found) {
    if (f.cause === "page") {
      put(`page:${f.pageProduct ?? "unknown"}`, { kind: "page", view: null, operation: null, identity: "legiit", page: { product: f.pageProduct } }, f, null);
      continue;
    }
    const ranked = f.candidates
      .map((k) => ({ k, v: viewOf(k.operation) }))
      .filter((x): x is { k: Candidate; v: IntegrationView } => !!x.v)
      .map((x) => ({ ...x, near: nearness(x.v, x.k.operation, x.k.identity), parked: NEVER_RECOMMENDED.has(x.v.spec.id) }))
      .sort((a, b) => Number(a.parked) - Number(b.parked) || a.near.rank - b.near.rank || (potential.get(b.v.spec.id) ?? 0) - (potential.get(a.v.spec.id) ?? 0) || views.indexOf(a.v) - views.indexOf(b.v));
    const best = ranked[0];
    if (!best) {
      put("other", { kind: "other", view: null, operation: null, identity: "legiit", page: null }, f, null);
      continue;
    }
    if (best.parked) {
      put("parked", { kind: "parked", view: null, operation: null, identity: best.k.identity, page: null }, f, best.k, ranked.map((x) => x.v.spec.title));
      continue;
    }
    const others = ranked.filter((x) => x.v !== best.v && !x.parked && x.near.kind !== "unavailable").map((x) => x.v.spec.title);
    const whole = best.near.kind === "developer" || best.near.kind === "unavailable" || best.near.kind === "provider";
    const key = whole ? `integration:${best.v.spec.id}${best.near.kind === "developer" ? "" : `:${best.near.kind}`}` : `integration:${best.v.spec.id}:${best.k.operation}${best.k.identity === "chris_personal" ? ":chris" : ""}`;
    put(key, { kind: best.near.kind, view: best.v, operation: whole ? null : best.k.operation, identity: best.k.identity, page: null }, f, best.k, others);
  }

  const groups: BlockerGroup[] = [...buckets.values()].map((b) => {
    const items = [...b.items].sort((x, y) => worth(y.f.o) - worth(x.f.o) || new Date(x.f.o.created_at).getTime() - new Date(y.f.o.created_at).getTime());
    const kinds = new Set(items.map((x) => x.candidate?.kind ?? String(x.f.o.work_kind)));
    const pieces: BlockedPiece[] = items.map(({ f, candidate }) => ({
      id: f.o.id,
      family: f.o.family,
      familyName: familyName(f.o.family),
      noun: nounOf(candidate?.operation ?? null, candidate?.kind ?? String(f.o.work_kind))[0],
      title: pieceTitle(f.o),
      url: (f.o.meta?.liveUrl as string | undefined) ?? f.pageUrl ?? f.o.destination_url ?? null,
      products: f.o.products ?? [],
      priority: classOf(f.o),
      score: f.o.score_value === null || f.o.score_value === undefined ? null : Number(f.o.score_value),
      since: new Date(f.o.created_at).toISOString(),
      href: `/opportunities/${f.o.id}`,
      recorded: typeof f.o.decision?.reason === "string" ? f.o.decision.reason : null,
      drafted: previews.has(f.o.id),
      also: f.also,
    }));
    const count = pieces.length;
    const drafted = pieces.filter((p) => p.drafted).length;
    // What waits, counted by what each piece is: "34 posts for X", "250 improvements to published articles and 3 new blog articles".
    const byNoun = new Map<string, { one: string; many: string; count: number }>();
    for (const { candidate, f } of items) {
      const [one_, many] = nounOf(candidate?.operation ?? null, candidate?.kind ?? String(f.o.work_kind));
      byNoun.set(one_, { one: one_, many, count: (byNoun.get(one_)?.count ?? 0) + 1 });
    }
    const what = list([...byNoun.values()].sort((x, y) => y.count - x.count).map((x) => n(x.count, x.one, x.many)));
    const value = items.reduce((sum, x) => sum + worth(x.f.o), 0);
    const unscored = pieces.filter((p) => p.score === null).length;
    const primary = pieces.filter((p) => p.priority === "primary").length;
    const valueBasis = `${n(count, "piece")} waiting${primary ? `, ${primary.toLocaleString("en-US")} for the Marketplace or Command Center` : ""}. Each counts by the score Overvoid recorded for it and by your product priorities${unscored ? `; ${n(unscored, "piece")} not scored yet ${unscored === 1 ? "counts" : "count"} at the average score` : ""}.`;
    const meanwhileDrafts = drafted ? ` ${n(drafted, "private draft")} ${drafted === 1 ? "is" : "are"} already written and can never be sent.` : "";
    const base = { key: b.key, kind: b.kind, integration: b.view?.spec.id ?? null, integrationTitle: b.view?.spec.title ?? null, operation: b.operation, identity: b.identity, what, count, drafted, pieces, value, valueBasis, alternatives: [...b.alternatives].filter((t) => t !== b.view?.spec.title) };
    const after = afterwards(kinds, reviews);
    const v = b.view;
    const here = v ? `/accounts/${v.spec.id}` : "/accounts";
    const whose = b.identity === "chris_personal" ? "None of your own accounts may" : "No account may";

    if (b.kind === "page") {
      const product = b.page?.product ?? null;
      const urls = [...new Set(items.map((x) => x.f.pageUrl).filter((u): u is string => !!u))];
      const states = urls.map((u) => pages.get(u)).filter((d): d is NonNullable<typeof d> => !!d);
      const failing = states.filter((d) => d.status === "failing");
      const name = product ? productName(product) : "these pieces";
      return {
        ...base,
        title: product ? `No verified buyer page for ${productName(product)}` : "The page these pieces link to is not verified",
        wants: `Send ${what} to a Legiit page where a buyer can act.`,
        missing: failing.length
          ? `${n(failing.length, "page")} failed Overvoid's check as a visitor sees it${failing[0]!.failure ? `: ${failing[0]!.failure}` : ""}.`
          : urls.length
            ? `${n(urls.length, "page")} ${urls.length === 1 ? "has" : "have"} not passed Overvoid's check as a visitor sees ${urls.length === 1 ? "it" : "them"} yet.`
            : `No page for ${name} has passed Overvoid's check as a visitor sees it.`,
        why: "Overvoid links only to a page it has opened and seen working: the offer shows, something can be ordered, and nothing on it recruits sellers. A link to a broken or empty page wastes the visit.",
        who: failing.length ? { resolver: "developer", text: "Legiit's developers, where the page itself is broken. Overvoid then checks it again by itself." } : { resolver: "overvoid", text: "Nobody yet. Overvoid opens the page again on its next check and moves the work forward when it passes." },
        how: failing.length ? ["Open Settings, then For developers, and find the page in the list.", "Send that ticket to Legiit's developers.", "When the page is fixed, Overvoid's next check confirms it. Nothing else is needed."] : ["Nothing to do now. If the page still has not passed after a day, look for it under Settings, then For developers."],
        unlocks: `${what.replace(/^./, (ch) => ch.toUpperCase())} can be planned. ${after}`,
        meanwhile: `Overvoid keeps the evidence for each piece current and keeps checking the page.${meanwhileDrafts}`,
        action: failing.length ? { label: "Open the developer tickets", href: "/settings/developers" } : null,
        more: [],
      };
    }
    if (b.kind === "other" || !v) {
      const parked = b.kind === "parked";
      return {
        ...base,
        title: parked ? "Pieces only Bluesky or a Meta network could carry" : "Pieces Overvoid cannot place yet",
        wants: `Publish or send ${what}.`,
        missing: parked ? `Only ${list([...b.alternatives])} could carry ${count === 1 ? "this piece" : "these pieces"}, and you asked that Bluesky and Meta's networks not be connected.` : "No connection Overvoid supports can carry these as they are recorded.",
        why: parked ? "They stay parked on purpose. Nothing is wrong." : "They are kept so the evidence is not lost, and checked again on every run.",
        who: { resolver: "nobody", text: parked ? "Nobody. This follows your instruction." : "Nobody yet. Overvoid checks them again by itself." },
        how: [parked ? "Nothing to do. If you change your mind about one of these networks, connect it under Accounts." : "Nothing to do. Open a piece to see what it rests on."],
        unlocks: parked ? "Nothing, unless you decide to use one of these networks." : "Nothing to unlock by hand.",
        meanwhile: `Overvoid keeps finding and scoring work for the accounts it may use.${meanwhileDrafts}`,
        action: null,
        more: [],
      };
    }
    const ability = abilityOf(b.operation ?? items[0]!.candidate!.operation, kinds, v.spec.title);
    const names = v.accounts.filter((a) => a.identity === b.identity).map((a) => a.name);
    const account = names.length === 1 ? `"${names[0]}"` : names.length ? `${names.length} accounts` : "an account";
    const tick = b.operation ? operationName(b.operation) : null;
    const meanwhile = `Overvoid keeps finding and scoring this kind of work${kinds.has("original") ? " and writes private previews of the best of it" : ""}.${meanwhileDrafts} Nothing is published or sent.`;
    if (b.kind === "developer") {
      const blog = v.spec.id === "blog";
      return {
        ...base,
        title: blog ? "The Legiit blog cannot be published to yet" : `${v.spec.title} is waiting for Legiit's developers`,
        wants: blog ? `Make ${what} on the Legiit blog: dated titles, articles with no links to Legiit's services, and articles losing search clicks.` : `Make ${what} through ${v.spec.title}.`,
        missing: blog
          ? "Legiit's blog has no publishing interface yet. Overvoid can read the public blog, but it cannot read an article's exact current version or change anything, so no change can be prepared against the live article."
          : (v.spec.developer ?? v.summary),
        why: blog ? "These articles already bring search visitors to Legiit. Every improvement rests on search or page evidence, and none of it can reach the blog until the interface exists." : `${what.replace(/^./, (ch) => ch.toUpperCase())} cannot go ahead without it.`,
        who: { resolver: "developer", text: blog ? "Legiit's developers build it. Then you connect it under Accounts, Legiit blog." : "Legiit's developers." },
        how: blog
          ? ["Open Team tasks and copy the blog publishing assignment to Legiit's developers. It has the message, the contract and the checker.", "They build the interface the contract describes and send back its address and a key.", "You add the address and the key under Accounts, Legiit blog, and allow changing articles.", "Overvoid checks the connection and reads each article's current version by itself."]
          : ["Open the integration's page for what is needed.", "Send it to Legiit's developers."],
        unlocks: `${what.replace(/^./, (ch) => ch.toUpperCase())} can move forward, the most valuable first. ${after}`,
        meanwhile: blog ? `Overvoid keeps reading the public blog and search data, keeps one proposal per article current, and hands the most valuable ones to writers as editorial briefs under Team tasks.${meanwhileDrafts}` : meanwhile,
        action: { label: "See what the developers need", href: blog ? "/settings/developers" : here },
        more: blog ? [{ label: "Legiit blog connection", href: here }] : [],
      };
    }
    if (b.kind === "unavailable") {
      const cap = v.capabilities.find((k) => k.id === items[0]!.candidate!.operation);
      return {
        ...base,
        title: `${v.spec.title} cannot carry this yet`,
        wants: `Publish or send ${what} through ${v.spec.title}.`,
        missing: v.spec.unavailable ?? cap?.detail ?? "The platform does not allow this to run automatically.",
        why: "Overvoid acts only where the platform's own rules allow it.",
        who: { resolver: "nobody", text: "Nobody can change this today. It depends on the platform." },
        how: ["Nothing to do. Overvoid reads the platform's rule again from time to time."],
        unlocks: "Nothing can be unlocked by hand.",
        meanwhile,
        action: null,
        more: [{ label: v.spec.title, href: here }],
      };
    }
    if (b.kind === "provider") {
      return {
        ...base,
        title: `${v.spec.title} is waiting for the provider's approval`,
        wants: `Publish or send ${what} through ${v.spec.title}.`,
        missing: v.spec.approval ?? "The provider has to approve Overvoid's access first.",
        why: `Until the provider approves, ${v.spec.title} refuses the request.`,
        who: { resolver: "provider", text: `${v.spec.title}. You may need to answer its questions.` },
        how: [`Open Accounts, then ${v.spec.title}, for what the provider asks for.`, "Overvoid notices the approval by itself."],
        unlocks: `${what.replace(/^./, (ch) => ch.toUpperCase())} can move forward. ${after}`,
        meanwhile,
        action: { label: "See what is needed", href: here },
        more: [],
      };
    }
    if (b.kind === "check") {
      const cap = v.capabilities.find((k) => k.id === b.operation);
      return {
        ...base,
        title: `${v.spec.title}: the permission is given, its check has not passed`,
        wants: `Publish or send ${what} through ${v.spec.title}.`,
        missing: cap?.detail ?? "Overvoid has not yet confirmed that the permission works.",
        why: "Overvoid uses a permission only after it has seen it work, so a refusal never surprises anyone at the moment of sending.",
        who: { resolver: "overvoid", text: "Nobody yet. Overvoid runs the check itself. If it keeps failing, the account's page says what to fix." },
        how: [`If this is still here in an hour, open Accounts, then ${v.spec.title}.`],
        unlocks: `${what.replace(/^./, (ch) => ch.toUpperCase())} can move forward. ${after}`,
        meanwhile,
        action: { label: `Open ${v.spec.title}`, href: here },
        more: [],
      };
    }
    const permission = b.kind === "permission";
    const next = v.next ?? { label: "Set up", href: here };
    const personal = b.identity === "chris_personal";
    return {
      ...base,
      title: `${whose} ${ability}`,
      wants: `${kinds.has("reply") && kinds.size === 1 ? "Send" : "Publish or send"} ${what}${personal ? " from your own account" : ""}.`,
      missing: permission
        ? `${v.spec.title} is connected${names.length ? ` as ${account}` : ""}, but nobody has allowed it to ${ability.replace(/ on .*| through .*/, "")}. It only reads.`
        : v.status === "not_connected"
          ? personal ? `Your own ${v.spec.title} account is not connected.` : `No ${v.spec.title} account is connected.`
          : `Setting up ${v.spec.title} is not finished: ${lower(v.summary)}`,
      why: "Until then nothing of this kind can go out. What Overvoid prepares stays private and reaches nobody.",
      who: { resolver: "owner", text: personal ? "Only you. Nobody else can change permissions on your own accounts." : "You, or a staff member with the operator role." },
      how: permission
        ? [`Open Accounts, then ${v.spec.title}, and go to Permissions.`, tick ? `Tick "${tick}".` : "Tick what Overvoid may do.", `Press ${v.accounts.some((a) => a.grant) ? '"Save permissions"' : `"Allow on ${names[0] ?? "the account"}"`}.`, "Overvoid confirms the permission works within a few minutes."]
        : [`Open Accounts, then ${v.spec.title}.`, `Follow the steps there (${lower(next.label)}).`, tick ? `When the account is connected, tick "${tick}" under Permissions and allow it.` : "When the account is connected, choose what Overvoid may do under Permissions.", "Connecting alone allows nothing: Overvoid acts only on what you tick."],
      unlocks: `${what.replace(/^./, (ch) => ch.toUpperCase())} can move forward. ${after}`,
      meanwhile,
      action: permission ? { label: `Choose permissions for ${v.spec.title}`, href: `${here}#permissions` } : { label: ["Connect", "Reconnect", "Set up"].includes(next.label) ? `${next.label} ${v.spec.title}` : next.label === "Continue setup" ? `Continue setting up ${v.spec.title}` : `${next.label}: ${v.spec.title}`, href: next.href },
      more: [],
    };
  });

  // Groups a person can resolve come before those nobody can; inside each, the most value first.
  const actionable = (g: BlockerGroup) => (g.kind === "parked" || g.kind === "unavailable" || g.kind === "other" ? 1 : 0);
  groups.sort((a, b) => actionable(a) - actionable(b) || b.value - a.value || b.count - a.count || a.key.localeCompare(b.key));
  return {
    groups,
    blocked: groups.reduce((sum, g) => sum + g.count, 0),
    queued,
    reading,
    kept,
    proposed: [...proposed.values()].sort((a, b) => b.pieces - a.pieces || a.key.localeCompare(b.key)),
    open: rows.length,
    basis: "Ranked by what resolving each would let go ahead: the number of pieces waiting, each weighted by the score Overvoid recorded for it and by your product priorities.",
  };
}

const PRODUCT_NAMES: Record<string, string> = { marketplace: "the Marketplace", command_center: "Command Center", legiit_leads: "Legiit Leads", courses: "Courses", seller_plus: "Seller Plus", seller_advertising: "seller advertising", other_verified: "other Legiit products" };
export const productName = (p: string) => PRODUCT_NAMES[p] ?? p.replace(/_/g, " ");

/** The team task that carries a blocker group's assignment (src/engine/pipeline/team-tasks.ts writes it under this key). */
export const blockerTaskKey = (groupKey: string) => `blocker:${groupKey}`;

export interface IntegrationUnlock {
  integration: string;
  title: string;
  kind: BlockerKind;
  /** The most valuable thing it holds back, as the blocker group names it ("No account may publish posts on X"). */
  headline: string;
  pieces: number;
  value: number;
  /** What connecting or allowing it would let go ahead, in numbers from the records. */
  text: string;
  action: { label: string; href: string };
  /** The blocker groups behind it, most valuable first. */
  groups: string[];
}

/**
 * Integrations in the order that resolving them would let the most go ahead. Only what a person can act on is listed,
 * and never one of NEVER_RECOMMENDED.
 */
export function integrationRanking(b: Blockers): IntegrationUnlock[] {
  const by = new Map<string, IntegrationUnlock & { whats: string[] }>();
  for (const g of b.groups) {
    if (!g.integration || !g.action || NEVER_RECOMMENDED.has(g.integration)) continue;
    if (g.kind !== "permission" && g.kind !== "connection" && g.kind !== "developer" && g.kind !== "provider") continue;
    const had = by.get(g.integration);
    const whats = [...(had?.whats ?? []), g.what];
    const pieces = (had?.pieces ?? 0) + g.count;
    by.set(g.integration, {
      integration: g.integration, title: g.integrationTitle ?? g.integration, kind: had?.kind ?? g.kind, headline: had?.headline ?? g.title, pieces, value: (had?.value ?? 0) + g.value, whats, groups: [...(had?.groups ?? []), g.key],
      text: `${list(whats).replace(/^./, (ch) => ch.toUpperCase())} ${pieces === 1 ? "waits" : "wait"} for it.`,
      action: had?.action ?? g.action,
    });
  }
  return [...by.values()].map(({ whats: _whats, ...u }) => u).sort((x, y) => y.value - x.value || y.pieces - x.pieces || x.integration.localeCompare(y.integration));
}
