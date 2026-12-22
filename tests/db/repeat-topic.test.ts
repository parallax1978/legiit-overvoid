/**
 * Repeat-topic cooldown (cooldown.repeat_topic_days). Original work on a topic an account already has (posted,
 * scheduled or in production) waits on that account until the recorded cooldown ends, if that falls inside the work's
 * window; the topic is the opportunity's angle without case, spacing or punctuation. Another account is judged on its
 * own record. Without a record the same topic goes once per account. Nothing is declined for it.
 */
import { describe, expect, it } from "vitest";
import { RESPONDERS, type ModelDoubleOptions } from "../../packages/emulators/src/model-double";
import { familyWorld, sentWith, type FamilyWorld, HOUR } from "../families/kit";

const SEO = "https://legiit.com/categories/seo";
const DAY_MS = 24 * HOUR * 1000;

async function twoAccounts(model?: ModelDoubleOptions): Promise<FamilyWorld> {
  const w = await familyWorld({ media: true, ...(model ? { model } : {}) });
  await w.account("x-legiit", "x", ["x.posts.create"]);
  await w.account("threads-legiit", "threads", ["threads.posts.create"]);
  for (const id of ["x-legiit", "threads-legiit"]) await w.choice("posting.max_per_day", `account:${id}`, 8);
  await w.destination({ url: SEO, product: "marketplace" });
  return w;
}

const finding = (summary: string, freshUntil: Date) => ({ kind: "question", summary, products: ["marketplace"], meta: { buyerIntent: "buyer" }, freshUntil });
const onAccount = (w: FamilyWorld, account: string) => sentWith(w, /repeat.topic/i).filter((x) => x.accountId === account);

describe("repeat-topic cooldown", () => {
  it("the same topic waits on an account for its recorded cooldown, inside the window; an account whose cooldown outlasts the window does not repeat it", async () => {
    const w = await twoAccounts();
    // X records a two-day cooldown; Threads keeps the global record (30 days).
    await w.choice("cooldown.repeat_topic_days", "account:x-legiit", 2);
    const t0 = w.h.clock.now();
    await w.ingest("02-research-listening", [finding("REPEAT-TOPIC Who can recommend an SEO agency for a dentist?", new Date(t0.getTime() + 5 * DAY_MS))]);
    await w.run(3);
    expect(onAccount(w, "x-legiit")).toHaveLength(1);
    expect(onAccount(w, "threads-legiit")).toHaveLength(1);

    // The same question found again, written differently.
    await w.ingest("02-research-listening", [finding("repeat topic: who can recommend an SEO agency, for a DENTIST", new Date(t0.getTime() + 5 * DAY_MS))]);
    await w.run(6);
    expect(onAccount(w, "x-legiit")).toHaveLength(1);
    expect(onAccount(w, "threads-legiit")).toHaveLength(1);
    const [opp] = await w.q(`select state, decision from ov.opportunities where angle like 'repeat topic:%'`);
    expect(opp.state).toBe("scored");
    expect(opp.decision.pool).toBe("cooldown:x-legiit:x");
    expect(opp.decision.reason).toMatch(/cooldown\.repeat_topic_days 2/);

    // X's cooldown ends inside the window: it posts the repeat once. Threads' does not: it never repeats it.
    await w.run(48);
    expect(onAccount(w, "x-legiit")).toHaveLength(2);
    const [first, second] = onAccount(w, "x-legiit").map((x) => Date.parse(x.at));
    expect(second! - first!).toBeGreaterThanOrEqual(2 * DAY_MS - HOUR * 1000);
    expect(onAccount(w, "threads-legiit")).toHaveLength(1);
    // And never in the words it already used: the writer was asked for something new.
    const words = onAccount(w, "x-legiit").map((x) => String(x.payload.text).replace(/https?:\/\/\S+/g, " ").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim());
    expect(new Set(words).size).toBe(2);
  });

  it("a repair keeps what an earlier one fixed: removing an unproven figure and finding new words both hold", async () => {
    // Without the figure the two posts read the same, so the writer has to do both; it is told only what is on the list.
    const w = await twoAccounts();
    await w.choice("cooldown.repeat_topic_days", "account:x-legiit", 2);
    const until = new Date(w.h.clock.now().getTime() + 5 * DAY_MS);
    await w.ingest("02-research-listening", [finding("REPEAT-TOPIC Who can recommend an SEO agency for 41 dentists?", until)]);
    await w.run(3);
    await w.ingest("02-research-listening", [finding("REPEAT-TOPIC Who can recommend an SEO agency for 57 dentists?", until)]);
    await w.run(60);
    const texts = onAccount(w, "x-legiit").map((x) => String(x.payload.text).replace(/https?:\/\/\S+/g, ""));
    expect(texts).toHaveLength(2);
    expect(texts.join(" ")).not.toMatch(/41|57/);
    expect(texts[1]).not.toBe(texts[0]);
  });

  it("a repeat that cannot be written in new words is not sent", async () => {
    const w = await twoAccounts({ overrides: { copywriter: (i) => RESPONDERS.copywriter!({ ...i, repair: (i.repair ?? []).filter((d: { code: string }) => d.code !== "repeats_own_post") }) } });
    await w.choice("cooldown.repeat_topic_days", "account:x-legiit", 2);
    const until = new Date(w.h.clock.now().getTime() + 5 * DAY_MS);
    await w.ingest("02-research-listening", [finding("REPEAT-TOPIC Who can recommend an SEO agency for a dentist?", until)]);
    await w.run(3);
    await w.ingest("02-research-listening", [finding("repeat topic: who can recommend an SEO agency, for a DENTIST", until)]);
    await w.run(60);
    expect(onAccount(w, "x-legiit")).toHaveLength(1);
    const [asset] = await w.q(`select v.quality_passed, v.quality from ov.asset_versions v order by v.created_at desc limit 1`);
    expect(asset.quality_passed).toBe(false);
    expect(JSON.stringify(asset.quality)).toContain("repeats_own_post");
  });

  it("without a recorded cooldown a topic goes once per account; a different topic is unaffected", async () => {
    const w = await twoAccounts();
    await w.q(`update ov.operating_choices set superseded_at = $1 where key = 'cooldown.repeat_topic_days' and superseded_at is null`, [w.h.clock.now()]);
    const t0 = w.h.clock.now();
    await w.ingest("02-research-listening", [finding("REPEAT-TOPIC Who can recommend an SEO agency for a dentist?", new Date(t0.getTime() + 5 * DAY_MS))]);
    await w.run(3);
    await w.ingest("02-research-listening", [finding("Repeat topic who can recommend an SEO agency for a dentist", new Date(t0.getTime() + 5 * DAY_MS)), finding("OTHER-TOPIC Which SEO freelancer handles local citations?", new Date(t0.getTime() + 5 * DAY_MS))]);
    await w.run(48);
    expect(onAccount(w, "x-legiit")).toHaveLength(1);
    expect(onAccount(w, "threads-legiit")).toHaveLength(1);
    expect(sentWith(w, "OTHER-TOPIC").map((x) => x.accountId).sort()).toEqual(["threads-legiit", "x-legiit"]);
  });
});
