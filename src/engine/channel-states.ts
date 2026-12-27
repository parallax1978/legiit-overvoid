/**
 * Where Overvoid may publish or send today, one line per channel, from records only: the accounts that exist, what
 * each is allowed to do, whether that operation passed its check, and what is paused. The strategy and the campaign
 * planner are given this list so they ask for what is missing and never plan on a channel as if it were open.
 *
 * A channel is listed when Overvoid has an operation that publishes or sends original work there by itself (a post,
 * an article, a page, a newsletter, a first email). Left out: channels where it can only answer (Reddit), paid
 * advertising (every campaign is its own approved purchase), and the networks whose own rules forbid unattended
 * posting (TikTok, Pinterest), where connecting an account would not let Overvoid publish.
 *
 * "ready" is the same test selection applies before it plans work on an account: a standing grant that names the
 * operation, and that operation checked and usable on that account. A connection alone is never "ready".
 */
import type pg from "pg";
import { all } from "../db/pool";
import { CHANNELS, type ActionKind } from "../core/types";
import { ADAPTERS } from "../providers/registry";
import { INTEGRATIONS, type Integration } from "../connections/integrations";
import type { ChannelStateT } from "../roles/specs";
import { USABLE_CAPABILITY } from "./pipeline/context";

/** Work Overvoid starts itself. Replies and requested items answer somebody and are not a channel to plan on. */
const PUBLISHES: ReadonlySet<ActionKind> = new Set<ActionKind>(["original", "newsletter", "return_campaign", "cold_outreach", "follow_up"]);

/**
 * The owner has no Bluesky account, has asked that Meta's networks are left alone, and does not want Overvoid to have
 * public pages of its own (D-113).
 * They are reported like any other channel; while none is connected the note says so in these words, and nothing asks
 * for them to be connected (strategy needs and campaign assignments naming them are dropped in code).
 */
export const NOT_ASKED_CHANNELS: readonly string[] = ["bluesky", "facebook", "instagram", "threads", "overvoid_site"];
export const NOT_ASKED_NOTE = "not connected; the owner has not asked for this channel";

const NAMES: Record<string, string> = {
  legiit_blog: "Legiit blog",
  overvoid_site: "Landing pages on a Legiit address",
  forum: "Legiit forum",
  youtube: "YouTube",
  x: "X",
  facebook: "Facebook",
  instagram: "Instagram",
  threads: "Threads",
  linkedin: "LinkedIn",
  bluesky: "Bluesky",
  email: "Email to Legiit's list",
  outreach: "One-to-one outreach email",
  push: "Push and on-site messages",
};

export interface WritableChannel {
  channel: string;
  name: string;
  /** The operations that publish or send original work there. */
  operations: string[];
  /** The adapters that carry them: an account of one of these is an account on the channel. */
  providers: string[];
  /** The Integrations card it is set up on, when there is one. */
  integration: Integration | null;
}

/** Every channel Overvoid has a publishing or sending operation for, in the order channels are listed everywhere else. */
export const WRITABLE_CHANNELS: readonly WritableChannel[] = (() => {
  const by = new Map<string, WritableChannel>();
  for (const a of ADAPTERS) {
    for (const o of a.operations) {
      if (o.isRead || o.spendEffect !== "none" || o.restriction.automated === "not_allowed" || !o.actionKinds.some((k) => PUBLISHES.has(k))) continue;
      const w = by.get(o.channel) ?? { channel: o.channel, name: NAMES[o.channel] ?? o.channel, operations: [], providers: [], integration: null };
      w.operations.push(o.id);
      if (!w.providers.includes(a.id)) w.providers.push(a.id);
      by.set(o.channel, w);
    }
  }
  for (const w of by.values()) w.integration = INTEGRATIONS.find((i) => i.adapters.some((id) => w.providers.includes(id))) ?? null;
  const order = (ch: string) => {
    const i = (CHANNELS as readonly string[]).indexOf(ch);
    return i < 0 ? CHANNELS.length : i;
  };
  return [...by.values()].sort((a, b) => order(a.channel) - order(b.channel));
})();

const state = (w: WritableChannel, s: ChannelStateT["state"], note: string): ChannelStateT => ({ channel: w.channel, name: w.name, state: s, note: note.slice(0, 240) });

/** The state of every channel Overvoid can write to, as the records stand at `now`. */
export async function channelStates(c: pg.PoolClient, now: Date): Promise<ChannelStateT[]> {
  const accounts = await all<{ id: string; channel: string; provider: string }>(c, `select id, channel, provider from ov.accounts`);
  const grants = await all<{ account_id: string; operations: string[] }>(c, `select account_id, operations from ov.grants where revoked_at is null and (expires_at is null or expires_at > $1)`, [now]);
  const caps = await all<{ operation: string; account_id: string; status: string }>(c, `select operation, account_id, status from ov.capability_status`);
  const pauses = await all<{ scope_kind: string; scope_id: string }>(c, `select scope_kind, scope_id from ov.pause_controls where paused and scope_kind in ('org', 'channel', 'account')`);
  const paused = (kind: string, id?: string) => pauses.some((p) => p.scope_kind === kind && (id === undefined || p.scope_id === id));

  return WRITABLE_CHANNELS.map((w) => {
    if (paused("org")) return state(w, "off", "All of Overvoid is paused.");
    if (paused("channel", w.channel)) return state(w, "off", "This channel is paused.");
    const here = accounts.filter((a) => a.channel === w.channel || w.providers.includes(a.provider));
    if (!here.length) {
      const build = w.integration?.developer ?? w.integration?.unavailable;
      if (build) return state(w, "needs_developer", build);
      return state(w, "needs_connection", NOT_ASKED_CHANNELS.includes(w.channel) ? NOT_ASKED_NOTE : "No account is connected.");
    }
    const active = here.filter((a) => !paused("account", a.id));
    if (!active.length) return state(w, "off", here.length === 1 ? "Its account is paused." : "Every account on it is paused.");
    // What each account may do here, and whether that operation passed its check on that account.
    const allowed = active.flatMap((a) =>
      grants.filter((g) => g.account_id === a.id).flatMap((g) => g.operations.filter((op) => w.operations.includes(op)).map((op) => ({ op, status: caps.find((x) => x.operation === op && x.account_id === a.id)?.status ?? null }))),
    );
    if (allowed.some((x) => x.status !== null && (USABLE_CAPABILITY as readonly string[]).includes(x.status))) return state(w, "ready", "An account is allowed to publish here and its last check passed.");
    if (!allowed.length) return state(w, "needs_permission", "An account is connected for reading only. Nobody has allowed Overvoid to publish here.");
    // Allowed, and still not usable: the interface behind it is not built or not confirmed, or the connection is not healthy.
    if (w.integration?.developer) return state(w, "needs_developer", w.integration.developer);
    if (allowed.every((x) => x.status === "needs_review" || x.status === "unsupported")) return state(w, "needs_developer", "Publishing here is allowed, but the platform's current rules for it have not been confirmed. A developer has to confirm them.");
    return state(w, "needs_connection", "Publishing here is allowed, but the connection has not passed its check. Open Accounts to see what it needs.");
  });
}
