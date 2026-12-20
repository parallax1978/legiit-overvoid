/**
 * Worlds for the owner-decision suites (plan section 13, the five owner-decision rows). Each runs the production tick
 * and handlers through the family acceptance kit: the only double is at the provider boundary, whose ledger records
 * exactly what left the system.
 */
import { expect } from "vitest";
import { randomBytes } from "node:crypto";
import * as write from "../../src/web/dashboard/write";
import { resolveSession, type WebSession } from "../../src/web/session";
import { confirmed, familyWorld, type FamilyWorld, type Sent } from "../families/kit";
import { WEB_PROSPECTS } from "../../src/families/sources";
import type { ModelDoubleOptions } from "../../packages/emulators/src/model-double";
import type { DiscoveryItem } from "../../src/providers/types";
import type { SpendEffect } from "../../src/core/types";

export const SEND = "gmail.messages.send";
export const INBOX = "gmail.inbox.read";
export const SENDER = { name: "Legiit", postalAddress: "100 Example Avenue, Springfield, IL 62701, USA", replyAddress: null };

export async function until(w: FamilyWorld, hours: number, done: () => Promise<boolean> | boolean): Promise<boolean> {
  for (let i = 0; i < hours && !(await done()); i++) await w.run(1);
  return done();
}

/** Everything sent to one address (pitches, follow-ups and replies). */
export const to = (w: FamilyWorld, addr: string): Sent[] => w.writes.filter((x) => x.op === SEND && (x.payload as any).recipients?.some((r: any) => r.address === addr));
/** Replies and requested items sent to one address (not the first pitch or a follow-up). */
export const repliesTo = (w: FamilyWorld, addr: string): Sent[] => to(w, addr).filter((x) => (x.payload as any).inReplyTo && (x.payload as any).form !== "follow_up");

export interface Entry {
  id: string;
  action_id: string;
  request_count: number;
  kind: string;
  state: string;
  payload: any;
  recipients: Array<{ address: string }>;
  open: string[];
}

/** The decision entry whose current draft is addressed to this address (waiting unless `any`). */
export async function entryFor(w: FamilyWorld, addr: string, any = false): Promise<Entry | undefined> {
  return (
    await w.q(
      `select d.id, d.current_action_id as action_id, d.request_count, d.state, a.kind, a.payload, a.recipients,
              coalesce(array(select r.kind from ov.action_requirements r where r.action_id = a.id and r.state = 'open' order by r.kind), '{}') as open
         from ov.decision_items d join ov.actions a on a.id = d.current_action_id
        where ($2 or d.state = 'waiting') and a.recipients @> $1::jsonb order by d.requested_at desc`,
      [JSON.stringify([{ address: addr }]), any],
    )
  )[0];
}

export interface OutreachWorld {
  w: FamilyWorld;
  editors: string[];
  /** A message from an editor in the thread of the first pitch to them. */
  reply(addr: string, text: string, id?: string): void;
  /** Runs until every address has a waiting entry. */
  waitFor(addrs: string[], hours?: number): Promise<Record<string, Entry>>;
}

/**
 * Cold outreach in progress: `n` publishers whose public pages list places to hire SEO help, each pitched once on its
 * own (family 15's flow). Replies then arrive in each pitch's thread.
 */
export async function outreachWorld(n: number, opts: { model?: ModelDoubleOptions; specs?: NonNullable<Parameters<typeof familyWorld>[0]>["specs"]; setup?: (w: FamilyWorld) => Promise<void>; followUpGapDays?: number } = {}): Promise<OutreachWorld> {
  const w = await familyWorld({ model: opts.model, specs: opts.specs });
  await opts.setup?.(w);
  await w.account("mail-legiit", "outreach", [SEND, INBOX]);
  await w.choice("outreach.max_new_per_day", "account:mail-legiit", n);
  await w.choice("outreach.follow_up_max", "account:mail-legiit", 1);
  await w.choice("outreach.follow_up_gap_days", "account:mail-legiit", opts.followUpGapDays ?? 20);
  await w.h.su(`insert into ov.settings (key, value) values ('outreach.sender', $1)`, [SENDER]);
  await w.fact("orders.total", "Over one million orders on Legiit since two thousand eighteen.");
  const cities = ["Austin, TX 78701", "Denver, CO 80202", "Boise, ID 83702", "Salem, OR 97301", "Portland, ME 04101", "Tulsa, OK 74103", "Reno, NV 89501", "Omaha, NE 68102"];
  const pages: DiscoveryItem[] = Array.from({ length: n }, (_, i) => {
    const url = `https://publisher${i + 1}.example/seo-resources`;
    const title = `Places to hire SEO freelancers for agency work (${i + 1})`;
    return {
      externalId: url, observedAt: w.h.clock.now().toISOString(), url, text: `${title}. The best places to hire SEO help for your agency. 1200 Main Street, ${cities[i % cities.length]}`, kind: "page",
      meta: { title, finalUrl: url, isResourceList: true, listExcerpt: title, links: ["https://example.com/other"], contact: `editor${i + 1}@example.test`, contactType: "email" },
    };
  });
  for (const p of pages) w.webPage(p.url, { text: p.text, links: p.meta!.links as string[], title: String(p.meta!.title) });
  await w.ingest("15-outreach", WEB_PROSPECTS.toFindings!(pages, { id: "web.prospects", config: {} }, w.h.clock.now()));
  const editors = pages.map((p) => String(p.meta!.contact));
  expect(await until(w, 12, () => editors.every((e) => to(w, e).length === 1)), "every publisher is pitched once on its own").toBe(true);
  const threadOf = (addr: string) => {
    const first = to(w, addr)[0]!;
    return String((first.payload as any).request?.threadId ?? (first.payload as any).threadId ?? first.externalId);
  };
  let seq = 0;
  return {
    w,
    editors,
    reply(addr, text, id = `m${++seq}`) {
      w.pushInbound(INBOX, { externalId: id, observedAt: w.h.clock.now().toISOString(), url: `gmail:message/${id}`, text, kind: "message", author: addr, meta: { from: addr, threadId: threadOf(addr), subject: "Re: your note" } });
    },
    async waitFor(addrs, hours = 8) {
      const got: Record<string, Entry> = {};
      await until(w, hours, async () => {
        for (const a of addrs) {
          const e = await entryFor(w, a);
          if (e) got[a] = e;
        }
        return addrs.every((a) => got[a]);
      });
      expect(Object.keys(got).sort(), "every reply waits in the decisions list").toEqual([...addrs].sort());
      return got;
    },
  };
}

export const BLOG_UPDATE = "blog.posts.update";
export const BLOG_CREATE = "blog.posts.create";
const BLOG = "https://legiit.com/blog/";

export interface BlogWorld {
  w: FamilyWorld;
  /** Post URLs, in the order given. */
  posts: string[];
  /** The waiting refresh of each post. */
  held(): Promise<Record<string, Entry & { live: { url: string; stateHash: string } }>>;
  /** The blog's own read of a post at a new revision (as discovery would record it). */
  reread(url: string, rev: string, body?: string): void;
  /** Recurring buyer questions about this post's topic arrive (two sources each), as listening would record them. */
  ask(title: string): Promise<void>;
}

/**
 * Legiit's blog with published posts that recurring buyer questions show are worth refreshing (family 06's flow).
 * Each refresh is prepared against the post as last read and waits for review B.
 */
export async function blogWorld(titles: string[], opts: { model?: ModelDoubleOptions; updateSpendEffect?: SpendEffect; askFirst?: number } = {}): Promise<BlogWorld> {
  // An update whose operation can commit money (as a paid placement's edit would) is declared so in its spec.
  const update = opts.updateSpendEffect ? { ...confirmed(BLOG_UPDATE), spendEffect: opts.updateSpendEffect } : confirmed(BLOG_UPDATE);
  const w = await familyWorld({ model: opts.model, specs: [update, confirmed(BLOG_CREATE)] });
  await w.account("blog-legiit", "legiit_blog", [BLOG_UPDATE, BLOG_CREATE]);
  await w.destination({ url: "https://legiit.com/categories/seo", product: "marketplace", title: "SEO services" });
  const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const posts = titles.map((t) => `${BLOG}${slug(t)}`);
  let readSeq = 0;
  const reread = (url: string, rev: string, body = "A 2024 guide for agencies.") => {
    const title = titles[posts.indexOf(url)]!;
    w.live.set(url, rev);
    w.pushInbound("blog.feed.read", { externalId: `${url}#${rev}#${++readSeq}`, observedAt: w.h.clock.now().toISOString(), url, text: title, kind: "post", author: null, meta: { body, internalLinks: 4, stateHash: rev } });
  };
  for (const u of posts) reread(u, "rev-1");
  await until(w, 12, async () => (await w.q(`select count(distinct payload->>'url')::int n from ov.signals where payload->>'url' = any($1)`, [posts]))[0].n === posts.length);
  let n = 0;
  const ask = async (t: string) => {
    for (const host of ["https://forum.legiit.com/t/", "https://x.com/someone/status/"]) {
      await w.q(
        `insert into ov.findings (family, signal_ids, kind, summary, quote, url, observed_at, products, evidence_strength, meta, dedupe_key) values ('02-research', '{}', 'question', $1, $1, $2, $3, '{marketplace}', 0.7, $4, $5)`,
        [t, `${host}${++n}`, w.h.clock.now(), { buyerIntent: "buyer" }, `od-blog:${n}`],
      );
    }
  };
  const first = titles.slice(0, opts.askFirst ?? titles.length);
  for (const t of first) await ask(t);
  const held = async () => {
    const rows = await w.q(
      `select d.id, d.current_action_id as action_id, d.request_count, d.state, a.kind, a.payload, a.recipients, a.live_target as live,
              coalesce(array(select r.kind from ov.action_requirements r where r.action_id = a.id and r.state = 'open' order by r.kind), '{}') as open
         from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.state = 'waiting' and a.channel = 'legiit_blog'`,
    );
    return Object.fromEntries(rows.map((r) => [r.live.url, r]));
  };
  const t0 = w.h.clock.now().getTime();
  expect(await until(w, 72, async () => Object.keys(await held()).length === first.length), "a refresh of each post asked about waits for review B").toBe(true);
  if (process.env.OV_OD_DEBUG) (await import("node:fs")).appendFileSync(process.env.OV_OD_DEBUG, `blog refreshes prepared after hours: ${(w.h.clock.now().getTime() - t0) / 3600_000}\n`);
  return { w, posts, held, reread, ask: (title: string) => ask(title) };
}

/** A staff member holding exactly these roles. */
export async function staff(w: FamilyWorld, name: string, roles: string[]): Promise<{ id: string; session: (stepUp?: boolean) => Promise<WebSession> }> {
  const email = `${name}@example.test`;
  const id = (await w.q(`insert into ov.users (email, display_name, is_owner) values ($1, $2, false) returning id`, [email, name]))[0].id as string;
  for (const r of roles) await w.q(`insert into ov.user_roles (user_id, role) values ($1, $2)`, [id, r]);
  return { id, session: async (stepUp = false) => (await resolveSession(w.h.t.db, { authUserId: name, email, aal: stepUp ? "aal2" : "aal1" }))! };
}

/** A decision on the drafts now shown in these entries. */
export async function decide(w: FamilyWorld, s: WebSession, itemIds: string[], verdict: "approve" | "reject" = "approve", kinds?: string[]) {
  const shown = Object.fromEntries((await w.q(`select id, current_action_id from ov.decision_items where id = any($1)`, [itemIds])).map((r) => [r.id, r.current_action_id]));
  return write.decide(w.h.t.db, s, { itemIds, verdict, shown, ...(kinds ? { kinds } : {}) }, w.h.clock.now());
}

export const entryState = async (w: FamilyWorld, id: string) => (await w.q(`select state, request_count from ov.decision_items where id = $1`, [id]))[0];
const otherHash = () => randomBytes(32).toString("hex");

/** The changes the plan names, each applied to an approved draft before it is sent. */
export const CHANGES = {
  recipients: (w: FamilyWorld, actionId: string) => w.q(`update ov.actions set recipients = recipients || '[{"id":"colleague","address":"colleague@publisher.example"}]'::jsonb where id = $1`, [actionId]),
  attachment: (w: FamilyWorld, actionId: string) => w.q(`update ov.actions set attachments = (select jsonb_agg(jsonb_set(x, '{hash}', to_jsonb($2::text))) from jsonb_array_elements(attachments) x) where id = $1`, [actionId, otherHash()]),
  content: (w: FamilyWorld, actionId: string) => w.q(`update ov.actions set content_hash = $2 where id = $1`, [actionId, otherHash()]),
} as const;
