/**
 * What needs a person, once, for the navigation count, Overview and Needs attention: decisions, purchase proposals
 * without their values, problems, and the setup that holds back publishing or measurement.
 */
import type pg from "pg";
import { decisionsWaiting, exceptions, proposalsNeedingValues, status } from "../../web/dashboard/read";
import type { WebSession } from "../../web/session";
import { trackingOn } from "../../web/dashboard/overview";
import { publishingAccounts, type IntegrationView } from "../../web/dashboard/integrations";
import type { IconName } from "./icons";

export interface Need {
  id: string;
  icon: IconName;
  tone: "brand" | "warn" | "bad";
  title: string;
  text: string;
  link: { href: string; label: string };
}

export async function attention(c: pg.PoolClient, s: WebSession, now: Date, views: IntegrationView[]) {
  const decisions = await decisionsWaiting(c, s);
  const proposals = await proposalsNeedingValues(c);
  const problems = await exceptions(c);
  const incidents = (await status(c, now)).openIncidents;
  const setup: Need[] = [];
  const accounts = publishingAccounts(views);
  if (!accounts.allowed) {
    const half = views.find((v) => ["social", "email", "outreach"].includes(v.spec.group) && ["connected", "awaiting_authorization", "setup_required"].includes(v.status));
    setup.push(
      half
        ? { id: "publishing", icon: "plug", tone: "brand", title: "Publishing is off", text: `${half.spec.title}: ${half.summary}`, link: { href: half.next?.href ?? `/accounts/${half.spec.id}`, label: half.next?.label ?? "Continue setup" } }
        : { id: "publishing", icon: "plug", tone: "brand", title: "Publishing is off", text: "Choose which account Overvoid can post from.", link: { href: "/accounts?show=publishing", label: "Connect an account" } },
    );
  }
  if (!(await trackingOn(c))) setup.push({ id: "tracking", icon: "bars", tone: "brand", title: "Traffic is untracked", text: "Connect analytics to see which work brings visitors to Legiit.", link: { href: "/accounts?show=tracking", label: "Set up tracking" } });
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
export const problemNeed = (e: { id: string; summary: string; smallestFix: string | null }): Need => ({ id: `problem-${e.id}`, icon: "alert", tone: "warn", title: e.summary, text: e.smallestFix ?? "", link: { href: `/attention?view=problems#problem-${e.id}`, label: "See the fix" } });
