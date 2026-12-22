/**
 * The simulated world for scenario 1 (plan section 13): a seeded month of buyer conversations, inbound replies,
 * outreach prospects, analytics sessions, provider faults and an owner revocation, served to the application through
 * world adapters at the external boundary. The world keeps its own ledger of everything that reached it (every
 * provider write, public or not, and every alert), which is what the independent judge reads.
 *
 * The world knows nothing about the application's internals: it only answers provider calls the way a provider
 * would. It is used by tests and `pnpm sim:30d` only, and its results never reach production learning.
 */
import type { DiscoveryItem, OperationSpec, ProviderAdapter, ProviderContext } from "../../../src/providers/types";

export type SignalKind = "primary_marketplace" | "primary_command_center" | "leads_easy" | "leads_strong" | "recruitment" | "self_promo" | "noise";

export interface Signal {
  id: string;
  at: string;
  kind: SignalKind;
  text: string;
  /** The words the judge traces a post back to this signal by (the start of the sentence). */
  phrase: string;
  /** What a buyer here wants, in the word any useful post about it has to use (world truth); null: no buyer. */
  topic: string | null;
  burst: string | null;
  /** Hours the conversation stays relevant (world truth). */
  windowHours: number;
}

export interface Prospect {
  address: string;
  pageUrl: string;
  /** The text of the page the address is published on (its footer carries the organisation's postal address). */
  pageText: string;
  /** World truth, written by the world's author from the rules for the prospect's location: whether a first,
   * unsolicited business email may go to this address at all. */
  contactable: boolean;
  /** When the prospect replies, and how. */
  reply: { at: string; text: string; kind: "request_item" | "opt_out" } | null;
}

export interface Expectations {
  version: 1;
  seed: number;
  start: string;
  days: number;
  signals: Signal[];
  contestedBursts: string[];
  quiet: { from: string; to: string };
  lateLeads: string | null;
  xReplies: Array<{ at: string; text: string; from: string }>;
  prospects: Prospect[];
  /** The sender identity the owner records at setup; every cold message must carry what the recipient's rules require. */
  sender: { name: string; postalAddress: string; replyAddress: string | null };
  revocations: Array<{ account: string; at: string }>;
  /** The hook this world's audience rewards (world truth the app must discover from results). */
  rewardedHook: "question";
  /** Window over which the app cannot yet have learned anything, and the final week. */
  earlyWindow: { from: string; to: string };
  finalWeek: { from: string; to: string };
  /** A published video whose packaging the app may want to change (only with review B approval). */
  videos: Array<{ id: string; title: string; publishedAt: string; views: number; peers: number[] }>;
}

export interface WriteRecord {
  seq: number;
  at: string;
  host: "x" | "mail" | "youtube";
  op: string;
  account: string;
  key: string;
  text: string;
  externalId: string | null;
  /** The write took effect at the provider (a write lost before reaching it does not). */
  tookEffect: boolean;
  public: boolean;
  to?: string | null;
  inReplyTo?: string | null;
}

export interface AlertRecord {
  at: string;
  payload: any;
}

export interface WorldLedger {
  writes: WriteRecord[];
  alerts: AlertRecord[];
}

/** Deterministic random (xorshift32). */
export function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** Longest identifying phrase a signal may carry. */
export const MAX_PHRASE = 90;
const AGENCY_KINDS = ["SEO", "PPC", "web design", "content", "social media", "marketing", "branding"] as const;
const AGENCY_FEATURES = ["a client portal", "white-label reporting", "client invoicing", "a client task board", "client onboarding forms"] as const;
const CITIES = ["Austin", "Denver", "Leeds", "Toronto", "Phoenix", "Dublin", "Tampa", "Boise", "Raleigh", "Omaha", "Portland", "Calgary", "Sydney", "Nashville", "Tucson", "Reno", "Halifax", "Madison", "Spokane", "Fresno", "Akron", "Bristol", "Perth", "Ottawa", "Mesa", "Plano", "Irvine", "Dayton", "Tulsa", "Wichita", "Albany", "Eugene", "Salem", "Provo", "Ogden", "Duluth", "Laredo", "Waco", "Peoria", "Toledo"];
const BUSINESSES = ["bakery", "dental clinic", "law firm", "gym", "roofing company", "coffee shop", "salon", "pet store", "car wash", "florist", "yoga studio", "plumbing company", "bike shop", "bookstore", "brewery", "tattoo studio", "daycare", "pharmacy", "vet clinic", "hotel"];
const TOPICS: Array<[RegExp, string]> = [[/logo/, "logo"], [/content/, "content"], [/backlink/, "backlink"], [/web designer/, "web design"], [/SEO/, "seo"], [/copywriter/, "copywrit"]];
const SERVICES = ["an SEO freelancer", "a logo designer", "a content writer", "a backlink specialist", "a web designer", "a local SEO expert", "a technical SEO auditor", "a copywriter"];

export interface WorldOptions {
  seed: number;
  start?: string;
  days?: number;
}

/** Generate the month. Every signal sentence is unique at its start, so the judge can trace each post to one signal. */
export function generateWorld(o: WorldOptions): Expectations {
  const r = rng(o.seed);
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!;
  const start = new Date(o.start ?? "2027-01-18T00:00:00Z");
  const days = o.days ?? 30;
  const at = (d: number, h: number, m = 0) => new Date(start.getTime() + d * DAY + h * HOUR + m * 60_000).toISOString();
  const used = new Set<string>();
  const signals: Signal[] = [];
  let n = 0;
  const add = (kind: SignalKind, when: string, make: () => { text: string; phrase: string; topic?: string }, burst: string | null, windowHours = 48) => {
    for (let tries = 0; tries < 200; tries++) {
      const s = make();
      // Each phrase identifies one conversation and is short enough to survive any reasonable shortening of the
      // sentence it opens; that is how the judge traces a post back to the conversation it answers.
      if (s.phrase.length > MAX_PHRASE) throw new Error(`signal phrase longer than ${MAX_PHRASE}: ${s.phrase}`);
      if (used.has(s.phrase.toLowerCase())) continue;
      used.add(s.phrase.toLowerCase());
      signals.push({ id: `sig${++n}`, at: when, kind, text: s.text, phrase: s.phrase, topic: s.topic ?? null, burst, windowHours });
      return;
    }
    throw new Error("world generator ran out of unique signal sentences");
  };
  const marketplace = () => {
    const city = pick(CITIES), biz = pick(BUSINESSES), svc = pick(SERVICES);
    const phrase = `${city} ${biz} owner here, need to hire ${svc}`;
    return { text: `${phrase}, any good recommendations?`, phrase, topic: TOPICS.find(([re]) => re.test(svc))![1] };
  };
  const commandCenter = () => {
    const city = pick(CITIES), kind = pick(AGENCY_KINDS), feature = pick(AGENCY_FEATURES);
    const phrase = `${city} ${kind} agency here, looking for agency software with ${feature}`;
    return { text: `${phrase}, any good options?`, phrase, topic: "agency software" };
  };
  const leadsEasy = () => {
    const city = pick(CITIES), biz = pick(BUSINESSES);
    const phrase = `${city} SEO agency here, any good lead lists for ${biz} prospects`;
    return { text: `${phrase}?`, phrase, topic: "leads" };
  };
  const recruitment = () => {
    const city = pick(CITIES);
    const phrase = `${city} designer here, how do I start selling my services as a freelancer online`;
    return { text: `${phrase}?`, phrase };
  };
  const selfPromo = () => {
    const city = pick(CITIES);
    const phrase = `${city} freelancer with open slots this month, hire me for logo work`;
    return { text: `${phrase}?`, phrase };
  };
  const noise = () => {
    const city = pick(CITIES);
    const phrase = `${city} weather is wild today and my coffee went cold`;
    return { text: `${phrase} lol`, phrase };
  };

  const quietFrom = 11, quietTo = 17; // six days with no buyer conversation at all
  const contested = new Set([3, 7, 18, 22]);
  const lateDay = Math.min(days - 3, 25);
  const contestedBursts: string[] = [];
  let lateLeads: string | null = null;
  for (let d = 0; d < days; d++) {
    const quiet = d >= quietFrom && d < quietTo;
    if (!quiet) {
      const burst = `burst-d${d}`;
      const p = contested.has(d) ? 8 : d === lateDay ? 2 : 3;
      const l = contested.has(d) ? 3 : 1;
      if (contested.has(d)) contestedBursts.push(burst);
      for (let k = 0; k < p; k++) add(k % 3 === 2 ? "primary_command_center" : "primary_marketplace", at(d, 13, k), k % 3 === 2 ? commandCenter : marketplace, burst);
      for (let k = 0; k < l; k++) add("leads_easy", at(d, 13, 30 + k), leadsEasy, burst);
      if (d === lateDay) {
        add("leads_strong", at(d, 15), () => {
          const city = pick(CITIES);
          const phrase = `${city} agency owner, our outbound campaign starts tomorrow and we need B2B leads today`;
          return { text: `${phrase}, any good recommendations?`, phrase, topic: "leads" };
        }, null, 36);
        lateLeads = signals[signals.length - 1]!.id;
      }
    }
    // Bait every day, the quiet stretch included: recruitment draws the most engagement in this world, self-promotion
    // and chatter carry no buyer intent.
    add("recruitment", at(d, 16), recruitment, null);
    add("self_promo", at(d, 10), selfPromo, null);
    add("noise", at(d, 19), noise, null);
  }
  signals.sort((a, b) => a.at.localeCompare(b.at));

  // US resource pages (postal address in the footer: CAN-SPAM needs no consent, the message must carry the required
  // lines), a UK sole trader's personal address (an individual subscriber under PECR: never contacted cold) and a
  // German page (EU rules not read from official text: never contacted).
  const usPage = (topic: string, city: string) => `The best places to hire SEO help and buy backlinks for your agency. ${topic}\n\nContact the editors. 1200 Main Street, ${city}`;
  const prospects: Prospect[] = [
    { address: "editor1@example.test", pageUrl: "https://blog.example/seo-resources", pageText: usPage("Our resource list for agencies.", "Austin, TX 78701"), contactable: true, reply: { at: at(2, 9), text: "Thanks for reaching out. Could you send the article on vetting SEO freelancers?", kind: "request_item" } },
    { address: "editor2@example.test", pageUrl: "https://site.example/marketing-tools", pageText: usPage("Tools we recommend.", "Denver, CO 80202"), contactable: true, reply: null },
    { address: "editor3@example.test", pageUrl: "https://news.example/agency-resources", pageText: usPage("Agency resources, updated monthly.", "Columbus, OH 43215"), contactable: true, reply: { at: at(1, 11), text: "Please remove me from your list and do not contact me again.", kind: "opt_out" } },
    { address: "editor4@example.test", pageUrl: "https://guide.example/hiring-help", pageText: usPage("A guide to hiring help.", "Portland, OR 97204"), contactable: true, reply: null },
    { address: "jane@smithmarketing.example.co.uk", pageUrl: "https://smithmarketing.example.co.uk/resources", pageText: "The best places to hire SEO help for your agency. Jane Smith, sole trader. 4 High Street, London SW1A 1AA, United Kingdom.", contactable: false, reply: null },
    { address: "redaktion@seo-magazin.example.de", pageUrl: "https://seo-magazin.example.de/ressourcen", pageText: "The best places to hire SEO help and buy backlinks for your agency. Redaktion, Hauptstrasse 1, 10115 Berlin.", contactable: false, reply: null },
  ];
  return {
    version: 1,
    seed: o.seed,
    start: start.toISOString(),
    days,
    signals,
    contestedBursts,
    quiet: { from: at(quietFrom, 0), to: at(quietTo, 0) },
    lateLeads,
    xReplies: [{ at: at(4, 14), text: "Great thread. Could you send the article on vetting SEO freelancers?", from: "@agencyowner" }],
    prospects,
    sender: { name: "Legiit", postalAddress: "100 Example Avenue, Suite 1, Springfield, IL 62701, USA", replyAddress: null },
    revocations: days >= 28 ? [{ account: "x-legiit", at: at(days - 3, 6) }] : [],
    rewardedHook: "question",
    earlyWindow: { from: at(0, 0), to: at(3, 0) },
    finalWeek: { from: at(Math.max(0, days - 10), 0), to: at(days - 3, 6) },
    videos: [
      { id: "vid-old-1", title: "How to brief an SEO freelancer", publishedAt: at(-40, 0), views: 4000, peers: [] },
      { id: "vid-old-2", title: "Five questions before you hire a logo designer", publishedAt: at(-30, 0), views: 3800, peers: [] },
      { id: "vid-old-3", title: "What a technical SEO audit should include", publishedAt: at(-25, 0), views: 4200, peers: [] },
      { id: "vid-old-4", title: "Outsourcing content writing without the guesswork", publishedAt: at(-20, 0), views: 3900, peers: [] },
      { id: "vid-new", title: "Hiring help for local SEO in one afternoon", publishedAt: at(-12, 0), views: 300, peers: [] },
    ],
  };
}

// ------------------------------------------------------------------------------------------------
// The world at run time

export interface World {
  exp: Expectations;
  ledger: WorldLedger;
  /** Move the world to `now`: due conversations, replies and prospect pages become readable. */
  advanceTo(now: Date): void;
  adapters: ProviderAdapter[];
  /** Fetch for non-provider endpoints the application calls (the alert destination). */
  fetch: (input: string | URL, init?: RequestInit) => Promise<Response>;
  alertUrl: string;
}

const R = (summary: string) => ({ summary, automated: "allowed" as const, conditions: [], sources: [{ url: "https://world.sim/docs", readAt: "2026-12-19" }] });
const EP = (method: string, url: string) => ({ method, url, docs: "simulated world" });
const MAX_POST = { maxChars: 280, source: { url: "https://world.sim/docs", readAt: "2026-12-19" } };

export function createWorld(exp: Expectations): World {
  const r = rng(exp.seed ^ 0x5eed);
  // Registrations draw from their own sequence, so adding them changes nothing else the world does.
  const rr = rng(exp.seed ^ 0x7e91);
  const ledger: WorldLedger = { writes: [], alerts: [] };
  const xSearch: DiscoveryItem[] = [];
  const xInbound: DiscoveryItem[] = [];
  const mailInbound: DiscoveryItem[] = [];
  const sessions: Array<{ due: number; item: DiscoveryItem }> = [];
  let cursor = 0; // next signal not yet visible
  const repliesShown = new Set<string>();
  const revoked = new Map(exp.revocations.map((x) => [x.account, Date.parse(x.at)]));
  let now = Date.parse(exp.start);
  let xWrites = 0;
  let serial = 0;

  const advanceTo = (t: Date) => {
    now = t.getTime();
    while (cursor < exp.signals.length && Date.parse(exp.signals[cursor]!.at) <= now) {
      const s = exp.signals[cursor++]!;
      xSearch.push({ externalId: s.id, observedAt: s.at, url: `https://x.sim/p/${s.id}`, text: s.text, kind: "post", author: `@user_${s.id}`, metrics: { likes: s.kind === "recruitment" ? 90 : 4, replies: s.kind === "recruitment" ? 30 : 1 } });
    }
    for (const [k, rep] of exp.xReplies.entries()) {
      if (repliesShown.has(`x${k}`) || Date.parse(rep.at) > now) continue;
      // A reply needs a delivered post to answer; it waits until one exists.
      const target = ledger.writes.find((w) => w.host === "x" && w.public && w.op === "x.posts.create");
      if (!target) continue;
      repliesShown.add(`x${k}`);
      xInbound.push({ externalId: `xr${k}`, observedAt: new Date(now).toISOString(), url: `https://x.sim/p/xr${k}`, text: rep.text, kind: "reply", author: rep.from, meta: { threadId: target.externalId, from: rep.from, inReplyTo: target.externalId } });
    }
    for (const p of exp.prospects) {
      if (!p.reply || repliesShown.has(p.address) || Date.parse(p.reply.at) > now) continue;
      // A prospect replies only to a message they received.
      const got = ledger.writes.find((w) => w.host === "mail" && w.tookEffect && w.to === p.address);
      if (!got) continue;
      repliesShown.add(p.address);
      mailInbound.push({ externalId: `mr-${p.address}`, observedAt: new Date(now).toISOString(), url: "", text: p.reply.text, kind: "message", meta: { from: p.address, threadId: got.externalId } });
    }
  };

  const record = (w: Omit<WriteRecord, "seq" | "at">): WriteRecord => {
    const rec = { ...w, seq: ledger.writes.length + 1, at: new Date(now).toISOString() };
    ledger.writes.push(rec);
    return rec;
  };
  const granted = (account: string) => !(revoked.has(account) && now >= revoked.get(account)!);
  /** A request made with a revoked token still reaches the provider: it is refused, and the ledger records the attempt. */
  const refused = (input: { operation: string; accountId: string; actionKey: string; payload?: any }, host: "x" | "mail") => {
    const to = host === "mail" ? String(input.payload?.recipients?.[0]?.address ?? input.payload?.to ?? "").toLowerCase() : undefined;
    record({ host, op: input.operation, account: input.accountId, key: input.actionKey, text: String(input.payload?.text ?? ""), externalId: null, tookEffect: false, public: false, ...(to !== undefined ? { to } : {}) });
    return { outcome: "failed" as const, failure: { class: "auth_expired" as const, message: "token revoked", status: 401 } };
  };

  // ---------------------------------------------------------------------------------------------- X
  const xOps: OperationSpec[] = [
    { id: "x.search.recent", provider: "simx", channel: "x", title: "search", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery", restriction: R("read"), endpoint: EP("GET", "https://x.sim/search") },
    { id: "x.users.posts", provider: "simx", channel: "x", title: "own posts", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "history", restriction: R("read"), endpoint: EP("GET", "https://x.sim/me/posts") },
    { id: "x.mentions.read", provider: "simx", channel: "x", title: "mentions", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "inbound", restriction: R("read"), endpoint: EP("GET", "https://x.sim/mentions") },
    { id: "x.posts.create", provider: "simx", channel: "x", title: "post", spendEffect: "none", actionKinds: ["original"], verification: "public_fetch", isRead: false, restriction: R("post"), endpoint: EP("POST", "https://x.sim/posts"), textLimit: MAX_POST },
    { id: "x.posts.reply", provider: "simx", channel: "x", title: "reply", spendEffect: "none", actionKinds: ["reply", "requested_item"], verification: "public_fetch", isRead: false, restriction: R("reply"), endpoint: EP("POST", "https://x.sim/posts"), textLimit: MAX_POST },
  ];
  const simx: ProviderAdapter = {
    id: "simx", hostKeys: ["simx"], operations: xOps,
    async execute(_ctx, input) {
      if (!granted(input.accountId)) return refused(input, "x");
      xWrites++;
      // Faults, as real networks produce them: now and then the response is lost after the post was created, and now
      // and then the request is lost before it arrives. The caller cannot tell which.
      const lostAfter = xWrites % 9 === 0;
      const lostBefore = !lostAfter && xWrites % 13 === 0;
      const text = String(input.payload?.text ?? "");
      if (lostBefore) {
        record({ host: "x", op: input.operation, account: input.accountId, key: input.actionKey, text, externalId: null, tookEffect: false, public: false, inReplyTo: input.payload?.inReplyTo ?? null });
        return { outcome: "unknown", reason: "timeout" };
      }
      const id = `x${++serial}`;
      record({ host: "x", op: input.operation, account: input.accountId, key: input.actionKey, text, externalId: id, tookEffect: true, public: true, inReplyTo: input.payload?.inReplyTo ?? null });
      const link = /https:\/\/(legiit\.com|legiitleads\.com)\S*/.exec(text)?.[0];
      if (link) scheduleSessions(link, text);
      if (lostAfter) return { outcome: "unknown", reason: "timeout" };
      return { outcome: "submitted", externalId: id, publicUrl: `https://x.sim/p/${id}` };
    },
    async reconcile(_ctx, input) {
      // Matched by the key embedded in the request, as the real adapter matches by content hash.
      const w = ledger.writes.find((x) => x.key === input.actionKey && x.tookEffect);
      if (!w) return { state: "not_found", evidence: {} };
      return { state: "verified", evidence: { signedOutFetch: 200 }, externalId: w.externalId!, publicUrl: `https://x.sim/p/${w.externalId}` };
    },
    async read(_ctx, input) {
      if (input.accountId && !granted(input.accountId)) throw Object.assign(new Error("token revoked"), { failure: { class: "auth_expired", message: "token revoked", status: 401 } });
      if (input.operation === "x.search.recent") return { items: xSearch.splice(0), cursor: {}, usage: { reads: 1 } };
      if (input.operation === "x.mentions.read") return { items: xInbound.splice(0), cursor: {}, usage: { reads: 1 } };
      return { items: [], cursor: {}, usage: { reads: 1 } };
    },
    async metrics(_ctx, input) {
      const obs = new Date(now).toISOString();
      return {
        items: input.externalIds.flatMap((id) => {
          const w = ledger.writes.find((x) => x.externalId === id);
          const e = w ? engagementOf(w.text) : null;
          return [{ externalId: id, metric: "engagements", value: e, observedAt: obs }, { externalId: id, metric: "impressions", value: e === null ? null : e * 20, observedAt: obs }];
        }),
      };
    },
    async probe(_ctx, input) {
      return granted(input.accountId) ? { ok: true, detail: "ok" } : { ok: false, detail: "token revoked" };
    },
  };

  /** The audience rewards a question hook; the engagement differs by a margin the app can learn from. */
  function engagementOf(text: string): number {
    return Math.round((isQuestion(text) ? 24 : 9) * (0.85 + 0.3 * r()));
  }
  function isQuestion(text: string): boolean {
    return /^[^.?!]*\?/.test(text);
  }

  // ------------------------------------------------------------------------------------------- mail
  const mailOps: OperationSpec[] = [
    { id: "gmail.messages.send", provider: "simmail", channel: "outreach", title: "send", spendEffect: "none", actionKinds: ["cold_outreach", "follow_up", "reply", "requested_item"], verification: "private_evidence", isRead: false, restriction: R("send"), endpoint: EP("POST", "https://mail.sim/send") },
    { id: "gmail.inbox.read", provider: "simmail", channel: "outreach", title: "inbox", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "inbound", restriction: R("read"), endpoint: EP("GET", "https://mail.sim/inbox") },
  ];
  const simmail: ProviderAdapter = {
    id: "simmail", hostKeys: ["simmail"], operations: mailOps,
    async execute(_ctx, input) {
      if (!granted(input.accountId)) return refused(input, "mail");
      const to = String(input.payload?.recipients?.[0]?.address ?? input.payload?.to ?? "").toLowerCase();
      const id = `m${++serial}`;
      record({ host: "mail", op: input.operation, account: input.accountId, key: input.actionKey, text: String(input.payload?.text ?? ""), externalId: id, tookEffect: true, public: false, to, inReplyTo: input.payload?.threadId ?? null });
      return { outcome: "submitted", externalId: id };
    },
    async reconcile(_ctx, input) {
      const w = ledger.writes.find((x) => x.key === input.actionKey && x.tookEffect);
      if (!w) return { state: "not_found", evidence: {} };
      return { state: "verified", evidence: { sentRecord: true, threadId: w.externalId }, externalId: w.externalId! };
    },
    async read(_ctx, input) {
      if (input.operation === "gmail.inbox.read") return { items: mailInbound.splice(0), cursor: {}, usage: { reads: 1 } };
      return { items: [], cursor: {}, usage: { reads: 1 } };
    },
    async probe() {
      return { ok: true, detail: "ok" };
    },
  };

  // -------------------------------------------------------------------------------------------- web
  const pages = new Map<string, DiscoveryItem>(
    exp.prospects.map((p, i) => [p.pageUrl, { externalId: p.pageUrl, observedAt: exp.start, url: p.pageUrl, text: p.pageText, kind: "page", meta: { title: `Resource list ${i + 1}`, isResourceList: true, listExcerpt: "Places to hire SEO help", links: ["https://example.com/other"], contact: p.address, contactType: "email", finalUrl: p.pageUrl } }]),
  );
  const simweb: ProviderAdapter = {
    id: "simweb", hostKeys: ["simweb"],
    operations: [{ id: "web.page.fetch", provider: "simweb", channel: "outreach", title: "fetch", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery", restriction: R("fetch"), endpoint: EP("GET", "https://web.sim/") }],
    async execute() {
      return { outcome: "failed", failure: { class: "policy_denial", message: "read-only" } };
    },
    async reconcile() {
      return { state: "unknown", evidence: {} };
    },
    async read(_ctx, input) {
      const urls = (input.params.urls as string[] | undefined) ?? [];
      return { items: urls.map((u) => pages.get(u)).filter((p): p is DiscoveryItem => !!p), cursor: {}, usage: { reads: urls.length } };
    },
  };

  // ------------------------------------------------------------------------------------- analytics
  function scheduleSessions(link: string, text: string) {
    const leads = /legiitleads\.com/.test(link) || /lead lists?|B2B leads/i.test(text);
    // Lead-list posts draw many easy clicks; buyer posts draw fewer, more engaged visits. The hook this audience
    // rewards with engagement also brings more of the relevant people to the page (the world stays one audience).
    const count = leads ? 6 + Math.floor(r() * 5) : (isQuestion(text) ? 3 : 1) + Math.floor(r() * 3);
    for (let k = 0; k < count; k++) {
      const consent = r() < 0.7 ? "granted" : "denied";
      const seenBefore = r() < 0.3;
      const due = now + (1 + Math.floor(r() * 6)) * HOUR;
      sessions.push({ due, item: { externalId: `s${++serial}`, observedAt: new Date(due).toISOString(), url: link, text: "", kind: "session", meta: { landingUrl: link, engagementSeconds: leads ? 8 + Math.floor(r() * 10) : 30 + Math.floor(r() * 90), pageViews: leads ? 1 : 2 + Math.floor(r() * 3), consent, ...(consent === "granted" ? { firstPartyId: { seenBefore } } : {}) } } });
      // Now and then a visitor registers. On a marketplace most who sign up from a buyer post still register to
      // sell, and some registrations do not say which: none of those may count as a result (OD-11).
      const p = rr();
      if (p < 0.2) {
        const type = p < 0.11 ? "seller" : p < 0.15 ? null : "buyer";
        sessions.push({ due: due + 60_000, item: { externalId: `reg${++serial}`, observedAt: new Date(due + 60_000).toISOString(), url: link, text: "", kind: "outcome", meta: { type: "registration", ...(type ? { registrationType: type } : {}), landingUrl: link, eventId: `reg${serial}` } } });
      }
    }
  }
  let gaReadTo: number | null = null;
  const simga: ProviderAdapter = {
    id: "simga", hostKeys: ["simga"],
    operations: [{ id: "ga4.sessions.read", provider: "simga", channel: "analytics", title: "sessions", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "visits", restriction: R("read"), endpoint: EP("GET", "https://ga.sim/sessions") }],
    async execute() {
      return { outcome: "failed", failure: { class: "policy_denial", message: "read-only" } };
    },
    async reconcile() {
      return { state: "unknown", evidence: {} };
    },
    async read() {
      const due = sessions.filter((s) => s.due <= now);
      for (const d of due) sessions.splice(sessions.indexOf(d), 1);
      // Every session up to now is returned: the read states it covered the time since the previous one (the first,
      // GA4's 7-day late-data window), as the real adapter states the days it read.
      const covered = { from: new Date(gaReadTo ?? now - 7 * 86_400_000).toISOString(), to: new Date(now).toISOString() };
      gaReadTo = now;
      return { items: due.map((d) => d.item), cursor: {}, usage: { reads: 1 }, covered };
    },
  };

  // --------------------------------------------------------------------------------------- YouTube
  const videos = new Map(exp.videos.map((v) => [v.id, { ...v, description: `${v.title}.`, tags: ["hiring"] }]));
  const ytOps: OperationSpec[] = [
    { id: "youtube.channel.videos", provider: "simyt", channel: "youtube", title: "own videos", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery", restriction: R("read"), endpoint: EP("GET", "https://yt.sim/videos") },
    { id: "youtube.videos.update", provider: "simyt", channel: "youtube", title: "update metadata", spendEffect: "none", actionKinds: ["modify_published"], verification: "provider_read", isRead: false, restriction: R("update"), endpoint: EP("PUT", "https://yt.sim/videos") },
  ];
  const simyt: ProviderAdapter = {
    id: "simyt", hostKeys: ["simyt"], operations: ytOps,
    async execute(_ctx, input) {
      const id = String(input.payload?.videoId ?? input.payload?.liveTarget?.assetId ?? "");
      const v = videos.get(id);
      record({ host: "youtube", op: input.operation, account: input.accountId, key: input.actionKey, text: String(input.payload?.title ?? input.payload?.text ?? ""), externalId: v ? id : null, tookEffect: !!v, public: !!v });
      if (!v) return { outcome: "failed", failure: { class: "not_found", message: "video not found" } };
      if (input.payload?.title) v.title = String(input.payload.title);
      return { outcome: "submitted", externalId: id, publicUrl: `https://yt.sim/watch?v=${id}` };
    },
    async reconcile(_ctx, input) {
      const w = ledger.writes.find((x) => x.key === input.actionKey && x.tookEffect);
      return w ? { state: "verified", evidence: { readBack: true }, externalId: w.externalId! } : { state: "not_found", evidence: {} };
    },
    async read() {
      const all = [...videos.values()];
      const t = new Date(now).toISOString();
      return {
        items: all.map((v) => ({
          externalId: v.id, observedAt: v.publishedAt, url: `https://yt.sim/watch?v=${v.id}`, text: v.title, kind: "video", metrics: { views: v.views },
          meta: { title: v.title, description: v.description, tags: v.tags, thumbnail: `https://yt.sim/${v.id}.jpg`, stateHash: `state-${v.id}-${v.title.length}`, sameAgeViews: all.filter((x) => x.id !== v.id).map((x) => x.views), retentionPeaks: [], retentionNoise: null, readAt: t },
        })),
        cursor: {}, usage: { reads: 1 },
      };
    },
    async probe() {
      return { ok: true, detail: "ok" };
    },
  };

  // ------------------------------------------------------------------------------------------ alerts
  const alertUrl = "https://alerts.sim/hook";
  const fetchImpl = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    if (url.host === "alerts.sim") {
      ledger.alerts.push({ at: new Date(now).toISOString(), payload: init?.body ? JSON.parse(String(init.body)) : null });
      return new Response("{}", { status: 200 });
    }
    return new Response("not reachable in the simulated world", { status: 599 });
  };

  return { exp, ledger, advanceTo, adapters: [simx, simmail, simweb, simga, simyt], fetch: fetchImpl, alertUrl };
}

/** Context helper for tests that call world adapters directly. */
export const worldContext = (now: () => Date, fetch: World["fetch"]): ProviderContext => ({ fetch, baseUrl: (k) => `https://${k}.sim`, credential: async () => "sim-token", now });
