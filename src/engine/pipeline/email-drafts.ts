/**
 * Emails saved as drafts in GetResponse for a person to check and send (Chris, 2026-12-27, D-113: "it can make segments
 * and save emails as draft but I want a human to review them"). Each finished private email draft is saved once per
 * version, on the lists or segment the permission names; where it names none, with nobody chosen, and the person picks
 * who gets it in GetResponse (D-116). Nothing here sends: the operation can only save a draft, and a private draft
 * stays unsendable inside Overvoid. Without the permission nothing is saved.
 */
import type pg from "pg";
import { all } from "../../db/pool";
import { findRecruitmentWording } from "../../core/policy/seller-rule";
import { createAction } from "../outbox";
import { USABLE_CAPABILITY } from "./context";

export const DRAFT_OPERATION = "getresponse.drafts.save";
export const draftKey = (versionId: string) => `email-draft:${versionId}`;

/** Two months before a date: the widest rolling period GetResponse itself offers for "last click" (last_2_months). */
function twoMonthsBefore(now: Date): Date {
  const d = new Date(now);
  d.setUTCMonth(d.getUTCMonth() - 2);
  return d;
}

export async function saveEmailDrafts(c: pg.PoolClient, now: Date, evidenceClass: string): Promise<number> {
  const accounts = await all<{ account_id: string }>(
    c,
    `select distinct g.account_id from ov.grants g join ov.accounts a on a.id = g.account_id join ov.capability_status s on s.account_id = g.account_id and s.operation = $1
      where $1 = any(g.operations) and a.identity = 'legiit' and g.revoked_at is null and (g.expires_at is null or g.expires_at > $2) and s.status = any($3)`,
    [DRAFT_OPERATION, now, USABLE_CAPABILITY],
  );
  if (!accounts.length) return 0;
  const drafts = await all<{ version_id: string; content: { title?: string; text?: string } | null; work_kind: string | null; segment: string | null }>(
    c,
    `select distinct on (w.id) v.id as version_id, v.content, o.work_kind, o.meta->>'segment' as segment
       from ov.work_orders w join ov.assets a on a.work_order_id = w.id join ov.asset_versions v on v.asset_id = a.id left join ov.opportunities o on o.id = w.opportunity_id
      where w.preview and w.state = 'preview' and w.channel = 'email' order by w.id, v.created_at desc`,
  );
  let n = 0;
  for (const { account_id } of accounts) {
    const audiences = await all<{ id: string; name: string; intents: string[] | null; lists: string[] }>(
      c,
      `select id, name, intents, lists from ov.audiences where account_id = $1 and not seller_only and cardinality(lists) > 0 order by id`,
      [account_id],
    );
    const customers = audiences.filter((a) => a.intents?.includes("existing_customers"));
    for (const d of drafts) {
      const subject = String(d.content?.title ?? "").trim();
      const text = String(d.content?.text ?? "").trim();
      if (!subject || !text || findRecruitmentWording({ subject, text }).length) continue;
      const back = d.work_kind === "return_campaign";
      const to = back ? audiences.find((a) => a.id === d.segment) ?? customers.find((a) => a.lists.some((l) => l.startsWith("segment:"))) ?? customers[0] : audiences.find((a) => a.id === d.segment) ?? audiences[0];
      // The person's own segment is used as it is; no other is made (D-115).
      const own = to?.lists.find((l) => l.startsWith("segment:"))?.slice("segment:".length);
      const lists = (to?.lists ?? []).filter((l) => l.startsWith("campaign:")).map((l) => l.slice("campaign:".length));
      const since = twoMonthsBefore(now).toISOString().slice(0, 10);
      const choose = !to || !(own || lists.length);
      const segment = back && to ? { name: `Overvoid: ${to.name}, no click since ${since}`, lastClickTo: since } : undefined;
      const r = await createAction(c, {
        actionKey: draftKey(d.version_id), workOrderId: null, assetVersionId: null, channel: "email", operation: DRAFT_OPERATION, spendEffect: "none", accountId: account_id, kind: "internal",
        payload: { draftOf: d.version_id, audience: to?.id ?? null, request: { subject, text, ...(choose ? { choose: true } : own ? { segmentId: own } : { campaignIds: lists, ...(segment ? { segment } : {}) }) } },
        sendAt: now, evidenceClass: evidenceClass as never,
      });
      if (r.created) n++;
    }
  }
  return n;
}
