/**
 * Daily production (the owner's orders of 28 December 2026, D-123). The week's big campaign comes first and
 * everything else pushes it; then the pages and articles buyers search for, the biggest searches first, and emails to
 * other people's audiences, the biggest audience first. Each piece is published where an account may publish and is
 * otherwise saved as a finished draft a person can use as it is. A page or article whose best case is under a thousand
 * people is not started, no score, trial or proof is asked for first, and unread drafts hold nothing back.
 *
 * What still holds every piece: the seller rule at each gate, facts only from the verified list, opt-outs, the
 * approvals the owner has switched on, and each platform's own limits.
 */
import pg from "pg";
import { all, one } from "../../db/pool";
import { CAMPAIGN_FORMS, type CampaignForm } from "../../families/campaign-forms";
import { standsSql } from "../../families/evidence";
import { buyerAudience, objectiveFor, planOn } from "../../families/kit";
import type { FamilyContext, FamilyId, GrantedOperation, OpportunityDraft, OpportunityRow, WorkOrderDraft } from "../../families/types";
import type { ChannelId, Product } from "../../core/types";
import { loadChoices, numOrNull } from "../choices";
import { insertOpportunity } from "./discover";
import { familyContext } from "./context";
import { createWorkOrders } from "./select";
import { ANGLES, clusters, MIN_REACH, onBlogAlready, pageFor, piecesFor, sayAngle, type SearchCluster } from "./buyer-searches";
import { currentCampaign, waitingCampaigns, type BigCampaign } from "./big-campaigns";
import { LAPSED_EMAILS, type CampaignPiece } from "./first-campaigns";

/** Who a record in ov.operating_choices came from when the owner set it. Learning and calibration leave these alone. */
export const OWNER_SET = "owner-instruction";
/** Pieces started in one run, so a run stays short; the rest follow a minute later. */
const PER_RUN = 40;

/** The channels with a daily number, in the owner's order, then the ones the campaign writes for without one. */
export type LineId = "outreach" | "overvoid_site" | "legiit_blog" | "x" | "email" | "linkedin" | "forum";
export interface DailyLine {
  id: LineId;
  name: string;
  /** What one piece is, in the report. */
  unit: string;
}
export const DAILY_LINES: readonly DailyLine[] = [
  { id: "outreach", name: "Emails to other people's audiences", unit: "pitches" },
  { id: "overvoid_site", name: "Landing and comparison pages", unit: "pages" },
  { id: "legiit_blog", name: "Blog", unit: "articles" },
  { id: "email", name: "Emails to our own lists", unit: "emails" },
  { id: "x", name: "X", unit: "posts" },
  { id: "linkedin", name: "LinkedIn", unit: "posts" },
  { id: "forum", name: "Forum", unit: "topics" },
];

/** Which work orders count for a channel's day. An answer to one person on X is counted apart from posts. */
export const LINE_SQL: Record<LineId, string> = {
  outreach: `w.channel = 'outreach' and (w.preview or w.action_kind = 'cold_outreach')`,
  overvoid_site: `w.channel = 'overvoid_site' and w.action_kind = 'original'`,
  legiit_blog: `w.channel = 'legiit_blog' and w.action_kind = 'original'`,
  email: `w.channel = 'email'`,
  x: `w.channel = 'x' and w.action_kind = 'original' and not (w.meta ? 'answering')`,
  linkedin: `w.channel = 'linkedin' and w.action_kind = 'original'`,
  forum: `w.channel = 'forum' and w.action_kind = 'original'`,
};

export const dayStart = (now: Date): Date => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

type Reader = Awaited<ReturnType<typeof loadChoices>>;
type Env = "production" | "other";
export const minimumOf = (choices: Reader, line: LineId, now: Date, env: Env): number => numOrNull(choices, "output.daily_min", [`channel:${line}`], now, env) ?? 0;
/** Whether the owner's daily work is in force: then nothing small or unrelated is written beside it. */
export const dailyWork = (choices: Reader, now: Date, env: Env): boolean => DAILY_LINES.some((l) => minimumOf(choices, l.id, now, env) > 0);

interface Made {
  draft: OpportunityDraft;
  plan: (ctx: FamilyContext, opp: OpportunityRow) => { draft: WorkOrderDraft; preview: boolean } | null;
}

/** On the account that may publish it, or as a private draft naming no account. */
function place(ctx: FamilyContext, opp: OpportunityRow, f: CampaignForm, meta: Record<string, unknown>, linkFree: boolean): { draft: WorkOrderDraft; preview: boolean } | null {
  const spec = { channels: [f.channel], actionKind: f.kind, metrics: f.metrics, onePerChannel: false, linkFree, meta, ...(f.kind === "newsletter" ? { segment: "all" } : {}) };
  const open = { ...ctx, poorFit: [] };
  // An email to our own lists is always a draft: the owner's people choose the list and send it (27 December 2026).
  const live = f.kind === "newsletter" ? null : planOn(open, opp, spec).find((w) => w.operation === f.operation);
  if (live) return { draft: { ...live, form: f.form }, preview: false };
  const pretend: GrantedOperation[] = [{ accountId: `preview:${f.channel}`, identity: "legiit", channel: f.channel, operation: f.operation, status: "preview" }];
  const d = planOn({ ...open, granted: pretend }, opp, spec).find((w) => w.operation === f.operation);
  return d ? { draft: { ...d, form: f.form, accountId: null, actionKind: "original" }, preview: true } : null;
}

const FAMILY: Partial<Record<ChannelId, FamilyId>> = { x: "09-organic-social", linkedin: "09-organic-social", legiit_blog: "06-editorial", overvoid_site: "08-landing-measurement", forum: "12-community", email: "14-email" };

/** What the writer is told beyond the angle, so a piece comes back finished at its first writing. */
const HOW: Record<LineId, string> = {
  x: "Write one finished post: one idea, said in plain words, that is useful or funny on its own.",
  legiit_blog: "Write the complete article, ready to publish: about 900 to 1,200 words, an opening that gets to the point, short sections each under its own heading, concrete steps and examples of what to say or ask, and a short ending. No placeholders and no notes to the editor.",
  overvoid_site: "Write the complete page, ready to publish: a clear promise, sections under their own headings, a comparison where the subject is one, answers to what a buyer would ask, and one action. No placeholders. Another marketplace may be named only as what the reader is using or considering: state nothing about its prices, rules, quality or people.",
  forum: "Write the complete topic, ready to post, for people who already buy on Legiit.",
  outreach: "Write the complete first email, ready to send: a specific subject line, why you are writing to this site in particular, one clear offer and one question. Under 150 words. Commit to nothing that costs money. Sign as the Legiit team.",
  email: "Write the complete email, ready to send: a subject line, a short personal opening, one idea and one action. Under 180 words. No discount, deadline or offer that is not in the facts.",
  linkedin: "Write one finished LinkedIn post for business owners and marketers: a first line that earns the next one, one idea, and no hashtags.",
};
const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n).replace(/\s+\S*$/, "")}`);

/** The pieces a campaign needs that no search asks for by name, and the emails for customers who stopped buying. */
async function fixedMade(c: pg.PoolClient, ctx: FamilyContext, campaign: BigCampaign | null, now: Date): Promise<Made[]> {
  const list: Array<{ key: string; p: CampaignPiece; of: BigCampaign | null }> = [
    ...(campaign?.pieces ?? []).map((p) => ({ key: `campaign:${campaign!.key}:${p.key}`, p, of: campaign })),
    ...LAPSED_EMAILS.map((p) => ({ key: `campaign:lapsed:${p.key}`, p, of: null })),
  ];
  const used = new Set((await all(c, `select dedupe_key as k from ov.opportunities where dedupe_key = any($1)`, [list.map((x) => x.key)])).map((r) => String(r.k)));
  return list
    .filter((x) => !used.has(x.key))
    .flatMap(({ key, p, of }): Made[] => {
      const f = CAMPAIGN_FORMS.find((y) => y.form === p.form && y.channel === p.channel);
      if (!f) return [];
      const product: Product = /command center/i.test(p.angle) ? "command_center" : "marketplace";
      const linkFree = p.sell === "none" || p.channel === "forum";
      const to = linkFree ? null : pageFor({ path: "", product }, ctx.destinations);
      const line = p.channel as LineId;
      return [
        {
          draft: {
            family: FAMILY[f.channel]!, origin: "daily", findingIds: [], products: [product], objective: objectiveFor([product], !to), audienceIntents: buyerAudience([product]), angle: p.angle, workKind: f.kind === "newsletter" ? "return_campaign" : "original",
            channel: f.channel, accountId: null, destinationUrl: to, mentionTarget: null, locale: null, deadline: null, nextCheckAt: now, ownerRole: "copywriter", dedupeKey: key, components: { evidenceStrength: 1, audienceRelevance: 1 },
            // The campaign's main page could reach what its searches add up to; the rest is reported as not known.
            meta: { daily: true, bigCampaign: of?.key ?? null, reach: p.key === "hub" ? of!.reach : null, draftOnly: f.kind === "newsletter" },
          },
          plan: (x, opp) => place(x, opp, f, { bigCampaign: of?.key ?? null, daily: { line, approach: p.approach ?? "teach", register: p.register ?? "serious", sell: p.sell ?? "soft", subject: of?.title ?? "a customer who stopped ordering", how: HOW[line], prices: !!p.prices } }, !to),
        },
      ];
    });
}

const FORM: Record<keyof typeof ANGLES, string> = { x: "x.posts.create", legiit_blog: "blog.posts.create", overvoid_site: "site.pages.publish" };

/** Pages, articles and posts for what buyers search for: the campaign's searches first, the biggest first inside each. */
async function searchMade(c: pg.PoolClient, ctx: FamilyContext, line: keyof typeof ANGLES, list: readonly SearchCluster[], campaign: BigCampaign | null, want: number, now: Date): Promise<Made[]> {
  const used = new Set((await all(c, `select dedupe_key as k from ov.opportunities where dedupe_key like $1`, [`search:${line}:%`])).map((r) => String(r.k)));
  const slugs = line === "legiit_blog" ? (await all(c, `select distinct split_part(split_part(external_id, '#', 1), '/blog/', 2) as s from ov.signals where external_id like '%legiit.com/blog/%'`)).map((r) => String(r.s).toLowerCase()) : [];
  const f = CAMPAIGN_FORMS.find((x) => x.operation === FORM[line])!;
  const out: Made[] = [];
  for (const { cluster: k, angle, campaign: own } of piecesFor(line, list, new Set(campaign?.groups ?? []))) {
    if (out.length >= want) break;
    const key = `search:${line}:${k.key}:${angle.key}`;
    const to = pageFor(k, ctx.destinations);
    if (used.has(key) || !to || onBlogAlready(slugs, k.name, angle)) continue;
    const product = k.product as Product;
    // A post reaches the account's followers, not the people searching: its own reach is not known.
    const reach = line === "x" ? null : k.reach;
    out.push({
      draft: {
        family: FAMILY[f.channel]!, origin: "daily", findingIds: [], products: [product], objective: objectiveFor([product], false), audienceIntents: buyerAudience([product]), angle: sayAngle(angle, k.name), workKind: "original", channel: f.channel, accountId: null,
        destinationUrl: to, mentionTarget: null, locale: null, deadline: null, nextCheckAt: now, ownerRole: "copywriter", dedupeKey: key, components: { evidenceStrength: 1, audienceRelevance: 1 },
        meta: { daily: true, service: k.name, reach, monthly: k.monthly, bigCampaign: own ? campaign!.key : null },
      },
      plan: (x, opp) =>
        place(x, opp, f, { bigCampaign: own ? campaign!.key : null, daily: { line, approach: angle.approach, register: angle.register, sell: angle.sell, subject: k.name, searches: k.searches.slice(0, 6), how: `${HOW[line]}${line === "x" && campaign ? ` This week everything is about ${campaign.push.post}: tie the post to it.` : ""}` } }, false),
    });
  }
  return out;
}

interface Pitch {
  family: FamilyId;
  /** What this site is asked, in the angle the writer works from. */
  ask: (site: string, about: string) => string;
  chris?: boolean;
  sequence: string;
}
const PITCH: Record<string, Pitch> = {
  ranking_page: { family: "15-outreach", sequence: "cold_outreach", ask: (s, about) => `Ask ${s} to add Legiit to its page${about ? ` about ${about}` : ""}: say in one line what its readers can buy there, and offer a finished paragraph it can paste` },
  contribution_invitation: { family: "15-outreach", sequence: "cold_outreach", ask: (s) => `Offer ${s} a finished guest article written for its own readers: two or three specific titles that fit what the site publishes, and ask which one it would like` },
  resource_page_omits_legiit: { family: "15-outreach", sequence: "cold_outreach", ask: (s) => `Ask ${s} to add Legiit to its list, and say in one line what its readers can buy there` },
  unlinked_mention: { family: "15-outreach", sequence: "cold_outreach", ask: (s) => `Thank ${s} for mentioning Legiit and ask it to make the mention a link so readers can find the page` },
  dead_link_old_host: { family: "15-outreach", sequence: "cold_outreach", ask: (s) => `Tell ${s} that a link on its page no longer works and give the page it can point to now` },
  data_story: { family: "16-digital-pr", sequence: "pr", ask: (s) => `Offer ${s} material on how businesses buy marketing services, for a story its readers would want` },
  partner_candidate: { family: "17-partnerships", sequence: "partner", ask: (s) => `Propose a partnership to ${s}: its customers get a place to buy marketing and business services from Legiit, and ask who to talk to` },
  creator_candidate: { family: "19-creators", sequence: "creator", ask: (s) => `Invite ${s} to look at Legiit for a video about buying marketing work, unpaid and with any mention disclosed` },
  podcast_guest_invitation: { family: "10-video-podcasts", sequence: "podcast_pitch", chris: true, ask: (s) => `Propose Chris M. Walker, founder of Legiit, as a guest on ${s}: two or three specific subjects about buying and managing marketing work that suit its audience, and ask whether one of them fits` },
  speaking_invitation: { family: "20-events", sequence: "speaking", chris: true, ask: (s) => `Propose Chris M. Walker, founder of Legiit, as a speaker for ${s}: two or three specific talk subjects about buying and managing marketing work, and ask whether one of them fits` },
};
/** What a search reading says nothing about: who listens to a show, watches a channel or goes to an event. */
const NOT_SEARCH = new Set(["podcast_guest_invitation", "speaking_invitation", "creator_candidate"]);
const NOT_OURS = /(^|\.)(legiit(leads)?\.com|superstarseo\.com)$/i;
const hostOf = (u: string): string => {
  try {
    return new URL(u).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};

interface Prospect {
  id: string | null;
  kind: string;
  url: string;
  site: string;
  about: string;
  says: string;
  contact: string | null;
  contactPage: string | null;
  eligibility: any;
  /** People a month, where it is known. */
  audience: number | null;
}

/**
 * Who to write to next: pages that already rank for what buyers search and every site, show and partner found, the
 * biggest known audience first, then the ones whose audience is not known. A known audience under a thousand people
 * is left out. Nobody is written to twice, and nobody who opted out.
 */
async function pitchesMade(c: pg.PoolClient, ctx: FamilyContext, campaign: BigCampaign | null, want: number, now: Date): Promise<Made[]> {
  const sizes = await all(c, `select host, monthly, page, about, contact, contact_page from ov.site_audiences`);
  const kept = new Map(sizes.map((r) => [String(r.host), r]));
  const size = new Map(sizes.map((r) => [String(r.host), r.monthly === null ? null : Number(r.monthly)]));
  const rows = await all(c, `select id, kind, url, summary, quote, meta from ov.findings f where kind = any($1) and url is not null and ${standsSql("f")} order by observed_at desc`, [Object.keys(PITCH)]);
  const perPage = (host: string, url: string) => (/(^|\.)(youtube\.com|x\.com|twitter\.com|linkedin\.com|medium\.com|substack\.com)$/.test(host) ? url : host);
  const found: Prospect[] = rows.map((f) => {
    const host = hostOf(String(f.url));
    const known = NOT_SEARCH.has(String(f.kind)) || perPage(host, "") === "" ? null : (size.get(host) ?? null);
    return { id: String(f.id), kind: String(f.kind), url: String(f.url), site: String(f.meta?.channelTitle ?? f.meta?.title ?? host).slice(0, 90), about: "", says: String(f.quote ?? ""), contact: f.meta?.contact ? String(f.meta.contact) : (kept.get(host)?.contact ?? null), contactPage: kept.get(host)?.contact_page ?? null, eligibility: f.meta?.eligibility ?? null, audience: known };
  });
  // The contact on a page is often found by reading another page of the same site.
  const contactOf = new Map(found.filter((p) => p.contact).map((p) => [hostOf(p.url), p.contact!]));
  const pages: Prospect[] = sizes.filter((r) => r.page).map((r) => ({ id: null, kind: "ranking_page", url: String(r.page), site: String(r.host), about: String(r.about ?? ""), says: `People searching for ${r.about} find this page, which lists places to go`, contact: r.contact ?? contactOf.get(String(r.host)) ?? null, contactPage: r.contact_page ?? null, eligibility: null, audience: Number(r.monthly) }));
  const met = await all(c, `select o.mention_target as page, lower(o.meta->>'contact') as contact from ov.work_orders w join ov.opportunities o on o.id = w.opportunity_id where w.channel in ('outreach', 'email') and o.mention_target is not null and w.state <> 'retired'`);
  const hosts = new Set(met.map((m) => perPage(hostOf(String(m.page)), String(m.page))));
  const people = new Set(met.map((m) => String(m.contact ?? "")).filter((x) => x.includes("@")));
  const contacts = [...found, ...pages].map((f) => (f.contact ?? "").toLowerCase()).filter(Boolean);
  const out = new Set((contacts.length ? await all(c, `select address from ov_contacts.suppressions where address = any($1)`, [contacts]) : []).map((r) => String(r.address)));
  // Once a mailbox may send, the pitches it can send go out by themselves: no second draft is written for the same person.
  const sends = ctx.granted.some((g) => g.operation === "gmail.messages.send" && g.identity === "legiit");
  const poor = new Set(rows.filter((f) => f.kind === "creator_candidate" && Number(f.meta?.components?.audienceRelevance ?? 0) < 0.4).map((f) => String(f.id)));
  const made: Made[] = [];
  for (const f of [...pages, ...found].sort((p, q) => (q.audience ?? -1) - (p.audience ?? -1) || Number(!!q.contact) - Number(!!p.contact))) {
    if (made.length >= want) break;
    const host = hostOf(f.url);
    const contact = f.contact;
    const key = perPage(host, f.url);
    if (!host || NOT_OURS.test(host) || hosts.has(key) || (contact && (people.has(contact.toLowerCase()) || out.has(contact.toLowerCase())))) continue;
    if (f.audience !== null && f.audience < MIN_REACH) continue;
    if (sends && contact && f.eligibility?.status === "eligible") continue;
    // The contact rules said no to this address, or a creator speaks to somebody else entirely.
    if (f.eligibility?.status === "ineligible" || (f.id && poor.has(f.id))) continue;
    hosts.add(key);
    if (contact) people.add(contact.toLowerCase());
    const p = PITCH[f.kind]!;
    const linkFree = !!p.chris;
    const to = linkFree ? null : pageFor({ path: "", product: "marketplace" }, ctx.destinations);
    const offer = campaign && !["unlinked_mention", "dead_link_old_host"].includes(f.kind) ? `. This week also offer ${campaign.push.pitch}` : "";
    made.push({
      draft: {
        family: p.family, origin: "daily", findingIds: f.id ? [f.id] : [], products: ["marketplace"], objective: objectiveFor(["marketplace"], linkFree || !to), audienceIntents: buyerAudience(["marketplace"]), angle: `${p.ask(f.site, f.about)}${offer}`, workKind: "cold_outreach",
        channel: null, accountId: null, destinationUrl: to, mentionTarget: f.url, locale: null, deadline: null, nextCheckAt: now, ownerRole: "copywriter", dedupeKey: `daily:outreach:${f.id ?? key}`, components: { evidenceStrength: 1, audienceRelevance: 1 },
        meta: { daily: true, contact: contact ?? `the contact form at ${f.contactPage ?? f.url}`, contactName: f.site, pageUrl: f.url, eligibility: f.eligibility, sequenceKind: p.sequence, proposesChris: !!p.chris, reach: f.audience, bigCampaign: offer ? campaign!.key : null },
      },
      plan: (x, opp) => {
        const pretend: GrantedOperation[] = [{ accountId: "preview:outreach", identity: "legiit", channel: "outreach" as ChannelId, operation: "gmail.messages.send", status: "preview" }];
        const says = cut(f.says.replace(/\s+/g, " "), 400);
        const d = planOn({ ...x, granted: pretend, poorFit: [] }, opp, { channels: ["outreach"], actionKind: "cold_outreach", metrics: ["reply", "placement_found"], linkFree: linkFree || !to, meta: { sequenceKind: p.sequence, proposesChris: !!p.chris, pageUrl: f.url, bigCampaign: offer ? campaign!.key : null, daily: { line: "outreach", approach: "plain", register: "serious", sell: "soft", subject: f.site, says, how: HOW.outreach } } })[0];
        // Written for a person to send: it names no account and the database refuses to send it.
        return d ? { draft: { ...d, accountId: null, actionKind: "original", recipients: [] }, preview: true } : null;
      },
    });
  }
  return made;
}

export interface DayFill {
  made: Record<string, number>;
  more: boolean;
}

/** Records one piece and starts it. Returns how many work orders it became. */
async function start(c: pg.PoolClient, ctx: FamilyContext, p: Made, x: { now: Date; evidenceClass: string }): Promise<number> {
  if ((await insertOpportunity(c, p.draft, x.evidenceClass, x.now)) !== "inserted") return 0;
  const opp = await one<OpportunityRow & { state: string }>(c, `select * from ov.opportunities where dedupe_key = $1`, [p.draft.dedupeKey]);
  const planned = opp?.state === "detected" ? p.plan(ctx, opp) : null;
  const k = planned ? await createWorkOrders(c, opp!, [planned.draft], false, x.now, planned.preview) : 0;
  await c.query(`update ov.opportunities set state = $2, qualifies = $3, decision = $4, updated_at = $5 where id = $1 and state = 'detected'`, [opp!.id, k ? "selected" : "retired", !!k, { selected: !!k, at: x.now.toISOString(), reason: k ? "today's work" : "could not be written for this channel" }, x.now]);
  return k;
}

/**
 * Starts the campaign's own pieces, then whatever each channel still lacks today. A piece that was turned away or could
 * not be finished does not count and is replaced, up to twice the day's number so that a fault cannot spend without end.
 */
export async function fillDay(c: pg.PoolClient, x: { choices: Reader; now: Date; env: Env; evidenceClass: string }): Promise<DayFill> {
  const made: Record<string, number> = {};
  const need = DAILY_LINES.map((l) => ({ line: l.id, min: minimumOf(x.choices, l.id, x.now, x.env) })).filter((l) => l.min > 0);
  if (!need.length) return { made, more: false };
  const campaign = await currentCampaign(c, x.now);
  const ctx = await familyContext(c, x.now);
  let left = PER_RUN;
  const fixed = await fixedMade(c, ctx, campaign, x.now);
  for (const p of fixed.slice(0, left)) {
    const n = await start(c, ctx, p, x);
    left -= n;
    if (n) made[p.draft.channel!] = (made[p.draft.channel!] ?? 0) + n;
  }
  const missing: Array<{ line: LineId; n: number }> = [];
  for (const l of need) {
    const r = await one(c, `select count(*) filter (where w.state not in ('retired', 'blocked'))::int as good, count(*)::int as started from ov.work_orders w where w.created_at >= $1 and ${LINE_SQL[l.line]}`, [dayStart(x.now)]);
    const n = Math.min(l.min - r!.good, l.min * 2 - r!.started);
    if (n > 0) missing.push({ line: l.line, n });
  }
  let more = fixed.length > PER_RUN;
  if (missing.length && left > 0) {
    const list = clusters((await all(c, `select search, monthly from ov.buyer_searches`)).map((r) => ({ search: String(r.search), monthly: Number(r.monthly) })));
    // Channels take turns, so a short run still moves every one of them.
    const share = Math.max(1, Math.ceil(left / missing.length));
    for (const m of missing.toSorted((p, q) => p.n - q.n)) {
      const want = Math.min(m.n, Math.max(share, left - (missing.length - 1) * share), left);
      if (want < m.n) more = true;
      if (want <= 0) continue;
      // A few to spare: the seller rule may turn one away.
      const next = m.line === "outreach" ? await pitchesMade(c, ctx, campaign, want + 10, x.now) : m.line in ANGLES ? await searchMade(c, ctx, m.line as keyof typeof ANGLES, list, campaign, want + 5, x.now) : [];
      let n = 0;
      for (const p of next) {
        if (n >= want) break;
        n += await start(c, ctx, p, x);
      }
      made[m.line] = (made[m.line] ?? 0) + n;
      left -= n;
    }
  } else if (missing.length) more = true;
  return { made, more: more && Object.values(made).some((n) => n > 0) };
}

// ---- The daily report --------------------------------------------------------------------------------------------

export interface LineReport {
  line: LineId;
  name: string;
  unit: string;
  minimum: number;
  published: number;
  drafted: number;
  links: string[];
  /** Started and not finished yet, and turned away or stopped. */
  inProgress: number;
  stopped: number;
  /** What was finished, the biggest first, with the people each could reach (null: not known). */
  items: Array<{ what: string; reach: number | null }>;
}
export interface DayNumbers {
  lines: LineReport[];
  answers: number;
  campaign: string | null;
  /** Campaigns waiting for the owner's pick, and when the biggest is built without it. */
  waiting: string[];
}

/** What each channel finished since `start`: published, and drafts a person can use as they are. */
export async function dailyNumbers(c: pg.PoolClient, from: Date, end: Date, choices: Reader, env: Env): Promise<DayNumbers> {
  const lines: LineReport[] = [];
  for (const l of DAILY_LINES) {
    const r = await one(
      c,
      `with w as (select w.*, a.state as action, a.public_url, o.meta->>'reach' as reach, coalesce(o.meta->>'contactName', w.angle) as what,
                         (a.state in ('verified', 'delivered_not_public', 'submitted', 'uncertain')) as out,
                         ((w.preview and w.state = 'preview') or a.state in ('pending_review', 'eligible', 'scheduled', 'deferred', 'dispatching')) as saved
                    from ov.work_orders w left join ov.opportunities o on o.id = w.opportunity_id left join lateral (select state, public_url from ov.actions where work_order_id = w.id order by created_at desc limit 1) a on true
                   where ${LINE_SQL[l.id]} and w.created_at >= $1 and w.created_at < $2)
       select count(*) filter (where out)::int as published, count(*) filter (where saved)::int as drafted,
              count(*) filter (where action is null and state in ('queued', 'producing', 'checking', 'repairing', 'eligible'))::int as working,
              count(*) filter (where state in ('blocked', 'retired') and action is null)::int as stopped,
              coalesce(array_agg(public_url) filter (where public_url is not null), '{}') as links,
              coalesce((select jsonb_agg(jsonb_build_object('what', left(what, 90), 'reach', reach::float) order by reach::float desc nulls last) from w where out or saved), '[]') as items from w`,
      [from, end],
    );
    lines.push({ line: l.id, name: l.name, unit: l.unit, minimum: minimumOf(choices, l.id, end, env), published: r!.published, drafted: r!.drafted, inProgress: r!.working, stopped: r!.stopped, links: (r!.links as string[]).slice(0, 20), items: r!.items as LineReport["items"] });
  }
  const answers = Number((await one(c, `select count(*)::int as n from ov.work_orders where preview and state = 'preview' and meta ? 'answering' and created_at >= $1 and created_at < $2`, [from, end]))!.n);
  const waiting = await waitingCampaigns(c);
  const now = await one(c, `select title from ov.big_campaigns where state = 'chosen' limit 1`);
  return { lines, answers, campaign: now ? String(now.title) : null, waiting: waiting.map((k) => k.title) };
}

const people = (n: number) => Math.round(n).toLocaleString("en-US");

/** The report in words: the campaign, one line per channel with the biggest items and who each could reach, and what held the rest back. */
export function dailyText(d: DayNumbers, base: string | null): string[] {
  const at = (p: string) => (base ? ` ${base.replace(/\/$/, "")}${p}` : "");
  const lines = d.lines.filter((l) => l.minimum > 0 || l.published + l.drafted > 0).flatMap((l) => {
    const done = l.published + l.drafted;
    const rest = l.minimum - done;
    const why = [l.inProgress ? `${l.inProgress} being written` : "", l.stopped ? `${l.stopped} stopped` : ""].filter(Boolean).join(", ");
    const known = l.items.filter((i) => i.reach !== null);
    return [
      `${l.name}: ${done}${l.minimum ? ` of ${l.minimum}` : ""} ${l.unit} (${l.published} published, ${l.drafted} drafted)${rest > 0 ? `. Missing ${rest}${why ? `: ${why}` : ""}. The missing ones are made next.` : "."}${l.links.length ? ` ${l.links.join(" ")}` : ""}`,
      ...known.slice(0, 5).map((i) => `  ${i.what}: could reach ${people(i.reach!)} people`),
      ...(known.length > 5 ? [`  ${known.length - 5} more, down to ${people(known.at(-1)!.reach!)} people each`] : []),
    ];
  });
  return [
    d.campaign ? `This week's campaign: ${d.campaign}.` : d.waiting.length ? `Pick this week's campaign (${d.waiting.join("; ")}):${at("/attention")}. Without an answer in 24 hours the biggest is built.` : "No campaign is chosen yet.",
    ...lines,
    `Answers written for people asking to buy on X: ${d.answers}.`,
    `Drafts to use:${at("/content")}${base ? "" : " open Content."}`,
  ];
}
