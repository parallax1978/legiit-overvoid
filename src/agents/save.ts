/**
 * How an agent's finished work enters the pipeline (D-125). The words are the agent's own and no model rewrites them.
 * They go through the one path every piece takes: the seller rule, the claims checks and the platform's limits before
 * anything is stored, then produce.ts, and for an account that may publish, the outbox with every approval the owner's
 * switches ask for. Work no account may publish is a finished draft the database refuses to send.
 */
import type pg from "pg";
import type { Deps } from "../engine/deps";
import { evidenceClassOfEnv } from "../core/types";
import { all, one } from "../db/pool";
import { enqueue } from "../engine/jobs";
import { insertOpportunity, registerDestinations } from "../engine/pipeline/discover";
import { createWorkOrders } from "../engine/pipeline/work-orders";
import { familyContext } from "../engine/pipeline/context";
import { trackedUrl } from "../engine/pipeline/produce";
import { slugify } from "../site/document";
import { readPage } from "../legiit/page-content";
import { textWithDestination } from "../providers/link-delivery";
import { textLength, type LengthRule } from "../providers/text-length";
import { evaluateSellerRule } from "../core/policy/seller-rule";
import { claimDefects, offerDefects } from "../families/claims";
import type { OpportunityRow, WorkOrderDraft } from "../families/types";
import type { MediaEntry } from "../media/entry";
import type { AgentRun } from "./store";
import { agentChannel, pieceForm, type PieceForm } from "./roles";

export interface PieceInput {
  form: string;
  title: string;
  text: string;
  /** A Legiit page the piece sends people to. */
  link?: string | null;
  /** How many people it can reach if it works, and why. */
  reach: number;
  reachWhy: string;
  bet?: string | null;
  imageIds?: string[];
  sources?: string[];
  /** Where and to whom a pitch, an answer or a community post goes. */
  to?: { name: string; address?: string | null; page: string; proposesChris?: boolean } | null;
  /** The platform a community post is for (Reddit, Quora, the forum's name). */
  place?: string | null;
  /** The finished page, for a landing page, tool or study. */
  html?: string | null;
  /** An earlier piece of this run's channel that this version replaces. */
  replaces?: string | null;
}

export type SaveResult = { saved: true; id: string; what: string } | { saved: false; fix: string[] };

const hostOf = (u: string): string => {
  try {
    return new URL(u).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};
const PLACEHOLDER = /\[(?:insert|your|name|first name|company|link|url|date|add|tbd|placeholder)[^\]]{0,60}\]|\bTBD\b|\blorem ipsum\b/i;
/** Links that carry the piece's id, so a visit can be traced to it. Not where the link is on Legiit itself or an outsider places it. */
const TRACKED: ReadonlySet<string> = new Set(["x_post", "x_thread", "linkedin_post", "facebook_post", "instagram_post", "video", "short_video", "newsletter", "event", "landing_page", "tool", "study"]);

/** Everything wrong with the words, in terms their writer can fix. */
export function wordingProblems(form: PieceForm, p: Pick<PieceInput, "title" | "text" | "link">, facts: ReadonlyMap<string, unknown>, now: Date, limit: { maxChars: number; rule?: LengthRule } | null): string[] {
  const fix: string[] = [];
  const fields = { title: p.title, text: p.text };
  if (!p.text.trim()) fix.push("There is no text.");
  const hole = PLACEHOLDER.exec(`${p.title}\n${p.text}`);
  if (hole) fix.push(`"${hole[0]}" is a gap somebody would still have to fill. Finish it.`);
  for (const d of [...claimDefects(fields, facts), ...offerDefects(fields, facts, now)]) fix.push(d.detail);
  if (form.id === "x_thread") {
    p.text.split(/\n-{3,}\n/).forEach((t, i) => {
      if (textLength(t.trim(), "x_weighted") > 280) fix.push(`Post ${i + 1} of the thread is over 280 characters.`);
    });
  } else if (limit) {
    // The link goes at the end of a post that does not carry it, and counts toward the limit.
    const n = textLength(p.link ? textWithDestination(form.operation, p.text, trackedUrl(p.link, { id: "0".repeat(36), channel: form.channel, family: form.family })) : p.text, limit.rule ?? "chars");
    if (n > limit.maxChars) fix.push(`With its link the text is ${n} characters; the platform allows ${limit.maxChars}. Shorten it by ${n - limit.maxChars}.`);
  }
  const gate = evaluateSellerRule("audience", {
    objective: form.objective, products: ["marketplace"], targeting: { intents: form.audience, descriptors: [], sellerOnly: false, expansion: { lookalike: false, broadMatch: false, interestExpansion: false } },
    creative: { title: p.title, text: p.text, ctas: [], links: p.link ? [p.link] : [] },
  } as never);
  if (!gate.passed) fix.push(`It reads as recruiting freelancers or sellers, which is never allowed: ${gate.violations.map((v) => v.detail || v.code).join("; ")}. Write it for people who buy.`);
  return fix;
}

/** Why this person or site is not written to: they opted out, or somebody already wrote to them. */
export async function contactProblem(c: pg.PoolClient, to: NonNullable<PieceInput["to"]>, except: string | null): Promise<string | null> {
  const address = (to.address ?? "").trim().toLowerCase();
  if (address.includes("@") && (await one(c, `select 1 from ov_contacts.suppressions where address = $1`, [address]))) return "This person asked not to be contacted. Leave them out.";
  const host = hostOf(to.page);
  const own = /(^|\.)(youtube\.com|x\.com|twitter\.com|linkedin\.com|medium\.com|substack\.com|instagram\.com|tiktok\.com|facebook\.com|reddit\.com)$/.test(host);
  const met = await all<{ page: string | null; contact: string | null; at: string }>(
    c,
    `select o.mention_target as page, lower(o.meta->>'contact') as contact, w.created_at as at from ov.work_orders w join ov.opportunities o on o.id = w.opportunity_id
      where w.channel in ('outreach', 'podcasts') and w.state not in ('retired', 'blocked') and w.id::text is distinct from $1 and (o.mention_target is not null or o.meta ? 'contact')`,
    [except],
  );
  for (const m of met) {
    const same = (address.includes("@") && m.contact === address) || (m.page && (own ? m.page.replace(/\/$/, "") === to.page.replace(/\/$/, "") : hostOf(m.page) === host));
    if (same) return `Somebody at ${host} was already written to on ${new Date(m.at).toISOString().slice(0, 10)}. Choose somebody else.`;
  }
  return null;
}

/** Has a Legiit page that nobody has checked yet opened and checked as a visitor sees it. True while that is under way. */
export async function checkPage(c: pg.PoolClient, address: string, now: Date): Promise<boolean> {
  let u: URL;
  try {
    u = new URL(address);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || !/^(?:[a-z0-9-]+\.)*(?:legiit|legiitleads)\.com$/.test(u.hostname)) return false;
  const row = await one(c, `select status, page_text from ov.destinations where url = $1`, [address]);
  if (row) {
    if (row.status !== "unknown" && (row.status !== "healthy" || row.page_text)) return false;
    await enqueue(c, { key: `destination_check:read:${address}:${now.toISOString().slice(0, 13)}`, class: "destination_check", payload: { via: "agent", urls: [address] }, dueAt: now, fairnessKey: "destination_check" });
    return true;
  }
  const product = u.hostname.endsWith("legiitleads.com") ? "legiit_leads" : /command-center|^cc\./.test(u.hostname + u.pathname) ? "command_center" : "marketplace";
  await registerDestinations(c, { registerDestinations: [{ url: address, destinationClass: "buyer", product }] }, now);
  return true;
}

/** The account that may publish this form now, if there is one. */
export async function publisherOf(c: pg.PoolClient, form: PieceForm, now: Date): Promise<string | null> {
  if (!form.sends) return null;
  const ctx = await familyContext(c, now);
  return ctx.granted.find((g) => g.operation === form.operation && g.identity === "legiit")?.accountId ?? null;
}

const stateWords = (sends: boolean) =>
  sends ? "Saved. It is checked now, and then goes out by itself or waits for Chris's approval, as his switches say." : "Saved as a finished draft for the team. No account may publish this kind of piece by itself yet.";

export async function savePiece(deps: Deps, run: AgentRun, p: PieceInput): Promise<SaveResult> {
  const form = pieceForm(p.form);
  const lead = agentChannel(run.channel);
  if (!form) return { saved: false, fix: [`There is no form called ${p.form}.`] };
  const now = deps.clock.now();
  const text = p.text.replace(/\r\n?/g, "\n").trim();
  const title = p.title.replace(/\s+/g, " ").trim().slice(0, 300);
  const spec = deps.providers.op(form.operation)?.spec;
  const limit = form.sends && spec?.textLimit?.maxChars ? { maxChars: spec.textLimit.maxChars, rule: spec.textLimit.rule } : null;
  return deps.db.tx("ov_app", async (c): Promise<SaveResult> => {
    const facts = new Map((await all(c, `select key, value from ov.facts where status = 'verified'`)).map((f) => [String(f.key), f.value]));
    const fix = wordingProblems(form, { title, text, link: p.link }, facts, now, limit);
    if (!title) fix.push("It needs a title (for a post, a few words that say what it is).");
    if (form.id === "pitch" || form.id === "x_reply") {
      if (!p.to?.page) fix.push("Say who it goes to: their name, the page that shows who they are, and the address or form to reach them.");
      else if (form.id === "pitch") {
        const why = await contactProblem(c, p.to, p.replaces ?? null);
        if (why) fix.push(why);
      }
    }
    if (fix.length) return { saved: false, fix };

    const accountId = await publisherOf(c, form, now);
    const images: MediaEntry[] = p.imageIds?.length ? (await all(c, `select entry from ov.agent_images where id = any($1::uuid[])`, [p.imageIds.filter((x) => /^[0-9a-f-]{36}$/.test(x))])).map((r) => r.entry as MediaEntry) : [];
    // A piece an account can publish links the page through the pipeline's own tracked address; a draft carries its links in its text.
    const linked = p.link && p.link.startsWith("https://") ? p.link : null;
    const known = linked ? await one(c, `select 1 from ov.destinations where url = $1 and status = 'healthy' and destination_class = 'buyer'`, [linked]) : null;
    if (accountId && linked && !known) return { saved: false, fix: [(await checkPage(c, linked, now)) ? `${linked} is being opened and checked now, because a post that goes out by itself links only to a page that works. Save this again in a few minutes, or link a page from the legiit tool.` : `${linked} did not pass its check, so a post that goes out by itself cannot link to it. Use a page from the legiit tool.`] };

    const agent = { run: run.id, channel: lead?.key ?? null, role: run.role, form: form.id, title, reach: p.reach, reachWhy: p.reachWhy, bet: p.bet ?? null, link: linked, sources: (p.sources ?? []).slice(0, 30), place: p.place ?? null, ...(p.html ? { html: p.html } : {}) };
    const words = { title, text, by: "agent", at: now.toISOString() };
    // The same agent saving the same title again means a better version of it, never a second copy.
    const again = p.replaces ? null : await one<{ id: string }>(c, `select id from ov.work_orders where preview and state in ('preview', 'blocked', 'queued', 'producing') and meta->'agent'->>'run' = $1 and meta->'agent'->>'form' = $2 and lower(meta->'agent'->>'title') = lower($3) order by created_at desc limit 1`, [run.id, form.id, title]);
    const replaces = p.replaces ?? again?.id ?? null;
    if (replaces) {
      const old = /^[0-9a-f-]{36}$/.test(replaces) ? await one(c, `select id, state, preview, channel, account_id, family from ov.work_orders where id = $1 and meta ? 'agent' for update`, [replaces]) : null;
      if (!old) return { saved: false, fix: ["There is no earlier piece with that id. Save it as a new one."] };
      if (old.preview && ["producing", "checking", "repairing"].includes(String(old.state))) return { saved: false, fix: [`Piece ${old.id} is being filed this minute. Go on with something else and save this again in a few minutes with replaces set to that id, so there is one version of it, not two.`] };
      if (!old.preview || !["preview", "blocked", "queued"].includes(String(old.state))) return { saved: false, fix: ["That piece is no longer a draft, so it cannot be replaced. Save a new one if it is really needed."] };
      await c.query(`update ov.work_orders set state = 'queued', meta = meta || $2, updated_at = $3 where id = $1`, [old.id, { agent, personEdit: { ...words, text: tracked(form, text, { id: String(old.id), channel: form.channel, family: form.family }) }, media: images }, now]);
      // One still waiting to be filed has its job already and takes the new words from the record.
      if (old.state !== "queued") await enqueue(c, { key: `produce:${old.id}:${now.getTime()}`, class: "produce", payload: { workOrderId: old.id, channel: old.channel, accountId: old.account_id, family: old.family }, dueAt: now, fairnessKey: `produce:${old.channel}` });
      await recordImages(c, String(old.id), images);
      return { saved: true, id: String(old.id), what: stateWords(false) };
    }

    const key = `agent:${run.id}:${now.getTime()}:${Math.floor(deps.random() * 1e9)}`;
    const outcome = await insertOpportunity(c, {
      family: form.family, origin: "agent", findingIds: [], products: [/command[- ]?center|cc\.legiit\.com/i.test(`${linked ?? ""}`) ? "command_center" : "marketplace"], objective: form.objective, audienceIntents: form.audience,
      angle: `${title}`.slice(0, 900), workKind: "original", channel: form.channel, accountId, destinationUrl: accountId ? linked : null, mentionTarget: p.to?.page ?? null, locale: null, deadline: null, nextCheckAt: now, ownerRole: "copywriter", dedupeKey: key,
      components: {}, meta: { agent: true, reach: p.reach, ...(p.to ? { contact: p.to.address || `the contact page at ${p.to.page}`, contactName: p.to.name, pageUrl: p.to.page, proposesChris: !!p.to.proposesChris } : {}) },
    }, evidenceClassOfEnv(deps.env.name), now);
    const opp = await one<OpportunityRow & { state: string }>(c, `select * from ov.opportunities where dedupe_key = $1`, [key]);
    if (outcome !== "inserted" || !opp || opp.state !== "detected") return { saved: false, fix: ["The seller rule turned it down. Write it for people who buy."] };
    const draft: WorkOrderDraft = {
      channel: form.channel, accountId, operation: form.operation, form: form.form, actionKind: accountId ? form.kind : "original", audience: { intents: form.audience, descriptors: [], sellerOnly: false },
      destinationUrl: accountId ? linked : null, mentionTarget: p.to?.page ?? null, measurement: { metrics: ["visits"], dependsOn: [] }, role: "copywriter",
      variant: { image: false, ...(accountId && !linked ? { link: false } : {}) }, meta: { agent, personEdit: words, media: p.html ? [] : images, reach: p.reach, ...(accountId && p.html ? { request: { site: await pageRequest(c, form, title, text, p.html) } } : {}), ...(p.to?.proposesChris ? { proposesChris: true } : {}) },
    };
    const made = await createWorkOrders(c, opp, [draft], false, now, !accountId);
    await c.query(`update ov.opportunities set state = $2, qualifies = $3, updated_at = $4, decision = $5 where id = $1`, [opp.id, made ? "selected" : "retired", !!made, now, { selected: !!made, at: now.toISOString(), reason: "an agent chose and made it" }]);
    const wo = await one<{ id: string }>(c, `select id from ov.work_orders where opportunity_id = $1 order by created_at desc limit 1`, [opp.id]);
    if (!made || !wo) return { saved: false, fix: ["The seller rule turned it down. Write it for people who buy."] };
    await recordImages(c, wo.id, images);
    // A page's own Legiit links carry its id too, so the visits it sends are counted as its own.
    if (accountId && p.html) await c.query(`update ov.work_orders set meta = jsonb_set(meta, '{request,site,html}', to_jsonb($2::text)) where id = $1`, [wo.id, tracked(form, p.html, { id: wo.id, channel: form.channel, family: form.family })]);
    if (!accountId) await c.query(`update ov.work_orders set meta = jsonb_set(meta, '{personEdit,text}', to_jsonb($2::text)) where id = $1`, [wo.id, tracked(form, text, { id: wo.id, channel: form.channel, family: form.family })]);
    return { saved: true, id: wo.id, what: stateWords(!!accountId) };
  });
}

const PAGE_KIND: Record<string, "landing" | "tool" | "article"> = { landing_page: "landing", tool: "tool", study: "article" };
/** What the public site needs to serve a page an agent built: its address, its kind and the page itself. */
async function pageRequest(c: pg.PoolClient, form: PieceForm, title: string, text: string, html: string): Promise<Record<string, unknown>> {
  const base = slugify(title).slice(0, 70).replace(/-+$/, "");
  const taken = await all(c, `select slug from ov.site_pages where slug like $1 || '%'`, [base]);
  const slug = taken.some((r) => r.slug === base) ? `${base}-${taken.length + 1}` : base;
  const about = /<meta\b[^>]*\bname\s*=\s*["']description["'][^>]*\bcontent\s*=\s*"([^"]{1,400})"/i.exec(html)?.[1] ?? text.replace(/\s+/g, " ").slice(0, 200);
  return { slug, kind: PAGE_KIND[form.id] ?? "landing", summary: about, html };
}

/**
 * Pages made before there was a public address: once there is one that may publish, each goes the way of any page an
 * agent saves today, with the same checks and the owner's approval switch, and its draft makes way for it.
 */
export async function publishWaitingPages(deps: Deps, now: Date): Promise<number> {
  const waiting = await deps.db.tx("ov_app", async (c) => {
    if (!(await publisherOf(c, pieceForm("landing_page")!, now))) return [];
    return all(c, `select w.id, w.meta->'agent' as agent, r.id as run_id from ov.work_orders w join ov.agent_runs r on r.id = (w.meta->'agent'->>'run')::uuid where w.preview and w.state = 'preview' and w.operation = 'site.pages.publish' and w.meta->'agent'->>'html' is not null and w.meta->>'offered' is null order by w.created_at limit 10`);
  });
  let sent = 0;
  for (const w of waiting) {
    const run = await deps.db.tx("ov_app", (c) => one<AgentRun>(c, `select * from ov.agent_runs where id = $1`, [w.run_id]));
    const a = w.agent;
    const page = readPage(String(a.html), "https://legiit.com/", { maxText: 200_000, maxLinks: 400 }) as any;
    const r = await savePiece(deps, run!, { form: a.form, title: a.title, text: String(page.content || page.text || "").trim(), html: a.html, link: a.link, reach: Number(a.reach ?? 0), reachWhy: String(a.reachWhy ?? ""), bet: a.bet, sources: a.sources });
    // Once is enough: a page that is refused stays a finished draft, with the reason beside it.
    await deps.db.tx("ov_app", (c) => c.query(`update ov.work_orders set meta = meta || $2, state = case when $3 then 'retired' else state end, updated_at = $4 where id = $1`, [w.id, { offered: r.saved ? { as: r.id } : { refused: r.fix } }, r.saved, now]));
    if (r.saved) sent++;
  }
  return sent;
}

/** The piece's pictures, recorded so signed-in people can see them (src/app/media). */
async function recordImages(c: pg.PoolClient, workOrderId: string, images: MediaEntry[]): Promise<void> {
  for (const [n, m] of images.entries())
    await c.query(
      `insert into ov.media_assets (work_order_id, form, kind, store, storage_key, url, content_type, sha256, bytes, width, height, rights, validation, image_text, input_hash) values ($1,$2,'image',$3,$4,$5,$6,$7,$8,$9,$10,$11,'{}',$12,$7) on conflict do nothing`,
      [workOrderId, `${m.form}_${n + 1}`, m.store, m.key, m.url, m.contentType, m.sha256, m.bytes, m.width, m.height, JSON.stringify(m.rights), JSON.stringify(m.imageText)],
    );
}

/** Legiit links in a draft, carrying the piece's id where the team posts it off Legiit. */
function tracked(form: PieceForm, text: string, wo: { id: string; channel: string; family: string }): string {
  if (!TRACKED.has(form.id)) return text;
  return text.replace(/https:\/\/(?:www\.|cc\.)?legiit\.com[^\s)\]>"']*/g, (raw) => {
    const [, url = raw, tail = ""] = /^(.*?)([.,;:!?]*)$/.exec(raw) ?? [];
    try {
      return trackedUrl(url, wo) + tail;
    } catch {
      return raw;
    }
  });
}
