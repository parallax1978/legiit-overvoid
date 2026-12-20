import { describe, expect, it } from "vitest";
import { collectRequirements, evaluateRequirements, scopeFor, canChangeReviewControl, detectCommitsChris, detectProposesChris, type ActionForPolicy, type Decision, type PolicyContext } from "./approvals";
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
