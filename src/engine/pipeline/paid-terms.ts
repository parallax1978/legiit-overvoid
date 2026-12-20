/**
 * The exact terms a purchase approval binds to (OD-27): what a paid launch will send to the platform, read from the
 * launch request itself, together with its fixed proposal version and the ads account. The dashboard shows all of it
 * before a purchase can be approved, and the approval names the fingerprint of what was shown: an approval that names
 * other terms (an earlier version, or none at all) is refused, so a changed version always needs a fresh approval.
 */
import type pg from "pg";
import { createHash } from "node:crypto";
import { one } from "../../db/pool";
import { canonicalJson } from "../../core/canonical";
import { loadChoices } from "../choices";
import { launchGuarantee } from "./paid";

export interface PurchaseTerms {
  actionId: string;
  proposalId: string;
  versionId: string;
  version: number;
  /** The version's own hash over its campaign, amounts, currency and dates. */
  versionHash: string;
  platform: string;
  operation: string;
  account: { id: string; name: string | null; externalId: string | null; identity: string | null };
  objective: string | null;
  destination: string | null;
  /** Every creative variant the platform can show: all headlines and descriptions, the text and the headline. */
  creative: { form: string | null; headline: string | null; text: string | null; headlines: string[]; descriptions: string[] };
  targeting: { locations: string[]; languages: string[]; locales: string[]; keywords: string[]; intents: string[]; expansion: Record<string, unknown> };
  placements: Record<string, unknown>;
  bidding: Record<string, unknown>;
  budget: { shared: boolean; portfolioBidding: boolean };
  /** The ads account's own settings sent with the request (page, call to action, image, match type, ...). */
  settings: Record<string, unknown>;
  /** Anything else the request carries to the platform. */
  otherRequest: Record<string, unknown>;
  startsAt: string;
  endsAt: string;
  currency: string;
  maxTotalMinor: number;
  /** The total the platform itself enforces on ad spend. */
  capMinor: number;
  reserveMinor: number;
  /** What the platform bills on top of ad spend, at most, from the account's recorded billing evidence. */
  charges: { share: number; maxChargesMinor: number; basis: unknown } | null;
  /** Reserve beyond the charges (a declared reserve share). */
  furtherReserveMinor: number;
  reserveBasis: string | null;
  amountBasis: unknown;
  /** Where the request and the fixed version disagree; a purchase with problems cannot be approved. */
  problems: string[];
}

export type PurchaseView = PurchaseTerms & { fingerprint: string; guaranteeNow: { ok: boolean; detail: string } };

const strs = (x: unknown): string[] => (Array.isArray(x) ? x.map(String) : []);
const obj = (x: unknown): Record<string, unknown> => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {});

/** The terms of one paid launch action, or null when the action is not a paid launch with a version. */
export async function purchaseTerms(c: pg.PoolClient, actionId: string): Promise<PurchaseTerms | null> {
  const a = await one(c, `select id, kind, channel, operation, account_id, payload from ov.actions where id = $1`, [actionId]);
  if (!a || a.kind !== "paid_launch" || !a.payload?.proposalVersionId) return null;
  const p = a.payload;
  const v = await one(c, `select id, proposal_id, version, spec, max_total_minor, reserve_minor, currency, starts_at, ends_at, evidence, hash from ov.paid_proposal_versions where id = $1`, [p.proposalVersionId]);
  if (!v) return null;
  const acct = a.account_id ? await one(c, `select id, display_name, external_id, identity from ov.accounts where id = $1`, [a.account_id]) : null;
  const req = obj(p.request);
  const camp = obj(req.campaign);
  const appr = obj(req.approved);
  const creative = obj(camp.creative);
  const t = obj(camp.targeting);
  const max = Number(v.max_total_minor);
  const reserve = Number(v.reserve_minor);
  const startsAt = new Date(v.starts_at).toISOString();
  const endsAt = new Date(v.ends_at).toISOString();
  const problems: string[] = [];
  // The request must be the fixed version: its campaign and amounts hash to the version's own hash.
  const hash = createHash("sha256").update(canonicalJson({ spec: camp, max, reserve, currency: v.currency, startsAt: new Date(v.starts_at), endsAt: new Date(v.ends_at) })).digest("hex");
  if (hash !== v.hash) problems.push("the launch request's campaign differs from the fixed version");
  if (Number(appr.maxTotalMinor) !== max || Number(appr.reserveMinor) !== reserve || appr.currency !== v.currency) problems.push("the launch request's amounts differ from the fixed version");
  if (Number(appr.totalBudgetMinor) !== max - reserve) problems.push("the launch request's platform cap is not the version's maximum minus its reserve");
  if (appr.startsAt !== startsAt || appr.endsAt !== endsAt) problems.push("the launch request's dates differ from the fixed version");
  const ev = obj(v.evidence);
  const ch = obj(ev.charges);
  const rs = obj(ev.reserve);
  const settingsKey = a.channel === "meta_ads" ? "metaAds" : a.channel === "google_ads" ? "googleAds" : null;
  const otherRequest = Object.fromEntries(Object.entries(req).filter(([k]) => !["campaign", "approved", "metaAds", "googleAds"].includes(k)));
  return {
    actionId: a.id,
    proposalId: v.proposal_id,
    versionId: v.id,
    version: Number(v.version),
    versionHash: v.hash,
    platform: a.channel,
    operation: a.operation,
    account: { id: a.account_id, name: acct?.display_name ?? null, externalId: acct?.external_id ?? null, identity: acct?.identity ?? null },
    objective: (camp.objective as string | undefined) ?? null,
    destination: (camp.destination as string | undefined) ?? null,
    creative: { form: (creative.form as string | undefined) ?? null, headline: (creative.headline as string | undefined) ?? null, text: (creative.text as string | undefined) ?? null, headlines: strs(creative.headlines), descriptions: strs(creative.descriptions) },
    targeting: { locations: strs(appr.locations ?? t.locations), languages: strs(t.languages), locales: strs(t.locales), keywords: strs(t.keywords), intents: strs(t.intents), expansion: obj(t.expansion) },
    placements: obj(appr.placements ?? camp.placements),
    bidding: obj(appr.bidding ?? camp.bidding),
    budget: { shared: appr.sharedBudget !== false, portfolioBidding: appr.portfolioBidding !== false },
    settings: settingsKey ? obj(req[settingsKey]) : {},
    otherRequest,
    startsAt,
    endsAt,
    currency: v.currency,
    maxTotalMinor: max,
    capMinor: Number(appr.totalBudgetMinor),
    reserveMinor: reserve,
    charges: typeof ch.share === "number" ? { share: ch.share, maxChargesMinor: Number(ch.maxChargesMinor), basis: ch.basis ?? null } : null,
    furtherReserveMinor: Number(rs.furtherMinor ?? 0),
    reserveBasis: typeof rs.basis === "string" ? rs.basis : null,
    amountBasis: ev.amount ?? ev.costPerClick ?? null,
    problems,
  };
}

/** The fingerprint of exactly what is shown: the approval form carries it and the server compares it. */
export function termsFingerprint(t: PurchaseTerms): string {
  return createHash("sha256").update(canonicalJson(t)).digest("hex");
}

/** The terms, their fingerprint and whether the maximum is guaranteed right now, for the dashboard. */
export async function purchaseView(c: pg.PoolClient, actionId: string): Promise<PurchaseView | null> {
  const t = await purchaseTerms(c, actionId);
  if (!t) return null;
  const meta = await one(c, `select ov.now() as now, (select name from ov.env_identity where id = 1) as env`);
  const now = new Date(meta!.now);
  const env = meta!.env === "production" ? "production" : "other";
  const a = await one(c, `select payload->'request' as request from ov.actions where id = $1`, [actionId]);
  const guaranteeNow = launchGuarantee(await loadChoices(c), t.account.id, { maxTotalMinor: t.maxTotalMinor, reserveMinor: t.reserveMinor, currency: t.currency }, a?.request, now, env);
  return { ...t, fingerprint: termsFingerprint(t), guaranteeNow };
}
