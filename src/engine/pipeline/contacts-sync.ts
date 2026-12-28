/**
 * List membership (family 14; OD-08, OD-12, OD-14). Overvoid needs it only to choose who gets a newsletter it sends
 * itself, or to leave out people already on a list it imports to, so it is read only for an account whose grant
 * includes one of those, and only people on the lists chosen on that grant are kept (D-117). Read page by page into
 * ov_contacts.list_members. A pass that completes marks members it
 * did not see as removed (the provider removed them: an unsubscribe, a bounce or a removal by staff), so no later issue
 * chooses them. Seller and customer status are then set from the account's first-party records (email-audience.ts):
 * a status another first-party source set is left alone, and nothing else sets one, so unknown stays unknown.
 * A pass longer than half the lease continues on the next run from its cursor.
 */
import type pg from "pg";
import type { Handler } from "../runner";
import { all, one } from "../../db/pool";
import { envClass } from "../deps";
import { loadChoices, numOrNull } from "../choices";
import { normEmail, selectRecipients, statusFromRecords, type AudienceDef } from "../../core/email-audience";
import { needsMembership, type DiscoveryItem } from "../../providers/types";
import { USABLE_CAPABILITY } from "./context";
import { createAction } from "../outbox";
import { evidenceClassOfEnv } from "../../core/types";

interface PassState {
  passStartedAt: string;
  cursor: Record<string, unknown>;
  seen: number;
}

export const syncKey = (accountId: string) => `contacts.sync.${accountId}`;

/** The account's latest completed pass, or null when its membership was never read in full. */
export async function lastCompletedPass(c: pg.PoolClient, accountId: string): Promise<{ completedAt: Date; members: number } | null> {
  const row = await one(c, `select value from ov.settings where key = $1`, [syncKey(accountId)]);
  const done = row?.value?.completed;
  return done?.at ? { completedAt: new Date(done.at), members: Number(done.members ?? 0) } : null;
}

export const contactsSyncHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const env = envClass(deps);
  const reads = await ctx.tx("ov_app", (c) =>
    all(
      c,
      `select a.id as account_id, a.external_id, op as operation from ov.accounts a
         join ov.grants g on g.account_id = a.id and g.revoked_at is null and (g.expires_at is null or g.expires_at > $1)
         cross join lateral unnest(g.operations) op
         join ov.capability_status s on s.operation = op and s.account_id = a.id and s.status = any($2)`,
      [now, USABLE_CAPABILITY],
    ),
  );
  const lease = await ctx.tx("ov_app", async (c) => numOrNull(await loadChoices(c), "jobs.lease_seconds", [], now, env));
  const budgetMs = lease === null ? null : (lease * 1000) / 2;
  const started = performance.now();
  const out: Array<{ account: string; members: number; removed: number; complete: boolean }> = [];
  for (const r of reads) {
    const reg = deps.providers.op(r.operation);
    if (!reg?.adapter.read || reg.spec.readKind !== "contacts") continue;
    if (!reads.some((x) => x.account_id === r.account_id && needsMembership(deps.providers.op(x.operation)?.spec))) continue;
    const lists = new Set((await ctx.tx("ov_app", (c) => all(c, `select distinct l from ov.audiences a cross join lateral unnest(a.lists) l where a.account_id = $1`, [r.account_id]))).map((x) => String(x.l)).filter((l) => l.startsWith("campaign:")));
    if (!lists.size) continue;
    const stored = await ctx.tx("ov_app", (c) => one(c, `select value from ov.settings where key = $1`, [syncKey(r.account_id)]));
    const prev = (stored?.value ?? {}) as { pass?: PassState; completed?: unknown };
    const pass: PassState = prev.pass ?? { passStartedAt: now.toISOString(), cursor: {}, seen: 0 };
    let complete = false;
    for (;;) {
      ctx.usage.providerCalls++;
      const res = await reg.adapter.read(deps.providerCtx, { operation: r.operation, accountId: r.account_id, externalAccountId: r.external_id, cursor: pass.cursor, params: {} });
      const items = (res.items as DiscoveryItem[]).filter((i) => i.kind === "contact");
      await ctx.tx("ov_app", async (c) => {
        for (const it of items) {
          const email = typeof it.meta?.email === "string" ? normEmail(it.meta.email) : "";
          const listRef = typeof it.meta?.listRef === "string" ? it.meta.listRef : "";
          if (!email || !lists.has(listRef)) continue;
          await c.query(
            `insert into ov_contacts.list_members (account_id, external_id, list_ref, email_norm, joined_at, seen_at) values ($1, $2, $3, $4, $5, $6)
             on conflict (account_id, external_id) do update set list_ref = excluded.list_ref, email_norm = excluded.email_norm, seen_at = excluded.seen_at, removed_at = null`,
            [r.account_id, it.externalId, listRef, email, it.meta?.joinedAt ? new Date(String(it.meta.joinedAt)) : null, pass.passStartedAt],
          );
        }
      });
      pass.seen += items.length;
      pass.cursor = res.cursor ?? {};
      if (res.cursor?.done === true || !res.items.length) {
        complete = true;
        break;
      }
      if (budgetMs !== null && performance.now() - started > budgetMs) break;
    }
    if (!complete) {
      await ctx.tx("ov_app", (c) => saveState(c, r.account_id, { ...prev, pass }, now));
      out.push({ account: r.account_id, members: pass.seen, removed: 0, complete: false });
      continue;
    }
    const removed = await ctx.tx("ov_app", async (c) => {
      const gone = await c.query(`update ov_contacts.list_members set removed_at = $3 where account_id = $1 and removed_at is null and seen_at < $2`, [r.account_id, pass.passStartedAt, now]);
      await applyStatus(c, r.account_id, now);
      await saveState(c, r.account_id, { completed: { at: now.toISOString(), members: pass.seen, passStartedAt: pass.passStartedAt } }, now);
      return gone.rowCount ?? 0;
    });
    out.push({ account: r.account_id, members: pass.seen, removed, complete: true });
  }
  return { kind: "done", result: { accounts: out } };
};

async function saveState(c: pg.PoolClient, accountId: string, value: unknown, now: Date) {
  await c.query(`insert into ov.settings (key, value, updated_at) values ($1, $2, $3) on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at`, [syncKey(accountId), value, now]);
}

/** Seller and customer status from the account's first-party list records (email-audience.ts statusFromRecords). */
export async function applyStatus(c: pg.PoolClient, accountId: string, now: Date): Promise<void> {
  const audiences = (await all(c, `select lists, verification from ov.audiences where account_id = $1`, [accountId])).map((a) => ({ lists: a.lists ?? [], record: (a.verification?.source ?? null) as AudienceDef["record"], complete: a.verification?.complete === true }));
  if (!audiences.some((a) => a.record)) return;
  const members = (await all(c, `select external_id, list_ref, email_norm from ov_contacts.list_members where account_id = $1 and removed_at is null`, [accountId])).map((m) => ({ externalId: m.external_id, listRef: m.list_ref, emailNorm: m.email_norm }));
  const status = statusFromRecords({ audiences, members });
  const at = now.toISOString();
  for (const [email, s] of status) {
    const basis = { ...(s.sellerSource ? { seller: { source: `list:${accountId}:${s.sellerSource}`, at } } : {}), ...(s.customerSource ? { customer: { source: `list:${accountId}:${s.customerSource}`, at } } : {}) };
    const existing = await one(c, `select id, seller_status, customer_status, status_basis from ov_contacts.contacts where lower(email) = $1 order by created_at limit 1`, [email]);
    if (!existing) {
      await c.query(`insert into ov_contacts.contacts (email, source, seller_status, customer_status, status_basis) values ($1, $2, $3, $4, $5) on conflict (email) do nothing`, [email, `list:${accountId}`, s.sellerStatus, s.customerStatus, basis]);
      continue;
    }
    // Only a list record sets or clears a list-derived status; a status from another first-party source stays.
    const fromList = (k: "seller" | "customer") => !existing.status_basis?.[k] || String(existing.status_basis[k].source ?? "").startsWith(`list:${accountId}:`);
    const seller = fromList("seller") ? s.sellerStatus : existing.seller_status;
    const customer = fromList("customer") ? s.customerStatus : existing.customer_status;
    const nextBasis = { ...existing.status_basis, ...(fromList("seller") ? { seller: basis.seller ?? null } : {}), ...(fromList("customer") ? { customer: basis.customer ?? null } : {}) };
    for (const k of ["seller", "customer"] as const) if (nextBasis[k] === null) delete nextBasis[k];
    if (seller !== existing.seller_status || customer !== existing.customer_status) {
      await c.query(`update ov_contacts.contacts set seller_status = $2, customer_status = $3, status_basis = $4 where id = $1`, [existing.id, seller, customer, nextBasis]);
    }
  }
  // An address no longer on any of the account's lists keeps no status those lists gave it.
  const prefix = `list:${accountId}:`;
  for (const k of ["seller", "customer"] as const) {
    const col = k === "seller" ? "seller_status" : "customer_status";
    await c.query(`update ov_contacts.contacts set ${col} = 'unknown', status_basis = status_basis - $3::text where starts_with(status_basis->($3::text)->>'source', $1) and not (lower(email) = any($2))`, [prefix, [...status.keys()], k]);
  }
}

export const BULK_EMAIL_KINDS: ReadonlySet<string> = new Set(["newsletter", "return_campaign"]);

export type RecipientChoice =
  | { kind: "ok"; lists: string[]; recipients: Array<{ contactId: string; address: string; sellerStatus: string; customerStatus: string }>; excluded: Record<string, number>; syncedAt: string }
  | { kind: "wait"; reason: string; fix: string }
  | { kind: "none"; reason: string };

/**
 * The recipients of one issue to a recorded audience, from the account's latest completed membership pass
 * (email-audience.ts selectRecipients). Without a recorded audience or a completed pass the issue waits: it is never
 * sent to an unfiltered list.
 */
export async function chooseRecipients(c: pg.PoolClient, input: { accountId: string | null; audience: { id: string; account_id: string | null; lists: string[] | null; verification?: Record<string, unknown> | null } | null; segment: string | null; sellerOnly: boolean }): Promise<RecipientChoice> {
  const a = input.audience;
  if (!a) return { kind: "wait", reason: `segment "${input.segment ?? "none"}" is not an audience recorded on the account's grant`, fix: "Record the audience (its lists, intents and any first-party record) on the email account's grant." };
  if (!input.accountId || a.account_id !== input.accountId) return { kind: "wait", reason: `audience ${a.id} is not recorded on this email account`, fix: "Record the audience on the grant of the account that sends to it." };
  const lists = a.lists ?? [];
  // An audience the grant no longer names is not sent to: the issue planned for it is retired, not held.
  if (!lists.length && a.verification?.removedAt) return { kind: "none", reason: `audience ${a.id} was removed from the account's grant` };
  if (!lists.length) return { kind: "wait", reason: `audience ${a.id} names no list`, fix: "Name the audience's lists on the grant (campaign:<list id>)." };
  const pass = await lastCompletedPass(c, input.accountId);
  if (!pass) return { kind: "wait", reason: "the account's list membership has not been read in full yet", fix: "Grant the membership read (getresponse.contacts.read); the daily pass then runs on its own." };
  const members = (await all(c, `select external_id, list_ref, email_norm, joined_at from ov_contacts.list_members where account_id = $1 and removed_at is null and list_ref = any($2)`, [input.accountId, lists])).map((m) => ({ externalId: m.external_id, listRef: m.list_ref, emailNorm: m.email_norm, joinedAt: m.joined_at ? new Date(m.joined_at) : null }));
  const emails = [...new Set(members.map((m) => m.emailNorm))];
  const suppressed = new Set((emails.length ? await all(c, `select address from ov_contacts.suppressions where address = any($1)`, [emails]) : []).map((r) => String(r.address).toLowerCase()));
  const statusRows = emails.length ? await all(c, `select lower(email) as email, seller_status, customer_status from ov_contacts.contacts where lower(email) = any($1)`, [emails]) : [];
  const status = new Map(statusRows.map((r) => [r.email as string, { sellerStatus: r.seller_status, customerStatus: r.customer_status }]));
  const sel = selectRecipients({ lists, members, suppressed, status, sellerOnly: input.sellerOnly });
  if (!sel.recipients.length) return { kind: "none", reason: input.sellerOnly ? "no verified existing seller to send to: skipped" : "no eligible recipient on the audience's lists" };
  return { kind: "ok", lists, recipients: sel.recipients, excluded: sel.excluded, syncedAt: pass.completedAt.toISOString() };
}

/** Contacts staff import into a list: each row must carry the consent basis the person importing records. */
export interface ImportRequest {
  requestId: string;
  accountId: string;
  listRef: string;
  contacts: Array<{ email: string; name?: string | null }>;
  consent: string;
  requestedBy: string;
}

const EMAIL = /^[^\s@<>(),;:"[\]]+@[^\s@<>(),;:"[\]]+\.[^\s@<>(),;:"[\]]+$/;

/**
 * An import of contacts staff supplied, with the consent basis they state (plan section 3, family 14 "imports"). Only
 * new, valid, unsuppressed addresses not already on the list are sent; the import itself runs as one internal action,
 * and the provider adapter refuses it before it runs when it would cross the plan's contact tier: that refusal retires
 * it and is reported once (dispatch). No decision is ever requested for it: plan changes are Chris's, outside Overvoid.
 */
export const contactsImportHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const r = ctx.job.payload as unknown as ImportRequest;
  const evidenceClass = evidenceClassOfEnv(deps.env.name);
  return ctx.tx("ov_app", async (c) => {
    const ops = await all(c, `select op from ov.grants g cross join lateral unnest(g.operations) op join ov.capability_status s on s.operation = op and s.account_id = g.account_id where g.account_id = $1 and g.revoked_at is null and (g.expires_at is null or g.expires_at > $2) and s.status = any($3)`, [r.accountId, now, USABLE_CAPABILITY]);
    const op = ops.map((o) => deps.providers.op(String(o.op))).find((x) => x && !x.spec.isRead && x.spec.id.endsWith(".contacts.import"));
    if (!op) return { kind: "done" as const, result: { skipped: "no granted, usable import operation on this account" } };
    const seen = new Set<string>();
    const rows: Array<{ email: string; name: string | null }> = [];
    let invalid = 0;
    let duplicates = 0;
    for (const x of r.contacts ?? []) {
      const email = normEmail(String(x.email ?? ""));
      if (!EMAIL.test(email) || email.length > 254) {
        invalid++;
        continue;
      }
      if (seen.has(email)) {
        duplicates++;
        continue;
      }
      seen.add(email);
      rows.push({ email, name: x.name ? String(x.name).replace(/[\r\n\t]+/g, " ").trim().slice(0, 128) || null : null });
    }
    const emails = rows.map((x) => x.email);
    const suppressed = new Set((await all(c, `select address from ov_contacts.suppressions where address = any($1)`, [emails])).map((x) => String(x.address)));
    const present = new Set((await all(c, `select email_norm from ov_contacts.list_members where account_id = $1 and list_ref = $2 and removed_at is null and email_norm = any($3)`, [r.accountId, r.listRef, emails])).map((x) => String(x.email_norm)));
    const send = rows.filter((x) => !suppressed.has(x.email) && !present.has(x.email));
    const dropped = { invalid, duplicates, suppressed: rows.filter((x) => suppressed.has(x.email)).length, alreadyOnList: rows.filter((x) => present.has(x.email) && !suppressed.has(x.email)).length };
    if (!send.length) return { kind: "done" as const, result: { nothingToImport: dropped } };
    const created = await createAction(c, {
      actionKey: `import:${r.requestId}`, workOrderId: null, assetVersionId: null, channel: op.spec.channel, operation: op.spec.id, spendEffect: op.spec.spendEffect, accountId: r.accountId, kind: "internal",
      payload: { campaignId: r.listRef.replace(/^campaign:/, ""), listRef: r.listRef, contacts: send, consent: r.consent, requestedBy: r.requestedBy, dropped, request: { campaignId: r.listRef.replace(/^campaign:/, ""), contacts: send } },
      sendAt: now, evidenceClass: evidenceClass as never,
    });
    // The pulse dispatches it like any eligible action.
    return { kind: "done" as const, result: { actionId: created.id, importing: send.length, dropped } };
  });
};
