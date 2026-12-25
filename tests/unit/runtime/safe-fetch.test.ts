import { describe, it, expect } from "vitest";
import { isPublicAddress, checkUrl, createSafeFetch, UnsafeDestination, publicOnlyLookup } from "../../../src/runtime/safe-fetch";
import { bearerMatches } from "../../../src/runtime/bearer";

describe("public addresses only", () => {
  it.each([
    ["8.8.8.8", true], ["1.1.1.1", true], ["2606:4700:4700::1111", true],
    ["10.1.2.3", false], ["172.16.0.1", false], ["172.31.255.255", false], ["192.168.1.1", false], ["127.0.0.1", false],
    ["169.254.169.254", false], ["100.64.0.1", false], ["0.0.0.0", false], ["224.0.0.1", false], ["198.18.0.1", false],
    ["::1", false], ["::", false], ["fe80::1", false], ["fd00::1", false], ["::ffff:127.0.0.1", false], ["::ffff:8.8.8.8", true],
    ["64:ff9b::a00:1", false], ["2002:a00:1::", false], ["not-an-ip", false],
  ])("%s → %s", (ip, ok) => expect(isPublicAddress(ip)).toBe(ok));

  it("refuses schemes, credentials, ports and private literals", () => {
    for (const u of ["ftp://example.com/x", "https://user:pw@example.com/", "https://example.com:8080/", "http://127.0.0.1/", "http://[::1]/", "http://10.0.0.5/", "https://localhost/", "https://metadata.internal/"]) {
      expect(() => checkUrl(new URL(u)), u).toThrow(UnsafeDestination);
    }
    expect(() => checkUrl(new URL("https://legiit.com/sitemap.xml"))).not.toThrow();
  });

  it("the connection's own lookup refuses a name that resolves privately", async () => {
    const err = await new Promise<any>((resolve) => publicOnlyLookup("localhost", {}, (e) => resolve(e)));
    expect(err).toBeInstanceOf(UnsafeDestination);
  });
});

describe("redirects are rechecked hop by hop", () => {
  function transport(routes: Record<string, () => Response>, seen: Array<{ url: string; auth: string | null; method: string }>) {
    return async (input: string | URL, init?: RequestInit) => {
      const url = input.toString();
      seen.push({ url, auth: new Headers(init?.headers).get("authorization"), method: init?.method ?? "GET" });
      const r = routes[url];
      if (!r) return new Response("missing", { status: 404 });
      return r();
    };
  }

  it("follows a public redirect and drops credentials across origins", async () => {
    const seen: any[] = [];
    const f = createSafeFetch({ transport: transport({
      "https://a.example.com/start": () => new Response(null, { status: 302, headers: { location: "https://b.example.com/end" } }),
      "https://b.example.com/end": () => new Response("ok", { status: 200 }),
    }, seen) });
    const res = await f("https://a.example.com/start", { headers: { authorization: "Bearer secret" } });
    expect(res.status).toBe(200);
    expect(seen.map((s) => s.auth)).toEqual(["Bearer secret", null]);
  });

  it("refuses a redirect to a private address", async () => {
    const f = createSafeFetch({ transport: transport({ "https://a.example.com/x": () => new Response(null, { status: 301, headers: { location: "http://169.254.169.254/latest" } }) }, []) });
    await expect(f("https://a.example.com/x")).rejects.toBeInstanceOf(UnsafeDestination);
  });

  it("returns the redirect itself to a caller that asked not to follow it, so a POST body goes nowhere else", async () => {
    const seen: any[] = [];
    const f = createSafeFetch({ transport: transport({
      "https://a.example.com/index.php": () => new Response(null, { status: 307, headers: { location: "https://b.example.com/index.php" } }),
      "https://b.example.com/index.php": () => new Response("ok", { status: 200 }),
    }, seen) });
    const res = await f("https://a.example.com/index.php", { method: "POST", body: "token_auth=x", redirect: "manual" });
    expect(res.status).toBe(307);
    expect(seen.map((s) => s.url)).toEqual(["https://a.example.com/index.php"]);
  });

  it("stops after the hop limit", async () => {
    const f = createSafeFetch({ maxRedirects: 2, transport: transport({ "https://a.example.com/loop": () => new Response(null, { status: 302, headers: { location: "/loop" } }) }, []) });
    await expect(f("https://a.example.com/loop")).rejects.toThrow(/more than 2 redirects/);
  });

  it("a 303 after a POST continues as GET", async () => {
    const seen: any[] = [];
    const f = createSafeFetch({ transport: transport({
      "https://a.example.com/form": () => new Response(null, { status: 303, headers: { location: "/done" } }),
      "https://a.example.com/done": () => new Response("done"),
    }, seen) });
    await f("https://a.example.com/form", { method: "POST", body: "x=1" });
    expect(seen.map((s) => s.method)).toEqual(["POST", "GET"]);
  });
});

describe("bearer routes", () => {
  const req = (h?: string) => new Request("https://x.example.com/api/tick", { headers: h ? { authorization: h } : {} });
  it("accepts only the exact secret", () => {
    const secret = "s3cret-s3cret-s3cret";
    expect(bearerMatches(req(`Bearer ${secret}`), secret)).toBe(true);
    expect(bearerMatches(req(`Bearer ${secret}x`), secret)).toBe(false);
    expect(bearerMatches(req(), secret)).toBe(false);
    expect(bearerMatches(req("Bearer "), "")).toBe(false);
    expect(bearerMatches(req("Bearer short"), "short")).toBe(false); // a short or missing secret never authorizes
  });
});
