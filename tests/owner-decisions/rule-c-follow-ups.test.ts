/**
 * Owner decision: rule C on follow-ups (OD-17, OD-18, OD-19).
 *
 * Chris approves the exact pitch and its named recipients. A follow-up quotes that pitch verbatim: when the new text
 * above the quote is a neutral reminder, his approval covers it and it goes on its own; when the new text proposes
 * something else (a three-episode series instead of the single interview he approved), the follow-up is a new pitch
 * and needs his fresh approval, at dispatch and at every retry. The quoted pitch alone never decides it.
 */
import { describe, expect, it } from "vitest";
import { familyWorld, type FamilyWorld } from "../families/kit";
import { PODCAST_SHOWS } from "../../src/families/sources";
import { RESPONDERS } from "../../packages/emulators/src/model-double";
import type { DiscoveryItem } from "../../src/providers/types";
import { INBOX, SEND, SENDER, entryState, to, until } from "./worlds";

const SHOWS = { A: "The Agency Operators Podcast", B: "Freelance Buyers Weekly", C: "Small Agency Hour" } as const;
const ADDR = { A: "bookings@agencyshow.example.com", B: "hello@buyersweekly.example.com", C: "host@smallagencyhour.example.com" } as const;
const SERIES = "Following up on my note below: rather than a single interview, Chris would love to do a three-episode series with you.";
const NEUTRAL = "Just checking whether my note below reached you.";
/** A follow-up quotes the approved pitch beneath its own text, line by line. */
const quotedPitchLines = (pitch: string) => pitch.split("\n").map((l) => `> ${l}`);

/**
 * The drafting model (a double at the model boundary): each first pitch offers Chris for a single guest interview;
 * the follow-up to show A offers a three-episode series instead, the others are neutral reminders.
 */
function writer(followUps: Partial<Record<keyof typeof SHOWS, string>>) {
  return (i: any) => {
    const base = RESPONDERS.copywriter!(i) as { text: string };
    const key = (Object.keys(SHOWS) as Array<keyof typeof SHOWS>).find((k) => String(i.brief?.angle ?? "").includes(SHOWS[k]));
    if (!key) return base;
    if (i.brief.form === "follow_up") return { ...base, text: followUps[key] ?? NEUTRAL, factIds: [] };
    return { ...base, text: base.text.replace(/^((?:Hi [^\n]*\n\n)?[^\n]*)/, `$1\n\nChris M. Walker would love to join ${SHOWS[key]} as a guest for a single interview on hiring SEO help.`) };
  };
}

async function showsWorld(keys: Array<keyof typeof SHOWS>, followUps: Partial<Record<keyof typeof SHOWS, string>>): Promise<FamilyWorld> {
  const w = await familyWorld({ model: { overrides: { copywriter: writer(followUps) } } });
  await w.account("mail-legiit", "outreach", [SEND, INBOX]);
  await w.choice("outreach.max_new_per_day", "account:mail-legiit", 5);
  await w.choice("outreach.follow_up_max", "account:mail-legiit", 1);
  await w.choice("outreach.follow_up_gap_days", "account:mail-legiit", 1);
  await w.h.su(`insert into ov.settings (key, value) values ('outreach.sender', $1)`, [SENDER]);
  await w.fact("legiit.founded", "Chris M. Walker founded Legiit, a marketplace for freelance digital marketing services.");
  const page = (k: keyof typeof SHOWS): DiscoveryItem => {
    const url = `https://${ADDR[k].split("@")[1]}/guests`;
    const text = `Be a guest on ${SHOWS[k]}. We are now booking guests who hire and manage freelancers for agency clients. ${SHOWS[k]}, 200 Example Street, Springfield, IL 62701, USA.`;
    return {
      externalId: url, observedAt: w.h.clock.now().toISOString(), url, text, kind: "page",
      meta: { title: SHOWS[k], finalUrl: url, contact: ADDR[k], contactType: "email", links: ["https://other.example/"], acceptsGuests: true, guestInvitationExcerpt: "We are now booking guests who hire and manage freelancers for agency clients." },
    };
  };
  const findings = PODCAST_SHOWS.toFindings!(keys.map(page), { id: "podcast.shows", config: {} }, w.h.clock.now());
  expect(findings.map((f) => f.kind)).toEqual(keys.map(() => "podcast_guest_invitation"));
  await w.ingest("10-video-podcasts", findings);
  // Each guest pitch waits for Chris (rule C); he approves the list at once and each goes once, exactly as approved.
  expect(await until(w, 12, async () => (await w.waiting()).length === keys.length)).toBe(true);
  const first = await w.waiting();
  expect(first.map((x) => [x.kind, x.requirements])).toEqual(keys.map(() => ["cold_outreach", ["rule_c"]]));
  await w.decide(first.map((x) => x.id), "approve", "owner");
  expect(await until(w, 4, () => keys.every((k) => to(w, ADDR[k]).length === 1))).toBe(true);
  for (const k of keys) expect(String((to(w, ADDR[k])[0]!.payload as any).text)).toContain(`join ${SHOWS[k]} as a guest for a single interview`);
  return w;
}

const actionTo = async (w: FamilyWorld, addr: string, kind: string) =>
  (await w.q(`select id, state, state_reason, decision_item_id, payload from ov.actions where kind = $2 and recipients @> $1::jsonb order by created_at desc`, [JSON.stringify([{ address: addr }]), kind]))[0];

const waitingFor = async (w: FamilyWorld, addr: string) =>
  w.q(`select d.id from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.state = 'waiting' and a.recipients @> $1::jsonb`, [JSON.stringify([{ address: addr }])]);

describe("owner decision: rule C on follow-ups that quote an approved pitch", () => {
  it("a new offer of a three-episode series above the unchanged quote of an approved single interview waits for Chris's fresh approval, at dispatch and at retry; a neutral reminder goes on its own", async () => {
    const w = await showsWorld(["A", "B"], { A: SERIES, B: NEUTRAL });
    const approvedA = (await actionTo(w, ADDR.A, "cold_outreach")).payload;

    // The neutral reminder to an approved recipient on the same account, above the unchanged quote: covered by
    // Chris's approval of that pitch, it goes on its own and nothing is asked again.
    expect(await until(w, 40, () => to(w, ADDR.B).length === 2)).toBe(true);
    const reminder = to(w, ADDR.B)[1]!.payload as any;
    expect(reminder.text).toContain(`${NEUTRAL}\n\n${quotedPitchLines((await actionTo(w, ADDR.B, "cold_outreach")).payload.pitch).join("\n")}`);
    expect(await waitingFor(w, ADDR.B)).toEqual([]);

    // The series offer quotes the same unchanged pitch, but proposes something Chris never approved: it waits for him
    // alone, showing the whole message and its named recipient; a staff reviewer cannot release it.
    const followA = await actionTo(w, ADDR.A, "follow_up");
    expect(followA.payload.pitch).toBe(approvedA.pitch);
    expect(followA.payload.text).toContain(`${SERIES}\n\n${quotedPitchLines(approvedA.pitch).join("\n")}`);
    const held = (await w.waiting()).filter((x) => x.kind === "follow_up");
    expect(held.map((x) => [x.action_id, x.requirements])).toEqual([[followA.id, ["rule_c"]]]);
    const shown = (await w.q(`select preview from ov.decision_items where id = $1`, [held[0]!.id]))[0].preview;
    expect(shown.text).toBe(followA.payload.text);
    expect(shown.recipients.map((r: any) => r.address)).toEqual([ADDR.A]);
    await expect(w.decide([held[0]!.id], "approve", "reviewer")).rejects.toThrow(/no authority/);
    await w.run(6);
    expect(to(w, ADDR.A)).toHaveLength(1);
    // Nothing else waits because of it: the reminder to B was not held.
    expect((await w.waiting()).map((x) => x.id)).toEqual([held[0]!.id]);

    // Chris approves the series offer; the first attempt fails on a transient provider error and, before the retry,
    // the offer becomes a five-episode series above the same quote. The retry rechecks rule C on the actual text: his
    // approval is void, nothing goes, and the entry returns once.
    w.inject({ op: SEND, kind: "transient", times: 1, retryAfterSeconds: 1800 });
    await w.decide([held[0]!.id], "approve", "owner");
    expect(await until(w, 3, () => w.calls.some((c) => c.op === SEND && /transient/.test(c.answer)))).toBe(true);
    expect(to(w, ADDR.A)).toHaveLength(1);
    const five = String(followA.payload.text).replace("three-episode", "five-episode");
    await w.h.su(`update ov.actions set payload = jsonb_set(jsonb_set(payload, '{text}', to_jsonb($2::text)), '{request,text}', to_jsonb($2::text)) where id = $1`, [followA.id, five]);
    await w.run(4);
    expect(to(w, ADDR.A)).toHaveLength(1);
    expect(await entryState(w, held[0]!.id)).toEqual({ state: "waiting", request_count: 2 });
    expect((await w.waiting()).map((x) => [x.id, x.requirements])).toEqual([[held[0]!.id, ["rule_c"]]]);

    // Approved as it now stands, it goes once, exactly as approved.
    await w.decide([held[0]!.id], "approve", "owner");
    expect(await until(w, 4, () => to(w, ADDR.A).length === 2)).toBe(true);
    expect((to(w, ADDR.A)[1]!.payload as any).text).toBe(five);
    await w.run(6);
    expect(to(w, ADDR.A)).toHaveLength(2);
    expect(to(w, ADDR.B)).toHaveLength(2);
  }, 900_000);

  it("a neutral reminder that goes on its own is rechecked at retry: a series offer put above the unchanged quote before the retry waits for Chris", async () => {
    const w = await showsWorld(["C"], { C: NEUTRAL });
    const approved = (await actionTo(w, ADDR.C, "cold_outreach")).payload;

    // The reminder's first attempt fails on a transient provider error: it was covered by his approval, so nothing
    // was asked.
    w.inject({ op: SEND, kind: "transient", times: 1, retryAfterSeconds: 1800 });
    expect(await until(w, 40, () => w.calls.some((c) => c.op === SEND && /transient/.test(c.answer)))).toBe(true);
    expect(to(w, ADDR.C)).toHaveLength(1);
    expect(await w.waiting()).toEqual([]);
    const follow = await actionTo(w, ADDR.C, "follow_up");
    const quote = quotedPitchLines(approved.pitch).join("\n");
    expect(follow.payload.text).toContain(`${NEUTRAL}\n\n${quote}`);

    // Before the retry, the message above the unchanged quote becomes the series offer (the quoted pitch, the
    // recipient and the account are untouched): at retry it waits for Chris and nothing goes.
    const offer = String(follow.payload.text).replace(NEUTRAL, SERIES);
    expect(offer).toContain(`${SERIES}\n\n${quote}`);
    await w.h.su(`update ov.actions set payload = jsonb_set(jsonb_set(payload, '{text}', to_jsonb($2::text)), '{request,text}', to_jsonb($2::text)) where id = $1`, [follow.id, offer]);
    await w.run(4);
    expect(to(w, ADDR.C)).toHaveLength(1);
    const held = await w.waiting();
    expect(held.map((x) => [x.action_id, x.kind, x.requirements])).toEqual([[follow.id, "follow_up", ["rule_c"]]]);
    await expect(w.decide([held[0]!.id], "approve", "reviewer")).rejects.toThrow(/no authority/);
    await w.run(3);
    expect(to(w, ADDR.C)).toHaveLength(1);

    // With his fresh approval it goes once, exactly as approved.
    await w.decide([held[0]!.id], "approve", "owner");
    expect(await until(w, 4, () => to(w, ADDR.C).length === 2)).toBe(true);
    expect((to(w, ADDR.C)[1]!.payload as any).text).toBe(offer);
    await w.run(6);
    expect(to(w, ADDR.C)).toHaveLength(2);
  }, 900_000);
});
