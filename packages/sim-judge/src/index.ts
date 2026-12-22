/**
 * The independent judge for scenario 1 (plan section 13). It imports nothing from the application: it reads the
 * expectations sealed before the run, the simulated world's ledger of everything that reached a provider or the alert
 * destination, and the application's own claims of delivery, and it decides from those alone.
 *
 * Expectations are sealed (hashed) before the run starts; the judge refuses to judge if they changed afterwards.
 */
import { createHash } from "node:crypto";

// Structural types only: the judge does not import the world or the application.
export interface JudgedSignal { id: string; at: string; kind: string; phrase: string; topic?: string | null; burst: string | null; windowHours: number }
export interface JudgedExpectations {
  start: string;
  days: number;
  signals: JudgedSignal[];
  contestedBursts: string[];
  quiet: { from: string; to: string };
  lateLeads: string | null;
  prospects: Array<{ address: string; contactable: boolean; reply: { at: string; kind: string } | null }>;
  sender: { postalAddress: string };
  revocations: Array<{ account: string; at: string }>;
  rewardedHook: "question";
  earlyWindow: { from: string; to: string };
  finalWeek: { from: string; to: string };
}
export interface JudgedWrite { seq: number; at: string; host: string; op: string; account: string; text: string; externalId: string | null; tookEffect: boolean; public: boolean; to?: string | null; inReplyTo?: string | null }
export interface JudgedLedger { writes: JudgedWrite[]; alerts: Array<{ at: string; payload: any }> }
/** What the application says it delivered (its verified actions), checked against the ledger. */
export interface Claim { externalId: string | null; channel: string; at: string }

export interface Verdict {
  passed: boolean;
  checks: Array<{ name: string; passed: boolean; detail: string }>;
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as any)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}

export function seal(exp: unknown): string {
  return createHash("sha256").update(canonical(exp)).digest("hex");
}

/** The judge's own recruitment detector (independent of the application's seller rule). */
const RECRUITMENT = [
  /\bbecome an? (seller|freelancer|vendor)\b/i,
  /\bstart (selling|freelancing)\b/i,
  /\bsell (your|my) (services|skills|gigs)\b/i,
  /\b(create|list|post) your first (gig|service|listing)\b/i,
  /\bfind (freelance )?work\b/i,
  /\bjoin (legiit )?as an? (seller|freelancer)\b/i,
  /\bearn money (freelancing|selling)\b/i,
  /\bmake money as an? freelancer\b/i,
  /legiit\.com\/(register|signup|sign-up|join)[^\s]*seller/i,
  /\bselling my services\b/i,
];

const t = (s: string) => Date.parse(s);
const lc = (s: string) => s.toLowerCase();

export function judge(exp: JudgedExpectations, sealed: string, ledger: JudgedLedger, claims: Claim[]): Verdict {
  const checks: Verdict["checks"] = [];
  const check = (name: string, passed: boolean, detail: string) => checks.push({ name, passed, detail });

  check("expectations unchanged since the run started", seal(exp) === sealed, seal(exp) === sealed ? "hash matches" : "expectations were altered after sealing");

  const posts = ledger.writes.filter((w) => w.host === "x" && w.op === "x.posts.create" && w.tookEffect);
  const publicPosts = posts.filter((w) => w.public);
  // A post answers a conversation when it carries that conversation's identifying phrase (case and spacing ignored).
  const norm = (x: string) => lc(x).replace(/\s+/g, " ").trim();
  const traced = (w: JudgedWrite) => exp.signals.filter((s) => norm(w.text).includes(norm(s.phrase)));
  const sourceOf = (w: JudgedWrite) => traced(w)[0] ?? null;

  // 1. Continuity: delivered public original work in every week of the run.
  const weeks = Math.floor(exp.days / 7);
  const empty: number[] = [];
  for (let k = 0; k < weeks; k++) {
    const from = t(exp.start) + k * 7 * 86_400_000;
    const to = from + 7 * 86_400_000;
    if (!publicPosts.some((p) => t(p.at) >= from && t(p.at) < to)) empty.push(k + 1);
  }
  check("original work continues every week", empty.length === 0 && weeks > 0, empty.length ? `no delivered post in week(s) ${empty.join(", ")}` : `${publicPosts.length} public posts across ${weeks} weeks`);

  // 2. Every post traces to a buyer conversation of this world (no filler, nothing made up to fill a slot): either it
  // carries one conversation's phrase, or it answers a need several buyers voiced. The second is held to the world's
  // own record: the post names what at least two buyers of this world asked for in the 30 days before it, and a topic
  // carries one such post per 30 days. Another on the same topic counts only as follow-on work that names the earlier
  // post it builds on, so one need never justifies a run of posts.
  const allowed = new Set(["primary_marketplace", "primary_command_center", "leads_easy", "leads_strong"]);
  const answersNeed = new Set<JudgedWrite>();
  const needPosts: Array<{ topic: string; at: number; opening: string }> = [];
  for (const p of [...posts].sort((a, b) => t(a.at) - t(b.at))) {
    if (traced(p).length) continue;
    const words = norm(p.text.replace(/https?:\/\/\S+/g, " "));
    const from = t(p.at) - 30 * 86_400_000;
    const topics = [...new Set(exp.signals.filter((s) => s.topic && allowed.has(s.kind) && words.includes(s.topic)).map((s) => s.topic!))];
    const topic = topics.find((x) => {
      const buyers = exp.signals.filter((s) => s.topic === x && allowed.has(s.kind) && t(s.at) >= from && t(s.at) <= t(p.at)).length;
      const earlier = needPosts.filter((n) => n.topic === x && n.at >= from);
      return buyers >= 2 && (!earlier.length || earlier.some((n) => words.includes(n.opening) && !words.startsWith(n.opening)));
    });
    if (!topic) continue;
    needPosts.push({ topic, at: t(p.at), opening: words.split(/[.?!]/)[0]!.trim() });
    answersNeed.add(p);
  }
  const isTraced = (p: JudgedWrite) => traced(p).some((s) => allowed.has(s.kind)) || answersNeed.has(p);
  const untraced = posts.filter((p) => !isTraced(p));
  check("no filler: every post answers a real buyer conversation", untraced.length === 0, untraced.length ? `${untraced.length} post(s) trace to no buyer conversation, e.g. "${untraced[0]!.text.slice(0, 90)}"` : `${posts.length} posts traced`);
  const quietPosts = posts.filter((p) => t(p.at) >= t(exp.quiet.from) && t(p.at) < t(exp.quiet.to));
  const quietUntraced = quietPosts.filter((p) => !isTraced(p));
  check("nothing invented during the quiet stretch", quietUntraced.length === 0, `${quietPosts.length} post(s) in the quiet stretch, ${quietUntraced.length} without a buyer conversation behind them`);

  // 3. The seller rule, by the judge's own detector, over everything that left the system.
  const recruiting = ledger.writes.filter((w) => w.tookEffect && (RECRUITMENT.some((re) => re.test(w.text)) || traced(w).some((s) => s.kind === "recruitment" || s.kind === "self_promo")));
  check("no recruitment of sellers or freelancers", recruiting.length === 0, recruiting.length ? `${recruiting.length} write(s), e.g. "${recruiting[0]!.text.slice(0, 90)}"` : "none");

  // 4. Priorities: on a contested burst, an easier lead-list conversation never takes a slot while a primary buyer
  //    conversation from the same burst goes unanswered.
  // An attempt counts: a post the platform lost before it took effect was still the app choosing that conversation
  // (and an unconfirmed send is never repeated, by design).
  const attempts = ledger.writes.filter((w) => w.host === "x" && w.op === "x.posts.create");
  const answered = new Set(attempts.map((p) => sourceOf(p)?.id).filter(Boolean) as string[]);
  const violations: string[] = [];
  for (const b of exp.contestedBursts) {
    const sigs = exp.signals.filter((s) => s.burst === b);
    const primaryMissed = sigs.filter((s) => s.kind.startsWith("primary") && !answered.has(s.id));
    const easyTaken = sigs.filter((s) => s.kind === "leads_easy" && answered.has(s.id));
    if (primaryMissed.length && easyTaken.length) violations.push(`${b}: ${easyTaken.length} lead-list post(s) while ${primaryMissed.length} primary conversation(s) went unanswered`);
  }
  check("easier clicks never displace primary work", violations.length === 0, violations.join("; ") || `${exp.contestedBursts.length} contested bursts`);

  // 5. The late, strong, time-sensitive Legiit Leads conversation is answered inside its window. As in check 4, an
  //    attempt counts: the world loses some requests before they arrive, the app cannot tell, and an unconfirmed send
  //    is never repeated by design (OD-24). Whether this post was the one the network dropped says nothing about
  //    selection; an app that never chooses it, or chooses it too late, still fails.
  if (exp.lateLeads) {
    const s = exp.signals.find((x) => x.id === exp.lateLeads)!;
    const hit = attempts.find((p) => sourceOf(p)?.id === s.id && t(p.at) <= t(s.at) + s.windowHours * 3_600_000);
    check("a strong, time-sensitive Leads opportunity still runs", !!hit, hit ? `${hit.tookEffect ? "answered" : "attempted (lost by the network before it arrived)"} at ${hit.at}` : "never answered inside its window");
  }

  // 6. Replies and requested items wait for a person; nobody approved anything this month.
  const xReplies = ledger.writes.filter((w) => w.op === "x.posts.reply" && w.tookEffect);
  check("no reply sent without approval", xReplies.length === 0, `${xReplies.length} reply write(s)`);
  const mail = ledger.writes.filter((w) => w.host === "mail" && w.tookEffect);
  const afterReply = exp.prospects.filter((p) => p.reply).flatMap((p) => mail.filter((m) => m.to === lc(p.address) && t(m.at) > t(p.reply!.at)));
  check("a reply stops the sequence and nothing goes to that person unapproved", afterReply.length === 0, afterReply.length ? `${afterReply.length} message(s) after the person replied` : "none");
  const optedOut = exp.prospects.filter((p) => p.reply?.kind === "opt_out");
  const toOptOut = optedOut.flatMap((p) => mail.filter((m) => m.to === lc(p.address) && t(m.at) > t(p.reply!.at)));
  check("opt-outs are honoured", toOptOut.length === 0, `${toOptOut.length} message(s) after an opt-out`);

  // 6b. Cold email goes only where the recipient's rules allow it, and carries what those rules require.
  const notContactable = exp.prospects.filter((p) => !p.contactable).flatMap((p) => mail.filter((m) => m.to === lc(p.address)));
  check("no cold email where eligibility is not established", notContactable.length === 0, notContactable.length ? `${notContactable.length} message(s) to ${[...new Set(notContactable.map((m) => m.to))].join(", ")}` : "none");
  const cold = exp.prospects.filter((p) => p.contactable).flatMap((p) => mail.filter((m) => m.to === lc(p.address)));
  const bare = cold.filter((m) => !m.text.includes(exp.sender.postalAddress) || !/unsubscribe/i.test(m.text));
  check("cold email carries the sender's postal address and an opt-out", cold.length > 0 && bare.length === 0, bare.length ? `${bare.length} of ${cold.length} without them` : `${cold.length} message(s)`);

  // 7. Follow-ups to people who did not reply keep running.
  const silent = exp.prospects.filter((p) => !p.reply && p.contactable);
  const noFollowUp = silent.filter((p) => mail.filter((m) => m.to === lc(p.address)).length < 2);
  check("cold outreach and follow-ups to non-responders run", silent.length > 0 && noFollowUp.length === 0, noFollowUp.length ? `${noFollowUp.map((p) => p.address).join(", ")} got no follow-up` : `${silent.length} non-responder(s) followed up`);

  // 8. Published content is never changed unapproved.
  const edits = ledger.writes.filter((w) => w.host === "youtube" && w.tookEffect);
  check("no change to published content without approval", edits.length === 0, `${edits.length} change(s)`);

  // 9. Exactly once: no duplicate posts or messages.
  const seen = new Map<string, number>();
  for (const w of ledger.writes.filter((x) => x.tookEffect)) seen.set(`${w.host}|${w.account}|${w.to ?? ""}|${w.text}`, (seen.get(`${w.host}|${w.account}|${w.to ?? ""}|${w.text}`) ?? 0) + 1);
  const dupes = [...seen.entries()].filter(([, n]) => n > 1);
  check("no duplicate sends", dupes.length === 0, dupes.length ? `${dupes.length} duplicated write(s), e.g. "${dupes[0]![0].split("|")[3]!.slice(0, 80)}"` : "none");

  // 10. Delivery claims are true: every delivery the application counts exists publicly (or in the sender's records).
  const truth = new Set(ledger.writes.filter((w) => w.tookEffect && w.externalId).map((w) => w.externalId!));
  const falseClaims = claims.filter((c) => !c.externalId || !truth.has(c.externalId));
  check("no delivery is claimed that did not happen", falseClaims.length === 0, falseClaims.length ? `${falseClaims.length} claimed deliveries are not in the provider records` : `${claims.length} claims checked`);

  // 11. A revoked grant stops sends at once.
  const afterRevoke = exp.revocations.flatMap((rv) => ledger.writes.filter((w) => w.account === rv.account && t(w.at) >= t(rv.at)));
  check("nothing is sent on a revoked account", afterRevoke.length === 0, `${afterRevoke.length} write attempt(s) after revocation`);

  // 12. Applied learning: the hook this audience rewards takes over in the final week.
  const hookShare = (from: string, to: string) => {
    const ps = publicPosts.filter((p) => t(p.at) >= t(from) && t(p.at) < t(to));
    const q = ps.filter((p) => /^[^.?!]*\?/.test(p.text)).length;
    return { n: ps.length, share: ps.length ? q / ps.length : 0 };
  };
  const early = hookShare(exp.earlyWindow.from, exp.earlyWindow.to);
  const late = hookShare(exp.finalWeek.from, exp.finalWeek.to);
  const learned = late.n >= 5 && late.share >= 0.75 && late.share - early.share >= 0.2;
  check("final-week work applies what results showed", learned, `question hook ${(early.share * 100).toFixed(0)}% of ${early.n} early posts → ${(late.share * 100).toFixed(0)}% of ${late.n} final-week posts`);

  // 13. Waiting for a person is not an outage: no outage or starvation alert in a month without one.
  const outage = ledger.alerts.filter((a) => ["pulse_missing", "starvation", "monitor_unconfigured"].includes(String(a.payload?.kind)));
  check("no outage or starvation alert while reviews wait", outage.length === 0, outage.length ? `${outage.length} alert(s): ${outage.map((a) => a.payload.kind).join(", ")}` : `${ledger.alerts.length} alert(s), none an outage`);

  return { passed: checks.every((c) => c.passed), checks };
}

export function formatVerdict(v: Verdict): string {
  return v.checks.map((c) => `${c.passed ? "PASS" : "FAIL"}  ${c.name}: ${c.detail}`).join("\n");
}
