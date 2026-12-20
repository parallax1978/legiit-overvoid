/**
 * The action as the policy engine sees it (OD-14, no side door): handles named in the text are mentions, and what an
 * item was made from travels with it, so a post that names a person with an open conversation is a reply and an
 * item made from a held reply is refused.
 */
import { describe, expect, it } from "vitest";
import { mentionsIn, toPolicyAction, type ActionRow } from "../../../src/engine/action-model";
import { classifyConversational, scopeFor } from "../../../src/core/policy/approvals";

const row = (payload: Record<string, unknown>, kind: ActionRow["kind"] = "original"): ActionRow =>
  ({ id: "a1", action_key: "k", work_order_id: null, asset_version_id: "v1", channel: "x", operation: "x.posts.create", spend_effect: "none", account_id: "x-legiit", kind, recipients: [], attachments: [], live_target: null, conversation_id: null, payload, content_hash: "h", state: "scheduled", requirement_kinds: [], decision_item_id: null, send_gate_id: null, wake_at: null, job_key: null, attempts: 0, dispatch_seq: 0, external_id: null, public_url: null, evidence_class: "simulated" }) as ActionRow;

describe("the action the policy engine sees", () => {
  it("reads handles from the text and leaves email addresses alone", () => {
    expect(mentionsIn("Thanks @Buyer_1 and @agency.team. Write to editor@example.test")).toEqual(["buyer_1", "agency.team"]);
    expect(mentionsIn("no mentions here, @ alone, or a.b@c")).toEqual([]);
    expect(toPolicyAction(row({ text: "Great question @Buyer_1", mentions: ["@other"] })).mentions).toEqual(["@other", "buyer_1"]);
  });

  it("a post naming a person with an open conversation is a reply, however the provider spelled the handle", () => {
    const ctx = { openConversationHandles: new Set(["@buyer_1"]), heldReplyDraftIds: new Set<string>() };
    expect(classifyConversational(toPolicyAction(row({ text: "Recap for @BUYER_1: how agencies brief writers" })), ctx)).toBe("reply");
    expect(classifyConversational(toPolicyAction(row({ text: "Recap: how agencies brief writers" })), ctx)).toBe("not_conversational");
  });

  it("reads the body the provider is actually sent, once, when it differs from the drafted text", () => {
    const quoted = "> Chris would love to join your show for a single interview.";
    expect(toPolicyAction(row({ text: `Just checking.\n\n${quoted}`, request: { text: `Just checking.\n\n${quoted}` } })).text).toBe(`Just checking.\n\n${quoted}`);
    const changed = toPolicyAction(row({ text: `Just checking.\n\n${quoted}`, proposesChris: true, pitch: "Chris would love to join your show for a single interview.", request: { text: `Chris could also do a three-episode series.\n\n${quoted}` } }));
    expect(changed.text).toContain("three-episode series");
    expect(changed.body).toBe(`Chris could also do a three-episode series.\n\n${quoted}`);
    expect(scopeFor("rule_c", changed).pitchHash).not.toBe(scopeFor("rule_c", toPolicyAction(row({ text: `Just checking.\n\n${quoted}`, proposesChris: true, pitch: "Chris would love to join your show for a single interview." }))).pitchHash);
  });

  it("an item made from a held reply is a side door, whichever id it records", () => {
    const ctx = { openConversationHandles: new Set<string>(), heldReplyDraftIds: new Set(["held-action", "held-asset"]) };
    expect(classifyConversational(toPolicyAction(row({ text: "x", derivedFrom: ["held-action"] })), ctx)).toBe("side_door");
    expect(classifyConversational(toPolicyAction(row({ text: "x", derivedFrom: ["held-asset", null] })), ctx)).toBe("side_door");
    expect(classifyConversational(toPolicyAction(row({ text: "x", derivedFrom: ["published-long-form"] })), ctx)).toBe("not_conversational");
  });
});
