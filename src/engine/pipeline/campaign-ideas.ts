/**
 * Every Monday: three big, very different campaigns for the owner to pick from (his second order of 28 December 2026,
 * D-123). One model call designs them from what companies with the same buyers do, what their customers complain
 * about, what buyers search for, and how earlier campaigns did. The best case of each is worked out here from the
 * searches it names, never by the model. When no answer comes, the biggest campaigns nobody has picked yet are put to
 * him again, so a Monday never passes without three.
 */
import type { Handler } from "../runner";
import type pg from "pg";
import { all, one } from "../../db/pool";
import { RoleRefused, runRole } from "../../roles/harness";
import type { RoleInput, RoleOutput } from "../../roles/specs";
import { CAMPAIGN_FORMS } from "../../families/campaign-forms";
import { bestCase, clusters, type SearchCluster } from "./buyer-searches";
import { marketNotes } from "./market-study";
import { propose, waitingCampaigns } from "./big-campaigns";
import type { BigCampaignSpec, CampaignPiece } from "./first-campaigns";

const HOUR = 3600_000;
/** Campaigns are put forward once a week; anything newer than this is still this week's set. */
const THIS_WEEK_MS = 5 * 24 * HOUR;

const FORMS = ["article:legiit_blog", "landing_page:overvoid_site", "newsletter:email", "post:linkedin", "post:x", "topic:forum"];
const people = (n: number) => n.toLocaleString("en-US");
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50);

/** What the campaigns are designed from. */
export async function ideasInput(c: pg.PoolClient, now: Date, list: readonly SearchCluster[]): Promise<RoleInput<"proposer">> {
  const facts = await all(c, `select key, value from ov.facts where status = 'verified' and key like 'claim.%' order by key limit 30`);
  const tried = await all(
    c,
    `select k.title, k.state, (select count(*)::int from ov.work_orders w where w.meta->>'bigCampaign' = k.key and w.state not in ('retired', 'blocked')) as pieces,
            (select count(*)::int from ov.visits v join ov.actions a on a.id = v.action_id join ov.work_orders w on w.id = a.work_order_id where w.meta->>'bigCampaign' = k.key and v.counted and v.filter_reason is null) as visits
       from ov.big_campaigns k order by k.proposed_at desc limit 20`,
  );
  const said = (v: any): string => (typeof v === "string" ? v : typeof v?.statement === "string" ? v.statement : typeof v?.text === "string" ? v.text : "");
  return {
    today: now.toISOString().slice(0, 10),
    legiit: facts.map((f) => said(f.value)).filter(Boolean).slice(0, 20),
    searches: list.slice(0, 90).map((k) => ({ key: k.key, about: k.name, kind: k.intent, monthly: k.monthly, examples: k.searches.slice(0, 3) })),
    notes: await marketNotes(c, now),
    tried: tried.map((t) => ({ title: String(t.title), result: t.state === "passed" ? "put forward, not picked" : `${t.pieces} pieces made, ${t.visits} visits measured so far` })),
    forms: FORMS.map((f) => ({ form: f.split(":")[0]!, channel: f.split(":")[1]! })).filter((f) => CAMPAIGN_FORMS.some((x) => x.form === f.form && x.channel === f.channel)),
  };
}

/** A proposal as the campaign engine keeps it, with the best case from the searches it names. */
export function campaignFrom(k: RoleOutput<"proposer">["campaigns"][number], list: readonly SearchCluster[], now: Date): BigCampaignSpec {
  const own = list.filter((x) => k.searches.includes(x.key));
  const reach = own.reduce((n, x) => n + bestCase(x.monthly), 0);
  const month = Math.round(reach / 6);
  return {
    key: `${slug(k.title)}-${now.toISOString().slice(0, 10)}`,
    title: k.title,
    pitch: `${k.pitch.trim()} Best case: about ${people(month)} visits a month, ${people(reach)} in six months.`,
    answers: k.answers,
    reachMonth: month,
    reach,
    groups: own.map((x) => x.key),
    push: k.push,
    // The first of a page is the campaign's own main page, which its best case is reported on.
    pieces: k.pieces.map((p, i): CampaignPiece => ({ ...(p as CampaignPiece), key: p.form === "landing_page" && k.pieces.findIndex((x) => x.form === "landing_page") === i ? "hub" : p.key === "hub" ? `hub-${i}` : p.key })),
  };
}

export const campaignIdeasHandler: Handler = async (ctx) => {
  const now = ctx.now;
  const pre = await ctx.tx("ov_app", async (c) => {
    const last = await one(c, `select max(proposed_at) as at from ov.big_campaigns`);
    if (!last?.at) return { skip: "the first three are put forward with the day's work" };
    if (now.getTime() - new Date(last.at).getTime() < THIS_WEEK_MS) return { skip: "this week's three are already with the owner" };
    const list = clusters((await all(c, `select search, monthly from ov.buyer_searches`)).map((r) => ({ search: String(r.search), monthly: Number(r.monthly) })));
    return { list, input: await ideasInput(c, now, list) };
  });
  if ("skip" in pre) return { kind: "done", result: { skipped: pre.skip } };
  let made: BigCampaignSpec[] = [];
  let why: string | null = null;
  try {
    const run = await runRole(ctx.deps, "proposer", pre.input!, { purpose: "live", jobId: ctx.job.id, usage: ctx.usage, taskKey: `campaign-ideas:${now.toISOString().slice(0, 10)}` });
    made = run.output.campaigns.map((k) => campaignFrom(k, pre.list!, now));
  } catch (e) {
    if (!(e instanceof RoleRefused)) throw e;
    // Out of credit or no answer: tried again every hour until Monday evening, then last week's biggest go forward.
    if ((e.code === "unavailable" || e.code === "no_qualified_model") && now.getUTCDay() === 1 && now.getUTCHours() < 18) return { kind: "defer", dueAt: new Date(now.getTime() + HOUR), wake: "model_provider", reason: e.message.slice(0, 300) };
    why = e.message.slice(0, 300);
  }
  return ctx.tx("ov_app", async (c) => {
    if (made.length) await propose(c, made, now);
    else await c.query(`update ov.big_campaigns set state = 'proposed', proposed_at = $1 where key in (select key from ov.big_campaigns where state in ('passed', 'proposed') order by reach desc, key limit 3)`, [now]);
    const waiting = await waitingCampaigns(c);
    if (waiting.length) {
      const recover = (await one(c, `select value from ov.settings where key = 'recovery_url'`))?.value;
      const base = typeof recover === "string" && recover.startsWith("https://") ? new URL(recover).origin : "";
      const text = [`Pick this week's big campaign: ${base}/attention#pick`, ...waiting.map((k, i) => `${i + 1}. ${k.title}. ${k.pitch}`), "Without an answer in 24 hours the biggest is built."].join("\n\n");
      await c.query(`insert into ov.alert_outbox (destination, payload, next_attempt_at) select d.id, $1, $2 from ov.alert_destinations d where d.active`, [{ kind: "campaigns", text }, now]);
    }
    return { kind: "done" as const, result: { proposed: waiting.map((k) => k.key), ...(why ? { again: true, why } : {}) } };
  });
};
