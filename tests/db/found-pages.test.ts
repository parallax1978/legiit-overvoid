/**
 * Discovery that does not wait for staff lists (OD-24: listening and discovery run wherever an API or public source
 * gives access). Every staff list is empty. The answer panel, asked through a configured answer engine (its emulator),
 * cites and consults pages nobody listed. Those pages enter the prospect readers on their own; the public fetcher
 * (through the web emulator, robots.txt honoured) reads each once and each is qualified from its own words. A page that
 * invites podcast guests or speakers goes on to the show and event readers. Pages on Legiit's own hosts and on the
 * networks Overvoid reads through their APIs never enter. A second pass of every source adds no read, no finding and
 * no opportunity.
 *
 * Downstream the usual paths apply, unchanged: the cold pitch to the resource page goes on its own (OD-13); the pitches
 * that propose Chris as a guest or a speaker wait for his approval of the exact pitch and recipients (rule C, OD-17);
 * a page about finding freelance work is retired at the intake seller gate (OD-09, OD-10).
 */
import { describe, expect, it } from "vitest";
import { createRouter } from "../../packages/emulators/src/router";
import { createWebEmulator } from "../../packages/emulators/src/web";
import { createAnswerEngineEmulator } from "../../packages/emulators/src/ai-answers";
import { aiAnswersAdapter } from "../../src/providers/ai-answers";
import { webAdapter } from "../../src/providers/web";
import { expectRecruitmentStopped, familyWorld, type FamilyWorld } from "../families/kit";
import * as write from "../../src/web/dashboard/write";

const SEND = "gmail.messages.send";
const INBOX = "gmail.inbox.read";
const SENDER = { name: "Legiit", postalAddress: "100 Example Avenue, Springfield, IL 62701, USA", replyAddress: null };
/** A placeholder model id for the answer surface (the emulator answers any model). */
const PANEL_MODEL = "example-search-model-1";
const PAGE_KINDS = ["web.prospects", "podcast.shows", "events.speaking"];

const GUIDE = "https://agencyguide.example.org/seo-vendors";
const SHOW = "https://agencyshow.example.com/";
const SUMMIT = "https://growthsummit.example.org/speak";
const GIGS = "https://gigboards.example.net/find-work";
const HIKING = "https://trails.example.com/best";
const LEGIIT_PAGE = "https://legiit.com/categories/seo";
const THREAD = "https://www.reddit.com/r/SEO/comments/abc123/where_to_hire/";

const list = (items: Array<[string, string]>) => `<ul>${items.map(([href, text]) => `<li><a href="${href}">${text}</a> listed</li>`).join("")}</ul>`;
const html = (title: string, body: string) => `<!doctype html><html lang="en"><head><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;

const PAGES: Record<string, string> = {
  [GUIDE]: html("Where agencies hire SEO help", `<p>Marketing agencies and small businesses ask us where to hire SEO help. These are the vendors our readers use.</p>${list([["https://vendor-one.example/", "Vendor One"], ["https://vendor-two.example/", "Vendor Two"], ["https://vendor-three.example/", "Vendor Three"], ["https://vendor-four.example/", "Vendor Four"], ["https://vendor-five.example/", "Vendor Five"]])}<p>Suggest a vendor to <a href="mailto:editor@agencyguide.example.org">our editor</a>. Agency Guide, 1200 Main Street, Austin, TX 78701, USA.</p>`),
  [SHOW]: html("The Agency Operators Podcast", `<p>A weekly podcast for marketing agencies on hiring SEO freelancers, pricing and fulfilment.</p><p>We are now booking guests for next season. Guest pitches go to <a href="mailto:bookings@agencyshow.example.com">our producer</a>.</p><p>Agency Operators Media, 200 Example Street, Springfield, IL 62701, USA.</p>`),
  [SUMMIT]: html("Agency Growth Summit", `<p>A conference for marketing agencies and the people who hire SEO freelancers for their clients.</p><p>Our call for speakers is open until March 1. Send your talk idea to <a href="mailto:speakers@growthsummit.example.org">the programme team</a>.</p><p>Agency Growth Summit, 300 Example Road, Denver, CO 80202, USA.</p>`),
  [GIGS]: html("How to find freelance work: job boards for SEO beginners", `<p>Job boards where SEO beginners land their first clients.</p>${list([["https://board-one.example/", "Board One"], ["https://board-two.example/", "Board Two"], ["https://board-three.example/", "Board Three"], ["https://board-four.example/", "Board Four"], ["https://board-five.example/", "Board Five"]])}<p>Corrections to <a href="mailto:hello@gigboards.example.net">hello@gigboards.example.net</a>. Gig Boards, 400 Example Lane, Reno, NV 89501, USA.</p>`),
  [HIKING]: html("The best hiking trails near Boise", `<p>Our favourite walks for a weekend away.</p>${list([["https://trail-one.example/", "Ridge Trail"], ["https://trail-two.example/", "River Walk"], ["https://trail-three.example/", "Lake Loop"], ["https://trail-four.example/", "Pine Path"], ["https://trail-five.example/", "Summit Track"]])}<p>Tips to <a href="mailto:walks@trails.example.com">walks@trails.example.com</a>. Trails, 500 Example Way, Boise, ID 83702, USA.</p>`),
};

async function until(w: FamilyWorld, hours: number, done: () => Promise<boolean> | boolean) {
  for (let i = 0; i < hours && !(await done()); i++) await w.run(1);
  return done();
}

describe("discovery with empty staff lists", () => {
  it("finds a page nobody listed from the answer panel, qualifies it, reads it once, and routes each pitch to its approval path", async () => {
    const router = createRouter();
    const web = createWebEmulator({ now: () => new Date() });
    for (const [url, page] of Object.entries(PAGES)) {
      router.register(new URL(url).host, web.handle);
      web.site(new URL(url).host);
      web.page(url, page);
    }
    // The answer engine cites the guide (with the tracking parameter answer engines add) and Legiit's own page, and
    // reports consulting the other pages, a Reddit thread among them. Both panel questions get the same answer.
    const emu = createAnswerEngineEmulator({
      keys: { openai: "test-token" },
      answer: () => ({
        text: "Agencies hire SEO help through vendor guides and marketplaces.",
        cited: [{ url: `${GUIDE}?utm_source=chatgpt.com`, title: "Where agencies hire SEO help" }, { url: LEGIIT_PAGE, title: "Legiit SEO" }],
        consulted: [`${GUIDE}#vendors`, SHOW, SUMMIT, GIGS, HIKING, THREAD, LEGIIT_PAGE],
      }),
    });
    router.register(emu.hosts.openai, emu.handlers.openai);
    const w = await familyWorld({ adapters: [aiAnswersAdapter, webAdapter], fetch: router.fetch });
    const pageFetches = () => router.ledger.filter((e) => Object.keys(PAGES).some((u) => new URL(u).host === e.host)).length;

    // Configured providers only: the answer engine (its surface is the account's external id) and the sending mailbox.
    await w.account("ai-openai", "ai_search", ["ai.answers.query"]);
    await w.h.su(`update ov.accounts set external_id = 'openai' where id = 'ai-openai'`);
    // The answer surface's model and the outreach sender identity are recorded as the owner records them: on the
    // dashboard (Settings → Brand and sender; Accounts → AI providers and models), through the same checked write.
    const owner = await w.session("owner");
    await write.setSetupSetting(w.h.t.db, owner, "ai.panel.models", { openai: PANEL_MODEL }, w.h.clock.now());
    await w.h.su(`insert into ov.facts (key, value, status, verified_at) values ('category:seo', '{"name":"SEO"}', 'verified', $1)`, [w.h.clock.now()]);
    await w.account("mail-legiit", "outreach", [SEND, INBOX]);
    await w.choice("outreach.max_new_per_day", "account:mail-legiit", 5);
    await write.setSetupSetting(w.h.t.db, owner, "outreach.sender", SENDER, w.h.clock.now());
    await w.fact("legiit.founded", "Chris M. Walker founded Legiit, a marketplace for freelance digital marketing services.");
    expect(await w.q(`select key from ov.staff_lists`)).toEqual([]);

    // Discovered and qualified: the resource page the panel cited becomes a prospect finding of family 15, with where it
    // was found and the words that make it relevant.
    const guideFinding = async () => (await w.q(`select f.kind, f.meta from ov.findings f join ov.sources s on s.id = f.source_id where f.url = $1 and s.family = '15-outreach'`, [GUIDE]))[0];
    expect(await until(w, 24, async () => !!(await guideFinding()))).toBe(true);
    const gf = await guideFinding();
    expect(gf.kind).toBe("resource_page_omits_legiit");
    expect(gf.meta.found).toMatchObject({ via: "ai_panel_cited", context: expect.stringMatching(/hire someone for seo|buy seo services/i) });
    expect(gf.meta.relevance.terms).toEqual(expect.arrayContaining(["SEO", "agencies"]));
    expect(gf.meta.eligibility.status).toBe("eligible");
    // The page sources have no staff-listed pages at all.
    for (const s of await w.q(`select config from ov.sources where kind = any($1)`, [PAGE_KINDS])) expect(s.config.urls ?? []).toEqual([]);

    // Each page enters each reader once, normalised (tracking parameter and fragment dropped); Legiit's own pages and the
    // Reddit thread never enter.
    const queued = await w.q(`select s.kind, p.url, count(*)::int as n from ov.found_pages p join ov.sources s on s.id = p.source_id group by 1, 2 order by 1, 2`);
    const prospectSources = (await w.q(`select count(*)::int n from ov.sources where kind = 'web.prospects'`))[0].n;
    expect(queued.filter((r) => r.kind === "web.prospects")).toEqual([GIGS, GUIDE, SHOW, SUMMIT, HIKING].sort().map((url) => ({ kind: "web.prospects", url, n: prospectSources })));
    expect(queued.some((r) => /legiit\.com|reddit\.com/.test(r.url))).toBe(false);

    // Each reader takes a recorded number of found pages per run, oldest first, until none is waiting.
    const waiting = async () => (await w.q(`select count(*)::int n from ov.found_pages where read_at is null`))[0].n;
    expect(await until(w, 24, async () => (await waiting()) === 0)).toBe(true);
    expect(await w.q(`select distinct outcome from ov.found_pages`)).toEqual([{ outcome: "read" }]);

    // Not qualified: the hiking list was read and opened nothing; the job-board page is retired at the intake seller gate.
    expect(await w.q(`select count(*)::int n from ov.signals g join ov.sources s on s.id = g.source_id where s.kind = 'web.prospects' and g.payload->>'url' = $1`, [HIKING])).toEqual([{ n: prospectSources }]);
    expect(await w.q(`select kind from ov.findings where url = $1`, [HIKING])).toEqual([]);
    await expectRecruitmentStopped(w, "How to find freelance work");

    // The show and the summit invite guests and speakers in their own words: the show and event readers take them up.
    const kindOf = async (url: string, family: string) => (await w.q(`select f.kind from ov.findings f join ov.sources s on s.id = f.source_id where f.url = $1 and s.family = $2`, [url, family])).map((r) => r.kind);
    expect(await until(w, 24, async () => (await kindOf(SHOW, "10-video-podcasts")).length > 0 && (await kindOf(SUMMIT, "20-events")).length > 0)).toBe(true);
    expect(await kindOf(SHOW, "10-video-podcasts")).toEqual(["podcast_guest_invitation"]);
    expect(await kindOf(SUMMIT, "20-events")).toEqual(["speaking_invitation"]);
    expect((await w.q(`select p.via from ov.found_pages p join ov.sources s on s.id = p.source_id where s.kind = 'podcast.shows'`)).map((r) => r.via)).toEqual(["page_invites_guests"]);
    expect((await w.q(`select p.via from ov.found_pages p join ov.sources s on s.id = p.source_id where s.kind = 'events.speaking'`)).map((r) => r.via)).toEqual(["page_invites_speakers"]);

    // Approval paths. The cold pitch to the guide's editor goes on its own; the guest and speaking pitches propose Chris
    // and wait for him alone; nothing goes to the job-board page.
    const to = (addr: string) => w.writes.filter((x) => x.op === SEND && (x.payload as any).recipients?.some((r: any) => r.address === addr));
    const held = async () => w.q(`select a.recipients->0->>'address' as address, array(select r.kind from ov.action_requirements r where r.action_id = a.id and r.state = 'open' order by r.kind) as req from ov.decision_items d join ov.actions a on a.id = d.current_action_id where d.state = 'waiting' order by 1`);
    expect(await until(w, 36, async () => to("editor@agencyguide.example.org").length === 1 && (await held()).length === 2)).toBe(true);
    expect(await held()).toEqual([
      { address: "bookings@agencyshow.example.com", req: ["rule_c"] },
      { address: "speakers@growthsummit.example.org", req: ["rule_c"] },
    ]);
    expect(to("bookings@agencyshow.example.com")).toEqual([]);
    expect(to("speakers@growthsummit.example.org")).toEqual([]);
    expect(to("hello@gigboards.example.net")).toEqual([]);
    expect(to("walks@trails.example.com")).toEqual([]);

    // De-duplicated: the panel answers again with the same pages, and every reader runs again. Nothing new is queued,
    // fetched, found or opened.
    const fromPages = `select id from ov.sources where kind = any($1)`;
    const snapshot = async () => ({
      queued: (await w.q(`select count(*)::int n from ov.found_pages`))[0].n,
      read: (await w.q(`select count(*)::int n from ov.signals where source_id in (${fromPages})`, [PAGE_KINDS]))[0].n,
      findings: (await w.q(`select count(*)::int n from ov.findings where source_id in (${fromPages})`, [PAGE_KINDS]))[0].n,
      opportunities: (await w.q(`select count(*)::int n from ov.opportunities o where exists (select 1 from ov.findings f where f.id = any(o.finding_ids) and f.source_id in (${fromPages}))`, [PAGE_KINDS]))[0].n,
      fetches: pageFetches(),
    });
    const before = await snapshot();
    const asked = emu.calls.length;
    await w.q(`update ov.sources set next_run_at = $1 where kind = 'ai.panel'`, [w.h.clock.now()]);
    await w.run(4);
    expect(emu.calls.length).toBeGreaterThan(asked);
    expect(await snapshot()).toEqual(before);
    // Every question went to the surface with the model recorded for it.
    expect(new Set(emu.calls.map((c) => c.model))).toEqual(new Set([PANEL_MODEL]));
  }, 900_000);
});
