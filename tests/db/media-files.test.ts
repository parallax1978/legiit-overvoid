/**
 * Rendered files and the brand kit as people meet them on the dashboard (D-063).
 * - A rendered file is shown to signed-in people from private storage, by record id only, and only when the stored
 *   bytes are the ones that were checked. Signed-out people get nothing.
 * - Legiit's brand kit is recorded by a person; Legiit's images then use it, and nothing drawn for another identity does.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { harness, type Harness } from "../support/harness";
import { resolveSession, webTx, Forbidden, type WebSession } from "../../src/web/session";
import * as write from "../../src/web/dashboard/write";
import * as read from "../../src/web/dashboard/read";
import { brandKitFrom, LEGIIT_SUGGESTION, loadBrandKit } from "../../src/media/brand";
import { MemoryMediaStore } from "../../src/media/store";

const app = vi.hoisted(() => ({ session: null as unknown, deps: null as unknown }));
vi.mock("../../src/web/current", () => ({ currentSession: async () => app.session }));
vi.mock("../../src/runtime/wiring", () => ({ runtime: async () => app.deps }));
const { GET } = await import("../../src/app/media/[id]/route");

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
  app.session = app.deps = null;
});

async function person(role: string, isOwner = false): Promise<WebSession> {
  const email = `${role}@example.test`;
  const id = (await h!.su(`insert into ov.users (email, display_name, is_owner) values ($1, $2, $3) returning id`, [email, role, isOwner]))[0].id;
  await h!.su(`insert into ov.user_roles (user_id, role) values ($1, $2)`, [id, role]);
  return (await resolveSession(h!.t.db, { authUserId: role, email, aal: "aal1" }))!;
}
const get = (id: string, range?: string) => GET(new Request(`https://overvoid.example.test/media/${id}`, range ? { headers: { range } } : {}), { params: Promise.resolve({ id }) });

describe("rendered files on the dashboard", () => {
  it("shows a stored file to signed-in people only, whole or in ranges, and never changed bytes", async () => {
    const store = new MemoryMediaStore();
    h = await harness({ adapters: [], handlers: {}, model: null, monitor: false, media: { store, ffmpeg: null } });
    app.deps = h.deps;
    const bytes = Buffer.from("0123456789");
    const saved = await store.put(bytes, "video/mp4");
    const gate = (await h.su(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('work_order', 'opportunity', 'fixture', 'h', 'test', true, 'pass', '[]') returning id`))[0].id;
    const wo = (await h.su(`insert into ov.work_orders (family, channel, kind, audience, evidence, angle, measurement, role, next_decision_at, state, work_order_gate_id, action_kind, meta) values ('09-organic-social', 'instagram', 'original', '{}', '{}', 'fixture', '{}', 'copywriter', $1, 'queued', $2, 'original', '{}') returning id`, [h.clock.now(), gate]))[0].id;
    const record = async (sha: string, form: string) =>
      (await h!.su(`insert into ov.media_assets (work_order_id, form, kind, store, storage_key, url, content_type, sha256, bytes, width, height, rights, validation, image_text, input_hash) values ($1, $2, 'video', 'memory', $3, $4, 'video/mp4', $5, 10, 1080, 1920, '[]', '{}', '["Compare","before you buy"]', $2) returning id`, [wo, form, saved.key, saved.url, sha]))[0].id as string;
    const id = await record(saved.sha256, "instagram.reel");
    const changed = await record("0".repeat(64), "tiktok.video");

    expect((await get(id)).status).toBe(401);
    app.session = await person("viewer");
    const whole = await get(id);
    expect(whole.status).toBe(200);
    expect(Buffer.from(await whole.arrayBuffer())).toEqual(bytes);
    expect(Object.fromEntries(whole.headers)).toMatchObject({ "content-type": "video/mp4", "x-content-type-options": "nosniff", "cache-control": expect.stringMatching(/^private/) });
    const part = await get(id, "bytes=2-4");
    expect([part.status, part.headers.get("content-range"), await part.text()]).toEqual([206, "bytes 2-4/10", "234"]);
    expect([(await get(id, "bytes=7-")).status, await (await get(id, "bytes=7-")).text()]).toEqual([206, "789"]);
    expect((await get(id, "bytes=10-")).status).toBe(416);
    expect((await get(changed)).status).toBe(409);
    expect((await get("00000000-0000-0000-0000-000000000000")).status).toBe(404);
    expect((await get("../secrets")).status).toBe(404);

    const w = await webTx(h.t.db, app.session as WebSession, (c) => read.workOrder(c, wo));
    expect(w!.media.find((m) => m.id === id)).toEqual({ id, kind: "video", width: 1080, height: 1920, words: "Compare. before you buy" });
  });

  it("Legiit's brand kit is recorded by a person and used for Legiit only", async () => {
    h = await harness({ adapters: [], handlers: {}, model: null, monitor: false });
    const owner = await person("owner", true);
    const kitFor = (identity: string) => h!.t.db.tx("ov_app", (c) => loadBrandKit(c, identity));
    expect(await kitFor("legiit")).toMatchObject({ ok: true, kit: { neutralDefault: true } });
    const png = Buffer.concat([Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"), Buffer.from([0, 0, 0, 90, 0, 0, 0, 90])]);
    const now = h.clock.now();
    await expect(write.setSetupSetting(h.t.db, await person("viewer"), "brand.kit.legiit", brandKitFrom({ ...LEGIIT_SUGGESTION, logo: png }), now)).rejects.toBeInstanceOf(Forbidden);
    await expect(write.setSetupSetting(h.t.db, owner, "brand.kit.legiit", brandKitFrom({ ...LEGIIT_SUGGESTION, text: "#EEEEEE", logo: null }), now)).rejects.toThrow(/too faint/);
    await write.setSetupSetting(h.t.db, owner, "brand.kit.legiit", brandKitFrom({ ...LEGIIT_SUGGESTION, logo: png }), now);
    expect(await kitFor("legiit")).toMatchObject({ ok: true, kit: { neutralDefault: false, wordmark: "Legiit", colors: { accent: "#8A12DC" }, logo: { width: 90, height: 90 } } });
    expect(await kitFor("chris_personal")).toMatchObject({ ok: true, kit: { neutralDefault: true } });
    // Saved again without a new file, the logo stays.
    expect(await write.recordedLogo(h.t.db, owner)).toMatchObject({ width: 90, height: 90 });
  });
});
