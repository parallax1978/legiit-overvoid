/**
 * Where rendered media lives. Instagram, Threads, Facebook, Pinterest, TikTok (PULL_FROM_URL) and YouTube (through
 * the adapter's fetch) all take media from a public https URL, so every store returns one.
 *
 * Keys are content-addressed (`media/<sha256>.<ext>`): the same bytes always land at the same key and URL, so a
 * retried render never creates a second object.
 *
 * Supabase Storage reference adapter (https://supabase.com/docs/reference/javascript/storage-from-upload and the
 * storage-js client source, read 2026-12-19):
 *   upload    POST {SUPABASE_URL}/storage/v1/object/{bucket}/{key}, headers content-type, cache-control, x-upsert
 *   download  GET  {SUPABASE_URL}/storage/v1/object/{bucket}/{key} (authenticated)
 *   public    {SUPABASE_URL}/storage/v1/object/public/{bucket}/{key} (the bucket must be public)
 * Two buckets: everything rendered goes to a private one (`<bucket>-drafts`), so a draft nobody has cleared cannot be
 * opened by its address. The address an entry carries is the one it will have once public: the key is the checksum of
 * the bytes, so it is known beforehand. `publishIn` copies a file to the public bucket when the send it belongs to has
 * passed every check, and only the exact bytes that were checked.
 *
 * Settings are read from the environment by name only: SUPABASE_URL, SUPABASE_SECRET_KEY (a secret API key, sent in
 * the `apikey` header; a legacy service-role JWT is also sent as a Bearer token) and OV_MEDIA_BUCKET.
 * What was stored is read back with HEAD: a draft must be there and not publicly readable, a published file must be.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

export interface StoredMedia {
  key: string;
  url: string;
  contentType: string;
  sha256: string;
  bytes: number;
}

export interface MediaStore {
  /** "memory", "local-dir" or "supabase": recorded with each asset. */
  readonly kind: string;
  put(body: Buffer, contentType: string): Promise<StoredMedia>;
  /** Bytes stored under a key (source footage recorded by a person), or null when absent. */
  get(key: string): Promise<Buffer | null>;
  /**
   * Make every stored file a message refers to public, just before the provider is asked to fetch it. Returns the keys.
   * Absent on a store whose files are public from the start.
   */
  publishIn?(message: unknown): Promise<string[]>;
}

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "video/mp4": "mp4", "audio/mpeg": "mp3", "audio/mp4": "m4a" };

export function mediaKey(body: Buffer, contentType: string): { key: string; sha256: string } {
  const ext = EXT[contentType];
  if (!ext) throw new Error(`unsupported media type ${contentType}`);
  const sha256 = createHash("sha256").update(body).digest("hex");
  return { key: `media/${sha256}.${ext}`, sha256 };
}

/** A key `mediaKey` makes, at the start of a text. */
const MEDIA_KEY = /^media\/[0-9a-f]{64}\.(?:png|jpg|mp4|mp3|m4a)/;

const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,500}$/;
function checkKey(key: string) {
  if (!SAFE_KEY.test(key) || key.includes("..") || key.includes("//")) throw new Error(`invalid media key ${JSON.stringify(key).slice(0, 80)}`);
}

/** In-memory store for tests and the emulator harness. URLs use the reserved .test domain. */
export class MemoryMediaStore implements MediaStore {
  readonly kind = "memory";
  readonly objects = new Map<string, { body: Buffer; contentType: string }>();
  constructor(private baseUrl = "https://media.overvoid.test/") {}
  async put(body: Buffer, contentType: string): Promise<StoredMedia> {
    const { key, sha256 } = mediaKey(body, contentType);
    this.objects.set(key, { body: Buffer.from(body), contentType });
    return { key, url: new URL(key, this.baseUrl).toString(), contentType, sha256, bytes: body.length };
  }
  /** Seed an object under an exact key (tests: recorded source footage). */
  seed(key: string, body: Buffer, contentType: string) {
    checkKey(key);
    this.objects.set(key, { body, contentType });
  }
  async get(key: string): Promise<Buffer | null> {
    return this.objects.get(key)?.body ?? null;
  }
}

/** A local directory served at a base URL (development, or a host that serves a directory publicly). */
export class LocalDirMediaStore implements MediaStore {
  readonly kind = "local-dir";
  constructor(private dir: string, private baseUrl: string) {}
  private path(key: string): string {
    checkKey(key);
    const root = resolve(this.dir);
    const p = resolve(root, key);
    if (!p.startsWith(root + "/")) throw new Error("media key leaves the store directory");
    return p;
  }
  async put(body: Buffer, contentType: string): Promise<StoredMedia> {
    const { key, sha256 } = mediaKey(body, contentType);
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, body);
    return { key, url: new URL(key, this.baseUrl).toString(), contentType, sha256, bytes: body.length };
  }
  async get(key: string): Promise<Buffer | null> {
    try {
      return await readFile(this.path(key));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  }
}

export interface SupabaseStoreConfig {
  url: string;
  secretKey: string;
  /** The public bucket; drafts go to the private one beside it (`draftBucketOf`). */
  bucket: string;
  fetch?: typeof fetch;
}

/** The private bucket that belongs to a public one. */
export const draftBucketOf = (bucket: string): string => `${bucket}-drafts`;

/** Content-addressed objects never change, so caches may keep them for a year. */
const CACHE_SECONDS = 365 * 24 * 3600;

export class SupabaseMediaStore implements MediaStore {
  readonly kind = "supabase";
  private base: string;
  private f: typeof fetch;
  constructor(private cfg: SupabaseStoreConfig) {
    const u = new URL(cfg.url);
    if (u.protocol !== "https:" && u.hostname !== "127.0.0.1" && u.hostname !== "localhost") throw new Error("SUPABASE_URL must be https");
    if (!/^[a-z0-9][a-z0-9._-]{0,62}$/.test(cfg.bucket) || draftBucketOf(cfg.bucket).length > 63) throw new Error("OV_MEDIA_BUCKET is not a valid bucket name");
    this.base = `${u.origin}/storage/v1`;
    this.f = cfg.fetch ?? fetch;
  }
  private auth(): Record<string, string> {
    const k = this.cfg.secretKey;
    // Secret API keys go in `apikey`; a legacy JWT key is also accepted as a Bearer token.
    return /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(k) ? { apikey: k, authorization: `Bearer ${k}` } : { apikey: k };
  }
  publicUrl(key: string): string {
    return `${this.base}/object/public/${this.cfg.bucket}/${encodeURI(key)}`;
  }
  private async upload(bucket: string, key: string, body: Buffer, contentType: string): Promise<void> {
    const res = await this.f(`${this.base}/object/${bucket}/${encodeURI(key)}`, {
      method: "POST",
      headers: { ...this.auth(), "content-type": contentType, "cache-control": `max-age=${CACHE_SECONDS}`, "x-upsert": "true" },
      body: new Uint8Array(body),
    });
    if (!res.ok) throw new Error(`media upload failed: HTTP ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`);
  }
  private checkLength(res: Response, bytes: number, what: string): void {
    const len = res.headers.get("content-length");
    if (len !== null && Number(len) !== bytes) throw new Error(`the ${what} has ${len} bytes; ${bytes} were uploaded`);
  }
  async put(body: Buffer, contentType: string): Promise<StoredMedia> {
    const { key, sha256 } = mediaKey(body, contentType);
    const drafts = draftBucketOf(this.cfg.bucket);
    await this.upload(drafts, key, body, contentType);
    const head = await this.f(`${this.base}/object/${drafts}/${encodeURI(key)}`, { method: "HEAD", headers: this.auth() });
    if (!head.ok) throw new Error(`the stored draft could not be read back (HTTP ${head.status})`);
    this.checkLength(head, body.length, "stored draft");
    const open = await this.f(`${this.base}/object/public/${drafts}/${encodeURI(key)}`, { method: "HEAD" });
    if (open.ok) throw new Error(`drafts can be read by anyone: the bucket ${drafts} must be private`);
    return { key, url: this.publicUrl(key), contentType, sha256, bytes: body.length };
  }
  async get(key: string): Promise<Buffer | null> {
    checkKey(key);
    for (const bucket of [draftBucketOf(this.cfg.bucket), this.cfg.bucket]) {
      const res = await this.f(`${this.base}/object/${bucket}/${encodeURI(key)}`, { headers: this.auth() });
      if (res.status === 404 || res.status === 400) continue;
      if (!res.ok) throw new Error(`media download failed: HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    }
    return null;
  }
  async publishIn(message: unknown): Promise<string[]> {
    const at = `${this.base}/object/public/${this.cfg.bucket}/`;
    const text = JSON.stringify(message) ?? "";
    const keys = new Set<string>();
    for (let i = text.indexOf(at); i >= 0; i = text.indexOf(at, i + 1)) {
      const key = MEDIA_KEY.exec(text.slice(i + at.length, i + at.length + 100))?.[0];
      if (key) keys.add(key);
    }
    for (const key of keys) {
      // Asked of the storage itself: a "no" from the public address could be remembered by the network in front of it.
      const there = await this.f(`${this.base}/object/${this.cfg.bucket}/${encodeURI(key)}`, { method: "HEAD", headers: this.auth() });
      if (!there.ok) {
        const body = await this.get(key);
        if (!body) throw new Error(`the stored file ${key} is missing, so its message cannot be sent`);
        const contentType = Object.keys(EXT).find((t) => EXT[t] === key.split(".").at(-1))!;
        if (mediaKey(body, contentType).key !== key) throw new Error(`the stored file ${key} is not the one that was checked`);
        await this.upload(this.cfg.bucket, key, body, contentType);
      }
      const head = await this.f(this.publicUrl(key), { method: "HEAD" });
      if (!head.ok) throw new Error(`the published file is not public at its URL (HTTP ${head.status}); the bucket ${this.cfg.bucket} must be public`);
    }
    return [...keys];
  }
}

/** Environment variable names the store reads (never their values in logs or errors). */
export const MEDIA_STORE_ENV = { url: "SUPABASE_URL", secretKey: "SUPABASE_SECRET_KEY", bucket: "OV_MEDIA_BUCKET" } as const;

/** The configured store, or the names of the missing settings. */
export function mediaStoreFromEnv(env: Record<string, string | undefined> = process.env): { ok: true; store: MediaStore } | { ok: false; missing: string[] } {
  const missing = Object.values(MEDIA_STORE_ENV).filter((name) => !env[name]?.trim());
  if (missing.length) return { ok: false, missing };
  return { ok: true, store: new SupabaseMediaStore({ url: env.SUPABASE_URL!.trim(), secretKey: env.SUPABASE_SECRET_KEY!.trim(), bucket: env.OV_MEDIA_BUCKET!.trim() }) };
}

