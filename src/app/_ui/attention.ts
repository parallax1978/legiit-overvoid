/**
 * What needs a person, once, for the navigation count, Overview and Needs attention: decisions, purchase proposals
 * without their values, problems, and the setup that holds back publishing or measurement.
 *
 * Setup is recommended by what it would let go ahead, never by its place in a list: each recommendation is an
 * integration that prepared work is waiting for (src/web/dashboard/blockers.ts), ordered by the value of that work,
 * and says how many pieces wait for it. An integration nothing waits for is not recommended. Bluesky and Meta's
 * networks are never recommended (NEVER_RECOMMENDED there).
 */
import type pg from "pg";
import { decisionsWaiting, exceptions, proposalsNeedingValues, status } from "../../web/dashboard/read";
import type { WebSession } from "../../web/session";
import { trackingOn } from "../../web/dashboard/overview";
import { blockers, integrationRanking, type Blockers, type IntegrationUnlock, type BlockerGroup } from "../../web/dashboard/blockers";
import { publishingAccounts, type IntegrationView } from "../../web/dashboard/integrations";
import { CREDIT_REFUSED_FIX, creditRefusal, MODEL_WAIT_FIX, modelWaitOf, modelWaits } from "../../web/dashboard/work-blockers";
import type { IconName } from "./icons";

export interface Need {
  id: string;
  icon: IconName;
  tone: "brand" | "warn" | "bad";
  title: string;
  text: string;
  link: { href: string; label: string };
}

const UNLOCK_ICON: Record<string, IconName> = { developer: "code", permission: "key", connection: "plug", provider: "clock" };

/** One recommendation per integration that prepared work waits for, the most valuable first. */
export function setupNeeds(ranking: IntegrationUnlock[]): Need[] {
  return ranking.map((u) => ({
    id: `unlock-${u.integration}`,
    icon: UNLOCK_ICON[u.kind] ?? "plug",
    tone: "brand" as const,
    title: u.headline,
    text: u.text,
    link: { href: u.action.href, label: u.action.label },
  }));
}

/** `known` is the blockers model when the caller has already read it, so one page reads it once. */
export async function attention(c: pg.PoolClient, s: WebSession, now: Date, views: IntegrationView[], known?: Blockers) {
  const decisions = await decisionsWaiting(c, s);
  const proposals = await proposalsNeedingValues(c);
  // A record that work waits for a tested model was written before the reason could be known. While the reason is
  // known (credit ran short, the models are being tested, the test ended in its own problem), the record says that.
  const waits = await modelWaits(c);
  const problems = (await exceptions(c)).map((e) => {
    // A wait the provider itself puts down to credit is part of the credit blocker, which names it among what waits.
    if (creditRefusal(e)) return { ...e, smallestFix: CREDIT_REFUSED_FIX.text, link: CREDIT_REFUSED_FIX.link, told: "credit" as const };
    const told = modelWaitOf(e, waits);
    return told ? { ...e, smallestFix: MODEL_WAIT_FIX[told].text, link: MODEL_WAIT_FIX[told].link, told } : { ...e, told };
  });
  const incidents = (await status(c, now)).openIncidents;
  const b = known ?? (await blockers(c, now, views));
  const setup: Need[] = setupNeeds(integrationRanking(b));
  // Nothing may publish or send, and nothing prepared waits for an account: say so without picking one to recommend.
  if (!setup.length && !publishingAccounts(views).allowed) {
    setup.push({
      id: "publishing", icon: "plug", tone: "brand", title: "Nothing may publish or send yet",
      text: "No account has been allowed to. No prepared piece is waiting for one right now, so there is no account to recommend first.",
      link: { href: "/accounts?show=publishing", label: "See the accounts" },
    });
  }
  // Matomo is Legiit's own analytics and the source Overvoid counts from once it is connected: asked for by name,
  // whether or not another source is already read. A refused token has its own item under problems.
  const matomo = views.find((v) => v.spec.id === "matomo");
  const tracked = await trackingOn(c);
  if (matomo && (matomo.status === "not_connected" || matomo.status === "setup_required")) {
    setup.push({
      id: "matomo", icon: "bars", tone: "brand", title: "Connect Legiit's Matomo",
      text: `${tracked ? "" : "Traffic is untracked. "}Overvoid then reads visits, orders and revenue from the analytics Legiit already runs, and tells its own visits from the rest. It needs the site ID and a view-only token.`,
      link: { href: "/accounts/matomo", label: "Connect Matomo" },
    });
  } else if (!tracked) {
    setup.push({ id: "tracking", icon: "bars", tone: "brand", title: "Traffic is untracked", text: "Connect analytics to see which work brings visitors to Legiit.", link: { href: "/accounts?show=tracking", label: "Set up tracking" } });
  }
  return { decisions, proposals, problems, incidents, setup };
}

const INCIDENT: Record<string, { title: string; text: string }> = {
  pulse_missing: { title: "The scheduler has stopped", text: "Overvoid is not starting new work. It is trying to recover by itself." },
  starvation: { title: "Work is ready but nothing is going out", text: "Something in between is stuck." },
  monitor_stale: { title: "The independent monitor has stopped", text: "Overvoid still works, but nothing would warn you if it stopped." },
};
export function incidentNeed(i: { id: string; kind: string; scope: string }): Need {
  const k = INCIDENT[i.kind] ?? { title: i.kind.replace(/_/g, " ").replace(/^./, (x) => x.toUpperCase()), text: i.scope && i.scope !== "*" ? `It affects ${i.scope.replace(/_/g, " ")}.` : "Overvoid is trying to recover by itself." };
  return { id: `incident-${i.id}`, icon: "alert", tone: "bad", ...k, link: { href: "/settings/diagnostics", label: "See what happened" } };
}
export const problemNeed = (e: { id: string; summary: string; smallestFix: string | null }): Need => ({ id: `problem-${e.id}`, icon: "alert", tone: "warn", title: e.summary, text: e.smallestFix ?? "", link: { href: `/attention?view=problems#e-${e.id}`, label: "See the fix" } });

/**
 * Problems that an assignment for staff carries in full, by the assignment's key (src/engine/pipeline/team-tasks.ts):
 * the pages that stopped working are the developers' to fix, and their assignment lists each one. While that
 * assignment is to be done, the problem is the team's on the Overview, not asked of the reader as well.
 */
export const STAFF_TASK_OF: Readonly<Record<string, string>> = { destinations_failing: "ticket:destination_failing" };
export function carriedByStaff(e: { kind: string }, tasks: ReadonlyArray<{ key: string; department: string; state: string }>): boolean {
  const key = STAFF_TASK_OF[e.kind];
  return key !== undefined && tasks.some((t) => t.key === key && t.department !== "owner" && (t.state === "open" || t.state === "assigned"));
}

/** Problems that a work blocker already explains in full (work-blockers.ts): shown once, as that blocker. */
export const TOLD_AS_BLOCKER: ReadonlySet<string> = new Set(["model_gate_needs_credit"]);
/** A whole kind of work that waits, as one line that opens to its seven parts. */
export const workNeed = (g: BlockerGroup): Need => ({
  id: `work-${g.key}`, icon: "wallet", tone: "warn", title: g.title,
  text: "Only you add credit at the provider. Overvoid then continues by itself, where it stopped.",
  link: { href: `/team/blockers?open=${encodeURIComponent(g.key)}`, label: "Why, and what to do" },
});
