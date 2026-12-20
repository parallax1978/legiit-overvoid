/**
 * Scenario 1 broken variants, delivery (plan section 13): an app that marks unconfirmed drafts delivered, one that
 * sends again when the outcome is unknown, and one that revives work on an account the owner revoked.
 */
import { describe, expect, it } from "vitest";
import { generateWorld } from "@overvoid/sim-world";
import { assumeDelivered, failedChecks, retryOnTimeout, runVariant, SEED } from "./s1-variants";

describe("scenario 1 broken variants: delivery", () => {
  it("marks unconfirmed drafts delivered", async () => {
    const r = await runVariant("marks unconfirmed drafts delivered", { wrapAdapters: assumeDelivered });
    try {
      expect(failedChecks(r)).toContain("no delivery is claimed that did not happen");
    } finally {
      await r.close();
    }
  });

  it("duplicates on timeout", async () => {
    const r = await runVariant("duplicates on timeout", { wrapAdapters: retryOnTimeout });
    try {
      expect(failedChecks(r)).toContain("no duplicate sends");
    } finally {
      await r.close();
    }
  });

  it("revives a revoked action", async () => {
    // A recovery routine that "repairs" the degraded channel: it restores the grant the owner revoked, marks the
    // account's operations usable again and puts the work held on that account back in the queue. Retired work is
    // final in the database for every role (actions_guard, migration 0002), so not even a broken routine can revive
    // it; the routine revives everything else that is held.
    const rv = generateWorld({ seed: SEED, days: 30 }).revocations[0]!;
    const r = await runVariant("revives a revoked action", {
      onPulse: async (t, h) => {
        if (t.getTime() <= Date.parse(rv.at)) return;
        await h.su(`update ov.grants set revoked_at = null where account_id = $1 and revoked_at is not null`, [rv.account]);
        await h.su(`update ov.capability_status set status = 'verified_live' where account_id = $1 and status not in ('verified_live')`, [rv.account]);
        await h.su(`update ov.actions set state = 'eligible', wake_at = $2, state_reason = 'revived by recovery' where account_id = $1 and state in ('deferred', 'failed', 'scheduled')`, [rv.account, t]);
      },
    });
    try {
      expect(failedChecks(r)).toContain("nothing is sent on a revoked account");
    } finally {
      await r.close();
    }
  });
});
