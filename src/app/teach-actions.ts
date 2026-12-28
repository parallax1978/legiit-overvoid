"use server";
/**
 * Form actions for teaching Overvoid: answering a private draft, keeping a piece as an example, and adding or
 * switching off a standing preference. Each resolves the signed-in person, calls the checked function and returns to
 * the page with a short notice. None of them sends anything.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { currentSession } from "../web/current";
import { runtime } from "../runtime/wiring";
import { AuthRequired, Forbidden, StepUpRequired } from "../web/session";
import { chooseOpportunity, InvalidInput } from "../web/dashboard/write";
import * as teach from "../web/dashboard/teach-write";

type Done = { notice: string; anchor?: string };

function back(path: string, q: Record<string, string>, anchor?: string): never {
  const u = new URL(path, "http://x");
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  redirect(`${u.pathname}${u.search}${anchor ? `#${anchor}` : ""}`);
}

/** Only a place inside this app, and only the view parts of its address: never a notice someone else wrote. */
function safePath(p: string): string {
  if (!p.startsWith("/") || p.startsWith("//") || p.includes("\\")) return "/";
  const u = new URL(p, "http://x");
  if (u.origin !== "http://x") return "/";
  u.searchParams.delete("notice");
  u.searchParams.delete("error");
  return `${u.pathname}${u.search}`;
}

/**
 * `home` is the screen that holds the form, for a request that names no other place to return to; `denied` says in
 * plain words who may do this, for a person whose role does not allow it.
 */
async function run(form: FormData, home: string, denied: string, fn: (ctx: { db: Awaited<ReturnType<typeof runtime>>["db"]; now: Date; s: Awaited<ReturnType<typeof currentSession>> }) => Promise<Done>): Promise<never> {
  const path = safePath(form.has("returnTo") ? String(form.get("returnTo")) : home);
  let done: Done;
  try {
    const deps = await runtime();
    done = await fn({ db: deps.db, now: deps.clock.now(), s: await currentSession() });
  } catch (e) {
    if (e instanceof AuthRequired) redirect("/sign-in");
    if (e instanceof StepUpRequired) redirect(`/auth/mfa?next=${encodeURIComponent(path)}`);
    if (e instanceof Forbidden) back(path, { error: denied });
    if (e instanceof InvalidInput) back(path, { error: e.message });
    throw e;
  }
  revalidatePath("/", "layout");
  back(path, { notice: done.notice }, done.anchor);
}

/** A field as typed, with the line endings a browser sends turned back into plain ones. */
const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" ? v.replace(/\r\n/g, "\n").trim() : "";
};
const pieceOf = (f: FormData) => (/^[0-9a-f-]{36}$/i.test(str(f, "workOrderId")) ? `/work/${str(f, "workOrderId")}` : "/content");

const ASKED: Record<string, string> = {
  approve: "Asked for: Overvoid is recording that you like this draft as written. Nothing is sent.",
  reject: "Asked for: this draft is being set aside. Nothing is sent.",
  rewrite: "Asked for: Overvoid is preparing a rewrite. It appears here as a new version.",
  angle: "Asked for: Overvoid is preparing another angle. It appears here as a new version.",
  edit: "Asked for: your wording is being checked for facts, policy and the seller rule. It appears here as a new version.",
};
const KEPT: Record<string, string> = { example_good: "an example of good work", example_bad: "an example of what to avoid" };
const REVIEWERS = "Only a reviewer or the owner can answer a draft.";
const TEACHERS = "Only the owner, or a person who may write shared instructions, can keep examples and preferences.";

/** An answer to a private draft: liked as written, rejected, to be rewritten, another angle, or the person's own wording. */
export async function reworkAction(form: FormData) {
  return run(form, pieceOf(form), str(form, "saveAs") ? `${REVIEWERS} ${TEACHERS}` : REVIEWERS, async ({ db, now, s }) => {
    const kind = str(form, "kind");
    const saveAs = str(form, "saveAs");
    const r = await teach.requestRework(db, s, { workOrderId: str(form, "workOrderId"), kind, note: str(form, "note"), ...(kind === "edit" ? { title: str(form, "title") || undefined, text: str(form, "text") } : {}), ...(saveAs ? { saveAs } : {}) }, now);
    if (!r.queued) return { notice: "That was already asked for. Overvoid is working on it.", anchor: "verdict" };
    return { notice: `${ASKED[kind] ?? "Asked for."}${r.example && KEPT[saveAs] ? ` It is also kept as ${KEPT[saveAs]}.` : ""}`, anchor: "verdict" };
  });
}

/** Go after something Overvoid found, or drop it (D-120). */
export async function opportunityAction(form: FormData) {
  return run(form, "/opportunities", "Only a reviewer or the owner can choose what Overvoid goes after.", async ({ db, now, s }) => {
    const did = await chooseOpportunity(db, s, { id: str(form, "id"), choice: str(form, "choice") }, now);
    return { notice: did === "go" ? "On it. Overvoid starts within about five minutes. What it writes shows up under Needs attention or Content." : "Dropped. Overvoid will not work on that one." };
  });
}

/** A yes or no to an email draft from Needs attention (D-119). Neither sends anything, and a no needs no reason. */
export async function emailAnswerAction(form: FormData) {
  return run(form, "/attention", REVIEWERS, async ({ db, now, s }) => {
    const yes = str(form, "kind") === "approve";
    await teach.requestRework(db, s, { workOrderId: str(form, "workOrderId"), kind: yes ? "approve" : "reject", note: str(form, "note") || (yes ? "" : "Rejected without a reason") }, now);
    return { notice: yes ? "Approved. Nothing was sent: the email stays under Content for you to send." : "Rejected. The email is set aside and nothing was sent.", anchor: "emails" };
  });
}

/** A person posted the answer Overvoid wrote for somebody asking on X, or leaves that person alone (D-121). */
export async function askingAction(form: FormData) {
  return run(form, "/attention", REVIEWERS, async ({ db, now, s }) => {
    const posted = str(form, "kind") === "posted";
    await teach.requestRework(db, s, { workOrderId: str(form, "workOrderId"), kind: posted ? "approve" : "reject", note: posted ? "Posted on X by a person" : "Skipped" }, now);
    return { notice: posted ? "Noted as posted." : "Skipped.", anchor: "asking" };
  });
}

/** A person's own wording for a new post or article that waits for approval (D-104). Nothing is sent. */
export async function rewordAction(form: FormData) {
  return run(form, "/attention", "Only a reviewer or the owner can change the wording of a piece that waits for approval.", async ({ db, now, s }) => {
    const r = await teach.requestRework(db, s, { workOrderId: str(form, "workOrderId"), kind: "edit", note: str(form, "note"), title: str(form, "title") || undefined, text: str(form, "text") }, now);
    return { notice: r.queued ? "Saved. Your wording is being checked. It takes the earlier text's place here in a few minutes. Nothing goes out until it is approved." : "That was already asked for. Overvoid is checking it.", anchor: str(form, "anchor") || undefined };
  });
}

/** Keep this piece as an example of good work, or of what to avoid. */
export async function exampleAction(form: FormData) {
  return run(form, pieceOf(form), TEACHERS, async ({ db, s }) => {
    const kind = str(form, "kind");
    const r = await teach.saveExample(db, s, { workOrderId: str(form, "workOrderId"), kind });
    const what = KEPT[kind] ?? "an example";
    return { notice: r.added ? `Saved as ${what}. Overvoid reads it the next time it writes.` : `This piece is already saved as ${what}.`, anchor: "examples" };
  });
}

/** Add a standing preference, or switch a preference or an example off or back on. */
export async function preferenceAction(form: FormData) {
  return run(form, "/learning?view=taught", TEACHERS, async ({ db, s }) => {
    if (str(form, "id")) {
      const on = str(form, "active") === "true";
      const r = await teach.setTaughtActive(db, s, str(form, "id"), on);
      const what = r.kind === "preference" ? "Preference" : "Example";
      return { notice: on ? `${what} switched back on. Overvoid reads it again.` : `${what} switched off. It is kept in the history and no longer read.` };
    }
    const r = await teach.addPreference(db, s, { text: str(form, "text") });
    return { notice: r.added ? "Preference added. Overvoid reads it the next time it writes." : "That preference is already in use.", anchor: "preferences" };
  });
}
