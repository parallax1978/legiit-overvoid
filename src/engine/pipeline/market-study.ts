/**
 * The weekly study of companies with the same buyers and of their unhappy customers (the owner's second order of
 * 28 December 2026, D-123). It asks the public web what marketplaces, agency software, SEO tools and outsourcing
 * companies put their effort into, what their customers complain about, and what is changing in how businesses hire.
 * What comes back is kept as notes for the Monday campaigns (campaign-ideas.ts): how often something is seen again is
 * how the app knows a company keeps doing it. Nothing is made from one note, and nobody's words are copied.
 */
import type { Handler } from "../runner";
import { all } from "../../db/pool";
import { namesExcludedBrand } from "../../core/policy/exclusions";

export type NoteKind = "rival" | "complaint" | "change";
export interface StudyQuestion {
  kind: NoteKind;
  q: string;
}

const RIVALS = ["Fiverr Pro", "Upwork", "Clutch", "DesignRush", "99designs", "Toptal", "AgencyAnalytics", "GoHighLevel", "HubSpot", "Semrush", "Ahrefs", "SE Ranking", "FATJOE", "The HOTH", "OnlineJobs.ph", "Deel"] as const;
/** What a company with the same buyers puts its effort into: the owner's own list. Rivals take turns, four a week. */
const EFFORTS = ["most popular guide or annual report for businesses", "free tool or calculator for businesses", "partner program, sponsorship or launch"] as const;
const COMPLAINTS = [
  "Fiverr buyer complaints refund review", "Upwork client complaints review", "marketing agency complaints no results contract", "SEO agency overcharged small business complaint",
  "freelancer stopped answering after payment what can a client do", "paid for human work and got AI generated content complaint", "web designer never finished website client complaint",
] as const;

const week = (now: Date) => Math.floor(now.getTime() / (7 * 24 * 3600_000));

/** The questions of one week: every complaint and change, and a quarter of the companies in turn. */
export function studyQuestions(now: Date): StudyQuestion[] {
  const turn = week(now) % Math.ceil(RIVALS.length / 4);
  const names = RIVALS.slice(turn * 4, turn * 4 + 4);
  const year = now.getUTCFullYear();
  return [
    ...names.flatMap((n) => EFFORTS.map((e): StudyQuestion => ({ kind: "rival", q: `${n} ${e}` }))),
    ...COMPLAINTS.map((q): StudyQuestion => ({ kind: "complaint", q })),
    { kind: "change", q: `how small businesses hire marketing help survey ${year}` },
    { kind: "change", q: `businesses replacing agencies and freelancers with AI report ${year}` },
    { kind: "change", q: `how buyers use ChatGPT to find companies to hire study ${year}` },
  ];
}

const hostOf = (u: string): string => {
  try {
    return new URL(u).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};

export const marketStudyHandler: Handler = async (ctx) => {
  const now = ctx.now;
  const search = ctx.deps.providerCtx.search;
  if (!search) return { kind: "done", result: { skipped: "no web search is configured" } };
  const asked = studyQuestions(now);
  const notes = new Map<string, { kind: NoteKind; site: string; title: string; says: string; q: string }>();
  let failed = 0;
  // Four at a time: a search takes a few seconds and none depends on another.
  for (let i = 0; i < asked.length; i += 4) {
    const got = await Promise.allSettled(asked.slice(i, i + 4).map(async (s) => ({ s, r: await search.search({ query: s.q, maxResults: 6, recency: s.kind === "rival" ? null : "year", country: null }) })));
    for (const g of got) {
      if (g.status === "rejected") {
        failed++;
        continue;
      }
      for (const h of g.value.r.hits) {
        const site = hostOf(h.url);
        if (!site || /(^|\.)legiit(leads)?\.com$/.test(site) || namesExcludedBrand(h.url, h.title) || notes.has(h.url)) continue;
        notes.set(h.url, { kind: g.value.s.kind, site, title: h.title.slice(0, 200), says: h.snippet.replace(/\s+/g, " ").slice(0, 600), q: g.value.s.q });
      }
    }
    if (failed >= 4 && !notes.size) return { kind: "retry", afterSeconds: 3600, error: "the web search did not answer" };
  }
  await ctx.tx("ov_app", async (c) => {
    for (const [url, n] of notes)
      await c.query(
        `insert into ov.market_notes (url, kind, site, title, says, question, first_seen, last_seen) values ($1, $2, $3, $4, $5, $6, $7, $7)
         on conflict (url) do update set title = excluded.title, says = excluded.says, last_seen = excluded.last_seen, weeks = ov.market_notes.weeks + case when ov.market_notes.last_seen < excluded.last_seen - interval '5 days' then 1 else 0 end`,
        [url, n.kind, n.site, n.title, n.says, n.q, now],
      );
  });
  return { kind: "done", result: { asked: asked.length, failed, notes: notes.size } };
};

export interface MarketNote {
  id: string;
  kind: NoteKind;
  site: string;
  title: string;
  says: string;
  weeks: number;
}

/** What the campaigns are designed from: what was seen again first, then the newest, each site at most three times. */
export async function marketNotes(c: Parameters<typeof all>[0], now: Date, max = { rival: 30, complaint: 24, change: 10 }): Promise<MarketNote[]> {
  const rows = await all(c, `select kind, site, title, says, weeks from (select *, row_number() over (partition by kind, site order by weeks desc, last_seen desc, url) as nth from ov.market_notes where last_seen > $1) t where nth <= 3 order by weeks desc, last_seen desc, url`, [new Date(now.getTime() - 60 * 24 * 3600_000)]);
  const left = { ...max };
  return rows.filter((r) => left[r.kind as NoteKind]-- > 0).map((r, i) => ({ id: `n${i + 1}`, kind: r.kind, site: r.site, title: r.title, says: String(r.says).slice(0, 400), weeks: Number(r.weeks) }));
}
