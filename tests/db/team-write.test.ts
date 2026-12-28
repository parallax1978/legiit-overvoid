// What a person can do with a team task from the dashboard: hand it to someone, mark it done, dismiss it, reopen it.
// Every writer refuses a missing session and a viewer; the database refuses the same, and never lets the dashboard
// change what a task says. The reader groups tasks by who should do them and words where each one stands.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { freshDb, type TestDb } from "../support/db";
import { bootstrap } from "../../src/db/bootstrap";
import { TEST_HOST } from "../support/harness";
import { AuthRequired, Forbidden, resolveSession, webTx, type WebSession } from "../../src/web/session";
import { InvalidInput } from "../../src/web/dashboard/write";
import * as write from "../../src/web/dashboard/team-write";
import { DEPARTMENT_NAMES, isToDo, slackText, taskForBlocker, taskHref, taskStatus, teamSummary, teamTasks, assignableNames, type TeamTask } from "../../src/web/dashboard/team";
import { syncTeamTasks } from "../../src/engine/pipeline/team-tasks";
import { seedAccount, seedBlogImprovement, seedOpportunity, seedPageReading, seedTicket } from "../support/briefing-seed";

const NOW = new Date("2027-01-04T12:00:00Z");
const later = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);
let t: TestDb;
const S: Record<string, WebSession> = {};
const sync = (at: Date) => t.db.tx("ov_app", (c) => syncTeamTasks(c, at, { env: {}, evidenceClass: "simulated" }));
const tasks = (s: WebSession = S.owner!) => webTx(t.db, s, (c) => teamTasks(c));
const byKey = async (key: string) => (await tasks()).find((x) => x.key === key)!;
const row = async (id: string) => (await t.su.query(`select state, assignee, assignee_user, completed_by, completed_at, title, body from ov.team_tasks where id = $1`, [id])).rows[0];
const audits = async (id: string) => (await t.su.query(`select action, actor, detail from ov.audit_log where subject = $1 order by at, id`, [id])).rows;

beforeAll(async () => {
  t = await freshDb();
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env: "test", projectRef: t.name, host: TEST_HOST, now: NOW });
  } finally {
    c.release();
  }
  await seedAccount(t.su, { id: "x-legiit", channel: "x", provider: "x", signIn: "x", name: "@legiit", operations: ["x.search.recent"] });
  const people: Array<[string, string, string[]]> = [["reviewer", "Riley Reviewer", ["reviewer"]], ["operator", "Sam Operator", ["operator"]], ["editor", "Eli Editor", ["instruction_editor"]], ["approver", "Avery Approver", ["purchase_approver"]], ["viewer", "Val Viewer", ["viewer"]]];
  for (const [k, name, roles] of people) {
    const id = (await t.su.query(`insert into ov.users (email, display_name, is_owner) values ($1, $2, false) returning id`, [`${k}@example.test`, name])).rows[0].id;
    for (const r of roles) await t.su.query(`insert into ov.user_roles (user_id, role) values ($1, $2)`, [id, r]);
  }
  for (const k of ["owner", ...people.map((p) => p[0])]) S[k] = (await resolveSession(t.db, { authUserId: k, email: `${k}@example.test`, aal: "aal1" }))!;
  for (const [slug, impressions] of [["local-seo-guide", 4200], ["etsy-seo-tools", 3100]] as const) await seedBlogImprovement(t.su, { slug, title: slug.replace(/-/g, " "), reasons: ["no_internal_links"], impressions, clicks: 10, position: 8, now: NOW });
  for (let i = 0; i < 3; i++) await seedOpportunity(t.su, { key: `post-${i}`, family: "09-organic-social", angle: `Buyers ask how to brief an SEO freelancer (${i})`, products: ["marketplace"], score: 0.6, now: NOW });
  for (let i = 0; i < 3; i++) {
    await seedPageReading(t.su, { url: `https://legiit.com/categories/og-${i}`, issues: ["relative_og_url"], at: later(-30) });
    await seedTicket(t.su, { kind: "relative_og_url", url: `https://legiit.com/categories/og-${i}`, detail: { quote: `relative_og_url: og:url is "/categories/og-${i}"` }, at: later(-29) });
  }
  await seedTicket(t.su, { kind: "seo_low_ctr", url: "https://legiit.com/categories/ctr-0", detail: { quote: "CTR 0.5% vs 3.1% expected; 900 impressions" }, at: later(-29) });
  await sync(NOW);
});
afterAll(async () => t?.drop());

describe("who may change a task", () => {
  const calls: Array<[string, (s: WebSession | null, id: string) => Promise<unknown>]> = [
    ["assignTask", (s, id) => write.assignTask(t.db, s, { taskId: id, assignee: "Jo" }, NOW)],
    ["completeTask", (s, id) => write.completeTask(t.db, s, { taskId: id }, NOW)],
    ["dismissTask", (s, id) => write.dismissTask(t.db, s, { taskId: id }, NOW)],
    ["reopenTask", (s, id) => write.reopenTask(t.db, s, { taskId: id }, NOW)],
  ];

  it("every writer refuses a missing session and a viewer, and changes nothing", async () => {
    // The list above covers every function the module exports.
    expect(Object.entries(write).filter(([, v]) => typeof v === "function").map(([k]) => k).sort()).toEqual(calls.map(([k]) => k).sort());
    const task = await byKey("ticket:relative_og_url");
    const before = await row(task.id);
    for (const [name, call] of calls) {
      await expect(call(null, task.id), name).rejects.toThrow(AuthRequired);
      await expect(call(S.viewer!, task.id), name).rejects.toThrow(Forbidden);
    }
    expect(await row(task.id)).toEqual(before);
    expect(await audits(task.id)).toEqual([]);
  });

  it("the database refuses a viewer as well, and never lets the dashboard change what a task says", async () => {
    const task = await byKey("ticket:relative_og_url");
    const as = (s: WebSession, sql: string) => webTx(t.db, s, (c) => c.query(sql, [task.id]));
    await expect(as(S.viewer!, `update ov.team_tasks set state = 'done' where id = $1`)).rejects.toThrow(/role .* required to change team_tasks/);
    await expect(as(S.operator!, `update ov.team_tasks set title = 'Something else' where id = $1`)).rejects.toThrow(/only who has a task and whether it is done can be changed from the dashboard/);
    await expect(as(S.owner!, `update ov.team_tasks set body = '{}' where id = $1`)).rejects.toThrow(/only who has a task and whether it is done/);
    await expect(as(S.owner!, `update ov.team_tasks set verification = '{"ok": true, "detail": "trust me"}' where id = $1`)).rejects.toThrow(/only who has a task and whether it is done/);
    // A viewer reads the tasks like everyone else.
    expect((await tasks(S.viewer!)).length).toBe((await tasks()).length);
  });

  it("each working role may take and finish a task; the owner may too", async () => {
    const task = await byKey("ticket:seo_low_ctr");
    for (const k of ["reviewer", "operator", "editor", "approver", "owner"]) {
      await write.assignTask(t.db, S[k]!, { taskId: task.id, assignee: `Person for ${k}` }, NOW);
      expect((await row(task.id)).assignee).toBe(`Person for ${k}`);
    }
    await write.assignTask(t.db, S.owner!, { taskId: task.id, assignee: "" }, NOW);
    expect(await row(task.id)).toMatchObject({ state: "open", assignee: null, assignee_user: null });
  });
});

describe("handing out, finishing, dismissing and reopening", () => {
  it("hands a task to a named person: free text, linked to a member when the name is one", async () => {
    const task = await byKey("ticket:relative_og_url");
    expect(await write.assignTask(t.db, S.operator!, { taskId: task.id, assignee: "  Dana from the agency " }, later(1))).toEqual({ title: task.title, state: "assigned", assignee: "Dana from the agency" });
    expect(await row(task.id)).toMatchObject({ state: "assigned", assignee: "Dana from the agency", assignee_user: null });
    await write.assignTask(t.db, S.operator!, { taskId: task.id, assignee: "sam operator" }, later(1));
    expect(await row(task.id)).toMatchObject({ state: "assigned", assignee: "sam operator", assignee_user: S.operator!.userId });
    expect((await byKey("ticket:relative_og_url")).assignee).toBe("sam operator");
    expect(taskStatus(await byKey("ticket:relative_og_url"))).toMatchObject({ label: "With sam operator", tone: "info" });
    await expect(write.assignTask(t.db, S.operator!, { taskId: task.id, assignee: "x".repeat(121) }, later(1))).rejects.toThrow(InvalidInput);
    await expect(write.assignTask(t.db, S.operator!, { taskId: "not-an-id", assignee: "Jo" }, later(1))).rejects.toThrow(InvalidInput);
    await expect(write.assignTask(t.db, S.operator!, { taskId: "00000000-0000-4000-8000-000000000000", assignee: "Jo" }, later(1))).rejects.toThrow(/no longer exists/);
    expect((await audits(task.id)).map((a) => a.action)).toEqual(["team_task.assign", "team_task.assign"]);
    // The names offered are the active members, and nothing else about them.
    expect(await webTx(t.db, S.viewer!, (c) => assignableNames(c))).toEqual(["Avery Approver", "Eli Editor", "Owner", "Riley Reviewer", "Sam Operator", "Val Viewer"]);
  });

  it("marks a task done, with who and when; Overvoid's check then says what it found", async () => {
    const task = await byKey("ticket:relative_og_url");
    await write.completeTask(t.db, S.reviewer!, { taskId: task.id }, later(2));
    expect(await row(task.id)).toMatchObject({ state: "done", completed_by: S.reviewer!.userId, assignee: "sam operator" });
    let now = await byKey("ticket:relative_og_url");
    expect(now).toMatchObject({ state: "done", completedBy: "Riley Reviewer", checkable: true, check: null });
    expect(taskStatus(now)).toEqual({ tone: "info", label: "Marked done, check to come", line: "Overvoid checks it by itself within the hour." });
    expect(isToDo(now)).toBe(false);
    expect(taskHref(now)).toBe(`/team?show=finished#task-${task.id}`);
    await expect(write.completeTask(t.db, S.reviewer!, { taskId: task.id }, later(2))).rejects.toThrow(/already marked done/);
    await expect(write.assignTask(t.db, S.reviewer!, { taskId: task.id, assignee: "Jo" }, later(2))).rejects.toThrow(/reopen it before handing it to someone/);
    // Overvoid has not opened the pages again yet.
    await sync(later(3));
    now = await byKey("ticket:relative_og_url");
    expect(taskStatus(now)).toMatchObject({ tone: "info", label: "Marked done, check to come", line: "Not checked yet. Overvoid has not opened these 3 pages again since the task was marked done." });
    // It opens them: one still shows the problem. The task is still for someone to do.
    for (const i of [0, 1]) await seedPageReading(t.su, { url: `https://legiit.com/categories/og-${i}`, issues: [], at: later(4) });
    await seedPageReading(t.su, { url: "https://legiit.com/categories/og-2", issues: ["relative_og_url"], at: later(4) });
    await sync(later(5));
    now = await byKey("ticket:relative_og_url");
    expect(taskStatus(now)).toEqual({ tone: "warn", label: "Marked done, not finished yet", line: "Not yet. 1 page still shows the problem after Overvoid opened it again, for example legiit.com/categories/og-2." });
    expect(isToDo(now)).toBe(true);
    expect(taskHref(now)).toBe(`/attention#task-${task.id}`);
  });

  it("reopens a task a person finished, keeps who had it, and checks it afresh when it is marked done again", async () => {
    const task = await byKey("ticket:relative_og_url");
    await write.reopenTask(t.db, S.operator!, { taskId: task.id }, later(6));
    expect(await row(task.id)).toMatchObject({ state: "assigned", assignee: "sam operator", completed_by: null, completed_at: null });
    expect(taskStatus(await byKey("ticket:relative_og_url"))).toMatchObject({ label: "With sam operator", line: null });
    await expect(write.reopenTask(t.db, S.operator!, { taskId: task.id }, later(6))).rejects.toThrow(/already open/);
    await write.completeTask(t.db, S.operator!, { taskId: task.id }, later(7));
    await sync(later(8));
    // The same page still shows it, and the answer carries the time of this check, not of the earlier one.
    const again = await byKey("ticket:relative_og_url");
    expect(again.check).toMatchObject({ ok: false, pending: true, at: later(8).toISOString() });
    await seedPageReading(t.su, { url: "https://legiit.com/categories/og-2", issues: [], at: later(9) });
    await sync(later(10));
    const done = await byKey("ticket:relative_og_url");
    expect(done.state).toBe("verified");
    expect(taskStatus(done)).toEqual({ tone: "good", label: "Checked by Overvoid", line: "Overvoid opened these pages again. None shows the problem any more." });
    await expect(write.reopenTask(t.db, S.owner!, { taskId: task.id }, later(11))).rejects.toThrow(/Overvoid has checked that this task is done/);
    await expect(write.dismissTask(t.db, S.owner!, { taskId: task.id }, later(11))).rejects.toThrow(/nothing to dismiss/);
  });

  it("dismisses a task so it is not asked for again, and reopens it on request", async () => {
    const task = await byKey("ticket:seo_low_ctr");
    await write.dismissTask(t.db, S.editor!, { taskId: task.id }, later(12));
    expect(await row(task.id)).toMatchObject({ state: "dismissed", completed_by: S.editor!.userId });
    expect(taskStatus(await byKey("ticket:seo_low_ctr"))).toEqual({ tone: "idle", label: "Dismissed", line: null });
    await expect(write.dismissTask(t.db, S.editor!, { taskId: task.id }, later(12))).rejects.toThrow(/already dismissed/);
    await expect(write.completeTask(t.db, S.editor!, { taskId: task.id }, later(12))).rejects.toThrow(/dismissed; reopen it first/);
    expect((await sync(later(13))).created).toBe(0);
    expect((await tasks()).filter((x) => x.key.startsWith("ticket:seo_low_ctr")).map((x) => x.state)).toEqual(["dismissed"]);
    await write.reopenTask(t.db, S.editor!, { taskId: task.id }, later(14));
    expect((await row(task.id)).state).toBe("open");
    // A task only a person can judge: done is where it ends.
    await write.completeTask(t.db, S.editor!, { taskId: task.id }, later(15));
    await sync(later(16));
    expect(taskStatus(await byKey("ticket:seo_low_ctr"))).toEqual({ tone: "good", label: "Marked done", line: "Only a person can tell whether this one is finished. Overvoid cannot check it by itself." });
    expect((await audits(task.id)).map((a) => a.action).slice(-3)).toEqual(["team_task.dismiss", "team_task.reopen", "team_task.done"]);
    expect((await audits(task.id)).at(-1)).toMatchObject({ actor: S.editor!.userId, detail: { key: "ticket:seo_low_ctr" } });
  });

  it("a task Overvoid withdrew cannot be reopened by hand", async () => {
    await t.su.query(`update ov.opportunities set state = 'expired' where family = '09-organic-social'`);
    await sync(later(17));
    const gone = await byKey("blocker:integration:x:x.posts.create");
    expect(taskStatus(gone)).toEqual({ tone: "idle", label: "Withdrawn by Overvoid", line: "Nothing waits for this any more, so Overvoid closed it." });
    await expect(write.reopenTask(t.db, S.owner!, { taskId: gone.id }, later(18))).rejects.toThrow(/Overvoid withdrew this task/);
  });
});

describe("what the screen reads", () => {
  let all: TeamTask[];
  beforeAll(async () => {
    all = await tasks();
  });

  it("groups by who should do it, a task that holds back prepared work first, then by its figure", async () => {
    const todo = all.filter(isToDo);
    const of = (d: string) => todo.filter((x) => x.department === d).map((x) => x.key.replace(/^brief:.*/, "brief"));
    expect(of("developer")).toEqual(["blocker:integration:blog"]);
    expect(of("writer")).toEqual(["brief", "brief"]);
    expect(todo.filter((x) => x.department === "writer").map((x) => x.value)).toEqual([4200, 3100]);
    const s = teamSummary(all);
    expect(s.byDepartment).toEqual([
      { department: "developer", heading: "For Legiit's developers", short: "developers", count: 1, unassigned: 1 },
      { department: "writer", heading: "For writers", short: "writers", count: 2, unassigned: 2 },
    ]);
    expect(s.toDo).toBe(3);
    expect(s.top.map((x) => x.department)).toEqual(["developer", "writer", "writer"]);
    expect(DEPARTMENT_NAMES.owner.heading).toBe("For you");
  });

  it("finds the task that carries a blocker's assignment", async () => {
    expect(taskForBlocker(all, "integration:blog")?.key).toBe("blocker:integration:blog");
    expect(taskForBlocker(all, "integration:x:x.posts.create")?.state).toBe("dismissed");
    expect(taskForBlocker(all, "integration:gmail:gmail.messages.send")).toBeNull();
    // A need that returned has a newer task: that one is the assignment.
    const older = { ...all.find((x) => x.key === "blocker:integration:blog")!, state: "verified" as const };
    const newer = { ...older, id: "n", key: "blocker:integration:blog#2", state: "open" as const };
    expect(taskForBlocker([older, newer], "integration:blog")?.key).toBe("blocker:integration:blog#2");
    expect(taskForBlocker([{ ...older, key: "blocker:integration:blogs" }], "integration:blog")).toBeNull();
  });

  it("writes the assignment as plain text for Slack: every part, complete addresses, no markup", async () => {
    const blog = all.find((x) => x.key === "blocker:integration:blog")!;
    const text = slackText(blog, "https://overvoid.example.test/");
    const lines = text.split("\n");
    expect(lines[0]).toBe("Build the blog publishing interface: 2 improvements to published articles wait for it");
    expect(lines[1]).toBe("For: Legiit's developers");
    for (const heading of ["The problem", "What Overvoid saw", "Why it matters", "What to do", "Links and files", "Expected outcome", "Done when", "What it unlocks"]) expect(lines, heading).toContain(heading);
    expect(text).toContain("1. Send Legiit's developers the message in section 1 of the developer handoff");
    expect(text).toContain("- Developer tickets in Overvoid: https://overvoid.example.test/settings/developers");
    expect(text).toContain("- Blog contract, in Overvoid's repository: docs/contracts/blog-api.md");
    expect(text).toContain(`From Legiit Overvoid, Team tasks: https://overvoid.example.test/team#task-${blog.id}`);
    // No address is left relative, and nothing in it is markup Slack would show as symbols.
    expect(text).not.toMatch(/(^|\s)\/(team|settings|accounts|opportunities)\b/m);
    expect(text).not.toMatch(/\*\*|`|\]\(|<\/|^#+ /m);
    const withPerson = slackText({ ...blog, assignee: "Dana" }, "https://overvoid.example.test");
    expect(withPerson.split("\n")[1]).toBe("For: Legiit's developers (Dana)");
  });
});
