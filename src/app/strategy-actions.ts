"use server";
/** The Strategy page's form action: tell the marketing lead what to change. */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { currentSession } from "../web/current";
import { runtime } from "../runtime/wiring";
import { AuthRequired, Forbidden, StepUpRequired } from "../web/session";
import { InvalidInput } from "../web/dashboard/write";
import { tellOvervoid } from "../web/dashboard/strategy-write";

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

export async function tellOvervoidAction(form: FormData) {
  return run(form, "/strategy", async ({ db, s }) => {
    await tellOvervoid(db, s, { text: str(form, "text") });
    return {
      notice: "Recorded. The marketing lead starts on it within a few minutes.",
      anchor: "tell",
    };
  });
}
