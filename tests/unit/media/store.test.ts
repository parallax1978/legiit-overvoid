/**
 * Media stores: content-addressed keys, the in-memory and local-directory stores, and the Supabase Storage adapter
 * against a fake fetch (no network): upload path and headers, public URL read back, errors that never echo the key.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LocalDirMediaStore, MemoryMediaStore, MEDIA_STORE_ENV, mediaKey, mediaStoreFromEnv, SupabaseMediaStore } from "@/media/store";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
// Built at run time so no key-shaped literal sits in the repository (it is not a key).
const SECRET = ["sb", "secret", "test-only-not-a-key"].join("_");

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

  it("Supabase Storage: POST to /storage/v1/object/{bucket}/{key} with apikey, upsert and type; HEAD the public URL", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchFake = (async (url: string | URL, init: RequestInit = {}) => {
      calls.push({ url: String(url), init });
      if (init.method === "POST") return new Response(JSON.stringify({ Key: "k", Id: "i" }), { status: 200 });
      if (init.method === "HEAD") return new Response(null, { status: 200, headers: { "content-length": String(PNG.length), "content-type": "image/png" } });
      return new Response(PNG, { status: 200 });
    }) as typeof fetch;
    const s = new SupabaseMediaStore({ url: "https://proj.supabase.example", secretKey: SECRET, bucket: "overvoid-media", fetch: fetchFake });
    const r = await s.put(PNG, "image/png");
    const key = mediaKey(PNG, "image/png").key;
    expect(calls[0]!.url).toBe(`https://proj.supabase.example/storage/v1/object/overvoid-media/${key}`);
    const h = calls[0]!.init.headers as Record<string, string>;
    expect(h).toMatchObject({ apikey: SECRET, "content-type": "image/png", "x-upsert": "true" });
    expect(h.authorization).toBeUndefined(); // a secret key is not a JWT: apikey header only
    expect(calls[1]).toMatchObject({ url: `https://proj.supabase.example/storage/v1/object/public/overvoid-media/${key}`, init: { method: "HEAD" } });
    expect(r).toMatchObject({ key, url: calls[1]!.url, contentType: "image/png", bytes: PNG.length });
    expect(calls.every((c) => !c.url.includes(SECRET))).toBe(true);
    expect(await s.get(key)).toEqual(PNG);
  });

  it("a legacy JWT key is also sent as a Bearer token", async () => {
    let seen: Record<string, string> = {};
    const jwt = [Buffer.from('{"alg":"none"}').toString("base64url"), Buffer.from('{"role":"test"}').toString("base64url"), "x"].join(".");
    const s = new SupabaseMediaStore({ url: "https://proj.supabase.example", secretKey: jwt, bucket: "b", fetch: (async (_u: string, init: RequestInit = {}) => {
      if (init.method === "POST") seen = init.headers as Record<string, string>;
      return new Response(null, { status: 200 });
    }) as typeof fetch });
    await s.put(PNG, "image/png");
    expect(seen.authorization).toBe(`Bearer ${jwt}`);
  });

  it("a private bucket or a failed upload is an error naming the status, never the key", async () => {
    const privateBucket = new SupabaseMediaStore({ url: "https://proj.supabase.example", secretKey: SECRET, bucket: "b", fetch: (async (_u: string, init: RequestInit = {}) => new Response("{}", { status: init.method === "HEAD" ? 400 : 200 })) as typeof fetch });
    await expect(privateBucket.put(PNG, "image/png")).rejects.toThrow(/not public.*HTTP 400/);
    const denied = new SupabaseMediaStore({ url: "https://proj.supabase.example", secretKey: SECRET, bucket: "b", fetch: (async () => new Response('{"error":"Unauthorized"}', { status: 403 })) as typeof fetch });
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
