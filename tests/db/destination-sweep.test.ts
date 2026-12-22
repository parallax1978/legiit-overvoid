/**
 * The destination sweep on a growing directory (item 4): a few pages per browser, the reason a page was not rendered
 * kept, a page that did not load looked at again soon, and a later failure costing only the pages it affects.
 */
import { afterEach, expect, it } from "vitest";
import { harness, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import type { ProviderAdapter } from "../../src/providers/types";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const L = "https://legiit.com/categories/t";
const RESTRICTION = { summary: "test double", automated: "allowed" as const, conditions: [], sources: [{ url: "https://emulator.local/docs", readAt: "2026-12-22" }] };

function renderer(answer: (url: string, call: number) => "ok" | "failed" | "throw") {
  const calls: string[][] = [];
  const adapter = {
    provider: "legiit",
    operations: [{ id: "legiit.pages.render", provider: "legiit", channel: "legiit_destinations", title: "render", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery", restriction: RESTRICTION, endpoint: "GET {url}", metrics: [] }],
    async read(_ctx: unknown, r: { params: { urls: string[] } }) {
      if (!r.params.urls?.length) return { items: [], cursor: {} }; // the page source of family 04, which has no pages yet
      calls.push(r.params.urls);
      if (r.params.urls.some((u) => answer(u, calls.length) === "throw")) throw new Error("the browser stopped");
      const failed = r.params.urls.filter((u) => answer(u, calls.length) === "failed").map((url) => ({ url, kind: "timeout", reason: "timeout" }));
      return {
        items: r.params.urls.filter((u) => answer(u, calls.length) === "ok").map((url) => ({ url, meta: { finalUrl: url, redirectChain: [], title: "T", mainOffer: "Hire a test specialist", mainText: "Hire a test specialist", primaryCtas: [], navLinks: [], inventory: { count: 5, empty: false } } })),
        cursor: { failed, skipped: [] },
      };
    },
    async probe() {
      return { ok: true, detail: "ok" };
    },
  } as unknown as ProviderAdapter;
  return { adapter, calls };
}

async function world(n: number, r: ReturnType<typeof renderer>) {
  h = await harness({ adapters: [r.adapter], handlers: coreHandlers, model: null });
  await h.su(`delete from ov.destinations`);
  // The regular six-hourly sweep runs now, on an empty directory, so that what follows is only the test's own job.
  await h.tick();
  h.clock.advance(300);
  await h.tick();
  expect(r.calls).toHaveLength(0);
  h.clock.advance(300);
  for (let i = 0; i < n; i++) await h.su(`insert into ov.destinations (url, product, destination_class, destination_group, status) values ($1, 'marketplace', 'buyer', 'legiit_com', 'unknown')`, [`${L}${i}`]);
  await h.su(`insert into ov.jobs (key, class, payload, state, due_at, fairness_key) values ('t:sweep', 'destination_check', '{}', 'queued', $1, 'destination_check')`, [h.clock.now()]);
}
const statuses = async () => Object.fromEntries((await h!.su(`select url, status, failure from ov.destinations order by url`)).map((r) => [String(r.url).slice(L.length), `${r.status}${r.failure ? `: ${r.failure}` : ""}`]));

it("renders a directory a few pages at a time and records why a page was not rendered, then looks again", async () => {
  let up = false;
  const r = renderer((u) => (u === `${L}5` && !up ? "failed" : "ok"));
  await world(10, r);
  await h!.tick();
  expect(r.calls.map((c) => c.length)).toEqual([4, 4, 2]);
  const s = await statuses();
  expect(s["5"]).toBe("stale: not rendered in the last check: timeout");
  expect(Object.values(s).filter((v) => v === "healthy")).toHaveLength(9);
  up = true;
  h!.clock.advance(20 * 60);
  await h!.tick();
  expect(r.calls.at(-1)).toEqual([`${L}5`]);
  expect((await statuses())["5"]).toBe("healthy");
});

it("a page that never loads is retried twice and then left to the regular sweep", async () => {
  const r = renderer((u) => (u === `${L}0` ? "failed" : "ok"));
  await world(1, r);
  for (let i = 0; i < 8; i++) {
    await h!.tick();
    h!.clock.advance(20 * 60);
  }
  expect(r.calls).toHaveLength(3);
});

it("when the browser stops half-way, the pages already rendered are kept and the rest get a run of their own", async () => {
  const r = renderer((u, call) => (u === `${L}7` && call === 2 ? "throw" : "ok"));
  await world(10, r);
  await h!.tick();
  expect(Object.values(await statuses()).filter((v) => v === "healthy")).toHaveLength(4);
  h!.clock.advance(300);
  await h!.tick();
  expect(Object.values(await statuses()).every((v) => v === "healthy")).toBe(true);
});
