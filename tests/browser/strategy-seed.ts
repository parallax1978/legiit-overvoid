/**
 * A strategy and its campaigns as the strategy job stores them, for the browser test of the Strategy screens: two
 * versions of the strategy, a campaign with its pieces, and the model runs that wrote them. Nothing here calls a model:
 * the rows are written directly, and each body is checked against the role's own contract (src/roles/specs.ts) so the
 * screens are tested on the shape they will be given.
 */
import type { TestDb } from "../support/db";
import type { CampaignInputs, EvidenceRef, FactRef, SearchRef, StrategyInputs } from "../../src/engine/pipeline/strategy-types";
import { qualify } from "../../src/families/qualify";
import { issueCertificates } from "../../src/roles/harness";
import { ROLE_SPECS, type CampaignProposal, type ChannelStateT, type Signal, type StrategyBody } from "../../src/roles/specs";

export const FIRST = "test-maker/first-choice-1";
export const SECOND = "test-maker/second-choice-1";
const CHEAP = "test-maker/cheap-1";
const DAY = 86_400_000;

export const EVIDENCE: EvidenceRef[] = [
  { id: "e1", findingId: "", product: "command_center", signal: "problem", speaker: "owner of a five-person SEO agency", wants: "one place to see every client's work and send the reports", quote: "I spend every Friday copying numbers out of four tools into client reports. There has to be a better way to run an agency this size.", url: "https://forum.example.test/t/friday-reports/4411", observed: "2026-12-18T09:12:00.000Z" },
  { id: "e2", findingId: "", product: "command_center", signal: "question", speaker: "freelance marketer with eleven retainer clients", wants: "to know which tool keeps tasks, reports and invoices together", quote: "Which tool do you use to keep client tasks, reports and invoices in one place? I am paying for five subscriptions.", url: "https://community.example.test/agency-stack/2207", observed: "2026-12-20T16:40:00.000Z" },
  { id: "e3", findingId: "", product: "marketplace", signal: "buying_request", speaker: "owner of a Shopify store selling pet supplies", wants: "someone reliable to fix their product feed and handle SEO", quote: "Looking for someone reliable to fix our product feed and handle SEO. The last two freelancers we hired disappeared mid-project.", url: "https://forum.example.test/t/feed-and-seo/5120", observed: "2026-12-21T11:05:00.000Z" },
  { id: "e4", findingId: "", product: "marketplace", signal: "problem", speaker: "marketing manager at a dental group", wants: "a link builder who shows past work before being paid", quote: "We paid for a link package and got spam. How do you find a link builder who shows their work before you pay?", url: "https://community.example.test/link-building/871", observed: "2026-12-15T08:30:00.000Z" },
  { id: "e5", findingId: "", product: "marketplace", signal: null, speaker: null, wants: null, quote: "Anyone tried outsourcing local SEO for a clinic?", url: "https://forum.example.test/t/local-seo-clinic/4999", observed: "2026-12-10T19:00:00.000Z" },
];
export const FACTS: FactRef[] = [
  { id: "f1", key: "command_center.workspace", product: "command_center", statement: "Command Center keeps clients, tasks, reports and invoices in one workspace", source: "https://legiit.com/command-center" },
  { id: "f2", key: "marketplace.reviews", product: "marketplace", statement: "Every service page shows the provider's completed orders and reviews before purchase", source: "https://legiit.com/services" },
  { id: "f3", key: "marketplace.payment", product: "marketplace", statement: "Payment is released when the buyer accepts the delivery", source: null },
];
export const SEARCH: SearchRef[] = [
  { id: "s1", query: "white label seo reports", page: "https://legiit.com/command-center", impressions: 1840, clicks: 37, position: 14.2, source: "Google Search Console, last 28 days" },
  { id: "s2", query: "hire seo freelancer with reviews", page: null, impressions: null, clicks: null, position: null, source: "Google Search Console, last 28 days" },
];
/** What each statement is about, as discovery summarises a finding: the title an opportunity is listed under. */
const ABOUT: Record<string, string> = {
  e1: "An agency owner loses every Friday to client reports",
  e2: "A freelancer asks which tool keeps client tasks, reports and invoices together",
  e3: "A pet supplies store wants someone reliable to fix its product feed and handle SEO",
  e4: "A dental group paid for links and received spam",
  e5: "Someone asks about outsourcing local SEO for a clinic",
};
const CHANNELS: ChannelStateT[] = [
  { channel: "blog", name: "Legiit blog", state: "needs_permission", note: "connected; no account may publish articles yet" },
  { channel: "linkedin", name: "LinkedIn", state: "needs_permission", note: "connected; the company page may not publish posts yet" },
  { channel: "email", name: "Newsletter", state: "ready", note: "" },
  { channel: "youtube", name: "YouTube", state: "needs_connection", note: "no channel is connected" },
];

export const STRATEGY: StrategyBody = {
  summary:
    "Two things are worth Legiit's effort now. Agency owners and solo marketers are tired of stitching client work together from several tools, and they say so in public: that is Command Center's opening. Store owners and marketing managers who were let down by a provider want proof before they pay: that is the Marketplace's. Legiit Leads has too little evidence to act on yet.",
  positioning: [
    { product: "command_center", statement: "For agencies and freelancers with more clients than hours: one workspace for client work, reports and invoices, in place of five subscriptions.", factIds: ["f1"] },
    { product: "marketplace", statement: "For buyers who have been let down before: marketing services you can check before you pay.", factIds: ["f2", "f3"] },
  ],
  audiences: [
    { id: "a1", product: "command_center", who: "Owners of small agencies and freelancers with ten or more retainer clients", problem: "Reporting and admin eat a day a week because client work lives in four or five tools.", motivation: "To give the Friday back to paid work, and to look organised when a client asks what was done.", objections: ["Moving clients into a new tool is a project in itself", "It is one more subscription on top of the ones they already pay"], evidenceIds: ["e1", "e2", "s1"] },
    { id: "a2", product: "marketplace", who: "Store owners and in-house marketers hiring outside help for SEO", problem: "They have paid for work that never arrived or was spam, and cannot tell a good provider from a bad one in advance.", motivation: "To hire once, see the work, and not have to explain a wasted budget.", objections: ["Every marketplace says its providers are vetted"], evidenceIds: ["e3", "e4"] },
  ],
  themes: [
    { id: "t1", product: "command_center", audienceId: "a1", title: "The Friday reporting tax", insight: "People describe reporting as a weekly tax and name the day it costs them. Nobody asks for project management software: they ask for the day back.", evidenceIds: ["e1", "e2", "s1"], responses: ["article", "post", "email"], status: "pursue", why: "Two people described the same Friday in their own words, and Legiit's own page already gets searches for white label reports." },
    { id: "t2", product: "marketplace", audienceId: "a2", title: "Proof before payment", insight: "Buyers who were burned once do not want promises. They want to see finished work and other buyers' reviews before any money moves.", evidenceIds: ["e3", "e4"], responses: ["comparison_page", "post"], status: "pursue", why: "Both statements come from people with a budget and a deadline." },
    { id: "t3", product: "marketplace", audienceId: "a2", title: "Link building without spam", insight: "One buyer paid for links and received spam. If more say the same, it is a topic of its own.", evidenceIds: ["e4"], responses: ["research"], status: "watch", why: "Only one person raised it, in e4, and s1 measures a different search. It is worth a search before anything is written." },
    { id: "t4", product: "marketplace", audienceId: "a2", title: "Local SEO for clinics", insight: "A single question about outsourcing local SEO for a clinic.", evidenceIds: ["e5"], responses: ["none"], status: "drop", why: "The text does not show who is asking, and nobody else raised it." },
  ],
  research: [{ question: "Do agency owners compare reporting tools by price or by the time they save?", query: "agency client reporting tool time saved", product: "command_center", why: "The first theme assumes time matters more than price. Nobody has said so in as many words." }],
  needs: [
    { what: "Give the LinkedIn company page permission to publish posts", why: "The reporting theme is strongest where agency owners read, and that account is connected but may not publish.", who: "owner", unlocks: "The LinkedIn post in the Command Center campaign could be scheduled, still waiting for approval before it goes out." },
    { what: "Connect Search Console for the whole of legiit.com", why: "Search demand is measured for one page only.", who: "developer", unlocks: "Themes could be ranked by measured demand, not by quotes alone." },
  ],
  campaigns: [
    { key: "cc-friday-reports", product: "command_center", themeId: "t1", title: "Get your Friday back", whyNow: "Two agency owners described the same weekly reporting chore this month, and Legiit already appears on page two for white label reports" },
    { key: "mp-proof-first", product: "marketplace", themeId: "t2", title: "See the work before you pay", whyNow: "Two buyers with budgets asked how to check a provider before paying" },
    { key: "mp-link-audit", product: "marketplace", themeId: "t2", title: "The link audit", whyNow: "A buyer who received spam links is looking for a second opinion" },
    { key: "cc-five-subscriptions", product: "command_center", themeId: "t1", title: "Five subscriptions, one workspace", whyNow: "A freelancer counted the subscriptions they pay for in public" },
  ],
  changed: "The first version read eleven statements. This one read twenty-three, and most of the new ones are about reporting, so the reporting theme moved from watch to pursue. Link building stays on watch because one person raised it.",
};
const FIRST_STRATEGY: StrategyBody = { ...STRATEGY, summary: "Buyers who were let down by a provider want proof before they pay. That is where the Marketplace should speak first. Command Center has two statements behind it, which is too few to act on.", changed: "This is the first strategy. It rests on eleven statements from prospective customers and three verified facts.", campaigns: [] };

export const PLAN: CampaignProposal = {
  title: "Get your Friday back",
  research: { summary: "Agency owners describe client reporting as a fixed weekly cost, and they name the day. They list the tools they copy from. None of them asks for project management software: they ask for the time back. Legiit's Command Center page already appears for searches on white label reports, on page two.", evidenceIds: ["e1", "e2", "s1"] },
  opportunity: "An agency with ten retainer clients that spends six hours a week on reports loses about three working days a month. Command Center keeps the client, the tasks and the report in one place, so the report is a by-product and not a second job. Nobody else says this in the owners' own words.",
  customer: "The owner of a three-to-ten person agency, or a freelancer with ten or more retainer clients, who still builds client reports by hand.",
  problem: "Reporting takes a day a week and produces nothing a client pays extra for.",
  motivation: "They want the day back for paid work, and they want to look organised when a client asks what was done this month.",
  reasoning: "The evidence is about time, so the campaign sells time and not features. An article earns the search demand that already exists. A short post carries the same idea to where agency owners talk. One email brings back existing Legiit buyers who run agencies. Every piece points to the same page, so visits can be counted in one place.",
  positioning: {
    statement: "Command Center is where the client work already is, so the report writes itself.",
    alternatives: [
      { name: "A spreadsheet and four dashboards", weakness: "Somebody copies the numbers across every week, and that somebody is the owner.", evidenceIds: ["e1"], answer: "Tasks, deliveries and reports live in one workspace, so nothing is copied.", factIds: ["f1"] },
      { name: "A separate reporting tool", weakness: "It reports on work that is managed somewhere else, so it is one more subscription.", evidenceIds: ["e2"], answer: "One workspace covers the clients, the tasks, the reports and the invoices.", factIds: ["f1"] },
    ],
  },
  concept: { name: "The Friday tax", idea: "Treat reporting as a tax agency owners pay every Friday, and show the receipt: the hours, the tools, the copying. Then show the same Friday without it.", line: "You did the work on Tuesday. Why are you still reporting it on Friday?", approach: "concept", register: "dry" },
  channels: [
    { channel: "blog", role: "Earn the searches for white label reports and give the other pieces somewhere to send people", why: "The page already appears on page two for the query." },
    { channel: "linkedin", role: "Put the idea in front of agency owners in their own words", why: "Agency owners discuss their tools there under their real names." },
    { channel: "email", role: "Bring back existing Legiit buyers who run agencies", why: "They already trust Legiit and have not been told about Command Center." },
  ],
  assets: [
    { key: "a1", form: "article", channel: "blog", purpose: "Rank for white label reports and explain the idea in full", angle: "What a reporting Friday really costs a ten-client agency, counted in hours", sell: "soft", approach: "proof" },
    { key: "a2", form: "post", channel: "linkedin", purpose: "Start the conversation with the Friday line", angle: "The work was done on Tuesday", sell: "none", approach: "concept" },
    { key: "a3", form: "email", channel: "email", purpose: "Invite existing buyers who run agencies to try it", angle: "One workspace in place of five subscriptions", sell: "direct", approach: "plain" },
    { key: "a4", form: "video", channel: "youtube", purpose: "Show the same Friday with and without the copying", angle: "Two Fridays, side by side", sell: "soft", approach: "teach" },
  ],
  measurement: [
    { metric: "Visits to the Command Center page from these pieces", how: "Counted from the tracked link on each piece, apart from every other visit." },
    { metric: "Search position for white label reports", how: "Read from Search Console each week for the article's page." },
  ],
  people: [
    { who: "owner", task: "Give the LinkedIn company page permission to publish posts", why: "The post cannot be scheduled without it." },
    { who: "designer", task: "Record a two-minute screen capture of a report being produced in Command Center", why: "Overvoid does not make video itself, and the fourth piece needs it." },
  ],
};
const SMALL_PLAN = (title: string): CampaignProposal => ({
  title,
  research: { summary: "Two buyers with a budget and a deadline described paying for work that never arrived, and asked how to check a provider first.", evidenceIds: ["e3", "e4"] },
  opportunity: "Buyers who were let down once are looking for a place where the work can be checked before any money moves.",
  customer: "A store owner or an in-house marketer hiring outside help for SEO.",
  problem: "They cannot tell a good provider from a bad one until after they have paid.",
  motivation: "To hire once and not have to explain a wasted budget.",
  reasoning: "The evidence is about trust, so the campaign shows the proof a buyer can read on a service page before buying.",
  positioning: { statement: "Marketing services you can check before you pay.", alternatives: [{ name: "Hiring from a forum thread", weakness: "There is no record of what the provider delivered before.", evidenceIds: ["e3"], answer: "Each service page shows completed orders and reviews.", factIds: ["f2"] }] },
  concept: { name: "Receipts first", idea: "Lead with what a buyer can verify, and say nothing a buyer cannot check.", line: "Read the reviews before you read the pitch.", approach: "proof", register: "serious" },
  channels: [{ channel: "blog", role: "Explain how to check a provider before paying", why: "Buyers search for this before they hire." }],
  assets: [{ key: "a1", form: "article", channel: "blog", purpose: "Answer the question buyers ask before hiring", angle: "Five things to read on a service page before you pay", sell: "soft", approach: "teach" }],
  measurement: [{ metric: "Visits to service pages from the article", how: "Counted from the article's tracked links." }],
  people: [],
});

const ARTICLE =
  "A ten-client agency does not lose its Friday to reporting all at once. It loses it twenty minutes at a time.\n\nOpen the rank tracker, export, paste. Open the analytics dashboard, screenshot, paste. Find the task list, work out what was actually finished, write it up so it sounds like more. Repeat for the next client. By four o'clock the reports are out, and nothing in them is work a client pays extra for.\n\nCount it once. Six hours a week is about three working days a month. Over a year it is the best part of two months spent describing work instead of doing it.\n\nThe fix is not a better template. It is keeping the work and the report in the same place, so the report is whatever the work already recorded. That is what Legiit's Command Center is for: clients, tasks, reports and invoices in one workspace.";
const POST = "You did the work on Tuesday.\n\nWhy are you still reporting it on Friday?\n\nMost agency reporting is copying: from the tracker, from the dashboard, from the task list. The work was finished days ago. The report is a second job nobody pays for.";

export interface Seeded {
  campaign: Record<string, string>;
  draft: string;
  opportunity: Record<string, string>;
}

/** Everything the Strategy screens, the Opportunities screen and the model table read, written as the engine writes it. */
export async function seedStrategy(t: TestDb): Promise<Seeded> {
  const q = (sql: string, params: unknown[] = []) => t.su.query(sql, params);
  const now = Date.now();
  const at = (days: number) => new Date(now - days * DAY);
  // The bodies are the roles' own contracts: a screen is never tested on a shape the engine cannot produce.
  ROLE_SPECS.cmo.output.parse(STRATEGY);
  ROLE_SPECS.cmo.output.parse(FIRST_STRATEGY);
  ROLE_SPECS.planner.output.parse(PLAN);

  // The owner's order of models: a first choice for strategy and writing, one model for the rest. Only the second
  // choice has passed its private test for strategy work, so it stands in.
  await q(`insert into ov.settings (key, value) values ('model.candidates', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify({ default: [CHEAP], strategy: [FIRST, SECOND], write: [FIRST, SECOND] })]);
  await t.db.tx("ov_gate", (g) => issueCertificates(g, { capability: "strategy", modelId: SECOND, report: { fixture: "strategy browser test" }, at: at(40) }));
  await t.db.tx("ov_gate", (g) => issueCertificates(g, { capability: "extract", modelId: CHEAP, report: { fixture: "strategy browser test" }, at: at(40) }));
  let n = 0;
  const run = async (o: { role: string; capability: string; model: string; at: Date; purpose?: "live" | "gate"; usd: number | null; selection: Record<string, unknown> }): Promise<string> =>
    (
      await q(
        `insert into ov.role_runs (role_id, role_version, capability, purpose, cert_hash, certified, model_id, served_model_id, prompt_hash, output_hash, status, defects, input_tokens, output_tokens, duration_ms, evidence_class, created_at, tier, identity, selection, task_key, cost_usd)
         values ($1, 1, $2, $3, 'h', true, $4, $4, $5, 'o', 'ok', '[]', 9000, 2500, 41000, 'live', $6, 'demanding', 'verified', $7, $8, $9) returning id`,
        [o.role, o.capability, o.purpose ?? "live", o.model, `p${++n}`, o.at, o.selection, `strategy-seed-${n}`, o.usd],
      )
    ).rows[0].id;
  const standIn = { basis: "quality", preferred: FIRST, fallbackFor: FIRST, fallbackWhy: "no valid certificate for this role's current instructions", effort: "high", attempt: 1 };
  const firstRun = await run({ role: "cmo", capability: "strategy", model: SECOND, at: at(9), usd: 0.38, selection: standIn });
  const secondRun = await run({ role: "cmo", capability: "strategy", model: SECOND, at: at(2), usd: null, selection: standIn });
  const planRun = await run({ role: "planner", capability: "strategy", model: SECOND, at: at(1.6), usd: 0.31, selection: standIn });
  await run({ role: "cmo", capability: "strategy", model: FIRST, at: at(3), purpose: "gate", usd: 1.5, selection: { reason: "private gate configuration under test", attempt: 1 } });
  await run({ role: "extractor", capability: "extract", model: CHEAP, at: at(1), usd: 0.002, selection: { basis: "cost", attempt: 1 } });
  // Copy written before the writing instructions changed: that model answered last, and no model is qualified for the
  // work as it is written now.
  await run({ role: "copywriter", capability: "write", model: FIRST, at: at(12), usd: 0.05, selection: { basis: "quality", preferred: FIRST, effort: "medium", attempt: 1 } });

  // Findings behind the evidence, kept as discovery keeps them.
  const finding = async (e: EvidenceRef, o: { signal: Signal | null; said: "buyer" | "not_buyer" | "unknown"; freshness?: string; about?: string }) => {
    const k = qualify(o.signal, o.said);
    const meta = { buyerIntent: k.buyerIntent, ...(o.signal ? { signal: o.signal } : {}), ...(e.speaker ? { who: e.speaker } : {}), ...(e.wants ? { wants: e.wants } : {}), ...(k.notDemand ? { notDemand: k.notDemand } : {}), freshness: o.freshness ?? "current", title: e.quote.slice(0, 60) };
    return (await q(`insert into ov.findings (family, signal_ids, kind, summary, quote, url, observed_at, evidence_strength, meta) values ('02-research-listening', '{}', 'demand', $1, $2, $3, $4, 0.8, $5) returning id`, [o.about ?? ABOUT[e.id] ?? "A statement read from a public page", e.quote, e.url, new Date(e.observed), meta])).rows[0].id as string;
  };
  const evidence: EvidenceRef[] = [];
  for (const e of EVIDENCE) evidence.push({ ...e, findingId: await finding(e, { signal: e.signal as Signal | null, said: e.signal ? "buyer" : "unknown" }) });

  const inputs: StrategyInputs = { evidence, facts: FACTS, search: SEARCH, channels: CHANNELS, directions: ["Marketplace and Command Center come first. Legiit Leads is a distant third."], evidenceAvailable: { command_center: 9, marketplace: 14, legiit_leads: 0 }, trigger: "new_evidence" };
  await q(`insert into ov.strategies (version, body, inputs, input_hash, reason, role_run_id, created_at, state) values (1, $1, $2, 'h1', 'First strategy: none existed yet.', $3, $4, 'approved')`, [FIRST_STRATEGY, { ...inputs, evidence: evidence.slice(2), trigger: "first" }, firstRun, at(9)]);
  const strategy = (await q(`insert into ov.strategies (version, body, inputs, input_hash, reason, role_run_id, created_at, state) values (2, $1, $2, 'h2', $3, $4, $5, 'approved') returning id`, [STRATEGY, inputs, "12 new buyer statements arrived since the last strategy.", secondRun, at(2)])).rows[0].id as string;

  const campaignInputs: CampaignInputs = {
    evidence: evidence.slice(0, 2), facts: FACTS.slice(0, 1), search: SEARCH.slice(0, 1), channels: CHANNELS,
    forms: [{ form: "article", channel: "blog", name: "Blog article", maxChars: 12_000 }, { form: "post", channel: "linkedin", name: "LinkedIn post", maxChars: 3000 }, { form: "email", channel: "email", name: "Email to the list", maxChars: 6000 }],
    measurable: [{ metric: "Visits from tracked links", available: true, note: "Counted when a tracked link is followed" }, { metric: "Orders and revenue", available: false, note: "Overvoid has no order data" }],
  };
  const campaign: Record<string, string> = {};
  const addCampaign = async (seedIndex: number, o: { state: string; proposal: CampaignProposal | null; inputs?: CampaignInputs; run?: string; days: number }) => {
    const seed = STRATEGY.campaigns[seedIndex]!;
    campaign[seed.key] = (
      await q(`insert into ov.campaigns (key, strategy_id, product, title, state, seed, proposal, inputs, role_run_id, created_at, updated_at) values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $10) returning id`, [seed.key, strategy, seed.product, seed.title, o.state, seed, JSON.stringify(o.proposal), o.inputs ?? {}, o.run ?? null, at(o.days)])
    ).rows[0].id;
  };
  // Newest first on the screen, so the first one planned here is the newest.
  await addCampaign(0, { state: "ready", proposal: PLAN, inputs: campaignInputs, run: planRun, days: 1.6 });
  const marketplace = { ...campaignInputs, evidence: evidence.slice(2, 4), facts: FACTS.slice(1), search: [] };
  await addCampaign(1, { state: "ready", proposal: ROLE_SPECS.planner.output.parse(SMALL_PLAN("See the work before you pay")), inputs: marketplace, days: 1.7 });
  await addCampaign(2, { state: "ready", proposal: ROLE_SPECS.planner.output.parse(SMALL_PLAN("The link audit")), inputs: marketplace, days: 1.8 });
  await addCampaign(3, { state: "proposed", proposal: null, days: 1.9 });

  // The first campaign's pieces: ordinary opportunities that carry the campaign's link. While the campaign is a
  // proposal each is written once as a private draft, which can never be sent.
  const gateFor = async (kind: "intake" | "work_order", subject: string) =>
    (await q(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome) values ($1, $2, $3, 'h', 'seller-rule/5', true, 'pass') returning id`, [kind, kind === "intake" ? "opportunity" : "work_order", subject])).rows[0].id;
  const opportunity: Record<string, string> = {};
  const addOpportunity = async (key: string, o: { angle: string; findings: string[]; products: string[]; state?: string; channel?: string | null; decision?: Record<string, unknown>; meta?: Record<string, unknown>; family?: string; origin?: string; score?: number; days?: number }) => {
    opportunity[key] = (
      await q(
        `insert into ov.opportunities (family, dedupe_key, origin, objective, owner_role, angle, products, channel, state, work_kind, score_value, finding_ids, decision, intake_gate_id, next_check_at, created_at, updated_at, meta)
         values ($1, $2, $3, 'buyer_acquisition', 'strategist', $4, $5, $6, $7, 'original', $8, $9, $10, $11, now() + interval '1 hour', $12, $12, $13) returning id`,
        [o.family ?? "02-research-listening", `strategy-seed:${key}`, o.origin ?? "listening", o.angle, o.products, o.channel ?? null, o.state ?? "scored", o.score ?? 0.6, o.findings, o.decision ?? {}, await gateFor("intake", key), at(o.days ?? 1), o.meta ?? {}],
      )
    ).rows[0].id;
    return opportunity[key]!;
  };
  const asDraft = "written as a private draft: its campaign is a proposal until a person approves it";
  const addPiece = async (assetIndex: number, o: { state?: string; reason: string; workOrder?: { state: string; versions: Array<{ title?: string; text: string; editor: Record<string, unknown> }> } }): Promise<string | null> => {
    const a = PLAN.assets[assetIndex]!;
    const id = await addOpportunity(`piece-${a.key}`, {
      family: "01-virtual-cmo", origin: "cmo_direction", angle: a.angle, findings: [evidence[0]!.findingId], products: ["command_center"], channel: a.channel, state: o.state ?? "acted",
      decision: { reason: o.reason, campaign: "ready" }, meta: { campaignId: campaign["cc-friday-reports"], campaignKey: "cc-friday-reports", assetKey: a.key, themeId: "t1", form: a.form, purpose: a.purpose, campaignAsset: true }, days: 1.5 - assetIndex / 10,
    });
    if (!o.workOrder) return null;
    const wo = (
      await q(
        `insert into ov.work_orders (opportunity_id, family, channel, kind, action_kind, form, audience, evidence, angle, destination_url, measurement, role, next_decision_at, state, work_order_gate_id, preview, products, objective, created_at)
         values ($1, '01-virtual-cmo', $2, 'original', 'original', $3, '{"intents": ["buyers_of_services"]}', '{}', $4, 'https://legiit.com/command-center', '{"metrics": ["qualified_visits"]}', 'copywriter', now() + interval '1 day', $5, $6, true, '{command_center}', 'buyer_acquisition', $7) returning id`,
        [id, a.channel, a.form, a.angle, o.workOrder.state, await gateFor("work_order", `piece-${a.key}`), at(1.4)],
      )
    ).rows[0].id as string;
    if (o.workOrder.versions.length) {
      const asset = (await q(`insert into ov.assets (work_order_id, kind, channel) values ($1, $2, $3) returning id`, [wo, a.form === "article" ? "article" : "post", a.channel])).rows[0].id;
      for (const [i, v] of o.workOrder.versions.entries()) await q(`insert into ov.asset_versions (asset_id, version, content, content_hash, quality_passed, quality) values ($1, $2, $3, $4, true, $5)`, [asset, i + 1, { ...(v.title ? { title: v.title } : {}), text: v.text }, `h-${a.key}-${i}`, { editor: v.editor }]);
    }
    return wo;
  };
  const scores = { interesting: 4, relevant: 5, commercial: 4, credible: 5, distinctive: 4, fit: 5 };
  const draft = (await addPiece(0, { reason: asDraft, workOrder: { state: "preview", versions: [{ title: "What a reporting Friday really costs a ten-client agency", text: ARTICLE, editor: { verdict: "publish", scores, swap: { generic: false, why: "" }, best: "Six hours a week is about three working days a month.", problems: [], note: "", decision: { outcome: "publish", why: "specific and credible: the hours are counted, not asserted", min: 4, mean: 4.5 } } }] } }))!;
  await addPiece(1, {
    reason: asDraft,
    workOrder: {
      state: "preview",
      versions: [
        { text: `${POST}\n\nIn other words, reporting is a tax.`, editor: { verdict: "revise", scores, swap: { generic: false, why: "" }, best: "", problems: [], note: "", decision: { outcome: "revise", why: "the last line explains the joke", min: 3, mean: 4 } } },
        { text: POST, editor: { verdict: "revise", scores, swap: { generic: false, why: "" }, best: "You did the work on Tuesday.", problems: [{ code: "weak_ending", detail: "The last sentence trails off", fix: "End on the second job nobody pays for" }], note: "", decision: { outcome: "revise", why: "the ending trails off; it should stop on the second job nobody pays for", min: 3, mean: 4.2 } } },
      ],
    },
  });
  await addPiece(2, { reason: asDraft, workOrder: { state: "producing", versions: [] } });
  await addPiece(3, { state: "scored", reason: "not ready: no verified page to send readers to, or a form Overvoid does not write itself" });

  // What the Opportunities screen sorts: a buyer asking now, with the exact permission it waits for; an employer's job
  // advertisement and a provider's own pitch, which are recent and are not buyer demand; a request kept as evidence.
  const extra = async (key: string, o: { signal: Signal; said: "buyer" | "not_buyer" | "unknown"; about: string; speaker: string; wants: string; quote: string; angle: string; decision: Record<string, unknown>; score: number }) => {
    const e: EvidenceRef = { id: key, findingId: "", product: "marketplace", signal: o.signal, speaker: o.speaker, wants: o.wants, quote: o.quote, url: `https://forum.example.test/t/${key}/1`, observed: at(1).toISOString() };
    await addOpportunity(key, { angle: o.angle, findings: [await finding(e, { signal: o.signal, said: o.said, about: o.about })], products: ["marketplace"], decision: o.decision, score: o.score });
  };
  await addOpportunity("feed", { angle: "How to hire someone to fix a product feed and keep them", findings: [evidence[2]!.findingId], products: ["marketplace"], score: 0.7, decision: { reason: "not ready: no granted channel or verified destination", needs: { operations: [{ channel: "linkedin", operation: "linkedin.org.posts.create", kind: "original" }], destination: false } } });
  await extra("job", { signal: "job_post", said: "buyer", about: "A furniture retailer is hiring a full-time SEO manager", speaker: "hiring manager at a furniture retailer", wants: "a full-time SEO manager on the payroll", quote: "We are hiring a full-time SEO manager. Salary and benefits, on site in Leeds.", angle: "What an in-house SEO manager costs against buying the work", decision: { reason: "not ready: no granted channel or verified destination" }, score: 0.9 });
  await extra("pitch", { signal: "vendor_promotion", said: "buyer", about: "An agency advertises its own link building packages", speaker: "an agency advertising its own packages", wants: "clients for its own link building packages", quote: "Our agency offers link building packages from $299. Message us for a quote.", angle: "Link building packages compared", decision: { reason: "not ready: no granted channel or verified destination" }, score: 0.8 });
  await extra("thread", { signal: "buying_request", said: "buyer", about: "A bakery asks for a logo designer this month", speaker: "owner of a two-person bakery", wants: "a designer for a new logo this month", quote: "Can anyone recommend a designer for a bakery logo? We need it this month.", angle: "Choosing a logo designer for a small shop", decision: { reason: "kept as evidence: one person's request on forum.example.test, which Overvoid cannot answer there; a broadcast post about one person's thread is not made, and the strategy reads the request with the rest of the evidence" }, score: 0.5 });
  return { campaign, draft, opportunity };
}
