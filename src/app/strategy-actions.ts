"use server";
/**
 * Form actions of the Strategy screens (D-103): the owner approves, rejects or rewords a plan, leaves a campaign out,
 * and tells Overvoid what to change; a reviewer or the owner runs a campaign or leaves it out. Each resolves the
 * signed-in person, calls the checked function (src/web/dashboard/strategy-write) and returns to the page with a
 * short notice, as the other dashboard actions do (src/app/actions.ts).
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { currentSession } from "../web/current";
import { runtime } from "../runtime/wiring";
import { AuthRequired, Forbidden, StepUpRequired } from "../web/session";
import { InvalidInput } from "../web/dashboard/write";
import { decideCampaign, decidePlan, editPlan, leaveCampaignOut, pickCampaign, refreshStrategy, tellOvervoid } from "../web/dashboard/strategy-write";

type Done = { notice: string; anchor?: string; to?: string };

function back(path: string, q: Record<string, string>, anchor?: string): never {
  const u = new URL(path, "http://x");
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  redirect(`${u.pathname}${u.search}${anchor ? `#${anchor}` : ""}`);
}

/** Only a place inside this app, and only the view parts of its address: never a notice someone else wrote. */
function safePath(p: string): string {
  if (!p.startsWith("/") || p.startsWith("//") || p.includes("\\")) return "/strategy";
  const u = new URL(p, "http://x");
  if (u.origin !== "http://x") return "/strategy";
  u.searchParams.delete("notice");
  u.searchParams.delete("error");
  return `${u.pathname}${u.search}`;
}

async function run(form: FormData, home: string, fn: (ctx: { db: Awaited<ReturnType<typeof runtime>>["db"]; now: Date; s: Awaited<ReturnType<typeof currentSession>> }) => Promise<Done>): Promise<never> {
  const path = safePath(form.has("returnTo") ? String(form.get("returnTo")) : home);
  let done: Done;
  try {
    const deps = await runtime();
    done = await fn({ db: deps.db, now: deps.clock.now(), s: await currentSession() });
  } catch (e) {
    if (e instanceof AuthRequired) redirect("/sign-in");
    if (e instanceof StepUpRequired) redirect(`/auth/mfa?next=${encodeURIComponent(path)}`);
    if (e instanceof Forbidden || e instanceof InvalidInput) back(path, { error: e.message });
    throw e;
  }
  revalidatePath("/", "layout");
  back(done.to ? safePath(done.to) : path, { notice: done.notice }, done.anchor);
}

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" ? v.trim() : "";
};

export async function refreshStrategyAction(form: FormData) {
  return run(form, "/strategy", async ({ db, now, s }) => {
    const r = await refreshStrategy(db, s, {}, now);
    return { notice: r.queued ? "Asked for. Overvoid will write a fresh strategy from the current records. This page shows it when it is ready." : "Already asked for a moment ago. Overvoid is on it." };
  });
}

/** Run a campaign or leave it out, from the Strategy page, the campaign's own page or Needs attention. */
export async function pickCampaignAction(form: FormData) {
  return run(form, "/attention", async ({ db, now, s }) => {
    const r = await pickCampaign(db, s, { key: str(form, "key") }, now);
    return { notice: `${r.title} is this week's campaign. Its pieces are written from now on and appear under Content.` };
  });
}

export async function decideCampaignAction(form: FormData) {
  const key = str(form, "key");
  return run(form, "/strategy", async ({ db, now, s }) => {
    const r = await decideCampaign(db, s, { key, verdict: str(form, "verdict"), note: str(form, "note") || undefined }, now);
    return {
      notice:
        r.state === "approved"
          ? "This campaign runs now. Nothing was published: each piece still waits for every approval that applies."
          : r.state === "proposed"
            ? "This campaign will run as soon as its pieces are written. Nothing is published by this."
            : "This campaign is left out. What had not gone out for it is set aside.",
      anchor: `campaign-${key}`,
    };
  });
}

/** The owner approves or rejects a plan. */
export async function decidePlanAction(form: FormData) {
  return run(form, "/strategy", async ({ db, now, s }) => {
    const r = await decidePlan(db, s, { version: str(form, "version"), verdict: str(form, "verdict"), note: str(form, "note") || undefined }, now);
    const also = r.campaigns ? ` ${r.campaigns === 1 ? "One campaign" : `${r.campaigns} campaigns`} ${r.state === "approved" ? (r.campaigns === 1 ? "was approved with it." : "were approved with it.") : r.campaigns === 1 ? "was left out with it." : "were left out with it."}` : "";
    return { notice: r.state === "approved" ? `Plan approved. Overvoid works from it now.${also} Nothing was published.` : `Plan rejected. Nothing is rewritten by itself.${also}`, anchor: "plan" };
  });
}

/** The owner leaves out a campaign a plan proposes, or puts it back. */
export async function leaveOutAction(form: FormData) {
  const key = str(form, "key");
  return run(form, "/strategy", async ({ db, now, s }) => {
    const r = await leaveCampaignOut(db, s, { version: str(form, "version"), key, out: str(form, "out") === "true" }, now);
    return { notice: r.out ? "Left out. No campaign is prepared for it." : r.starts ? "Put back. Overvoid is preparing it now." : "Put back. It is prepared when you approve the plan.", anchor: `campaign-${key}` };
  });
}

/** The owner's own changes to a plan's wording. Fields are sent as "f:<part>". */
export async function editPlanAction(form: FormData) {
  return run(form, "/strategy", async ({ db, now, s }) => {
    const fields: Record<string, string> = {};
    for (const [k, v] of form.entries()) if (k.startsWith("f:") && typeof v === "string") fields[k.slice(2)] = v;
    const r = await editPlan(db, s, { version: str(form, "version"), fields }, now);
    return { notice: `Saved. ${r.changed.length === 1 ? "One part" : `${r.changed.length} parts`} of the plan changed. No AI credit was used.`, anchor: "plan", to: `/strategy?v=${r.version}` };
  });
}

/** Tell Overvoid what to change: recorded, and for the owner a rewritten plan is asked for now. */
export async function tellOvervoidAction(form: FormData) {
  return run(form, "/strategy", async ({ db, now, s }) => {
    const r = await tellOvervoid(db, s, { text: str(form, "text") }, now);
    return {
      notice: !r.asked
        ? "Recorded. Overvoid follows it the next time the plan is written."
        : r.queued
          ? "Recorded. Overvoid is rewriting the plan now. It shows here when it is ready, and it waits for your approval."
          : "Recorded. A rewrite was already asked for a moment ago; Overvoid is on it.",
      anchor: "tell",
    };
  });
}
