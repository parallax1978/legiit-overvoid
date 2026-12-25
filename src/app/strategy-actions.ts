"use server";
/**
 * Form actions of the Strategy screens: the owner asks for a fresh strategy, and a reviewer or the owner approves or
 * declines a campaign. Each resolves the signed-in person, calls the checked function (src/web/dashboard/strategy-write)
 * and returns to the page with a short notice, as the other dashboard actions do (src/app/actions.ts).
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { currentSession } from "../web/current";
import { runtime } from "../runtime/wiring";
import { AuthRequired, Forbidden, StepUpRequired } from "../web/session";
import { InvalidInput } from "../web/dashboard/write";
import { decideCampaign, refreshStrategy } from "../web/dashboard/strategy-write";

type Done = { notice: string; anchor?: string };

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
  back(path, { notice: done.notice }, done.anchor);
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

export async function decideCampaignAction(form: FormData) {
  const key = str(form, "key");
  return run(form, /^[a-z0-9][a-z0-9_-]{0,79}$/.test(key) ? `/strategy/${key}` : "/strategy", async ({ db, now, s }) => {
    const r = await decideCampaign(db, s, { key, verdict: str(form, "verdict"), note: str(form, "note") || undefined }, now);
    return {
      notice: r.state === "approved" ? "Campaign approved. Nothing was published. Overvoid can now prepare its pieces for publishing where an account allows it, and each piece still needs every approval that applies." : "Campaign declined. Nothing more is written for it and none of its pieces is sent. Drafts already written are kept on record.",
      anchor: "decision",
    };
  });
}
