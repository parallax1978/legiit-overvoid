/**
 * A mention written before its account was connected is history, not new work (D-102): the poll neither stores nor
 * classifies it, and the cleanup removes what the first read of X had stored, with what it opened.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { familyWorld, type FamilyWorld } from "../families/kit";

const ACCOUNT = "x-legiit";
const DAY = 86_400_000;

// The kit closes every world it opened after each test.
let w: FamilyWorld;

/** An X account connected a day ago, allowed to read its mentions. */
async function world(): Promise<{ w: FamilyWorld; connected: Date }> {
  const ww = await familyWorld({});
  await ww.account(ACCOUNT, "x", ["x.mentions.read"]);
  const connected = new Date(ww.h.clock.now().getTime() - DAY);
  await ww.q(`update ov.accounts set created_at = $1 where id = $2`, [connected, ACCOUNT]);
  return { w: ww, connected };
}

describe("mentions from before the account was connected (D-102)", () => {
  it("the poll stores and classifies only what was written after the connection", async () => {
    const made = await world();
    w = made.w;
    const mention = (id: string, at: Date, text: string) => ({ externalId: id, observedAt: at.toISOString(), url: `https://x.test/i/status/${id}`, text, kind: "mention", author: "someone", meta: { threadId: id, from: "someone" } });
    w.pushInbound("x.mentions.read", mention("old-1", new Date(made.connected.getTime() - 400 * DAY), "@legiit I can't log in to my account"));
    w.pushInbound("x.mentions.read", mention("new-1", new Date(made.connected.getTime() + 3_600_000), "@legiit thanks, that helped"));
    const stored = async () => (await w.q(`select external_id from ov.inbound_messages order by external_id`)).map((r) => r.external_id);
    for (let i = 0; i < 6 && !(await stored()).length; i++) await w.run(1);

    expect(await stored()).toEqual(["new-1"]);
    expect((await w.q(`select count(*)::int as n from ov.role_runs where role_id = 'reply_classifier'`))[0].n).toBe(1);
    expect((await w.q(`select count(*)::int as n from ov.conversations`))[0].n).toBe(1);
    expect((await w.q(`select count(*)::int as n from ov.exceptions where kind = 'support_routing'`))[0].n).toBe(0);
  });

  it("the cleanup removes the stored history and what it opened, and keeps what arrived since", async () => {
    const made = await world();
    w = made.w;
    const ww = w;
    const old = new Date(made.connected.getTime() - 400 * DAY);
    const since = new Date(made.connected.getTime() + 3_600_000);
    const thread = async (name: string, state: string, routedTo: string | null) =>
      (await ww.q(`insert into ov.conversations (channel, account_id, handle, external_thread_id, state, routed_to, last_inbound_at) values ('x', $1, 'someone', $2, $3, $4, $5) returning id`, [ACCOUNT, name, state, routedTo, since]))[0].id as string;
    const message = (conversation: string, id: string, at: Date) =>
      ww.q(`insert into ov.inbound_messages (conversation_id, external_id, received_at, body, classification, evidence_class) values ($1, $2, $3, 'text', '{"class":"support"}', 'simulated')`, [conversation, id, at]);
    const notice = (conversation: string) =>
      ww.q(`insert into ov.exceptions (kind, scope, summary, if_no_answer) values ('support_routing', $1, 'A support request arrived.', 'Nothing is sent.')`, [`conversation:${conversation}`]);

    // A: only history, with a notice and a fee proposal opened from it. B: history and a new message. C: only new.
    const a = await thread("A", "stopped", "support");
    await message(a, "a-old-1", old);
    await message(a, "a-old-2", old);
    await notice(a);
    const proposal = (await ww.q(`insert into ov.paid_proposals (platform, account_id, state, kind, conversation_id, dedupe_key) values ('fee:x', $1, 'waiting', 'fee', $2, 'fee:test') returning id`, [ACCOUNT, a]))[0].id as string;
    const b = await thread("B", "open", null);
    await message(b, "b-old", old);
    await message(b, "b-new", since);
    const c = await thread("C", "stopped", "support");
    await message(c, "c-new", since);
    await notice(c);

    const cleanup = readFileSync("supabase/migrations/0062_old_mentions_cleared.sql", "utf8");
    const state = async () => ({
      messages: (await ww.q(`select external_id from ov.inbound_messages order by external_id`)).map((r) => r.external_id),
      threads: (await ww.q(`select external_thread_id from ov.conversations order by external_thread_id`)).map((r) => r.external_thread_id),
      notices: (await ww.q(`select scope, state from ov.exceptions where kind = 'support_routing' order by state`)).map((r) => `${r.scope === `conversation:${c}` ? "C" : "A"}:${r.state}`),
      proposal: await ww.q(`select state, conversation_id from ov.paid_proposals where id = $1`, [proposal]),
    });
    await ww.h.t.su.query(cleanup);
    const after = await state();
    expect(after).toEqual({ messages: ["b-new", "c-new"], threads: ["B", "C"], notices: ["C:open", "A:resolved"], proposal: [{ state: "lapsed", conversation_id: null }] });

    // A second run changes nothing.
    await ww.h.t.su.query(cleanup);
    expect(await state()).toEqual(after);
  });
});
