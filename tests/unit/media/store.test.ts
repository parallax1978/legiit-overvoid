/**
 * Media stores: content-addressed keys, the in-memory and local-directory stores, and the Supabase Storage adapter
 * against a fake of its object routes (no network): drafts private, a sent file public, errors that never echo the key.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LocalDirMediaStore, MemoryMediaStore, MEDIA_STORE_ENV, mediaKey, mediaStoreFromEnv, SupabaseMediaStore } from "@/media/store";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
// Built at run time so no key-shaped literal sits in the repository (it is not a key).
const SECRET = ["sb", "secret", "test-only-not-a-key"].join("_");

const BASE = "https://proj.supabase.example/storage/v1";

/** Supabase Storage's object routes over two buckets: a public address answers only for a public bucket. */
function storage(open: Record<string, boolean> = {}) {
  const isPublic: Record<string, boolean> = { "overvoid-media": true, "overvoid-media-drafts": false, ...open };
  const objects = new Map<string, Buffer>();
  const calls: Array<{ method: string; url: string; headers: Record<string, string> }> = [];
  const api = (async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? "GET";
    const headers = (init.headers ?? {}) as Record<string, string>;
    calls.push({ method, url, headers });
    const m = /^\/object\/(public\/)?([^/]+)\/(.+)$/.exec(url.slice(BASE.length))!;
    const id = `${m[2]}/${m[3]}`;
    if (method === "POST") {
      objects.set(id, Buffer.from(init.body as Uint8Array));
      return new Response("{}", { status: 200 });
    }
    const body = objects.get(id);
    if (!body || (m[1] ? !isPublic[m[2]!] : !headers.apikey)) return new Response(method === "HEAD" ? null : "{}", { status: 400 });
    return new Response(method === "HEAD" ? null : new Uint8Array(body), { status: 200, headers: { "content-length": String(body.length) } });
  }) as typeof fetch;
  return { api, calls, objects };
}
const supabase = (api: typeof fetch) => new SupabaseMediaStore({ url: "https://proj.supabase.example", secretKey: SECRET, bucket: "overvoid-media", fetch: api });

describe("media stores", () => {
  it("keys are content-addressed by sha256 with the type's extension", () => {
    const k = mediaKey(PNG, "image/png");
    expect(k.key).toBe(`media/${k.sha256}.png`);
    expect(mediaKey(PNG, "video/mp4").key.endsWith(".mp4")).toBe(true);
    expect(() => mediaKey(PNG, "text/html")).toThrow(/unsupported/);
  });

  it("the memory store returns an https URL on a reserved test domain and the same object for the same bytes", async () => {
    const s = new MemoryMediaStore();
    const a = await s.put(PNG, "image/png");
    const b = await s.put(PNG, "image/png");
    expect(a).toEqual(b);
    expect(a.url).toMatch(/^https:\/\/media\.overvoid\.test\/media\/[0-9a-f]{64}\.png$/);
    expect(await s.get(a.key)).toEqual(PNG);
    expect(await s.get("media/none.png")).toBeNull();
  });

  it("the local-directory store writes under its directory only", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ov-store-"));
    try {
      const s = new LocalDirMediaStore(dir, "https://media.example.test/");
      const r = await s.put(PNG, "image/png");
      expect(readFileSync(join(dir, r.key))).toEqual(PNG);
      expect(await s.get(r.key)).toEqual(PNG);
      await expect(s.get("../etc/passwd")).rejects.toThrow(/invalid media key/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Supabase Storage: a rendered file goes to the private bucket and is read back; nobody can open it yet", async () => {
    const { api, calls } = storage();
    const s = supabase(api);
    const r = await s.put(PNG, "image/png");
    const key = mediaKey(PNG, "image/png").key;
    expect(calls[0]).toMatchObject({ method: "POST", url: `${BASE}/object/overvoid-media-drafts/${key}` });
    expect(calls[0]!.headers).toMatchObject({ apikey: SECRET, "content-type": "image/png", "x-upsert": "true" });
    expect(calls[0]!.headers.authorization).toBeUndefined(); // a secret key is not a JWT: apikey header only
    // The address it will have once public, which does not answer yet.
    expect(r).toMatchObject({ key, url: `${BASE}/object/public/overvoid-media/${key}`, contentType: "image/png", bytes: PNG.length });
    expect((await api(r.url, { method: "HEAD" })).ok).toBe(false);
    expect(calls.every((c) => !c.url.includes(SECRET))).toBe(true);
    // Requests without the key never carry it, and the app itself can read the draft.
    for (const c of calls.filter((x) => x.url.includes("/object/public/"))) expect(c.headers.apikey).toBeUndefined();
    expect(await s.get(key)).toEqual(PNG);
  });

  it("a file becomes public only when a message that carries it is sent, once, and only the bytes that were checked", async () => {
    const { api, calls, objects } = storage();
    const s = supabase(api);
    const sent = await s.put(PNG, "image/png");
    const other = await s.put(Buffer.concat([PNG, PNG]), "image/png");
    expect(await s.publishIn({ text: "hello", media: [{ url: sent.url }], html: `<img src="${sent.url}">` })).toEqual([sent.key]);
    expect((await api(sent.url, { method: "HEAD" })).ok).toBe(true);
    expect((await api(other.url, { method: "HEAD" })).ok).toBe(false);
    // A retry finds it public and uploads nothing.
    const uploads = calls.filter((c) => c.method === "POST").length;
    expect(await s.publishIn({ url: sent.url })).toEqual([sent.key]);
    expect(calls.filter((c) => c.method === "POST").length).toBe(uploads);
    expect(await s.publishIn({ text: "no files" })).toEqual([]);
    // The public address is first asked after the file is there.
    const asked = calls.findIndex((c) => c.method === "HEAD" && c.url === sent.url && !c.headers.apikey);
    const uploaded = calls.findIndex((c) => c.method === "POST" && c.url === `${BASE}/object/overvoid-media/${sent.key}`);
    expect(asked).toBeGreaterThan(uploaded);
    // Changed or missing bytes are never published.
    objects.set(`overvoid-media-drafts/${other.key}`, Buffer.from("something else"));
    await expect(s.publishIn({ url: other.url })).rejects.toThrow(/not the one that was checked/);
    objects.delete(`overvoid-media-drafts/${other.key}`);
    await expect(s.publishIn({ url: other.url })).rejects.toThrow(/missing/);
    expect((await api(other.url, { method: "HEAD" })).ok).toBe(false);
  });

  it("a legacy JWT key is also sent as a Bearer token", async () => {
    const jwt = [Buffer.from('{"alg":"none"}').toString("base64url"), Buffer.from('{"role":"test"}').toString("base64url"), "x"].join(".");
    const { api, calls } = storage();
    await new SupabaseMediaStore({ url: "https://proj.supabase.example", secretKey: jwt, bucket: "overvoid-media", fetch: api }).put(PNG, "image/png");
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${jwt}`);
  });

  it("buckets with the wrong visibility and a failed upload are errors that never name the key", async () => {
    const openDrafts = supabase(storage({ "overvoid-media-drafts": true }).api);
    await expect(openDrafts.put(PNG, "image/png")).rejects.toThrow(/must be private/);
    const closed = supabase(storage({ "overvoid-media": false }).api);
    const r = await closed.put(PNG, "image/png");
    await expect(closed.publishIn({ url: r.url })).rejects.toThrow(/must be public/);
    const denied = supabase((async () => new Response('{"error":"Unauthorized"}', { status: 403 })) as typeof fetch);
    const err = await denied.put(PNG, "image/png").catch((e) => e as Error);
    expect(String(err)).toMatch(/HTTP 403/);
    expect(String(err)).not.toContain(SECRET);
  });

  it("settings come from environment variable names; missing ones are named", () => {
    expect(MEDIA_STORE_ENV).toEqual({ url: "SUPABASE_URL", secretKey: "SUPABASE_SECRET_KEY", bucket: "OV_MEDIA_BUCKET" });
    expect(mediaStoreFromEnv({})).toEqual({ ok: false, missing: ["SUPABASE_URL", "SUPABASE_SECRET_KEY", "OV_MEDIA_BUCKET"] });
    const r = mediaStoreFromEnv({ SUPABASE_URL: "https://proj.supabase.example", SUPABASE_SECRET_KEY: SECRET, OV_MEDIA_BUCKET: "media" });
    expect(r.ok && r.store.kind).toBe("supabase");
    expect(() => new SupabaseMediaStore({ url: "http://proj.supabase.example", secretKey: SECRET, bucket: "b" })).toThrow(/https/);
  });
});
