/**
 * Monday's three big campaigns (the owner's second order of 28 December 2026, D-123): the Sunday study of companies
 * with the same buyers and their customers, one model call that designs three, the best case worked out in code, a
 * message to the owner, and the biggest ones again when no answer comes.
 */
import { afterEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "../support/harness";
import { simAdapters, simWorld } from "../support/sim-adapters";
import { coreHandlers } from "../../src/engine/handlers";
import { createModelDouble } from "../../packages/emulators/src/model-double";
import { choose, currentCampaign, waitingCampaigns } from "../../src/engine/pipeline/big-campaigns";
import { marketNotes, studyQuestions } from "../../src/engine/pipeline/market-study";
import { campaignFrom } from "../../src/engine/pipeline/campaign-ideas";
import { clusters } from "../../src/engine/pipeline/buyer-searches";
import { ROLE_SPECS, type RoleInput, type RoleOutput } from "../../src/roles/specs";

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});
const MONDAY = "2027-01-04T08:00:00Z";

/** Three proposals from what the role was given: each takes a third of the searches, so none reaches the same buyers. */
const answer = (i: RoleInput<"proposer">): RoleOutput<"proposer"> => ({
  campaigns: ([["The Scope Library", "competitors"], ["The Refund Test", "complaints"], ["Hired By A Robot", "change"]] as const).map(([title, from], n) => ({
    title, from, pitch: `${title} gives business owners something they can use before they hire anybody, and everything made that week points to it.`, noteIds: i.notes.slice(n, n + 1).map((x) => x.id),
    answers: { who: "Owners who are about to hire somebody for marketing work", care: "It saves them from paying twice for the same work", why_legiit: "Legiit sells the work and sees how it is ordered", spreads: "Newsletters and communities for business owners", six_months: "People keep finding its pages when they search" },
    searches: i.searches.filter((_, k) => k % 3 === n).map((x) => x.key), push: { post: "what to agree before you pay", pitch: "a finished checklist its readers can copy" },
    pieces: [{ form: "landing_page", channel: "overvoid_site" }, ...Array.from({ length: 6 }, () => ({ form: "article", channel: "legiit_blog" }))].map((f, k) => ({ key: `piece-${k}`, ...f, angle: `What to agree with a marketer before you pay, part ${["one", "two", "three", "four", "five", "six", "seven"][k]}`, approach: "teach" as const, register: "serious" as const, sell: "soft" as const })),
  })),
});
const HITS = [{ url: "https://rival.example/guide", title: "What a website costs", snippet: "A yearly price guide", publishedAt: null }, { url: "https://legiit.com/blog/x", title: "Ours", snippet: "", publishedAt: null }];
const start = async (o: { fail?: boolean } = {}) => {
  let asked = 0;
  const model = createModelDouble({
    onCall: (q) => {
      if (q.roleId === "proposer") asked++;
    },
    overrides: {
      proposer: (input: any) => {
        if (o.fail) throw new Error("the model answered with nothing that can be read");
        return answer(input);
      },
    },
  });
  const search = { search: async (q: any) => ({ askedAs: q.query, engine: "test", modelId: null, reference: null, costUsd: 0, hits: HITS }) };
  h = await harness({ adapters: simAdapters(simWorld()), handlers: coreHandlers, model, search, certify: true, start: "2026-12-28T09:00:00Z" });
  return { asked: () => asked };
};
const tx = <T>(f: (c: any) => Promise<T>) => h!.t.db.tx("ov_app", f);
const at = async (iso: string) => h!.clock.advance((new Date(iso).getTime() - h!.clock.now().getTime()) / 1000);
const pulses = async (n: number) => {
  for (let i = 0; i < n; i++) {
    await h!.tick();
    h!.clock.advance(60);
  }
};

describe("the Sunday study", () => {
  it("asks about companies with the same buyers in turn, and about complaints and changes every week", () => {
    const weeks = [0, 7, 14, 21].map((d) => studyQuestions(new Date(Date.parse("2027-01-03T08:00:00Z") + d * 86400_000)));
    for (const w of weeks) {
      expect(w).toHaveLength(22);
      expect(w.filter((x) => x.kind === "complaint")).toHaveLength(7);
    }
    expect(new Set(weeks.flat().filter((x) => x.kind === "rival").map((x) => x.q)).size).toBe(48);
  });

  it("keeps what it reads, counts the weeks a thing is seen, and leaves Legiit's own pages out", async () => {
    await start();
    await h!.su(`delete from ov.market_notes`);
    const run = async (iso: string) => {
      await at(iso);
      await h!.su(`insert into ov.jobs (key, class, payload, due_at) values ($1, 'market_study', '{}', $2)`, [`study:${iso}`, h!.clock.now()]);
      await pulses(1);
    };
    await run("2027-01-03T08:00:00Z");
    await run("2027-01-10T08:00:00Z");
    expect(await tx((c) => marketNotes(c, h!.clock.now()))).toEqual([{ id: "n1", kind: "rival", site: "rival.example", title: "What a website costs", says: "A yearly price guide", weeks: 2 }]);
  });
});

describe("Monday's three campaigns", () => {
  it("are designed in one call, sized from their searches, and put to the owner in place of last week's", async () => {
    const m = await start();
    await tx((c) => currentCampaign(c, h!.clock.now()));
    await tx((c) => choose(c, "real-price-list", null, h!.clock.now()));
    await at(MONDAY);
    await h!.su(`update ov.big_campaigns set proposed_at = $1::timestamptz - interval '7 days'`, [h!.clock.now()]);
    await h!.su(`insert into ov.jobs (key, class, payload, due_at) values ('ideas', 'campaign_ideas', '{}', $1)`, [h!.clock.now()]);
    await pulses(1);
    const [job] = await h!.su(`select state, result, last_error from ov.jobs where key = 'ideas'`);
    expect(job, JSON.stringify(job)).toMatchObject({ state: "succeeded" });
    expect(m.asked()).toBe(1);
    const waiting = await tx(waitingCampaigns);
    expect(waiting.map((k) => k.title).sort()).toEqual(["Hired By A Robot", "The Refund Test", "The Scope Library"]);
    for (const k of waiting) {
      expect(k.reach).toBeGreaterThan(10_000);
      expect(k.pitch).toContain(`${k.reach.toLocaleString("en-US")} in six months`);
      expect(k.pieces[0]!.key).toBe("hub");
    }
    // Last week's keeps running until one is picked; a day without an answer builds the biggest.
    expect((await tx((c) => currentCampaign(c, h!.clock.now())))?.key).toBe("real-price-list");
    const later = new Date(h!.clock.now().getTime() + 25 * 3600_000);
    expect((await tx((c) => currentCampaign(c, later)))?.key).toBe(waiting[0]!.key);
    // The same Monday asks nothing twice.
    await h!.su(`insert into ov.jobs (key, class, payload, due_at) values ('ideas-2', 'campaign_ideas', '{}', $1)`, [h!.clock.now()]);
    await pulses(1);
    expect(m.asked()).toBe(1);
  }, 60_000);

  it("are last week's biggest again when no usable answer comes", async () => {
    await start({ fail: true });
    await tx((c) => currentCampaign(c, h!.clock.now()));
    await tx((c) => choose(c, "second-opinion", null, h!.clock.now()));
    await at("2027-01-04T19:00:00Z");
    await h!.su(`update ov.big_campaigns set proposed_at = $1::timestamptz - interval '7 days'`, [h!.clock.now()]);
    await h!.su(`insert into ov.jobs (key, class, payload, due_at) values ('ideas', 'campaign_ideas', '{}', $1)`, [h!.clock.now()]);
    await pulses(4);
    expect((await tx(waitingCampaigns)).map((k) => k.key)).toEqual(["real-price-list", "who-does-ai-recommend"]);
  }, 60_000);

  it("start by themselves: the study on Sunday, the three on Monday, each once", async () => {
    await start();
    await h!.su(`update ov.operating_choices set superseded_at = ov.now() where key = 'output.daily_min'`);
    await h!.su(
      `insert into ov.operating_choices (key, scope, version, value, unit, status, basis, method, change_trigger, rationale, uncertainty, applicability, evidence_class, created_at, created_by)
       select 'output.daily_min', 'channel:x', coalesce(max(version), 0) + 1, '1', 'pieces', 'labelled_assumption', '{"providerRequirements": [], "research": [], "firstParty": []}', 'owner', 'owner', 'owner', 'owner', 'Legiit', 'simulated', $1, 'owner' from ov.operating_choices where key = 'output.daily_min' and scope = 'channel:x'`,
      [h!.clock.now()],
    );
    const made = async () => (await h!.su(`select key from ov.jobs where class in ('market_study', 'campaign_ideas') order by key`)).map((r) => r.key);
    await at("2027-01-02T10:00:00Z");
    await pulses(1);
    const before = await made();
    await at("2027-01-03T10:00:00Z");
    await pulses(2);
    await at("2027-01-04T10:00:00Z");
    await pulses(2);
    expect((await made()).filter((k) => !before.includes(k))).toEqual(["campaign_ideas:2027-01-04", "market_study:2027-01-03"]);
  }, 60_000);

  it("are turned away when they are small, alike, or invite people to sell", async () => {
    await start();
    const list = clusters((await h!.su(`select search, monthly from ov.buyer_searches`)).map((r) => ({ search: String(r.search), monthly: Number(r.monthly) })));
    const input: RoleInput<"proposer"> = { today: "2027-01-04", legiit: [], searches: list.slice(0, 90).map((k) => ({ key: k.key, about: k.name, kind: k.intent, monthly: k.monthly, examples: [] })), notes: [], tried: [], forms: [{ form: "landing_page", channel: "overvoid_site" }, { form: "article", channel: "legiit_blog" }] };
    const good = answer(input);
    const check = (o: RoleOutput<"proposer">) => new Set(ROLE_SPECS.proposer.validate(o, input).map((x) => x.code));
    expect(check(good)).toEqual(new Set());
    const change = (n: number, more: object) => ({ campaigns: good.campaigns.map((k, i) => (i === n ? { ...k, ...more } : k)) }) as RoleOutput<"proposer">;
    const small = check(change(0, { searches: [input.searches.at(-1)!.key] }));
    expect(small).toContain("too_small");
    expect(small).toContain("too_few_pieces");
    expect(check(change(1, { searches: good.campaigns[0]!.searches }))).toContain("too_similar");
    expect(check(change(2, { pitch: "Become a seller on Legiit and start earning from your skills today." }))).toContain("recruitment");
    expect(check(change(2, { pitch: "It will bring 45,000 visits by March." }))).toContain("ungrounded_number");
    expect(campaignFrom(good.campaigns[0]!, list, new Date(MONDAY))).toMatchObject({ key: "the-scope-library-2027-01-04", groups: good.campaigns[0]!.searches });
  });
});
