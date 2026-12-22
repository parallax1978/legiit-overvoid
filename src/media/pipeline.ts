/**
 * Media in the production pipeline.
 *
 * Images render inline in produce (plan §9 item 15: "deterministic layouts render to images in a function"): the
 * designer role picks a layout and short texts from the final copy, the renderer fits and validates them, overflow
 * goes back to the designer as a targeted repair, and the stored file is attached before the quality passes, so
 * the seller-rule classifier, the reviewer, the audience gate and the send gate all read the text on the image.
 *
 * Video runs in its own job class, `media_render` ("ffmpeg in an isolated job"), so it can be routed to a runner
 * that has ffmpeg and enough time. produce asks for it before any model call and waits (deferred, wake "media");
 * media_render writes the validated entry to `wo.meta.media` and wakes produce, which then writes the caption copy
 * and runs every quality pass with the video's text included.
 *
 * Nothing here substitutes or skips: a render that fails its validators is a content defect on the work order; a
 * missing store, ffmpeg or brand-kit setting is an exception that holds only the work that needs it; a clip without
 * a recorded rights-bearing source is refused.
 */
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type pg from "pg";
import type { Handler, JobCtx } from "../engine/runner";
import type { JobOutcome } from "../engine/jobs";
import { enqueue } from "../engine/jobs";
import { envClass } from "../engine/deps";
import { all, one } from "../db/pool";
import { loadChoices, num, numOrNull } from "../engine/choices";
import { openException } from "../engine/exceptions";
import { runRole } from "../roles/harness";
import { findRecruitmentWording } from "../core/policy/seller-rule";
import type { AssetDraftContent, Defect } from "../families/types";
import { factStatement, materialFact } from "../families/claims";
import { loadBrandKit, type BrandKit } from "./brand";
import { FONT_LICENCE } from "./font";
import type { Design } from "./layouts";
import { renderImageForm, sha256 } from "./render";
import { MEDIA_SPECS, mediaSpec, type MediaFormId, type VideoSpec } from "./specs";
import type { MediaStore } from "./store";
import { MEDIA_STORE_ENV } from "./store";
import { ffmpegAvailable, renderTextVideo, renderVerticalClip, type FfmpegConfig, type RenderedVideo, type TranscriptSegment } from "./video";
import type { CaptionSegment, MediaEntry, RightsEntry } from "./entry";

export interface MediaDeps {
  store: MediaStore | null;
  ffmpeg: FfmpegConfig | null;
}

export interface MediaPlan {
  formId: MediaFormId;
  kind: "image" | "video";
}

interface WoLike {
  id: string;
  role: string;
  operation: string;
  channel: string;
  angle: string;
  account_id: string | null;
  objective?: string | null;
  products?: string[] | null;
  meta: Record<string, any> | null;
  /** The variant chosen for the item (the `image` arm decides whether a Facebook or Threads post carries an image). */
  variant?: Record<string, unknown> | null;
}

/**
 * Which media form a work order needs, from its operation. Facebook and Threads posts carry an image when their
 * variant's `image` arm says so, or a specific form when the work order asks for one (`meta.mediaForm`); a YouTube
 * metadata change carries a new thumbnail only when it proposes one (`meta.newThumbnail`). Replies never carry
 * rendered media.
 */
export function mediaPlanFor(wo: WoLike): MediaPlan | null {
  if (wo.role === "responder") return null;
  const asked = wo.meta?.mediaForm;
  if (typeof asked === "string" && asked in MEDIA_SPECS) {
    const s = mediaSpec(asked as MediaFormId);
    if (s.channel === wo.channel && s.publishing.supported) return { formId: s.id as MediaFormId, kind: s.kind };
  }
  const vertical = wo.meta?.vertical === true || !!wo.meta?.clip;
  switch (wo.operation) {
    case "instagram.media.publish":
      return vertical ? { formId: "instagram.reel", kind: "video" } : { formId: "instagram.feed_image", kind: "image" };
    case "tiktok.video.publish":
      return { formId: "tiktok.video", kind: "video" };
    case "youtube.videos.insert":
      return { formId: "youtube.short", kind: "video" };
    case "pinterest.pins.create":
      return { formId: "pinterest.pin", kind: "image" };
    case "youtube.videos.update":
      return wo.meta?.newThumbnail === true ? { formId: "youtube.thumbnail", kind: "image" } : null;
    case "facebook.page.posts.create":
      return wo.variant?.image === true ? { formId: "facebook.photo", kind: "image" } : null;
    case "threads.posts.create":
      return wo.variant?.image === true ? { formId: "threads.image", kind: "image" } : null;
    default:
      return null;
  }
}

/** The validated entry media_render left on the work order for this form, if any. */
export function readyEntry(wo: WoLike, plan: MediaPlan): MediaEntry | null {
  const list = Array.isArray(wo.meta?.media) ? (wo.meta!.media as MediaEntry[]) : [];
  return list.find((m) => m?.form === plan.formId && typeof m.sha256 === "string" && typeof m.url === "string") ?? null;
}

function mediaDeps(ctx: JobCtx): MediaDeps {
  return ctx.deps.media ?? { store: null, ffmpeg: null };
}

const pulseWait = async (ctx: JobCtx): Promise<number> => {
  const choices = await ctx.tx("ov_app", (c) => loadChoices(c));
  return num(choices, "scheduler.pulse_interval_seconds", [], ctx.deps.clock.now(), envClass(ctx.deps)) * 4;
};

async function holdForSetup(ctx: JobCtx, wo: WoLike | null, e: { scope: string; summary: string; smallestFix: string }): Promise<JobOutcome> {
  const now = ctx.deps.clock.now();
  await ctx.tx("ov_app", async (c) => {
    // Back to queued only from this run's own 'producing' (a concurrent media_render may have blocked it).
    if (wo) await c.query(`update ov.work_orders set state = 'queued', updated_at = $2 where id = $1 and state = 'producing'`, [wo.id, now]);
    await openException(c, { kind: "media_setup", scope: e.scope, summary: e.summary, tried: wo ? [wo.id] : [], ifNoAnswer: "Work that needs this media waits; everything else continues.", smallestFix: e.smallestFix });
  });
  return { kind: "defer", dueAt: new Date(now.getTime() + (await pulseWait(ctx)) * 1000), wake: "setup", reason: e.summary };
}

const STORE_FIX = `Set ${MEDIA_STORE_ENV.url}, ${MEDIA_STORE_ENV.secretKey} and ${MEDIA_STORE_ENV.bucket} (a public bucket) in the host's secret store.`;

async function kitFor(c: pg.PoolClient, wo: WoLike): Promise<{ ok: true; kit: BrandKit } | { ok: false; detail: string }> {
  const acct = wo.account_id ? await one(c, `select identity from ov.accounts where id = $1`, [wo.account_id]) : null;
  return loadBrandKit(c, acct?.identity ?? null);
}

/**
 * Before any model call in produce: setup checks, and for video the media_render job. Returns the outcome produce
 * should return, or null to continue.
 */
export async function mediaPreflight(ctx: JobCtx, wo: WoLike): Promise<JobOutcome | null> {
  const plan = mediaPlanFor(wo);
  if (!plan) return null;
  const m = mediaDeps(ctx);
  if (plan.kind === "video" && readyEntry(wo, plan)) return null;
  if (!m.store) return holdForSetup(ctx, wo, { scope: "media:store", summary: `Media waits: no media store is configured, and ${plan.formId} needs a public URL.`, smallestFix: STORE_FIX });
  const kit = await ctx.tx("ov_app", (c) => kitFor(c, wo));
  if (!kit.ok) return holdForSetup(ctx, wo, { scope: "media:brand_kit", summary: `Media waits: ${kit.detail}`, smallestFix: "Correct the brand kit setting (colours as #rrggbb, logo as a PNG or JPEG data URI)." });
  if (plan.kind === "image") return null;
  if (!m.ffmpeg) return holdForSetup(ctx, wo, { scope: "media:ffmpeg", summary: `Video waits: no ffmpeg is configured for ${plan.formId}.`, smallestFix: "Run media_render jobs on a runner with ffmpeg and ffprobe (OV_FFMPEG_PATH, OV_FFPROBE_PATH)." });
  const now = ctx.deps.clock.now();
  const key = `media_render:${wo.id}:${plan.formId}`;
  const job = await ctx.tx("ov_app", (c) => one(c, `select state, last_error from ov.jobs where key = $1`, [key]));
  if (job?.state === "dead") {
    await ctx.tx("ov_app", async (c) => {
      await c.query(`update ov.work_orders set state = 'blocked', updated_at = $2 where id = $1`, [wo.id, now]);
      await c.query(`insert into ov.defects (kind, subject, detail) values ('media', $1, $2)`, [wo.id, { defects: [{ code: "render_failed", detail: String(job.last_error ?? "media_render failed").slice(0, 300) }] }]);
    });
    return { kind: "done", result: { blocked: ["render_failed"] } };
  }
  await ctx.tx("ov_app", async (c) => {
    await enqueue(c, { key, class: "media_render", payload: { workOrderId: wo.id, form: plan.formId, channel: wo.channel, accountId: wo.account_id }, dueAt: now, fairnessKey: `media_render:${wo.channel}` });
    await c.query(`update ov.work_orders set state = 'queued', updated_at = $2 where id = $1 and state = 'producing'`, [wo.id, now]);
  });
  return { kind: "defer", dueAt: new Date(now.getTime() + (await pulseWait(ctx)) * 1000), wake: "media", reason: `waiting for ${plan.formId}` };
}

// ------------------------------------------------------------------------------------------------
// Designer with targeted repair.

type DesignerInput = { headline: string; facts: Array<{ id: string; statement: string; source?: string }>; size: { w: number; h: number }; brand: "legiit_brand" | "chris_personal"; layout?: "list" | "checklist" | "title" | "stat" };

async function designWithRepairs<T>(ctx: JobCtx, input: DesignerInput, render: (d: Design) => Promise<{ defects: Defect[]; value: T | null }>, maxRepairs: number, firstRepair: Defect[] = []): Promise<{ value: T | null; defects: Defect[]; design: Design; runIds: string[]; repairs: number; repaired: Defect[] }> {
  const opts = { purpose: "live" as const, jobId: ctx.job.id, usage: ctx.usage };
  // The layout under test is the experiment's arm, decided in code: the design is rendered in it whatever the role
  // returned, so learning compares what was actually published.
  const arm = (d: Design): Design => (input.layout ? { ...d, layout: input.layout } : d);
  // A design asked for again after the asset's review read the earlier one starts from that review's findings.
  let run = await runRole(ctx.deps, "designer", firstRepair.length ? { ...input, repair: firstRepair } : input, opts);
  const runIds = [run.runId];
  // The role's own output checks (an unverified number, say) and the render's checks together, so one repair round
  // sees every defect, as the copy loop does.
  const check = async (o: Design, roleDefects: Defect[]) => {
    const x = await render(arm(o));
    return { defects: [...roleDefects, ...x.defects], value: roleDefects.length ? null : x.value };
  };
  let r = await check(run.output, run.defects);
  let defects = r.defects;
  let repairs = 0;
  // What each repair round was asked to fix, recorded with the asset (overflow, a blocked claim on the image, …).
  const repaired: Defect[] = [...firstRepair];
  while (defects.length && repairs < maxRepairs) {
    const before = defects.length;
    for (const x of defects) if (!repaired.some((y) => y.code === x.code && y.detail === x.detail)) repaired.push({ code: x.code, detail: x.detail });
    run = await runRole(ctx.deps, "designer", { ...input, repair: defects }, opts);
    runIds.push(run.runId);
    r = await check(run.output, run.defects);
    defects = r.defects;
    repairs++;
    if (defects.length >= before) break;
  }
  return { value: defects.length ? null : r.value, defects, design: arm(run.output), runIds, repairs, repaired };
}

/** A headline candidate from the final copy: its title, else its first sentence, without URLs or hashtags. */
export function headlineFrom(content: Pick<AssetDraftContent, "title" | "text">): string {
  const base = (content.title?.trim() || content.text).replace(/\bhttps?:\/\/\S+/g, " ").replace(/(^|\s)#\w+/g, " ").replace(/\s+/g, " ").trim();
  const first = base.split(/(?<=[.!?])\s/)[0] ?? base;
  return first.slice(0, 200);
}

// ------------------------------------------------------------------------------------------------
// Rights, seller rule and recording.

function baseRights(kit: BrandKit, fileSha: string): RightsEntry[] {
  return [
    { id: fileSha, licensed: true, kind: "own_render", holder: "Legiit Overvoid (rendered from its own layout)", basis: "owned" },
    { id: `font:${FONT_LICENCE.name}`, licensed: true, kind: "font", holder: "The Inter Project Authors", basis: "licensed", licence: FONT_LICENCE.licence },
    { id: `kit:${kit.id}`, licensed: true, kind: "brand_kit", holder: kit.neutralDefault ? "neutral default kit (no brand material)" : kit.label, basis: kit.neutralDefault ? "owned" : "recorded brand kit" },
  ];
}

/** The texts a design puts on the image, by the designer's field name (headline, sub, bullets.0, …). */
function designFields(d: Design): Record<string, string> {
  const f: Record<string, string> = { headline: d.headline };
  if (d.sub) f.sub = d.sub;
  d.bullets.forEach((t, i) => (f[`bullets.${i}`] = t));
  return f;
}

/** On-image text and captions read by the deterministic seller-rule patterns before anything is stored. */
function sellerRuleDefects(imageText: string[], captions: CaptionSegment[]): Defect[] {
  const fields: Record<string, string> = {};
  imageText.forEach((t, i) => (fields[`imageText${i}`] = t));
  captions.forEach((t, i) => (fields[`caption${i}`] = t.text));
  return findRecruitmentWording(fields).map((h) => ({ code: "seller_rule", detail: `${h.field}: "${h.match}" recruits sellers or freelancers` }));
}

const hashOf = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");

async function recordAsset(c: pg.PoolClient, woId: string, e: MediaEntry, validation: Record<string, unknown>, inputHash: string): Promise<void> {
  await c.query(
    `insert into ov.media_assets (work_order_id, form, kind, store, storage_key, url, content_type, sha256, bytes, width, height, duration_seconds, rights, validation, image_text, source_id, input_hash)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) on conflict (work_order_id, form, input_hash) do nothing`,
    [woId, e.form, e.type, e.store, e.key, e.url, e.contentType, e.sha256, e.bytes, e.width, e.height, e.seconds ?? null, JSON.stringify(e.rights), validation, JSON.stringify([...e.imageText, ...(e.captions ?? []).map((s) => s.text)]), e.sourceId ?? null, inputHash],
  );
}

/** Merge entries' rights for the asset version (dispatch blocks any entry that is not licensed). */
export function rightsOf(entries: MediaEntry[]): RightsEntry[] {
  const seen = new Map<string, RightsEntry>();
  for (const e of entries) for (const r of e.rights) if (!seen.has(r.id)) seen.set(r.id, r);
  return [...seen.values()];
}

/** The content with its media: the entry, the text drawn on it and its captions. */
export function withMedia(content: AssetDraftContent, entries: MediaEntry[]): AssetDraftContent {
  const imageText = [...(content.imageText ?? []), ...entries.flatMap((e) => e.imageText)];
  const captions = entries.flatMap((e) => e.captions ?? []).map((s) => s.text).join(" ").trim();
  return { ...content, media: entries, imageText, ...(captions ? { captions } : {}), ...(entries[0] && !content.altText && entries[0].type === "image" ? { altText: entries[0].imageText.join(". ").slice(0, 500) || null } : {}) };
}

/** Provider request fields each adapter reads for media (see src/media/specs.ts `publishing.note`). */
export function mediaRequestFields(operation: string, entries: MediaEntry[]): Record<string, unknown> {
  const e = entries[0];
  if (!e) return {};
  switch (operation) {
    case "tiktok.video.publish":
      return { media: entries, videoUrl: e.url, durationSec: Math.ceil(e.seconds ?? 0) };
    case "pinterest.pins.create":
      return { media: entries, imageUrl: e.url };
    case "youtube.videos.update":
      return { media: entries, thumbnailUrl: e.url };
    case "facebook.page.posts.create":
    case "threads.posts.create":
      // A photo or video post carries no separate link field; the link stays in the text.
      return { media: entries, link: null };
    default:
      return { media: entries };
  }
}

// ------------------------------------------------------------------------------------------------
// Inline image step (produce).

export interface ImageStepResult {
  content: AssetDraftContent;
  defects: Defect[];
  rights: RightsEntry[];
  designerRuns: string[];
}

/** Render, validate, store and attach the image a work order needs (or the video media_render left for it). */
/**
 * `textDefects` checks each text the design draws on the image, by its field (claims, family 11), inside the design
 * repair loop, so a blocked claim on the image goes back to the designer as a targeted repair, like overflow.
 */
export async function attachMedia(ctx: JobCtx, a: { wo: WoLike; content: AssetDraftContent; facts: DesignerInput["facts"]; voice: DesignerInput["brand"]; maxRepairs: number; repair?: Defect[]; textDefects?: (fields: Record<string, string>) => Defect[]; layout?: DesignerInput["layout"] }): Promise<ImageStepResult> {
  const plan = mediaPlanFor(a.wo);
  if (!plan) return { content: a.content, defects: [], rights: [], designerRuns: [] };
  if (plan.kind === "video") {
    const e = readyEntry(a.wo, plan);
    if (!e) return { content: a.content, defects: [{ code: "media_missing", detail: `${plan.formId} has not been rendered` }], rights: [], designerRuns: [] };
    return { content: withMedia(a.content, [e]), defects: [], rights: e.rights, designerRuns: [] };
  }
  const store = mediaDeps(ctx).store;
  if (!store) return { content: a.content, defects: [{ code: "media_store_missing", detail: STORE_FIX }], rights: [], designerRuns: [] };
  const kitR = await ctx.tx("ov_app", (c) => kitFor(c, a.wo));
  if (!kitR.ok) return { content: a.content, defects: [{ code: "brand_kit_invalid", detail: kitR.detail }], rights: [], designerRuns: [] };
  const kit = kitR.kit;
  const spec = mediaSpec(plan.formId);
  const input: DesignerInput = { headline: headlineFrom(a.content), facts: a.facts, size: { w: spec.width, h: spec.height }, brand: a.voice, ...(a.layout ? { layout: a.layout } : {}) };
  const t0 = Date.now();
  const d = await designWithRepairs(ctx, input, async (design) => {
    const text = a.textDefects ? a.textDefects(designFields(design)) : [];
    const r = renderImageForm(plan.formId, design, kit);
    if (!r.ok) return { defects: [...r.defects, ...text], value: null };
    const seller = sellerRuleDefects(r.image.imageText, []);
    return seller.length || text.length ? { defects: [...seller, ...text], value: null } : { defects: [], value: r.image };
  }, a.maxRepairs, a.repair ?? []);
  ctx.usage.renderSeconds += (Date.now() - t0) / 1000;
  if (!d.value) return { content: a.content, defects: d.defects.map((x) => ({ ...x, detail: `${plan.formId}: ${x.detail}` })), rights: [], designerRuns: d.runIds };
  const img = d.value;
  const stored = await store.put(img.bytes, img.contentType);
  const entry: MediaEntry = {
    url: stored.url, type: "image", width: img.width, height: img.height, contentType: img.contentType, mimeType: img.contentType, sha256: stored.sha256, bytes: stored.bytes,
    rights: baseRights(kit, stored.sha256), form: plan.formId, store: store.kind, key: stored.key, origin: "layout", imageText: img.imageText, kit: { id: kit.id, neutralDefault: kit.neutralDefault },
  };
  await ctx.tx("ov_app", (c) => recordAsset(c, a.wo.id, entry, { passed: true, spec: plan.formId, width: img.width, height: img.height, contentType: img.contentType, quality: img.quality, contrast: img.contrast, design: d.design, repairs: d.repairs, repaired: d.repaired }, hashOf({ form: plan.formId, design: d.design, kit })));
  return { content: withMedia(a.content, [entry]), defects: [], rights: entry.rights, designerRuns: d.runIds };
}

// ------------------------------------------------------------------------------------------------
// media_render job (video).

const RIGHTS_BASES = new Set(["owned", "licensed"]);

/** Why a recorded source may not be used, or null when its rights record allows the clip. */
export function sourceRightsDefect(row: { rights: any; revoked_at: Date | null }, now: Date): Defect | null {
  if (row.revoked_at) return { code: "rights_revoked", detail: "the source's rights record was revoked" };
  const r = row.rights ?? {};
  if (!RIGHTS_BASES.has(r.basis)) return { code: "rights_missing", detail: "the source's rights basis must be owned or licensed" };
  if (typeof r.holder !== "string" || !r.holder.trim()) return { code: "rights_missing", detail: "the source's rights holder is not recorded" };
  if (r.basis === "licensed" && (typeof r.licence !== "string" || !r.licence.trim())) return { code: "rights_missing", detail: "a licensed source needs its licence recorded" };
  if (typeof r.recordedBy !== "string" || !r.recordedBy.trim()) return { code: "rights_missing", detail: "the person who recorded the rights is not named" };
  if (r.expiresAt && !(Date.parse(r.expiresAt) > now.getTime())) return { code: "rights_expired", detail: `the source's rights expired at ${r.expiresAt}` };
  return null;
}

/** Transcript segments from the recorded jsonb, keeping only well-formed ones. */
function transcriptOf(v: unknown): TranscriptSegment[] {
  return (Array.isArray(v) ? v : []).filter((s): s is TranscriptSegment => typeof s?.start === "number" && typeof s?.end === "number" && typeof s?.text === "string");
}

async function blockWorkOrder(ctx: JobCtx, woId: string, defects: Defect[]): Promise<JobOutcome> {
  const now = ctx.deps.clock.now();
  await ctx.tx("ov_app", async (c) => {
    await c.query(`update ov.work_orders set state = 'blocked', updated_at = $2 where id = $1 and state in ('queued', 'producing')`, [woId, now]);
    await c.query(`insert into ov.defects (kind, subject, detail) values ('media', $1, $2)`, [woId, { defects }]);
    await c.query(`update ov.jobs set due_at = $2, updated_at = $2 where key = $1 and state = 'deferred'`, [`produce:${woId}`, now]);
  });
  return { kind: "done", result: { blocked: defects.map((d) => d.code) } };
}

export const mediaRenderHandler: Handler = async (ctx) => {
  const { deps } = ctx;
  const now = deps.clock.now();
  const woId = String(ctx.job.payload.workOrderId);
  const formId = String(ctx.job.payload.form) as MediaFormId;
  const wo = await ctx.tx("ov_app", (c) => one<WoLike & { state: string; objective: string | null }>(c, `select * from ov.work_orders where id = $1`, [woId]));
  // produce may be between its own state changes for this work order ('producing'); both mean it waits for media.
  if (!wo || !["queued", "producing"].includes(wo.state)) return { kind: "done", result: { skipped: "work order not waiting for media" } };
  const plan = mediaPlanFor(wo);
  if (!plan || plan.formId !== formId || plan.kind !== "video") return { kind: "done", result: { skipped: "no video needed" } };
  if (readyEntry(wo, plan)) return { kind: "done", result: { skipped: "already rendered" } };
  const m = mediaDeps(ctx);
  if (!m.store) return holdForSetup(ctx, null, { scope: "media:store", summary: `Media waits: no media store is configured, and ${formId} needs a public URL.`, smallestFix: STORE_FIX });
  if (!m.ffmpeg) return holdForSetup(ctx, null, { scope: "media:ffmpeg", summary: `Video waits: no ffmpeg is configured for ${formId}.`, smallestFix: "Run media_render jobs on a runner with ffmpeg and ffprobe (OV_FFMPEG_PATH, OV_FFPROBE_PATH)." });
  const avail = await ffmpegAvailable(m.ffmpeg);
  if (!avail.ok) return holdForSetup(ctx, null, { scope: "media:ffmpeg", summary: `Video waits: ffmpeg is not usable on this runner (${avail.detail}).`, smallestFix: "Install ffmpeg with libx264 and aac on the media runner, or point OV_FFMPEG_PATH and OV_FFPROBE_PATH at it." });
  const kitR = await ctx.tx("ov_app", (c) => kitFor(c, wo));
  if (!kitR.ok) return holdForSetup(ctx, null, { scope: "media:brand_kit", summary: `Media waits: ${kitR.detail}`, smallestFix: "Correct the brand kit setting." });
  const kit = kitR.kit;
  const spec = mediaSpec(formId) as VideoSpec;
  const choices = await ctx.tx("ov_app", (c) => loadChoices(c));
  const maxRepairs = numOrNull(choices, "jobs.max_attempts", ["job_class:produce"], now, envClass(deps)) ?? 0;

  let video: RenderedVideo;
  let origin: MediaEntry["origin"];
  let sourceId: string | null = null;
  let extraRights: RightsEntry[] = [];
  let inputHash: string;
  let validation: Record<string, unknown>;
  const clip = wo.meta?.clip as { videoId?: string | null; start?: number | null; end?: number | null; enclosure?: any } | undefined;
  if (clip && (clip.videoId || clip.enclosure)) {
    // A clip: only from a recorded source whose rights allow it.
    const refs = [clip.videoId, typeof clip.enclosure === "string" ? clip.enclosure : clip.enclosure?.url].filter((x): x is string => typeof x === "string" && !!x);
    const src = await ctx.tx("ov_app", (c) => one(c, `select * from ov.media_sources where external_ref = any($1) order by created_at desc limit 1`, [refs]));
    if (!src) {
      await ctx.tx("ov_app", (c) => openException(c, { kind: "media_source", scope: `media_source:${refs[0]}`, summary: `A clip of ${refs[0]} cannot be made: no source file with its rights is recorded.`, tried: [wo.id], ifNoAnswer: "Clips of this source are not made; other work continues.", smallestFix: `Record the original file of ${refs[0]} with its rights and transcript (ov.media_sources).` }));
      return blockWorkOrder(ctx, wo.id, [{ code: "source_missing", detail: `no recorded source for ${refs.join(", ")}` }]);
    }
    const rd = sourceRightsDefect(src, now);
    if (rd) return blockWorkOrder(ctx, wo.id, [rd]);
    if (src.kind !== "video") return blockWorkOrder(ctx, wo.id, [{ code: "source_unusable", detail: "the recorded source is audio only; a vertical clip needs video footage" }]);
    if (typeof clip.start !== "number" || typeof clip.end !== "number") return blockWorkOrder(ctx, wo.id, [{ code: "clip_range", detail: "the clip has no start and end" }]);
    const bytes = await m.store.get(src.storage_key);
    if (!bytes) return blockWorkOrder(ctx, wo.id, [{ code: "source_missing", detail: `the media store has no object ${src.storage_key}` }]);
    if (sha256(bytes) !== src.sha256) return blockWorkOrder(ctx, wo.id, [{ code: "source_changed", detail: "the stored source no longer matches its recorded sha256" }]);
    const dir = await mkdtemp(join(tmpdir(), "ov-src-"));
    try {
      const path = join(dir, "source");
      await writeFile(path, bytes);
      const r = await renderVerticalClip(m.ffmpeg, spec, { sourcePath: path, start: clip.start, end: clip.end, transcript: transcriptOf(src.transcript) });
      if (!r.ok) return blockWorkOrder(ctx, wo.id, r.defects);
      video = r.video;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    origin = "clip";
    sourceId = src.id;
    extraRights = [{ id: `source:${src.id}`, licensed: true, kind: "source_footage", holder: String(src.rights.holder), basis: String(src.rights.basis), licence: src.rights.licence ?? null }];
    inputHash = hashOf({ form: formId, source: src.sha256, start: clip.start, end: clip.end, transcript: src.transcript });
    validation = { passed: true, spec: formId, probe: video.probe };
  } else {
    // A text-only vertical video from the layout (no footage, no audio).
    const facts = await ctx.tx("ov_app", async (c) => (await all(c, `select key, value from ov.facts where status = 'verified' order by key`)).filter((f) => materialFact(f.key, wo.meta?.event)).map((f) => ({ id: f.key as string, statement: factStatement(f.key, f.value), source: f.value?.source ?? undefined })));
    const acct = wo.account_id ? await ctx.tx("ov_app", (c) => one(c, `select identity from ov.accounts where id = $1`, [wo.account_id])) : null;
    const input: DesignerInput = { headline: String(wo.meta?.headline ?? wo.angle).slice(0, 200), facts, size: { w: spec.width, h: spec.height }, brand: acct?.identity === "chris_personal" ? "chris_personal" : "legiit_brand" };
    const d = await designWithRepairs(ctx, input, async (design) => {
      const r = await renderTextVideo(m.ffmpeg!, spec, design, kit);
      if (!r.ok) return { defects: r.defects, value: null };
      const seller = sellerRuleDefects(r.video.imageText, []);
      return seller.length ? { defects: seller, value: null } : { defects: [], value: r.video };
    }, maxRepairs);
    if (!d.value) return blockWorkOrder(ctx, wo.id, d.defects.map((x) => ({ ...x, detail: `${formId}: ${x.detail}` })));
    video = d.value;
    origin = "text_video";
    inputHash = hashOf({ form: formId, design: d.design, kit });
    validation = { passed: true, spec: formId, probe: video.probe, design: d.design, repairs: d.repairs };
  }
  ctx.usage.renderSeconds += video.renderSeconds;
  const seller = sellerRuleDefects(video.imageText, video.captions);
  if (seller.length) return blockWorkOrder(ctx, wo.id, seller);
  const stored = await m.store.put(video.bytes, video.contentType);
  const entry: MediaEntry = {
    url: stored.url, type: "video", width: video.width, height: video.height, contentType: video.contentType, mimeType: video.contentType, sha256: stored.sha256, bytes: stored.bytes,
    rights: [...baseRights(kit, stored.sha256), ...extraRights], form: formId, store: m.store.kind, key: stored.key, origin, seconds: video.seconds, hasAudio: video.hasAudio,
    imageText: origin === "clip" ? [] : video.imageText, captions: video.captions, kit: { id: kit.id, neutralDefault: kit.neutralDefault }, sourceId,
  };
  await ctx.tx("ov_app", async (c) => {
    await recordAsset(c, wo.id, entry, validation, inputHash);
    const others = (Array.isArray(wo.meta?.media) ? (wo.meta!.media as MediaEntry[]) : []).filter((x) => x?.form !== formId);
    await c.query(`update ov.work_orders set meta = meta || $2, updated_at = $3 where id = $1`, [wo.id, { media: [...others, entry] }, now]);
    await c.query(`update ov.jobs set due_at = $2, updated_at = $2 where key = $1 and state = 'deferred'`, [`produce:${wo.id}`, now]);
  });
  return { kind: "done", result: { form: formId, sha256: entry.sha256, seconds: entry.seconds, origin } };
};
