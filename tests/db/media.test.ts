/**
 * Media through the real pipeline: an Instagram work order gets a rendered, validated, stored image before its
 * quality passes, the action payload carries it with its rights, and the Instagram adapter publishes it to the
 * emulator. A vertical work order waits for the isolated media_render job (text-only video, or a clip from a
 * recorded source with burned-in captions); a clip without a rights-bearing source is refused.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { asInstaller, harness, fixtureAccount, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { createModelDouble } from "../../packages/emulators/src/model-double";
import { createRouter } from "../../packages/emulators/src/router";
import { createInstagramEmulator, type InstagramEmulator } from "../../packages/emulators/src/instagram";
import { instagramAdapter, INSTAGRAM_CONTAINER_POLL } from "../../src/providers/instagram";
import { writeChoiceVersion } from "../../src/engine/choices";
import { enqueue } from "../../src/engine/jobs";
import type { ChoiceKey } from "../../src/core/operating-choices";
import { MemoryMediaStore } from "../../src/media/store";
import { ffmpegAvailable, ffmpegFromEnv } from "../../src/media/video";
import { imageInfo } from "../../src/media/validate";
import { sha256 } from "../../src/media/render";

const IG = "17841400000000001";
const HOUR = 3600;
let h: Harness | undefined;
let ig: InstagramEmulator;
let store: MemoryMediaStore;
const poll = { ...INSTAGRAM_CONTAINER_POLL };
afterEach(async () => {
  Object.assign(INSTAGRAM_CONTAINER_POLL, poll);
  await h?.close();
  h = undefined;
});

const ffmpeg = ffmpegFromEnv();
const haveFfmpeg = (await ffmpegAvailable(ffmpeg)).ok;
if (!haveFfmpeg) {
  console.warn(`[media] ffmpeg/ffprobe not found (${ffmpeg.ffmpeg}): the video pipeline tests are skipped.`);
}

async function fixtureChoice(key: ChoiceKey, scope: string, value: unknown) {
  await asInstaller(h!, (c) =>
    writeChoiceVersion(c, { key, scope, value, unit: "test", status: "labelled_assumption", basis: { providerRequirements: [], research: [], firstParty: [] }, method: "test fixture", changeTrigger: "test fixture", rationale: "test fixture", uncertainty: "fixture", applicability: scope, trial: null, evidenceClass: "simulated", createdBy: "test", now: h!.clock.now() }),
  );
}

async function setup(opts: { media?: boolean } = {}) {
  const router = createRouter();
  let clockNow = () => new Date("2027-01-04T12:00:00Z");
  ig = createInstagramEmulator({ now: () => clockNow() });
  router.register(ig.host, ig.handle);
  ig.addUser({ id: IG, username: "test_marketplace", followers: 3_000 });
  ig.tokens.set("ig-token", IG);
  INSTAGRAM_CONTAINER_POLL.intervalMs = 0;
  store = new MemoryMediaStore();
  h = await harness({ adapters: [instagramAdapter], handlers: coreHandlers, model: createModelDouble(), certify: true, fetch: router.fetch, credential: async () => "ig-token", media: opts.media === false ? undefined : { store, ffmpeg: haveFfmpeg ? ffmpeg : null } });
  clockNow = h.clock.now;
  await fixtureAccount(h.t.su, "ig-legiit", "legiit", "instagram", "instagram", ["instagram.media.publish"]);
  await h.su(`update ov.accounts set external_id = $1 where id = 'ig-legiit'`, [IG]);
  await h.su(`insert into ov.facts (key, value, status, verified_at) values ('f-reviews', $1, 'verified', $2)`, [{ statement: "Buyers can read reviews before they order" }, h.clock.now()]);
  await fixtureChoice("posting.max_per_day", "account:ig-legiit", 6);
  await fixtureChoice("measurement.evaluate_after_hours", "account:ig-legiit", 12);
}

/** A queued Instagram work order (as select would create it, gate passed) and its produce job. */
async function workOrder(meta: Record<string, unknown>, angle = "What to check before you hire an SEO freelancer"): Promise<string> {
  const now = h!.clock.now();
  const gate = (await h!.su(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome, violations) values ('work_order', 'opportunity', 'fixture', 'h', 'test', true, 'pass', '[]') returning id`))[0].id;
  const wo = (
    await h!.su(
      `insert into ov.work_orders (family, channel, account_id, kind, audience, evidence, angle, destination_url, measurement, role, next_decision_at, state, work_order_gate_id, operation, form, action_kind, variant, meta, products, objective)
       values ('09-organic-social', 'instagram', 'ig-legiit', 'original', $1, '{}', $2, null, $3, 'copywriter', $4, 'queued', $5, 'instagram.media.publish', 'image_post', 'original', '{}', $6, '{marketplace}', 'buyer_acquisition') returning id`,
      [{ intents: ["buyers_of_services"], descriptors: [], sellerOnly: false }, angle, { period: "P1D", metrics: ["engagements"] }, now, gate, { recipients: [], conversationId: null, liveTarget: null, ...meta }],
    )
  )[0].id as string;
  await h!.deps.db.tx("ov_app", (c) => enqueue(c, { key: `produce:${wo}`, class: "produce", payload: { workOrderId: wo, channel: "instagram", accountId: "ig-legiit", family: "09-organic-social" }, dueAt: now, fairnessKey: "produce:instagram" }));
  return wo;
}

async function runHours(n: number, stepSeconds = HOUR) {
  for (let i = 0; i < (n * HOUR) / stepSeconds; i++) {
    await h!.tick();
    h!.clock.advance(stepSeconds);
  }
}

describe("media in the pipeline", () => {
  it("an Instagram work order ends with a validated image in payload.media, and the adapter publishes it", async () => {
    await setup();
    const wo = await workOrder({});
    await runHours(48);
    const [action] = await h!.su(`select a.id, a.state, a.payload, av.rights, av.content from ov.actions a join ov.asset_versions av on av.id = a.asset_version_id where a.work_order_id = $1`, [wo]);
    expect(action).toBeDefined();
    const m = action.payload.media[0];
    expect(m).toMatchObject({ type: "image", width: 1440, height: 1800, contentType: "image/jpeg", form: "instagram.feed_image", origin: "layout" });
    expect(m.url).toMatch(/^https:\/\/media\.overvoid\.test\/media\/[0-9a-f]{64}\.jpg$/);
    // The stored bytes are the validated render, at the exact size, under their own hash.
    const bytes = await store.get(m.key);
    expect(bytes).not.toBeNull();
    expect(sha256(bytes!)).toBe(m.sha256);
    expect(imageInfo(bytes!)).toEqual({ contentType: "image/jpeg", width: 1440, height: 1800 });
    // The adapter request carries the same media; the text on the image reached the seller-rule checks.
    expect(action.payload.request.media[0].url).toBe(m.url);
    expect(action.payload.imageText.length).toBeGreaterThan(0);
    expect(action.payload.imageText).toEqual(expect.arrayContaining(m.imageText));
    const classifierRun = await h!.su(`select count(*)::int n from ov.role_runs where role_id = 'designer'`);
    expect(classifierRun[0].n).toBeGreaterThan(0);
    // Rights: own render, bundled font licence and the (labelled placeholder) brand kit, all licensed.
    expect(action.rights.map((r: any) => r.kind).sort()).toEqual(["brand_kit", "font", "own_render"]);
    expect(action.rights.every((r: any) => r.licensed === true)).toBe(true);
    expect(m.kit).toEqual({ id: "neutral-default", neutralDefault: true });
    const [asset] = await h!.su(`select form, kind, sha256, bytes, width, height from ov.media_assets where work_order_id = $1`, [wo]);
    expect(asset).toMatchObject({ form: "instagram.feed_image", kind: "image", sha256: m.sha256, width: 1440, height: 1800 });
    // Published through the real adapter: the emulator's container was created from the stored image URL.
    expect(["submitted", "verified", "measured"]).toContain(action.state);
    const containers = [...ig.containers.values()];
    expect(containers).toHaveLength(1);
    expect(containers[0]).toMatchObject({ mediaType: "IMAGE", url: m.url, statusCode: "PUBLISHED" });
  }, 300_000);

  it("a private file becomes public only when its post is sent; if that fails nothing is sent and the send is retried (D-063)", async () => {
    await setup();
    const asked: Array<{ url: string; containers: number; state: string }> = [];
    let failures = 1;
    Object.assign(store, {
      publishIn: async (message: any) => {
        const [row] = await h!.su(`select state from ov.actions where payload->'request'->'media'->0->>'url' = $1`, [message.media[0].url]);
        asked.push({ url: message.media[0].url, containers: ig.containers.size, state: row.state });
        if (failures-- > 0) throw new Error("storage is unavailable");
        return [];
      },
    });
    const wo = await workOrder({});
    await runHours(48);
    const actions = await h!.su(`select state, attempts, payload from ov.actions where work_order_id = $1`, [wo]);
    expect(actions).toHaveLength(1);
    expect(["submitted", "verified", "measured"]).toContain(actions[0].state);
    // Asked once per attempt, always before the provider was, and never while the work was still being made or checked.
    const url = actions[0].payload.media[0].url;
    expect(asked).toEqual([{ url, containers: 0, state: "dispatching" }, { url, containers: 0, state: "dispatching" }]);
    expect(ig.containers.size).toBe(1);
  }, 300_000);

  it("without a media store the work order waits with one exception; nothing is published without its image", async () => {
    await setup({ media: false });
    const wo = await workOrder({});
    await runHours(6);
    expect((await h!.su(`select state from ov.work_orders where id = $1`, [wo]))[0].state).toBe("queued");
    expect(await h!.su(`select kind, scope from ov.exceptions where kind = 'media_setup'`)).toEqual([{ kind: "media_setup", scope: "media:store" }]);
    expect(await h!.su(`select id from ov.actions where work_order_id = $1`, [wo])).toEqual([]);
    expect(ig.containers.size).toBe(0);
    expect((await h!.su(`select count(*)::int n from ov.role_runs`))[0].n).toBe(0); // no model call while it waits
  }, 120_000);

  it.skipIf(!haveFfmpeg && !process.env.OV_REQUIRE_MEDIA_TOOLS)("a vertical work order waits for media_render, then publishes a validated text-only reel", async () => {
    await setup();
    const wo = await workOrder({ vertical: true, headline: "Before you hire an SEO freelancer" });
    await runHours(48);
    const jobs = await h!.su(`select class, state from ov.jobs where key = $1`, [`media_render:${wo}:instagram.reel`]);
    expect(jobs).toEqual([{ class: "media_render", state: "succeeded" }]);
    const [action] = await h!.su(`select state, payload from ov.actions where work_order_id = $1`, [wo]);
    const m = action.payload.media[0];
    expect(m).toMatchObject({ type: "video", width: 1080, height: 1920, contentType: "video/mp4", form: "instagram.reel", origin: "text_video", hasAudio: false });
    expect(m.imageText[0]).toBe("Before you hire an SEO freelancer");
    expect(action.payload.imageText).toEqual(expect.arrayContaining(m.imageText));
    expect(sha256((await store.get(m.key))!)).toBe(m.sha256);
    expect([...ig.containers.values()][0]).toMatchObject({ mediaType: "REELS", url: m.url });
  }, 300_000);

  it.skipIf(!haveFfmpeg && !process.env.OV_REQUIRE_MEDIA_TOOLS)("a clip is cut only from a recorded source with rights, with captions from its transcript", async () => {
    await setup();
    // An owned source recorded with its rights and transcript (test fixture: a synthetic file).
    const dir = mkdtempSync(join(tmpdir(), "ov-media-db-"));
    const file = join(dir, "source.mp4");
    execFileSync(ffmpeg.ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=0xDDDDDD:size=1280x720:rate=30:duration=10", "-f", "lavfi", "-i", "sine=frequency=330:duration=10:sample_rate=48000", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", file]);
    const src = readFileSync(file);
    rmSync(dir, { recursive: true, force: true });
    const stored = await store.put(src, "video/mp4");
    await h!.su(`insert into ov.media_sources (external_ref, kind, storage_key, content_type, sha256, rights, transcript) values ('vid-1', 'video', $1, 'video/mp4', $2, $3, $4)`, [stored.key, stored.sha256, { holder: "Legiit", basis: "owned", recordedBy: "owner@example.test", recordedAt: "2027-01-03" }, JSON.stringify([{ start: 2, end: 4, text: "Ask for a sample audit" }, { start: 4, end: 7, text: "Then compare the reports" }])]);
    const ok = await workOrder({ clip: { videoId: "vid-1", start: 2, end: 6, enclosure: null }, vertical: true }, "Clip: what to check");
    const refused = await workOrder({ clip: { videoId: "vid-unknown", start: 0, end: 5, enclosure: null }, vertical: true }, "Clip: another");
    await runHours(48);
    const [action] = await h!.su(`select payload, (select rights from ov.asset_versions where id = a.asset_version_id) rights from ov.actions a where work_order_id = $1`, [ok]);
    const m = action.payload.media[0];
    expect(m).toMatchObject({ type: "video", origin: "clip", hasAudio: true, width: 1080, height: 1920 });
    expect(m.captions.map((c: any) => c.text)).toEqual(["Ask for a sample audit", "Then compare the reports"]);
    expect(action.payload.captions).toBe("Ask for a sample audit Then compare the reports");
    expect(action.rights.find((r: any) => r.kind === "source_footage")).toMatchObject({ licensed: true, holder: "Legiit", basis: "owned" });
    // No recorded source: refused, with a defect on the work order and one exception naming the source.
    expect((await h!.su(`select state from ov.work_orders where id = $1`, [refused]))[0].state).toBe("blocked");
    expect((await h!.su(`select detail from ov.defects where subject = $1`, [refused]))[0].detail.defects[0].code).toBe("source_missing");
    expect(await h!.su(`select scope from ov.exceptions where kind = 'media_source'`)).toEqual([{ scope: "media_source:vid-unknown" }]);
    expect(await h!.su(`select id from ov.actions where work_order_id = $1`, [refused])).toEqual([]);
  }, 300_000);
});
