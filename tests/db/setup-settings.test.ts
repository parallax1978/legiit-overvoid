/**
 * Setup settings on the dashboard (Settings → Brand and sender; Accounts → AI providers and models): the two non-secret values
 * the engine reads that had no owner-facing path, the outreach sender identity and the answer-panel models.
 * - The owner (and operators) record each through the same checked write the dashboard form calls; nobody else can,
 *   a value shaped like an API key is refused, and every change is attributed and audited.
 * - What the owner sees while one is missing: one "Needs attention" item naming the setting and where to set it, and
 *   the setting's own line saying what waits. Only the work that reads it waits; nothing is asked of the provider.
 * - Recording it closes the item; the panel asks at the next pulse with the model recorded for the surface.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRouter } from "../../packages/emulators/src/router";
import { createAnswerEngineEmulator } from "../../packages/emulators/src/ai-answers";
import { createModelDouble } from "../../packages/emulators/src/model-double";
import { aiAnswersAdapter } from "../../src/providers/ai-answers";
import { coreHandlers } from "../../src/engine/handlers";
import { fixtureAccount, harness, type Harness } from "../support/harness";
import { resolveSession, webTx, Forbidden, type WebSession } from "../../src/web/session";
import * as write from "../../src/web/dashboard/write";
import * as read from "../../src/web/dashboard/read";
import { syncSources } from "../../src/engine/pipeline/sources-sync";
import type { ProviderAdapter } from "../../src/providers/types";

const HOUR = 3600;
const SENDER = { name: "Legiit", postalAddress: "100 Example Avenue, Springfield, IL 62701, USA", replyAddress: "outreach@legiit.example" };
/** A placeholder model id: the emulator answers any model; no real model is named in tests. */
const PANEL_MODEL = "example-search-model-1";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function person(role: string, isOwner = false): Promise<WebSession> {
  const email = `${role}@example.test`;
  const id = (await h!.su(`insert into ov.users (email, display_name, is_owner) values ($1, $2, $3) on conflict (email) do update set display_name = excluded.display_name returning id`, [email, role, isOwner]))[0].id;
  await h!.su(`insert into ov.user_roles (user_id, role) values ($1, $2) on conflict do nothing`, [id, role]);
  return (await resolveSession(h!.t.db, { authUserId: role, email, aal: "aal1" }))!;
}

/** "Needs attention" as the dashboard reads it. */
const attention = (s: WebSession) => webTx(h!.t.db, s, (c) => read.exceptions(c));
const view = (s: WebSession) => webTx(h!.t.db, s, async (c) => ({ setup: await read.setupSettings(c), attention: await read.exceptions(c) }));

describe("setup settings (owner-facing path)", () => {
  it("the owner records the sender identity and the panel models; other roles cannot; keys and unknown settings are refused", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, model: null, monitor: false });
    const owner = await person("owner", true);
    const operator = await person("operator");
    const editor = await person("instruction_editor");
    const now = h.clock.now();

    // Nothing recorded: each setting says what reads it and that it is not set.
    const before = (await view(owner)).setup;
    expect(before.map((x) => [x.key, x.set])).toEqual([["outreach.sender", false], ["ai.panel.models", false], ["brand.kit.legiit", false]]);

    expect(await write.setSetupSetting(h.t.db, owner, "outreach.sender", SENDER, now)).toMatchObject({ changed: true });
    expect(await write.setSetupSetting(h.t.db, owner, "outreach.sender", SENDER, now)).toMatchObject({ changed: false });
    expect(await write.setSetupSetting(h.t.db, operator, "ai.panel.models", { openai: PANEL_MODEL }, now)).toMatchObject({ changed: true });
    expect(Object.fromEntries((await h.su(`select key, value from ov.settings where key in ('outreach.sender', 'ai.panel.models')`)).map((r) => [r.key, r.value]))).toEqual({ "outreach.sender": SENDER, "ai.panel.models": { openai: PANEL_MODEL } });
    expect((await h.su(`select a.action, a.subject, u.email from ov.audit_log a join ov.users u on u.id::text = a.actor where a.action = 'setup_setting.set' order by a.id`)).map((r) => [r.subject, r.email])).toEqual([["outreach.sender", "owner@example.test"], ["ai.panel.models", "operator@example.test"]]);

    await expect(write.setSetupSetting(h.t.db, editor, "outreach.sender", SENDER, now)).rejects.toBeInstanceOf(Forbidden);
    await expect(write.setSetupSetting(h.t.db, null, "outreach.sender", SENDER, now)).rejects.toThrow();
    await expect(write.setSetupSetting(h.t.db, owner, "recovery_url", "https://elsewhere.example", now)).rejects.toBeInstanceOf(write.InvalidInput);
    await expect(write.setSetupSetting(h.t.db, owner, "model.candidates", ["x"], now)).rejects.toBeInstanceOf(write.InvalidInput);
    await expect(write.setSetupSetting(h.t.db, owner, "ai.panel.models", { openai: "sk-proj-0123456789abcdefghij" }, now)).rejects.toThrow(/looks like an API key/);
    await expect(write.setSetupSetting(h.t.db, owner, "outreach.sender", { name: "" }, now)).rejects.toThrow(/name/);
    expect((await h.su(`select value from ov.settings where key = 'ai.panel.models'`))[0].value).toEqual({ openai: PANEL_MODEL });

    const after = (await view(owner)).setup;
    expect(after.find((x) => x.key === "outreach.sender")).toMatchObject({ set: true, value: SENDER, waiting: [] });
    expect(after.find((x) => x.key === "ai.panel.models")).toMatchObject({ set: true, value: { openai: PANEL_MODEL }, waiting: [] });
  });

  it("a granted answer engine without a model: the owner sees what waits and where to set it, nothing is asked; recording it resumes the panel at once", async () => {
    const router = createRouter();
    const emu = createAnswerEngineEmulator({ keys: { openai: "test-token" }, answer: () => ({ text: "Agencies hire SEO help through marketplaces.", cited: [{ url: "https://agencyguide.example.org/seo-vendors", title: "Where agencies hire SEO help" }], consulted: [] }) });
    router.register(emu.hosts.openai, emu.handlers.openai);
    h = await harness({ adapters: [aiAnswersAdapter], handlers: coreHandlers, model: createModelDouble(), certify: true, fetch: router.fetch });
    const owner = await person("owner", true);
    await fixtureAccount(h.t.su, "ai-openai", "legiit", "ai_search", "ai_answers", ["ai.answers.query"]);
    await h.su(`update ov.accounts set external_id = 'openai' where id = 'ai-openai'`);
    await h.su(`insert into ov.facts (key, value, status, verified_at) values ('category:seo', '{"name":"SEO"}', 'verified', $1)`, [h.clock.now()]);
    for (let i = 0; i < 6; i++) {
      await h.tick();
      h.clock.advance(HOUR);
    }
    // The panel source exists for the granted surface, and asked nothing: no model is recorded for it.
    expect(await h.su(`select account_id, active from ov.sources where kind = 'ai.panel'`)).toEqual([{ account_id: "ai-openai", active: true }]);
    expect(emu.calls).toEqual([]);
    const item = (await attention(owner)).filter((e) => e.kind === "setup_setting");
    expect(item).toHaveLength(1);
    expect(item[0]).toMatchObject({ scope: "ai.panel.models:openai", summary: expect.stringMatching(/answer panel on openai waits: no model is recorded/i), smallestFix: expect.stringMatching(/Accounts → AI providers and models → Questions for answer engines/) });
    expect(item[0]!.ifNoAnswer).toMatch(/every other source and all other work continue/);
    expect((await view(owner)).setup.find((x) => x.key === "ai.panel.models")).toMatchObject({ set: false, waiting: [expect.stringMatching(/openai/)] });
    // Alerted once to the owner's destinations, however many pulses pass.
    for (let i = 0; i < 3; i++) {
      await h.tick();
      h.clock.advance(HOUR);
    }
    expect(await h.su(`select count(*)::int n from ov.exceptions where kind = 'setup_setting'`)).toEqual([{ n: 1 }]);

    // The owner records the model on the dashboard: the item closes and the panel asks at the next pulse, with it.
    await write.setSetupSetting(h.t.db, owner, "ai.panel.models", { openai: PANEL_MODEL }, h.clock.now());
    expect((await view(owner)).attention.filter((e) => e.kind === "setup_setting")).toEqual([]);
    for (let i = 0; i < 2 && emu.calls.length === 0; i++) {
      await h.tick();
      h.clock.advance(60);
    }
    expect(emu.calls.length).toBeGreaterThan(0);
    expect(new Set(emu.calls.map((c) => c.model))).toEqual(new Set([PANEL_MODEL]));
    expect(await h.su(`select count(*)::int n from ov.exceptions where kind = 'setup_setting' and state = 'open'`)).toEqual([{ n: 0 }]);
  });

  it("a model recorded while the panel is running is used at the next pulse, not a cadence later", async () => {
    const router = createRouter();
    const emu = createAnswerEngineEmulator({ keys: { openai: "test-token" }, answer: () => ({ text: "Agencies hire SEO help through marketplaces.", cited: [{ url: "https://agencyguide.example.org/seo-vendors", title: "Where agencies hire SEO help" }], consulted: [] }) });
    router.register(emu.hosts.openai, emu.handlers.openai);
    // The owner saves the model, and the sync applies it, while a panel run that read the old configuration is in flight.
    let during: (() => Promise<void>) | null = null;
    const racing: ProviderAdapter = {
      ...aiAnswersAdapter,
      async read(ctx, input) {
        const f = during;
        during = null;
        if (f) await f();
        return aiAnswersAdapter.read!(ctx, input);
      },
    };
    h = await harness({ adapters: [racing], handlers: coreHandlers, model: createModelDouble(), certify: true, fetch: router.fetch });
    const hh = h;
    const owner = await person("owner", true);
    await fixtureAccount(hh.t.su, "ai-openai", "legiit", "ai_search", "ai_answers", ["ai.answers.query"]);
    await hh.su(`update ov.accounts set external_id = 'openai' where id = 'ai-openai'`);
    await hh.su(`insert into ov.facts (key, value, status, verified_at) values ('category:seo', '{"name":"SEO"}', 'verified', $1)`, [hh.clock.now()]);
    for (let i = 0; i < 6; i++) {
      await hh.tick();
      hh.clock.advance(HOUR);
    }
    expect(emu.calls).toEqual([]);
    during = async () => {
      await write.setSetupSetting(hh.t.db, owner, "ai.panel.models", { openai: PANEL_MODEL }, hh.clock.now());
      await hh.deps.db.tx("ov_app", (c) => syncSources(c, hh.clock.now()));
    };
    // The run was due a minute before the pulse that runs it.
    await hh.su(`update ov.sources set next_run_at = $1 where kind = 'ai.panel'`, [new Date(hh.clock.now().getTime() - 60_000)]);
    const ranAt = hh.clock.now();
    await hh.tick();
    expect(during).toBeNull();
    expect(emu.calls).toEqual([]); // that run read the configuration from before the model
    expect(new Date((await hh.su(`select next_run_at from ov.sources where kind = 'ai.panel'`))[0].next_run_at).getTime()).toBeLessThanOrEqual(ranAt.getTime());
    for (let i = 0; i < 2 && emu.calls.length === 0; i++) {
      hh.clock.advance(60);
      await hh.tick();
    }
    expect(new Set(emu.calls.map((c) => c.model))).toEqual(new Set([PANEL_MODEL]));
  });

  it("cold outreach waiting for the sender: the item names where to set it, and recording it closes the item", async () => {
    h = await harness({ adapters: [], handlers: coreHandlers, model: null, monitor: false });
    const owner = await person("owner", true);
    // As the pipeline opens it when a cold message cannot carry the lines its recipient's rules require.
    const { openException } = await import("../../src/engine/exceptions");
    const { senderMissingException } = await import("../../src/engine/pipeline/produce");
    await h.deps.db.tx("ov_app", (c) => openException(c, senderMissingException("the sender's name (outreach.sender.name)", "wo-1")));
    const missing = await view(owner);
    expect(missing.attention).toEqual([expect.objectContaining({ kind: "outreach_sender_identity", smallestFix: expect.stringMatching(/Settings → Brand and sender → Outreach sender identity/) })]);
    expect(missing.setup.find((x) => x.key === "outreach.sender")).toMatchObject({ set: false, waiting: [expect.stringMatching(/Cold outreach waits/)] });
    await write.setSetupSetting(h.t.db, owner, "outreach.sender", SENDER, h.clock.now());
    const done = await view(owner);
    expect(done.attention).toEqual([]);
    expect(done.setup.find((x) => x.key === "outreach.sender")).toMatchObject({ set: true, waiting: [] });
  });
});
