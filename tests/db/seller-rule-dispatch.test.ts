/**
 * The seller rule at dispatch, with the model wrong (OD-09, OD-10). A Marketplace item for buyer acquisition, general
 * relevant intent and no audience expansion, whose seller classifier said recruits=false, carries one of the phrasings
 * that passed every gate at 3b47db4 or at 122bbac. It is retired at the send gate from its own copy and the exact provider request,
 * before any call: not at the first dispatch, and not on a retry, with the provider failing transiently throughout so
 * that anything let through would be called and retried. A retry is checked again on the destination as rendered then.
 * Unrelated buyer work in the same runs is called, retried and sent as usual (OD-18).
 */
import { afterEach, describe, expect, it } from "vitest";
import { harness, fixtureAccount, type Harness } from "../support/harness";
import { ledgerAdapter } from "../support/ledger-adapter";
import { coreHandlers } from "../../src/engine/handlers";
import { createAction } from "../../src/engine/outbox";

const DEST = "https://legiit.com/categories/seo";
/**
 * The phrasings that passed every gate at 3b47db4, then the three that passed every gate at 122bbac: recruitment shared
 * across clauses and sentences (seller-rule/4).
 */
const PHRASES = [
  "Join Legiit as a freelancer.",
  "Join Legiit as a seller.",
  "Get your first client on Legiit.",
  "Freelancers, create your free Legiit account today and start accepting orders.",
  "Register on Legiit and offer logo design to buyers.",
  "Have a talent? Make it your business on Legiit. Sign up and sell it.",
] as const;
const BUYER = "Hire an SEO freelancer on Legiit.";
/** The model's mistaken verdict, recorded with the version as the copywriter's classifier step records it. */
const WRONG_VERDICT = { sellerClassifier: { recruits: false, reason: "buyer-facing copy" } };

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** The provider double, with every call it receives counted (the ledger keeps only calls that did not fail). */
async function setup() {
  const L = ledgerAdapter();
  const calls: Array<{ key: string; payload: any; answer: string }> = [];
  const execute = L.adapter.execute.bind(L.adapter);
  L.adapter.execute = async (ctx, input) => {
    calls.push({ key: input.actionKey, payload: input.payload, answer: L.state.mode });
    return execute(ctx, input);
  };
  h = await harness({ adapters: [L.adapter], handlers: { ...coreHandlers } });
  await fixtureAccount(h.t.su, "acc-x", "legiit", "x", "test", ["test.posts.create"]);
  await h.su(`insert into ov.heartbeats (name, at) values ('monitor', $1)`, [h.clock.now()]);
  await h.su(
    `insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, primary_ctas, last_rendered_at) values ($1, $1, 'buyer', 'legiit_com', 'marketplace', 'healthy', 'Hire SEO freelancers', 'SEO services you can order today', $2, $3)`,
    [DEST, JSON.stringify([{ text: "Browse SEO services", href: DEST }]), h.clock.now()],
  );
  return { L, calls };
}

/** A Marketplace post as produced: buyer acquisition, general relevant intent, no expansion, the model's verdict wrong. */
async function marketplacePost(copy: { text: string; title?: string; request?: Record<string, unknown> }) {
  const a = (await h!.su(`insert into ov.assets (kind, channel) values ('post', 'x') returning id`))[0].id;
  const av = (await h!.su(`insert into ov.asset_versions (asset_id, version, content, content_hash, quality, quality_passed) values ($1, 1, $2, $3, $4, true) returning id`, [a, { text: copy.text, title: copy.title ?? null }, `h-${Math.random()}`, WRONG_VERDICT]))[0].id as string;
  const title = copy.title ?? "SEO help for your next project";
  const payload = {
    text: copy.text,
    title,
    links: [DEST],
    imageText: [],
    media: [],
    ctas: [{ type: "browse_services", text: "browse_services", href: DEST }],
    destinations: [DEST],
    family: "01-organic-social",
    seller: { objective: "buyer_acquisition", products: ["marketplace"], targeting: { intents: ["general_relevant"], descriptors: ["seo services"], sellerOnly: false, expansion: { lookalike: false, broadMatch: false, interestExpansion: false } } },
    // The exact request the provider receives (produce.ts providerRequest).
    request: { text: copy.text, title, link: DEST, subject: title, destination: DEST, ctaType: "browse_services", media: [], ...copy.request },
  };
  return h!.deps.db.tx("ov_app", (c) =>
    createAction(c, { actionKey: `k-${Math.random()}`, assetVersionId: av, channel: "x", operation: "test.posts.create", spendEffect: "none", accountId: "acc-x", kind: "original", payload, sendAt: h!.clock.now(), evidenceClass: "simulated" }),
  );
}

const row = async (id: string) => (await h!.su(`select state, state_reason, attempts, action_key from ov.actions where id = $1`, [id]))[0];
const keyOf = async (id: string) => (await row(id)).action_key as string;

/** Runs the scheduler five minutes at a time, by default past the dispatch backoff cap twice over (two and a half hours). */
async function throughRetries(until: () => boolean = () => false, steps = 30) {
  for (let i = 0; i < steps && !until(); i++) {
    h!.clock.advance(300);
    await h!.tick();
  }
}

describe("seller rule at dispatch with the model's verdict wrong (OD-09, OD-10)", () => {
  for (const phrase of PHRASES) {
    it(`"${phrase}": retired before any provider call, at the first dispatch and through every retry; the buyer post beside it is retried and sent`, async () => {
      const { L, calls } = await setup();
      // The provider fails transiently: whatever reaches it is called and then retried.
      L.state.mode = "transient";
      const recruit = await marketplacePost({ text: phrase });
      const buyer = await marketplacePost({ text: BUYER });
      await h!.tick();
      const r = await row(recruit.id);
      expect(r.state).toBe("retired");
      expect(r.state_reason).toMatch(/seller_rule: .*recruitment_wording/);
      const k = await keyOf(recruit.id);
      expect(calls.filter((c) => c.key === k)).toHaveLength(0);
      // The unrelated buyer post reached the provider, met the transient fault and waits for its retry.
      const kb = await keyOf(buyer.id);
      expect(calls.filter((c) => c.key === kb).map((c) => c.answer)).toEqual(["transient"]);
      expect((await row(buyer.id)).state).toBe("scheduled");

      // Its first retry fails transiently as well; then the provider recovers.
      await throughRetries(() => calls.filter((c) => c.key === kb).length >= 2);
      expect(calls.filter((c) => c.key === kb).map((c) => c.answer)).toEqual(["transient", "transient"]);
      L.state.mode = "ok";
      await throughRetries();
      expect(calls.filter((c) => c.key === k)).toHaveLength(0);
      expect(L.ledger.filter((l) => l.key === k)).toHaveLength(0);
      expect(await row(recruit.id)).toMatchObject({ state: "retired", attempts: 0 });
      // The buyer post was retried and delivered once, with its exact request.
      expect(calls.filter((c) => c.key === kb).map((c) => c.answer)).toEqual(["transient", "transient", "ok"]);
      expect(L.ledger.filter((l) => l.key === kb)).toHaveLength(1);
      expect(L.ledger.find((l) => l.key === kb)!.payload.text).toBe(BUYER);
      expect((await row(buyer.id)).state).toBe("verified");
      // The send gate recorded the retirement against the version the model cleared.
      const gates = await h!.su(`select g.passed, g.outcome, g.violations from ov.seller_gate_records g join ov.actions a on a.asset_version_id::text = g.subject_id::text where g.gate = 'send' and a.id = $1`, [recruit.id]);
      expect(gates.length).toBeGreaterThanOrEqual(1);
      for (const g of gates) {
        expect(g).toMatchObject({ passed: false, outcome: "retire" });
        expect(g.violations.map((v: any) => v.code)).toContain("recruitment_wording");
      }
    });
  }

  for (const phrase of PHRASES) {
    it(`the exact provider request is checked: a clean draft whose request subject reads "${phrase}" is never sent`, async () => {
      const { L, calls } = await setup();
      const { id } = await marketplacePost({ text: "Need an SEO audit this week? Compare services and order today.", request: { subject: phrase } });
      const buyer = await marketplacePost({ text: BUYER });
      await h!.tick();
      expect((await row(id)).state).toBe("retired");
      expect((await row(id)).state_reason).toMatch(/seller_rule: .*request\.subject/);
      await throughRetries();
      const k = await keyOf(id);
      expect(calls.filter((c) => c.key === k)).toHaveLength(0);
      expect(calls.map((c) => c.key)).toEqual([await keyOf(buyer.id)]);
      expect(L.ledger).toHaveLength(1);
    });
  }

  for (const phrase of PHRASES) {
    for (const where of ["main offer", "primary call to action"] as const) {
      it(`a retry is checked on the page as rendered then: after a transient failure, the destination's ${where} now reads "${phrase}"; no second call`, async () => {
        const { L, calls } = await setup();
        L.state.mode = "transient";
        const { id } = await marketplacePost({ text: "Need an SEO audit this week? Compare services and order today." });
        await h!.tick();
        const k = await keyOf(id);
        expect(calls.filter((c) => c.key === k).map((c) => c.answer)).toEqual(["transient"]);
        expect((await row(id)).state).toBe("scheduled");
        // The landing page changes before the retry (a re-render records what it now shows; its URL is unchanged).
        if (where === "main offer") await h!.su(`update ov.destinations set main_offer = $2 where url = $1`, [DEST, phrase]);
        else await h!.su(`update ov.destinations set primary_ctas = $2 where url = $1`, [DEST, JSON.stringify([{ text: phrase, href: DEST }])]);
        L.state.mode = "ok";
        await throughRetries();
        expect(calls.filter((c) => c.key === k)).toHaveLength(1);
        expect(L.ledger).toHaveLength(0);
        const r = await row(id);
        expect(r.state).toBe("retired");
        expect(r.state_reason).toMatch(/seller_rule: .*recruitment_(destination|cta)/);
      });
    }
  }
});
