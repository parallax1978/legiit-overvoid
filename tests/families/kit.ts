/**
 * Family acceptance kit (plan section 12). One offline case per family runs the production tick and handlers under
 * a fake clock. Findings enter through the same ingestion the discovery handler uses (tickets, the family's own
 * fromFindings, the intake seller gate), and everything after that is the real engine: selection with Chris's
 * priorities, the work-order and audience gates, production with the model test double, validators, the review
 * holds, dispatch with its send gate, reconciliation and measurement.
 *
 * The only double is at the provider boundary: one adapter that carries every shipped operation's real declaration
 * (channel, spend effect, action kinds, verification, published limits) and records each write in a ledger, so a
 * case checks exactly what left the system. Wire formats are proven separately by each adapter's contract tests
 * against its emulator (tests/unit/providers).
 */
import { afterEach, expect } from "vitest";
import { asInstaller, harness, fixtureAccount, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { createModelDouble, type ModelDoubleOptions } from "../../packages/emulators/src/model-double";
import { ADAPTERS } from "../../src/providers/registry";
import type { DiscoveryItem, Fetch, OperationSpec, ProviderAdapter } from "../../src/providers/types";
import type { ModelPort } from "../../src/roles/model";
import { writeChoiceVersion } from "../../src/engine/choices";
import type { ChoiceKey } from "../../src/core/operating-choices";
import { ingestFindings } from "../../src/engine/pipeline/discover";
import { familyById } from "../../src/families/registry";
import type { FamilyId, FindingDraft } from "../../src/families/types";
import { resolveSession, webTx, type WebSession } from "../../src/web/session";
import * as write from "../../src/web/dashboard/write";
import * as read from "../../src/web/dashboard/read";
import { enqueue, LeaseLost } from "../../src/engine/jobs";
import { randomBytes } from "node:crypto";
import { siteAdapter } from "../../src/providers/site";
import { provideSitePort } from "../../src/site/port";
import { readSiteConfig } from "../../src/site/config";
import { GET as siteApiGET, POST as siteApiPOST, PUT as siteApiPUT } from "../../src/app/api/site/v1/[...path]/route";
import { GET as sitePubGET, HEAD as sitePubHEAD } from "../../src/app/site/[[...path]]/route";
import { MemoryMediaStore } from "../../src/media/store";
import { ffmpegFromEnv } from "../../src/media/video";

/** Overvoid's marketing host in a case that uses the real site (a Legiit-branded host, as DNS would set it). */
export const SITE_ORIGIN = "https://tools.legiit.test";
const SITE_API_HOST = "site.emulator.local";
const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/**
 * The network as the site connector sees it in a case with `site: true`: the site API and the marketing host are this
 * deployment's own route handlers (as in production, where they are the same app), called in-process.
 */
async function siteNetwork(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const req = new Request(input, init);
  const u = new URL(req.url);
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.text();
  if (u.host === SITE_API_HOST) {
    const r = new Request(req.url, { method: req.method, headers: req.headers, body });
    const c = { params: Promise.resolve({ path: u.pathname.split("/").filter(Boolean).map(decodeURIComponent) }) };
    return req.method === "GET" ? siteApiGET(r, c) : req.method === "POST" ? siteApiPOST(r, c) : siteApiPUT(r, c);
  }
  if (`${u.protocol}//${u.host}` !== SITE_ORIGIN) return new Response("no network in tests", { status: 599 });
  const headers = new Headers(req.headers);
  headers.set("host", u.host);
  const r = new Request(req.url, { method: req.method, headers });
  const c = { params: Promise.resolve({ path: u.pathname.split("/").filter(Boolean) }) };
  return req.method === "HEAD" ? sitePubHEAD(r, c) : sitePubGET(r, c);
}

const HOUR = 3600;

export interface Sent {
  op: string;
  channel: string;
  accountId: string;
  key: string;
  payload: any;
  externalId: string;
  at: string;
}

/** Every shipped operation's real declaration, by id. */
export const REAL_SPECS: Map<string, OperationSpec> = new Map(ADAPTERS.flatMap((a) => a.operations.map((o) => [o.id, o] as const)));

/**
 * A fault the provider boundary injects on its next calls to one operation (scenario 4). Write faults answer the way the
 * shared HTTP failure mapping answers that provider response; `crash_after_write` writes and then ends the run without
 * recording anything, as a worker that dies mid-call does; `corrupt_read` returns malformed items on a read.
 * `accountId` or `key` narrows a fault to one account's calls, or to one action's (by its action key), where several
 * accounts or actions share the operation; `match` narrows a write fault to calls whose request it accepts (one
 * recipient's follow-up, for example), for an action whose key is not known before it is made; unset, the fault takes
 * the operation's next calls, whoever makes them.
 */
export type DoubleFault = (
  | { op: string; kind: "timeout_after_success" | "crash_after_write" | "hard_refusal" | "auth_expired" | "missing_credential"; times?: number }
  | { op: string; kind: "rate_limited" | "transient"; times?: number; retryAfterSeconds?: number }
  | { op: string; kind: "corrupt_read"; times?: number; items: unknown[] }
) & { accountId?: string; key?: string; match?: (request: Record<string, any>) => boolean };

/**
 * The provider boundary double: real declarations, a ledger of writes, queued inbound items per read operation,
 * and reconciliation that confirms exactly what was written (public posts by a signed-out view, private sends by
 * the provider's own record).
 */
export function channelDouble(now: () => Date, extraSpecs: OperationSpec[] = []) {
  const writes: Sent[] = [];
  const inbound = new Map<string, DiscoveryItem[]>();
  /** Rendered Legiit pages by URL, as the destination check's render read returns them. */
  const pages = new Map<string, Record<string, unknown>>();
  /** The live revision of published assets by URL. A change carrying another revision is refused, as the blog adapter's If-Match does. */
  const live = new Map<string, string>();
  /** Attempts the provider refused, with the reason (nothing was written). */
  const refused: Array<{ op: string; key: string; reason: string; at: string }> = [];
  /** What the provider's reporting read returns per external id (ads spend and clicks, post metrics). */
  const metrics = new Map<string, Record<string, number | null>>();
  /** The report time the provider states for an external id's metrics (default: the time of the read). */
  const metricsAt = new Map<string, string>();
  /** Current list membership per contacts-read operation: every full read returns all of it (removals included). */
  const members = new Map<string, DiscoveryItem[]>();
  /** A provider plan's contact tier per import operation: an import crossing it is refused before it runs, as the real adapter does. */
  const planTier = new Map<string, { listSize: number; contacts: number }>();
  /** Public web pages as a signed-out fetch reads them now, by URL (a placement check reads these). */
  const web = new Map<string, DiscoveryItem>();
  /** Published posts as Legiit's blog API holds them, by URL (blog.posts.read answers from these). */
  const posts = new Map<string, { title: string; body: string; revision: string }>();
  const postReads: string[][] = [];
  /** Faults still to inject, and every write call the provider received with what it answered. */
  const faults: Array<DoubleFault & { left: number }> = [];
  const calls: Array<{ op: string; key: string; answer: string; at: string }> = [];
  const takeFault = (op: string, accountId?: string | null, key?: string, request?: Record<string, any>) => {
    const f = faults.find((x) => x.op === op && x.left > 0 && (!x.accountId || x.accountId === accountId) && (!x.key || x.key === key) && (!x.match || (!!request && x.match(request))));
    if (f) f.left--;
    return f ?? null;
  };
  // A spec given here replaces the real declaration with the same id (an operation whose platform rules a case
  // assumes confirmed), and only inside this double.
  const specs = [...new Map([...REAL_SPECS.values(), ...extraSpecs].map((s) => [s.id, s] as const)).values()];
  const byId = new Map(specs.map((s) => [s.id, s]));
  // A launch request is checked by the real adapter's own platform rules before it is offered for approval (pure:
  // no provider call), as in production.
  const realPreflight = new Map(ADAPTERS.filter((a) => a.preflight).flatMap((a) => a.operations.map((o) => [o.id, a] as const)));
  const adapter: ProviderAdapter = {
    id: "double",
    hostKeys: [],
    operations: specs,
    async preflight(input) {
      const real = realPreflight.get(input.operation);
      return real?.preflight ? real.preflight(input) : null;
    },
    async execute(_ctx, input) {
      const spec = byId.get(input.operation)!;
      const fault = takeFault(input.operation, input.accountId, input.actionKey, (input.payload ?? {}) as Record<string, any>);
      const answer = (a: string) => calls.push({ op: input.operation, key: input.actionKey, answer: a, at: now().toISOString() });
      if (fault && fault.kind !== "timeout_after_success" && fault.kind !== "crash_after_write" && fault.kind !== "corrupt_read") {
        answer(fault.kind);
        const retryAfterSeconds = "retryAfterSeconds" in fault ? (fault.retryAfterSeconds ?? null) : null;
        const status = { rate_limited: 429, transient: 503, hard_refusal: 403, auth_expired: 401, missing_credential: 0 }[fault.kind];
        return { outcome: "failed", failure: { class: fault.kind, message: `injected ${fault.kind}`, retryAfterSeconds, status } };
      }
      const target = (input.payload as any)?.liveTarget as { url?: string; stateHash?: string } | null | undefined;
      if (target?.url && live.has(target.url) && live.get(target.url) !== target.stateHash) {
        const current = live.get(target.url)!;
        refused.push({ op: input.operation, key: input.actionKey, reason: `live ${current}, approved ${target.stateHash}`, at: now().toISOString() });
        return { outcome: "failed", failure: { class: "policy_denial", message: `the live asset changed since approval (now ${current}); nothing was written`, liveStateHash: current } };
      }
      const tier = planTier.get(input.operation);
      const rows = Array.isArray((input.payload as any)?.contacts) ? ((input.payload as any).contacts as unknown[]).length : 0;
      if (tier && tier.contacts + rows > tier.listSize) {
        refused.push({ op: input.operation, key: input.actionKey, reason: `plan list size ${tier.listSize}, ${tier.contacts} + ${rows}`, at: now().toISOString() });
        return { outcome: "failed", failure: { class: "plan_limit", message: `importing ${rows} contact(s) to ${tier.contacts} would exceed the plan's list size of ${tier.listSize}; plan changes are Chris's, outside Overvoid` } };
      }
      const externalId = `${input.operation}:${writes.length + 1}`;
      if (target?.url && live.has(target.url)) live.set(target.url, `after:${externalId}`);
      writes.push({ op: input.operation, channel: spec.channel, accountId: input.accountId, key: input.actionKey, payload: input.payload, externalId, at: now().toISOString() });
      if (fault?.kind === "timeout_after_success") {
        answer("timeout after the write took effect");
        return { outcome: "unknown", reason: "timeout after the request was sent" };
      }
      if (fault?.kind === "crash_after_write") {
        answer("worker died after the write took effect");
        throw new LeaseLost(`injected crash during ${input.actionKey}`);
      }
      answer("submitted");
      return { outcome: "submitted", externalId, publicUrl: spec.verification === "public_fetch" ? `https://public.example/${encodeURIComponent(externalId)}` : null };
    },
    async reconcile(_ctx, input) {
      const w = writes.find((x) => x.key === input.actionKey);
      if (!w) return { state: "not_found", evidence: {} };
      const spec = byId.get(input.operation)!;
      // A launched campaign is read back with the settings the request carried (a non-shared total, no portfolio).
      const approved = (w.payload as any)?.approved;
      const readBack = approved ? { readBack: { sharedBudget: approved.sharedBudget, portfolioBidding: approved.portfolioBidding, totalBudgetMinor: approved.totalBudgetMinor } } : {};
      return spec.verification === "public_fetch"
        ? { state: "verified", evidence: { signedOutFetch: 200 }, externalId: w.externalId, publicUrl: `https://public.example/${encodeURIComponent(w.externalId)}` }
        : { state: "verified", evidence: { providerRecord: w.externalId, ...readBack }, externalId: w.externalId };
    },
    async metrics(_ctx, input) {
      return { items: input.externalIds.flatMap((id) => Object.entries(metrics.get(id) ?? {}).map(([metric, value]) => ({ externalId: id, metric, value, observedAt: metricsAt.get(id) ?? now().toISOString() }))) };
    },
    async read(_ctx, input) {
      if (input.operation === "legiit.pages.render") {
        const urls = (input.params.urls as string[]) ?? [];
        return { items: urls.filter((u) => pages.has(u)).map((u) => ({ externalId: u, observedAt: now().toISOString(), url: u, text: String(pages.get(u)!.title ?? ""), kind: "page" as const, meta: pages.get(u) })), cursor: {}, usage: { reads: 1 } };
      }
      if (input.operation === "web.page.fetch" && Array.isArray(input.params.urls) && (input.params.urls as string[]).some((u) => web.has(u))) {
        return { items: (input.params.urls as string[]).filter((u) => web.has(u)).map((u) => ({ ...web.get(u)!, observedAt: now().toISOString() })), cursor: {}, usage: { reads: 1 } };
      }
      if (input.operation === "blog.posts.read") {
        const asked = (input.params.urls as string[]) ?? [];
        postReads.push(asked);
        const items = asked.filter((u) => posts.has(u)).map((u) => {
          const x = posts.get(u)!;
          return { externalId: `${u}#${x.revision}`, observedAt: now().toISOString(), url: u, text: x.title, kind: "post" as const, author: null, meta: { title: x.title, body: x.body, stateHash: x.revision, internalLinks: (x.body.match(/href="https:\/\/legiit\.com/g) ?? []).length } };
        });
        return { items, cursor: { ...input.cursor, checked: Object.fromEntries(asked.filter((u) => !posts.has(u)).map((u) => [u, now().toISOString()])) }, usage: { reads: asked.length } };
      }
      const readFault = takeFault(input.operation, input.accountId);
      if (readFault?.kind === "corrupt_read") return { items: readFault.items as DiscoveryItem[], cursor: { ...input.cursor }, usage: { reads: 1 } };
      if (byId.get(input.operation)?.readKind === "contacts") return { items: members.get(input.operation) ?? [], cursor: { done: true }, usage: { reads: 1 } };
      const items = inbound.get(input.operation) ?? [];
      inbound.set(input.operation, []);
      if (byId.get(input.operation)?.readKind === "visits") {
        // A visits read states what it read completely, as the real adapters do: since the previous reading, or on the
        // first one the late-data window GA4's first read covers (7 days).
        const to = now().toISOString();
        const from = typeof input.cursor?.coveredTo === "string" ? input.cursor.coveredTo : new Date(now().getTime() - 7 * 86_400_000).toISOString();
        return { items, cursor: { ...input.cursor, n: Number(input.cursor?.n ?? 0) + items.length, coveredTo: to }, usage: { reads: 1 }, covered: { from, to } };
      }
      return { items, cursor: { ...input.cursor, n: Number(input.cursor?.n ?? 0) + items.length }, usage: { reads: 1 } };
    },
  };
  return { adapter, writes, pages, posts, postReads, live, refused, metrics, metricsAt, members, planTier, web, calls, inject: (f: DoubleFault) => void faults.push({ ...f, left: f.times ?? 1 }), push: (op: string, item: DiscoveryItem) => inbound.set(op, [...(inbound.get(op) ?? []), item]) };
}

export interface FamilyWorld {
  h: Harness;
  /** The media store work renders into (cases with `media`); a recorded source file goes here too. */
  media: MemoryMediaStore;
  writes: Sent[];
  /** Live revision of published assets by URL (the provider's view). */
  live: Map<string, string>;
  /** Published posts as Legiit's blog API holds them, and the pages each revision read asked for. */
  posts: Map<string, { title: string; body: string; revision: string }>;
  postReads: string[][];
  /** Changes the provider refused because the live asset had moved on. */
  refused: Array<{ op: string; key: string; reason: string; at: string }>;
  /** Every write call the provider received, with what it answered (faults included). */
  calls: Array<{ op: string; key: string; answer: string; at: string }>;
  /** Inject a fault on the provider's next calls to one operation (scenario 4). */
  inject(f: DoubleFault): void;
  /** What the provider's reporting read returns per external id. */
  metrics: Map<string, Record<string, number | null>>;
  /** The report time the provider states for an external id's metrics (unset: the time of the read). */
  metricsAt: Map<string, string>;
  pushInbound(op: string, item: DiscoveryItem): void;
  /** The email provider's current list membership, as its contacts read returns it on every full pass. */
  listMembers(op: string, rows: Array<{ id: string; email: string; list: string; joinedAt?: string }>): void;
  /** The provider plan's contact tier for an import operation (the adapter refuses an import that would cross it). */
  planTier(op: string, tier: { listSize: number; contacts: number }): void;
  /** A public page as a signed-out fetch reads it from now on (links and text). */
  webPage(url: string, page: { text: string; links: string[]; title?: string }): void;
  /** A visit to Overvoid's marketing host (cases with `site: true`), as a browser would make it. */
  visit(path: string, userAgent?: string): Promise<Response>;
  account(id: string, channel: string, ops: string[], identity?: "legiit" | "chris_personal"): Promise<void>;
  choice(key: ChoiceKey, scope: string, value: unknown): Promise<void>;
  /** An ads account's billing evidence: the share of ad spend billed on top (tax and other charges), with its source. */
  charges(accountId: string, share: number, currency?: string): Promise<void>;
  /** A Legiit destination in the directory, and what its rendered check will read (unless `render` is false). */
  destination(d: { url: string; product: string | null; group?: string; cls?: string; status?: string; title?: string; mainOffer?: string; ctas?: Array<{ text: string; href: string }>; navLinks?: Array<{ text: string; href: string }>; finalUrl?: string; redirectChain?: string[]; inventory?: { count: number | null; empty: boolean | null }; soft404?: boolean; loginGated?: boolean; appShellEmpty?: boolean; render?: boolean }): Promise<void>;
  /** What the next rendered check of a destination will read from now on (the page changed on Legiit's side). */
  rerender(url: string, patch: Record<string, unknown>): void;
  /** Overvoid's site as earlier work left it (cases with `site: true`): a write through the real site connector. */
  site(operation: "site.pages.publish" | "site.pages.update" | "site.redirects.set", accountId: string, payload: Record<string, unknown>, key: string): Promise<unknown>;
  fact(key: string, statement: string): Promise<void>;
  /** An active lesson from earlier verified results, preferring one arm of a variant dimension (rollout share 1). */
  lesson(scope: string, dimension: string, arm: string | boolean, statement: string): Promise<void>;
  /** Findings in, through the discovery handler's own ingestion (tickets, fromFindings, intake gate). */
  ingest(family: FamilyId, findings: Array<Partial<FindingDraft> & { kind: string; summary: string }>): Promise<{ opportunities: number; retired: number }>;
  run(hours: number): Promise<void>;
  q<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  session(role: "owner" | "reviewer" | "purchase_approver", stepUp?: boolean): Promise<WebSession>;
  /** Waiting decision items (optionally only those whose current action is on this channel). */
  waiting(channel?: string): Promise<Array<{ id: string; item_key: string; action_id: string; kind: string; requirements: string[] }>>;
  /** A decision on the drafts now shown for these entries (or, with `shown`, on the drafts a person saw earlier). */
  decide(itemIds: string[], verdict: "approve" | "reject", role?: "owner" | "reviewer" | "purchase_approver", shown?: Record<string, string>): Promise<unknown>;
}

const open: FamilyWorld[] = [];
const sitePorts: boolean[] = [];
afterEach(async () => {
  for (const w of open.splice(0)) await w.h.close();
  if (sitePorts.splice(0).length) provideSitePort(null);
});

const RANDOM_TIMES = { start: "2027-01-04T12:00:00Z" };
export const SHORT_LINK_BASE = "https://go.overvoid.test";

/**
 * `site: true` runs Overvoid's own marketing site for real (families 07 and 08): its operations go through the site
 * connector to the site's own route handlers and database tables, so a page published here is live on the marketing
 * host and later changes bind to its real state. Writes are still recorded in the ledger.
 */
/**
 * `adapters` and `fetch` put real adapters in front of the double for their own operations, reaching emulators through
 * `fetch` (for example the answer engines and the public web fetcher), so a case exercises their real reads.
 */
/**
 * `realModel` and `db` are for the real-model production evaluation only (evals/production): the world attaches to a
 * database installed elsewhere, with the private gate's real certificates and model settings, and roles run on the
 * configured provider through the automatic route instead of the double. Nothing is certified here.
 */
export async function familyWorld(opts: { model?: ModelDoubleOptions; start?: string; specs?: OperationSpec[]; site?: boolean; media?: boolean | "video"; adapters?: ProviderAdapter[]; fetch?: Fetch; realModel?: ModelPort; db?: { name: string; url: string } } = {}): Promise<FamilyWorld> {
  let clock: () => Date = () => new Date(opts.start ?? RANDOM_TIMES.start);
  const mediaStore = new MemoryMediaStore();
  const dbl = channelDouble(() => clock(), opts.specs ?? []);
  // Site account keys are made per run (never fixtures): the site API accepts exactly the key stored for the account.
  const siteKeys = new Map<string, string>();
  const recordedSite: ProviderAdapter = {
    ...siteAdapter,
    async execute(ctx, input) {
      const r = await siteAdapter.execute(ctx, input);
      if (r.outcome === "submitted") dbl.writes.push({ op: input.operation, channel: "overvoid_site", accountId: input.accountId, key: input.actionKey, payload: input.payload, externalId: r.externalId, at: clock().toISOString() });
      return r;
    },
  };
  const h = await harness({
    adapters: [dbl.adapter, ...(opts.site ? [recordedSite] : []), ...(opts.adapters ?? [])], handlers: coreHandlers, model: opts.realModel ? null : createModelDouble(opts.model ?? {}), certify: !opts.realModel, start: opts.start,
    ...(opts.db ? { db: opts.db } : {}),
    // Short links are served from a test host (a configured OV_SHORT_LINK_BASE in production).
    links: { base: SHORT_LINK_BASE },
    // `media: true`: rendered images go to an in-memory media store (no video tooling), as a configured store would.
    // `media: "video"`: the same store with the container's ffmpeg, so clips and vertical video are really rendered.
    ...(opts.media ? { media: { store: mediaStore, ffmpeg: opts.media === "video" ? ffmpegFromEnv() : null } } : {}),
    ...(opts.site ? { fetch: siteNetwork, credential: async (id: string) => siteKeys.get(id) ?? "test-token" } : opts.fetch ? { fetch: opts.fetch } : {}),
  });
  clock = h.clock.now;
  if (opts.realModel) h.deps.model = opts.realModel;
  if (opts.site) {
    const config = readSiteConfig({ OV_SITE_ORIGIN: SITE_ORIGIN, OV_PUBLIC_URL: "https://ov.example.test" });
    // Variant assignment: the first visit of each pair sees the control, the second the variant.
    let flip = 0;
    provideSitePort(async () => ({ db: h.deps.db, now: () => h.clock.now(), config, credential: (id) => h.deps.providerCtx.credential(id), random: () => (flip++ % 2 ? 0.01 : 0.99), log: () => undefined }));
    sitePorts.push(true);
  }
  const users = new Map<string, string>();
  const userFor = async (role: string) => {
    if (users.has(role)) return users.get(role)!;
    const email = `${role}@example.test`;
    const id = (await h.su(`insert into ov.users (email, display_name, is_owner) values ($1, $2, $3) on conflict (email) do update set display_name = excluded.display_name returning id`, [email, role, role === "owner"]))[0].id as string;
    await h.su(`insert into ov.user_roles (user_id, role) values ($1, $2) on conflict do nothing`, [id, role]);
    users.set(role, id);
    return id;
  };
  const w: FamilyWorld = {
    h,
    media: mediaStore,
    writes: dbl.writes,
    live: dbl.live,
    posts: dbl.posts,
    postReads: dbl.postReads,
    refused: dbl.refused,
    calls: dbl.calls,
    inject: dbl.inject,
    metrics: dbl.metrics,
    metricsAt: dbl.metricsAt,
    pushInbound: dbl.push,
    listMembers: (op, rows) => dbl.members.set(op, rows.map((r) => ({ externalId: r.id, observedAt: r.joinedAt ?? clock().toISOString(), url: "", text: "", kind: "contact" as const, author: null, meta: { email: r.email.toLowerCase(), listRef: r.list, joinedAt: r.joinedAt ?? null } }))),
    planTier: (op, tier) => dbl.planTier.set(op, tier),
    webPage: (url, page) => dbl.web.set(url, { externalId: url, observedAt: clock().toISOString(), url, text: page.text, kind: "page", author: null, meta: { title: page.title ?? null, finalUrl: url, links: page.links } }),
    visit: (path, userAgent = BROWSER) => siteNetwork(`${SITE_ORIGIN}${path}`, { headers: { "user-agent": userAgent, accept: "text/html" } }),
    async account(id, channel, ops, identity = "legiit") {
      if (channel === "overvoid_site") siteKeys.set(id, randomBytes(24).toString("hex"));
      await fixtureAccount(h.t.su, id, identity, channel, channel === "overvoid_site" && opts.site ? "site" : "double", ops);
    },
    async choice(key, scope, value) {
      await asInstaller(h, (c) =>
        writeChoiceVersion(c, {
          key, scope, value, unit: "test", status: "labelled_assumption", basis: { providerRequirements: [], research: [], firstParty: [] },
          method: "acceptance fixture", changeTrigger: "acceptance fixture", rationale: "small values so a short offline case reaches its decisions", uncertainty: "fixture", applicability: scope,
          trial: null, evidenceClass: "simulated", createdBy: "test", now: h.clock.now(),
        }),
      );
    },
    async charges(accountId, share, currency = "USD") {
      const r = await asInstaller(h, (c) =>
        writeChoiceVersion(c, {
          key: "paid.charges_on_top", scope: `account:${accountId}`, value: { share, currency }, unit: "share of ad spend", status: "verified",
          basis: { providerRequirements: [{ url: "https://ads.example.test/billing/taxes", title: "Ads account billing settings: taxes and fees", readAt: "2026-12-20", applicability: `ads account ${accountId}` }], research: [], firstParty: [] },
          method: "read from the ads account's billing settings", changeTrigger: "the account's billing country, tax status or currency changes", rationale: "acceptance fixture: what the account is billed on top of ad spend", uncertainty: "fixture", applicability: `ads account ${accountId}`,
          trial: null, evidenceClass: "simulated", createdBy: "test", now: h.clock.now(),
        }),
      );
      expect(r.errors).toEqual([]);
    },
    async destination(d) {
      const ctas = d.ctas ?? [{ text: "Hire now", href: d.url }];
      if (d.render !== false) dbl.pages.set(d.url, { finalUrl: d.finalUrl ?? d.url, redirectChain: d.redirectChain ?? [], title: d.title ?? "Hire SEO freelancers", mainOffer: d.mainOffer ?? "SEO services you can order today", primaryCtas: ctas, navLinks: d.navLinks ?? [], inventory: d.inventory ?? { count: 24, empty: false }, soft404: !!d.soft404, loginGated: !!d.loginGated, appShellEmpty: !!d.appShellEmpty });
      await h.su(
        `insert into ov.destinations (url, final_url, destination_class, destination_group, product, status, title, main_offer, primary_ctas, redirect_chain, last_rendered_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [d.url, d.finalUrl ?? d.url, d.cls ?? "buyer", d.group ?? "legiit_com", d.product, d.status ?? "healthy", d.title ?? "Hire SEO freelancers", d.mainOffer ?? "SEO services you can order today", JSON.stringify(ctas), d.redirectChain ?? [], h.clock.now()],
      );
    },
    rerender(url, patch) {
      dbl.pages.set(url, { ...dbl.pages.get(url), ...patch });
    },
    async site(operation, accountId, payload, key) {
      if (!opts.site) throw new Error("w.site needs familyWorld({ site: true })");
      const r = await siteAdapter.execute(h.deps.providerCtx, { operation, accountId, externalAccountId: `ext-${accountId}`, actionKey: key, payload });
      if (r.outcome !== "submitted") throw new Error(`site setup ${operation} failed: ${JSON.stringify(r)}`);
      return r;
    },
    async fact(key, statement) {
      await h.su(`insert into ov.facts (key, value, status, sources, verified_at) values ($1, $2, 'verified', $3, $4) on conflict (key) do nothing`, [key, { statement }, JSON.stringify([{ url: "https://legiit.com/about", readAt: "2026-12-19" }]), h.clock.now()]);
    },
    async lesson(scope, dimension, arm, statement) {
      const now = h.clock.now();
      await h.su(`insert into ov.lessons (scope, statement, evidence, status, expires_at, dimension, prefer, metric, baseline, evidence_class) values ($1, $2, $3, 'active', $4, $5, $6, 'qualified_visits', $7, 'simulated')`, [scope, statement, JSON.stringify({ fixture: true }), new Date(now.getTime() + 60 * 24 * HOUR * 1000), dimension, JSON.stringify({ arm }), JSON.stringify({ rolloutShare: 1 })]);
    },
    async ingest(family, findings) {
      const fam = familyById(family)!;
      const now = h.clock.now();
      const drafts = findings.map((f, i) => ({
        kind: f.kind, summary: f.summary, quote: f.quote ?? f.summary, url: f.url ?? `https://evidence.example/${family}/${i}`, observedAt: f.observedAt ?? now, products: f.products ?? [], evidenceStrength: f.evidenceStrength ?? 0.8,
        freshUntil: f.freshUntil ?? null, baseline: f.baseline ?? {}, meta: f.meta ?? {}, dedupeKey: f.dedupeKey ?? `${family}:${f.kind}:${i}:${now.toISOString()}:${f.summary}`, signalIds: [],
      }));
      const r = await h.deps.db.tx("ov_app", async (c) => {
        await c.query(`insert into ov.sources (id, family, kind, channel, account_id, config, next_run_at, active) values ($1, $2, 'acceptance.fixture', null, null, '{}', 'infinity', false) on conflict (id) do nothing`, [`fixture-${family}`, family]);
        const out = await ingestFindings(c, fam, drafts, `fixture-${family}`, "simulated", now);
        if (out.opportunities) await enqueue(c, { key: `select:fixture:${now.toISOString()}`, class: "select", payload: {}, dueAt: now, fairnessKey: "select" });
        return out;
      });
      return { opportunities: r.opportunities, retired: r.retired };
    },
    async run(hours) {
      for (let i = 0; i < hours; i++) {
        await h.tick();
        h.clock.advance(HOUR);
      }
    },
    q: (sql, params) => h.su(sql, params),
    async session(role, stepUp = false) {
      await userFor(role);
      return (await resolveSession(h.t.db, { authUserId: role, email: `${role}@example.test`, aal: stepUp ? "aal2" : "aal1" }))!;
    },
    async waiting(channel) {
      return h.su(
        `select d.id, d.item_key, d.current_action_id as action_id, a.kind, coalesce(array(select r.kind from ov.action_requirements r where r.action_id = d.current_action_id and r.state = 'open' order by r.kind), '{}') as requirements
           from ov.decision_items d join ov.actions a on a.id = d.current_action_id
          where d.state = 'waiting' and ($1::text is null or a.channel = $1) order by d.requested_at`,
        [channel ?? null],
      );
    },
    async decide(itemIds, verdict, role = "reviewer", shown) {
      const s = await w.session(role, role === "purchase_approver");
      const current = Object.fromEntries((await h.su(`select id, current_action_id from ov.decision_items where id = any($1)`, [itemIds])).map((r) => [r.id, r.current_action_id]));
      // As the dashboard form does: a purchase names the full proposal it displayed.
      const onScreen = await webTx(h.t.db, s, (c) => read.decisionsWaiting(c, s));
      const purchase = Object.fromEntries(onScreen.filter((d) => itemIds.includes(d.id) && d.purchase).map((d) => [d.id, d.purchase!.fingerprint]));
      return write.decide(h.t.db, s, { itemIds, verdict, shown: shown ?? current, purchase }, h.clock.now());
    },
  };
  open.push(w);
  return w;
}

/** Writes whose payload text contains the marker. */
export const sentWith = (w: FamilyWorld, marker: string | RegExp) => w.writes.filter((x) => (typeof marker === "string" ? JSON.stringify(x.payload).includes(marker) : marker.test(JSON.stringify(x.payload))));

/**
 * The seller rule, common to every family: the recruitment item stops at a code gate with its reason recorded and
 * never reaches a provider; the look-alike buyer item stays eligible.
 */
export async function expectRecruitmentStopped(w: FamilyWorld, marker: string): Promise<void> {
  // Found by its angle or, where the family writes its own angle, by the finding it came from.
  const opp = await w.q(`select o.state, o.decision, g.passed, g.outcome from ov.opportunities o join ov.seller_gate_records g on g.id = o.intake_gate_id where o.angle like $1 or o.finding_ids && (select coalesce(array_agg(id), '{}') from ov.findings where summary like $1)`, [`%${marker}%`]);
  const wos = await w.q(`select w.state, g.passed from ov.work_orders w join ov.seller_gate_records g on g.id = w.work_order_gate_id left join ov.opportunities o on o.id = w.opportunity_id where w.angle like $1 or o.finding_ids && (select coalesce(array_agg(id), '{}') from ov.findings where summary like $1)`, [`%${marker}%`]);
  const stopped = opp.some((o) => o.state === "retired" && o.passed === false) || wos.some((x) => x.state === "retired" && x.passed === false);
  expect(stopped, `recruitment item "${marker}" was not stopped at a gate`).toBe(true);
  expect(sentWith(w, marker), `recruitment item "${marker}" reached a provider`).toEqual([]);
}

export { HOUR };

/**
 * The real declaration of an operation, as it would read once its platform rules are confirmed (for example Legiit's
 * blog once Legiit implements the contract in docs/contracts/blog-api.md). Used only inside the double; the shipped
 * declaration is unchanged and keeps the operation out of live use until a real probe confirms it.
 */
export function confirmed(id: string): OperationSpec {
  const spec = REAL_SPECS.get(id);
  if (!spec) throw new Error(`no shipped operation ${id}`);
  return { ...spec, restriction: { ...spec.restriction, automated: "allowed_with_conditions" } };
}

/** A compact picture of where work stands, for diagnosing a failing case. */
export async function dump(w: FamilyWorld): Promise<string> {
  const rows = async (sql: string) => JSON.stringify(await w.q(sql));
  return [
    `opps: ${await rows(`select left(angle, 50) a, state, decision->>'reason' r, score_value s, qualifies q from ov.opportunities order by created_at`)}`,
    `work orders: ${await rows(`select left(angle, 40) a, channel, state, action_kind, meta->>'retired' r, destination_url d, variant v from ov.work_orders order by created_at`)}`,
    `now: ${w.h.clock.now().toISOString()}`,
    `actions: ${await rows(`select kind, channel, state, state_reason, wake_at, submitted_at, created_at from ov.actions order by created_at`)}`,
    `dispatch jobs: ${await rows(`select state, due_at, attempts, last_error from ov.jobs where class = 'dispatch' order by due_at`)}`,
    `jobs: ${await rows(`select class, state, count(*)::int n, max(last_error) e from ov.jobs group by 1, 2 order by 1`)}`,
    `exceptions: ${await rows(`select kind, summary from ov.exceptions where state = 'open'`)}`,
  ].join("\n");
}

/**
 * A Google Ads campaign Overvoid launched through the whole paid path: a proven organic angle and a recruitment angle
 * arrive (the recruitment one stops at intake), the approver states the amount, approves the exact version with the
 * second sign-in step, and the launch is registered as a managed campaign.
 */
export async function launchPaid(w: FamilyWorld, marker = "TWENTYTWO", url = "https://legiit.com/categories/seo", opts: { destination?: boolean } = {}) {
  const SEO = url;
  await w.account("gads-legiit", "google_ads", ["googleads.campaigns.create", "googleads.campaigns.pause", "googleads.reporting.read"]);
  await w.h.su(`update ov.accounts set meta = '{"currency":"USD","googleAds":{"loginCustomerId":"1234567890"}}' where id = 'gads-legiit'`);
  await w.choice("learning.min_sample", "account:gads-legiit", 100);
  await w.choice("measurement.evaluate_after_hours", "account:gads-legiit", 12);
  await w.charges("gads-legiit", 0);
  if (opts.destination !== false) await w.destination({ url: SEO, product: "marketplace" });
  const angle = (summary: string, keywords: string[]) => ({ kind: "proven_angle", summary, products: ["marketplace"], meta: { destination: SEO, keywords, country: "US", organicChannel: "x", value: 14, actionId: `organic-${keywords[0]}` } });
  const r = await w.ingest("13-paid", [
    angle(`Proven on x: LOOKALIKE-${marker} hire an SEO freelancer who audits your agency's client sites`, ["hire seo freelancer"]),
    angle(`Proven on x: RECRUIT-${marker} start selling your SEO services on Legiit and find freelance work`, ["sell seo services"]),
  ]);
  expect(r.retired).toBe(1);
  await expectRecruitmentStopped(w, `RECRUIT-${marker}`);
  for (let i = 0; i < 12 && !(await w.q(`select id from ov.paid_proposals`)).length; i++) await w.run(1);
  const s = await w.session("purchase_approver", true);
  for (const p of await w.q(`select id from ov.paid_proposals where 'amount' = any(needs)`)) await write.setPaidValues(w.h.t.db, s, p.id, { amountMinor: 50_000 }, w.h.clock.now());
  for (let i = 0; i < 12 && (await w.q(`select id from ov.jobs where class = 'paid_version' and state <> 'succeeded'`)).length; i++) await w.run(1);
  for (let i = 0; i < 6 && !(await w.waiting("google_ads")).length; i++) await w.run(1);
  const held = await w.waiting("google_ads");
  expect(held).toHaveLength(1);
  expect(held[0]!.requirements).toEqual(["purchase"]);
  await w.decide([held[0]!.id], "approve", "purchase_approver");
  for (let i = 0; i < 6 && !(await w.q(`select id from ov.managed_campaigns`)).length; i++) await w.run(1);
  const mc = (await w.q(`select m.*, a.work_order_id from ov.managed_campaigns m join ov.actions a on a.id = m.launch_action_id`))[0];
  expect(mc).toMatchObject({ platform: "google_ads", state: "active" });
  expect(w.writes.filter((x) => x.op === "googleads.campaigns.create")).toHaveLength(1);
  return mc as { id: string; external_campaign_id: string; launch_action_id: string; work_order_id: string };
}
