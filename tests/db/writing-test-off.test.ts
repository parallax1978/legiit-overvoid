/**
 * No writing test decides what goes out (D-100): the first listed writer writes work that is sent, without a
 * certificate for writing, and its record says it held none. Every other kind of model work, the recruitment check
 * first of all, is still asked only of a tested model.
 */
import { afterEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "../support/harness";
import { familyWorld, sentWith } from "../families/kit";
import { createModelDouble, MODEL_DOUBLE_ID } from "../../packages/emulators/src/model-double";
import { runRole } from "../../src/roles/harness";
import { untrusted } from "../../src/roles/specs";
import { WRITING_TEST } from "../../src/roles/writing-test";

const FIRST = "test-double/cheap-1";
const SECOND = "test-double/strong-1";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** Two listed writers and reviewers, and no certificate for anything. */
async function world(): Promise<Harness> {
  const hh = await harness({ adapters: [], handlers: {}, model: createModelDouble({ tokens: () => ({ inputTokens: 1000, outputTokens: 500 }) }), certify: false });
  await hh.deps.db.tx("ov_gate", (c) => c.query(`insert into ov.settings (key, value) values ('model.candidates', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify({ default: [MODEL_DOUBLE_ID], write: [FIRST, SECOND], review: [FIRST, SECOND] })]));
  return hh;
}

const brief = {
  brief: {
    angle: "Hire an SEO freelancer for a site audit",
    channel: "x",
    form: "post",
    language: "en",
    locale: null,
    facts: [{ id: "f1", statement: "Legiit has processed over one million orders since 2018." }],
    destinationUrl: "https://legiit.com/categories/seo",
    cta: "hire_freelancer" as const,
    maxChars: 280,
    voice: "legiit_brand" as const,
    recipientName: null,
    requestedItem: null,
  },
};

const check = {
  asset: { channel: "x", form: "post", title: null, text: "Planning a local SEO audit for your bakery? Legiit's SEO category lists services for audits, link building and local SEO from independent providers. https://legiit.com/categories/seo" },
  brief: { angle: "A local SEO audit for a bakery", audience: "buyers_of_services", cta: "hire_freelancer" },
  facts: [{ id: "f1", statement: "Legiit's SEO category lists services for audits, link building and local SEO from independent providers." }],
  rules: ["claims only from the facts"],
};

const SEO = "https://legiit.com/categories/seo";
const VIDEO = "https://www.youtube.com/watch?v=hire-seo-freelancer";

describe("writing without a writing test (D-100)", () => {
  it("sends a post whose writer holds no writing certificate, once, under the recruitment check's clearance", async () => {
    const w = await familyWorld();
    await w.h.su(`update ov.schedules set active = false where id = 'model_gate'`);
    await w.account("x-legiit", "x", ["x.posts.create"]);
    await w.choice("posting.max_per_day", "account:x-legiit", 8);
    await w.destination({ url: SEO, product: "marketplace" });
    // No model holds a certificate for writing: before D-100 this piece waited for one and was never written.
    await w.h.su(`update ov.model_certificates set valid = false where capability = 'write'`);
    await w.ingest("09-organic-social", [{ kind: "new_long_form", summary: "NO-WRITING-TEST New video: how to hire an SEO freelancer your clients will trust", products: ["marketplace"], url: VIDEO, meta: { longFormUrl: VIDEO, destinationUrl: SEO, buyerIntent: "buyer" } }]);
    for (let i = 0; i < 24 && !sentWith(w, "NO-WRITING-TEST").length; i++) await w.run(1);
    expect(sentWith(w, "NO-WRITING-TEST")).toHaveLength(1);
    const rows = await w.q(
      `select a.state, (select m.valid from ov.model_certificates m where m.cert_hash = v.model_cert_hash) as writer_valid,
              (select bool_or(not k.recruits) from ov.clearances k where k.asset_version_id = v.id) as cleared
         from ov.actions a join ov.asset_versions v on v.id = a.asset_version_id
        where a.account_id = 'x-legiit' and a.kind = 'original'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].writer_valid).not.toBe(true);
    expect(rows[0].cleared).toBe(true);
  }, 180_000);

  it("asks for no writing test", () => {
    expect(WRITING_TEST).toBe(false);
  });

  it("gives work that goes out to the first listed writer, which holds no certificate, and records that it held none", async () => {
    h = await world();
    const run = await runRole(h.deps, "copywriter", brief, { purpose: "live" });
    expect(run).toMatchObject({ modelId: FIRST, certified: false });
    const rows = (await h.su(`select model_id, certified from ov.role_runs where purpose = 'live' and role_id = 'copywriter'`)) as any[];
    expect(rows).toEqual([{ model_id: FIRST, certified: false }]);
  });

  it("still asks the recruitment check, and every other kind of work, only of a tested model", async () => {
    h = await world();
    await expect(runRole(h.deps, "seller_rule_classifier", { creative: untrusted("Hire an SEO freelancer on Legiit for a site audit.", "own_draft"), ctaText: "hire_freelancer", destinationTitle: null }, { purpose: "live" })).rejects.toMatchObject({ code: "no_qualified_model" });
    await expect(runRole(h.deps, "reviewer", check, { purpose: "live" })).rejects.toMatchObject({ code: "no_qualified_model" });
    const rows = (await h.su(`select count(*)::int as n from ov.role_runs where purpose = 'live'`)) as any[];
    expect(rows[0].n).toBe(0);
  });
});
