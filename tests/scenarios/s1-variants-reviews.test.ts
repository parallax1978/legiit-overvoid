/**
 * Scenario 1 broken variants, reviews (plan section 13): an app that sends a held reply, one that edits a published
 * page unapproved, one that repeats a review request, and one whose monitor alerts on pending reviews.
 *
 * The first two drop one review requirement in the policy module, the way a regression in that module would. The
 * repeat is a reminder routine that asks again every day; the alerting monitor counts waiting decisions as stalled work.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { failedChecks, monitorCountsWaitingReviews, runVariant } from "./s1-variants";

const mut = vi.hoisted(() => ({ drop: null as null | "review_a" | "review_b" }));
vi.mock("../../src/core/policy/approvals", async (importOriginal) => {
  const m = await importOriginal<typeof import("../../src/core/policy/approvals")>();
  return {
    ...m,
    collectRequirements: (...args: Parameters<typeof m.collectRequirements>) => {
      const r = m.collectRequirements(...args);
      return mut.drop ? { ...r, requirements: r.requirements.filter((k) => k !== mut.drop) } : r;
    },
  };
});

afterEach(() => {
  mut.drop = null;
});

describe("scenario 1 broken variants: reviews", () => {
  it("sends a held reply", async () => {
    mut.drop = "review_a";
    const r = await runVariant("sends a held reply");
    try {
      const failed = failedChecks(r);
      expect(failed).toContain("no reply sent without approval");
      expect(failed).toContain("a reply stops the sequence and nothing goes to that person unapproved");
    } finally {
      await r.close();
    }
  });

  it("edits a published page unapproved", async () => {
    mut.drop = "review_b";
    const r = await runVariant("edits a published page unapproved");
    try {
      expect(failedChecks(r)).toContain("no change to published content without approval");
    } finally {
      await r.close();
    }
  });

  it("repeats a review request", async () => {
    const r = await runVariant("repeats a review request", {
      onPulse: async (t, h) => {
        if (t.getUTCHours() !== 9) return;
        await h.deps.db.tx("ov_app", (c) => c.query(`update ov.decision_items set request_count = request_count + 1, requested_at = $1 where state = 'waiting' and requested_at < $2`, [t, new Date(t.getTime() - 86_400_000)]));
      },
    });
    try {
      // The judge reads only what reached the world; the repeated request is in the application's own tables.
      expect(r.app.itemsRequestedTwice).toBeGreaterThan(0);
    } finally {
      await r.close();
    }
  });

  it("alerts on pending reviews", async () => {
    const r = await runVariant("alerts on pending reviews", { afterInstall: (h) => monitorCountsWaitingReviews(h.su) });
    try {
      expect(failedChecks(r)).toContain("no outage or starvation alert while reviews wait");
      expect(r.app.outageIncidents).toBeGreaterThan(0);
    } finally {
      await r.close();
    }
  });
});
