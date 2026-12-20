import { describe, expect, it } from "vitest";
import { collectRequirements, evaluateRequirements, scopeFor, canChangeReviewControl, detectCommitsChris, detectProposesChris, neutralReminder, NEUTRAL_REMINDERS, ruleCChanges, ruleCProposal, type ActionForPolicy, type Decision, type PolicyContext } from "./approvals";
import type { RequirementKind, Role } from "../types";

const ctx: PolicyContext = { openConversationHandles: new Set(["@pub"]), heldReplyDraftIds: new Set(["draft-held"]) };
const ON = { review_a: true, review_b: true };
const OFF = { review_a: false, review_b: false };

function act(p: Partial<ActionForPolicy> = {}): ActionForPolicy {
  return {
    id: "a1", kind: "original", channel: "x", operation: "x.posts.create", spendEffect: "none", accountId: "acc-legiit-x",
    contentVersionId: "v1", contentHash: "h1", text: "Five ways agencies cut SEO fulfilment time.", recipients: [], attachments: [], ...p,
  };
}
const roles: Record<string, Role[]> = { chris: ["owner"], staff: ["reviewer"], buyer: ["purchase_approver"], viewer: ["viewer"] };
const rolesOf = (u: string) => roles[u] ?? [];
const decide = (who: string, a: ActionForPolicy, kinds: RequirementKind[], opts: Partial<Decision> = {}): Decision => ({
  id: `d-${who}-${kinds.join("+")}`, deciderUserId: who, verdict: "approve", covers: kinds.map((k) => scopeFor(k, a)), stepUp: false, decidedAt: "2026-12-19T10:00:00Z", ...opts,
});

const guestReply = act({
  id: "r1", kind: "reply", channel: "email", operation: "outreach.reply", conversationId: "conv-9",
  recipients: [{ id: "host-1", address: "host@podcast.example" }],
  text: "Thanks for asking! Chris Walker would love to join your podcast as a guest to talk about outsourcing SEO.",
  proposesChris: true, pitch: "Chris Walker would love to join your podcast as a guest to talk about outsourcing SEO.",
});

describe("what runs and what waits (OD-13 to OD-15)", () => {
  it("original content, newsletters, return campaigns, cold outreach and follow-ups need no review", () => {
    for (const kind of ["original", "newsletter", "return_campaign", "cold_outreach", "follow_up"] as const) {
      expect(collectRequirements(act({ kind }), ctx, ON).requirements, kind).toEqual([]);
    }
  });
  it("a reply or requested item waits for review A", () => {
    expect(collectRequirements(act({ kind: "reply", conversationId: "c" }), ctx, ON).requirements).toEqual(["review_a"]);
    expect(collectRequirements(act({ kind: "requested_item", conversationId: "c" }), ctx, ON).requirements).toEqual(["review_a"]);
  });
  it("a post that mentions a handle with an open conversation is a reply", () => {
    expect(collectRequirements(act({ mentions: ["@pub"] }), ctx, ON).requirements).toEqual(["review_a"]);
    expect(collectRequirements(act({ mentions: ["PUB"] }), ctx, ON).requirements).toEqual(["review_a"]);
  });
  it("a held reply can never leave as a post or on another channel", () => {
    const r = collectRequirements(act({ derivedFrom: ["draft-held"] }), ctx, ON);
    expect(r.refusals.map((x) => x.code)).toEqual(["held_reply_side_door"]);
  });
  it("any change to a published asset waits for review B, including a rollback", () => {
    expect(collectRequirements(act({ kind: "modify_published", liveTarget: { assetId: "post-1", url: "https://x", stateHash: "s1" } }), ctx, ON).requirements).toEqual(["review_b"]);
  });
});

describe("overlapping approvals (OD-19)", () => {
  it("a guest reply needs review A and rule C; a staff approval alone does not release it", () => {
    const req = collectRequirements(guestReply, ctx, ON).requirements;
    expect(req).toEqual(["review_a", "rule_c"]);
    const st = evaluateRequirements(guestReply, req, [decide("staff", guestReply, ["review_a", "rule_c"])], rolesOf);
    expect(st.find((s) => s.kind === "review_a")?.state).toBe("satisfied");
    expect(st.find((s) => s.kind === "rule_c")?.state).toBe("void"); // staff lacks authority for rule C
  });
  it("with review A off the guest reply still waits for Chris", () => {
    expect(collectRequirements(guestReply, ctx, OFF).requirements).toEqual(["rule_c"]);
  });
  it("one decision by Chris on a screen showing both scopes satisfies both", () => {
    const req = collectRequirements(guestReply, ctx, ON).requirements;
    const st = evaluateRequirements(guestReply, req, [decide("chris", guestReply, ["review_a", "rule_c"])], rolesOf);
    expect(st.every((s) => s.state === "satisfied")).toBe(true);
  });
  it("a decision that does not name a scope does not satisfy it", () => {
    const req = collectRequirements(guestReply, ctx, ON).requirements;
    const st = evaluateRequirements(guestReply, req, [decide("chris", guestReply, ["review_a"])], rolesOf);
    expect(st.find((s) => s.kind === "rule_c")?.state).toBe("open");
  });
  it("a reply that would accept a fee needs a purchase approval with the second sign-in step as well as review A", () => {
    const fee = act({ kind: "reply", conversationId: "c2", channel: "email", operation: "outreach.reply", text: "Sounds good, we'll pay the $500 fee for the placement.", financial: { commits: true, amountMinor: 50000, currency: "USD" } });
    const req = collectRequirements(fee, ctx, ON).requirements;
    expect(req).toEqual(["purchase", "review_a"]);
    const noStep = evaluateRequirements(fee, req, [decide("staff", fee, ["review_a"]), decide("buyer", fee, ["purchase"])], rolesOf);
    expect(noStep.find((s) => s.kind === "purchase")?.state).toBe("void");
    const ok = evaluateRequirements(fee, req, [decide("staff", fee, ["review_a"]), decide("buyer", fee, ["purchase"], { stepUp: true })], rolesOf);
    expect(ok.every((s) => s.state === "satisfied")).toBe(true);
  });
  it("a later reject revokes a purchase approval, and wins a tie at the same instant", () => {
    const buy = act({ kind: "paid_launch", channel: "google_ads", operation: "googleads.campaigns.create", spendEffect: "may_commit_or_increase", financial: { commits: true, amountMinor: 40000, currency: "USD" } });
    const approved = decide("buyer", buy, ["purchase"], { stepUp: true, decidedAt: "2026-12-19T10:00:00Z" });
    expect(evaluateRequirements(buy, ["purchase"], [approved], rolesOf)[0]?.state).toBe("satisfied");
    for (const at of ["2026-12-19T10:00:00Z", "2026-12-19T11:00:00Z"]) {
      const revoked = decide("buyer", buy, ["purchase"], { id: `revoke-${at}`, verdict: "reject", decidedAt: at });
      expect(evaluateRequirements(buy, ["purchase"], [revoked, approved], rolesOf)[0]?.state).toBe("rejected");
      expect(evaluateRequirements(buy, ["purchase"], [approved, revoked], rolesOf)[0]?.state).toBe("rejected");
    }
    // A reject by someone without purchase authority revokes nothing.
    const stranger = decide("staff", buy, ["purchase"], { verdict: "reject", decidedAt: "2026-12-19T12:00:00Z" });
    expect(evaluateRequirements(buy, ["purchase"], [stranger, approved], rolesOf)[0]?.state).toBe("satisfied");
  });
  it("detects fee acceptance in words even without a structured flag", () => {
    const req = collectRequirements(act({ kind: "reply", conversationId: "c3", text: "Happy with the fee, please invoice us." }), ctx, OFF).requirements;
    expect(req).toContain("purchase");
  });
  it("a change to a published page that also commits money needs review B and purchase", () => {
    const a = act({ kind: "modify_published", liveTarget: { assetId: "lp", url: "https://x", stateHash: "s" }, financial: { commits: true, amountMinor: 1000, currency: "USD" } });
    expect(collectRequirements(a, ctx, ON).requirements).toEqual(["purchase", "review_b"]);
  });
  it("provider billing has no approval path", () => {
    const r = collectRequirements(act({ operation: "getresponse.account.upgrade", spendEffect: "provider_plan_or_billing" }), ctx, ON);
    expect(r.refusals.map((x) => x.code)).toContain("provider_billing");
  });
});

describe("approval scope is rechecked at dispatch and retry (OD-18)", () => {
  const reply = act({ kind: "reply", conversationId: "c", recipients: [{ id: "p1", address: "p1@x" }], attachments: [{ id: "f", hash: "fh1" }] });
  const approved = [decide("staff", reply, ["review_a"])];
  const check = (a: ActionForPolicy) => evaluateRequirements(a, ["review_a"], approved, rolesOf)[0]!.state;
  it("satisfied for the exact scope", () => expect(check(reply)).toBe("satisfied"));
  it("void for a changed recipient", () => expect(check({ ...reply, recipients: [{ id: "p2", address: "p2@x" }] })).toBe("void"));
  it("void for a changed address under the same recipient id", () => expect(check({ ...reply, recipients: [{ id: "p1", address: "other@x" }] })).toBe("void"));
  it("satisfied when only the address's letter case differs", () => expect(check({ ...reply, recipients: [{ id: "p1", address: "P1@X" }] })).toBe("satisfied"));
  it("void for a changed attachment", () => expect(check({ ...reply, attachments: [{ id: "f", hash: "fh2" }] })).toBe("void"));
  it("void for a new content version", () => expect(check({ ...reply, contentHash: "h2" })).toBe("void"));
  it("void for a changed account", () => expect(check({ ...reply, accountId: "other" })).toBe("void"));
  it("void for a changed live target", () => {
    const b = act({ kind: "modify_published", liveTarget: { assetId: "p", url: "u", stateHash: "s1" } });
    const d = [decide("staff", b, ["review_b"])];
    expect(evaluateRequirements({ ...b, liveTarget: { assetId: "p", url: "u", stateHash: "s2" } }, ["review_b"], d, rolesOf)[0]!.state).toBe("void");
  });
  it("void when the reviewer has lost the role", () => {
    expect(evaluateRequirements(reply, ["review_a"], approved, () => ["viewer"])[0]!.state).toBe("void");
  });
  it("rejected stays rejected", () => {
    expect(evaluateRequirements(reply, ["review_a"], [decide("staff", reply, ["review_a"], { verdict: "reject" })], rolesOf)[0]!.state).toBe("rejected");
  });
});

describe("rule C (OD-17)", () => {
  const pitch = "Chris Walker would love to join your show as a guest to talk about running an SEO agency.";
  const p = (recips: string[], text = pitch) => act({ kind: "cold_outreach", channel: "email", operation: "outreach.send", proposesChris: true, pitch: text, text, recipients: recips.map((r) => ({ id: r, address: `${r}@x` })) });
  const list = p(["h1", "h2", "h3"]);
  const listDecision = [decide("chris", list, ["rule_c"])];
  it("a list approval covers each named recipient", () => {
    expect(evaluateRequirements(p(["h2"]), ["rule_c"], listDecision, rolesOf)[0]!.state).toBe("satisfied");
  });
  it("an added recipient needs fresh approval", () => {
    expect(evaluateRequirements(p(["h4"]), ["rule_c"], listDecision, rolesOf)[0]!.state).toBe("void");
  });
  it("a changed pitch needs fresh approval", () => {
    expect(evaluateRequirements(p(["h1"], pitch + " He can also cover pricing."), ["rule_c"], listDecision, rolesOf)[0]!.state).toBe("void");
  });
  it("applies whatever reviews A and B are", () => {
    expect(collectRequirements(p(["h1"]), ctx, OFF).requirements).toEqual(["rule_c"]);
  });
  it("is detected from wording", () => {
    expect(detectProposesChris({ text: "We'd love to have Chris Walker as a speaker at your summit. Chris could walk through pricing." })).toBe(true);
    expect(detectProposesChris({ text: "Chris Walker founded Legiit in 2018." })).toBe(false);
  });
  it("nothing commits him to attend, whoever approved it", () => {
    const commits = [
      "Great news: Chris is confirmed for your show.",
      "We're happy to accept your invitation on Chris's behalf.",
      "Please book Chris for the 14th.",
      "Chris will join your podcast on Tuesday at 3pm.",
      "Count Chris in!",
      "Chris has agreed to the panel.",
      "Chris will be there.",
    ];
    for (const text of commits) {
      expect(detectCommitsChris(text), text).toBe(true);
      const a = act({ kind: "reply", channel: "email", operation: "outreach.reply", conversationId: "conv-9", text, recipients: [{ id: "h1", address: "h1@x" }] });
      expect(collectRequirements(a, ctx, OFF).refusals.map((r) => r.code), text).toContain("commits_chris");
    }
    // Proposing him stays possible (rule C); so does saying what a talk would cover or passing on his own decision.
    for (const text of [pitch, "Chris could walk your listeners through pricing a retainer.", "Chris will decide on appearances himself; we'll pass this on.", "Thanks for the invitation. I'll share it with Chris.", "Chris Walker founded Legiit in 2018."]) {
      expect(detectCommitsChris(text), text).toBe(false);
    }
  });
});

describe("rule C on a follow-up that quotes the approved pitch (OD-17, OD-18)", () => {
  // Chris approved a single guest interview for one named host. A follow-up quotes that pitch, unchanged, the way
  // production writes it (each line prefixed with "> "), under new text and above the sender's required lines.
  const pitch = "Hi there,\n\nChris Walker would love to join The Agency Operators Podcast as a guest for a single interview on hiring SEO help.";
  const footer = "Legiit, 100 Example Avenue, Springfield, IL 62701, USA";
  // The footer is the sender's postal address, written in code from the recorded sender identity; whoever evaluates
  // the action reads that identity from first-party records (setting outreach.sender), never from the draft.
  const sender = { name: "Legiit", postalAddress: footer, replyAddress: null };
  const quoted = pitch.split("\n").map((l) => `> ${l}`).join("\n");
  const host = [{ id: "bookings@show.example", address: "bookings@show.example" }];
  const first = act({ kind: "cold_outreach", channel: "outreach", accountId: "mail-legiit", proposesChris: true, pitch, text: `${pitch}\n\n${footer}`, recipients: host, sender });
  const approved = [decide("chris", first, ["rule_c"])];
  const followUp = (above: string, p: Partial<ActionForPolicy> = {}) => act({ id: "f1", kind: "follow_up", channel: "outreach", accountId: "mail-legiit", contentHash: "h-follow", proposesChris: true, pitch, text: `${above}\n\n${quoted}\n\n${footer}`, recipients: host, sender, ...p });
  const state = (a: ActionForPolicy) => evaluateRequirements(a, collectRequirements(a, ctx, OFF).requirements, approved, rolesOf).find((s) => s.kind === "rule_c")?.state;
  const series = "Following up on my note below: rather than a single interview, Chris would love to do a three-episode series with you.";

  it("a new offer of a three-episode series above the unchanged quote needs Chris's fresh approval", () => {
    expect(collectRequirements(followUp(series), ctx, OFF).requirements).toEqual(["rule_c"]);
    expect(state(followUp(series))).toBe("void");
  });
  it("other new proposals above the unchanged quote need it too, however they are worded", () => {
    for (const above of [
      "Quick follow-up: Chris could also join your panel at the spring summit.",
      "Would a recurring monthly segment with Chris work better for you?",
      "How about a two-part interview instead?",
      "We'd be happy to offer Chris for a keynote as well.",
    ]) expect(state(followUp(above)), above).toBe("void");
  });
  it("a neutral reminder over the unchanged pitch to an approved recipient on the same account stays covered", () => {
    for (const above of ["Just checking whether my note below reached you.", "Bumping my note below in case it got buried. Thanks!", "Just following up on my note below about the interview."]) {
      expect(state(followUp(above)), above).toBe("satisfied");
    }
    // Lines repeated from the approved pitch are not new text.
    expect(state(followUp("Chris Walker would love to join The Agency Operators Podcast as a guest for a single interview on hiring SEO help."))).toBe("satisfied");
  });
  it("the neutral reminder keeps every other check: recipients, account and attachments", () => {
    const neutral = "Just checking whether my note below reached you.";
    expect(state(followUp(neutral, { recipients: [...host, { id: "producer@show.example", address: "producer@show.example" }] }))).toBe("void");
    expect(state(followUp(neutral, { accountId: "mail-other" }))).toBe("void");
    expect(state(followUp(neutral, { attachments: [{ id: "kit", hash: "k1" }] }))).toBe("void");
  });
  it("a follow-up whose quote no longer matches the approved pitch needs fresh approval", () => {
    const edited = followUp("Just checking whether my note below reached you.", { text: `Just checking whether my note below reached you.\n\n${quoted.replace("a single interview", "a three-episode series")}\n\n${footer}` });
    expect(state(edited)).toBe("void");
  });
  it("Chris's fresh approval binds the whole message: a later change to the new text voids it at retry", () => {
    const held = followUp(series);
    const fresh = [decide("chris", held, ["rule_c"])];
    expect(evaluateRequirements(held, ["rule_c"], fresh, rolesOf)[0]!.state).toBe("satisfied");
    expect(evaluateRequirements(followUp(series.replace("three-episode", "five-episode")), ["rule_c"], fresh, rolesOf)[0]!.state).toBe("void");
    expect(evaluateRequirements(followUp("Just checking whether my note below reached you."), ["rule_c"], fresh, rolesOf)[0]!.state).toBe("void");
  });
  it("reads the body the provider is sent: a subject naming Chris on the approved first pitch is not new text in its follow-ups", () => {
    const titled = act({ ...first, text: `Chris Walker as a guest on The Agency Operators Podcast\n${pitch}\n\n${footer}`, body: `${pitch}\n\n${footer}` });
    const list = [decide("chris", titled, ["rule_c"])];
    const neutral = followUp("Just checking whether my note below reached you.");
    expect(evaluateRequirements({ ...neutral, body: neutral.text }, ["rule_c"], list, rolesOf)[0]!.state).toBe("satisfied");
    expect(evaluateRequirements({ ...followUp(series), body: followUp(series).text }, ["rule_c"], list, rolesOf)[0]!.state).toBe("void");
  });
  it("a recorded pitch that is no longer in the message binds the pitch and the message together", () => {
    expect(state(followUp("Just checking whether my note below reached you.", { pitch: "A changed pitch for Chris" }))).toBe("void");
    expect(state(act({ ...first, pitch: "A changed pitch for Chris" }))).toBe("void");
  });
  it("a subject line that offers something new needs Chris's fresh approval; the approved subject under 'Re:' with a neutral reminder stays covered", () => {
    const subject = "Chris Walker as a guest on The Agency Operators Podcast";
    const titled = act({ ...first, subject });
    const list = [decide("chris", titled, ["rule_c"])];
    const neutral = "Just checking whether my note below reached you.";
    const on = (a: ActionForPolicy) => evaluateRequirements(a, ["rule_c"], list, rolesOf)[0]!.state;
    expect(on(followUp(neutral, { subject: `Re: ${subject}` }))).toBe("satisfied");
    // The body is the unchanged quote under a neutral reminder; only the subject now offers a series.
    expect(on(followUp(neutral, { subject: "Re: Chris for a three-episode series on your show?" }))).toBe("void");
    expect(on(act({ ...titled, subject: "Chris could also join your panel at the spring summit" }))).toBe("void");
    // He approves the subject with the pitch: a different subject needs his fresh approval, whatever it says; the
    // approved subject under the usual reply and forward prefixes stays covered.
    const plain = act({ ...first, subject: "Quick question" });
    const plainList = [decide("chris", plain, ["rule_c"])];
    const plainState = (s: string) => evaluateRequirements(followUp(neutral, { subject: s }), ["rule_c"], plainList, rolesOf)[0]!.state;
    expect(plainState("Re: Following up")).toBe("void");
    for (const s of ["Quick question", "Re: Quick question", "RE: Quick question", "re: Quick question", "Re: Re: Quick question", "Fwd: Quick question", "FW: Quick question", "AW: Quick question", "Antw: Quick question", "SV: Quick question", "Re[2]: Quick question", "Re:  Quick  question"]) {
      expect(plainState(s), s).toBe("satisfied");
    }
    for (const s of ["Re: Quick question about a weekly Q&A", "Re: Quick questions", "Quick question - Chris for a series?", "Re: Following up: Quick question"]) expect(plainState(s), s).toBe("void");
    expect(ruleCProposal(followUp(neutral, { subject: "Re: Chris for a three-episode series on your show?" }))).toBe(`Subject: Chris for a three-episode series on your show?\n\n${pitch}`);
  });
  describe("the owner's examples: a new offer cannot ride on his approval of one interview", () => {
    // Chris approved one interview about hiring SEO help for one named host, with this subject. The recipient, the
    // subject, the quoted pitch and the footer stay unchanged; only the text above the quote or the subject changes.
    const subject = "Chris Walker as a guest on The Agency Operators Podcast";
    const titled = act({ ...first, subject });
    const list = [decide("chris", titled, ["rule_c"])];
    const offers = ["How about a weekly Q&A with Chris?", "Could Chris cover local lead generation instead of hiring SEO help?"];
    const withControlsOn = (a: ActionForPolicy) => {
      const req = collectRequirements(a, ctx, ON).requirements;
      expect(req, a.text).toContain("rule_c");
      return evaluateRequirements(a, req, list, rolesOf).find((s) => s.kind === "rule_c")?.state;
    };
    it("in the body, above the unchanged quote, with review controls on", () => {
      for (const offer of offers) expect(withControlsOn(followUp(offer, { subject: `Re: ${subject}` })), offer).toBe("void");
    });
    it("in the subject, behind a real reply prefix, over an unchanged neutral reminder, with review controls on", () => {
      const neutral = "Just checking whether my note below reached you.";
      for (const offer of offers) {
        for (const s of [`Re: ${offer}`, `RE: Re: ${offer}`, `Re: ${subject} - ${offer}`]) expect(withControlsOn(followUp(neutral, { subject: s })), s).toBe("void");
      }
      // The approved subject under a reply prefix, with the neutral reminder, is still covered.
      expect(withControlsOn(followUp(neutral, { subject: `Re: ${subject}` }))).toBe("satisfied");
    });
  });
  describe("the binding is structural: only parts that cannot carry a proposal ride on his approval", () => {
    const subject = "Chris Walker as a guest on The Agency Operators Podcast";
    const titled = act({ ...first, subject });
    const list = [decide("chris", titled, ["rule_c"])];
    const at = (a: ActionForPolicy) => evaluateRequirements(a, collectRequirements(a, ctx, ON).requirements, list, rolesOf).find((s) => s.kind === "rule_c")?.state;
    const reply = (above: string, p: Partial<ActionForPolicy> = {}) => followUp(above, { subject: `Re: ${subject}`, ...p });

    it("a neutral reminder Overvoid generates, with a reply prefix, the quoted pitch and the verified footer, goes on its own", () => {
      for (const step of [1, 2, 3, 4, 7]) {
        const reminder = neutralReminder(step);
        expect(NEUTRAL_REMINDERS.map((r) => r.text)).toContain(reminder);
        expect(at(reply(reminder)), reminder).toBe("satisfied");
      }
      expect(neutralReminder(1)).toBe("Just checking whether my note below reached you.");
      // Every generated reminder needs no word of the approved pitch to stand.
      for (const r of NEUTRAL_REMINDERS.filter((x) => !x.namesApproved)) expect(at(reply(r.text, { pitch: pitch.replace("interview", "talk"), text: `${r.text}\n\n${quoted.replace("interview", "talk")}\n\n${footer}` })), r.text).toBe("void");
    });
    it("ordinary quotation formatting and the verified sender's lines stand: '>' on empty lines, an attribution by the sender, every footer line", () => {
      const gmail = pitch.split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n");
      const s = { name: "Legiit", postalAddress: footer, replyAddress: "hello@legiit.example" };
      const lines = ["This is a business solicitation from Legiit.", footer, 'If you would rather not hear from us again, reply "unsubscribe" or write to hello@legiit.example and we will not email you again.'];
      const body = (attribution: string) => `${neutralReminder(1)}\n\n${attribution}\n${gmail}\n\n${lines.join("\n")}`;
      for (const attribution of ["On Tue, 15 Dec 2026 at 10:02, Legiit <hello@legiit.example> wrote:", "On 2026-12-15 10:02, Legiit wrote:", "On Dec 15, 2026, at 10:02 AM, hello@legiit.example wrote:"]) {
        expect(at(reply("", { text: body(attribution), sender: s })), attribution).toBe("satisfied");
      }
      // The attribution may name only the verified sender and a date; anything else in it is new text.
      for (const attribution of ["On Tue, 15 Dec 2026, Chris for a weekly Q&A wrote:", "On a weekly basis, Legiit wrote:", "On Tue, 15 Dec 2026, Chris Walker <chris@legiit.example> wrote:"]) {
        expect(at(reply("", { text: body(attribution), sender: s })), attribution).toBe("void");
      }
      // Footer lines count only as the recorded sender identity produces them: without that record, or for another
      // sender, they are new text.
      expect(at(reply("", { text: body("On 2026-12-15 10:02, Legiit wrote:"), sender: null }))).toBe("void");
      expect(at(reply("", { text: body("On 2026-12-15 10:02, Legiit wrote:"), sender: { ...s, postalAddress: "1 Other Road, Elsewhere" } }))).toBe("void");
    });
    it("a changed offer, format, frequency, topic or commitment needs his fresh approval, however it is worded", () => {
      for (const above of [
        "Chris could also join your panel at the spring summit.", // offer
        "Could Chris do it as a live panel instead?", // format
        "How about a weekly Q&A with Chris?", // frequency
        "Could Chris cover local lead generation instead of hiring SEO help?", // topic
        "Chris can also share the episode with his newsletter readers.", // commitment
        "Hope you're well!", // wording no list would flag: still not known neutral text
        "Just checking whether my note below reached you. Also, a weekly Q&A?", // a known reminder with more on its line
        "just checking whether my note below reached you", // close to a known reminder, not the same text
      ]) expect(at(reply(above)), above).toBe("void");
    });
    it("a new proposal cannot ride anywhere in the message: below the quote, below the footer, as a quoted line, as a second reminder, or in the sender name", () => {
      const offer = "How about a weekly Q&A with Chris?";
      const r = neutralReminder(1);
      for (const text of [
        `${r}\n\n${quoted}\n\n${offer}\n\n${footer}`,
        `${r}\n\n${quoted}\n\n${footer}\n\n${offer}`,
        `${r}\n\n${quoted}\n> ${offer}\n\n${footer}`,
        `${r}\n\n${offer}\n${quoted}\n\n${footer}`,
        `${r}\n${neutralReminder(2)}\n\n${quoted}\n\n${footer}`,
        `${r}\n\n${quoted}\n\n${footer} ${offer}`,
      ]) expect(at(reply("", { text })), text).toBe("void");
      expect(at(reply(r, { fromName: "Chris - weekly Q&A" }))).toBe("void");
      expect(at(reply(r, { fromName: "Legiit" }))).toBe("satisfied");
      // A second message that only repeats whole lines of the approved pitch adds nothing.
      expect(at(reply(r, { text: `${r}\n\nHi there,\n\n${quoted}\n\n${footer}` }))).toBe("satisfied");
    });
    it("a reminder naming the approved format counts only where the approved pitch names it", () => {
      const keynote = "Hi there,\n\nChris Walker would love to give a keynote at your summit on hiring SEO help.";
      const kq = keynote.split("\n").map((l) => `> ${l}`).join("\n");
      const kFirst = act({ ...first, pitch: keynote, text: `${keynote}\n\n${footer}`, subject });
      const kList = [decide("chris", kFirst, ["rule_c"])];
      const k = (above: string) => evaluateRequirements(followUp(above, { pitch: keynote, text: `${above}\n\n${kq}\n\n${footer}`, subject: `Re: ${subject}` }), ["rule_c"], kList, rolesOf)[0]!.state;
      expect(k("Just following up on my note below about the interview.")).toBe("void");
      expect(k(neutralReminder(1))).toBe("satisfied");
      expect(at(reply("Just following up on my note below about the interview."))).toBe("satisfied");
    });
    it("an added recipient, another account, other attachments or a changed subject needs his fresh approval; a recipient he named stays covered", () => {
      const r = neutralReminder(1);
      expect(at(reply(r))).toBe("satisfied");
      expect(at(reply(r, { recipients: [...host, { id: "producer@show.example", address: "producer@show.example" }] }))).toBe("void");
      expect(at(reply(r, { recipients: [{ id: "bookings@show.example", address: "other@show.example" }] }))).toBe("void");
      expect(at(reply(r, { accountId: "mail-other" }))).toBe("void");
      expect(at(reply(r, { attachments: [{ id: "kit", hash: "k1" }] }))).toBe("void");
      expect(at(reply(r, { subject: "Re: The Agency Operators Podcast" }))).toBe("void");
      expect(at(reply(r, { subject: undefined }))).toBe("void");
    });
    it("the detectors only add rule C: a message that proposes Chris without the flag still waits, and no wording releases it", () => {
      const unflagged = reply("How about a weekly Q&A with Chris?", { proposesChris: false });
      expect(detectProposesChris(unflagged)).toBe(true); // the recorded pitch names Chris as a guest
      expect(collectRequirements(unflagged, ctx, OFF).requirements).toEqual(["rule_c"]);
      expect(at(unflagged)).toBe("void");
    });
    it("ruleCChanges shows the actual changes against the approved message", () => {
      const offer = "Could Chris cover local lead generation instead of hiring SEO help?";
      expect(ruleCChanges(titled, reply(neutralReminder(1)))).toEqual([]);
      expect(ruleCChanges(titled, reply(offer))).toEqual([{ part: "body", before: null, after: offer }]);
      expect(ruleCChanges(titled, reply(neutralReminder(1), { subject: "Re: How about a weekly Q&A with Chris?" }))).toEqual([{ part: "subject", before: subject, after: "How about a weekly Q&A with Chris?" }]);
      const changed = ruleCChanges(titled, reply(neutralReminder(1), { recipients: [...host, { id: "p", address: "producer@show.example" }], accountId: "mail-other", attachments: [{ id: "kit", hash: "k1" }] }));
      expect(changed.map((c) => c.part)).toEqual(["recipients", "account", "attachments"]);
      const edited = quoted.replace("a single interview", "a three-episode series");
      expect(ruleCChanges(titled, reply("", { text: `${neutralReminder(1)}\n\n${edited}\n\n${footer}` }))[0]).toEqual({ part: "pitch", before: pitch, after: "the approved pitch is not in the message unchanged" });
    });
  });
  it("ruleCProposal names what the approval binds", () => {
    expect(ruleCProposal(followUp("Just checking whether my note below reached you."))).toBe(pitch);
    expect(ruleCProposal(followUp(series))).toBe(followUp(series).text);
    expect(ruleCProposal(first)).toBe(pitch);
    expect(ruleCProposal(act({ text: "Chris would love to speak at your summit." }))).toBe("Chris would love to speak at your summit.");
  });
});

describe("review-setting changes (OD-16)", () => {
  const reply = act({ kind: "reply", conversationId: "c" });
  it("turning a review off releases nothing already waiting", () => {
    const persisted = collectRequirements(reply, ctx, ON).requirements; // attached when created under the control
    expect(collectRequirements(reply, ctx, OFF, persisted).requirements).toEqual(["review_a"]);
  });
  it("work created after the review is off runs without it", () => {
    expect(collectRequirements(reply, ctx, OFF, []).requirements).toEqual([]);
  });
  it("turning it back on covers unsent work at once, including retries", () => {
    expect(collectRequirements(reply, ctx, ON, []).requirements).toEqual(["review_a"]);
  });
  it("A and B are independent", () => {
    const b = act({ kind: "modify_published", liveTarget: { assetId: "p", url: "u", stateHash: "s" } });
    expect(collectRequirements(b, ctx, { review_a: false, review_b: true }).requirements).toEqual(["review_b"]);
    expect(collectRequirements(reply, ctx, { review_a: true, review_b: false }).requirements).toEqual(["review_a"]);
  });
  it("only the owner, signed in on the dashboard, can change a control", () => {
    expect(canChangeReviewControl({ roles: ["owner"], isOwner: true, via: "dashboard" })).toBe(true);
    for (const via of ["chat", "job", "api", "deploy"] as const) expect(canChangeReviewControl({ roles: ["owner"], isOwner: true, via })).toBe(false);
    expect(canChangeReviewControl({ roles: ["reviewer", "operator"], isOwner: false, via: "dashboard" })).toBe(false);
  });
});
