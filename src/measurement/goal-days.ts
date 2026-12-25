/**
 * Goals and ecommerce orders an analytics source reports per day (Matomo's Goals.get), and the one rule that decides
 * whether a goal may be reported as a result (OD-09, OD-11, permanent):
 *
 *   New seller registrations, seller-recruitment leads, first service listings and registrations of unclear type are
 *   never counted as results.
 *
 * A goal is counted only when it is clearly a buyer's completed order or purchase: the source's own ecommerce order
 * report, or a goal whose name says so ("Order placed", "Purchase", "Checkout completed"). A goal whose name is about
 * sellers or freelancers joining or listing, or about a sign-up, registration or lead (a goal's name is not evidence
 * of who signed up), is stored and shown as "not counted" with the reason. So is every goal whose name does not say
 * it is a completed purchase ("Checkout started", "Pricing page viewed"): unknown is never promoted to a result. The
 * verdict is computed here, by application code, each time a row is written; the source's own label is never
 * trusted, and the learning system reads nothing this file writes.
 *
 * Site-wide figures are Legiit's existing business activity. Only the rows of a delivered piece of work, inside its
 * attribution window, are Overvoid's (the same rule as for a visit: src/engine/pipeline/visits.ts).
 */
import type pg from "pg";
import { findRecruitmentWording, isExcludedOutcome, SELLER_RULE_VERSION, type OutcomeEventType, type RegistrationType } from "../core/policy/seller-rule";
import type { DiscoveryItem } from "../providers/types";

export const GOAL_RULE_VERSION = `goal-rule/1+${SELLER_RULE_VERSION}`;

export type GoalKind = "purchase" | "seller" | "sign_up" | "unclear";
export interface GoalVerdict {
  counted: boolean;
  kind: GoalKind;
  /** Why it is not counted, in a sentence a person can read; "" when it is counted. */
  reason: string;
}

/** Words before the thing someone lists: "create your first service". */
const A = "(?:a |an |the |your |my |their |first |new )*";
const LISTED = "(?:listing|service|gig|offer)s?";
/** Sellers, and what only a seller does: creating or publishing a listing. */
const SELLER = new RegExp(
  `\\b(?:sell(?:er|ers|ing)?|vendors?|(?:creat\\w*|publish\\w*|post\\w*|add\\w*|submit\\w*|list(?:ed|s|ing)?) ${A}${LISTED}|(?:first|new) ${LISTED}(?! (?:order|purchase))|${LISTED} (?:creat\\w*|publish\\w*|post\\w*|added|submi\\w*|live))\\b`,
  "i",
);
/** A freelancer is a seller when the goal is about joining; "freelancer hired" is a buyer's doing. */
const FREELANCER = /\bfreelanc\w*/i;
const JOINING = /\b(?:appl(?:y|ied|ies|ications?)|profiles?|accounts?|becom\w*|work|jobs?)\b/i;
const SIGN_UP = /\b(?:sign(?:ed|ing|s)?[\s_-]?ups?|signups?|regist\w*|(?:creat\w*|open(?:ed|s)?|new) (?:an? )?(?:account|user|member|profile)s?|account creat\w*|becom\w* (?:an? )?(?:member|user|customer)s?|join(?:ed|s|ing)?|enrol\w*|onboard\w*|opt(?:ed|s)?[\s_-]?in|newsletter|subscribers?|leads?|waitlist|contact (?:form|request)s?)\b/i;
/** The completed thing itself. A checkout is a process: it needs a word that says it finished. */
const BOUGHT = /\b(?:orders?|ordered|purchases?|purchased|bought|transactions?|payments?)\b/i;
const CHECKOUT = /\bcheck[\s_-]?outs?\b/i;
const COMPLETED = /\b(?:complet\w*|success\w*|confirm\w*|thank[\s_-]?you|placed|received|finish\w*|done|paid)\b/i;
/** Steps on the way to a purchase, and purchases that did not happen: never a result. */
const NOT_COMPLETED = /\b(?:start\w*|begin\w*|began|initiat\w*|abandon\w*|click\w*|intent|attempt\w*|fail\w*|declin\w*|cancel\w*|refund\w*|pending|methods?|forms?|buttons?|steps?|review\w*)\b/i;
/** A page someone looked at is not a purchase, unless the name says the purchase was completed there. */
const LOOKED_AT = /\b(?:view\w*|visit\w*|pages?|seen)\b/i;
/** Product names that contain one of the words above. */
const PRODUCT_NAMES = /legiit\s+leads/gi;

export const NOT_COUNTED: Record<Exclude<GoalKind, "purchase">, string> = {
  seller: "Its name is about sellers or freelancers. Seller sign-ups, seller leads and first service listings are never counted as results, and a goal's name alone cannot show that this one is something else.",
  sign_up: "It is a sign-up, registration or lead. A goal's name is not evidence that the person is a buyer, and registrations of unclear type are never counted as results.",
  unclear: "Its name does not say it is a buyer's completed order or purchase, so it is not counted as a result.",
};

/** The outcome a goal of this kind would be, so it passes the same exclusion as every other outcome (OD-11). */
const OUTCOME: Record<GoalKind, { type: OutcomeEventType; registrationType?: RegistrationType } | null> = {
  seller: { type: "registration", registrationType: "seller" },
  sign_up: { type: "registration", registrationType: "unknown" },
  purchase: { type: "purchase" },
  unclear: null,
};

/** The rule. `ecommerce` is the source's own order report (Matomo's ecommerceOrder), not a named goal. */
export function classifyGoal(g: { name: string; ecommerce?: boolean }): GoalVerdict {
  const name = String(g.name ?? "").replace(/[_/|]+/g, " ").replace(PRODUCT_NAMES, " ");
  // Wording first, whatever the source calls it: a seller or sign-up goal is never a result.
  const signUp = SIGN_UP.test(name);
  const seller = SELLER.test(name) || (FREELANCER.test(name) && (signUp || JOINING.test(name))) || findRecruitmentWording({ name }).length > 0;
  const named = (BOUGHT.test(name) || CHECKOUT.test(name)) && !NOT_COMPLETED.test(name) && (COMPLETED.test(name) || (BOUGHT.test(name) && !LOOKED_AT.test(name)));
  const said: GoalKind = seller ? "seller" : signUp ? "sign_up" : g.ecommerce === true || named ? "purchase" : "unclear";
  const outcome = OUTCOME[said];
  // Only a purchase the outcome rule does not exclude is a result; everything else is stored with its reason.
  const kind: GoalKind = said === "purchase" && (!outcome || isExcludedOutcome(outcome)) ? "unclear" : said;
  return kind === "purchase" ? { counted: true, kind, reason: "" } : { counted: false, kind, reason: NOT_COUNTED[kind] };
}

const isYmd = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const whole = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? Math.floor(x) : null);

export interface GoalDayContext {
  /** The read operation and account the item came from. */
  source: string;
  accountId: string;
  /** The evidence class of this environment, used where no delivered action sets one. */
  defaultClass: string;
  now: Date;
  /** The delivered action a work order's day is credited to (attribution only), as for a visit. */
  actionFor(campaignId: string, day: Date): Promise<{ id: string; evidence_class: string; credited: boolean } | null>;
}

/**
 * Store one goal-day item (kind "goal_day") a visits read returned. A later reading of the same day replaces the
 * figures. Returns 1 when a row was written, 0 when the item is not a well-formed goal day (nothing is guessed).
 */
export async function recordGoalDay(c: pg.PoolClient, item: DiscoveryItem, x: GoalDayContext): Promise<number> {
  const m = (item.meta ?? {}) as Record<string, unknown>;
  const scope = m.scope === "site" || m.scope === "overvoid" || m.scope === "work" ? m.scope : null;
  const goal = typeof m.goal === "string" && /^(\d{1,9}|ecommerceOrder)$/.test(m.goal) ? m.goal : null;
  const conversions = whole(m.conversions);
  const visitsConverted = whole(m.visitsConverted);
  const revenue = typeof m.revenue === "number" && Number.isFinite(m.revenue) ? m.revenue : null;
  const campaignId = scope === "work" && typeof m.campaignId === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(m.campaignId) ? m.campaignId : "";
  if (!scope || !goal || !isYmd(m.day) || conversions === null || visitsConverted === null || revenue === null || (scope === "work" && !campaignId)) return 0;
  const ecommerce = goal === "ecommerceOrder";
  const goalName = (ecommerce ? "Ecommerce orders" : String(m.goalName ?? "")).slice(0, 200) || `Goal ${goal}`;
  const verdict = classifyGoal({ name: goalName, ecommerce });
  const found = scope === "work" ? await x.actionFor(campaignId, new Date(`${m.day}T00:00:00.000Z`)) : null;
  const action = found?.credited ? found : null;
  await c.query(
    `insert into ov.goal_days (source, account_id, day, calendar, scope, campaign_id, goal, goal_name, ecommerce, conversions, visits_converted, revenue, currency, counted, reason, rule_version, action_id, evidence_class, read_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
     on conflict (source, account_id, day, scope, campaign_id, goal) do update set calendar = excluded.calendar, goal_name = excluded.goal_name, ecommerce = excluded.ecommerce, conversions = excluded.conversions,
       visits_converted = excluded.visits_converted, revenue = excluded.revenue, currency = excluded.currency, counted = excluded.counted, reason = excluded.reason, rule_version = excluded.rule_version,
       action_id = excluded.action_id, evidence_class = excluded.evidence_class, read_at = excluded.read_at`,
    [x.source, x.accountId, m.day, typeof m.reportingTimeZone === "string" ? m.reportingTimeZone : null, scope, campaignId, goal, goalName, ecommerce, conversions, visitsConverted, revenue, typeof m.currency === "string" && /^[A-Z]{3}$/.test(m.currency) ? m.currency : null, verdict.counted, verdict.reason, GOAL_RULE_VERSION, action?.id ?? null, found?.evidence_class ?? x.defaultClass, x.now],
  );
  return 1;
}
