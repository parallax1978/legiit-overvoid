/**
 * Owner decision: rule C on follow-ups (OD-13, OD-17, OD-18, OD-19).
 *
 * Chris approves the exact pitch, its subject and its named recipients. A follow-up to a non-responder is written in
 * code from known neutral text: a known reminder above the approved pitch quoted verbatim, then the sender's verified
 * lines. Whatever the drafting model would write, its words never reach a follow-up, so the reminder is covered by his
 * approval and goes on its own. A follow-up that comes to carry anything else (a three-episode series instead of the
 * single interview he approved, in the body or in the subject) is a new pitch and needs his fresh approval, at dispatch
 * and at every retry, and the decision shows him the change. The quoted pitch alone never decides it.
 */
import { describe, expect, it } from "vitest";
import { familyWorld, type FamilyWorld } from "../families/kit";
import { PODCAST_SHOWS } from "../../src/families/sources";
import { RESPONDERS } from "../../packages/emulators/src/model-double";
import type { DiscoveryItem } from "../../src/providers/types";
import { INBOX, SEND, SENDER, entryState, to, until } from "./worlds";

const SHOWS = { A: "The Agency Operators Podcast", B: "Freelance Buyers Weekly", C: "Small Agency Hour", D: "Local Growth Radio" } as const;
const ADDR = { A: "bookings@agencyshow.example.com", B: "hello@buyersweekly.example.com", C: "host@smallagencyhour.example.com", D: "guests@localgrowthradio.example.com" } as const;
const SERIES = "Following up on my note below: rather than a single interview, Chris would love to do a three-episode series with you.";
const SERIES_SUBJECT = "Chris for a three-episode series on your show?";
const NEUTRAL = "Just checking whether my note below reached you.";
/** A follow-up quotes the approved pitch beneath its own text, line by line. */
const quotedPitchLines = (pitch: string) => pitch.split("\n").map((l) => `> ${l}`);

/**
 * The drafting model (a double at the model boundary): each first pitch offers Chris for a single guest interview;
 * asked for the follow-up to show A, it would offer a three-episode series instead, for the others a neutral reminder.
 * A follow-up to a pitch proposing Chris is written in code, so none of these follow-up words is ever sent.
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
  (await w.q(`select id, action_key, state, state_reason, decision_item_id, payload from ov.actions where kind = $2 and recipients @> $1::jsonb order by created_at desc`, [JSON.stringify([{ address: addr }]), kind]))[0];

/** A provider request for the follow-up to one address (a fault narrowed to it leaves every other send alone). */
const followUpTo = (addr: string) => (r: Record<string, any>) => r.form === "follow_up" && Array.isArray(r.recipients) && r.recipients.some((x: any) => x.address === addr);
/** The outgoing message changed in place before a send: its body as drafted and as the provider is sent it. */
const setBody = (w: FamilyWorld, id: string, text: string) => w.h.su(`update ov.actions set payload = jsonb_set(jsonb_set(payload, '{text}', to_jsonb($2::text)), '{request,text}', to_jsonb($2::text)) where id = $1`, [id, text]);
/** The outgoing message's subject line, as the provider is sent it, changed in place before a send. */
const setSubject = (w: FamilyWorld, id: string, subject: string) => w.h.su(`update ov.actions set payload = jsonb_set(payload, '{request,subject}', to_jsonb($2::text)) where id = $1`, [id, subject]);
const transients = (w: FamilyWorld, key: string) => w.calls.filter((c) => c.key === key && /transient/.test(c.answer)).length;
const preview = async (w: FamilyWorld, itemId: string) => (await w.q(`select preview from ov.decision_items where id = $1`, [itemId]))[0].preview;

const waitingFor = async (w: FamilyWorld, addr: string) =>
  w.q(`select d.id from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.state = 'waiting' and a.recipients @> $1::jsonb`, [JSON.stringify([{ address: addr }])]);

/** The owner's own examples of a new offer put above the unchanged quote of his approved single interview. */
const WEEKLY = "How about a weekly Q&A with Chris?";
const TOPIC = "Could Chris cover local lead generation instead of hiring SEO help?";

describe("owner decision: rule C on follow-ups that quote an approved pitch", () => {
  it("the owner's examples, each above the unchanged quote in the body or in the subject behind a real reply prefix, wait for Chris at dispatch: nothing reaches the provider and he sees the change", async () => {
    const w = await showsWorld(["A", "B", "C", "D"], {});
    const keys = ["A", "B", "C", "D"] as const;
    // Each follow-up's first attempt meets a transient provider error, so the outgoing message can be changed before
    // the retry; the retry is the attempt that is rechecked.
    for (const k of keys) w.inject({ op: SEND, kind: "transient", times: 1, retryAfterSeconds: 3 * 3600, match: followUpTo(ADDR[k]) });
    const follow = async (k: (typeof keys)[number]) => actionTo(w, ADDR[k], "follow_up");
    expect(await until(w, 40, async () => (await Promise.all(keys.map(follow))).every((f) => !!f && transients(w, f.action_key) === 1))).toBe(true);
    const f = Object.fromEntries(await Promise.all(keys.map(async (k) => [k, await follow(k)] as const))) as Record<(typeof keys)[number], any>;
    for (const k of keys) {
      expect(f[k].payload.text, k).toContain(`${NEUTRAL}\n\n${quotedPitchLines((await actionTo(w, ADDR[k], "cold_outreach")).payload.pitch).join("\n")}`);
      expect(to(w, ADDR[k]), k).toHaveLength(1);
    }
    const subjectOf = (k: (typeof keys)[number]) => (to(w, ADDR[k])[0]!.payload as any).subject ?? null;
    // A and B: the offer replaces the reminder above the unchanged quote; recipient, subject, quote and footer as sent.
    await setBody(w, f.A.id, String(f.A.payload.text).replace(NEUTRAL, WEEKLY));
    await setBody(w, f.B.id, String(f.B.payload.text).replace(NEUTRAL, TOPIC));
    // C and D: the body is the unchanged neutral reminder above the unchanged quote; the subject carries the offer
    // behind a real reply prefix.
    await setSubject(w, f.C.id, `Re: ${WEEKLY}`);
    await setSubject(w, f.D.id, `RE: Re: ${TOPIC}`);
    await w.run(6);
    // Nothing reached the provider: each follow-up made exactly its one failed attempt, and each waits for Chris alone.
    for (const k of keys) {
      expect(to(w, ADDR[k]), k).toHaveLength(1);
      expect(w.calls.filter((c) => c.key === f[k].action_key).map((c) => c.answer), k).toEqual(["transient"]);
    }
    const held = new Map((await w.waiting()).map((x) => [x.action_id, x]));
    for (const k of keys) expect([k, held.get(f[k].id)?.requirements], k).toEqual([k, ["rule_c"]]);
    const changes = async (k: (typeof keys)[number]) => (await preview(w, held.get(f[k].id)!.id)).ruleCChanges;
    expect(await changes("A")).toEqual([{ part: "body", before: null, after: WEEKLY }]);
    expect(await changes("B")).toEqual([{ part: "body", before: null, after: TOPIC }]);
    expect(await changes("C")).toEqual([{ part: "subject", before: subjectOf("C"), after: WEEKLY }]);
    expect(await changes("D")).toEqual([{ part: "subject", before: subjectOf("D"), after: TOPIC }]);
    for (const k of keys) await expect(w.decide([held.get(f[k].id)!.id], "approve", "reviewer"), k).rejects.toThrow(/no authority/);
    await w.run(4);
    for (const k of keys) expect(to(w, ADDR[k]), k).toHaveLength(1);
  }, 900_000);

  it("the drafting model's series offer never reaches a follow-up: the known reminder to B goes on its own with one provider call; the offer put above the unchanged quote in A's outgoing follow-up waits for Chris's fresh approval, at dispatch and at retry", async () => {
    const w = await showsWorld(["A", "B"], { A: SERIES, B: NEUTRAL });
    const approvedA = (await actionTo(w, ADDR.A, "cold_outreach")).payload;
    const approvedB = (await actionTo(w, ADDR.B, "cold_outreach")).payload;
    // A's follow-up meets a transient provider error on its first attempt; B's is left alone.
    w.inject({ op: SEND, kind: "transient", times: 1, retryAfterSeconds: 1800, match: followUpTo(ADDR.A) });

    // The neutral reminder to an approved recipient on the same account, above the unchanged quote: covered by
    // Chris's approval of that pitch, it goes on its own with exactly one provider call, and nothing is asked again.
    expect(await until(w, 40, () => to(w, ADDR.B).length === 2 && w.calls.some((c) => /transient/.test(c.answer)))).toBe(true);
    const followB = await actionTo(w, ADDR.B, "follow_up");
    const reminder = to(w, ADDR.B)[1]!.payload as any;
    expect(reminder.text).toContain(`${NEUTRAL}\n\n${quotedPitchLines(approvedB.pitch).join("\n")}`);
    expect(w.calls.filter((c) => c.key === followB.action_key).map((c) => c.answer)).toEqual(["submitted"]);
    expect(followB.decision_item_id).toBeNull();
    expect(await waitingFor(w, ADDR.B)).toEqual([]);

    // The drafting model would have offered a three-episode series to A; the follow-up is written from known neutral
    // text instead, so the offer is in no body and no subject the provider was sent, and nothing waits.
    for (const sent of w.writes.filter((x) => x.op === SEND)) {
      expect(String((sent.payload as any).text), sent.key).not.toContain("three-episode");
      expect(String((sent.payload as any).subject ?? ""), sent.key).not.toContain("three-episode");
    }
    const followA = await actionTo(w, ADDR.A, "follow_up");
    expect(followA.payload.pitch).toBe(approvedA.pitch);
    expect(followA.payload.text).toContain(`${NEUTRAL}\n\n${quotedPitchLines(approvedA.pitch).join("\n")}`);
    expect(followA.payload.text).not.toContain(SERIES);
    expect(transients(w, followA.action_key)).toBe(1);
    expect(to(w, ADDR.A)).toHaveLength(1);
    expect(await w.waiting()).toEqual([]);

    // Before A's follow-up is sent, the series offer is put above the unchanged quote in the outgoing message (the
    // recipient, subject, quote and footer untouched). It proposes something Chris never approved: at dispatch it
    // waits for him alone, showing the whole message, its named recipient and the change; a staff reviewer cannot
    // release it.
    const offer = String(followA.payload.text).replace(NEUTRAL, SERIES);
    expect(offer).toContain(`${SERIES}\n\n${quotedPitchLines(approvedA.pitch).join("\n")}`);
    await setBody(w, followA.id, offer);
    await w.run(4);
    expect(to(w, ADDR.A)).toHaveLength(1);
    const held = (await w.waiting()).filter((x) => x.kind === "follow_up");
    expect(held.map((x) => [x.action_id, x.requirements])).toEqual([[followA.id, ["rule_c"]]]);
    const shown = await preview(w, held[0]!.id);
    expect(shown.text).toBe(offer);
    expect(shown.recipients.map((r: any) => r.address)).toEqual([ADDR.A]);
    expect(shown.ruleCChanges).toEqual([{ part: "body", before: null, after: SERIES }]);
    await expect(w.decide([held[0]!.id], "approve", "reviewer")).rejects.toThrow(/no authority/);
    await w.run(6);
    expect(to(w, ADDR.A)).toHaveLength(1);
    // Nothing else waits because of it: the reminder to B was not held.
    expect((await w.waiting()).map((x) => x.id)).toEqual([held[0]!.id]);

    // Chris approves the series offer; the next attempt fails on a transient provider error and, before the retry,
    // the offer becomes a five-episode series above the same quote. The retry rechecks rule C on the actual text: his
    // approval is void, nothing goes, and the entry returns once, showing the new change.
    w.inject({ op: SEND, kind: "transient", times: 1, retryAfterSeconds: 1800, key: followA.action_key });
    await w.decide([held[0]!.id], "approve", "owner");
    expect(await until(w, 3, () => transients(w, followA.action_key) === 2)).toBe(true);
    expect(to(w, ADDR.A)).toHaveLength(1);
    const five = offer.replace("three-episode", "five-episode");
    await setBody(w, followA.id, five);
    await w.run(4);
    expect(to(w, ADDR.A)).toHaveLength(1);
    expect(await entryState(w, held[0]!.id)).toEqual({ state: "waiting", request_count: 2 });
    expect((await w.waiting()).map((x) => [x.id, x.requirements])).toEqual([[held[0]!.id, ["rule_c"]]]);
    expect((await preview(w, held[0]!.id)).ruleCChanges).toEqual([{ part: "body", before: null, after: SERIES.replace("three-episode", "five-episode") }]);
    await expect(w.decide([held[0]!.id], "approve", "reviewer")).rejects.toThrow(/no authority/);
    await w.run(2);
    expect(to(w, ADDR.A)).toHaveLength(1);

    // Approved as it now stands, it goes once, exactly as approved.
    await w.decide([held[0]!.id], "approve", "owner");
    expect(await until(w, 4, () => to(w, ADDR.A).length === 2)).toBe(true);
    expect((to(w, ADDR.A)[1]!.payload as any).text).toBe(five);
    await w.run(6);
    expect(to(w, ADDR.A)).toHaveLength(2);
    expect(to(w, ADDR.B)).toHaveLength(2);
  }, 900_000);

  it("a series offer put into the subject line of A's outgoing follow-up, behind a reply prefix and over the unchanged neutral reminder, waits for Chris's fresh approval at dispatch and at retry", async () => {
    const w = await showsWorld(["A"], { A: SERIES });
    const approved = await actionTo(w, ADDR.A, "cold_outreach");
    w.inject({ op: SEND, kind: "transient", times: 1, retryAfterSeconds: 1800, match: followUpTo(ADDR.A) });
    expect(await until(w, 40, () => w.calls.some((c) => /transient/.test(c.answer)))).toBe(true);
    expect(to(w, ADDR.A)).toHaveLength(1);
    expect(await w.waiting()).toEqual([]);
    const follow = await actionTo(w, ADDR.A, "follow_up");
    const body = String(follow.payload.text);
    expect(body).toContain(`${NEUTRAL}\n\n${quotedPitchLines(approved.payload.pitch).join("\n")}`);
    expect(follow.payload.request.subject ?? null).toBe(approved.payload.request.subject ?? null);

    // Before the retry, only the subject changes: it now offers a series, behind a reply prefix. The body is the
    // unchanged known reminder above the unchanged quote. At dispatch it waits for Chris alone, showing the change.
    await setSubject(w, follow.id, `Re: ${SERIES_SUBJECT}`);
    await w.run(4);
    expect(to(w, ADDR.A)).toHaveLength(1);
    const held = await w.waiting();
    expect(held.map((x) => [x.action_id, x.kind, x.requirements])).toEqual([[follow.id, "follow_up", ["rule_c"]]]);
    const shown = await preview(w, held[0]!.id);
    expect([shown.subject, shown.text]).toEqual([`Re: ${SERIES_SUBJECT}`, body]);
    expect(shown.ruleCChanges).toEqual([{ part: "subject", before: approved.payload.request.subject ?? null, after: SERIES_SUBJECT }]);
    await expect(w.decide([held[0]!.id], "approve", "reviewer")).rejects.toThrow(/no authority/);
    await w.run(3);
    expect(to(w, ADDR.A)).toHaveLength(1);

    // Chris approves it; the next attempt fails on a transient error and, before the retry, the subject becomes a
    // five-episode series: void at retry, nothing goes, the entry returns once.
    w.inject({ op: SEND, kind: "transient", times: 1, retryAfterSeconds: 1800, key: follow.action_key });
    await w.decide([held[0]!.id], "approve", "owner");
    expect(await until(w, 3, () => transients(w, follow.action_key) === 2)).toBe(true);
    expect(to(w, ADDR.A)).toHaveLength(1);
    const five = `Re: ${SERIES_SUBJECT.replace("three-episode", "five-episode")}`;
    await setSubject(w, follow.id, five);
    await w.run(4);
    expect(to(w, ADDR.A)).toHaveLength(1);
    expect(await entryState(w, held[0]!.id)).toEqual({ state: "waiting", request_count: 2 });
    expect((await w.waiting()).map((x) => [x.id, x.requirements])).toEqual([[held[0]!.id, ["rule_c"]]]);
    await expect(w.decide([held[0]!.id], "approve", "reviewer")).rejects.toThrow(/no authority/);

    // Approved as it now stands, it goes once, exactly as approved.
    await w.decide([held[0]!.id], "approve", "owner");
    expect(await until(w, 4, () => to(w, ADDR.A).length === 2)).toBe(true);
    expect([(to(w, ADDR.A)[1]!.payload as any).subject, (to(w, ADDR.A)[1]!.payload as any).text]).toEqual([five, body]);
    await w.run(6);
    expect(to(w, ADDR.A)).toHaveLength(2);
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
