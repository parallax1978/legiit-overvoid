/**
 * A job whose model call the provider itself refuses waits for the provider; it does not run out of attempts (D-095).
 *
 * On 2026-12-26 five campaign pieces were being written when the account's credit ran out. Each had paid for its
 * brief and its draft. The provider refused the next call, the job counted that as a failure, had no attempts left
 * (earlier waits had been counted against it) and ended, and what the piece had paid for was lost. Now such a piece
 * waits, keeps what it has, goes on at the first pulse after the account has credit again and asks no model twice.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "../support/harness";
import { simAdapters, simWorld } from "../support/sim-adapters";
import { coreHandlers } from "../../src/engine/handlers";
import { createModelDouble, MODEL_DOUBLE_ID } from "../../packages/emulators/src/model-double";
import { insertOpportunity } from "../../src/engine/pipeline/discover";
import { EVIDENCE_RULE } from "../../src/families/evidence";
import { issueCertificates } from "../../src/roles/harness";
import { ModelUnavailable } from "../../src/roles/model";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const DEST = "https://legiit.com/categories/seo";
const scores = (v: number) => ({ interesting: v, relevant: v, commercial: v, credible: v, distinctive: v, fit: v });
const REFUSAL = "AI Gateway requires a positive credit balance for all requests (including BYOK requests).";

describe("a piece whose provider runs out of credit while it is being written", () => {
  /** The provider's state: what it holds, and from which kind of work on it refuses for want of credit. */
  const provider = { balanceMinor: 500, refuses: new Set<string>() };

  async function start() {
    provider.balanceMinor = 500;
    provider.refuses = new Set();
    const calls: string[] = [];
    const model = Object.assign(
      createModelDouble({
        onCall: (call) => void calls.push(call.roleId),
        fail: (call) => (provider.refuses.has(call.roleId) ? new ModelUnavailable("provider_refused", REFUSAL) : undefined),
        overrides: { editor: () => ({ verdict: "publish", scores: scores(0.85), swap: { generic: false, why: "" }, best: "It says one specific thing", problems: [], note: "Publishable as written" }) },
      }),
      { credits: async () => ({ amountMinor: provider.balanceMinor, currency: "USD", detail: "test" }) },
    );
    h = await harness({ adapters: simAdapters(simWorld()), handlers: coreHandlers, certify: false, model });
    const now = h.clock.now();
    await h.su(`update ov.schedules set active = false where id = 'model_gate'`);
    await h.su(`insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, last_rendered_at) values ($1, $1, 'buyer', 'legiit_com', 'marketplace', 'healthy', 'Hire SEO freelancers', 'SEO services', $2)`, [DEST, now]);
    await h.su(`insert into ov.sources (id, family, kind, config, active) values ('02-research-listening:web.demand', '02-research-listening', 'web.demand', '{}', false) on conflict (id) do nothing`);
    const ids: string[] = [];
    let n = 0;
    for (const q of ["We need to hire someone for local SEO for our dental clinic.", "Looking for a local SEO provider for a law firm, who is good?"]) {
      n++;
      const r = await h.su(
        `insert into ov.findings (signal_ids, source_id, family, kind, summary, quote, url, observed_at, products, evidence_strength, fresh_until, meta, dedupe_key)
         values ('{}', '02-research-listening:web.demand', '02-research-listening', 'demand', $1, $2, $3, $4, '{marketplace}', 0.8, $5, $6, $7) returning id`,
        [q.slice(0, 60), q, `https://community.example/t/need-${n}/${n}`, now, new Date(now.getTime() + 14 * 86400_000), { buyerIntent: "buyer", service: "local seo", itemKind: "page", freshness: "current", evidenceRule: EVIDENCE_RULE, signal: "buying_request" }, `ready-${n}`],
      );
      ids.push(String(r[0].id));
    }
    const c = await h.t.su.connect();
    try {
      expect(await insertOpportunity(c, { family: "02-research-listening", origin: "listening", findingIds: ids, products: ["marketplace"], objective: "buyer_acquisition", audienceIntents: ["buyers_of_services"], angle: "What to ask a local SEO provider before hiring one", workKind: "original", destinationUrl: DEST, nextCheckAt: now, ownerRole: "strategist", dedupeKey: "opp-ready", components: { evidenceStrength: 0.8, audienceRelevance: 0.8 } }, "simulated", now)).toBe("inserted");
    } finally {
      c.release();
    }
    await h.su(`insert into ov.jobs (key, class, payload, due_at) values ('now:select:ready', 'select', '{}', $1)`, [now]);
    await h.t.db.tx("ov_gate", async (c2) => {
      for (const capability of ["strategy", "classify", "review", "editorial", "write"]) await issueCertificates(c2, { capability, modelId: MODEL_DOUBLE_ID, report: { fixture: "test" }, at: h!.clock.now() });
    });
    return calls;
  }
  const pulses = async (n: number) => {
    for (let i = 0; i < n; i++) {
      await h!.tick();
      h!.clock.advance(300);
    }
  };
  const pieces = async () => ((await h!.su(`select state from ov.work_orders order by created_at, id`)) as Array<{ state: string }>).map((w) => w.state);
  const jobs = async () => (await h!.su(`select state, wake_condition, defer_reason, attempts, last_error from ov.jobs where class = 'produce' order by created_at, id`)) as Array<{ state: string; wake_condition: string | null; defer_reason: string | null; attempts: number; last_error: string | null }>;
  const asked = (calls: string[], role: string) => calls.filter((r) => r === role).length;

  it("waits for the provider instead of ending, keeps what it paid for, and goes on by itself when credit is back", async () => {
    const calls = await start();
    // The account runs dry after the briefs and the drafts: the review is refused.
    provider.refuses = new Set(["reviewer"]);
    provider.balanceMinor = -68;
    // Many pulses, far more than a job's recorded attempts: before this rule the jobs ended here.
    await pulses(30);
    const planned = await pieces();
    expect(planned.length).toBeGreaterThan(0);
    const waiting = await jobs();
    expect(waiting).toHaveLength(planned.length);
    for (const job of waiting) {
      expect(job.state).toBe("deferred");
      expect(job.wake_condition).toBe("provider");
      expect(job.defer_reason).toMatch(/^the model provider did not answer\. It refused the request for this account\./);
      // A wait is not a failed attempt.
      expect(job.attempts).toBe(0);
    }
    expect(planned.every((s) => s === "producing")).toBe(true);
    // One brief and one draft a piece were paid for, and the refused review was asked once a piece: while the
    // provider says the account has no credit, the waiting pieces are not sent to ask again.
    const once = planned.length;
    expect(asked(calls, "strategist")).toBe(once);
    expect(asked(calls, "copywriter")).toBe(once);
    expect(asked(calls, "reviewer")).toBe(once);
    // One record says so, in the words the screens read as "the account has no credit".
    const told = (await h!.su(`select scope, summary from ov.exceptions where kind = 'capability' and state = 'open'`)) as Array<{ scope: string; summary: string }>;
    expect(told).toHaveLength(1);
    expect(told[0]!.scope).toBe("provider:model");
    expect(told[0]!.summary).toContain("positive credit balance");

    // Credit is added: the pieces go on at the next pulse and are finished. No brief and no draft is paid for again.
    provider.refuses = new Set();
    provider.balanceMinor = 2000;
    for (let i = 0; i < 20 && !(await pieces()).every((s) => s === "preview"); i++) await pulses(1);
    expect((await pieces()).every((s) => s === "preview")).toBe(true);
    expect(asked(calls, "strategist")).toBe(once);
    expect(asked(calls, "copywriter")).toBe(once);
    expect(asked(calls, "reviewer")).toBe(once * 2);
    expect((await jobs()).every((j) => j.state === "succeeded")).toBe(true);
    // What was kept for the jobs is gone with them, and the record of the wait is closed.
    expect(await h!.su(`select count(*)::int as n from ov.job_answers`)).toEqual([{ n: 0 }]);
    expect(await h!.su(`select count(*)::int as n from ov.exceptions where kind = 'capability' and scope = 'provider:model' and state = 'open'`)).toEqual([{ n: 0 }]);
    // Each piece's record names the runs that wrote it, the kept ones included.
    const versions = (await h!.su(`select count(*)::int as n from ov.asset_versions`)) as Array<{ n: number }>;
    expect(versions[0]!.n).toBeGreaterThanOrEqual(once);
  });

  it("the pieces that ended under the old rule are put back by the release's own statements, and are written once", async () => {
    const calls = await start();
    provider.refuses = new Set(["reviewer"]);
    provider.balanceMinor = -68;
    await pulses(6);
    const once = (await pieces()).length;
    // The records as production held them on 2026-12-26: the job ended, its piece blocked, nothing kept.
    const error = `openai/gpt-6.2-sol: provider_refused: ${REFUSAL}`;
    await h!.su(`delete from ov.job_answers`);
    await h!.su(`update ov.exceptions set state = 'resolved', resolved_at = now() where kind = 'capability' and scope = 'provider:model'`);
    await h!.su(`update ov.jobs set state = 'dead', attempts = 7, last_error = $1, wake_condition = 'capability', defer_reason = null where class = 'produce'`, [error]);
    await h!.su(`update ov.work_orders w set state = 'blocked', meta = w.meta || jsonb_build_object('blocked', jsonb_build_object('job', w.producing_job, 'error', $1::text, 'reason', 'production failed'))`, [error]);
    // A piece that ended for another reason is none of this release's business.
    const other = (await h!.su<{ id: string }>(`insert into ov.jobs (key, class, payload, state, due_at, attempts, last_error) values ('produce:other', 'produce', '{}', 'dead', now(), 5, 'the page could not be rendered') returning id`))[0]!.id;

    const sql = readFileSync(new URL("../../supabase/migrations/0058_provider_waits.sql", import.meta.url), "utf8");
    const recover = sql.slice(sql.indexOf("-- recover:begin"), sql.indexOf("-- recover:end"));
    expect(recover.length).toBeGreaterThan(200);
    await h!.t.su.query(recover);
    // Run twice: the second run changes nothing.
    await h!.t.su.query(recover);

    for (const job of (await jobs()).filter((j) => j.last_error === error)) {
      expect(job.state).toBe("deferred");
      expect(job.wake_condition).toBe("provider");
      expect(job.attempts).toBe(0);
    }
    expect((await h!.su(`select state from ov.jobs where id = $1`, [other]))[0]!.state).toBe("dead");
    expect((await pieces()).every((s) => s === "queued")).toBe(true);
    expect(await h!.su(`select count(*)::int as n from ov.work_orders where meta ? 'blocked'`)).toEqual([{ n: 0 }]);
    expect(await h!.su(`select count(*)::int as n from ov.exceptions where kind = 'capability' and scope = 'provider:model' and state = 'open'`)).toEqual([{ n: 1 }]);

    // No credit yet: nothing is asked. Credit is added: the same jobs write the same pieces, one version each.
    const before = calls.length;
    await pulses(3);
    expect(calls.length).toBe(before);
    provider.refuses = new Set();
    provider.balanceMinor = 2000;
    for (let i = 0; i < 20 && !(await pieces()).every((s) => s === "preview"); i++) await pulses(1);
    expect((await pieces()).every((s) => s === "preview")).toBe(true);
    expect(await h!.su(`select count(*)::int as n from ov.work_orders`)).toEqual([{ n: once }]);
    expect(await h!.su(`select count(*)::int as n from ov.assets`)).toEqual([{ n: once }]);
    expect(await h!.su(`select count(*)::int as n from ov.jobs where class = 'produce' and key <> 'produce:other'`)).toEqual([{ n: once }]);
  });

  it("a job that waited many times still has all its attempts for a real failure", async () => {
    await start();
    provider.refuses = new Set(["strategist"]);
    provider.balanceMinor = 0;
    await pulses(12);
    for (const job of await jobs()) {
      expect(job.state).toBe("deferred");
      expect(job.attempts).toBe(0);
    }
  });
});
