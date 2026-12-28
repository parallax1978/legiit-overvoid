/**
 * The shortest setup from a clean installation (docs/OWNER-GUIDE.md, "Your first day"), exercised as an owner
 * does it. Nothing the case proves is seeded: an empty database gets the normal migrations from the deploy command
 * (`pnpm overvoid:deploy`), and every later step goes through the owner-facing functions the dashboard, the sign-in
 * routes and the deploy call. Providers are emulators and doubles; this proves the software path, never real access.
 *
 * First-channel prerequisites (here the first channel is cold email outreach from a Google mailbox):
 * 1. deploy with OV_OWNER_EMAIL, OV_MODEL_CANDIDATES and OV_ALERT_URL (the scheduled private gate certifies the chosen
 *    model; the owner is provisioned; alerts go to the destination);
 * 2. sign in, connect the mailbox with Google, bind it and grant its operations (its read-only checks run at the next
 *    pulse; activation follows);
 * 3. because the first channel is outreach: the sender identity (Settings → Brand and sender).
 * Optional, for page discovery through the AI answer panel: an answer engine's key on its own card under
 * Accounts, its grant, and the model to ask it with (Accounts → AI providers and models). Legiit's public
 * sitemap supplies the categories the panel asks about with no account at all. Staff URL lists stay empty throughout.
 *
 * What the owner sees while a setting is missing: one "Needs attention" item naming it and where to set it, and the
 * setting's own line saying what waits. Only the work that reads it waits; nothing is asked of a provider for it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { deploy } from "../../src/deploy/deploy";
import type { AuthorizedTarget } from "../../src/deploy/types";
import { systemClock } from "../../src/core/types";
import { FakeClock, harness, type Harness } from "../support/harness";
import { emptyDb, hostDouble, installVaultDouble, withProcessEnv, type EmptyDb } from "../support/commissioning";
import { FakeOAuth } from "../support/fake-oauth";
import { channelDouble } from "../families/kit";
import { coreHandlers } from "../../src/engine/handlers";
import { createModelDouble, MODEL_DOUBLE_ID } from "../../packages/emulators/src/model-double";
import { createRouter } from "../../packages/emulators/src/router";
import { createWebEmulator } from "../../packages/emulators/src/web";
import { createAnswerEngineEmulator } from "../../packages/emulators/src/ai-answers";
import { createLegiitEmulator } from "../../packages/emulators/src/legiit";
import { aiAnswersAdapter } from "../../src/providers/ai-answers";
import { webAdapter } from "../../src/providers/web";
import { legiitAdapter } from "../../src/providers/legiit";
import { GATE_ORDER } from "../../src/gate/runner";
import { SIGN_INS, type SignInId } from "../../src/connections/catalog";
import { vaultSecretStore } from "../../src/connections/secret-store";
import { oauthClientFromEnv } from "../../src/connections/config";
import { createCredentialResolver } from "../../src/connections/resolver";
import { bindCandidate, completeConnect, listCandidates, startConnect, storeApiKey, type ConnectContext } from "../../src/connections/service";
import { resolveSession, webTx, type WebSession } from "../../src/web/session";
import * as write from "../../src/web/dashboard/write";
import * as read from "../../src/web/dashboard/read";
import { GET as pulseRoute } from "../../src/app/api/tick/route";
import { POST as recoverRoute } from "../../src/app/api/recover/route";
import type { ProviderAdapter } from "../../src/providers/types";

// The durable runtime's start, as a ledger (as in scenario 8): the deploy's own pulse claims jobs that the harness's
// pulses run once their lease lapses.
vi.mock("workflow/api", async (importOriginal) => ({ ...(await importOriginal<object>()), start: async () => ({ runId: "run-ledger" }) }));

const HOUR = 3600;
const clock = new FakeClock(Date.parse("2027-01-04T12:00:00Z"));
const realNow = systemClock.now;
beforeAll(() => {
  systemClock.now = () => clock.now();
});
afterAll(() => {
  systemClock.now = realNow;
});

let h: Harness | undefined;
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  await h?.close().catch(() => undefined);
  h = undefined;
  for (const f of cleanup.splice(0).toReversed()) await f().catch(() => undefined);
});

const APP = "https://overvoid-staging.example.test";
const ALERT = "https://alerts.example.test/hooks/overvoid-test-only";
const OWNER = "owner@example.test";
/** Made-up values standing in for what the owner pastes or chooses; none is a real key or model name. */
const ANSWER_KEY = "answer-engine-key-for-tests-only";
const PANEL_MODEL = "example-search-model-1";
const SENDER = { name: "Legiit", postalAddress: "100 Example Avenue, Springfield, IL 62701, USA", replyAddress: "outreach@legiit.example" };
const RATES = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../../config/cost-rates.json"), "utf8")) as unknown;
const routes = {
  "GET /api/tick": (req: Request, env: Record<string, string>) => withProcessEnv(env, () => pulseRoute(req)),
  "POST /api/recover": (req: Request, env: Record<string, string>) => withProcessEnv(env, () => recoverRoute(req)),
};
const target = (db: EmptyDb): AuthorizedTarget => ({ env: "staging", host: "vercel", project: { id: "prj_staging1", name: "legiit-overvoid-staging", accountId: "team_overvoid" }, plan: "pro", databaseRef: db.name, appUrl: APP, domains: ["legiit-overvoid-staging.vercel.app"] });
/** The sign-in settings on the host (made-up client ids), as the connect routes read them. */
const ENV: Record<string, string> = { OV_PUBLIC_URL: APP, OV_STATE_SECRET: "state-secret-for-tests-".padEnd(40, "x") };
for (const id of Object.keys(SIGN_INS)) {
  ENV[`OV_OAUTH_${SIGN_INS[id as SignInId].envKey}_CLIENT_ID`] = `${id}-client-id`;
  ENV[`OV_OAUTH_${SIGN_INS[id as SignInId].envKey}_CLIENT_SECRET`] = `${id}-client-secret`;
}

// Pages on the open web that nobody lists. The answer engine cites and consults them.
const GUIDE = "https://agencyguide.example.org/seo-vendors";
const SHOW = "https://agencyshow.example.com/";
const HIKING = "https://trails.example.com/best";
const list = (items: Array<[string, string]>) => `<ul>${items.map(([href, text]) => `<li><a href="${href}">${text}</a> listed</li>`).join("")}</ul>`;
const html = (title: string, body: string) => `<!doctype html><html lang="en"><head><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
const PAGES: Record<string, string> = {
  [GUIDE]: html("Where agencies hire SEO help", `<p>Marketing agencies and small businesses ask us where to hire SEO help. These are the vendors our readers use.</p>${list([["https://vendor-one.example/", "Vendor One"], ["https://vendor-two.example/", "Vendor Two"], ["https://vendor-three.example/", "Vendor Three"], ["https://vendor-four.example/", "Vendor Four"], ["https://vendor-five.example/", "Vendor Five"]])}<p>Suggest a vendor to <a href="mailto:editor@agencyguide.example.org">our editor</a>. Agency Guide, 1200 Main Street, Austin, TX 78701, USA.</p>`),
  [SHOW]: html("The Agency Operators Podcast", `<p>A weekly podcast for marketing agencies on hiring SEO freelancers, pricing and fulfilment.</p><p>We are now booking guests for next season. Guest pitches go to <a href="mailto:bookings@agencyshow.example.com">our producer</a>.</p><p>Agency Operators Media, 200 Example Street, Springfield, IL 62701, USA.</p>`),
  [HIKING]: html("The best hiking trails near Boise", `<p>Our favourite walks for a weekend away.</p>${list([["https://trail-one.example/", "Ridge Trail"], ["https://trail-two.example/", "River Walk"], ["https://trail-three.example/", "Lake Loop"], ["https://trail-four.example/", "Pine Path"], ["https://trail-five.example/", "Summit Track"]])}<p>Tips to <a href="mailto:walks@trails.example.com">walks@trails.example.com</a>. Trails, 500 Example Way, Boise, ID 83702, USA.</p>`),
};

describe("clean installation: the shortest setup", () => {
  it("deploys to an empty database, is set up only through owner-facing steps, discovers an unlisted page and routes each pitch to its approval path", async () => {
    // ---- The emulated outside world: Legiit's public site, the open web and one answer engine.
    const router = createRouter();
    const legiit = createLegiitEmulator({ now: () => clock.now() });
    legiit.addCategory({ slug: "seo", name: "SEO", description: "Rank higher with vetted SEO services.", subcategories: [] });
    router.register(legiit.host, legiit.handle);
    const web = createWebEmulator({ now: () => clock.now() });
    for (const [url, page] of Object.entries(PAGES)) {
      router.register(new URL(url).host, web.handle);
      web.site(new URL(url).host);
      web.page(url, page);
    }
    const emu = createAnswerEngineEmulator({
      keys: { openai: ANSWER_KEY },
      answer: () => ({ text: "Agencies hire SEO help through vendor guides and marketplaces.", cited: [{ url: `${GUIDE}?utm_source=chatgpt.com`, title: "Where agencies hire SEO help" }], consulted: [SHOW, HIKING] }),
    });
    router.register(emu.hosts.openai, emu.handlers.openai);
    const oauth = new FakeOAuth();

    // ---- 1. Deploy: normal migrations on an empty database, the owner, the model candidates and the alert destination.
    const db = await emptyDb();
    cleanup.push(() => db.drop());
    await installVaultDouble(db);
    expect(await db.q(`select count(*)::int n from pg_namespace where nspname = 'ov'`)).toEqual([{ n: 0 }]);
    const host = hostDouble({ project: { id: "prj_staging1", name: "legiit-overvoid-staging", accountId: "team_overvoid", domains: ["overvoid-staging.example.test", "legiit-overvoid-staging.vercel.app"] }, appUrl: APP, routes });
    const report = await deploy(
      { env: "staging", authorized: target(db), adminDatabaseUrl: db.url, runtimeDatabaseUrl: db.url, runtimeEnv: { OV_DB_POOL_MAX: "2" }, cronSecret: null, recoveryToken: null, alertUrl: ALERT, ownerEmail: OWNER, modelCandidates: MODEL_DOUBLE_ID, costRates: RATES, revision: "rev-1" },
      { host, now: () => clock.now(), fetch: host.fetch, log: () => undefined },
    );
    expect(report.ok).toBe(true);
    // Pending after deploy: activation (no account granted yet). Not the optional settings, not every channel.
    expect(report.pending.join("\n")).not.toMatch(/model candidates|alert destination|outreach\.sender|ai\.panel\.models|app-only/i);
    expect(report.stages.find((s) => s.key === "activated")).toMatchObject({ state: "pending", waitingOn: "an account grant" });

    // The running installation: the app's pulses over the same database, with emulators behind every provider host and
    // credentials resolved from the vault as in production. The model port stands in for the configured provider; the
    // case gives the gate no certificate: the scheduled gate certifies the chosen candidate itself.
    const dbl = channelDouble(() => clock.now());
    const legiitSitemap: ProviderAdapter = { ...legiitAdapter, operations: legiitAdapter.operations.filter((o) => o.id === "legiit.sitemap.read") };
    let credential: (key: string) => Promise<string | null> = async () => null;
    h = await harness({ adapters: [dbl.adapter, aiAnswersAdapter, webAdapter, legiitSitemap], handlers: coreHandlers, model: null, env: "staging", db, start: clock.now().toISOString(), fetch: router.fetch, credential: (k) => credential(k), links: { base: APP },
      // The gateway's web search answers and finds nothing here: what it finds is web-search.test.ts's subject.
      search: { search: async (q) => ({ askedAs: q.query, engine: "test search", modelId: null, reference: null, costUsd: null, hits: [] }) } });
    const hh = h;
    hh.deps.model = createModelDouble();
    const store = vaultSecretStore(hh.deps.db);
    credential = createCredentialResolver({ db: hh.deps.db, clock: hh.clock, store, fetch: oauth.fetch, client: (s) => oauthClientFromEnv(ENV, s), envClass: "other", log: () => undefined });
    const x: ConnectContext = { db: hh.deps.db, clock: hh.clock, store, fetch: oauth.fetch, env: ENV, envClass: "other", log: () => undefined };
    const run = async (hours: number) => {
      for (let i = 0; i < hours; i++) {
        await hh.tick();
        hh.clock.advance(HOUR);
        clock.t = hh.clock.t;
      }
    };
    const until = async (hours: number, done: () => Promise<boolean>) => {
      for (let i = 0; i < hours && !(await done()); i++) await run(1);
      return done();
    };
    const q = (sql: string, params: unknown[] = []) => hh.su(sql, params);
    const owner = (await resolveSession(hh.t.db, { authUserId: "auth-owner", email: OWNER, aal: "aal1" })) as WebSession;
    expect(owner).toMatchObject({ isOwner: true });
    const view = () => webTx(hh.t.db, owner, async (c) => ({ attention: await read.exceptions(c), setup: await read.setupSettings(c), stages: await read.stages(c, hh.clock.now()) }));

    // The chosen model: the scheduled private gate certifies the deployed candidate for every capability. Legiit's
    // public sitemap gives the category directory, with no account.
    expect(await until(12, async () => (await q(`select count(distinct capability)::int n from ov.model_certificates where valid`))[0].n === GATE_ORDER.length)).toBe(true);
    expect(new Set((await q(`select value->>'modelId' m from ov.settings where key like 'model.capability.%'`)).map((r) => r.m))).toEqual(new Set([MODEL_DOUBLE_ID]));
    expect(await until(12, async () => (await q(`select 1 from ov.facts where key = 'category:seo' and status = 'verified'`)).length === 1)).toBe(true);
    expect((await q(`select sources from ov.facts where key = 'category:seo'`))[0].sources[0]).toMatchObject({ url: expect.stringMatching(/categories\.xml$/) });
    expect(await q(`select key from ov.staff_lists`)).toEqual([]);

    // ---- 2. The first channel: the owner signs in with Google for the outreach mailbox, binds it and grants it.
    const started = await startConnect(x, owner, { signIn: "google", identity: "legiit", products: ["gmail"] });
    const connected = await completeConnect(x, owner, { signIn: "google", state: new URL(started.url).searchParams.get("state"), code: "code-1" });
    const mailbox = (await listCandidates(x, owner, connected.connectionId)).find((k) => k.provider === "gmail")!;
    const mail = await bindCandidate(x, owner, { candidateId: mailbox.id, identity: "legiit" });
    await write.grantAccount(hh.t.db, owner, { accountId: mail.accountId, operations: ["gmail.messages.send", "gmail.inbox.read"] }, hh.clock.now());

    // Optional discovery input: an answer engine's key, pasted (the account is the surface name), bound and granted.
    const pasted = await storeApiKey(x, owner, { provider: "ai_answers", identity: "legiit", externalId: "openai", secret: ANSWER_KEY });
    const answers = await bindCandidate(x, owner, { candidateId: pasted.candidateId, identity: "legiit" });
    await write.grantAccount(hh.t.db, owner, { accountId: answers.accountId, operations: ["ai.answers.query"] }, hh.clock.now());
    // Credentials are in the vault, never in settings or the audit trail.
    expect(JSON.stringify(await q(`select key, value from ov.settings`))).not.toContain(ANSWER_KEY);
    expect(JSON.stringify(await q(`select detail from ov.audit_log`))).not.toContain(ANSWER_KEY);

    // Activated by the grant and its checks, with the certified models its work needs.
    expect(await until(4, async () => (await view()).stages.find((s) => s.key === "activated")!.state === "done")).toBe(true);
    expect((await view()).stages.find((s) => s.key === "activated")!.evidence).toMatch(new RegExp(`${mail.accountId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: gmail\\.messages\\.send`));

    // ---- What the owner sees with the panel's model absent: one item naming it and where to set it; the panel asks
    // nothing (no provider call), and everything else runs.
    expect(await until(6, async () => (await view()).attention.some((e) => e.kind === "setup_setting"))).toBe(true);
    const absent = await view();
    expect(absent.attention.filter((e) => e.kind === "setup_setting")).toEqual([expect.objectContaining({ scope: "ai.panel.models:openai", smallestFix: expect.stringMatching(/Accounts → AI providers and models → Questions for answer engines: name the openai model/) })]);
    expect(absent.setup.find((s) => s.key === "ai.panel.models")).toMatchObject({ set: false, waiting: [expect.stringMatching(/answer panel on openai waits/)] });
    expect(absent.setup.find((s) => s.key === "outreach.sender")).toMatchObject({ set: false, waiting: [] });
    expect(emu.calls).toEqual([]);
    expect(await q(`select count(*)::int n from ov.found_pages`)).toEqual([{ n: 0 }]);

    // ---- The owner records the model on the dashboard: the item closes, and the panel asks with that model and the
    // pasted key. The pages it cites and consults, which nobody listed, are read and qualified.
    await write.setSetupSetting(hh.t.db, owner, "ai.panel.models", { openai: PANEL_MODEL }, hh.clock.now());
    expect((await view()).attention.filter((e) => e.kind === "setup_setting")).toEqual([]);
    expect(await until(8, async () => emu.calls.length > 0)).toBe(true);
    expect(new Set(emu.calls.map((c) => c.model))).toEqual(new Set([PANEL_MODEL]));
    const guideFinding = async () => (await q(`select f.kind, f.meta from ov.findings f join ov.sources s on s.id = f.source_id where f.url = $1 and s.family = '15-outreach'`, [GUIDE]))[0];
    expect(await until(24, async () => !!(await guideFinding()))).toBe(true);
    expect(await guideFinding()).toMatchObject({ kind: "resource_page_omits_legiit", meta: { found: { via: "ai_panel_cited" } } });
    expect(await q(`select kind from ov.findings where url = $1`, [HIKING])).toEqual([]);

    // ---- What the owner sees with the sender identity absent: the cold pitch waits, named in one item; discovery and
    // every other kind of work continue; nothing reaches the mailbox.
    const SEND = "gmail.messages.send";
    const to = (addr: string) => dbl.writes.filter((w) => w.op === SEND && (w.payload as { recipients?: Array<{ address: string }> }).recipients?.some((r) => r.address === addr));
    expect(await until(24, async () => (await view()).attention.some((e) => e.kind === "outreach_sender_identity"))).toBe(true);
    const noSender = await view();
    expect(noSender.attention.find((e) => e.kind === "outreach_sender_identity")).toMatchObject({ summary: expect.stringMatching(/Cold outreach waits: the sender's name/), smallestFix: expect.stringMatching(/Settings → Brand and sender → Outreach sender identity/), ifNoAnswer: expect.stringMatching(/every other kind of work continues/) });
    expect(noSender.setup.find((s) => s.key === "outreach.sender")).toMatchObject({ set: false, waiting: [expect.stringMatching(/Cold outreach waits/)] });
    expect(dbl.writes.filter((w) => w.op === SEND)).toEqual([]);
    const askedBefore = emu.calls.length;
    await q(`update ov.sources set next_run_at = $1 where kind = 'ai.panel'`, [hh.clock.now()]);
    // The day's own production (D-123) shares the first pulses with it.
    expect(await until(6, async () => emu.calls.length > askedBefore)).toBe(true);

    // ---- The owner records the sender identity: the item closes; the cold pitch goes on its own, once; the pitch that
    // proposes Chris as a podcast guest waits for his approval of the exact pitch and recipient (rule C) and is not sent.
    await write.setSetupSetting(hh.t.db, owner, "outreach.sender", SENDER, hh.clock.now());
    expect((await view()).attention.filter((e) => e.kind === "outreach_sender_identity")).toEqual([]);
    const held = async () => q(`select a.recipients->0->>'address' as address, array(select r.kind from ov.action_requirements r where r.action_id = a.id and r.state = 'open' order by r.kind) as req from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.state = 'waiting' order by 1`);
    expect(await until(36, async () => to("editor@agencyguide.example.org").length === 1 && (await held()).length === 1)).toBe(true);
    expect(await held()).toEqual([{ address: "bookings@agencyshow.example.com", req: ["rule_c"] }]);
    expect(to("bookings@agencyshow.example.com")).toEqual([]);
    expect(to("walks@trails.example.com")).toEqual([]);
    expect((to("editor@agencyguide.example.org")[0]!.payload as { text: string }).text).toContain("100 Example Avenue, Springfield, IL 62701, USA");

    // ---- De-duplicated: the same answer again finds nothing new and drafts nothing new.
    const snapshot = async () => (await q(`select (select count(*)::int from ov.found_pages) as pages, (select count(*)::int from ov.findings) as findings, (select count(*)::int from ov.opportunities) as opportunities, (select count(*)::int from ov.actions) as actions`))[0];
    const before = await snapshot();
    const asked = emu.calls.length;
    await q(`update ov.sources set next_run_at = $1 where kind = 'ai.panel'`, [hh.clock.now()]);
    await run(4);
    expect(emu.calls.length).toBeGreaterThan(asked);
    expect(await snapshot()).toEqual(before);
    expect(to("editor@agencyguide.example.org")).toHaveLength(1);

    // Nothing asks for a channel nobody configured: the only items ever opened were the two settings, both closed.
    expect((await view()).attention.map((e) => e.kind)).toEqual([]);
    // Staging delivers to emulators: real delivery waits for live evidence.
    expect((await view()).stages.find((s) => s.key === "delivery")).toMatchObject({ state: "pending" });
  }, 600_000);

  it("deployed without model candidates: the owner sees which capabilities wait and where to choose models; deploying with one certifies them", async () => {
    const db = await emptyDb();
    cleanup.push(() => db.drop());
    await installVaultDouble(db);
    const host = hostDouble({ project: { id: "prj_staging1", name: "legiit-overvoid-staging", accountId: "team_overvoid", domains: ["overvoid-staging.example.test", "legiit-overvoid-staging.vercel.app"] }, appUrl: APP, routes });
    const input = { env: "staging" as const, authorized: target(db), adminDatabaseUrl: db.url, runtimeDatabaseUrl: db.url, runtimeEnv: { OV_DB_POOL_MAX: "2" }, cronSecret: null, recoveryToken: null, alertUrl: ALERT, ownerEmail: OWNER, costRates: RATES, revision: "rev-1" };
    const first = await deploy({ ...input, modelCandidates: null }, { host, now: () => clock.now(), fetch: host.fetch, log: () => undefined });
    expect(first.ok).toBe(true);
    expect(first.pending.join("\n")).toMatch(/no model candidates \(choose them on the dashboard under AI providers and models, or give OV_MODEL_CANDIDATES\)/);
    h = await harness({ adapters: [], handlers: coreHandlers, model: null, env: "staging", db, start: clock.now().toISOString() });
    const hh = h;
    hh.deps.model = createModelDouble();
    const run = async (hours: number) => {
      for (let i = 0; i < hours; i++) {
        await hh.tick();
        hh.clock.advance(HOUR);
        clock.t = hh.clock.t;
      }
    };
    const owner = (await resolveSession(hh.t.db, { authUserId: "auth-owner", email: OWNER, aal: "aal1" })) as WebSession;
    const attention = () => webTx(hh.t.db, owner, (c) => read.exceptions(c));
    // The scheduled gate has nothing to test: one item per capability, each naming where to choose one; nothing else waits.
    for (let i = 0; i < 12 && !(await attention()).some((e) => e.kind === "model_gate_no_candidates"); i++) await run(1);
    const waiting = (await attention()).filter((e) => e.kind === "model_gate_no_candidates");
    expect(waiting.map((e) => e.scope).sort()).toEqual(GATE_ORDER.map((cap) => `capability:${cap}`).sort());
    for (const e of waiting) expect(e.smallestFix).toMatch(/Choose the models under Accounts → AI providers and models/);
    expect(await hh.su(`select count(*)::int n from ov.model_certificates`)).toEqual([{ n: 0 }]);
    // The owner runs the deploy again with the setting: the gate certifies the candidate and the items close.
    const again = await deploy({ ...input, modelCandidates: MODEL_DOUBLE_ID }, { host, now: () => clock.now(), fetch: host.fetch, log: () => undefined });
    expect(again.ok).toBe(true);
    expect(again.pending.join("\n")).not.toMatch(/model candidates/);
    for (let i = 0; i < 12 && (await hh.su(`select count(distinct capability)::int n from ov.model_certificates where valid`))[0].n < GATE_ORDER.length; i++) await run(1);
    expect((await hh.su(`select count(distinct capability)::int n from ov.model_certificates where valid`))[0].n).toBe(GATE_ORDER.length);
    expect((await attention()).filter((e) => e.kind === "model_gate_no_candidates")).toEqual([]);
  }, 600_000);
});
