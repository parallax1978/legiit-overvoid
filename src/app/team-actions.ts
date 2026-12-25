"use server";
/**
 * Form actions of the Team tasks screen. Each resolves the signed-in person, calls the checked writer and returns to
 * the screen with a short notice, the same way the other dashboard actions do (src/app/actions.ts).
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { currentSession } from "../web/current";
import { runtime } from "../runtime/wiring";
import { AuthRequired, Forbidden } from "../web/session";
import { InvalidInput } from "../web/dashboard/write";
import * as t from "../web/dashboard/team-write";

type Done = { notice: string; anchor?: string; path?: string };

/** Only a place inside this app, and only the view parts of its address: never a notice someone else wrote. */
function safePath(p: string): string {
  if (!p.startsWith("/") || p.startsWith("//") || p.includes("\\")) return "/team";
  const u = new URL(p, "http://x");
  if (u.origin !== "http://x") return "/team";
  u.searchParams.delete("notice");
  u.searchParams.delete("error");
  return `${u.pathname}${u.search}`;
}

function back(path: string, q: Record<string, string>, anchor?: string): never {
  const u = new URL(path, "http://x");
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  redirect(`${u.pathname}${u.search}${anchor ? `#${anchor}` : ""}`);
}

async function run(form: FormData, fn: (ctx: { db: Awaited<ReturnType<typeof runtime>>["db"]; now: Date; s: Awaited<ReturnType<typeof currentSession>> }) => Promise<Done>): Promise<never> {
  const path = safePath(form.has("returnTo") ? String(form.get("returnTo")) : "/team");
  let done: Done;
  try {
    const deps = await runtime();
    done = await fn({ db: deps.db, now: deps.clock.now(), s: await currentSession() });
  } catch (e) {
    if (e instanceof AuthRequired) redirect("/sign-in");
    if (e instanceof Forbidden) back(path, { error: "Your role can read team tasks but cannot change them. A reviewer, an operator or the owner can." });
    if (e instanceof InvalidInput) back(path, { error: e.message.replace(/^./, (ch) => ch.toUpperCase()) });
    throw e;
  }
  revalidatePath("/", "layout");
  back(done.path ?? path, { notice: done.notice }, done.anchor);
}

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" ? v.trim() : "";
};

export async function assignTaskAction(form: FormData) {
  return run(form, async ({ db, now, s }) => {
    const r = await t.assignTask(db, s, { taskId: str(form, "taskId"), assignee: str(form, "assignee") }, now);
    return { notice: r.assignee ? `Handed to ${r.assignee}. Overvoid has not told them: send them the assignment yourself.` : "Taken back. Nobody has this task now.", anchor: `task-${str(form, "taskId")}` };
  });
}

export async function completeTaskAction(form: FormData) {
  return run(form, async ({ db, now, s }) => {
    await t.completeTask(db, s, { taskId: str(form, "taskId") }, now);
    return { notice: "Marked done. Where Overvoid can check it, it does so within the hour and says what it found.", path: "/team?show=finished", anchor: `task-${str(form, "taskId")}` };
  });
}

export async function dismissTaskAction(form: FormData) {
  return run(form, async ({ db, now, s }) => {
    await t.dismissTask(db, s, { taskId: str(form, "taskId") }, now);
    return { notice: "Dismissed. Overvoid will not ask for this again.", path: "/team?show=finished", anchor: `task-${str(form, "taskId")}` };
  });
}

export async function reopenTaskAction(form: FormData) {
  return run(form, async ({ db, now, s }) => {
    await t.reopenTask(db, s, { taskId: str(form, "taskId") }, now);
    return { notice: "Back on the list.", path: "/team", anchor: `task-${str(form, "taskId")}` };
  });
}
