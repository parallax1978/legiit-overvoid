/**
 * What the dashboard shows (brief section 3 and 8). Every read runs as the signed-in person under the web role, so
 * row-level security applies. Observed results, estimates, pending checks and missing data are kept apart: a value
 * the system does not have is null with a reason, never zero.
 */
import type pg from "pg";
import { all, one } from "../../db/pool";
import { hasAuthority, rolesWithAuthority } from "../../core/policy/approvals";
import type { RequirementKind, Role } from "../../core/types";
import { exclusionLine, parseExclusions } from "../../core/policy/exclusions";
import { audienceLine } from "../../core/email-audience";
import { STAFF_LISTS } from "../../core/staff-lists";
import { SETUP_SETTINGS } from "../../core/setup-settings";
import { periodSummary, humanTouch } from "../../engine/pipeline/reports";
import { USABLE_CAPABILITY } from "../../engine/pipeline/context";
import { ADAPTERS } from "../../providers/registry";
import { CAPABILITIES_BY_KIND, certifiedCapabilities } from "../../roles/activities";
import { currentHealth, unattendedProof } from "../../engine/operating-proof";
import { evidenceClassOfEnv, type ActionKind, type EvidenceClass } from "../../core/types";
import { REVOKED_SQL } from "../../engine/pipeline/paid";
import { purchaseView, type PurchaseView } from "../../engine/pipeline/paid-terms";
import type { WebSession } from "../session";
import type { SitePreview } from "../../site/preview";
import { longContextStarts, modelUsageMinor, type CostRates } from "../../core/cost-rates";
import { aiUsageRows } from "../../engine/pipeline/ops";
import { fixFor } from "./fixes";

const DAY = 86_400_000;

export const REQUIREMENT_LABEL: Record<string, string> = {
  review_a: "Review A · reply or requested item",
  review_b: "Review B · change to published content",
  review_o: "Approve before publishing · original work",
  rule_c: "Rule C · pitch proposing Chris (owner only)",
  purchase: "Purchase · financial commitment (second sign-in step)",
};
export function requirementLabel(k: string): string {
  return REQUIREMENT_LABEL[k] ?? `Exception · ${k.replace(/^exception:/, "").replace(/_/g, " ")}`;
}

export interface RequirementView {
  kind: RequirementKind;
  label: string;
  state: string;
  whoCanDecide: string[];
  youCanDecide: boolean;
  needsStepUp: boolean;
  scope: { account: string; recipients: string[]; attachments: number; liveTarget: string | null; amount: { amountMinor: number; currency: string } | null };
}

/** The message a waiting reply answers, as its writer posted it. */
export interface OriginalView {
  who: string | null;
  text: string;
  /** The sentence in it that the reply answers, where the post is long and that is on record. */
  asks: string | null;
  url: string | null;
  at: string | null;
}

export interface DecisionView {
  id: string;
  title: string;
  summary: string;
  requestedAt: string;
  expiresAt: string | null;
  requestCount: number;
  preview: { text: string; title: string | null; subject: string | null; before: unknown; after: unknown; recipients: Array<{ id: string; name?: string; address?: string }>; attachments: Array<{ name?: string; hash: string }>; channel: string; account: string | null; site: SitePreview | null; items: Array<{ id: string; kind: string; title: string; body: string; inMessage: number }>; ruleCChanges: Array<{ part: string; before: string | null; after: string }> };
  action: { id: string; channel: string; operation: string; kind: string; accountId: string | null; accountName: string | null; identity: string | null } | null;
  /** What a reply answers (D-119): nobody can judge an answer without it. Null for everything that answers nobody. */
  answers: OriginalView | null;
  requirements: RequirementView[];
  /**
   * For a paid launch: the full fixed proposal the purchase approval binds to (version, account, every creative
   * variant, destination, targeting, placements, bidding, dates, currency, platform cap, reserve and maximum total),
   * its fingerprint and whether the maximum is guaranteed now, charges billed on top included.
   */
  purchase: PurchaseView | null;
  /**
   * The piece behind the entry, for a person who wants to reword it (D-104): whether it can be reworded, its wording
   * as it stands, whether new wording is being checked now, and what the checks found in wording they refused.
   */
  piece: { workOrderId: string; rewordable: boolean; title: string | null; text: string; checking: boolean; refused: { at: string | null; reasons: string[] } | null; reworded: { at: string | null; byId: string | null } | null } | null;
}

/** What the checks found in a person's wording, in words (the codes are the checks' own: produce.ts). */
export function refusedReasons(defects: unknown): string[] {
  const list = Array.isArray(defects) ? (defects as Array<{ code?: unknown; detail?: unknown }>) : [];
  const out = list.map((d) => {
    const code = String(d?.code ?? "");
    const detail = String(d?.detail ?? "");
    if (code === "too_long") {
      const m = /^(\d+) > (\d+)/.exec(detail);
      return m ? `It is too long: ${m[1]} characters where the limit is ${m[2]}.` : "It is too long for this channel.";
    }
    if (code === "empty") return "It had no text.";
    if (code === "decided") return "The earlier wording was decided before yours was checked.";
    if (code === "not_checked") return "Overvoid could not check it. Try again.";
    if (/seller|recruit/.test(code)) return "It reads as inviting people to sell or freelance on Legiit. Overvoid never does that.";
    if (/url|link|destination/.test(code)) return `It links somewhere other than the page planned for this piece${detail ? ` (${detail})` : ""}.`;
    return `${code.replace(/_/g, " ")}${detail ? `: ${detail}` : ""}`.trim();
  });
  return [...new Set(out.filter(Boolean))];
}

/** What each of these replies answers: the message in its conversation, or the public post it was written for. */
export async function originals(c: pg.PoolClient, actionIds: string[]): Promise<Map<string, OriginalView>> {
  if (!actionIds.length) return new Map();
  const rows = await all(
    c,
    `select a.id, cv.id as conversation, cv.handle, m.body, m.url as m_url, m.received_at, f.quote, f.url as f_url, f.meta->>'author' as f_author, f.meta->>'createdAt' as f_at, s.text as s_text, s.author as s_author, s.observed_at as s_at
       from ov.actions a
       left join ov.conversations cv on cv.id = a.conversation_id
       left join lateral (select body, url, received_at from ov.inbound_messages i where i.conversation_id = cv.id
                           order by (i.external_id is not distinct from a.payload->'request'->>'inReplyTo') desc, i.received_at desc limit 1) m on true
       left join ov.work_orders w on w.id = a.work_order_id left join ov.opportunities o on o.id = w.opportunity_id
       left join lateral (select quote, url, meta, source_id from ov.findings where cv.id is null and id = any(o.finding_ids) order by evidence_strength desc limit 1) f on true
       left join lateral (select payload->>'text' as text, payload->>'author' as author, observed_at from ov.signals g where g.source_id = f.source_id and g.payload->>'url' = f.url order by observed_at desc limit 1) s on true
      where a.id = any($1::uuid[]) and a.kind in ('reply', 'requested_item')`,
    [actionIds],
  );
  const out = new Map<string, OriginalView>();
  for (const r of rows) {
    const text = String((r.conversation ? r.body : (r.s_text ?? r.quote)) ?? "").trim();
    const url = String((r.conversation ? r.m_url : r.f_url) ?? "");
    if (!text && !url) continue;
    const at = r.conversation ? r.received_at : (r.f_at ?? r.s_at);
    out.set(String(r.id), {
      who: String((r.conversation ? r.handle : (r.f_author ?? r.s_author)) ?? "").trim() || null, text, asks: r.quote && String(r.quote).trim() !== text ? String(r.quote).trim() : null,
      url: /^https?:\/\//.test(url) ? url : null, at: at ? new Date(at).toISOString() : null,
    });
  }
  return out;
}

const ON: Record<string, string> = { forum: "on the Legiit forum", email: "by email", outreach: "by email" };
/** A waiting reply by who it answers and where. Everything else keeps the title it was given. */
export function decisionTitle(title: string, kind: string | null, ch: string | null, who: string | null): string {
  if ((kind !== "reply" && kind !== "requested_item") || !/^Reply or requested item\b/.test(title)) return title;
  return `${kind === "reply" ? "Reply" : "What was asked for:"}${who ? ` ${kind === "reply" ? "to " : ""}${who}` : ""} ${ON[ch ?? ""] ?? `on ${CHANNEL_NAMES[ch ?? ""] ?? ch}`}`;
}

export interface EmailToReview {
  id: string;
  /** Past customers and subscribers, or one person outside Legiit. */
  kind: "list" | "person";
  subject: string;
  text: string;
  to: string | null;
  /** The page that led to an email to one person. */
  page: string | null;
  /** Whether it is also a draft in GetResponse. */
  saved: boolean;
  madeAt: string;
}

/**
 * Finished email drafts nobody has answered yet (D-119), oldest first. An answer of any kind takes an email off this
 * list at once; a new version written after an answer puts it back.
 */
export async function emailsToReview(c: pg.PoolClient): Promise<EmailToReview[]> {
  const rows = await all(
    c,
    `select w.id, w.channel, v.content, v.created_at, o.meta->>'contact' as contact, coalesce(o.meta->>'pageUrl', o.mention_target) as page,
            exists (select 1 from ov.actions x where x.operation = 'getresponse.drafts.save' and x.action_key = 'email-draft:' || v.id and x.state = 'verified') as saved
       from ov.work_orders w left join ov.opportunities o on o.id = w.opportunity_id
       join lateral (select v.id, v.content, v.created_at from ov.asset_versions v join ov.assets a on a.id = v.asset_id where a.work_order_id = w.id order by v.created_at desc limit 1) v on true
      where w.preview and w.state = 'preview' and w.channel in ('email', 'outreach')
        and not (coalesce(w.meta->'verdict'->>'kind', '') = 'approve' and (w.meta->'verdict'->>'at')::timestamptz >= v.created_at)
        and not exists (select 1 from ov.jobs j where j.class = 'rework' and j.state in ('queued', 'running', 'deferred') and j.payload->>'workOrderId' = w.id::text)
      order by v.created_at, w.id`,
  );
  return rows
    .map((r) => ({
      id: String(r.id), kind: r.channel === "email" ? ("list" as const) : ("person" as const), subject: String(r.content?.subject || r.content?.title || "").trim() || "No subject",
      text: String(r.content?.text ?? r.content?.body ?? "").trim(), to: (r.contact as string | null) || null, page: /^https?:\/\//.test(String(r.page ?? "")) ? String(r.page) : null, saved: r.saved === true, madeAt: new Date(r.created_at).toISOString(),
    }))
    .filter((e) => e.text);
}

/** Somebody asking on X now for work Legiit does, with the answer written for a person to post (D-121). */
export interface PersonAsking {
  id: string;
  who: string;
  /** Their own words, where and when. */
  said: string;
  url: string;
  at: string;
  service: string;
  answer: string;
  /** X's own reply box, with the answer already in it. */
  replyLink: string;
}

/** Answers written for people asking now, latest first. One closes when a person posts or skips it, or its time passes. */
export async function peopleAsking(c: pg.PoolClient): Promise<PersonAsking[]> {
  const rows = await all(
    c,
    `select w.id, w.meta->'answering' as a, v.content, f.quote, f.observed_at
       from ov.work_orders w join ov.opportunities o on o.id = w.opportunity_id
       join lateral (select v.content, v.created_at from ov.asset_versions v join ov.assets a on a.id = v.asset_id where a.work_order_id = w.id order by v.created_at desc limit 1) v on true
       left join lateral (select f.quote, f.observed_at from ov.findings f where f.id = any(o.finding_ids) and f.url = o.meta->>'sourceUrl' order by f.evidence_strength desc limit 1) f on true
      where w.preview and w.state = 'preview' and w.meta ? 'answering' and not (w.meta ? 'verdict') and o.deadline > ov.now()
        and not exists (select 1 from ov.jobs j where j.class = 'rework' and j.state in ('queued', 'running', 'deferred') and j.payload->>'workOrderId' = w.id::text)
      order by f.observed_at desc nulls last, w.id limit 50`,
  );
  return rows
    .map((r) => {
      const answer = String(r.content?.text ?? "").trim();
      return {
        id: String(r.id), who: String(r.a?.who ?? "Somebody"), said: String(r.quote ?? "").trim(), url: String(r.a?.url ?? ""), at: new Date(r.observed_at ?? 0).toISOString(), service: String(r.a?.service ?? ""), answer,
        replyLink: `https://x.com/intent/post?${new URLSearchParams({ in_reply_to: String(r.a?.postId ?? ""), text: answer })}`,
      };
    })
    .filter((r) => r.answer && r.said && /^https:\/\/(?:x|twitter)\.com\//.test(r.url));
}

const roleOf = (s: WebSession) => (s.isOwner ? [...s.roles, "owner"] : s.roles) as Role[];

export async function decisionsWaiting(c: pg.PoolClient, s: WebSession): Promise<DecisionView[]> {
  const items = await all(
    c,
    `select d.*, a.id as a_id, a.channel as a_channel, a.operation as a_operation, a.kind as a_kind, a.account_id as a_account, a.state as a_state,
            acc.display_name as a_account_name, acc.identity as a_identity,
            w.id as w_id, w.state as w_state, w.action_kind as w_kind, w.role as w_role, w.meta->'editOf' as w_edit_of, w.meta->'editRefused' as w_refused, w.meta->'reworded' as w_reworded,
            av.content->>'title' as v_title, coalesce(av.content->>'text', av.content->>'body') as v_text,
            exists (select 1 from ov.jobs j where j.class = 'rework' and j.state in ('queued', 'running', 'deferred') and j.payload->>'workOrderId' = w.id::text and j.payload->>'kind' = 'edit') as w_edit_asked,
            coalesce((w.meta->'editOf'->>'at')::timestamptz > now() - interval '2 hours', false) as w_edit_recent
       from ov.decision_items d left join ov.actions a on a.id = d.current_action_id left join ov.accounts acc on acc.id = a.account_id
       left join ov.work_orders w on w.id = a.work_order_id left join ov.asset_versions av on av.id = a.asset_version_id
      where d.state = 'waiting' order by d.requested_at asc limit 200`,
  );
  const checking = (i: any): boolean =>
    i.w_edit_asked === true ||
    (!!i.w_edit_of && i.w_edit_recent === true && ["queued", "producing", "checking", "repairing"].includes(String(i.w_state)));
  const ids = items.map((i) => i.a_id).filter(Boolean);
  const reqs = ids.length ? await all(c, `select action_id, kind, state, scope from ov.action_requirements where action_id = any($1::uuid[]) order by kind`, [ids]) : [];
  const answered = await originals(c, ids);
  const roles = roleOf(s);
  const terms = new Map<string, PurchaseView | null>();
  for (const i of items) if (i.a_id && i.a_kind === "paid_launch") terms.set(i.a_id, await purchaseView(c, i.a_id));
  return items.map((i) => ({
    id: i.id,
    title: decisionTitle(i.title, i.a_kind ?? null, i.a_channel ?? null, answered.get(i.a_id)?.who ?? null),
    answers: answered.get(i.a_id) ?? null,
    summary: i.summary,
    requestedAt: new Date(i.requested_at).toISOString(),
    expiresAt: i.expires_at ? new Date(i.expires_at).toISOString() : null,
    requestCount: i.request_count,
    preview: {
      text: String(i.preview?.text ?? ""),
      title: i.preview?.title ?? null,
      subject: typeof i.preview?.subject === "string" && i.preview.subject ? i.preview.subject : null,
      before: i.preview?.before ?? null,
      after: i.preview?.after ?? null,
      recipients: Array.isArray(i.preview?.recipients) ? i.preview.recipients : [],
      attachments: Array.isArray(i.preview?.attachments) ? i.preview.attachments : [],
      channel: String(i.preview?.channel ?? i.a_channel ?? ""),
      account: i.preview?.account ?? i.a_account ?? null,
      site: (i.preview?.site as SitePreview | undefined) ?? null,
      items: Array.isArray(i.preview?.items) ? i.preview.items : [],
      // What a pitch proposing Chris changes against the message he approved (rule C), shown with it.
      ruleCChanges: Array.isArray(i.preview?.ruleCChanges) ? i.preview.ruleCChanges : [],
    },
    action: i.a_id ? { id: i.a_id, channel: i.a_channel, operation: i.a_operation, kind: i.a_kind, accountId: i.a_account, accountName: i.a_account_name, identity: i.a_identity } : null,
    requirements: reqs
      .filter((r) => r.action_id === i.a_id)
      .map((r) => {
        const kind = r.kind as RequirementKind;
        return {
          kind,
          label: requirementLabel(kind),
          state: r.state,
          whoCanDecide: [...rolesWithAuthority(kind)],
          youCanDecide: r.state === "open" && hasAuthority(roles, kind),
          needsStepUp: kind === "purchase",
          scope: {
            account: r.scope?.accountId ?? "",
            recipients: r.scope?.recipients ?? [],
            attachments: (r.scope?.attachments ?? []).length,
            liveTarget: r.scope?.liveTarget?.assetId ?? null,
            amount: r.scope?.amount ?? null,
          },
        } satisfies RequirementView;
      }),
    purchase: (i.a_id && terms.get(i.a_id)) || null,
    piece: i.w_id
      ? {
          workOrderId: String(i.w_id),
          rewordable: i.w_kind === "original" && i.w_role !== "responder" && i.a_state === "pending_review" && (i.w_state === "scheduled" || checking(i)),
          title: typeof i.v_title === "string" && i.v_title.trim() ? i.v_title.trim() : null,
          text: typeof i.v_text === "string" ? i.v_text : "",
          checking: checking(i),
          refused: i.w_refused ? { at: typeof i.w_refused.at === "string" ? i.w_refused.at : null, reasons: refusedReasons(i.w_refused.defects) } : null,
          reworded: i.w_reworded ? { at: typeof i.w_reworded.at === "string" ? i.w_reworded.at : null, byId: typeof i.w_reworded.by === "string" ? i.w_reworded.by : null } : null,
        }
      : null,
  }));
}

/**
 * Paid proposals that cannot become a version until a value is supplied (amount, currency, locations, schedule) or the
 * ads account's charges billed on top are recorded with their evidence; the reason says why.
 */
export async function proposalsNeedingValues(c: pg.PoolClient) {
  const rows = await all(c, `select id, platform, account_id, needs, state_reason, draft->'spec' as spec, draft->'evidence' as evidence, requested, created_at from ov.paid_proposals where state in ('draft', 'waiting') and cardinality(needs) > 0 order by created_at`);
  return rows.map((r) => ({ id: r.id, platform: r.platform, accountId: r.account_id, needs: r.needs as string[], reason: (r.state_reason as string | null) ?? null, spec: r.spec, evidence: r.evidence, requested: r.requested, createdAt: new Date(r.created_at).toISOString() }));
}

export async function status(c: pg.PoolClient, now: Date) {
  const pauses = await all(c, `select scope_kind, scope_id, paused, reason, changed_at, (select display_name from ov.users u where u.id = p.changed_by) as by from ov.pause_controls p where paused order by scope_kind, scope_id`);
  const beats = await all(c, `select name, at, detail from ov.heartbeats`);
  const controls = await all(c, `select control, enabled, changed_at, (select display_name from ov.users u where u.id = r.changed_by) as by from ov.review_controls r order by control`);
  const pulse = await one(c, `select value, status, basis, rationale from ov.operating_choices where key = 'scheduler.pulse_interval_seconds' and superseded_at is null order by version desc limit 1`);
  const openIncidents = await all(c, `select id, kind, scope, opened_at, detail from ov.incidents where closed_at is null order by opened_at`);
  // Current health: how the pulse and the monitor stand now, against the monitor's own thresholds. It is never proof
  // of anything; the operating stages keep their proof whatever the current health is.
  const health = await currentHealth(c, now);
  const alerts = await one(c, `select exists (select 1 from ov.alert_destinations where active) as set, (select max(confirmed_at) from ov.alert_outbox where state = 'confirmed') as confirmed_at, (select confirmation from ov.alert_outbox where state = 'failed' order by created_at desc limit 1) as failing`);
  const beat = (n: string) => {
    const b = beats.find((x) => x.name === n);
    return b ? { at: new Date(b.at).toISOString(), ageSeconds: Math.round((now.getTime() - new Date(b.at).getTime()) / 1000) } : null;
  };
  return {
    orgPaused: pauses.some((p) => p.scope_kind === "org"),
    pauses: pauses.map((p) => ({ scopeKind: p.scope_kind, scopeId: p.scope_id, reason: p.reason, changedAt: new Date(p.changed_at).toISOString(), by: p.by })),
    pulse: { last: beat("tick"), intervalSeconds: pulse ? Number(pulse.value) : null, basis: pulse?.status ?? null },
    monitor: beat("monitor"),
    reviewControls: controls.map((r) => ({ control: r.control as "review_a" | "review_b" | "review_o", enabled: r.enabled, changedAt: new Date(r.changed_at).toISOString(), by: r.by })),
    openIncidents: openIncidents.map((i) => ({ id: i.id, kind: i.kind, scope: i.scope, openedAt: new Date(i.opened_at).toISOString(), detail: i.detail })),
    health,
    alerts: { set: !!alerts?.set, confirmedAt: alerts?.confirmed_at ? new Date(alerts.confirmed_at).toISOString() : null, failing: (alerts?.failing as string | null) ?? null },
  };
}

const isoOrNull = (x: unknown): string | null => (typeof x === "string" && Number.isFinite(Date.parse(x)) ? new Date(x).toISOString() : null);

/** Words a reader sees instead of a channel id. */
export const CHANNEL_NAMES: Record<string, string> = { bluesky: "Bluesky", x: "X", linkedin: "LinkedIn", facebook: "Facebook", threads: "Threads", instagram: "Instagram", tiktok: "TikTok", pinterest: "Pinterest", youtube: "YouTube", legiit_blog: "the Legiit blog" };

/** Whether an email draft was also saved in GetResponse for a person to send (D-113); null when it was not. */
export async function savedDraft(c: pg.PoolClient, workOrderId: string): Promise<{ saved: boolean } | null> {
  const r = await all(c, `select x.state from ov.actions x where x.operation = 'getresponse.drafts.save' and x.action_key in (select 'email-draft:' || v.id from ov.asset_versions v join ov.assets a on a.id = v.asset_id where a.work_order_id = $1) and x.state not in ('failed', 'retired', 'voided') order by x.created_at desc limit 1`, [workOrderId]);
  return r[0] ? { saved: r[0].state === "verified" } : null;
}

/**
 * Private previews (D-055): finished work that nobody outside the team has seen, each with the buyer's own words, the
 * page they were read on and what is missing before work like it can go out. Never a delivery and never in a count of
 * one.
 */
export async function previews(c: pg.PoolClient, limit = 12) {
  const rows = await all(
    c,
    `select w.id, w.channel, w.state, w.angle, w.destination_url, w.created_at, w.meta->'blocked'->>'reason' as blocked, w.meta->>'retired' as retired, o.score_value, o.products, coalesce(o.meta->>'sourceUrl', case when w.channel = 'outreach' then o.mention_target end) as source_url, o.family,
            f.quote, f.observed_at, f.summary, f.meta->'dates' as dates, f.meta->>'freshness' as freshness, f.meta->'speaker' as speaker, f.meta->>'evidenceRule' as evidence_rule,
            case when f.meta ? 'dates' then null else f.meta->>'publishedAt' end as search_date_only,
            v.content, v.quality_passed
       from ov.work_orders w
       left join ov.opportunities o on o.id = w.opportunity_id
       left join lateral (select quote, observed_at, meta, summary from ov.findings where id = any(o.finding_ids) and not (meta ? 'withdrawn') order by evidence_strength desc limit 1) f on true
       left join lateral (select v.content, v.quality_passed from ov.asset_versions v join ov.assets a on a.id = v.asset_id where a.work_order_id = w.id order by v.created_at desc limit 1) v on true
      where w.preview order by (w.state = 'preview') desc, w.created_at desc limit $1`,
    [limit],
  );
  const granted = new Set((await all(c, `select distinct a.channel from ov.grants g join ov.accounts a on a.id = g.account_id where g.revoked_at is null and (g.expires_at is null or g.expires_at > ov.now())`)).map((r) => String(r.channel)));
  const media = await mediaOf(c, rows.map((r) => String(r.id)));
  return rows.map((r) => ({
    media: media.get(String(r.id)) ?? [],
    id: String(r.id), channel: String(r.channel), channelName: CHANNEL_NAMES[r.channel] ?? String(r.channel), state: String(r.state), ready: r.state === "preview", family: r.family as string | null, angle: String(r.angle),
    text: r.content?.text ? String(r.content.text) : null, title: r.content?.title ? String(r.content.title) : null, destination: (r.destination_url as string | null) ?? null, products: (r.products ?? []) as string[],
    score: r.score_value === null || r.score_value === undefined ? null : Number(r.score_value), sourceUrl: (r.source_url as string | null) ?? null, quote: (r.quote as string | null) ?? null, need: (r.summary as string | null) ?? null,
    // The dates of the evidence, each under its own name (D-067): when the words were written and when their writer
    // last posted (from the page), the search engine's date for the page, and when Overvoid read it.
    saidAt: isoOrNull(r.dates?.said), speakerLastActiveAt: isoOrNull(r.dates?.speakerLastActive), lastPostAt: isoOrNull(r.dates?.lastPost), lastPostBy: (r.dates?.lastPostBy as string | null) ?? null,
    searchEngineAt: isoOrNull(r.dates?.searchEngine ?? r.search_date_only), freshness: (r.freshness as string | null) ?? null, speaker: r.speaker?.name ? { name: String(r.speaker.name), role: String(r.speaker.role ?? "") } : null,
    seenAt: r.observed_at ? new Date(r.observed_at).toISOString() : null, madeAt: new Date(r.created_at).toISOString(), blocked: (r.blocked as string | null) ?? null, retired: (r.retired as string | null) ?? null,
    missing: granted.has(String(r.channel)) ? null : `No ${CHANNEL_NAMES[r.channel] ?? r.channel} account is connected and granted.`,
  }));
}

/** What an opening on somebody else's page is for, in words. */
const OPENING_KINDS: Record<string, string> = { podcast_guest_invitation: "Podcast guest", speaking_invitation: "Speaking slot", contribution_invitation: "Guest article", partner_candidate: "Partnership", resource_page_omits_legiit: "Resource list without Legiit", unlinked_mention: "Mention without a link" };

/**
 * Openings Overvoid found and pitches nobody for: the page gives no email address, or the rules for its country do not
 * settle that a first email is allowed. They hold up nothing; without this list they would end unseen, although a
 * person can still use the page's own form.
 */
export async function openings(c: pg.PoolClient, now: Date, limit = 12, skip = 0) {
  const rows = await all(
    c,
    `select distinct on (url) url, kind, summary, quote, meta->>'title' as title, meta->>'contact' as contact, meta->'eligibility'->'reasons' as reasons, observed_at
       from ov.findings
      where kind = any($1) and observed_at > $2 and not (meta ? 'withdrawn') and (nullif(meta->>'contact', '') is null or coalesce(meta->'eligibility'->>'status', 'unknown') <> 'eligible')
      order by url, observed_at desc`,
    [Object.keys(OPENING_KINDS), new Date(now.getTime() - 30 * DAY)],
  );
  const list = rows
    .map((r) => {
      const reasons = Array.isArray(r.reasons) ? (r.reasons as unknown[]).map(String) : [];
      return {
        url: String(r.url), kind: OPENING_KINDS[String(r.kind)]!, title: String(r.title ?? r.summary).slice(0, 160), quote: String(r.quote ?? "").trim().slice(0, 240), at: new Date(r.observed_at).toISOString(),
        reason: r.contact ? `No first email is sent: ${reasons.join("; ") || "the rules for this contact are not settled"}.` : "The page gives no email address, and Overvoid fills in no one's form.",
        // A pitch that proposes Chris is Chris's own to make (rule C), on a form as in an email.
        chrisOnly: r.kind === "podcast_guest_invitation" || r.kind === "speaking_invitation",
      };
    })
    .sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : x.url.localeCompare(y.url)));
  return { total: list.length, items: list.slice(skip, skip + limit) };
}

export async function activity(c: pg.PoolClient, now: Date) {
  const since = new Date(now.getTime() - 7 * DAY);
  const delivered = await all(
    c,
    `select a.id, a.channel, a.kind, a.state, a.public_url, a.verified_at, a.evidence_class, w.family, w.angle, w.id as work_order_id, acc.display_name as account
       from ov.actions a left join ov.work_orders w on w.id = a.work_order_id left join ov.accounts acc on acc.id = a.account_id
      where a.state in ('verified', 'delivered_not_public') and a.verified_at > $1 order by a.verified_at desc limit 50`,
    [since],
  );
  const pending = await all(c, `select a.id, a.channel, a.kind, a.state, a.submitted_at, a.state_reason from ov.actions a where a.state in ('submitted', 'uncertain', 'dispatching') order by a.updated_at desc limit 50`);
  const notDelivered = await all(c, `select a.id, a.channel, a.kind, a.state, a.state_reason, a.updated_at from ov.actions a where a.state in ('failed', 'unverified') and a.updated_at > $1 order by a.updated_at desc limit 50`, [since]);
  const missed = await all(c, `select m.stage, m.reason, m.in_review, m.created_at, o.family, o.angle from ov.missed_windows m join ov.opportunities o on o.id = m.opportunity_id where m.created_at > $1 order by m.created_at desc limit 30`, [since]);
  const upcoming = await all(
    c,
    `select a.id, a.channel, a.kind, a.wake_at, w.family, w.angle, (a.payload ? 'followUpOf') as follow_up
       from ov.actions a left join ov.work_orders w on w.id = a.work_order_id where a.state in ('scheduled', 'eligible', 'deferred') order by a.wake_at nulls last limit 50`,
  );
  const opportunities = await all(
    c,
    `select o.id, o.family, o.angle, o.products, o.channel, o.state, o.work_kind, o.score_value, o.deadline, o.created_at, o.decision->>'reason' as reason, f.quote, f.url, f.observed_at
       from ov.opportunities o left join lateral (select x.quote, x.url, x.observed_at from ov.findings x where x.id = any(o.finding_ids) and not (x.meta ? 'withdrawn') order by x.evidence_strength desc, x.observed_at desc limit 1) f on true
      where o.state in ('detected', 'scored', 'selected') order by (o.work_kind = 'modify_published'), o.score_value desc nulls last, o.created_at desc limit 20`,
  );
  const considered = await one(c, `select count(*)::int as n, (count(*) filter (where work_kind = 'modify_published'))::int as page_changes from ov.opportunities where state in ('detected', 'scored', 'selected')`);
  const declined = await all(c, `select family, angle, decision->>'reason' as reason, updated_at from ov.opportunities where state = 'declined' and updated_at > $1 order by updated_at desc limit 20`, [since]);
  const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);
  return {
    delivered: delivered.map((d) => ({ id: d.id, channel: d.channel, kind: d.kind, state: d.state, url: d.public_url, verifiedAt: iso(d.verified_at), evidenceClass: d.evidence_class, family: d.family, angle: d.angle, workOrderId: d.work_order_id, account: d.account })),
    pendingChecks: pending.map((p) => ({ id: p.id, channel: p.channel, kind: p.kind, state: p.state, submittedAt: iso(p.submitted_at), reason: p.state_reason })),
    notDelivered: notDelivered.map((p) => ({ id: p.id, channel: p.channel, kind: p.kind, state: p.state, reason: p.state_reason, at: iso(p.updated_at) })),
    missedOpportunities: missed.map((m) => ({ stage: m.stage, reason: m.reason, inReview: m.in_review, at: iso(m.created_at), family: m.family, angle: m.angle })),
    upcoming: upcoming.map((u) => ({ id: u.id, channel: u.channel, kind: u.kind, at: iso(u.wake_at), family: u.family, angle: u.angle, followUp: u.follow_up })),
    opportunities: opportunities.map((o) => ({ id: o.id, family: o.family, angle: o.angle, products: o.products, channel: o.channel, state: o.state, score: o.score_value === null ? null : Number(o.score_value), deadline: iso(o.deadline), foundAt: iso(o.created_at), reason: (o.reason as string | null) ?? null, evidence: o.url ? { url: String(o.url), quote: String(o.quote ?? "").slice(0, 280), at: iso(o.observed_at) } : null })),
    considered: { total: Number(considered?.n ?? 0), pageChanges: Number(considered?.page_changes ?? 0) },
    declined: declined.map((o) => ({ family: o.family, angle: o.angle, reason: o.reason, at: iso(o.updated_at) })),
    openings: await openings(c, now),
  };
}

export async function results(c: pg.PoolClient, now: Date) {
  const day = await periodSummary(c, new Date(now.getTime() - DAY), now);
  const week = await periodSummary(c, new Date(now.getTime() - 7 * DAY), now);
  return { day, week };
}

export async function learning(c: pg.PoolClient) {
  // Lessons in force come first, however old (D-047), then the latest of those that evidence changed; each with its
  // latest re-evaluation, the lesson it follows and its history (aggregates only).
  const lessons = await all(c, `select id, scope, statement, status, created_at, review, reviewed_at, supersedes, (select count(*)::int from ov.lesson_applications la where la.lesson_id = l.id) as applied from ov.lessons l order by (status = 'active') desc, created_at desc limit 30`);
  const history = lessons.length ? await all(c, `select lesson_id, kind, at, status_before, status_after, detail->>'why' as why from ov.lesson_events where lesson_id = any($1::uuid[]) order by seq`, [lessons.map((l) => l.id)]) : [];
  const choices = await all(
    c,
    `select distinct on (key, scope) key, scope, version, value, unit, status, evidence_class, method, change_trigger, rationale, uncertainty, trial, created_at
       from ov.operating_choices where superseded_at is null order by key, scope, version desc`,
  );
  const playbooks = await all(c, `select p.family, p.name, v.version, v.status, v.rollout_share, v.created_at from ov.playbook_versions v join ov.playbooks p on p.id = v.playbook_id where v.status in ('active', 'trial', 'rolled_back') order by v.created_at desc limit 30`);
  const experiments = await all(c, `select id, hypothesis, subject, metric, state, decision_at, result from ov.experiments order by started_at desc nulls last limit 20`);
  return {
    lessons: lessons.map((l) => ({
      id: l.id, scope: l.scope, statement: l.statement, status: l.status, applied: l.applied, at: new Date(l.created_at).toISOString(),
      lastReview: l.review?.outcome ? { outcome: String(l.review.outcome), detail: String(l.review.detail ?? ""), at: l.reviewed_at ? new Date(l.reviewed_at).toISOString() : null } : null,
      follows: l.supersedes ?? null,
      history: history.filter((h) => h.lesson_id === l.id).map((h) => ({ kind: String(h.kind), at: new Date(h.at).toISOString(), from: h.status_before, to: h.status_after, why: h.why ?? "" })),
    })),
    operatingChoices: choices.map((x) => ({ key: x.key, scope: x.scope, version: x.version, value: x.value, unit: x.unit, status: x.status, evidenceClass: x.evidence_class, method: x.method, changeTrigger: x.change_trigger, rationale: x.rationale, uncertainty: x.uncertainty, trial: x.trial })),
    playbooks: playbooks.map((p) => ({ family: p.family, name: p.name, version: p.version, status: p.status, rolloutShare: p.rollout_share === null ? null : Number(p.rollout_share), at: new Date(p.created_at).toISOString() })),
    // A decided experiment carries its measured comparison, labelled improved, losing or inconclusive.
    experiments: experiments.map((e) => ({ id: e.id, hypothesis: e.hypothesis, subject: e.subject as string | null, state: e.state, decisionAt: e.decision_at ? new Date(e.decision_at).toISOString() : null, result: e.result, comparison: e.state === "decided" ? experimentComparison(String(e.metric), e.result) : null })),
  };
}

/**
 * Usage and cost by provider: provider reports apart from the app's own estimates; ad spend in its own category.
 * The cost record is written once a day. What model, search and chat calls have cost since it was last written is
 * read from the calls themselves, in the rows the next record will hold, so no figure here waits a day for a charge
 * the provider has already reported. A call is in the record or after it, never in both.
 */
export async function costs(c: pg.PoolClient, now: Date) {
  const since = new Date(now.getTime() - 30 * DAY);
  const rows = await all(
    c,
    // Small charges are added up exactly (usage.usd) and rounded once, for display.
    `select provider, category, basis, currency, coalesce(usage->>'purpose', 'live') as purpose, sum(coalesce((usage->>'usd')::numeric * 100, amount_minor)) as amount, count(*) filter (where amount_minor is null)::int as unknown, count(*)::int as entries,
            sum(coalesce((usage->>'runs')::int, (usage->>'calls')::int, 0))::int as calls
       from ov.costs where period_end > $1 group by 1, 2, 3, 4, 5`,
    [since],
  );
  type Line = { provider: string; category: string; purpose: "live" | "gate" | "evaluation"; calls: number; basis: "provider_report" | "estimate"; currency: string; amountMinor: number | null; entriesWithUnknownAmount: number; entries: number };
  const lines = new Map<string, Line>();
  const keyOf = (x: { provider: string; category: string; basis: string; currency: string; purpose: string }) => [x.provider, x.category, x.basis, x.currency, x.purpose].join("|");
  for (const r of rows) {
    lines.set(keyOf(r), { provider: r.provider, category: r.category, purpose: r.purpose, calls: r.calls as number, basis: r.basis, currency: r.currency, amountMinor: r.amount === null ? null : Number(r.amount), entriesWithUnknownAmount: r.unknown, entries: r.entries });
  }
  // Since the record was last written (the same categories the collection names its period by).
  const last = await one<{ at: Date | null }>(c, `select max(period_end) as at from ov.costs where category in ('model', 'search', 'workflow', 'render', 'api')`);
  const from = last?.at && new Date(last.at) > since ? new Date(last.at) : since;
  const rates = ((await one(c, `select value from ov.settings where key = 'cost.rates'`))?.value ?? {}) as CostRates;
  for (const t of await aiUsageRows(c, from, now, rates)) {
    const u = t.usage as { purpose?: string; usd?: number; runs?: number; calls?: number };
    const x = { provider: t.provider, category: t.category, basis: t.basis ?? "estimate", currency: "USD", purpose: (u.purpose ?? "live") as Line["purpose"] };
    const amount = u.usd !== undefined ? u.usd * 100 : t.amount;
    const had = lines.get(keyOf(x));
    lines.set(keyOf(x), {
      ...x,
      calls: (had?.calls ?? 0) + (u.runs ?? u.calls ?? 0),
      amountMinor: amount === null ? (had?.amountMinor ?? null) : (had?.amountMinor ?? 0) + amount,
      entriesWithUnknownAmount: (had?.entriesWithUnknownAmount ?? 0) + (t.amount === null ? 1 : 0),
      entries: (had?.entries ?? 0) + 1,
    });
  }
  // Ad spend last, ordinary work before the private tests, then by category and provider.
  const rank = (x: Line) => [x.category === "ad_spend" ? 1 : 0, x.purpose === "live" ? 0 : 1] as const;
  const sorted = [...lines.values()].sort((p, q) => rank(p)[0] - rank(q)[0] || rank(p)[1] - rank(q)[1] || (p.category < q.category ? -1 : p.category > q.category ? 1 : 0) || (p.provider < q.provider ? -1 : p.provider > q.provider ? 1 : 0));
  return { since: since.toISOString(), recordedUntil: last?.at ? new Date(last.at).toISOString() : null, lines: sorted };
}

/**
 * What each configured model did in live work over the last 30 days (the model-selection pass, item 4): calls by tier
 * and outcome, the model the provider reported serving and whether that identity was verified, tokens and cost (an
 * estimate at the recorded rate, or unknown when no rate is recorded: never zero), cost per usable answer, where it
 * answered for a model that was unavailable or answered wrongly, answered work escalated to it, why demanding
 * work went to it, and tasks where switching did not help. Private gate runs are not live results and are left out;
 * the gate's certificates are shown as what each model is qualified for. No prompt, output or credential is read.
 */
export async function models(c: pg.PoolClient, now: Date) {
  const since = new Date(now.getTime() - 30 * DAY);
  const rates = ((await one(c, `select value from ov.settings where key = 'cost.rates'`))?.value ?? {}) as CostRates;
  const rows = await all(
    c,
    `select model_id, capability, coalesce(tier, 'untiered') as tier, status, coalesce(identity, 'unrecorded') as identity, evidence_class,
            count(*)::int as n, coalesce(sum(input_tokens), 0)::bigint as inp, coalesce(sum(output_tokens), 0)::bigint as outp,
            coalesce(sum(input_tokens) filter (where input_tokens >= ($2::jsonb->>model_id)::bigint), 0)::bigint as long_inp, coalesce(sum(output_tokens) filter (where input_tokens >= ($2::jsonb->>model_id)::bigint), 0)::bigint as long_outp,
            count(*) filter (where input_tokens is null or output_tokens is null)::int as no_usage,
            count(*) filter (where selection ? 'failoverFrom' and status in ('ok', 'defects'))::int as took_over,
            count(*) filter (where (selection ? 'escalatedFrom' or selection->'signals' @> '["escalated after a failed answer"]'::jsonb) and status in ('ok', 'defects'))::int as escalated,
            percentile_cont(0.5) within group (order by duration_ms)::int as p50_ms
       from ov.role_runs where purpose = 'live' and created_at > $1
      group by 1, 2, 3, 4, 5, 6`,
    [since, JSON.stringify(longContextStarts(rates))],
  );
  const served = await all(c, `select model_id, served_model_id, identity, count(*)::int as n from ov.role_runs where purpose = 'live' and created_at > $1 and served_model_id is distinct from model_id group by 1, 2, 3 order by n desc`, [since]);
  const why = await all(
    c,
    `select model_id, s as signal, count(*)::int as n from ov.role_runs, jsonb_array_elements_text(coalesce(selection->'signals', '[]'::jsonb)) s
      where purpose = 'live' and created_at > $1 and tier = 'demanding' group by 1, 2 order by n desc`,
    [since],
  );
  // Tasks that tried more than one model and got no usable answer from any of them: switching did not help.
  const failedSwitches = await all(
    c,
    `select models, count(*)::int as n from (
       select task_key, array_agg(distinct model_id order by model_id) as models from ov.role_runs
        where purpose = 'live' and created_at > $1 and task_key is not null group by task_key
       having count(distinct model_id) > 1 and count(*) filter (where status in ('ok', 'defects')) = 0) t
      group by models order by n desc limit 10`,
    [since],
  );
  const certs = await all(c, `select model_id, capability, tier from ov.model_certificates where valid group by 1, 2, 3 order by 1, 2, 3`);
  // Configurations barred from live use because seller recruitment got past them in the recruitment evaluation.
  // Named by role where the role's recorded instructions match (one capability can hold several roles).
  const barred = await all(
    c,
    `select mc.model_id, mc.capability, rv.role_id, min(mc.report->'disqualified'->>'at') as at
       from ov.model_certificates mc
       left join lateral (select v.role_id from ov.role_versions v where encode(sha256(convert_to(v.instructions, 'UTF8')), 'hex') = mc.instructions_hash limit 1) rv on true
      where mc.report ? 'disqualified' group by 1, 2, 3 order by 1, 2, 3`,
  );
  const ids = [...new Set([...rows.map((r) => String(r.model_id)), ...certs.map((r) => String(r.model_id)), ...barred.map((r) => String(r.model_id))])].sort();
  return {
    since: since.toISOString(),
    models: ids.map((id) => {
      const mine = rows.filter((r) => r.model_id === id);
      const sum = (f: (r: (typeof mine)[number]) => number) => mine.reduce((a, r) => a + f(r), 0);
      const calls = sum((r) => r.n);
      const usable = sum((r) => (r.status === "ok" ? r.n : 0));
      const inputTokens = sum((r) => Number(r.inp));
      const outputTokens = sum((r) => Number(r.outp));
      const rate = rates.models?.[id];
      const withoutUsage = sum((r) => r.no_usage);
      // Failed attempts are paid for too: the estimate covers every call with reported usage.
      const costMinor = rate ? Math.round(modelUsageMinor(rate, { inputTokens, outputTokens, longInputTokens: sum((r) => Number(r.long_inp)), longOutputTokens: sum((r) => Number(r.long_outp)) })) : null;
      const by = <K extends string>(key: (r: (typeof mine)[number]) => K) => mine.reduce<Record<string, number>>((a, r) => ((a[key(r)] = (a[key(r)] ?? 0) + r.n), a), {});
      return {
        modelId: id,
        calls,
        usable,
        byTier: by((r) => String(r.tier)),
        byOutcome: by((r) => String(r.status)),
        byIdentity: by((r) => String(r.identity)),
        byCapability: Object.entries(by((r) => String(r.capability))).map(([capability, n]) => ({ capability, calls: n, usable: mine.filter((r) => r.capability === capability && r.status === "ok").reduce((a, r) => a + r.n, 0) })),
        evidence: [...new Set(mine.map((r) => String(r.evidence_class)))],
        servedAs: served.filter((r) => r.model_id === id).map((r) => ({ served: (r.served_model_id as string | null) ?? null, identity: String(r.identity), calls: r.n })),
        inputTokens,
        outputTokens,
        callsWithoutUsage: withoutUsage,
        cost: { basis: rate ? ("estimate" as const) : ("unknown" as const), amountMinor: costMinor, rateSource: rate?.source ?? null, rateReadAt: rate?.readAt ?? null },
        costPerUsableMinor: costMinor !== null && usable > 0 ? costMinor / usable : null,
        medianMs: mine.length ? Math.round(mine.reduce((a, r) => a + r.p50_ms * r.n, 0) / Math.max(calls, 1)) : null,
        tookOver: sum((r) => r.took_over),
        escalatedTo: sum((r) => r.escalated),
        whyDemanding: why.filter((r) => r.model_id === id).slice(0, 4).map((r) => ({ signal: String(r.signal), calls: r.n })),
        certified: certs.filter((r) => r.model_id === id).map((r) => ({ capability: String(r.capability), tier: (r.tier as string | null) ?? "untiered" })),
        disqualified: barred.filter((r) => r.model_id === id).map((r) => ({ capability: String(r.capability), role: (r.role_id as string | null) ?? null, at: (r.at as string | null) ?? null })),
      };
    }),
    failedSwitches: failedSwitches.map((r) => ({ models: r.models as string[], tasks: r.n })),
  };
}

export async function exceptions(c: pg.PoolClient) {
  const rows = await all(c, `select id, kind, scope, summary, tried, if_no_answer, smallest_fix, created_at from ov.exceptions where state = 'open' order by created_at`);
  return rows.map((e) => {
    const fix = fixFor(e.kind, e.scope, e.smallest_fix);
    return { id: e.id, kind: e.kind, scope: e.scope, summary: e.summary, tried: e.tried, ifNoAnswer: e.if_no_answer, smallestFix: fix.text, link: fix.link, at: new Date(e.created_at).toISOString() };
  });
}

/** Accounts, their identity, grant, connection health and per-operation status. */
export async function connections(c: pg.PoolClient) {
  const accounts = await all(
    c,
    `select a.id, a.identity, a.channel, a.provider, a.display_name, a.external_id,
            g.id as grant_id, g.operations, g.exclusions, g.granted_at, g.expires_at, (select display_name from ov.users u where u.id = g.granted_by) as granted_by
       from ov.accounts a left join ov.grants g on g.account_id = a.id and g.revoked_at is null order by a.identity, a.channel, a.display_name`,
  );
  const auds = await all(c, `select id, name, account_id, lists, intents, verification from ov.audiences where account_id is not null and cardinality(lists) > 0 order by id`);
  const audiencesOf = (accountId: string) => auds.filter((x) => x.account_id === accountId).map((x) => audienceLine({ id: x.id, name: x.name, lists: x.lists, intents: x.intents, record: x.verification?.source ?? null, complete: x.verification?.complete === true }));
  const conns = await all(c, `select id, provider, identity, status, auth_kind, products, scopes, expires_at, last_checked_at, last_error from ov.connections order by provider, identity`);
  const caps = await all(c, `select operation, account_id, status, last_check_at, fix, restriction from ov.capability_status order by operation, account_id`);
  return {
    accounts: accounts.map((a) => ({ id: a.id, identity: a.identity, channel: a.channel, provider: a.provider, name: a.display_name, externalId: a.external_id, grant: a.grant_id ? { id: a.grant_id, operations: a.operations as string[], exclusions: parseExclusions(a.exclusions).list.map(exclusionLine), exclusionsUnreadable: parseExclusions(a.exclusions).invalid, audiences: audiencesOf(a.id), grantedAt: new Date(a.granted_at).toISOString(), expiresAt: a.expires_at ? new Date(a.expires_at).toISOString() : null, by: a.granted_by } : null })),
    connections: conns.map((x) => ({ id: x.id, provider: x.provider, identity: x.identity, status: x.status, authKind: x.auth_kind as string, products: (x.products ?? []) as string[], scopes: x.scopes, expiresAt: x.expires_at ? new Date(x.expires_at).toISOString() : null, lastCheckedAt: x.last_checked_at ? new Date(x.last_checked_at).toISOString() : null, lastError: x.last_error })),
    capabilities: caps.map((x) => ({ operation: x.operation, accountId: x.account_id, status: x.status, lastCheckAt: x.last_check_at ? new Date(x.last_check_at).toISOString() : null, fix: x.fix, restriction: x.restriction })),
  };
}

/** Shared instructions with the playbooks each one affects, and the CMO directions in force. */
export async function instructions(c: pg.PoolClient) {
  const rows = await all(c, `select i.id, i.scope, i.text, i.active, i.created_at, u.display_name as by from ov.shared_instructions i left join ov.users u on u.id = i.created_by order by i.active desc, i.created_at desc limit 50`);
  const playbooks = await all(c, `select family, name from ov.playbooks order by family, name`);
  const affected = (scope: string) => (scope === "global" ? playbooks : scope.startsWith("family:") ? playbooks.filter((p) => p.family === scope.slice(7)) : []).map((p) => `${p.family} · ${p.name}`);
  const directions = await all(c, `select d.id, d.text, d.status, d.created_at, u.display_name as by from ov.cmo_directions d left join ov.users u on u.id = d.created_by order by d.created_at desc limit 30`);
  return {
    shared: rows.map((r) => ({ id: r.id, scope: r.scope, text: r.text, active: r.active, at: new Date(r.created_at).toISOString(), by: r.by, affectedPlaybooks: affected(r.scope) })),
    directions: directions.map((d) => ({ id: d.id, text: d.text, status: d.status, at: new Date(d.created_at).toISOString(), by: d.by })),
  };
}

/** Staff lists that steer discovery, each with who last changed it (task 19). */
export async function staffLists(c: pg.PoolClient) {
  const rows = await all(c, `select l.key, l.items, l.updated_at, u.display_name as by from ov.staff_lists l left join ov.users u on u.id = l.updated_by`);
  return STAFF_LISTS.map((d) => {
    const r = rows.find((x) => x.key === d.key);
    return { key: d.key, title: d.title, help: d.help, kind: d.kind, maxItems: d.maxItems, items: Array.isArray(r?.items) ? (r!.items as unknown[]).map(String) : [], at: r ? new Date(r.updated_at).toISOString() : null, by: (r?.by as string | null) ?? null };
  });
}

/**
 * Setup settings (Settings → Brand and sender, Accounts → AI providers and models): each one's value, what reads it, who last
 * set it, and what is waiting on it now (the open "Needs attention" items it would close). None holds a credential.
 */
export async function setupSettings(c: pg.PoolClient) {
  const rows = await all(c, `select key, value, updated_at from ov.settings where key = any($1)`, [SETUP_SETTINGS.map((d) => d.key)]);
  const by = await all(c, `select distinct on (a.subject) a.subject, u.display_name from ov.audit_log a left join ov.users u on u.id::text = a.actor where a.action = 'setup_setting.set' order by a.subject, a.id desc`);
  const open = await all(c, `select kind, scope, summary from ov.exceptions where state = 'open' and (kind = 'outreach_sender_identity' or (kind = 'setup_setting' and scope like 'ai.panel.models:%') or (kind = 'media_setup' and scope = 'media:brand_kit')) order by created_at`);
  return SETUP_SETTINGS.map((d) => {
    const r = rows.find((x) => x.key === d.key);
    const waiting = open.filter((e) => e.kind === { "outreach.sender": "outreach_sender_identity", "ai.panel.models": "setup_setting", "brand.kit.legiit": "media_setup" }[d.key]).map((e) => String(e.summary));
    return { key: d.key, title: d.title, neededFor: d.neededFor, help: d.help, set: !!r, value: (r?.value ?? null) as unknown, at: r ? new Date(r.updated_at).toISOString() : null, by: (by.find((x) => x.subject === d.key)?.display_name as string | null) ?? null, waiting };
  });
}

/** Visits sources staff can name in an outage, and the outages confirmed so far (newest first). */
export async function visitOutages(c: pg.PoolClient) {
  const sources = (await all(c, `select distinct source from ov.visit_coverage union select distinct source from ov.visit_source_sites union select 'tag' order by 1`)).map((r) => String(r.source));
  const recent = await all(c, `select source, site, from_at, to_at, basis->>'reason' as reason, recorded_at from ov.visit_coverage where status = 'outage' order by recorded_at desc, id desc limit 10`);
  return {
    sources,
    recent: recent.map((r) => ({ source: String(r.source), site: (r.site as string | null) ?? null, from: new Date(r.from_at).toISOString(), to: new Date(r.to_at).toISOString(), reason: String(r.reason ?? ""), at: new Date(r.recorded_at).toISOString() })),
  };
}

/**
 * The facts ledger: every fact with what it says (a claim's statement, an event's title and start), its status, its
 * source page, when that page last confirmed it and the verification note. Staff-recorded ones come first, newest
 * first; the products are the choices an event can name.
 */
export async function facts(c: pg.PoolClient) {
  const rows = await all(
    c,
    `select f.key, f.value, f.status, f.sources, f.verified_at, f.note, u.display_name as by
       from ov.facts f left join ov.users u on u.id::text = f.sources->0->>'recordedBy'
      order by coalesce(f.sources->0 ? 'recordedBy', false) desc, f.sources->0->>'recordedAt' desc nulls last, f.key limit 200`,
  );
  const products = await all(c, `select id, name from ov.products order by name`);
  const audiences = await all(c, `select id, name from ov.audiences where cardinality(lists) > 0 order by name`);
  const text = (k: string, v: any): string => {
    const t = k.startsWith("event.") ? v?.title : (v?.statement ?? v?.title ?? v?.name);
    return typeof t === "string" ? t : JSON.stringify(v ?? null).slice(0, 200);
  };
  const iso = (x: unknown) => (typeof x === "string" && !Number.isNaN(Date.parse(x)) ? new Date(x).toISOString() : null);
  return {
    list: rows.map((r) => {
      const src = Array.isArray(r.sources) && r.sources[0] && typeof r.sources[0] === "object" ? r.sources[0] : {};
      const url = [src.url, r.value?.url, r.value?.source].find((u): u is string => typeof u === "string" && /^https?:\/\//i.test(u)) ?? null;
      return {
        key: String(r.key),
        kind: r.key.startsWith("event.") ? ("event" as const) : r.key.startsWith("claim.") ? ("claim" as const) : ("other" as const),
        text: text(r.key, r.value),
        startsAt: r.key.startsWith("event.") && typeof r.value?.startsAt === "string" ? (r.value.startsAt as string) : null,
        status: String(r.status),
        sourceUrl: url,
        finalUrl: typeof src.finalUrl === "string" && src.finalUrl !== url ? (src.finalUrl as string) : null,
        lastVerified: r.verified_at ? new Date(r.verified_at).toISOString() : null,
        lastRead: iso(src.readAt),
        recordedBy: typeof src.recordedBy === "string" ? (r.by ?? "unknown") : null,
        recordedAt: iso(src.recordedAt),
        note: r.note as string | null,
      };
    }),
    products: products.map((p) => ({ id: String(p.id), name: String(p.name) })),
    audiences: audiences.map((a) => ({ id: String(a.id), name: String(a.name) })),
  };
}

export async function priorities(c: pg.PoolClient) {
  const p = await one(c, `select version, record, set_at, (select display_name from ov.users u where u.id = p.set_by) as by from ov.priorities p order by version desc limit 1`);
  return p ? { version: p.version, record: p.record, setAt: new Date(p.set_at).toISOString(), by: p.by } : null;
}

export async function people(c: pg.PoolClient) {
  const rows = await all(c, `select u.id, u.email, u.display_name, u.is_owner, u.active, u.mfa_enrolled, coalesce(array_agg(r.role order by r.role) filter (where r.role is not null), '{}') as roles from ov.users u left join ov.user_roles r on r.user_id = u.id group by u.id order by u.is_owner desc, u.display_name`);
  return rows.map((u) => ({ id: u.id, email: u.email, name: u.display_name, isOwner: u.is_owner, active: u.active, mfaEnrolled: u.mfa_enrolled, roles: u.roles as string[] }));
}

export async function touches(c: pg.PoolClient, now: Date) {
  return humanTouch(c, new Date(now.getTime() - 7 * DAY), now);
}

/** Inspect one campaign (work order): its evidence, assets, actions, receipts and results. */
export async function workOrder(c: pg.PoolClient, id: string) {
  const w = await one(c, `select * from ov.work_orders where id = $1`, [id]);
  if (!w) return null;
  const opp = w.opportunity_id ? await one(c, `select id, family, origin, angle, products, objective, score_value, components, decision, deadline, meta from ov.opportunities where id = $1`, [w.opportunity_id]) : null;
  const assets = await all(c, `select v.id, v.version, a.kind, a.channel, v.content, v.quality, v.quality_passed, v.claims, v.created_at from ov.asset_versions v join ov.assets a on a.id = v.asset_id where a.work_order_id = $1 order by v.created_at`, [id]);
  const actions = await all(c, `select id, channel, operation, kind, state, state_reason, public_url, external_id, submitted_at, verified_at, evidence_class from ov.actions where work_order_id = $1 order by created_at`, [id]);
  const receipts = actions.length ? await all(c, `select action_id, kind, evidence, external_id, evidence_class, observed_at from ov.receipts where action_id = any($1::uuid[]) order by observed_at`, [actions.map((a) => a.id)]) : [];
  const visits = await all(c, `select v.destination_group, v.visitor_status, count(*) filter (where v.filter_reason is null)::int as n, count(*) filter (where v.filter_reason is null and v.qualified)::int as q from ov.visits v join ov.actions a on a.id = v.action_id where a.work_order_id = $1 and v.counted group by 1, 2`, [id]);
  return { workOrder: w, opportunity: opp, assets, media: (await mediaOf(c, [id])).get(id) ?? [], actions, receipts, visits };
}

/** A rendered image or video of a work order, as shown to signed-in people through /media/<id>. */
export interface MediaView {
  id: string;
  kind: "image" | "video";
  width: number;
  height: number;
  /** The words drawn on it: the text alternative of an image. */
  words: string;
}

/** The files these work orders carry now. Earlier renders of the same work are left out. */
export async function mediaOf(c: pg.PoolClient, workOrderIds: readonly string[]): Promise<Map<string, MediaView[]>> {
  const out = new Map<string, MediaView[]>();
  if (!workOrderIds.length) return out;
  const rows = await all(
    c,
    `select distinct on (m.work_order_id, m.form) m.id, m.work_order_id, m.kind, m.width, m.height, m.image_text
       from ov.media_assets m where m.work_order_id = any($1::uuid[]) order by m.work_order_id, m.form, m.created_at desc`,
    [[...workOrderIds]],
  );
  for (const r of rows) {
    const key = String(r.work_order_id);
    out.set(key, [...(out.get(key) ?? []), { id: String(r.id), kind: r.kind as MediaView["kind"], width: Number(r.width), height: Number(r.height), words: (r.image_text as string[]).join(". ") }]);
  }
  return out;
}

/** Where a rendered file is stored, for the signed-in media route; null when there is none. */
export async function mediaFile(c: pg.PoolClient, id: string) {
  const r = await one(c, `select storage_key, content_type, sha256 from ov.media_assets where id = $1`, [id]);
  return r ? { key: String(r.storage_key), contentType: String(r.content_type), sha256: String(r.sha256) } : null;
}

export async function decisionItem(c: pg.PoolClient, s: WebSession, id: string) {
  const list = await decisionsWaiting(c, s);
  const found = list.find((d) => d.id === id);
  if (found) {
    const wo = found.action ? await one(c, `select work_order_id from ov.actions where id = $1`, [found.action.id]) : null;
    const media = wo?.work_order_id ? ((await mediaOf(c, [String(wo.work_order_id)])).get(String(wo.work_order_id)) ?? []) : [];
    return { waiting: true as const, item: found, media, history: await decisionHistory(c, id) };
  }
  const row = await one(c, `select id, title, summary, state, preview, requested_at, resolved_at from ov.decision_items where id = $1`, [id]);
  return row ? { waiting: false as const, row, history: await decisionHistory(c, id) } : null;
}

async function decisionHistory(c: pg.PoolClient, itemId: string) {
  const rows = await all(c, `select d.verdict, d.covers, d.step_up, d.decided_at, d.note, u.display_name as by from ov.approval_decisions d join ov.users u on u.id = d.decider_user_id where d.decision_item_id = $1 order by d.decided_at`, [itemId]);
  return rows.map((r) => ({ verdict: r.verdict, kinds: (r.covers as Array<{ kind: string }>).map((x) => x.kind), stepUp: r.step_up, at: new Date(r.decided_at).toISOString(), note: r.note, by: r.by }));
}

export interface Stage {
  key: string;
  label: string;
  state: "done" | "pending";
  evidence: string | null;
  waitingOn: string | null;
  /** The class of the evidence a done stage rests on (live only from production); null while pending. */
  evidenceClass: EvidenceClass | null;
}

const OPERATIONS = new Map(ADAPTERS.flatMap((a) => a.operations.map((o) => [o.id, o] as const)));

/**
 * Activation (brief section 1, OD-28; plan section 19): on one account, a grant covering an outbound operation, that
 * operation's read-only check passed on that account (implemented but unverified until its first real action is
 * confirmed counts as passed), and every model capability the operation's work needs certified now by the private
 * gate. A grant on one account and a check on another, a check on an operation the grant does not cover, or a
 * certificate for an unrelated capability activate nothing.
 */
export async function activationProof(c: pg.PoolClient, now: Date): Promise<{ done: boolean; evidence: string | null; waitingOn: string | null }> {
  const granted = (await one(c, `select count(*)::int n from ov.grants where revoked_at is null and (expires_at is null or expires_at > $1)`, [now]))!.n;
  if (!granted) return { done: false, evidence: null, waitingOn: "an account grant" };
  const rows = await all(
    c,
    `select distinct g.account_id, o.op from ov.grants g cross join lateral unnest(g.operations) as o(op)
       join ov.capability_status s on s.operation = o.op and s.account_id = g.account_id
      where g.revoked_at is null and (g.expires_at is null or g.expires_at > $1) and s.status = any($2)
      order by g.account_id, o.op`,
    [now, [...USABLE_CAPABILITY]],
  );
  const work = rows.flatMap((r) => {
    const spec = OPERATIONS.get(String(r.op));
    const kinds = spec && !spec.isRead ? spec.actionKinds.filter((k) => CAPABILITIES_BY_KIND[k]) : [];
    return kinds.length ? [{ account: String(r.account_id), op: String(r.op), kinds }] : [];
  });
  if (!work.length) return { done: false, evidence: null, waitingOn: "a passing per-operation check on a granted operation" };
  const certified = await certifiedCapabilities(c, work.flatMap((w) => w.kinds.flatMap((k) => CAPABILITIES_BY_KIND[k]!)));
  const missing = (k: ActionKind) => CAPABILITIES_BY_KIND[k]!.filter((cap) => !certified.has(cap));
  const active = work.map((w) => ({ ...w, kinds: w.kinds.filter((k) => !missing(k).length) })).filter((w) => w.kinds.length);
  if (!active.length) {
    const near = work.flatMap((w) => w.kinds.map((k) => ({ ...w, kind: k, missing: missing(k) }))).sort((a, b) => a.missing.length - b.missing.length)[0]!;
    return { done: false, evidence: null, waitingOn: `models certified by the private model gate for ${near.kind.replace(/_/g, " ")} work on ${near.account}: ${near.missing.join(", ")}` };
  }
  const caps = [...new Set(active.flatMap((w) => w.kinds.flatMap((k) => CAPABILITIES_BY_KIND[k]!)))].sort();
  return { done: true, evidence: `${active.map((w) => `${w.account}: ${w.op} (${w.kinds.join(", ")})`).join("; ")} (granted, per-operation check passed, models certified for ${caps.join(", ")})`, waitingOn: null };
}

/**
 * Real delivery: a live action of a kind activation covers, verified (or confirmed delivered where the result is not
 * public), on an account whose grant covered its operation when it was submitted, from an asset version whose every
 * recorded model certificate had passed the gate by then and which together cover the capabilities that kind needs.
 */
async function firstQualifyingDelivery(c: pg.PoolClient) {
  return one(
    c,
    `with q as (
       select a.id, a.channel, a.kind, a.operation, a.account_id, a.verified_at, coalesce(a.submitted_at, a.verified_at) as at,
              array_remove(array_prepend(v.model_cert_hash, array(select jsonb_array_elements_text(case when jsonb_typeof(v.inputs->'certs') = 'array' then v.inputs->'certs' else '[]'::jsonb end))), null) as certs
         from ov.actions a join ov.asset_versions v on v.id = a.asset_version_id
        where a.state in ('verified', 'delivered_not_public') and a.evidence_class = 'live' and a.kind in (select jsonb_object_keys($1::jsonb))
          and exists (select 1 from ov.grants g where g.account_id = a.account_id and a.operation = any(g.operations)
                       and g.granted_at <= coalesce(a.submitted_at, a.verified_at) and (g.revoked_at is null or g.revoked_at > coalesce(a.submitted_at, a.verified_at))))
     select q.* from q
      where not exists (select 1 from unnest(q.certs) as h(hash) where not exists (select 1 from ov.model_certificates m where m.cert_hash = h.hash and m.passed_at <= q.at))
        and not exists (select 1 from jsonb_array_elements_text($1::jsonb -> q.kind) as need(cap)
                         where not exists (select 1 from ov.model_certificates m where m.capability = need.cap and m.cert_hash = any(q.certs)))
      order by q.verified_at limit 1`,
    [JSON.stringify(CAPABILITIES_BY_KIND)],
  );
}

export type ComparisonVerdict = "improved" | "losing" | "inconclusive";
export interface Comparison {
  verdict: ComparisonVerdict;
  metric: string;
  baseline: { mean: number | null; n: number };
  value: { mean: number | null; n: number };
  direction: "up" | "down" | "level" | null;
  size: { absolute: number; relative: number | null } | null;
  label: string;
}

const fixed = (x: number) => x.toFixed(2);

/**
 * A decided experiment's measured comparison (src/engine/pipeline/country-trials.ts records it): its metric, the
 * baseline and the trial's value per item with their sample sizes, the direction and the size of the difference.
 * Improved only when the trial was kept and its decision recorded a significant rise on the recorded minimum sample
 * (`improvement: "improved"`, concludeTrial) above a measured baseline; losing when it was stopped; inconclusive when
 * kept without a measured baseline, without a rise, or with a rise too small to be told from noise.
 */
export function experimentComparison(metricOfRecord: string, result: Record<string, any> | null): Comparison | null {
  if (!result || typeof result.scale !== "boolean") return null;
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  const metric = String(result.metric ?? metricOfRecord);
  const tm = num(result.trialMean);
  const bm = num(result.baselineMean);
  const n = num(result.n) ?? 0;
  const bn = num(result.baselineN) ?? 0;
  const measured = tm !== null && bm !== null && n > 0 && bn > 0;
  const direction = measured ? (tm! > bm! ? "up" : tm! < bm! ? "down" : "level") : null;
  const size = measured ? { absolute: tm! - bm!, relative: bm !== 0 ? (tm! - bm!) / Math.abs(bm!) : null } : null;
  const significant = result.improvement === "improved";
  const verdict: ComparisonVerdict = result.scale === false ? "losing" : measured && direction === "up" && significant ? "improved" : "inconclusive";
  const compared = measured
    ? `${metric} ${fixed(tm!)} per item against baseline ${fixed(bm!)} per item (n=${n} vs ${bn}): ${direction === "level" ? "level" : `${direction} ${fixed(Math.abs(size!.absolute))}${size!.relative === null ? "" : ` (${size!.absolute >= 0 ? "+" : "-"}${Math.round(Math.abs(size!.relative) * 100)}%)`}`}`
    : `${metric}: ${tm === null || n === 0 ? "no measured value" : `${fixed(tm)} per item (n=${n})`} and ${bm === null || bn === 0 ? "no measured baseline" : `baseline ${fixed(bm)} per item (n=${bn})`}`;
  const label = verdict === "improved" ? compared : verdict === "losing" ? `losing (${compared}; stopped: ${result.why ?? "not kept"})` : `inconclusive (${compared}${measured && direction === "up" && !significant ? "; the rise is not significant on the recorded sample" : ""})`;
  return { verdict, metric, baseline: { mean: bm, n: bn }, value: { mean: tm, n }, direction, size, label };
}

/**
 * Operating stages (plan sections 14 and 19), each from database evidence alone, with the class of that evidence. A
 * pending stage says what it is waiting on; none is shown as done before its evidence exists. Current health (the
 * pulse and the monitor now) is in status(), apart from these proofs. "Built and tested" is recorded by the build and
 * deploy reports, outside the database.
 */
export async function stages(c: pg.PoolClient, now: Date): Promise<Stage[]> {
  const env = await one(c, `select name, target_kind, created_at from ov.env_identity where id = 1`);
  const envClass = evidenceClassOfEnv(env?.name ?? null);
  const production = env?.name === "production";
  const activation = await activationProof(c, now);
  const unattended = await unattendedProof(c);
  const live = await firstQualifyingDelivery(c);
  // Measured: a live delivered action has a reported result (a null value means not reported) or a live visit.
  const measured = await one(
    c,
    `select min(at) as at from (
       select min(m.observed_at) at from ov.action_metrics m join ov.actions a on a.id = m.action_id
        where m.evidence_class = 'live' and m.value is not null and a.state in ('verified', 'delivered_not_public')
       union all select min(v.occurred_at) from ov.visits v where v.evidence_class = 'live' and v.filter_reason is null) x`,
  );
  // Adapted: a lesson learned from live results applied to work that was then delivered live.
  const adapted = await one(
    c,
    `select la.applied_at from ov.lesson_applications la join ov.lessons l on l.id = la.lesson_id join ov.actions a on a.work_order_id = la.work_order_id
      where l.evidence_class = 'live' and a.state in ('verified', 'delivered_not_public') and a.evidence_class = 'live' order by la.applied_at limit 1`,
  );
  const decided = await all(c, `select subject, metric, decision_at, result from ov.experiments where state = 'decided' and result is not null order by decision_at`);
  const compared = decided.map((e) => ({ subject: String(e.subject ?? "experiment"), at: e.decision_at, cmp: experimentComparison(String(e.metric), e.result) })).filter((e) => e.cmp);
  const improved = production ? compared.find((e) => e.cmp!.verdict === "improved") : undefined;
  const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);
  const st = (key: string, label: string, done: boolean, evidence: string | null, waitingOn: string, evidenceClass: EvidenceClass | null): Stage => ({ key, label, state: done ? "done" : "pending", evidence: done ? evidence : null, waitingOn: done ? null : waitingOn, evidenceClass: done ? evidenceClass : null });
  const liveOnly = production ? "" : ` (this ${env?.name ?? "uninstalled"} installation records ${envClass} evidence, never live)`;
  const notYet = compared.filter((e) => e.cmp!.verdict !== "improved" || !production).map((e) => `${e.subject}: ${e.cmp!.label}`);
  return [
    st("deployed", "Deployed", !!env, env ? `${env.name} installed ${iso(env.created_at)} (${env.target_kind === "real" ? "real providers" : "emulators"})` : null, "the deploy command", envClass),
    st("activated", "Activated", activation.done, activation.evidence, activation.waitingOn ?? "", envClass),
    st("unattended", "Unattended operation verified", unattended.done, unattended.evidence, unattended.waitingOn ?? "", unattended.evidenceClass),
    st("delivery", "Real delivery verified", !!live, live ? `${live.account_id}: ${live.operation} (${live.kind}) on ${live.channel}, verified ${iso(live.verified_at)}` : null, `the first real delivery confirmed independently, as live evidence, from a granted account with certified models${liveOnly}`, "live"),
    st("measurement", "Measurement", !!measured?.at, measured?.at ? `first measured results ${iso(measured.at)}` : null, `results maturing on a delivered item, as live evidence${liveOnly}`, "live"),
    st("adaptation", "Adaptation verified", !!adapted, adapted ? `a lesson from live results applied to delivered work ${iso(adapted.applied_at)}` : null, `a lesson from verified live results applied to later work${liveOnly}`, "live"),
    st(
      "improvement", "Improvement measured", !!improved,
      improved ? `${improved.subject}: ${improved.cmp!.label}, decided ${iso(improved.at)}` : null,
      production
        ? `a measured comparison showing an improvement${notYet.length ? `; so far ${notYet.join("; ")}` : ": a comparison reaching the sample its own data requires"}`
        : `a measured comparison showing an improvement on live evidence${liveOnly}${notYet.length ? `; recorded here: ${notYet.join("; ")}` : ""}`,
      "live",
    ),
  ];
}

export async function isolatedJobClasses(c: pg.PoolClient) {
  const rows = await all(c, `select job_class, isolated_at, reason from ov.job_class_isolation where released_at is null order by isolated_at`);
  return rows.map((r) => ({ jobClass: r.job_class as string, isolatedAt: new Date(r.isolated_at).toISOString(), reason: r.reason as string }));
}

/**
 * The dead-letter list (plan section 11): jobs that ran out of attempts, newest first, each with its last error and
 * what it was working on. An operator can replay one; a dispatch whose action has since been evaluated again (it
 * resumes by itself after the class's retry cap) is marked so, since replaying it would change nothing.
 */
export async function deadJobs(c: pg.PoolClient) {
  const total = Number((await one(c, `select count(*)::int n from ov.jobs where state = 'dead'`))!.n);
  const rows = await all(
    c,
    `select j.id, j.class, j.payload, j.last_error, j.updated_at, j.replays, a.dispatch_seq, a.state as action_state
       from ov.jobs j left join ov.actions a on j.class = 'dispatch' and a.id::text = j.payload->>'actionId'
      where j.state = 'dead' order by j.updated_at desc limit 50`,
  );
  const subjectKeys = ["actionId", "workOrderId", "sourceId", "opportunityId", "proposalId", "campaignId", "family", "channel"] as const;
  return {
    total,
    jobs: rows.map((r) => {
      const p = (r.payload ?? {}) as Record<string, unknown>;
      const subject = subjectKeys.filter((k) => p[k] !== undefined && p[k] !== null).map((k) => `${k} ${String(p[k])}`).join(" · ");
      const resumed = r.class === "dispatch" && r.dispatch_seq !== null && p.seq !== undefined && Number(p.seq) !== Number(r.dispatch_seq);
      return { id: r.id as string, jobClass: r.class as string, subject, error: String(r.last_error ?? "").slice(0, 300), diedAt: new Date(r.updated_at).toISOString(), replays: Number(r.replays), resumedAlready: resumed };
    }),
  };
}

/** URL-level tickets for Legiit's developers (SEO defects, site fixes): Overvoid never edits legiit.com itself. */
export async function tickets(c: pg.PoolClient, limit = 100) {
  // A new service that only waits for its page check comes last: it is no defect, and there are many of them.
  const rows = await all(c, `select id, family, url, kind, detail, created_at from ov.tickets where state = 'open' order by (kind = 'unverified_destination'), created_at desc limit $1`, [limit]);
  return rows.map((r) => ({ id: r.id, family: r.family, url: r.url, kind: r.kind, detail: r.detail, at: new Date(r.created_at).toISOString() }));
}

/** Approved and managed paid campaigns: the approved maximum, the cap the platform enforces, spend and end date. */
export async function purchases(c: pg.PoolClient) {
  const rows = await all(
    c,
    `select m.id, m.platform, m.account_id, m.origin, m.state, m.state_reason, m.currency, m.approved_max_minor, m.enforced_cap_minor, m.spend_minor, m.spend_reported_at, m.ends_at, m.launch_action_id,
            a.id is not null and ${REVOKED_SQL("a")} as revoked
       from ov.managed_campaigns m left join ov.actions a on a.id = m.launch_action_id order by m.created_at desc limit 50`,
  );
  return rows.map((r) => ({
    id: r.id,
    launchActionId: (r.launch_action_id as string | null) ?? null,
    revoked: r.revoked === true,
    platform: r.platform,
    accountId: r.account_id,
    origin: r.origin,
    state: r.state,
    reason: r.state_reason,
    currency: r.currency ?? "USD",
    approvedMaxMinor: r.approved_max_minor === null ? null : Number(r.approved_max_minor),
    enforcedCapMinor: r.enforced_cap_minor === null ? null : Number(r.enforced_cap_minor),
    spendMinor: r.spend_minor === null ? null : Number(r.spend_minor),
    spendReportedAt: r.spend_reported_at ? new Date(r.spend_reported_at).toISOString() : null,
    endsAt: r.ends_at ? new Date(r.ends_at).toISOString() : null,
  }));
}

/**
 * Approved ads that can be spending right now, whatever is paused: a pause holds Overvoid's own work and never stops a
 * campaign already running on the platform, which keeps spending within its platform-enforced cap until its end date.
 * Each says what it may still spend and how to stop it: an Overvoid launch by revoking its purchase approval (the
 * monitor then pauses it at the platform, also while everything is paused); any other managed campaign on the
 * platform itself. Launches already sent whose outcome is not yet known are included.
 */
export async function runningAds(c: pg.PoolClient) {
  const rows = await all(
    c,
    `select m.id, m.platform, m.account_id, acc.display_name as account_name, m.external_campaign_id, m.origin, m.currency, m.approved_max_minor, m.enforced_cap_minor, m.spend_minor, m.spend_reported_at, m.ends_at,
            m.launch_action_id, m.stop_action_id, 'running' as phase, a.id is not null and ${REVOKED_SQL("a")} as revoked, m.created_at
       from ov.managed_campaigns m left join ov.actions a on a.id = m.launch_action_id left join ov.accounts acc on acc.id = m.account_id
      where m.state = 'active'
     union all
     select null, a.channel, a.account_id, acc.display_name, null, 'created', v.currency, v.max_total_minor, v.max_total_minor - v.reserve_minor, null, null, v.ends_at,
            a.id, null, 'launching', ${REVOKED_SQL("a")}, a.created_at
       from ov.actions a join ov.paid_proposal_versions v on v.id::text = a.payload->>'proposalVersionId' left join ov.accounts acc on acc.id = a.account_id
      where a.kind = 'paid_launch' and a.state in ('dispatching', 'submitted', 'uncertain', 'verified')
        and not exists (select 1 from ov.managed_campaigns m where m.launch_action_id = a.id)
      order by created_at desc limit 100`,
  );
  return rows.map((r) => ({
    id: (r.id as string | null) ?? null,
    platform: r.platform as string,
    accountId: r.account_id as string,
    accountName: (r.account_name as string | null) ?? null,
    externalCampaignId: (r.external_campaign_id as string | null) ?? null,
    origin: r.origin as string,
    phase: r.phase as "running" | "launching",
    currency: (r.currency as string | null) ?? "USD",
    approvedMaxMinor: r.approved_max_minor === null ? null : Number(r.approved_max_minor),
    enforcedCapMinor: r.enforced_cap_minor === null ? null : Number(r.enforced_cap_minor),
    spendMinor: r.spend_minor === null ? null : Number(r.spend_minor),
    spendReportedAt: r.spend_reported_at ? new Date(r.spend_reported_at).toISOString() : null,
    endsAt: r.ends_at ? new Date(r.ends_at).toISOString() : null,
    launchActionId: (r.launch_action_id as string | null) ?? null,
    revoked: r.revoked === true,
    stopping: !!r.stop_action_id || r.revoked === true,
    stop: (r.launch_action_id ? "revoke" : "platform") as "revoke" | "platform",
  }));
}

/**
 * Approved purchases not yet running as a managed campaign: waiting to launch, being launched, or sent with the
 * outcome still unconfirmed. Each stays listed until the platform's answer is known, with any revocation shown.
 */
export async function approvedLaunches(c: pg.PoolClient) {
  const rows = await all(
    c,
    `select a.id, a.channel, a.account_id, a.state, a.state_reason, a.wake_at, v.max_total_minor, v.currency, v.ends_at, ${REVOKED_SQL("a")} as revoked
       from ov.actions a
       join ov.paid_proposal_versions v on v.id::text = a.payload->>'proposalVersionId'
      where a.kind = 'paid_launch'
        and a.state in ('eligible', 'scheduled', 'deferred', 'pending_review', 'dispatching', 'submitted', 'uncertain', 'verified', 'unverified')
        and exists (select 1 from ov.approval_decisions d where d.decision_item_id = a.decision_item_id and d.verdict = 'approve' and d.covers @> '[{"kind": "purchase"}]'::jsonb)
        and not exists (select 1 from ov.managed_campaigns m where m.launch_action_id = a.id)
      order by a.created_at desc limit 50`,
  );
  return rows.map((r) => ({
    actionId: r.id as string,
    platform: r.channel as string,
    accountId: r.account_id as string,
    state: r.state as string,
    reason: (r.state_reason as string | null) ?? null,
    due: r.wake_at ? new Date(r.wake_at).toISOString() : null,
    currency: (r.currency as string | null) ?? "USD",
    approvedMaxMinor: r.max_total_minor === null ? null : Number(r.max_total_minor),
    endsAt: r.ends_at ? new Date(r.ends_at).toISOString() : null,
    revoked: r.revoked === true,
  }));
}

/**
 * Every action in a period, for the activity export (a CSV for a person). Delivery states, pending checks, failures
 * and waiting decisions stay in their own column with the evidence class beside them, so imports, exports and verified
 * delivery are never mixed (brief section 6).
 */
export async function activityExport(c: pg.PoolClient, from: Date, to: Date) {
  const rows = await all(
    c,
    `select a.id, a.created_at, a.updated_at, a.channel, a.operation, a.kind, a.state, a.state_reason, a.evidence_class, a.public_url, a.external_id,
            a.submitted_at, a.verified_at, w.family, w.angle, w.id as work_order_id, w.destination_url, acc.display_name as account
       from ov.actions a left join ov.work_orders w on w.id = a.work_order_id left join ov.accounts acc on acc.id = a.account_id
      where a.updated_at > $1 and a.updated_at <= $2 order by a.updated_at desc limit 10000`,
    [from, to],
  );
  const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);
  return rows.map((r) => ({
    actionId: r.id as string,
    updatedAt: iso(r.updated_at),
    channel: r.channel as string,
    operation: r.operation as string,
    kind: r.kind as string,
    state: r.state as string,
    reason: (r.state_reason as string | null) ?? null,
    evidence: r.evidence_class as string,
    account: (r.account as string | null) ?? null,
    family: (r.family as string | null) ?? null,
    angle: (r.angle as string | null) ?? null,
    destination: (r.destination_url as string | null) ?? null,
    publicUrl: (r.public_url as string | null) ?? null,
    externalId: (r.external_id as string | null) ?? null,
    submittedAt: iso(r.submitted_at),
    verifiedAt: iso(r.verified_at),
    workOrderId: (r.work_order_id as string | null) ?? null,
  }));
}

/** One article version with the facts it cites, for a structured CMS export; null when it is not an article. */
export async function cmsSource(c: pg.PoolClient, workOrderId: string, versionId: string) {
  const w = await one(c, `select id, family, angle, channel, destination_url, mention_target, meta from ov.work_orders where id = $1`, [workOrderId]);
  if (!w) return null;
  const v = await one(c, `select v.id, v.version, v.content, v.quality_passed, v.claims, v.created_at, a.kind from ov.asset_versions v join ov.assets a on a.id = v.asset_id where v.id = $1 and a.work_order_id = $2`, [versionId, workOrderId]);
  if (!v || v.kind !== "article") return null;
  const cited = (v.claims as string[]).length ? await all(c, `select key, value, status, sources from ov.facts where key = any($1::text[]) order by key`, [v.claims]) : [];
  const delivered = !!(await one(c, `select 1 from ov.actions where work_order_id = $1 and state in ('verified', 'delivered_not_public') limit 1`, [workOrderId]));
  return {
    workOrder: { id: w.id as string, family: w.family as string, angle: w.angle as string, channel: w.channel as string, destinationUrl: (w.destination_url as string | null) ?? null, mentionTarget: (w.mention_target as string | null) ?? null, language: (w.meta?.language as string | undefined) ?? null },
    version: { id: v.id as string, version: Number(v.version), content: (v.content ?? {}) as Record<string, any>, qualityPassed: !!v.quality_passed, createdAt: new Date(v.created_at as string).toISOString() },
    facts: cited.map((f) => ({ key: f.key as string, value: f.value, status: f.status as string, sources: (f.sources ?? []) as Array<{ url?: string; readAt?: string }> })),
    delivered,
  };
}
