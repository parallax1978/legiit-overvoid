/**
 * Owner decision: requested items under review A (OD-14, OD-18, OD-24).
 *
 * A requested article or partner kit is written and checked on its own, then goes out inside the reply. The live
 * drafting model may write a reply that only says the item is attached: that reply is repaired to carry the item or
 * blocked, never sent as its delivery. The reviewer sees the actual final item, and at dispatch and at every retry the
 * outgoing message is read again: the exact approved item must be in it once, or nothing goes and nothing counts.
 */
import { describe, expect, it } from "vitest";
import * as read from "../../src/web/dashboard/read";
import { webTx } from "../../src/web/session";
import { RESPONDERS } from "../../packages/emulators/src/model-double";
import { decide, entryFor, entryState, outreachWorld, repliesTo, staff, to, until, SEND } from "./worlds";
import type { FamilyWorld } from "../families/kit";

/** The live responder's way of answering a request: it says the item is attached and leaves it out. */
const saysAttached = (i: any) => ({ text: `Hi ${i.conversation.counterpartName ?? "there"},\n\nThanks for asking. The ${i.item.kind} is attached.`, attachesItem: true, proposesChris: false, acceptsFee: false });

/**
 * The drafting model (a double at the model boundary): asked for the article on vetting, it only ever says the
 * article is attached; asked for the article on auditing, it says so first and includes the article when the repair
 * names the missing item; every other request is answered with the item in full.
 */
const responder = (i: any) => {
  if (i.classification?.class !== "request_item" || !i.item) return RESPONDERS.responder!(i);
  const asked = String(i.classification?.summary ?? "");
  if (/vetting/i.test(asked)) return saysAttached(i);
  if (/auditing/i.test(asked) && !((i.repair ?? []) as Array<{ code: string }>).some((d) => d.code === "item_not_in_message")) return saysAttached(i);
  return RESPONDERS.responder!(i);
};

const count = (text: string, part: string) => text.split(part).length - 1;
const recorded = async (w: FamilyWorld, actionId: string) =>
  ((await w.q(`select v.inputs from ov.asset_versions v join ov.actions a on a.asset_version_id = v.id where a.id = $1`, [actionId]))[0].inputs.attachments as Array<{ kind: string; title: string; body: string }>);
const deliveredItems = async (w: FamilyWorld, addr: string) =>
  w.q(`select id from ov.actions where kind = 'requested_item' and recipients @> $1::jsonb and (state = 'verified' or verified_at is not null)`, [JSON.stringify([{ address: addr }])]);
const saysAttachedTo = (w: FamilyWorld, addr: string) => repliesTo(w, addr).filter((x) => /is attached\./.test(String((x.payload as any).text)));

describe("owner decision: a requested item reaches the outgoing message exactly as approved, once", () => {
  it("a reply that only says the item is attached is repaired or blocked, never delivered; the reviewer sees the final item; dispatch and retry read the actual outgoing message", async () => {
    const o = await outreachWorld(4, { model: { overrides: { responder } } });
    const { w, editors } = o;
    const [e1, e2, e3, e4] = editors as [string, string, string, string];
    o.reply(e1, "Thanks for the note. Could you send the article on vetting SEO freelancers?");
    o.reply(e2, "Thanks for the note. Could you send the article on auditing link building vendors?");
    o.reply(e3, "Thanks for the note. Could you send the partner kit?");
    o.reply(e4, "Thanks for the note. Could you send the article on hiring local SEO help?");
    const held = await o.waitFor([e2, e3, e4]);
    for (const e of [e2, e3, e4]) expect([held[e]!.kind, held[e]!.open], e).toEqual(["requested_item", ["review_a"]]);

    // e1: the drafted reply only ever says the article is attached. Missing from the message, the article cannot be
    // delivered by it: the reply is blocked with that defect, nothing waits as if it could go, and nothing is sent.
    expect(await entryFor(w, e1)).toBeUndefined();
    const blocked = await w.q(
      `select w.state, d.detail from ov.work_orders w join ov.defects d on d.subject = w.id::text and d.kind = 'quality' where w.action_kind = 'requested_item' and w.meta->'recipients' @> $1::jsonb`,
      [JSON.stringify([{ address: e1 }])],
    );
    expect(blocked.map((b) => b.state)).toEqual(["blocked"]);
    expect(blocked[0]!.detail.defects.map((d: { code: string }) => d.code)).toContain("item_not_in_message");

    // e2: the first draft only said the article was attached; repaired, the reply carries it. The reviewer is shown
    // the actual final article, whole, and that the message carries it once.
    const lead = await staff(w, "lead-reviewer", ["reviewer"]);
    const s = await lead.session();
    const view = (await webTx(w.h.t.db, s, (c) => read.decisionsWaiting(c, s))).find((d) => d.id === held[e2]!.id)!;
    const [article] = await recorded(w, held[e2]!.action_id);
    expect(article!.kind).toBe("article");
    expect(view.preview.items).toEqual([expect.objectContaining({ kind: "article", title: article!.title, body: article!.body, inMessage: 1 })]);
    expect(count(view.preview.text, article!.body)).toBe(1);
    expect(view.preview.text).not.toMatch(/is attached\./);

    // Approved as shown: exactly that article reaches the outgoing message once, and the delivery is verified.
    await decide(w, s, [held[e2]!.id]);
    expect(await until(w, 4, () => repliesTo(w, e2).length === 1)).toBe(true);
    expect(count(String((repliesTo(w, e2)[0]!.payload as any).text), article!.body)).toBe(1);
    expect(await until(w, 4, async () => (await deliveredItems(w, e2)).length === 1)).toBe(true);

    // e3, at dispatch: the partner kit is approved as shown, then the message the provider would be sent changes to one
    // that only says the kit is attached. Dispatch reads that message: the kit is not in it, so nothing goes and nothing
    // counts as delivered.
    const [kit] = await recorded(w, held[e3]!.action_id);
    expect(kit!.kind).toBe("partner_kit");
    expect(count(String(held[e3]!.payload.request.text), kit!.body)).toBe(1);
    const attachedOnly = (e: string) => `Hi there,\n\nThanks for asking. The ${e === e3 ? "partner_kit" : "article"} is attached.`;
    await decide(w, s, [held[e3]!.id]);
    await w.q(`update ov.actions set payload = jsonb_set(payload, '{request,text}', to_jsonb($2::text)) where id = $1`, [held[e3]!.action_id, attachedOnly(e3)]);
    await w.run(4);
    expect(repliesTo(w, e3)).toEqual([]);
    const refused3 = (await w.q(`select state, state_reason from ov.actions where id = $1`, [held[e3]!.action_id]))[0];
    expect(refused3.state).toBe("retired");
    expect(refused3.state_reason).toMatch(/requested_item_not_in_message/);

    // e4, at retry: approved as shown, the first attempt fails on a transient provider error, and before the retry the
    // outgoing message changes to one that only says the article is attached. The retry reads it again: nothing goes.
    w.inject({ op: SEND, kind: "transient", times: 1, retryAfterSeconds: 1800 });
    await decide(w, s, [held[e4]!.id]);
    expect(await until(w, 3, () => w.calls.some((c) => c.op === SEND && /transient/.test(c.answer)))).toBe(true);
    expect(repliesTo(w, e4)).toEqual([]);
    await w.q(`update ov.actions set payload = jsonb_set(payload, '{request,text}', to_jsonb($2::text)) where id = $1`, [held[e4]!.action_id, attachedOnly(e4)]);
    await w.run(4);
    expect(repliesTo(w, e4)).toEqual([]);
    const refused4 = (await w.q(`select state, state_reason from ov.actions where id = $1`, [held[e4]!.action_id]))[0];
    expect(refused4.state).toBe("retired");
    expect(refused4.state_reason).toMatch(/requested_item_not_in_message/);

    // Nothing that only says an item is attached ever left, and only the one message that carried its item counts.
    await w.run(6);
    for (const e of editors) expect(saysAttachedTo(w, e), e).toEqual([]);
    expect(repliesTo(w, e1)).toEqual([]);
    for (const e of [e1, e3, e4]) expect(await deliveredItems(w, e), e).toEqual([]);
    expect(await deliveredItems(w, e2)).toHaveLength(1);
    for (const e of [e3, e4]) expect((await entryState(w, held[e]!.id))!.state, e).not.toBe("waiting");
    for (const e of editors) expect(to(w, e).filter((x) => !(x.payload as any).inReplyTo), e).toHaveLength(1);
  }, 900_000);
});
