// The facts ledger, staff-recorded part: staff record a claim or an event with its public source page and an excerpt
// copied from it; the verification job reads that page through the real public page fetcher (robots.txt honoured)
// against the web emulator, and only a page that shows the excerpt (and an event's title) makes the fact verified. An
// unverified event triggers nothing; a page that changes makes the fact unverified on its next read; a page that cannot
// be read leaves the status as it is and is retried; staff can never mark a fact verified themselves.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { harness, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { webAdapter } from "../../src/providers/web";
import { createRouter, type Router } from "../../packages/emulators/src/router";
import { createWebEmulator, type WebEmulator } from "../../packages/emulators/src/web";
import { resolveSession, Forbidden, type WebSession } from "../../src/web/session";
import * as write from "../../src/web/dashboard/write";
import * as read from "../../src/web/dashboard/read";
import { EVENTS_VERIFIED } from "../../src/families/sources";
import { loadChoices, valueOrNull } from "../../src/engine/choices";

const EVENTS = "events.example.org";
const NEWS = "news.example.net";
let h: Harness;
let router: Router;
let web: WebEmulator;
const S: Record<string, WebSession> = {};
const U: Record<string, string> = {};

const html = (title: string, body: string) => `<!doctype html><html lang="en"><head><title>${title}</title></head><body><main>${body}</main></body></html>`;

beforeAll(async () => {
  router = createRouter();
  web = createWebEmulator({ now: () => new Date("2027-01-04T12:00:00Z") });
  for (const host of [EVENTS, NEWS]) {
    router.register(host, web.handle);
    web.site(host);
  }
  web.site(EVENTS).robotsTxt = "User-agent: *\nDisallow: /private/\n";
  h = await harness({ adapters: [webAdapter], handlers: coreHandlers, model: null, fetch: router.fetch });
  for (const [k, roles, owner] of [["owner", ["owner"], true], ["editor", ["instruction_editor"], false], ["viewer", ["viewer"], false], ["operator", ["operator"], false]] as const) {
    U[k] = (await h.su(`insert into ov.users (email, display_name, is_owner) values ($1, $2, $3) returning id`, [`${k}@example.test`, k, owner]))[0].id;
    for (const r of roles) await h.su(`insert into ov.user_roles (user_id, role) values ($1, $2)`, [U[k], r]);
    S[k] = (await resolveSession(h.t.db, { authUserId: k, email: `${k}@example.test`, aal: "aal1" }))!;
  }
});
afterAll(async () => h?.close());

const fact = async (key: string) => (await h.su(`select key, value, status, sources, verified_at, note from ov.facts where key = $1`, [key]))[0];
const record = (who: string, input: Record<string, unknown>) => write.recordFactEntry(h.deps.db, S[who]!, input, h.clock.now());
const asWeb = (who: string, sql: string, params: unknown[] = []) => h.deps.db.tx("ov_web", (c) => c.query(sql, params), { "ov.actor_user_id": U[who]!, "ov.actor_via": "dashboard" });
/** Run pulses until no fact verification job is due now. */
async function settle() {
  for (let i = 0; i < 5; i++) {
    await h.tick();
    const left = await h.su(`select 1 from ov.jobs where class = 'fact_verify' and state in ('queued', 'running') and due_at <= $1`, [h.clock.now()]);
    if (!left.length) return;
  }
}
const eventFindings = async () => {
  const now = h.clock.now();
  return h.deps.db.tx("ov_app", async (c) => {
    const choices = await loadChoices(c);
    return EVENTS_VERIFIED.compute!(c, { id: "20-events:events.verified", config: {} }, now, (k) => valueOrNull(choices, k, ["global"], now, "other"));
  });
};

// The event starts 13 days from the harness clock, so its announcement milestone (start - 336 h, open 72 h under the
// seeded events.milestones record) is open now.
const START = "2027-01-17T12:00:00Z";

describe("events", () => {
  it("an event whose page shows its title and excerpt is verified, and only then read by the events source", async () => {
    web.page(`https://${EVENTS}/agency-growth-live`, html("Agency Growth Live | Events", `<h1>Agency Growth Live</h1><p>Join us online on 17 January 2027 for a live session on hiring SEO help.</p><p>Speakers: Chris and the Command Center team.</p>`));
    const r = await record("editor", { kind: "event", title: "Agency Growth Live", startsAt: START, sourceUrl: `https://${EVENTS}/agency-growth-live`, excerpt: "Join us online on 17 January 2027", products: ["command_center"], speakerChris: true });
    expect(r).toEqual({ key: "event.agency-growth-live-2027-01-17", status: "unverified", replaced: false });
    let f = await fact(r.key);
    expect(f.status).toBe("unverified");
    expect(f.sources[0]).toMatchObject({ url: `https://${EVENTS}/agency-growth-live`, recordedBy: U.editor });
    expect((await eventFindings()).filter((x) => x.meta?.eventKey === r.key)).toEqual([]); // recorded, not yet confirmed: nothing
    expect((await h.su(`select action from ov.audit_log where subject = $1 order by id`, [r.key])).map((x) => x.action)).toEqual(["fact.record"]);

    await settle();
    f = await fact(r.key);
    expect(f.status).toBe("verified");
    expect(new Date(f.verified_at).toISOString()).toBe(h.clock.now().toISOString());
    expect(f.sources[0]).toMatchObject({ readAt: h.clock.now().toISOString(), finalUrl: `https://${EVENTS}/agency-growth-live`, recordedBy: U.editor });
    expect(f.note).toMatch(/^Confirmed at .*: the excerpt and the event title appear on https:\/\/events\.example\.org\/agency-growth-live\.$/);
    expect((await h.su(`select actor, action, detail from ov.audit_log where subject = $1 order by id`, [r.key])).map((x) => [x.actor, x.action, x.detail.from, x.detail.to])).toEqual([
      [U.editor, "fact.record", undefined, undefined],
      ["job:fact_verify", "fact.verified", "unverified", "verified"],
    ]);
    const found = (await eventFindings()).filter((x) => x.meta?.eventKey === r.key);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: "event_announce", url: `https://${EVENTS}/agency-growth-live`, products: ["command_center"], meta: { startsAt: START, speakerChris: true, milestone: "announce" } });
    // The next read is queued for when the recorded re-verification interval (24 h, seeded) has passed.
    const next = await h.su(`select due_at from ov.jobs where class = 'fact_verify' and state = 'queued' order by due_at`);
    expect(next.map((j) => new Date(j.due_at).toISOString())).toContain(new Date(h.clock.now().getTime() + 24 * 3_600_000).toISOString());
  });

  it("an event names its email audience only from the lists an account's grant records", async () => {
    web.page(`https://${EVENTS}/buyers-hour`, html("Buyers Hour", `<h1>Buyers Hour</h1><p>Buyers Hour, live on 17 January 2027: how to brief a freelancer.</p>`));
    const input = { kind: "event", title: "Buyers Hour", startsAt: START, sourceUrl: `https://${EVENTS}/buyers-hour`, excerpt: "Buyers Hour, live on 17 January 2027", products: ["marketplace"] };
    // No account's grant names this audience: refused, nothing recorded.
    await expect(record("editor", { ...input, audience: "webinar-buyers" })).rejects.toThrow(/audience: webinar-buyers is not an email audience named in an account's grant/);
    expect(await h.su(`select 1 from ov.facts where key like 'event.buyers-hour%'`)).toEqual([]);
    await h.su(`insert into ov.audiences (id, name, kind, intents, lists) values ('webinar-buyers', 'Webinar buyers', 'list', '{buyer}', '{list-1}')`);
    const r = await record("editor", { ...input, audience: "webinar-buyers" });
    await settle();
    const f = await fact(r.key);
    expect(f.status).toBe("verified");
    // The start is stored as recorded and stated in words by code; no ISO statement is stored for writers.
    expect(f.value).toMatchObject({ audience: "webinar-buyers", startsAt: START });
    expect(f.value.statement).toBeUndefined();
    const found = (await eventFindings()).filter((x) => x.meta?.eventKey === r.key);
    expect(found.map((x) => x.meta?.segment)).toEqual(["webinar-buyers"]);
  });

  it("an event whose page does not show it stays unverified and triggers nothing", async () => {
    web.page(`https://${EVENTS}/meetup`, html("Meetups", `<h1>Meetups</h1><p>No meetups are planned right now.</p>`));
    const r = await record("owner", { kind: "event", title: "Legiit Buyers Meetup London", startsAt: START, sourceUrl: `https://${EVENTS}/meetup`, excerpt: "Legiit Buyers Meetup London, 17 January", products: ["marketplace"] });
    await settle();
    const f = await fact(r.key);
    expect(f.status).toBe("unverified");
    expect(f.verified_at).toBeNull();
    expect(f.note).toMatch(/^Not confirmed at .*: https:\/\/events\.example\.org\/meetup does not show the excerpt or the event title "Legiit Buyers Meetup London"\.$/);
    expect(f.sources[0].readAt).toBe(h.clock.now().toISOString());
    expect((await eventFindings()).filter((x) => x.meta?.eventKey === r.key)).toEqual([]);
    // A page robots.txt keeps the fetcher away from cannot confirm anything either; it is retried, never assumed.
    const p = await record("owner", { kind: "event", title: "Private Briefing", startsAt: START, sourceUrl: `https://${EVENTS}/private/briefing`, excerpt: "Private Briefing" });
    web.page(`https://${EVENTS}/private/briefing`, html("Private Briefing", `<h1>Private Briefing</h1>`));
    await h.tick();
    const pf = await fact(p.key);
    expect(pf.status).toBe("unverified");
    expect(pf.note).toMatch(/could not be read .*robots\.txt disallows \/private\/briefing.*the status stays unverified and the read is retried\./);
    expect((await eventFindings()).filter((x) => x.meta?.eventKey === p.key)).toEqual([]);
  });
});

describe("claims", () => {
  const URL_ = `https://${NEWS}/legiit-orders`;
  it("a verified claim becomes unverified when its page no longer shows it on the next read", async () => {
    web.page(URL_, html("Legiit at a glance", `<p>Since 2018, Legiit has processed over one million orders \u2014 for buyers in 120 countries.</p>`));
    const r = await record("editor", { kind: "claim", key: "orders-total", statement: "Legiit has processed over one million orders since 2018.", sourceUrl: URL_, excerpt: "Legiit has processed over one million orders - for buyers in 120 countries" });
    expect(r.key).toBe("claim.orders-total");
    await settle();
    let f = await fact(r.key);
    expect(f.status).toBe("verified");
    const verifiedAt = new Date(f.verified_at).toISOString();
    // The page changes; nothing happens until its next read falls due.
    web.page(URL_, html("Legiit at a glance", `<p>Since 2018, Legiit has processed over 900,000 orders for buyers in 120 countries.</p>`));
    h.clock.advance(23 * 3600);
    await settle();
    expect((await fact(r.key)).status).toBe("verified");
    h.clock.advance(1 * 3600 + 60);
    await settle();
    f = await fact(r.key);
    expect(f.status).toBe("unverified");
    expect(new Date(f.verified_at).toISOString()).toBe(verifiedAt); // when the page last confirmed it
    expect(f.note).toMatch(/does not show the excerpt\.$/);
    expect((await h.su(`select action from ov.audit_log where subject = $1 order by id`, [r.key])).map((x) => x.action)).toEqual(["fact.record", "fact.verified", "fact.unverified"]);
    // The verified event's page did not change: it was read again and stays verified, with no new audit row.
    expect((await fact("event.agency-growth-live-2027-01-17")).status).toBe("verified");
    expect((await h.su(`select count(*)::int n from ov.audit_log where subject = 'event.agency-growth-live-2027-01-17'`))[0].n).toBe(2);
  });

  it("recording a key again replaces its value and sends it back to unverified; the value's age restarts only when it changed", async () => {
    web.page(URL_, html("Legiit at a glance", `<p>Since 2018, Legiit has processed over 900,000 orders for buyers in 120 countries.</p>`));
    const input = { kind: "claim", key: "claim.orders-total", statement: "Legiit has processed over 900,000 orders since 2018.", sourceUrl: URL_, excerpt: "Legiit has processed over 900,000 orders" };
    expect(await record("editor", input)).toMatchObject({ key: "claim.orders-total", replaced: true });
    let f = await fact("claim.orders-total");
    expect(f).toMatchObject({ status: "unverified", verified_at: null, value: { statement: input.statement } });
    const since = f.sources[0].valueSince;
    expect(Date.parse(since)).toBe(h.clock.now().getTime());
    await settle();
    expect((await fact("claim.orders-total")).status).toBe("verified");
    h.clock.advance(600);
    await record("owner", input); // the same value again
    f = await fact("claim.orders-total");
    expect(f.status).toBe("unverified");
    expect(f.sources[0].valueSince).toBe(since);
    expect(f.sources[0].recordedBy).toBe(U.owner);
    expect(f.sources[0].readAt).toBeUndefined(); // earlier readings do not carry over to a new record
    await settle();
    expect((await fact("claim.orders-total")).status).toBe("verified");
  });

  it("a page that cannot be read now leaves the status as it is and is retried through the job's backoff", async () => {
    const flaky = `https://${NEWS}/flaky`;
    web.page(flaky, html("Buyer guide", `<p>Every Legiit order is covered by the buyer protection policy.</p>`));
    router.inject({ host: NEWS, path: "/flaky", kind: "status", status: 503, times: 100 });
    const r = await record("editor", { kind: "claim", statement: "Every Legiit order is covered by buyer protection.", sourceUrl: flaky, excerpt: "Every Legiit order is covered by the buyer protection policy" });
    await h.tick();
    let f = await fact(r.key);
    expect(f.status).toBe("unverified");
    expect(f.sources[0].readAt).toBeUndefined();
    expect(f.note).toMatch(/could not be read .*503.*the status stays unverified and the read is retried\./);
    const job = (await h.su(`select state, attempts, last_error, due_at from ov.jobs where key like $1`, [`fact_verify:record:${r.key}:%`]))[0];
    expect(job).toMatchObject({ state: "queued", attempts: 1 });
    expect(job.last_error).toMatch(/flaky/);
    expect(new Date(job.due_at).getTime()).toBeGreaterThan(h.clock.now().getTime());
    router.clearFaults();
    h.clock.advance(3600);
    await settle();
    f = await fact(r.key);
    expect(f.status).toBe("verified");
  });
});

describe("who may record and verify", () => {
  const input = { kind: "claim", statement: "Buyers can message a seller before ordering.", sourceUrl: `https://${NEWS}/faq`, excerpt: "message a seller before ordering" };
  it("a viewer or an operator cannot record; the owner and instruction editors can", async () => {
    await expect(record("viewer", input)).rejects.toThrow(Forbidden);
    await expect(record("operator", input)).rejects.toThrow(Forbidden);
    // The database refuses it too, even if the application check were bypassed.
    const q = `insert into ov.facts (key, value, status, sources) values ('claim.message-first', '{"statement":"x"}', 'unverified', $1)`;
    const src = JSON.stringify([{ url: `https://${NEWS}/faq`, excerpt: "x", recordedBy: U.viewer, recordedAt: "2027-01-01T00:00:00Z" }]);
    await expect(asWeb("viewer", q, [src])).rejects.toThrow(/role instruction_editor required/);
    await expect(asWeb("operator", q, [src])).rejects.toThrow(/role instruction_editor required/);
    await expect(h.deps.db.tx("ov_web", (c) => c.query(q, [src]), { "ov.actor_user_id": U.editor!, "ov.actor_via": "chat" })).rejects.toThrow(/signed-in person on the dashboard/);
    // An editor's write is attributed to the editor and the clock, whatever the client sent.
    await asWeb("editor", q, [src]);
    expect((await fact("claim.message-first")).sources[0]).toMatchObject({ recordedBy: U.editor, url: `https://${NEWS}/faq` });
    expect(Date.parse((await fact("claim.message-first")).sources[0].recordedAt)).toBe(h.clock.now().getTime());
  });

  it("staff cannot set a fact verified, nor write over facts that came from elsewhere", async () => {
    await expect(asWeb("editor", `update ov.facts set status = 'verified', verified_at = ov.now() where key = 'claim.message-first'`)).rejects.toThrow(/only the verification job marks it verified/);
    await expect(asWeb("owner", `update ov.facts set status = 'verified' where key = 'claim.message-first'`)).rejects.toThrow(/only the verification job/);
    await expect(asWeb("owner", `update ov.facts set verified_at = ov.now() where key = 'claim.message-first'`)).rejects.toThrow(/only the verification job/);
    const src = JSON.stringify([{ url: `https://${NEWS}/faq`, excerpt: "x" }]);
    await expect(asWeb("owner", `insert into ov.facts (key, value, status, sources, verified_at) values ('claim.self-approved', '{"statement":"x"}', 'verified', $1, ov.now())`, [src])).rejects.toThrow(/only the verification job/);
    expect((await fact("claim.message-first")).status).toBe("unverified");
    // Facts from other sources: a directory fact and a first-party event record.
    await h.su(`insert into ov.facts (key, value, status, sources, verified_at) values ('category:seo', '{"name":"SEO"}', 'verified', '[]', now()), ('event.channel-live', $1, 'verified', $2, now())`, [
      { title: "Live on the channel", startsAt: START },
      JSON.stringify([{ url: "https://www.youtube.com/watch?v=abc", readAt: "2027-01-04T00:00:00Z" }]),
    ]);
    await expect(asWeb("owner", `update ov.facts set status = 'unverified', verified_at = null, note = 'x' where key = 'category:seo'`)).rejects.toThrow(/claim.<name> and event.<name> facts only/);
    await expect(asWeb("owner", `update ov.facts set status = 'unverified', verified_at = null, sources = $1 where key = 'event.channel-live'`, [src])).rejects.toThrow(/comes from another source/);
    await expect(record("owner", { kind: "event", key: "event.channel-live", title: "Live on the channel", startsAt: START, sourceUrl: `https://${EVENTS}/x`, excerpt: "Live" })).rejects.toThrow(/comes from another source/);
    // The job leaves them alone.
    h.clock.advance(25 * 3600);
    await settle();
    expect((await fact("category:seo")).note).toBeNull();
    expect(await fact("event.channel-live")).toMatchObject({ status: "verified", note: null });
    expect((await fact("event.channel-live")).sources).toEqual([{ url: "https://www.youtube.com/watch?v=abc", readAt: "2027-01-04T00:00:00Z" }]);
  });

  it("the dashboard lists every fact with its status, source and note; staff-recorded first", async () => {
    const list = await h.deps.db.tx("ov_web", (c) => read.facts(c), { "ov.actor_user_id": U.viewer!, "ov.actor_via": "dashboard" });
    const ev = list.list.find((x) => x.key === "event.agency-growth-live-2027-01-17")!;
    expect(ev).toMatchObject({ kind: "event", text: "Agency Growth Live", startsAt: START, status: "verified", sourceUrl: `https://${EVENTS}/agency-growth-live`, recordedBy: "editor" });
    expect(ev.lastVerified).not.toBeNull();
    expect(list.list.find((x) => x.key === "claim.orders-total")).toMatchObject({ kind: "claim", text: "Legiit has processed over 900,000 orders since 2018." });
    expect(list.list.find((x) => x.key === "category:seo")).toMatchObject({ kind: "other", text: "SEO", recordedBy: null });
    const firstOther = list.list.findIndex((x) => x.recordedBy === null);
    expect(list.list.slice(firstOther).every((x) => x.recordedBy === null)).toBe(true);
    expect(list.products.map((p) => p.id)).toContain("command_center");
  });
});
